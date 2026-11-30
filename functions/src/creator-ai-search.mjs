import { performance } from 'node:perf_hooks';
import { z } from 'zod';
import { searchWebDescription } from './creator-prompts/search.mjs';
import { publicSourceUrl } from './creator-ai-links.mjs';

const searchInput = z.strictObject({
  focus: z.string().trim().min(3).max(200).optional(),
});
const MAX_SEARCH_CALLS = 3;
const MAX_SEARCH_RESULTS = 8;
const groundingOrigin = 'https://vertexaisearch.cloud.google.com';
const groundingPath = /^\/grounding-api-redirect\/[A-Za-z0-9_-]+={0,2}$/u;
const redirectStatuses = new Set([301, 302, 303, 307, 308]);

async function publisherAddress(url, signal, fetchRedirect) {
  const link = new URL(url);
  if (link.origin !== groundingOrigin || link.search || !groundingPath.test(link.pathname))
    return null;
  try {
    // Read Google's Location header without fetching the destination.
    const response = await fetchRedirect(link, {
      redirect: 'manual',
      signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]),
    });
    const destination = redirectStatuses.has(response.status)
      ? publicSourceUrl(response.headers.get('location'))
      : null;
    await response.body?.cancel();
    return destination && new URL(destination).origin !== groundingOrigin ? destination : null;
  } catch {
    return null;
  }
}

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
    sources: retrieved
      ? [...sources].slice(0, MAX_SEARCH_RESULTS).map(([url, title]) => ({ url, title }))
      : [],
  };
}

export function creatorAiSearch({
  enabled,
  canSearch = () => true,
  ai,
  message,
  previousQueries = [],
  domains = [],
  signal,
  send,
  generate,
  accountUsage,
  fetchRedirect = fetch,
  registerLinks,
}) {
  if (!enabled) return null;
  let calls = 0;
  let queries = 0;
  let queriesKnown = true;
  // Search uses user-authored public queries. Neither the draft nor attachment contents are passed.
  const currentQuery = message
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
      if (!canSearch())
        return { ok: false, error: 'Skorzystaj ze źródeł zatwierdzonej propozycji.' };
      const parsed = searchInput.safeParse(input);
      if (
        !parsed.success ||
        (currentQuery.length < 3 && !domains.length && !previousQueries.length)
      ) {
        return { ok: false, error: 'Wpisz w wiadomości publiczny temat, którego mam szukać.' };
      }
      const { focus } = parsed.data;
      if (focus && ![currentQuery, ...previousQueries].some((topic) => topic.includes(focus))) {
        return { ok: false, error: 'Zawężenie musi być dosłownym fragmentem publicznego tematu.' };
      }
      if (calls >= MAX_SEARCH_CALLS)
        return { ok: false, error: 'Osiągnięto limit wyszukiwań w tej odpowiedzi.' };
      const query =
        previousQueries.length || domains.length || focus
          ? JSON.stringify({
              currentQuery,
              previousPublicQueries: previousQueries,
              domains,
              ...(focus ? { focus } : {}),
            })
          : currentQuery;
      calls++;
      await send({ type: 'progress', text: 'Szukam publicznych źródeł w Google.' });
      signal.throwIfAborted();
      const start = performance.now();
      let response;
      let result;
      try {
        response = await generate(query);
        result = searchResults(response);
      } catch {
        // The provider may have executed queries even when it did not return a response.
      }
      if (result?.queries == null) queriesKnown = false;
      else queries += result.queries;
      const sources = result?.sources ?? [];
      const usage = response?.usage;
      const costUsd = accountUsage(usage && { ...usage, custom: undefined });
      signal.throwIfAborted();
      const text = response?.text?.trim().slice(0, 2400);
      const resolved = await Promise.all(
        sources.map(async ({ url, title }) => ({
          url: (await publisherAddress(url, signal, fetchRedirect)) ?? url,
          title,
        })),
      );
      signal.throwIfAborted();
      const readableLinks = [
        ...new Map(
          resolved
            .filter(({ url }) => new URL(url).origin !== groundingOrigin)
            .map((source) => [source.url, source]),
        ).values(),
      ];
      registerLinks?.(readableLinks);
      const status = !response
        ? 'Nie udało się wykonać wyszukiwania w Google.'
        : sources.length
          ? 'Google zwrócił źródła.'
          : 'Google nie zwrócił źródeł.';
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
      return sources.length
        ? {
            ok: true,
            ...(text ? { text } : {}),
            sources,
            ...(readableLinks?.length ? { readableLinks } : {}),
          }
        : { ok: false, error: status };
    },
  );
  return {
    tool,
    get queries() {
      if (calls) return queriesKnown ? queries : null;
    },
  };
}
