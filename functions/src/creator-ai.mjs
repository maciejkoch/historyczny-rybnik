import { generateMiddleware, genkit } from 'genkit/beta';
import { disableGenkitOTelInitialization } from 'genkit/tracing';
import { vertexAI } from '@genkit-ai/google-genai';
import { HttpsError } from 'firebase-functions/v2/https';
import { z } from 'zod';
import { authorizeCreator, patchCreatorAiDraft, readCreatorAiDraft } from './creator.mjs';
import { draftDataSchema } from './contracts/creator.mjs';
import { creatorAiSourceTools, sourceAnalysisSchema } from './creator-ai-sources.mjs';
import {
  chatSourceLinks,
  creatorAiLinkTool,
  homepageDomains,
  MAX_CHAT_LINKS,
} from './creator-ai-links.mjs';
import {
  createCreatorConversations,
  creatorConversationSources,
} from './creator-ai-conversations.mjs';
import { creatorAiSearch } from './creator-ai-search.mjs';
import { CREATOR_MODEL_ID, CREATOR_MODELS } from './creator-ai-models.mjs';
import { attachmentSchema, creatorAiScanTools } from './creator-ai-scans.mjs';
import { conversationPrompt, invalidToolJsonPrompt } from './creator-prompts/conversation.mjs';
import { editDraftDescription } from './creator-prompts/editing.mjs';
import { searchSystem } from './creator-prompts/search.mjs';
import { sourceSystem, sourceUrlPrompt, sourceUrlSystem } from './creator-prompts/sources.mjs';
import { aiChatRequestSchema, aiChatResultSchema } from './contracts/creator-ai.mjs';

import { saveCreatorAiTurn } from './creator-ai-history.mjs';

const PROJECT = 'historyczny-rybnik';
const { rates, config } = CREATOR_MODELS[CREATOR_MODEL_ID];
const model = vertexAI.model(CREATOR_MODEL_ID, config);
const sourceOutput = { jsonSchema: z.toJSONSchema(sourceAnalysisSchema, { target: 'draft-07' }) };
class CreatorTurnError extends Error {}

const scanEditSchema = draftDataSchema.extend({ attachMaterial: attachmentSchema.optional() });

function isInvalidModelJson(error) {
  return error instanceof Error && error.message.includes('Model generated invalid JSON syntax');
}

const modelErrorStatuses = new Set([
  'ABORTED',
  'DEADLINE_EXCEEDED',
  'FAILED_PRECONDITION',
  'INTERNAL',
  'INVALID_ARGUMENT',
  'NOT_FOUND',
  'PERMISSION_DENIED',
  'RESOURCE_EXHAUSTED',
  'UNAUTHENTICATED',
  'UNAVAILABLE',
]);

function modelErrorCategory(error) {
  if (modelErrorStatuses.has(error?.status)) return error.status;
  if (error?.name === 'AbortError') return 'ABORTED';
  if (error instanceof Error && error.message.startsWith('Failed to fetch from https://'))
    return 'TRANSPORT';
  return 'UNKNOWN';
}

function estimateModelCost(usage) {
  if (typeof usage?.inputTokens !== 'number' || typeof usage.outputTokens !== 'number') return null;
  const cached = Math.min(usage.cachedContentTokens ?? 0, usage.inputTokens);
  return (
    ((usage.inputTokens - cached + (usage.custom?.toolUseTokens ?? 0)) * rates.input +
      cached * rates.cachedInput +
      (usage.outputTokens + (usage.thoughtsTokens ?? 0)) * rates.output) /
    1_000_000
  );
}

export function createCreatorAi({
  authClient,
  checkAccess = authorizeCreator,
  metrics = false,
  modelPlugin = vertexAI,
} = {}) {
  let runtime;
  async function runTurn(
    db,
    input,
    send,
    connectionSignal,
    openSources,
    bucket,
    session,
    onChunk,
    turn,
  ) {
    const { id, message, webSearch } = input;
    const messages = session.getMessages();
    const draft = await readCreatorAiDraft(db, id);
    const currentLinks = chatSourceLinks(message);
    const { links: historyLinks, previousQueries } = creatorConversationSources(messages);
    const links = [...new Set([...currentLinks, ...historyLinks])].slice(0, MAX_CHAT_LINKS);
    const hasContent = (value) => {
      if (typeof value === 'string') return Boolean(value.trim());
      if (typeof value === 'boolean' || typeof value === 'number') return true;
      return value !== null && typeof value === 'object' && Object.values(value).some(hasContent);
    };
    const { location, ...content } = draft.data;
    const isEmptyNewDraft =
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
    let pendingWrites = Promise.resolve();
    let retriedInvalidJson = false;
    let modelStep = 0;
    let search;
    let scans;
    const reply = (text) => ({
      text: text.trim() ? text : 'AI nie przygotowało odpowiedzi.',
      costUsd,
      costComplete,
      ...(search?.queries !== undefined ? { searchQueries: search.queries } : {}),
    });
    const write = ({ attachMaterial, ...patch }) => {
      pendingWrites = pendingWrites.then(async () => {
        signal.throwIfAborted();
        const generated = attachMaterial && scans?.generated.get(attachMaterial.materialId);
        if (attachMaterial && (!generated || generated.state === 'unknown'))
          return { ok: false, error: 'Wygenerowany materiał jest niedostępny w tej odpowiedzi.' };
        await send({ type: 'progress', text: 'Zapisuję zmiany w szkicu.' });
        let data;
        try {
          data = await patchCreatorAiDraft(
            db,
            id,
            patch,
            draft.data,
            signal,
            generated && { material: generated.material, mentionId: attachMaterial.mentionId },
          );
        } catch (error) {
          if (
            generated?.state === 'pending' &&
            !['failed-precondition', 'invalid-argument', 'not-found'].includes(error.code)
          )
            generated.state = 'unknown';
          if (error.code === 'failed-precondition') {
            throw new CreatorTurnError('Szkic się zmienił. Odśwież go i ponów polecenie.');
          }
          if (error.code !== 'invalid-argument') throw error;
          return { ok: false, error: 'Zmiana nie spełnia zasad zapisu szkicu lub materiału.' };
        }
        if (generated) generated.state = 'attached';
        draft.data = data;
        await send({ type: 'saved', data });
        return { ok: true };
      });
      return pendingWrites;
    };
    try {
      const sources = openSources?.(id);
      const { ai } = runtime;
      scans =
        sources &&
        bucket &&
        creatorAiScanTools({
          ai,
          sources,
          bucket,
          signal,
          send,
          accountUsage,
          model,
        });
      const editSchema = scans ? scanEditSchema : draftDataSchema;
      await send({ type: 'progress', text: 'Analizuję szkic i polecenie.' });
      const analyzePdf = (prompt) =>
        ai.generate({
          model,
          system: sourceSystem,
          prompt,
          output: sourceOutput,
          abortSignal: signal,
          config: { maxOutputTokens: 1600, store: false },
        });
      const sourceTools = sources
        ? creatorAiSourceTools({
            ai,
            draftId: id,
            sources,
            signal,
            send,
            accountUsage,
            analyze: analyzePdf,
          })
        : [];
      const linkReader =
        links.length || webSearch
          ? creatorAiLinkTool({
              ai,
              links,
              signal,
              send,
              accountUsage,
              analyzeUrl: (url, question) =>
                ai.generate({
                  model,
                  system: sourceUrlSystem,
                  prompt: sourceUrlPrompt(url, question),
                  output: sourceOutput,
                  abortSignal: signal,
                  config: { maxOutputTokens: 1600, store: false, tools: [{ urlContext: {} }] },
                }),
            })
          : null;
      search = creatorAiSearch({
        enabled: webSearch,
        registerLinks: (results) => {
          for (const { url } of results) {
            if (!links.includes(url)) links.push(url);
          }
        },
        ai,
        message,
        previousQueries,
        domains: homepageDomains(currentLinks),
        signal,
        send,
        accountUsage,
        generate: (query) =>
          ai.generate({
            model,
            system: searchSystem,
            prompt: query,
            abortSignal: signal,
            config: { maxOutputTokens: 900, store: false, tools: [{ googleSearch: {} }] },
          }),
      });
      const editDraft = ai.dynamicTool(
        {
          name: 'editDraft',
          description: editDraftDescription,
          inputJsonSchema: z.toJSONSchema(editSchema, { target: 'draft-07' }),
        },
        write,
      );

      // Runs before Genkit dispatches tools, once for each logical model step.
      const trackModelStep = async (modelRequest, options, next) => {
        signal.throwIfAborted();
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
          console.info('Creator AI: retrying invalid model JSON', { draftId: id, modelStep });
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

        return response;
      };

      const creatorTurn = generateMiddleware({ name: 'creator-turn' }, () => ({
        model: trackModelStep,
        tool: (part, options, next) => {
          const { name, ref, input } = part.toolRequest;
          if (name !== 'editDraft') return next(part, options);
          const parsed = editSchema.safeParse(input);
          if (!parsed.success || !Object.keys(parsed.data).length) {
            return {
              toolResponse: {
                name,
                ref,
                output: { ok: false, error: 'Nieprawidłowe pola szkicu.' },
              },
            };
          }
          return next(
            { ...part, toolRequest: { ...part.toolRequest, input: parsed.data } },
            options,
          );
        },
      }));
      const generated = ai.generateStream({
        model,
        system: conversationPrompt(draft.data, isEmptyNewDraft, Boolean(scans)),
        messages,
        tools: [
          editDraft,
          ...sourceTools,
          ...(scans?.tools ?? []),
          ...(linkReader ? [linkReader.tool] : []),
          ...(search ? [search.tool] : []),
        ],
        // Genkit defaults to five tool rounds when maxTurns is omitted.
        maxTurns: Infinity,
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
      return reply(response.text);
    } catch (error) {
      if (error instanceof CreatorTurnError) return reply(error.message);
      console.warn('Creator AI: turn failed', {
        draftId: id,
        modelStep,
        retriedInvalidJson,
        aborted: signal.aborted,
        invalidModelJson: isInvalidModelJson(error),
        category: modelErrorCategory(error),
      });
      throw new HttpsError('unavailable', 'AI nie ukończyło pracy. Sprawdź aktualny szkic.');
    } finally {
      if (scans) {
        await pendingWrites.catch(() => {});
        await scans.cleanup();
      }
    }
  }

  return async (db, request, send, connectionSignal, openSources, bucket) => {
    checkAccess(request);
    const parsed = aiChatRequestSchema.safeParse(request.data);
    if (!parsed.success) throw new HttpsError('invalid-argument', 'Nieprawidłowe polecenie AI.');
    if (!runtime) {
      if (!metrics) disableGenkitOTelInitialization();
      const ai = genkit({
        plugins: [
          modelPlugin({
            projectId: PROJECT,
            location: 'global',
            ...(authClient ? { googleAuth: { authClient, projectId: PROJECT } } : {}),
          }),
        ],
      });
      runtime = {
        ai,
        conversations: createCreatorConversations(ai),
      };
    }
    const { id, message, includeHistory } = parsed.data;
    const signal = connectionSignal ?? new AbortController().signal;
    const { history, ...result } = await saveCreatorAiTurn(
      db,
      request.auth.uid,
      id,
      message,
      signal,
      async (messages) => {
        let saved = false;
        const sources = [];
        const sendEvent = (event) => {
          if (event.type === 'saved') saved = true;
          if (event.type === 'source') sources.push(event);
          return send(event);
        };
        const turn = await runtime.conversations({
          messages,
          message,
          signal,
          send: sendEvent,
          run: (session, onChunk, turn) =>
            runTurn(
              db,
              parsed.data,
              sendEvent,
              signal,
              openSources,
              bucket,
              session,
              onChunk,
              turn,
            ),
        });
        return { ...turn, saved, sources };
      },
    );
    return aiChatResultSchema.parse(includeHistory ? { ...result, history } : result);
  };
}

export const runCreatorAi = createCreatorAi();
