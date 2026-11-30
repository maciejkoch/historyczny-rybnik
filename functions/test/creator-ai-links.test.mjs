import assert from 'node:assert/strict';
import { test } from 'node:test';
import { creatorAiLinkTool, chatSourceLinks } from '../src/creator-ai-links.mjs';
import { sourceRequested } from '../src/creator-ai-source-evidence.mjs';
import { aiChatEventSchema } from '../src/contracts/creator-ai.mjs';
import { sourcePdf } from './fixtures/source-pdf.mjs';

const pageUrl = 'https://example.com/';
const recordUrl = 'https://sbc.org.pl/dlibra/publication/269121';
const pdfUrl = 'https://sbc.org.pl/Content/254575/PDF/iv4456-1927-20.pdf';
const findings = [{ page: null, status: 'found', detail: 'Example Domain' }];

function reader(overrides = {}) {
  const events = [];
  const result = creatorAiLinkTool({
    ai: { dynamicTool: (_config, handler) => handler },
    links: [pageUrl, recordUrl],
    signal: new AbortController().signal,
    send: (event) => events.push(aiChatEventSchema.parse(event)),
    accountUsage: (usage) => (usage ? 0.001 : null),
    ...overrides,
  });
  return { ...result, events };
}

test('extracts public HTTPS links and ignores credentials, local addresses and signed URLs', () => {
  const text = [
    `[rekord](${recordUrl}).`,
    `${recordUrl}#strona`,
    'https://localhost/',
    'https://intranet.local/',
    'https://[::1]/',
    'https://2130706433/',
    'https://user:pass@example.com/',
    'https://example.com:444/',
    'https://example.com/x?X-Goog-Signature=example',
    'http://example.com/',
    'https://sbc.org.pl/dlibra/results?q=Rybnik',
  ].join(' ');
  assert.deepEqual(chatSourceLinks(text), [
    recordUrl,
    'https://sbc.org.pl/dlibra/results?q=Rybnik',
  ]);
  assert.deepEqual(chatSourceLinks('[hasło](https://example.com/A_(B)).'), [
    'https://example.com/A_(B)',
  ]);
  assert.equal(sourceRequested(`Odczytaj PDF z ${pdfUrl}`, []), false);
  assert.equal(sourceRequested('Zatwierdzam', [{ text: `Wzmianka z PDF-u ${pdfUrl}` }]), false);
  assert.equal(sourceRequested(`Porównaj załączony plik z ${pdfUrl}`, []), true);
  assert.equal(
    sourceRequested('A co było na drugiej stronie PDF-u?', [{ text: recordUrl }]),
    false,
  );
  assert.equal(sourceRequested('Przeczytaj też Gazeta.pdf', [{ text: recordUrl }]), true);
});

test('URL Context reports token usage and requires a successful retrieval of the selected URL', async () => {
  let selected;
  const usage = { inputTokens: 20, outputTokens: 15, custom: { toolUseTokens: 80 } };
  const links = reader({
    analyzeUrl: async (url, question) => {
      assert.equal(url, pageUrl);
      assert.equal(question, 'Co mówi strona? [link]');
      return {
        text: JSON.stringify({ findings }),
        usage,
        raw: {
          steps: [{ type: 'url_context_result', result: [{ url: selected, status: 'success' }] }],
        },
      };
    },
    accountUsage: (reported) => {
      assert.equal(reported, usage);
      return 0.001;
    },
  });
  const input = { link: 1, question: 'Co mówi strona? https://sbc.org.pl/' };
  selected = recordUrl;
  assert.equal((await links.tool(input)).ok, false);
  assert.equal(links.found([pageUrl]), false);
  selected = pageUrl;
  assert.deepEqual(await links.tool(input), { ok: true, url: pageUrl, findings });
  assert.equal(links.found([pageUrl]), true);
  assert.equal(links.events.at(-1).usage.inputTokens, 100);
  assert.equal(links.events.at(-1).usage.costUsd, 0.001);
});

test('a library record resolves on the fixed origin and PDF citations require a valid read page', async () => {
  const requests = [];
  const pdf = sourcePdf();
  const links = reader({
    fetchResource: async (url, options) => {
      assert.equal(options.redirect, 'error');
      requests.push(url.href);
      if (url.href === recordUrl)
        return new Response(
          '<meta name="citation_pdf_url" content="' + pdfUrl.replace('https:', 'http:') + '">',
          {
            headers: { 'content-type': 'text/html; charset=utf-8' },
          },
        );
      assert.equal(url.href, pdfUrl);
      return new Response(pdf, { headers: { 'content-type': 'application/pdf' } });
    },
    analyzePdf: async ([document, question]) => {
      assert.deepEqual(Buffer.from(document.media.url.split(',')[1], 'base64'), pdf);
      assert.equal(question.text, 'Szukanie wzmianki');
      return {
        usage: { inputTokens: 80, outputTokens: 15 },
        output: { findings: [2, 3].map((page) => ({ ...findings[0], page })) },
      };
    },
  });
  const result = await links.tool({ link: 2, question: 'Szukanie wzmianki' });
  assert.deepEqual(requests, [recordUrl, pdfUrl]);
  assert.deepEqual(
    result.findings.map(({ page }) => page),
    [2],
  );
  const mention = { sourceUrl: recordUrl, description: 'Wzmianka', sourceNote: 's. 2' };
  const permits = (value) => links.permitsMentions({ mentions: [value] }, {}, [recordUrl]);
  assert.equal(permits(mention), true);
  assert.equal(permits({ ...mention, sourceNote: 's. 3' }), false);
  assert.equal(permits({ ...mention, sourceUrl: pageUrl }), false);
});

test('a library record cannot ask the backend to fetch a different host', async () => {
  let calls = 0;
  const links = reader({
    fetchResource: async (url) => {
      assert.equal(url.href, recordUrl);
      calls++;
      return new Response(
        '<meta name="citation_pdf_url" content="https://example.com/Content/1/file.pdf">',
        {
          headers: { 'content-type': 'text/html' },
        },
      );
    },
  });
  assert.equal((await links.tool({ link: 2, question: 'Otwórz plik' })).ok, false);
  assert.equal(calls, 1);
  assert.equal(links.found([recordUrl]), false);
});
