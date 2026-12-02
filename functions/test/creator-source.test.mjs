import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { genkit } from 'genkit/beta';
import { disableGenkitOTelInitialization } from 'genkit/tracing';
import sharp from 'sharp';
import { creatorAiSourceTools } from '../src/creator-ai-sources.mjs';
import { inspectSourcePdf, renderSourcePdfPage } from '../src/creator-source-pdf.mjs';
import { aiChatEventSchema } from '../src/contracts/creator-ai.mjs';
import { sourcePdf } from './fixtures/source-pdf.mjs';

disableGenkitOTelInitialization();

test('PDF inspection checks the page count and rejects invalid uploads', async () => {
  assert.deepEqual(await inspectSourcePdf(sourcePdf()), { pages: 2 });
  await assert.rejects(inspectSourcePdf(Buffer.from('%PDF-1.4\nbroken')));
});

test('PDF rendering selects the requested page and respects its visible area and rotation', async () => {
  const pdf = sourcePdf('First page', '/CropBox [0 0 200 150] /Rotate 90');
  const first = await sharp(await renderSourcePdfPage(pdf, 1)).metadata();
  const second = sharp(await renderSourcePdfPage(pdf, 2));
  const { data, info } = await second.removeAlpha().raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([first.format, first.width, first.height], ['png', 1200, 1200]);
  assert.deepEqual([info.width, info.height], [600, 800]);
  const pixel = (x, y) => data[(y * info.width + x) * info.channels];
  assert.equal(pixel(200, 200), 0);
  assert.equal(pixel(25, 25), 255);
  await assert.rejects(renderSourcePdfPage(pdf, 3), /PDF processing failed/);
});

test('PDF rendering rejects invalid pages and respects cancellation', async () => {
  const pdf = sourcePdf();
  await assert.rejects(renderSourcePdfPage(pdf, 0), /Invalid PDF page/);
  const controller = new AbortController();
  const rendering = renderSourcePdfPage(pdf, 2, controller.signal);
  controller.abort();
  await assert.rejects(rendering, { name: 'AbortError' });
});

test('source reading sends the original before the question and reports cache usage for each call', async () => {
  const id = randomUUID();
  const pdf = sourcePdf();
  const metadata = { id, name: 'Synthetic.pdf', pages: 2, mimeType: 'application/pdf' };
  const events = [];
  const prompts = [];
  let downloads = 0;
  const [list, analyze] = creatorAiSourceTools({
    ai: genkit({}),
    draftId: 'test-draft',
    sources: {
      list: async () => [metadata],
      read: async (sourceId, limit) => {
        assert.equal(sourceId, id);
        assert.equal(limit(metadata), undefined);
        downloads++;
        return { metadata, bytes: pdf };
      },
    },
    signal: new AbortController().signal,
    send: (event) => events.push(aiChatEventSchema.parse(event)),
    accountUsage: (usage) => (usage ? 0.004 : null),
    analyze: async (prompt) => {
      prompts.push(prompt);
      return {
        usage: { inputTokens: 5000, cachedContentTokens: prompts.length === 2 ? 4500 : 0 },
        output: {
          findings: [
            { page: 2, status: 'found', detail: 'Czarny prostokąt.' },
            { page: 3, status: 'found', detail: 'Nieistniejąca strona.' },
            { page: null, status: 'found', detail: 'Brak numeru.' },
          ],
        },
      };
    },
  });
  assert.deepEqual(analyze.__action.inputJsonSchema.required, ['sourceId', 'question']);
  assert.deepEqual((await list({})).sources, [metadata]);
  assert.equal(downloads, 0);
  const first = await analyze({ sourceId: id, question: 'Co widać?' });
  await analyze({ sourceId: id, question: 'Jaki ma kolor?' });
  assert.deepEqual(
    first.findings.map(({ page }) => page),
    [2],
  );
  assert.equal(prompts[0][0].media.contentType, 'application/pdf');
  assert.deepEqual(Buffer.from(prompts[0][0].media.url.split(',')[1], 'base64'), pdf);
  assert.deepEqual(prompts[0][0], prompts[1][0]);
  assert.deepEqual(
    prompts.map((prompt) => prompt[1].text),
    ['Co widać?', 'Jaki ma kolor?'],
  );
  const calls = events.filter(({ type }) => type === 'source');
  assert.deepEqual(
    calls.map(({ usage }) => usage.cachedInputTokens),
    [0, 4500],
  );
  assert.equal(calls[1].usage.inputTokens, 5000);
  assert.equal(calls[1].usage.costUsd, 0.004);
});

test('source reading enforces attachment and turn budgets before downloading media', async () => {
  const metadata = { id: randomUUID(), name: 'Issue.pdf', mimeType: 'application/pdf', pages: 31 };
  let downloads = 0;
  let calls = 0;
  const [, analyze] = creatorAiSourceTools({
    ai: genkit({}),
    draftId: 'test-draft',
    sources: {
      read: async (sourceId, limit) => {
        if (sourceId !== metadata.id) throw Object.assign(new Error(), { code: 'not-found' });
        const reason = limit(metadata);
        if (reason) throw Object.assign(new Error(reason), { code: 'resource-exhausted' });
        downloads++;
        return { metadata, bytes: sourcePdf() };
      },
    },
    signal: new AbortController().signal,
    send: () => {},
    accountUsage: () => null,
    analyze: async () => {
      calls++;
      return { output: { findings: [] } };
    },
  });
  const request = { sourceId: metadata.id, question: 'Sprawdź wzmiankę.' };
  assert.match((await analyze(request)).error, /30 stron/);
  assert.equal(downloads, 0);
  metadata.pages = 30;
  const results = await Promise.all([analyze(request), analyze(request), analyze(request)]);
  assert.deepEqual(
    results.map(({ ok }) => ok),
    [true, true, false],
  );
  assert.match(results[2].error, /60 stron/);
  assert.match((await analyze(request)).error, /limit odczytów/);
  assert.equal(downloads, 2);
  assert.equal(calls, 2);
});
