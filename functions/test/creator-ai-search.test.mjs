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

test('search can focus on public user text and accumulates usage within the per-turn limit', async () => {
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
      if (calls === 2) {
        assert.deepEqual(JSON.parse(actual), {
          currentQuery: message,
          previousPublicQueries: [],
          domains: [],
          focus: 'muzeum w Rybniku',
        });
      } else {
        assert.equal(actual, message);
      }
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
  assert.equal((await search.tool({ focus: 'Prywatne dane ze szkicu' })).ok, false);
  assert.equal(calls, 0);
  assert.equal(search.queries, undefined);
  const first = await search.tool({});
  assert.deepEqual(first.sources, [{ title: 'rybnik.eu', url }]);
  const [second, third, fourth] = await Promise.all([
    search.tool({ focus: 'muzeum w Rybniku' }),
    search.tool({}),
    search.tool({}),
  ]);
  assert.equal(second.ok, true);
  assert.equal(third.ok, true);
  assert.equal(fourth.ok, false);
  assert.equal(calls, 3);
  assert.equal(search.queries, 6);
  assert.equal(accounted.length, 3);
  assert.ok(accounted.every(({ custom }) => custom === undefined));
  assert.equal(aiSourceEventSchema.parse(events.at(-1)).usage.costUsd, 0.01);
});

test('returns publisher addresses to the agent after reading only the Google redirect response', async () => {
  const origin = 'https://vertexaisearch.cloud.google.com';
  const googleLink = `${origin}/grounding-api-redirect/example_a==`;
  const rejectedLink = `${origin}/grounding-api-redirect/example_b`;
  const publisher = 'https://wydawca.example.org/archiwum/artykul';
  const requests = [];
  const registered = [];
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
    registerLinks: (links) => registered.push(...links),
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
    { url: publisher, title: 'wydawca.example.org' },
    { url, title: 'rybnik.eu' },
  ]);
  assert.deepEqual(registered, result.readableLinks);
  assert.deepEqual(requests, [googleLink, rejectedLink]);
  assert.deepEqual(result.sources[0], { url: googleLink, title: 'wydawca.example.org' });
});

test('a domain-scoped search reuses the topic and returns four candidates for the model to assess', async () => {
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
  assert.deepEqual(
    result.sources.map(({ url }) => url),
    annotations.map(({ url }) => url),
  );
  assert.deepEqual(result.readableLinks, result.sources);
});
