import assert from 'node:assert/strict';
import { test } from 'node:test';
import { creatorAiSearch } from '../src/creator-ai-search.mjs';
import { aiChatRequestSchema, aiSourceEventSchema } from '../src/contracts/creator-ai.mjs';

const message = 'Znajdź oficjalną stronę muzeum w Rybniku.';
const url = 'https://rybnik.eu/muzeum';

test('search is an explicit boolean opt-in and adds no tool by default', () => {
  const input = { id: 'test-place', message };
  assert.equal(aiChatRequestSchema.parse(input).webSearch, undefined);
  assert.equal(aiChatRequestSchema.safeParse({ ...input, webSearch: 'true' }).success, false);
  assert.equal(aiChatRequestSchema.parse({ ...input, webSearch: true }).webSearch, true);
  for (const enabled of [undefined, false]) {
    const search = creatorAiSearch({
      enabled,
      ai: { dynamicTool: () => assert.fail('Search tool must be absent') },
    });
    assert.equal(search, null);
  }
});

test('search only accepts text from the current message and makes one provider call', async () => {
  const events = [];
  const accounted = [];
  let calls = 0;
  const search = creatorAiSearch({
    enabled: true,
    ai: { dynamicTool: (_config, handler) => handler },
    message,
    signal: new AbortController().signal,
    send: (event) => events.push(event),
    accountUsage: (usage) => {
      accounted.push(usage);
      return 0.01;
    },
    generate: async (actual) => {
      calls++;
      assert.equal(actual, message);
      return {
        usage: { inputTokens: 80, outputTokens: 10, custom: { toolUseTokens: 100 } },
        text: 'Ustalenie.',
        raw: {
          steps: [
            { type: 'google_search_call', arguments: { queries: ['one', 'two'] } },
            { type: 'google_search_result', is_error: false },
            {
              type: 'model_output',
              content: [
                {
                  annotations: [
                    { type: 'url_citation', url, title: 'rybnik.eu' },
                    { type: 'url_citation', url: 'http://other.example.com' },
                  ],
                },
              ],
            },
          ],
        },
      };
    },
  });
  assert.equal((await search.tool({ query: 'Prywatne dane ze szkicu' })).ok, false);
  assert.equal(calls, 0);
  assert.equal(search.queries, undefined);
  const [first, second] = await Promise.all([search.tool({}), search.tool({})]);
  assert.deepEqual(first.sources, [{ title: 'rybnik.eu', url }]);
  assert.equal(second.ok, false);
  assert.equal(calls, 1);
  assert.equal(search.queries, 2);
  assert.deepEqual(search.citations(), [`- [rybnik.eu](<${url}>)`]);
  assert.equal(accounted[0].custom, undefined);
  assert.equal(aiSourceEventSchema.parse(events.at(-1)).usage.costUsd, 0.01);
});

test('shows the publisher address separately after reading only the Google redirect response', async () => {
  const origin = 'https://vertexaisearch.cloud.google.com';
  const googleLink = `${origin}/grounding-api-redirect/example_a==`;
  const rejectedLink = `${origin}/grounding-api-redirect/example_b`;
  const publisher = 'https://wydawca.example.org/archiwum/artykul';
  const requests = [];
  const search = creatorAiSearch({
    enabled: true,
    ai: { dynamicTool: (_config, handler) => handler },
    message,
    signal: new AbortController().signal,
    send: () => {},
    accountUsage: () => null,
    generate: async () => ({
      text: 'Ustalenie.',
      raw: {
        steps: [
          { type: 'google_search_result', is_error: false },
          {
            type: 'model_output',
            content: [
              {
                annotations: [
                  { type: 'url_citation', url: googleLink, title: 'wydawca.example.org' },
                  { type: 'url_citation', url: rejectedLink },
                  { type: 'url_citation', url },
                ],
              },
            ],
          },
        ],
      },
    }),
    registerLinks: (links) => links.map((url) => ({ link: 2, url })),
    fetchRedirect: async (target, options) => {
      assert.equal(options.redirect, 'manual');
      requests.push(target.href);
      return new Response(null, {
        status: 302,
        headers: { location: target.href === googleLink ? publisher : 'https://internal.local/' },
      });
    },
  });

  const result = await search.tool({});
  assert.equal(result.ok, true);
  assert.deepEqual(result.readableLinks, [
    { link: 2, url: publisher, title: 'wydawca.example.org' },
    { link: 2, url, title: 'rybnik.eu' },
  ]);
  assert.deepEqual(requests, [googleLink, rejectedLink]);
  assert.deepEqual(search.publisherCitations(), [`- <${publisher}>`]);
  assert.equal(search.citations()[0], `- [wydawca.example.org](<${googleLink}>)`);
});

test('a domain-scoped search reuses the topic and reports missing sites without unrelated results', async () => {
  const localArticle = 'https://www.blog.example.org/ratusz';
  const annotations = [
    localArticle,
    'https://www.no-results.example.net/',
    'https://www.no-results.example.net/tag/ratusz',
    url,
  ].map((url) => ({
    type: 'url_citation',
    url,
  }));
  const search = creatorAiSearch({
    enabled: true,
    ai: { dynamicTool: (_config, handler) => handler },
    message: 'https://blog.example.org/ https://no-results.example.net/',
    domains: ['blog.example.org', 'no-results.example.net'],
    previousQueries: ['ratusz'],
    signal: new AbortController().signal,
    send: () => {},
    accountUsage: () => null,
    generate: async (query) => {
      assert.deepEqual(JSON.parse(query), {
        currentQuery: '',
        previousPublicQueries: ['ratusz'],
        domains: ['blog.example.org', 'no-results.example.net'],
      });
      return {
        text: 'Wyniki.',
        raw: {
          steps: [
            { type: 'google_search_result', is_error: false },
            { type: 'model_output', content: [{ annotations }] },
          ],
        },
      };
    },
  });
  const result = await search.tool({});
  assert.equal(result.ok, true);
  assert.deepEqual(result.missingSites, ['no-results.example.net']);
  assert.deepEqual(
    result.sources.map(({ url }) => url),
    [localArticle],
  );
  assert.deepEqual(search.publisherCitations(), [`- <${localArticle}>`]);
});
