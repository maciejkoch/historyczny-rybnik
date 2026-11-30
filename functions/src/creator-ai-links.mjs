import { isIP } from 'node:net';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { sourceAnalysisSchema, MAX_FILE_PAGES } from './creator-ai-sources.mjs';
import { inspectSourcePdf } from './creator-source-pdf.mjs';

const SBC = 'sbc.org.pl';
const sbcRecord = /^\/dlibra\/publication\/\d+(?:\/edition\/\d+(?:\/[\w-]+)?)?\/?$/u;
const sbcPdf = /^\/Content\/\d+\/(?:PDF\/)?[^/]+\.pdf$/iu;
const urlPattern = /https?:\/\/[^\s<>"`\[\]{}]+/giu;
const maxLinks = 8;
const maxReads = 4;
const maxPdfPages = 60;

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
  ].slice(0, maxLinks);
}

async function readBounded(url, contentType, limit, signal, fetchResource) {
  const response = await fetchResource(url, {
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
    headers: { Accept: contentType },
  });
  if (
    !response.ok ||
    !response.body ||
    response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== contentType ||
    Number(response.headers.get('content-length')) > limit
  ) {
    await response.body?.cancel();
    throw new Error('Unexpected source response');
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, size);
      size += value.byteLength;
      if (size > limit) throw new Error('Source response exceeds size limit');
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
}

async function readSbcPdf(url, signal, fetchResource) {
  const { hostname, pathname } = new URL(url);
  if (hostname !== SBC || (!sbcRecord.test(pathname) && !sbcPdf.test(pathname))) return null;
  let path = pathname;
  if (sbcRecord.test(pathname)) {
    const record = await readBounded(
      new URL(path, `https://${SBC}`),
      'text/html',
      2 * 1024 * 1024,
      signal,
      fetchResource,
    );
    const citation = /<meta\s+name=["']citation_pdf_url["']\s+content=["']([^"'<>]+)["']/iu.exec(
      record.toString('utf8'),
    );
    const pdf = citation && new URL(citation[1]);
    if (!pdf || pdf.hostname !== SBC || !sbcPdf.test(pdf.pathname))
      throw new Error('No public PDF in library record');
    path = pdf.pathname;
  }
  return readBounded(
    new URL(path, `https://${SBC}`),
    'application/pdf',
    20 * 1024 * 1024,
    signal,
    fetchResource,
  );
}

const linkInput = z.strictObject({
  link: z.int().min(1).max(maxLinks),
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
  if (!confirmed) return null;
  // This provider tool runs in text mode. Validate the returned JSON locally.
  const text = response.text.trim().replace(/^```(?:json)?\s*|\s*```$/giu, '');
  return sourceAnalysisSchema.parse(JSON.parse(text)).findings;
}

export function creatorAiLinkTool({
  ai,
  links,
  signal,
  send,
  analyzePdf,
  analyzeUrl,
  accountUsage,
  fetchResource = fetch,
}) {
  let queue = Promise.resolve();
  let reads = 0;
  let pagesRead = 0;
  const evidence = new Map();

  async function failure(text) {
    await send({ type: 'source', text });
    return { ok: false, error: text };
  }

  async function read({ link, question }) {
    const url = links[link - 1];
    if (!url) return failure('Wybierz link podany przez administratora w rozmowie.');
    if (reads >= maxReads) return failure('Osiągnięto limit odczytów linków w tej odpowiedzi.');
    reads++;
    const label = `link ${link} (${new URL(url).hostname})`;
    await send({ type: 'progress', text: `Odczytuję ${label}.` });
    const cleanQuestion = question.replace(urlPattern, '[link]');
    let pdf;
    let pages;
    try {
      pdf = await readSbcPdf(url, signal, fetchResource);
      if (pdf) ({ pages } = await inspectSourcePdf(pdf));
    } catch {
      signal.throwIfAborted();
      return failure(`Nie udało się pobrać lub otworzyć PDF-u z ${label}.`);
    }
    if (pages > MAX_FILE_PAGES || (pages && pagesRead + pages > maxPdfPages)) {
      return failure(`PDF z ${label} ma ${pages} stron i przekracza limit analizy.`);
    }
    pagesRead += pages ?? 0;

    const started = performance.now();
    let response;
    let findings;
    try {
      if (pdf) {
        response = await analyzePdf([
          {
            media: {
              contentType: 'application/pdf',
              url: `data:application/pdf;base64,${pdf.toString('base64')}`,
            },
          },
          { text: cleanQuestion },
        ]);
        findings = sourceAnalysisSchema.parse(response.output).findings;
      } else {
        response = await analyzeUrl(url, cleanQuestion);
        findings = readUrlFindings(response, url);
      }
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
        ({ page, status, detail }) =>
          status === 'found' &&
          detail &&
          (pdf
            ? page !== null && page <= pages
            : page !== null || !/\.pdf$/iu.test(new URL(url).pathname)),
      ) ?? [];
    for (const { page } of found) {
      if (!evidence.has(url)) evidence.set(url, new Set());
      evidence.get(url).add(page);
    }
    const text = !findings
      ? `Nie udało się potwierdzić odczytu z ${label}.`
      : found.length
        ? `Odczytano ${label}.`
        : `Brak potwierdzonego fragmentu w źródle z ${label}.`;
    await send({ type: 'source', text, usage });
    return findings ? { ok: true, url, findings: found } : { ok: false, error: text };
  }

  const tool = ai.dynamicTool(
    {
      name: 'readSourceLink',
      description:
        'Odczytaj publiczne źródło według numeru linku administratora. Zadaj konkretne pytanie o treść.',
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
