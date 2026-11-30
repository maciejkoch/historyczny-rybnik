import { isIP } from 'node:net';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { readSourceLinkDescription } from './creator-prompts/sources.mjs';
import { sourceAnalysisSchema } from './creator-ai-sources.mjs';

const urlPattern = /https?:\/\/[^\s<>"`\[\]{}]+/giu;
export const MAX_CHAT_LINKS = 8;
export const SEARCH_LINKS_HEADING = '**Źródła znalezione w Google**';
export const READ_LINKS_HEADING = '**Odczytane źródła**';
export const PUBLISHER_LINKS_HEADING = '**Bezpośrednie adresy wydawców**';
const maxReads = 4;

export function publicSourceUrl(value) {
  if (typeof value !== 'string' || value.length > 2000) return null;
  try {
    const url = new URL(value);
    const hostname = url.hostname.replace(/\.$/u, '');
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.port ||
      !hostname.includes('.') ||
      isIP(hostname) ||
      /\.(?:localhost|local|internal|test|invalid|example|onion|home\.arpa)$/iu.test(hostname) ||
      [...url.searchParams].some(
        ([key, value]) =>
          /token|signature|credential|password|secret|auth|session|(?:^|[-_])key$|^sig$|^x-amz-|^x-goog-/iu.test(
            key,
          ) || /https?:\/\//iu.test(value),
      )
    )
      return null;
    url.hash = '';
    return url.href.length <= 2000 ? url.href : null;
  } catch {
    return null;
  }
}

function pastedUrl(value) {
  let url = value.replace(/[.,;:!?]+$/u, '');
  const opening = url.split('(').length;
  let closing = url.split(')').length;
  while (url.endsWith(')') && closing > opening) {
    url = url.slice(0, -1);
    closing--;
  }
  return publicSourceUrl(url);
}

export function chatSourceLinks(text) {
  return [
    ...new Set([...text.matchAll(urlPattern)].map(([value]) => pastedUrl(value)).filter(Boolean)),
  ].slice(0, MAX_CHAT_LINKS);
}

export function recentResearchLinks(history) {
  const heading = `\n\n${PUBLISHER_LINKS_HEADING}\n\n`;
  for (const { role, text } of history.toReversed()) {
    if (role !== 'model') continue;
    const start = text.lastIndexOf(heading);
    if (start === -1) continue;
    const urls = text
      .slice(start + heading.length)
      .split('\n')
      .map((line) => /^- <([^<>]+)>$/u.exec(line)?.[1])
      .map(publicSourceUrl)
      .filter(Boolean);
    if (urls.length) return [...new Set(urls)].slice(0, 3);
  }
  return [];
}

export function readResearchLinks(text) {
  const heading = `\n\n${READ_LINKS_HEADING}\n\n`;
  const start = text.lastIndexOf(heading);
  if (start === -1) return [];
  return chatSourceLinks(text.slice(start + heading.length).split('\n\n')[0]);
}

export function recentReadLinks(history) {
  return [
    ...new Set(
      history
        .toReversed()
        .filter(({ role }) => role === 'model')
        .flatMap(({ text }) => readResearchLinks(text)),
    ),
  ].slice(0, 3);
}

export function publicSearchContext(history) {
  const queries = history.flatMap(({ role, text }, index) =>
    role === 'user' &&
    history[index + 1]?.role === 'model' &&
    history[index + 1].text.includes(`\n\n${SEARCH_LINKS_HEADING}\n\n`)
      ? [text.replace(urlPattern, ' ').replace(/\s+/gu, ' ').trim().slice(0, 200)]
      : [],
  );
  return [...new Set(queries.filter(Boolean))].slice(-3);
}

export function homepageDomains(links) {
  const homepages = links.map((link) => new URL(link));
  if (!homepages.every(({ pathname, search }) => pathname === '/' && !search)) return [];
  return [...new Set(homepages.map(({ hostname }) => hostname.replace(/^www\./u, '')))];
}

export function siteKey(value) {
  return value
    .normalize('NFD')
    .toLowerCase()
    .replace(/ł/gu, 'l')
    .replace(/[^a-z0-9]/gu, '');
}

export function namedSearchSites(message, sites) {
  const key = siteKey(message);
  return [
    ...new Set(sites.filter((site) => siteKey(site).length >= 3 && key.includes(siteKey(site)))),
  ];
}

const linkInput = z
  .strictObject({
    url: z.string().min(1).max(2000).optional(),
    link: z.int().min(1).max(MAX_CHAT_LINKS).optional(),
    question: z.string().trim().min(1).max(800),
  })
  .refine(({ url, link }) => Boolean(url) !== (link !== undefined));

function readUrlFindings(response, url) {
  const confirmed = response.raw?.steps?.some(
    (step) =>
      step.type === 'url_context_result' &&
      !step.is_error &&
      step.result?.some(
        ({ url: retrievedUrl, status }) =>
          status === 'success' && publicSourceUrl(retrievedUrl) === url,
      ),
  );
  return confirmed ? parseFindings(response.text) : null;
}

function parseFindings(text) {
  const json = text.trim().replace(/^```(?:json)?\s*|\s*```$/giu, '');
  return sourceAnalysisSchema.parse(JSON.parse(json)).findings;
}

export function creatorAiLinkTool({
  ai,
  links,
  signal,
  send,
  analyzeUrl,
  analyzePdfUrl,
  accountUsage,
}) {
  let queue = Promise.resolve();
  let reads = 0;
  const evidence = new Map();

  async function failure(text) {
    await send({ type: 'source', text });
    return { ok: false, error: text };
  }

  async function read(input) {
    const { question } = input;
    const url = input.url ? publicSourceUrl(input.url) : links[input.link - 1];
    const link = links.indexOf(url) + 1;
    if (!link) return failure('Wybierz link z listy źródeł dostępnych w rozmowie.');
    if (reads >= maxReads) return failure('Osiągnięto limit odczytów linków w tej odpowiedzi.');
    reads++;
    const { hostname, pathname } = new URL(url);
    const isPdf = /\.pdf$/iu.test(pathname);
    const label = `link ${link} (${hostname})`;
    await send({ type: 'progress', text: `Odczytuję ${label}.` });
    const cleanQuestion = question.replace(urlPattern, '[link]');
    const started = performance.now();
    let response;
    let findings;
    try {
      response = await (isPdf ? analyzePdfUrl : analyzeUrl)(url, cleanQuestion);
      findings = isPdf ? parseFindings(response.text) : readUrlFindings(response, url);
    } catch {
      // A failed analysis can still have consumed tokens.
    }
    const modelUsage = response?.usage;
    const usage = {
      inputTokens:
        modelUsage?.inputTokens == null
          ? null
          : modelUsage.inputTokens + (modelUsage.custom?.toolUseTokens ?? 0),
      cachedInputTokens:
        modelUsage?.inputTokens == null
          ? null
          : Math.min(modelUsage.cachedContentTokens ?? 0, modelUsage.inputTokens),
      elapsedMs: Math.round(performance.now() - started),
      costUsd: accountUsage(modelUsage),
    };
    signal.throwIfAborted();
    const found =
      findings?.filter(
        ({ page, status, detail }) => status === 'found' && detail && (!isPdf || page !== null),
      ) ?? [];
    for (const { page } of found) {
      if (!evidence.has(url)) evidence.set(url, new Set());
      evidence.get(url).add(page);
    }
    const text = !findings
      ? `Nie udało się potwierdzić odczytu z ${label}.`
      : found.length
        ? `Odczytano ${label}.`
        : findings.some(({ status }) => status === 'metadata_only')
          ? `Link ${link} prowadzi do opisu publikacji. Brakuje tekstu potrzebnego do wzmianki.`
          : `Brak potwierdzonego fragmentu w źródle z ${label}.`;
    await send({ type: 'source', text, usage });
    return found.length ? { ok: true, url, findings: found } : { ok: false, error: text };
  }

  const tool = ai.dynamicTool(
    {
      name: 'readSourceLink',
      description: readSourceLinkDescription,
      inputJsonSchema: z.toJSONSchema(linkInput, { target: 'draft-07' }),
    },
    (input) => {
      const job = queue.then(() => {
        signal.throwIfAborted();
        const parsed = linkInput.safeParse(input);
        return parsed.success ? read(parsed.data) : failure('Nieprawidłowe parametry linku.');
      });
      queue = job.catch(() => {});
      return job;
    },
  );

  return {
    tool,
    found: (urls) => urls.some((url) => evidence.has(url)),
    readUrls: () => [...evidence.keys()],
    citations() {
      return [...evidence].map(([url, pages]) => {
        const numbered = [...pages].filter((page) => page !== null).sort((a, b) => a - b);
        const label = new URL(url).hostname;
        return `- [${label}](<${url}>)${numbered.length ? ` · s. ${numbered.join(', ')}` : ''}`;
      });
    },
    permitsMentions(patch, draft, required, allowAttachments = false) {
      return (patch.mentions ?? []).every((mention) => {
        const previous = draft.mentions?.find(({ id }) => id === mention.id);
        if (isDeepStrictEqual(mention, previous)) return true;
        const url = publicSourceUrl(mention.sourceUrl);
        if (!required.length && !links.includes(url)) return true;
        if (required.length && !links.includes(url)) return allowAttachments;
        const pages = evidence.get(url);
        if (!mention.description?.trim() || !pages?.size) return false;
        const page = /^(?:s\.\s*|str\.\s*|strona\s+)?(\d+)$/iu.exec(
          mention.sourceNote?.trim() ?? '',
        );
        return pages.has(null) || Boolean(page && pages.has(Number(page[1])));
      });
    },
  };
}
