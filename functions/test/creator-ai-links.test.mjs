import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  creatorAiLinkTool,
  chatSourceLinks,
  homepageDomains,
  namedSearchSites,
  publicSearchContext,
  recentReadLinks,
  SEARCH_LINKS_HEADING,
  readResearchLinks,
  READ_LINKS_HEADING,
  PUBLISHER_LINKS_HEADING,
  recentResearchLinks,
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
  const input = { link: 1, question: 'Co mówi strona? https://library.example.org/' };
  selected = recordUrl;
  assert.equal((await links.tool(input)).ok, false);
  assert.equal(links.found([pageUrl]), false);
  selected = pageUrl;
  assert.deepEqual(await links.tool(input), { ok: true, url: pageUrl, findings });
  assert.equal(links.found([pageUrl]), true);
  assert.equal(links.events.at(-1).usage.inputTokens, 100);
  assert.equal(links.events.at(-1).usage.costUsd, 0.001);
});

test('catalog records and direct PDF links are routed by type and retain their own citations', async () => {
  const requests = [];
  const links = reader({
    links: [recordUrl, pdfUrl],
    analyzeUrl: async (url) => {
      requests.push(['web', url]);
      return {
        text: JSON.stringify({ findings }),
        usage: { inputTokens: 80, outputTokens: 15 },
        raw: {
          steps: [{ type: 'url_context_result', result: [{ url, status: 'success' }] }],
        },
      };
    },
    analyzePdfUrl: async (url) => {
      requests.push(['pdf', url]);
      return {
        text: JSON.stringify({ findings: [...findings, { ...findings[0], page: 2 }] }),
        usage: { inputTokens: 80, outputTokens: 15 },
      };
    },
  });
  assert.deepEqual((await links.tool({ link: 1, question: 'Odczytaj rekord' })).findings, findings);
  const result = await links.tool({ link: 2, question: 'Odczytaj PDF' });
  assert.deepEqual(requests, [
    ['web', recordUrl],
    ['pdf', pdfUrl],
  ]);
  assert.deepEqual(
    result.findings.map(({ page }) => page),
    [2],
  );
  assert.deepEqual(links.citations(), [
    `- [library.example.org](<${recordUrl}>)`,
    `- [archive.example.net](<${pdfUrl}>) · s. 2`,
  ]);

  const mention = { sourceUrl: pdfUrl, description: 'Wzmianka', sourceNote: 's. 2' };
  const permits = (value) => links.permitsMentions({ mentions: [value] }, {}, [pdfUrl]);
  assert.equal(permits(mention), true);
  assert.equal(permits({ ...mention, sourceNote: 's. 3' }), false);
  assert.equal(permits({ ...mention, sourceUrl: pageUrl }), false);
});

test('later turns can refer to the latest publisher addresses, including PDF names with parentheses', () => {
  const pdf = 'https://archive.example.net/gazeta%20(1).pdf';
  const publisherSection = `\n\n${PUBLISHER_LINKS_HEADING}\n\n`;
  const history = [
    { role: 'model', text: `Wcześniejsze wyniki${publisherSection}- <${recordUrl}>` },
    {
      role: 'model',
      text: `Nowsze wyniki${publisherSection}- <${pdf}>\n- <https://local.internal/private>`,
    },
    { role: 'user', text: 'dodaj zmianke' },
    { role: 'model', text: 'Podaj źródło.' },
  ];
  assert.deepEqual(recentResearchLinks(history), [pdf]);
  assert.deepEqual(recentResearchLinks([{ role: 'model', text: `Zwykły link: ${pdf}` }]), []);
  const proposal =
    `Proponuję wzmiankę.\n\n${READ_LINKS_HEADING}\n\n- [PDF](<${pdf}>) · s. 3` +
    `${publisherSection}- <${recordUrl}>`;
  assert.deepEqual(readResearchLinks(proposal), [pdf]);
});

test('a catalog result remains a lead and cannot support a mention', async () => {
  const links = reader({
    analyzeUrl: async (url) => ({
      text: JSON.stringify({
        findings: [{ page: null, status: 'metadata_only', detail: 'Tytuł katalogowy.' }],
      }),
      raw: { steps: [{ type: 'url_context_result', result: [{ url, status: 'success' }] }] },
    }),
  });
  const result = await links.tool({
    link: 1,
    question: 'Jaki fakt historyczny opisuje publikacja?',
  });
  assert.equal(result.ok, false);
  assert.match(result.error, /opis.* publikacji/u);
  assert.equal(links.found([pageUrl]), false);
  assert.deepEqual(links.citations(), []);
});

test('continuing public research keeps the user topic and earlier verified articles', () => {
  const history = [
    { role: 'user', text: 'Informacja z prywatnego załącznika' },
    { role: 'model', text: 'Odczytałem plik.' },
    { role: 'user', text: 'ratusz' },
    {
      role: 'model',
      text: `Wyniki\n\n${READ_LINKS_HEADING}\n\n- [PDF](<${pdfUrl}>) · s. 3\n\n${SEARCH_LINKS_HEADING}\n\n- Google`,
    },
    { role: 'user', text: 'Sprawdź blogs' },
    { role: 'model', text: `Nowe wyniki\n\n${PUBLISHER_LINKS_HEADING}\n\n- <${recordUrl}>` },
  ];
  assert.deepEqual(publicSearchContext(history), ['ratusz']);
  assert.deepEqual(recentResearchLinks(history), [recordUrl]);
  assert.deepEqual(recentReadLinks(history), [pdfUrl]);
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
