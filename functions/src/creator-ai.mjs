import { GenerationAbortedError, generateMiddleware, genkit } from 'genkit/beta';
import { disableGenkitOTelInitialization } from 'genkit/tracing';
import { vertexAI } from '@genkit-ai/google-genai';
import { HttpsError } from 'firebase-functions/v2/https';
import { GoogleAuth } from 'google-auth-library';
import { z } from 'zod';
import { authorizeCreator, patchCreatorAiDraft, readCreatorAiDraft } from './creator.mjs';
import { draftDataSchema } from './contracts/creator.mjs';
import { creatorAiSourceTools, sourceAnalysisSchema } from './creator-ai-sources.mjs';
import {
  chatSourceLinks,
  creatorAiLinkTool,
  homepageDomains,
  MAX_CHAT_LINKS,
  namedSearchSites,
  PUBLISHER_LINKS_HEADING,
  publicSourceUrl,
  READ_LINKS_HEADING,
  SEARCH_LINKS_HEADING,
} from './creator-ai-links.mjs';
import { createCreatorConversations } from './creator-ai-conversations.mjs';
import { creatorAiSearch } from './creator-ai-search.mjs';
import { createSourceEvidence } from './creator-ai-source-evidence.mjs';
import { creatorIntentSchema, creatorTurnPermissions } from './creator-ai-intent.mjs';
import { conversationPrompt, invalidToolJsonPrompt } from './creator-prompts/conversation.mjs';
import {
  approvalDescription,
  approvalProposalDescription,
  editDraftDescription,
} from './creator-prompts/editing.mjs';
import { intentSystem } from './creator-prompts/intent.mjs';
import { searchSystem } from './creator-prompts/search.mjs';
import { sourceSystem, sourceUrlPrompt, sourceUrlSystem } from './creator-prompts/sources.mjs';
import {
  AI_MESSAGE_LIMIT,
  aiChatRequestSchema,
  aiChatReplySchema,
} from './contracts/creator-ai.mjs';

const PROJECT = 'historyczny-rybnik';
const MODEL = 'gemini-3.5-flash-lite';
const MAX_STEPS = 6;
const MAX_SOURCE_STEPS = 10;
const MAX_WRITES = 5;
const MAX_CONTEXT_BYTES = 256_000;
const intentOutput = { jsonSchema: z.toJSONSchema(creatorIntentSchema, { target: 'draft-07' }) };
const sourceOutput = { jsonSchema: z.toJSONSchema(sourceAnalysisSchema, { target: 'draft-07' }) };
const encoder = new TextEncoder();
const approvalInput = z.strictObject({
  proposal: z
    .string()
    .min(1)
    .max(AI_MESSAGE_LIMIT)
    .refine((text) => text.trim().length > 0)
    .describe(approvalProposalDescription),
});

class CreatorTurnLimit extends Error {}

const editToolConfig = {
  name: 'editDraft',
  description: editDraftDescription,
  inputJsonSchema: z.toJSONSchema(draftDataSchema, { target: 'openapi-3.0' }),
};

const approvalToolConfig = {
  name: 'askForApproval',
  description: approvalDescription,
  // Genkit's tool validator uses Ajv with the draft-07 metaschema.
  inputJsonSchema: z.toJSONSchema(approvalInput, { target: 'draft-07' }),
};

function isInvalidModelJson(error) {
  return error instanceof Error && error.message.includes('Model generated invalid JSON syntax');
}

function estimateModelCost(usage) {
  if (typeof usage?.inputTokens !== 'number' || typeof usage.outputTokens !== 'number') return null;
  // Standard global endpoint rates in USD per million tokens.
  const cached = Math.min(usage.cachedContentTokens ?? 0, usage.inputTokens);
  return (
    ((usage.inputTokens - cached + (usage.custom?.toolUseTokens ?? 0)) * 0.3 +
      cached * 0.03 +
      (usage.outputTokens + (usage.thoughtsTokens ?? 0)) * 2.5) /
    1_000_000
  );
}

async function analyzePublicPdf(auth, url, question, signal) {
  // Pass the URL directly to Vertex so the backend does not fetch arbitrary hosts.
  const { data } = await auth.request({
    url: `https://aiplatform.googleapis.com/v1/projects/${PROJECT}/locations/global/publishers/google/models/${MODEL}:generateContent`,
    method: 'POST',
    signal,
    data: {
      systemInstruction: { parts: [{ text: sourceSystem }] },
      contents: [
        {
          role: 'user',
          parts: [{ fileData: { fileUri: url, mimeType: 'application/pdf' } }, { text: question }],
        },
      ],
      generationConfig: {
        maxOutputTokens: 1600,
        responseMimeType: 'application/json',
        responseJsonSchema: sourceOutput.jsonSchema,
      },
    },
  });
  const candidate = data.candidates?.[0];
  const metadata = data.usageMetadata;
  return {
    text:
      candidate?.finishReason === 'STOP'
        ? candidate.content?.parts
            ?.filter((part) => !part.thought)
            .map((part) => part.text)
            .join('')
        : '',
    usage: {
      inputTokens: metadata?.promptTokenCount,
      outputTokens: metadata?.candidatesTokenCount,
      cachedContentTokens: metadata?.cachedContentTokenCount,
      thoughtsTokens: metadata?.thoughtsTokenCount,
    },
  };
}

export function createCreatorAi({
  authClient,
  checkAccess = authorizeCreator,
  metrics = false,
} = {}) {
  let runtime;
  const pdfAuth =
    authClient ??
    new GoogleAuth({
      projectId: PROJECT,
      scopes: ['https://www.googleapis.com/auth/cloud-platform'],
    });
  async function runTurn(db, input, send, connectionSignal, openSources, session, onChunk, turn) {
    const { id, message, webSearch } = input;
    const state = session.getCustom() ?? {};
    turn.state = state;
    const messages = session.getMessages();
    const pendingApproval = state.pendingApproval === true;
    const draft = await readCreatorAiDraft(db, id);
    const sources = openSources?.(id);
    const currentLinks = chatSourceLinks(message);
    const recentUserLinks = state.userLinks ?? [];
    const previouslyReadLinks = state.readLinks ?? [];
    const researchLinks = [
      ...new Set([...previouslyReadLinks, ...(state.publications ?? []).map(({ url }) => url)]),
    ];
    const searchContext = state.publicQueries ?? [];
    const scopedDomains = homepageDomains(currentLinks);
    let maxSteps = MAX_STEPS;
    const evidence = createSourceEvidence();
    const hasContent = (value) => {
      if (typeof value === 'string') return Boolean(value.trim());
      if (typeof value === 'boolean' || typeof value === 'number') return true;
      return value !== null && typeof value === 'object' && Object.values(value).some(hasContent);
    };
    const { location, ...content } = draft.data;
    const emptyNewDraft =
      !draft.existingPlace &&
      !hasContent(content) &&
      !hasContent(location?.coordinates) &&
      !hasContent(location?.explanation);
    const signal = connectionSignal;
    let costUsd = 0;
    let costComplete = true;
    const accountUsage = (usage) => {
      const cost = estimateModelCost(usage);
      if (cost === null) costComplete = false;
      else costUsd += cost;
      return cost;
    };
    let writes = 0;
    let pendingWrites = Promise.resolve();
    let retriedInvalidJson = false;
    let modelStep = 0;
    let approval;
    let approvalSourceLinks = [];
    let lastSourceResult;
    let linkReader;
    let search;
    const discoveredLinks = [];
    const discoveredPublications = [];
    const reply = (text, askForApproval = false) => {
      const citations = linkReader?.citations() ?? [];
      text = text
        .split(
          /\n(?:\*\*)?(?:Odczytane źródła|Źródła znalezione w Google|Bezpośrednie adresy wydawców)(?:\*\*)?\s*(?=\n|$)/u,
        )[0]
        .trim();
      turn.assistantText = text;
      turn.state = {
        userLinks: [...new Set([...currentLinks, ...recentUserLinks])].slice(0, MAX_CHAT_LINKS),
        readLinks: [...new Set([...(linkReader?.readUrls() ?? []), ...previouslyReadLinks])].slice(
          0,
          3,
        ),
        publications: [
          ...new Map(
            [...discoveredPublications, ...(state.publications ?? [])]
              .reverse()
              .map((publication) => [publication.url, publication]),
          ).values(),
        ]
          .reverse()
          .slice(0, MAX_CHAT_LINKS),
        publicQueries:
          search?.queries > 0
            ? [
                ...new Set(
                  [
                    ...searchContext,
                    message
                      .replace(/https?:\/\/\S+/giu, ' ')
                      .trim()
                      .slice(0, 200),
                  ].filter(Boolean),
                ),
              ].slice(-3)
            : searchContext,
        approvalLinks: askForApproval ? approvalSourceLinks : [],
      };
      const foundOnWeb = search?.citations() ?? [];
      const publisherLinks = search?.publisherCitations() ?? [];
      const sourceSuffix = [
        ...(citations.length ? [`${READ_LINKS_HEADING}\n\n${citations.join('\n')}`] : []),
        ...(foundOnWeb.length ? [`${SEARCH_LINKS_HEADING}\n\n${foundOnWeb.join('\n')}`] : []),
      ]
        .map((section) => `\n\n${section}`)
        .join('');
      const publisherSuffix = `\n\n${PUBLISHER_LINKS_HEADING}\n\n${publisherLinks.join('\n')}`;
      const suffix =
        publisherLinks.length &&
        text.length + sourceSuffix.length + publisherSuffix.length <= AI_MESSAGE_LIMIT
          ? sourceSuffix + publisherSuffix
          : sourceSuffix;
      const withinLimit = text.length + suffix.length <= AI_MESSAGE_LIMIT;
      if (!withinLimit && suffix.length <= AI_MESSAGE_LIMIT - 100) {
        text = 'Odpowiedź AI jest za długa. Poproś o krótszą odpowiedź.';
      }
      if (text.trim() && text.length + suffix.length <= AI_MESSAGE_LIMIT) text += suffix;
      return {
        text:
          text.length <= AI_MESSAGE_LIMIT
            ? text.trim() || 'AI nie przygotowało odpowiedzi.'
            : 'Odpowiedź AI jest za długa. Poproś o krótszą odpowiedź.',
        approval: withinLimit && askForApproval,
        costUsd,
        costComplete,
        ...(search?.queries !== undefined ? { searchQueries: search.queries } : {}),
      };
    };
    const approvalReply = () => reply(approval, true);
    const noEvidence = () =>
      reply(
        writes
          ? 'Zapisałem dane podane w rozmowie. Brak odczytanego fragmentu źródła, który można potwierdzić dla wzmianki.'
          : lastSourceResult
            ? `Brak potwierdzonego fragmentu źródła. ${lastSourceResult}`
            : 'Nie udało się sprawdzić treści źródła w tej odpowiedzi.',
      );

    try {
      const { ai, askForApproval } = runtime;
      await send({ type: 'progress', text: 'Analizuję szkic i polecenie.' });
      const hasPendingApproval = pendingApproval;
      let intent;
      try {
        const plan = await ai.generate({
          model: vertexAI.model(MODEL),
          system: `${intentSystem}
Stan aplikacji: ${JSON.stringify({
            pendingApproval: hasPendingApproval,
            webSearch: Boolean(webSearch),
            hasResearchLinks: researchLinks.length > 0,
            hasPublicSearchContext: searchContext.length > 0,
            homepageDomains: scopedDomains,
          })}`,
          messages: messages
            .filter(({ role }) => role === 'user' || role === 'model')
            .map(({ role, content }, index, turns) => ({
              role,
              content: content
                .filter((part) => part.text)
                .map(({ text }) => ({
                  text: index === turns.length - 1 ? text : text.slice(0, 1200),
                })),
            }))
            .filter(({ content }) => content.length)
            .slice(-12),
          output: intentOutput,
          abortSignal: signal,
          config: { maxOutputTokens: 320, store: false },
        });
        accountUsage(plan.usage);
        intent = creatorIntentSchema.parse(plan.output);
      } catch {
        signal.throwIfAborted();
        costComplete = false;
        return reply('Nie udało się ustalić, co mam zrobić w tej turze. Spróbuj ponownie.');
      }
      if (hasPendingApproval && intent.action === 'reject') return reply('Propozycja odrzucona.');
      const { confirming, editingRequested, canWrite, canPropose, searchAllowed } =
        creatorTurnPermissions(intent, {
          pendingApproval: hasPendingApproval,
          webSearch,
          emptyNewDraft,
        });
      const approvalLinks = confirming ? (state.approvalLinks ?? []) : [];
      const useResearchSources =
        !['approve', 'reject'].includes(intent.action) &&
        intent.useResearch &&
        researchLinks.length > 0;
      const searchDomains = searchAllowed ? scopedDomains : [];
      const searchSites =
        searchAllowed && !searchDomains.length ? namedSearchSites(message, intent.searchSites) : [];
      const sourceLinks = searchAllowed && scopedDomains.length ? [] : currentLinks;
      const links = [
        ...new Set([...sourceLinks, ...approvalLinks, ...researchLinks, ...recentUserLinks]),
      ].slice(0, searchAllowed ? Math.max(sourceLinks.length, MAX_CHAT_LINKS - 3) : MAX_CHAT_LINKS);
      const requiredLinks = sourceLinks.length
        ? sourceLinks
        : confirming
          ? approvalLinks
          : useResearchSources && editingRequested
            ? researchLinks
            : [];
      const requiredSource = Boolean(sources && intent.useAttachments);
      maxSteps = requiredSource || links.length || searchAllowed ? MAX_SOURCE_STEPS : MAX_STEPS;

      const reportSource = (event) => {
        if (event.type === 'source') lastSourceResult = event.text;
        return send(event);
      };
      const analyzePdf = (prompt) =>
        ai.generate({
          model: vertexAI.model(MODEL),
          system: sourceSystem,
          prompt,
          output: sourceOutput,
          abortSignal: signal,
          config: { maxOutputTokens: 1600, store: false },
        });
      const sourceTools = sources
        ? creatorAiSourceTools({
            ai,
            sources,
            evidence,
            signal,
            send: reportSource,
            accountUsage,
            analyze: analyzePdf,
          })
        : [];
      linkReader =
        links.length || searchAllowed
          ? creatorAiLinkTool({
              ai,
              links,
              signal,
              send: reportSource,
              accountUsage,
              analyzePdfUrl: (url, question) => analyzePublicPdf(pdfAuth, url, question, signal),
              analyzeUrl: (url, question) =>
                ai.generate({
                  model: vertexAI.model(MODEL),
                  system: sourceUrlSystem,
                  prompt: sourceUrlPrompt(url, question),
                  abortSignal: signal,
                  config: { maxOutputTokens: 1600, store: false, tools: [{ urlContext: {} }] },
                }),
            })
          : null;
      search = creatorAiSearch({
        enabled: searchAllowed,
        registerPublications: (publications) => discoveredPublications.push(...publications),
        registerLinks: (urls) =>
          urls.flatMap((url) => {
            if (!links.includes(url) && links.length < MAX_CHAT_LINKS) links.push(url);
            const index = links.indexOf(url);
            if (index < 0) return [];
            discoveredLinks.push(url);
            return [{ url }];
          }),
        ai,
        message,
        previousQueries: searchContext,
        domains: searchDomains,
        siteNames: searchSites,
        signal,
        send,
        accountUsage,
        generate: (query) =>
          ai.generate({
            model: vertexAI.model(MODEL),
            system: searchSystem,
            prompt: query,
            abortSignal: signal,
            config: { maxOutputTokens: 900, store: false, tools: [{ googleSearch: {} }] },
          }),
      });
      const readTools = [...sourceTools, ...(linkReader ? [linkReader.tool] : [])];
      const linksToVerify = () => {
        if (confirming || sourceLinks.length) return requiredLinks;
        return editingRequested ? [...requiredLinks, ...discoveredLinks] : requiredLinks;
      };
      const missingEvidence = () =>
        (requiredSource && !evidence.found) ||
        (linksToVerify().length > 0 && !linkReader.found(linksToVerify()));
      const editDraft = ai.dynamicTool(editToolConfig, (input) => {
        // Genkit can dispatch several tools in parallel. Keep draft writes in
        // request order, with a separate queue for each administrator's turn.
        pendingWrites = pendingWrites.then(async () => {
          signal.throwIfAborted();
          const patch = draftDataSchema.safeParse(input);
          if (!patch.success || !Object.keys(patch.data).length)
            return { ok: false, error: 'Nieprawidłowe pola szkicu.' };
          const attachments = patch.data.mentions?.filter(
            (mention) => !links.includes(publicSourceUrl(mention.sourceUrl)),
          );
          if (
            (linksToVerify().length > 0 && !linkReader.found(linksToVerify())) ||
            (linkReader &&
              !linkReader.permitsMentions(
                patch.data,
                draft.data,
                linksToVerify(),
                requiredSource,
              )) ||
            (sources &&
              !(await evidence.permitsMentions(
                { mentions: attachments },
                draft.data,
                requiredSource,
                sources,
              )))
          )
            return {
              ok: false,
              error:
                'Wzmianka potrzebuje odczytanego fragmentu: podaj źródło, adres źródła internetowego, numer strony PDF-u oraz odnalezioną treść.',
            };
          if (writes >= MAX_WRITES)
            throw new CreatorTurnLimit('Osiągnięto limit zapisów w tej odpowiedzi.');
          await send({ type: 'progress', text: 'Zapisuję zmiany w szkicu.' });
          signal.throwIfAborted();
          let data;
          try {
            data = await patchCreatorAiDraft(db, id, patch.data, signal);
          } catch (error) {
            if (error.code !== 'invalid-argument') throw error;
            return { ok: false, error: 'Zmiana nie spełnia zasad zapisu szkicu lub materiału.' };
          }
          writes++;
          draft.data = data;
          await send({ type: 'saved', data });
          return { ok: true };
        });
        return pendingWrites;
      });

      // Runs before Genkit dispatches tools, once for each logical model step.
      const trackModelStep = async (modelRequest, options, next) => {
        signal.throwIfAborted();
        if (encoder.encode(JSON.stringify(modelRequest.messages)).byteLength > MAX_CONTEXT_BYTES)
          throw new CreatorTurnLimit(
            'Szkic lub rozmowa są zbyt obszerne, aby kontynuować w tym zadaniu.',
          );

        modelStep++;
        let response;
        try {
          response = await next(modelRequest, options);
        } catch (error) {
          if (retriedInvalidJson || signal.aborted || !isInvalidModelJson(error)) throw error;
          retriedInvalidJson = true;
          costComplete = false;
          await send({ type: 'progress', text: 'Ponawiam krok po błędzie formatu odpowiedzi AI.' });
          console.info('Creator AI: retrying invalid model JSON', { modelStep });
          response = await next(
            {
              ...modelRequest,
              messages: modelRequest.messages.map((item) =>
                item.role === 'system'
                  ? {
                      ...item,
                      content: [
                        ...item.content,
                        {
                          text: invalidToolJsonPrompt,
                        },
                      ],
                    }
                  : item,
              ),
            },
            options,
          );
        }

        accountUsage(response.usage);

        const modelMessage = response.message ?? response.candidates?.[0]?.message;
        const approvalPart = modelMessage?.content.find(
          (part) => part.toolRequest?.name === approvalToolConfig.name,
        );
        if (!approvalPart) return response;
        if (missingEvidence()) {
          const sourceRequests = modelMessage.content.filter((part) =>
            [...readTools, ...(search ? [search.tool] : [])].some(
              (tool) => tool.__action.name === part.toolRequest?.name,
            ),
          );
          if (sourceRequests.length)
            return { ...response, message: { ...modelMessage, content: sourceRequests } };
          throw new CreatorTurnLimit(noEvidence().text);
        }
        const plan = approvalInput.safeParse(approvalPart.toolRequest.input);
        if (!plan.success)
          throw new CreatorTurnLimit('AI nie przygotowało czytelnego planu. Ponów polecenie.');
        const citedLinks = chatSourceLinks(plan.data.proposal);
        if (
          linksToVerify().length &&
          (!citedLinks.length || citedLinks.some((url) => !linkReader.found([url])))
        ) {
          throw new CreatorTurnLimit(
            'Nie udało się potwierdzić fragmentów dla wszystkich proponowanych wzmianek. Szczegóły odczytu są dostępne przy odpowiedzi.',
          );
        }
        approval = plan.data.proposal;
        approvalSourceLinks = citedLinks.filter((url) => linkReader?.found([url]));
        // A pause must win over every other tool in the same model response.
        return {
          ...response,
          message: {
            ...modelMessage,
            content: modelMessage.content.filter(
              (part) => !part.toolRequest || part === approvalPart,
            ),
          },
        };
      };

      const creatorTurn = generateMiddleware({ name: 'creator-turn' }, () => ({
        model: trackModelStep,
        tool: (part, options, next) => {
          const { name, ref, input } = part.toolRequest;
          if (name === editToolConfig.name && !draftDataSchema.safeParse(input).success) {
            return {
              toolResponse: {
                name,
                ref,
                output: { ok: false, error: 'Nieprawidłowe pola szkicu.' },
              },
            };
          }
          return next(part, options);
        },
      }));
      const generated = ai.generateStream({
        model: vertexAI.model(MODEL),
        system: conversationPrompt({
          draft,
          links,
          researchLinks,
          publications: state.publications ?? [],
          previouslyReadLinks,
          useResearchSources,
          emptyNewDraft,
          searchEnabled: !!search,
          onlyResearch: intent.action === 'research',
          confirming,
          proposalOnly: canPropose && !canWrite,
          searchDeferred: !!webSearch && !searchAllowed,
          searchDomains,
          searchSites,
        }),
        messages,
        tools: [
          ...(canWrite ? [editDraft] : []),
          ...(canPropose ? [askForApproval] : []),
          ...readTools,
          ...(search ? [search.tool] : []),
        ],
        maxTurns: maxSteps - 1,
        use: [creatorTurn()],
        abortSignal: signal,
        config: { maxOutputTokens: 4096, store: false },
      });
      const [response] = await Promise.all([
        generated.response,
        (async () => {
          for await (const chunk of generated.stream) onChunk(chunk);
        })(),
      ]);
      turn.modelMessages = (response.request?.messages ?? messages).filter(
        ({ role }) => role !== 'system',
      );
      if (approval && response.finishReason === 'interrupted') return approvalReply();
      if (missingEvidence() && (editingRequested || !searchAllowed)) return noEvidence();
      return reply(response.text);
    } catch (error) {
      if (error instanceof CreatorTurnLimit) return reply(error.message);
      // Genkit counts tool rounds and stops before running tools in the last
      // model response. An approval request in that response can still be shown.
      if (error instanceof GenerationAbortedError && !signal.aborted && modelStep === maxSteps)
        return approval
          ? approvalReply()
          : reply('Osiągnięto limit kroków w tej odpowiedzi. Sprawdź zapisany szkic.');
      console.warn('Creator AI: turn failed', {
        modelStep,
        retriedInvalidJson,
        aborted: signal.aborted,
        invalidModelJson: isInvalidModelJson(error),
      });
      throw new HttpsError('unavailable', 'AI nie ukończyło pracy. Sprawdź aktualny szkic.');
    }
  }

  return async (db, request, send, connectionSignal, openSources) => {
    checkAccess(request);
    const parsed = aiChatRequestSchema.safeParse(request.data);
    if (!parsed.success) throw new HttpsError('invalid-argument', 'Nieprawidłowe polecenie AI.');
    if (!runtime) {
      if (!metrics) disableGenkitOTelInitialization();
      const ai = genkit({
        plugins: [
          vertexAI({
            projectId: PROJECT,
            location: 'global',
            ...(authClient ? { googleAuth: { authClient, projectId: PROJECT } } : {}),
          }),
        ],
      });
      runtime = {
        ai,
        askForApproval: ai.defineInterrupt(approvalToolConfig),
        conversations: createCreatorConversations(ai),
      };
    }
    const { id, conversationId, message } = parsed.data;
    const signal = AbortSignal.any([
      AbortSignal.timeout(80_000),
      ...(connectionSignal ? [connectionSignal] : []),
    ]);
    const result = await runtime.conversations({
      owner: request.auth.uid,
      id,
      conversationId,
      message,
      signal,
      send,
      run: (session, onChunk, turn) =>
        runTurn(db, parsed.data, send, signal, openSources, session, onChunk, turn),
    });
    return aiChatReplySchema.parse(result);
  };
}

export const runCreatorAi = createCreatorAi();
