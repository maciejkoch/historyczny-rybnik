import { isIP } from 'node:net';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { readSourceLinkDescription } from './creator-prompts/sources.mjs';
import { sourceAnalysisSchema } from './creator-ai-sources.mjs';

const urlPattern = /https?:\/\/[^\s<>"`\[\]{}]+/giu;
export const MAX_CHAT_LINKS = 8;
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

export function draftChangeRequested(message) {
  const plain = message.normalize('NFD').replace(/\p{M}/gu, '').replace(/ł/giu, 'l').toLowerCase();
  return /(?:^|[.!?,]\s*|\bprosze\s+)(?:dodaj|dopisz|zapisz|wpisz|uzupelnij|zmien|popraw|ustaw|usun|zrob|przygotuj|zaproponuj|sam zaproponuj)\b/u.test(
    plain,
  );
}

export function researchSourcesRequested(message) {
  const plain = message.normalize('NFD').replace(/\p{M}/gu, '').replace(/ł/giu, 'l').toLowerCase();
  return (
    /na podstawie|uzyj|wykorzystaj|skorzystaj|oprzyj|posluz/u.test(plain) &&
    /adres|link|zrodl|stron|wynik/u.test(plain) &&
    /znalez|znalaz|wyszuk|research|wynik|poprzedni|wczesniej|tych/u.test(plain)
  );
}

const linkInput = z.strictObject({
  link: z.int().min(1).max(MAX_CHAT_LINKS),
  question: z.string().trim().min(1).max(800),
});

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

  async function read({ link, question }) {
    const url = links[link - 1];
    if (!url) return failure('Wybierz link z listy źródeł dostępnych w rozmowie.');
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
