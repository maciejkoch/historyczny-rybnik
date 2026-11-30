import { performance } from 'node:perf_hooks';
import { z } from 'zod';
import { searchWebDescription } from './creator-prompts/search.mjs';
import { publicSourceUrl } from './creator-ai-links.mjs';

const searchInput = z.strictObject({});

function searchResults(response) {
  const steps = response.raw?.steps;
  if (!Array.isArray(steps)) return { queries: null, sources: [] };
  let queries = 0;
  const sources = new Map();
  for (const step of steps) {
    if (step.type === 'google_search_call') queries += step.arguments?.queries?.length ?? 0;
    if (step.type !== 'model_output') continue;
    for (const part of step.content ?? []) {
      for (const annotation of part.annotations ?? []) {
        if (annotation.type !== 'url_citation') continue;
        const url = publicSourceUrl(annotation.url);
        if (!url || sources.has(url)) continue;
        const title = /^[\p{L}\p{N} .-]{1,100}$/u.test(annotation.title ?? '')
          ? annotation.title
          : new URL(url).hostname;
        sources.set(url, title);
      }
    }
  }
  const retrieved = steps.some((step) => step.type === 'google_search_result' && !step.is_error);
  return {
    queries,
    sources: retrieved ? [...sources].slice(0, 3).map(([url, title]) => ({ url, title })) : [],
  };
}

export function creatorAiSearch({ enabled, ai, message, signal, send, generate, accountUsage }) {
  if (!enabled) return null;
  let started = false;
  let queries = null;
  let sources = [];
  // Use only the current message. The model cannot forward draft or attachment content.
  const query = message
    .replace(/https?:\/\/\S+/giu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, 400);

  const tool = ai.dynamicTool(
    {
      name: 'searchWeb',
      description: searchWebDescription,
      inputJsonSchema: z.toJSONSchema(searchInput, { target: 'draft-07' }),
    },
    async (input) => {
      signal.throwIfAborted();
      if (!searchInput.safeParse(input).success || query.length < 3) {
        return { ok: false, error: 'Wpisz w wiadomości publiczny temat, którego mam szukać.' };
      }
      if (started)
        return { ok: false, error: 'Wyszukiwanie było już uruchomione w tej odpowiedzi.' };
      started = true;
      await send({ type: 'progress', text: 'Szukam publicznych źródeł w Google.' });
      signal.throwIfAborted();
      const start = performance.now();
      let response;
      try {
        response = await generate(query);
        ({ queries, sources } = searchResults(response));
      } catch {
        // The provider may have executed queries even when it did not return a response.
      }
      const usage = response?.usage;
      const costUsd = accountUsage(usage && { ...usage, custom: undefined });
      signal.throwIfAborted();
      const text = response?.text?.trim().slice(0, 2400);
      const status = !response
        ? 'Nie udało się wykonać wyszukiwania w Google.'
        : sources.length && text
          ? 'Google znalazł źródła do odpowiedzi.'
          : 'Google nie zwrócił źródeł, które można wskazać w odpowiedzi.';
      await send({
        type: 'source',
        text: status,
        usage: {
          inputTokens: usage?.inputTokens ?? null,
          cachedInputTokens:
            usage?.inputTokens == null
              ? null
              : Math.min(usage.cachedContentTokens ?? 0, usage.inputTokens),
          elapsedMs: Math.round(performance.now() - start),
          costUsd,
        },
      });
      return sources.length && text ? { ok: true, text, sources } : { ok: false, error: status };
    },
  );
  return {
    tool,
    get queries() {
      return started ? queries : undefined;
    },
    citations: () => sources.map(({ url, title }) => `- [${title}](<${url}>)`),
  };
}
