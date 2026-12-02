import { performance } from 'node:perf_hooks';
import { z } from 'zod';
import { analyzeSourceDescription, listSourcesDescription } from './creator-prompts/sources.mjs';
import { sourceIdSchema } from './contracts/creator-source.mjs';

const MAX_FILE_PAGES = 30;
const MAX_TURN_PAGES = 60;
const MAX_TURN_READS = 4;
const listInput = z.strictObject({});
export const sourceReference = {
  sourceId: sourceIdSchema
    .optional()
    .describe('Identyfikator prywatnego źródła. Podaj sourceId albo url.'),
  url: z
    .string()
    .min(1)
    .max(2000)
    .optional()
    .describe('Bezpośredni publiczny URL PDF-u z rozmowy.'),
};
const analysisInput = z.strictObject({
  ...sourceReference,
  question: z.string().trim().min(1).max(800),
});

export const sourceAnalysisSchema = z.strictObject({
  findings: z
    .array(
      z.strictObject({
        page: z.int().min(1).nullable(),
        status: z.enum(['found', 'no_match', 'unreadable', 'metadata_only']),
        detail: z.string().trim().max(1000),
      }),
    )
    .max(8),
});

export function creatorAiSourceTools({
  ai,
  draftId,
  sources,
  signal,
  send,
  analyze,
  accountUsage,
}) {
  let queue = Promise.resolve();
  let pages = 0;
  let reads = 0;

  function tool(name, description, schema, run) {
    // Genkit 1.44's schema exporter expects Zod 3.
    const inputJsonSchema = z.toJSONSchema(schema, { target: 'draft-07' });
    return ai.dynamicTool({ name, description, inputJsonSchema }, (input) => {
      const job = queue.then(async () => {
        signal.throwIfAborted();
        const parsed = schema.safeParse(input);
        if (!parsed.success) return { ok: false, error: 'Nieprawidłowe parametry źródła.' };
        return run(parsed.data);
      });
      queue = job.catch(() => {});
      return job;
    });
  }

  async function readFailure(text) {
    await send({ type: 'source', text });
    return { ok: false, error: text };
  }

  async function analyzeSource({ question, ...reference }) {
    if (reads >= MAX_TURN_READS)
      return readFailure('Osiągnięto limit odczytów źródeł w tej odpowiedzi.');
    reads++;

    let source;
    try {
      source = await sources.read(reference, (metadata) => {
        if (metadata.pages > MAX_FILE_PAGES)
          return `PDF ma ${metadata.pages} stron. Limit jednego odczytu to ${MAX_FILE_PAGES} stron.`;
        const count = metadata.pages ?? 1;
        if (pages + count > MAX_TURN_PAGES)
          return `Osiągnięto limit ${MAX_TURN_PAGES} stron lub obrazów w tej odpowiedzi.`;
        pages += count;
      });
    } catch (error) {
      signal.throwIfAborted();
      if (error.code === 'not-found')
        return readFailure('Źródło jest niedostępne dla tego miejsca.');
      if (
        error.code === 'resource-exhausted' ||
        (reference.url && error.code === 'invalid-argument')
      )
        return readFailure(error.message);
      console.warn('Creator AI source read failed', {
        draftId,
        sourceKind: reference.url ? 'url' : 'attachment',
        code:
          typeof error.code === 'number' ||
          (typeof error.code === 'string' && /^[A-Z0-9_-]{1,32}$/iu.test(error.code))
            ? error.code
            : undefined,
      });
      return readFailure(
        reference.url
          ? 'Nie udało się pobrać PDF-u z podanego linku.'
          : 'Nie udało się odczytać załącznika z pamięci plików.',
      );
    }

    const { metadata, bytes, url } = source;
    const label = `„${metadata.name}”${metadata.pages ? ` (${metadata.pages} str.)` : ''}`;
    await send({ type: 'progress', text: `Analizuję źródło ${label}.` });
    signal.throwIfAborted();
    // Keep the source before the question so repeated reads share a stable prefix in Vertex AI.
    const prompt = [
      {
        media: {
          contentType: metadata.mimeType,
          url: `data:${metadata.mimeType};base64,${bytes.toString('base64')}`,
        },
      },
      { text: question },
    ];
    const started = performance.now();
    let response;
    let findings;
    try {
      response = await analyze(prompt);
      findings = sourceAnalysisSchema
        .parse(response.output)
        .findings.filter(({ page }) =>
          metadata.pages ? page !== null && page <= metadata.pages : page === null,
        );
    } catch {
      // The request may have consumed tokens even if Gemini did not return usage.
    }
    const inputTokens = response?.usage?.inputTokens ?? null;
    const usage = {
      inputTokens,
      cachedInputTokens:
        inputTokens === null
          ? null
          : Math.min(response.usage.cachedContentTokens ?? 0, inputTokens),
      elapsedMs: Math.round(performance.now() - started),
      costUsd: accountUsage(response?.usage),
    };
    signal.throwIfAborted();
    const found = findings?.filter(({ status, detail }) => status === 'found' && detail) ?? [];
    const referencedPages = [
      ...new Set(found.map(({ page }) => page).filter((page) => page !== null)),
    ];
    let result = `Nie udało się odczytać źródła ${label}.`;
    if (findings) {
      result = `Zakończono analizę ${label}.`;
      if (referencedPages.length) result += ` Istotne fragmenty: s. ${referencedPages.join(', ')}.`;
      else if (!found.length) result += ' Bez potwierdzonego wyniku.';
    }
    console.info('Creator AI source analysis', {
      draftId,
      ok: Boolean(findings),
      pages: metadata.pages ?? 1,
      found: found.length,
      ...usage,
    });
    await send({ type: 'source', text: result, usage });
    return findings
      ? { ok: true, source: metadata.name, ...(url && { url }), findings }
      : { ok: false, error: result };
  }

  return [
    tool('listSources', listSourcesDescription, listInput, async () => {
      await send({ type: 'progress', text: 'Sprawdzam listę źródeł miejsca.' });
      try {
        return { ok: true, sources: await sources.list() };
      } catch {
        signal.throwIfAborted();
        return readFailure('Nie udało się odczytać listy źródeł.');
      }
    }),
    tool('analyzeSource', analyzeSourceDescription(MAX_FILE_PAGES), analysisInput, analyzeSource),
  ];
}
