import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  creatorAiLinkTool,
  chatSourceLinks,
  homepageDomains,
  namedSearchSites,
} from '../src/creator-ai-links.mjs';
import { aiChatEventSchema } from '../src/contracts/creator-ai.mjs';

const pageUrl = 'https://example.com/';
const recordUrl = 'https://library.example.org/dlibra/publication/123';
const pdfUrl = 'https://archive.example.net/scans/issue.pdf';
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
    'https://library.example.org/dlibra/results?q=Rybnik',
  ].join(' ');
  assert.deepEqual(chatSourceLinks(text), [
    recordUrl,
    'https://library.example.org/dlibra/results?q=Rybnik',
  ]);
  assert.deepEqual(chatSourceLinks('[hasło](https://example.com/A_(B)).'), [
    'https://example.com/A_(B)',
  ]);
});

test('URL Context reports token usage and requires a successful retrieval of the selected URL', async () => {
  let selected;
  const usage = { inputTokens: 20, outputTokens: 15, custom: { toolUseTokens: 80 } };
  const links = reader({
    analyzeUrl: async (url, question) => {
      assert.equal(url, pageUrl);
      assert.equal(question, 'Co mówi strona? [link]');
      return {
        output: { findings },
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
  const input = { link: 1, question: 'Co mówi strona? https://library.example.org/' };
  selected = recordUrl;
  assert.equal((await links.tool(input)).ok, false);
  assert.deepEqual(links.citations(), []);
  selected = pageUrl;
  assert.deepEqual(await links.tool(input), { ok: true, url: pageUrl, findings });
  assert.deepEqual(links.citations(), [`- [example.com](<${pageUrl}>)`]);
  assert.equal(links.events.at(-1).usage.inputTokens, 100);
  assert.equal(links.events.at(-1).usage.costUsd, 0.001);
});

test('URL Context reads catalog records and PDFs and uses page numbers when provided', async () => {
  const requests = [];
  const pdfFindings = [
    ...findings,
    { page: 42, status: 'found', detail: 'Fragment ze strony 42.' },
  ];
  const links = reader({
    links: [recordUrl, pdfUrl],
    analyzeUrl: async (url) => {
      requests.push(url);
      return {
        output: { findings: url === pdfUrl ? pdfFindings : findings },
        usage: { inputTokens: 80, outputTokens: 15 },
        raw: {
          steps: [{ type: 'url_context_result', result: [{ url, status: 'success' }] }],
        },
      };
    },
  });
  assert.deepEqual((await links.tool({ link: 1, question: 'Odczytaj rekord' })).findings, findings);
  assert.deepEqual((await links.tool({ link: 2, question: 'Odczytaj PDF' })).findings, pdfFindings);
  assert.deepEqual(requests, [recordUrl, pdfUrl]);
  assert.deepEqual(links.citations(), [
    `- [library.example.org](<${recordUrl}>)`,
    `- [archive.example.net](<${pdfUrl}>) · s. 42`,
  ]);
});

test('a metadata-only catalog result is reported without a read citation', async () => {
  const links = reader({
    analyzeUrl: async (url) => ({
      output: {
        findings: [{ page: null, status: 'metadata_only', detail: 'Tytuł katalogowy.' }],
      },
      raw: { steps: [{ type: 'url_context_result', result: [{ url, status: 'success' }] }] },
    }),
  });
  const result = await links.tool({
    link: 1,
    question: 'Jaki fakt historyczny opisuje publikacja?',
  });
  assert.equal(result.ok, false);
  assert.match(result.error, /opis.* publikacji/u);
  assert.deepEqual(links.citations(), []);
});

test('extracts domain and named site scopes only from user input', () => {
  assert.deepEqual(homepageDomains(['https://www.example.com/', 'https://blog.example.org/']), [
    'example.com',
    'blog.example.org',
  ]);
  assert.deepEqual(homepageDomains([pdfUrl]), []);
  assert.deepEqual(
    namedSearchSites('Przeszukaj Zapomniany Rybnik i Szufladę Małgosi', [
      'Zapomniany Rybnik',
      'Szufladę Małgosi',
      'Niepodany serwis',
    ]),
    ['Zapomniany Rybnik', 'Szufladę Małgosi'],
  );
});
