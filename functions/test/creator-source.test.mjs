import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { genkit } from 'genkit/beta';
import { disableGenkitOTelInitialization } from 'genkit/tracing';
import { createSourceEvidence, sourceRequested } from '../src/creator-ai-source-evidence.mjs';
import { creatorAiSourceTools } from '../src/creator-ai-sources.mjs';
import { inspectSourcePdf } from '../src/creator-source-pdf.mjs';
import { aiChatEventSchema } from '../src/contracts/creator-ai.mjs';
import { sourcePdf } from './fixtures/source-pdf.mjs';

disableGenkitOTelInitialization();

test('PDF inspection checks the page count and rejects invalid uploads', async () => {
  assert.deepEqual(await inspectSourcePdf(sourcePdf()), { pages: 2 });
  await assert.rejects(inspectSourcePdf(Buffer.from('%PDF-1.4\nbroken')));
});

test('source reading sends the original before the question and reports cache usage for each call', async () => {
  const id = randomUUID();
  const pdf = sourcePdf();
  const metadata = { id, name: 'Synthetic.pdf', pages: 2, mimeType: 'application/pdf' };
  const events = [];
  const prompts = [];
  const evidence = createSourceEvidence();
  let downloads = 0;
  const [list, analyze] = creatorAiSourceTools({
    ai: genkit({}),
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
    evidence,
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
  const mentions = [
    { source: metadata.name, sourceNote: 's. 3', description: 'Nieistniejąca strona.' },
  ];
  assert.equal(await evidence.permitsMentions({ mentions }, {}, true, {}), false);
});

test('source reading enforces attachment and turn budgets before downloading media', async () => {
  const metadata = { id: randomUUID(), name: 'Issue.pdf', mimeType: 'application/pdf', pages: 31 };
  let downloads = 0;
  let calls = 0;
  const [, analyze] = creatorAiSourceTools({
    ai: genkit({}),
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
    evidence: createSourceEvidence(),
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

test('a source-based mention needs text and a verified page, including after confirmation', async () => {
  const evidence = createSourceEvidence();
  const request = 'Dodaj wzmiankę na podstawie załączonego źródła.';
  const proposal = { role: 'model', text: 'Proponuję wzmiankę z Gazeta.pdf.' };
  assert.equal(sourceRequested(request, []), true);
  assert.equal(
    sourceRequested('Zatwierdzam przedstawiony plan.', [{ role: 'user', text: request }, proposal]),
    true,
  );
  assert.equal(sourceRequested('Zmień główny tag.', [proposal]), false);
  const source = { list: async () => [{ name: 'Gazeta.pdf' }] };
  const mention = {
    id: 'new-mention',
    source: 'Gazeta.pdf',
    sourceNote: 's. 8',
    description: 'Wzmianka o wyszynku piwa.',
  };
  assert.equal(await evidence.permitsMentions({ mentions: [mention] }, {}, true, source), false);
  evidence.remember('Gazeta.pdf', 8);
  assert.equal(await evidence.permitsMentions({ mentions: [mention] }, {}, true, source), true);
  assert.equal(
    await evidence.permitsMentions(
      { mentions: [{ ...mention, description: '' }] },
      {},
      false,
      source,
    ),
    false,
  );
  assert.equal(
    await evidence.permitsMentions(
      { mentions: [{ ...mention, sourceNote: 's. 7' }] },
      {},
      true,
      source,
    ),
    false,
  );
});
