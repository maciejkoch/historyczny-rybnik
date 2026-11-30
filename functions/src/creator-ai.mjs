import { isDeepStrictEqual } from 'node:util';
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
  PUBLISHER_LINKS_HEADING,
  publicSourceUrl,
  READ_LINKS_HEADING,
  SEARCH_LINKS_HEADING,
} from './creator-ai-links.mjs';
import {
  createCreatorConversations,
  creatorConversationSources,
} from './creator-ai-conversations.mjs';
import { creatorAiSearch } from './creator-ai-search.mjs';
import { createSourceEvidence } from './creator-ai-source-evidence.mjs';
import { approvedDraftPatch } from './creator-ai-approval.mjs';
import { conversationPrompt, invalidToolJsonPrompt } from './creator-prompts/conversation.mjs';
import {
  approvalDescription,
  approvalProposalDescription,
  editDraftDescription,
} from './creator-prompts/editing.mjs';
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
const sourceOutput = { jsonSchema: z.toJSONSchema(sourceAnalysisSchema, { target: 'draft-07' }) };
const encoder = new TextEncoder();
const approvalInput = z.strictObject({
  proposal: z
    .string()
    .min(1)
    .max(AI_MESSAGE_LIMIT)
    .refine((text) => text.trim().length > 0)
    .describe(approvalProposalDescription),
  patch: draftDataSchema,
});
const approvalFields = z.strictObject({
  fields: z.array(z.enum(Object.keys(draftDataSchema.shape))).optional(),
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
    const messages = session.getMessages();
    const pendingApproval = session.getCustom()?.pendingApproval ?? null;
    const rejected = message === 'Odrzucam przedstawiony plan.';
    const explicitlyApproved = message === 'Zatwierdzam przedstawiony plan.';
    turn.pendingApproval = rejected ? null : pendingApproval;
    const draft = await readCreatorAiDraft(db, id);
    const sources = openSources?.(id);
    const currentLinks = chatSourceLinks(message);
    const { links: historyLinks, previousQueries } = creatorConversationSources(messages);
    const proposalLinks =
      pendingApproval?.patch.mentions
        ?.filter(
          (mention) =>
            !isDeepStrictEqual(
              mention,
              pendingApproval.baseline.mentions?.find(({ id }) => id === mention.id),
            ),
        )
        .map(({ sourceUrl }) => publicSourceUrl(sourceUrl)) ?? [];
    const links = [
      ...new Set([...proposalLinks, ...currentLinks, ...historyLinks].filter(Boolean)),
    ].slice(0, MAX_CHAT_LINKS);
    const maxSteps = sources || links.length || webSearch ? MAX_SOURCE_STEPS : MAX_STEPS;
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
    let approvedPatch;
    let linkReader;
    let search;
    const reply = (text, proposal = false) => {
      const citations = linkReader?.citations() ?? [];
      if (!proposal) {
        text = text.split(
          /\n(?:\*\*)?(?:Odczytane źródła|Źródła znalezione w Google|Bezpośrednie adresy wydawców)(?:\*\*)?\s*(?=\n|$)/u,
        )[0];
      }
      text = text.trim();
      turn.assistantText = text;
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
      if (!proposal && !withinLimit && suffix.length <= AI_MESSAGE_LIMIT - 100) {
        text = 'Odpowiedź AI jest za długa. Poproś o krótszą odpowiedź.';
      }
      if (text.trim() && text.length + suffix.length <= AI_MESSAGE_LIMIT) text += suffix;
      return {
        text:
          text.length <= AI_MESSAGE_LIMIT
            ? text.trim() || 'AI nie przygotowało odpowiedzi.'
            : 'Odpowiedź AI jest za długa. Poproś o krótszą odpowiedź.',
        approval: Boolean(turn.pendingApproval),
        costUsd,
        costComplete,
        ...(search?.queries !== undefined ? { searchQueries: search.queries } : {}),
      };
    };
    const approvalReply = () => {
      turn.pendingApproval = approval;
      return reply(approval.proposal, true);
    };

    try {
      if (!pendingApproval && (rejected || explicitlyApproved))
        return reply('Nie ma oczekującej propozycji zmian.');
      if (rejected) return reply('Propozycja odrzucona.');
      const { ai, askForApproval } = runtime;
      await send({ type: 'progress', text: 'Analizuję szkic i polecenie.' });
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
            send,
            accountUsage,
            analyze: analyzePdf,
          })
        : [];
      linkReader =
        links.length || webSearch
          ? creatorAiLinkTool({
              ai,
              links,
              signal,
              send,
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
        enabled: webSearch && !explicitlyApproved,
        canSearch: () => !approvedPatch,
        registerLinks: (urls) =>
          urls.flatMap((url) => {
            if (!links.includes(url) && links.length < MAX_CHAT_LINKS) links.push(url);
            return links.includes(url) ? [{ url }] : [];
          }),
        ai,
        message,
        previousQueries,
        domains: homepageDomains(currentLinks),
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
      const sourceError = async (patch) => {
        const mentions = (patch.mentions ?? []).filter(
          (mention) =>
            !isDeepStrictEqual(
              mention,
              draft.data.mentions?.find(({ id }) => id === mention.id),
            ),
        );
        const publicMentions = mentions.filter((mention) => mention.sourceUrl);
        const unverified = publicMentions
          .map(({ sourceUrl }) => publicSourceUrl(sourceUrl))
          .filter((url) => !url || !links.includes(url) || !linkReader?.found([url]));
        if (
          unverified.length ||
          (publicMentions.length &&
            !linkReader?.permitsMentions({ mentions: publicMentions }, draft.data, links))
        )
          return 'Odczytaj wskazany adres źródła i sprawdź fragment oraz numer strony PDF-u przed zapisem.';
        const attachments = mentions.filter((mention) => !mention.sourceUrl);
        if (
          sources &&
          !(await evidence.permitsMentions({ mentions: attachments }, draft.data, false, sources))
        )
          return 'Odczytaj wskazany załącznik i sprawdź fragment oraz numer strony przed zapisem.';
        return null;
      };
      const write = (patch) => {
        pendingWrites = pendingWrites.then(async () => {
          signal.throwIfAborted();
          const invalidSource = await sourceError(patch);
          if (invalidSource) return { ok: false, error: invalidSource };
          if (writes >= MAX_WRITES)
            throw new CreatorTurnLimit('Osiągnięto limit zapisów w tej odpowiedzi.');
          await send({ type: 'progress', text: 'Zapisuję zmiany w szkicu.' });
          let data;
          try {
            data = await patchCreatorAiDraft(db, id, patch, draft.data, signal);
          } catch (error) {
            if (error.code === 'failed-precondition') {
              turn.pendingApproval = null;
              throw new CreatorTurnLimit('Szkic się zmienił. Odśwież go i ponów polecenie.');
            }
            if (error.code !== 'invalid-argument') throw error;
            return { ok: false, error: 'Zmiana nie spełnia zasad zapisu szkicu lub materiału.' };
          }
          writes++;
          draft.data = data;
          await send({ type: 'saved', data });
          return { ok: true };
        });
        return pendingWrites;
      };
      const editDraft = ai.dynamicTool(editToolConfig, (input) => {
        const parsed = draftDataSchema.safeParse(input);
        if (!parsed.success || !Object.keys(parsed.data).length)
          return { ok: false, error: 'Nieprawidłowe pola szkicu.' };
        return write(parsed.data);
      });
      const applyApprovedDraftEdit = ai.dynamicTool(
        {
          name: 'applyApprovedDraftEdit',
          description:
            'Zapisz wyłącznie pola oczekującej propozycji zatwierdzone przez użytkownika w bieżącej wiadomości.',
          inputJsonSchema: z.toJSONSchema(approvalFields, { target: 'draft-07' }),
        },
        async () => {
          if (!turn.pendingApproval || writes || !approvedPatch)
            return { ok: false, error: 'Brak zgody na zapis tej propozycji.' };
          const result = await write(approvedPatch);
          if (result.ok) {
            turn.pendingApproval = null;
            approvedPatch = null;
          }
          return result;
        },
      );
      const discardDraftEdit = ai.dynamicTool(
        {
          name: 'discardDraftEdit',
          description: 'Odrzuć oczekującą propozycję na prośbę użytkownika.',
          inputJsonSchema: z.toJSONSchema(z.strictObject({}), { target: 'draft-07' }),
        },
        () => {
          if (modelStep !== 1 || explicitlyApproved)
            return { ok: false, error: 'Brak decyzji o odrzuceniu propozycji.' };
          turn.pendingApproval = null;
          approvedPatch = null;
          return { ok: true };
        },
      );

      // Runs before Genkit dispatches tools, once for each logical model step.
      const trackModelStep = async (modelRequest, options, next) => {
        signal.throwIfAborted();
        if (encoder.encode(JSON.stringify(modelRequest.messages)).byteLength > MAX_CONTEXT_BYTES)
          throw new CreatorTurnLimit(
            'Szkic lub rozmowa są zbyt obszerne, aby kontynuować w tym zadaniu.',
          );

        modelStep++;
        turn.modelMessages = modelRequest.messages.filter(({ role }) => role !== 'system');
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
        const decisions = modelMessage?.content.filter(({ toolRequest }) =>
          ['applyApprovedDraftEdit', 'discardDraftEdit'].includes(toolRequest?.name),
        );
        if (!approvalPart) {
          const decision = decisions?.[0]?.toolRequest;
          if (decision?.name === 'applyApprovedDraftEdit' && modelStep === 1) {
            const parsed = approvalFields.safeParse(decision.input);
            if (parsed.success) {
              approvedPatch = approvedDraftPatch(
                pendingApproval,
                draft.data,
                explicitlyApproved ? [] : (parsed.data.fields ?? []),
              );
            }
          }
          if (decisions?.length > 1)
            return {
              ...response,
              message: {
                ...modelMessage,
                content: modelMessage.content.filter((part) => part === decisions[0]),
              },
            };
          return response;
        }
        const plan = approvalInput.safeParse(approvalPart.toolRequest.input);
        if (!plan.success || !Object.keys(plan.data.patch).length)
          throw new CreatorTurnLimit('AI nie przygotowało czytelnego planu. Ponów polecenie.');
        const invalidSource = await sourceError(plan.data.patch);
        if (invalidSource) {
          const sourceRequests = modelMessage.content.filter((part) =>
            [...readTools, ...(search ? [search.tool] : [])].some(
              (tool) => tool.__action.name === part.toolRequest?.name,
            ),
          );
          if (sourceRequests.length)
            return { ...response, message: { ...modelMessage, content: sourceRequests } };
          throw new CreatorTurnLimit(invalidSource);
        }
        approval = {
          ...plan.data,
          baseline: Object.fromEntries(
            Object.keys(plan.data.patch).map((field) => [field, draft.data[field]]),
          ),
        };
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
        system: conversationPrompt(draft.data),
        messages,
        tools: [
          ...(emptyNewDraft && !pendingApproval ? [editDraft] : []),
          askForApproval,
          ...(pendingApproval ? [applyApprovedDraftEdit, discardDraftEdit] : []),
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
