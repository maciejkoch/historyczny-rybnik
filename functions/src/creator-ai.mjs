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
import { conversationPrompt, invalidToolJsonPrompt } from './creator-prompts/conversation.mjs';
import { editDraftDescription } from './creator-prompts/editing.mjs';
import { searchSystem } from './creator-prompts/search.mjs';
import { sourceSystem, sourceUrlPrompt, sourceUrlSystem } from './creator-prompts/sources.mjs';
import { aiChatRequestSchema, aiChatReplySchema } from './contracts/creator-ai.mjs';

const PROJECT = 'historyczny-rybnik';
const MODEL = 'gemini-3.5-flash-lite';
const sourceOutput = { jsonSchema: z.toJSONSchema(sourceAnalysisSchema, { target: 'draft-07' }) };
class CreatorTurnError extends Error {}

const editToolConfig = {
  name: 'editDraft',
  description: editDraftDescription,
  // Genkit's tool validator uses Ajv with the draft-07 metaschema.
  inputJsonSchema: z.toJSONSchema(draftDataSchema, { target: 'draft-07' }),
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

export function createCreatorAi({
  authClient,
  checkAccess = authorizeCreator,
  metrics = false,
  modelPlugin = vertexAI,
} = {}) {
  let runtime;
  async function runTurn(db, input, send, connectionSignal, openSources, session, onChunk, turn) {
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
    const reply = (text) => ({
      text: text.trim() ? text : 'AI nie przygotowało odpowiedzi.',
      costUsd,
      costComplete,
      ...(search?.queries !== undefined ? { searchQueries: search.queries } : {}),
    });
    const write = (patch) => {
      pendingWrites = pendingWrites.then(async () => {
        signal.throwIfAborted();
        await send({ type: 'progress', text: 'Zapisuję zmiany w szkicu.' });
        let data;
        try {
          data = await patchCreatorAiDraft(db, id, patch, draft.data, signal);
        } catch (error) {
          if (error.code === 'failed-precondition') {
            throw new CreatorTurnError('Szkic się zmienił. Odśwież go i ponów polecenie.');
          }
          if (error.code !== 'invalid-argument') throw error;
          return { ok: false, error: 'Zmiana nie spełnia zasad zapisu szkicu lub materiału.' };
        }
        draft.data = data;
        await send({ type: 'saved', data });
        return { ok: true };
      });
      return pendingWrites;
    };
    try {
      const sources = openSources?.(id);
      const { ai } = runtime;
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
                  model: vertexAI.model(MODEL),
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
            model: vertexAI.model(MODEL),
            system: searchSystem,
            prompt: query,
            abortSignal: signal,
            config: { maxOutputTokens: 900, store: false, tools: [{ googleSearch: {} }] },
          }),
      });
      const editDraft = ai.dynamicTool(editToolConfig, write);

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
          if (name !== editToolConfig.name) return next(part, options);
          const parsed = draftDataSchema.safeParse(input);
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
        model: vertexAI.model(MODEL),
        system: conversationPrompt(draft.data, isEmptyNewDraft),
        messages,
        tools: [
          editDraft,
          ...sourceTools,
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
    const { id, conversationId, message } = parsed.data;
    const signal = connectionSignal ?? new AbortController().signal;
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
