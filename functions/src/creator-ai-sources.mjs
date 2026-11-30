import { performance } from 'node:perf_hooks';
import { z } from 'zod';
import { sourceIdSchema } from './contracts/creator-source.mjs';

export const MAX_FILE_PAGES = 30;
const MAX_TURN_PAGES = 60;
const MAX_TURN_READS = 4;
const listInput = z.strictObject({});
const analysisInput = z.strictObject({
  sourceId: sourceIdSchema,
  question: z.string().trim().min(1).max(800),
});

export const sourceAnalysisSchema = z.strictObject({
  findings: z
    .array(
      z.strictObject({
        page: z.int().min(1).max(MAX_FILE_PAGES).nullable(),
        status: z.enum(['found', 'no_match', 'unreadable']),
        detail: z.string().trim().max(1000),
      }),
    )
    .max(8),
});

export function creatorAiSourceTools({
  ai,
  sources,
  signal,
  send,
  analyze,
  accountUsage,
  evidence,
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

  async function analyzeSource({ sourceId, question }) {
    if (reads >= MAX_TURN_READS)
      return readFailure('Osiągnięto limit odczytów źródeł w tej odpowiedzi.');
    reads++;

    let source;
    try {
      source = await sources.read(sourceId, (metadata) => {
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
      if (error.code === 'resource-exhausted') return readFailure(error.message);
      return readFailure('Nie udało się pobrać źródła do analizy.');
    }

    const { metadata, bytes } = source;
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
    for (const { page } of found) evidence.remember(metadata.name, page);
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
      ok: Boolean(findings),
      pages: metadata.pages ?? 1,
      found: found.length,
      ...usage,
    });
    await send({ type: 'source', text: result, usage });
    return findings ? { ok: true, source: metadata.name, findings } : { ok: false, error: result };
  }

  return [
    tool('listSources', 'Sprawdź prywatne źródła bieżącego miejsca.', listInput, async () => {
      await send({ type: 'progress', text: 'Sprawdzam listę źródeł miejsca.' });
      try {
        return { ok: true, sources: await sources.list() };
      } catch {
        signal.throwIfAborted();
        return readFailure('Nie udało się odczytać listy źródeł.');
      }
    }),
    tool(
      'analyzeSource',
      `Odczytaj cały wybrany PDF do ${MAX_FILE_PAGES} stron albo obraz. Zadaj pytanie, aby uzyskać istotne fragmenty, numery stron albo informację o problemach z odczytem.`,
      analysisInput,
      analyzeSource,
    ),
  ];
}
