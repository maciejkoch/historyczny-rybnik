import { isIP } from 'node:net';
import { z } from 'zod';
import { readSourceLinkDescription } from './creator-prompts/sources.mjs';
import { sourceAnalysisSchema } from './creator-ai-sources.mjs';

const urlPattern = /https?:\/\/[^\s<>"`\[\]{}]+/giu;
export const MAX_CHAT_LINKS = 8;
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

export function homepageDomains(links) {
  const homepages = links.map((link) => new URL(link));
  if (!homepages.every(({ pathname, search }) => pathname === '/' && !search)) return [];
  return [...new Set(homepages.map(({ hostname }) => hostname.replace(/^www\./u, '')))];
}

const linkInput = z.strictObject({
  url: z
    .string()
    .min(1)
    .max(2000)
    .optional()
    .describe('Dokładny URL z rozmowy. Alternatywnie podaj numer w polu link.'),
  link: z
    .int()
    .min(1)
    .max(MAX_CHAT_LINKS)
    .optional()
    .describe('Numer linku w rozmowie. Alternatywnie podaj url.'),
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
  return confirmed ? sourceAnalysisSchema.parse(response.output).findings : null;
}

export function creatorAiLinkTool({ ai, links, signal, send, analyzeUrl, accountUsage }) {
  let queue = Promise.resolve();
  let reads = 0;

  async function failure(text) {
    await send({ type: 'source', text });
    return { ok: false, error: text };
  }

  async function read(input) {
    const { question } = input;
    const indexedUrl = links[input.link - 1];
    const url = input.url
      ? publicSourceUrl(input.url)
      : input.link !== undefined
        ? indexedUrl
        : links.length === 1
          ? links[0]
          : undefined;
    if (input.url && input.link !== undefined && url !== indexedUrl)
      return failure('Adres i numer linku wskazują różne źródła. Podaj dokładny URL z rozmowy.');
    const link = links.indexOf(url) + 1;
    if (!link) return failure('Wybierz link z listy źródeł dostępnych w rozmowie.');
    if (reads >= maxReads) return failure('Osiągnięto limit odczytów linków w tej odpowiedzi.');
    reads++;
    const { hostname } = new URL(url);
    const label = `link ${link} (${hostname})`;
    await send({ type: 'progress', text: `Odczytuję ${label}.` });
    const cleanQuestion = question.replace(urlPattern, '[link]');
    const started = performance.now();
    let response;
    let findings;
    try {
      response = await analyzeUrl(url, cleanQuestion);
      findings = readUrlFindings(response, url);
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
    const found = findings?.filter(({ status, detail }) => status === 'found' && detail) ?? [];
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
        return parsed.success
          ? read(parsed.data)
          : failure('Podaj pytanie o treść i dokładny URL z rozmowy albo numer linku.');
      });
      queue = job.catch(() => {});
      return job;
    },
  );

  return { tool };
}
