import { performance } from 'node:perf_hooks';
import { z } from 'zod';
import { searchWebDescription } from './creator-prompts/search.mjs';
import { namedSearchSites, publicSourceUrl, siteKey } from './creator-ai-links.mjs';

const searchInput = z.strictObject({
  sites: z.array(z.string().trim().min(3).max(80)).max(5).optional(),
});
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

function searchResults(response, maxCandidates) {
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
      ? [...sources].slice(0, maxCandidates).map(([url, title]) => ({ url, title }))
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
  let started = false;
  let queries = null;
  let sources = [];
  let publisherCitations = [];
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
      if (started)
        return { ok: false, error: 'Wyszukiwanie było już uruchomione w tej odpowiedzi.' };
      const siteNames = domains.length ? [] : namedSearchSites(message, parsed.data.sites ?? []);
      const scope = domains.length ? domains : siteNames;
      const query =
        previousQueries.length || scope.length
          ? JSON.stringify({
              currentQuery,
              previousPublicQueries: previousQueries,
              domains,
              ...(siteNames.length ? { siteNames } : {}),
            })
          : currentQuery;
      started = true;
      await send({ type: 'progress', text: 'Szukam publicznych źródeł w Google.' });
      signal.throwIfAborted();
      const start = performance.now();
      let response;
      try {
        response = await generate(query);
        ({ queries, sources } = searchResults(response, scope.length ? 6 : 3));
      } catch {
        // The provider may have executed queries even when it did not return a response.
      }
      const usage = response?.usage;
      const costUsd = accountUsage(usage && { ...usage, custom: undefined });
      signal.throwIfAborted();
      const text = response?.text?.trim().slice(0, 2400);
      let readableLinks;
      let missingSites = scope;
      if (sources.length && text) {
        const resolved = await Promise.all(
          sources.map(async (source) => {
            const publisher = await publisherAddress(source.url, signal, fetchRedirect);
            return { source, publisher };
          }),
        );
        signal.throwIfAborted();
        const scoped = resolved.flatMap((entry) => {
          if (!scope.length) return [entry];
          const target = new URL(entry.publisher ?? entry.source.url);
          if (
            target.origin === groundingOrigin ||
            /(?:^|\/)(?:tag|category|kategoria|search|szukaj)(?:\/|$)/iu.test(target.pathname)
          )
            return [];
          const host = target.hostname.replace(/^www\./u, '');
          const site = domains.length
            ? domains.find((domain) => host === domain || host.endsWith(`.${domain}`))
            : siteNames.find(
                (name) =>
                  siteKey(host).includes(siteKey(name)) ||
                  siteKey(entry.source.title).includes(siteKey(name)),
              );
          return site && (target.pathname !== '/' || target.search) ? [{ ...entry, site }] : [];
        });
        const firstPerSite = scope
          .map((site) => scoped.find((entry) => entry.site === site))
          .filter(Boolean);
        const candidates = [...new Set([...firstPerSite, ...scoped])].slice(0, 3);
        missingSites = scope.filter((site) => !candidates.some((entry) => entry.site === site));
        sources = candidates.map(({ source }) => source);
        const publishers = [
          ...new Set(
            candidates
              .map(({ source, publisher }) => publisher ?? (scope.length ? source.url : null))
              .filter(Boolean),
          ),
        ];
        publisherCitations = publishers.map((url) => `- <${url}>`);
        const titles = new Map(
          candidates.flatMap(({ source, publisher }) => {
            const direct = new URL(publisher ?? source.url);
            if (
              direct.origin === groundingOrigin ||
              (direct.pathname === '/search' && /(^|\.)google\.[a-z.]+$/iu.test(direct.hostname))
            )
              return [];
            return [[direct.href, source.title]];
          }),
        );
        readableLinks = registerLinks?.([...titles.keys()]);
        if (readableLinks) {
          readableLinks = readableLinks.map((entry) => ({
            ...entry,
            title: titles.get(entry.url),
          }));
        }
      }
      const status = !response
        ? 'Nie udało się wykonać wyszukiwania w Google.'
        : queries === 0
          ? 'Google nie wykonał zapytania w tej odpowiedzi.'
          : missingSites.length
            ? `Brak trafnego artykułu z: ${missingSites.join(', ')}.`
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
      return sources.length && text
        ? {
            ok: true,
            text,
            sources,
            ...(readableLinks?.length ? { readableLinks } : {}),
            ...(missingSites.length ? { missingSites } : {}),
          }
        : { ok: false, error: status };
    },
  );
  return {
    tool,
    get queries() {
      return started ? queries : undefined;
    },
    citations: () => sources.map(({ url, title }) => `- [${title}](<${url}>)`),
    publisherCitations: () => publisherCitations,
  };
}
