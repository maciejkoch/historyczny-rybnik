import assert from 'node:assert/strict';
import { test } from 'node:test';
import { genkit, z } from 'genkit/beta';
import {
  createCreatorConversations,
  creatorConversationSources,
} from '../src/creator-ai-conversations.mjs';

test('search context and readable links come from Genkit messages and search tool results', () => {
  const pasted = 'https://rybnik.eu/wzmianka';
  const found = 'https://biblioteka.example.org/publikacja';
  const unsolicited = 'https://biblioteka.example.org/inny-tekst';
  const history = [
    { role: 'user', content: [{ text: `Znajdź źródła o muzeum. ${pasted}` }] },
    {
      role: 'tool',
      content: [
        {
          toolResponse: {
            name: 'searchWeb',
            output: { ok: true, readableLinks: [{ url: found }, { url: 'https://host.local/' }] },
          },
        },
      ],
    },
    { role: 'model', content: [{ text: unsolicited }] },
    { role: 'user', content: [{ text: 'Wykorzystaj znalezioną publikację.' }] },
  ];

  assert.deepEqual(creatorConversationSources(history), {
    links: [found, pasted],
    previousQueries: ['Znajdź źródła o muzeum.'],
  });
});

test('a later turn resumes native Genkit search history by conversation id', async () => {
  const ai = genkit();
  const converse = createCreatorConversations(ai);
  const publication = { title: 'Muzeum', url: 'https://rybnik.eu/muzeum' };
  const search = ai.dynamicTool({ name: 'searchWeb', inputSchema: z.object({}) }, () => ({
    ok: true,
    readableLinks: [publication],
  }));
  const model = ai.defineModel({ name: 'test/creator' }, async ({ messages }) => ({
    message: {
      role: 'model',
      content:
        messages.at(-1).role === 'tool'
          ? [{ text: 'Znalazłem publikację.' }]
          : [{ toolRequest: { name: 'searchWeb', ref: 'search-1', input: {} } }],
    },
    finishReason: 'stop',
  }));
  const chatOptions = { owner: 'test-admin', id: 'test-draft', send: () => {} };
  const first = await converse({
    ...chatOptions,
    message: 'Znajdź muzeum',
    run: async (session, _onChunk, turn) => {
      const response = await ai.generate({
        model,
        messages: session.getMessages(),
        tools: [search],
      });
      turn.modelMessages = response.request.messages;
      return { text: response.text };
    },
  });
  const followUp = {
    ...chatOptions,
    conversationId: first.conversationId,
    message: 'Wykorzystaj znalezioną publikację.',
  };
  await converse({
    ...followUp,
    run: async (session) => {
      assert.deepEqual(creatorConversationSources(session.getMessages()), {
        links: [publication.url],
        previousQueries: ['Znajdź muzeum'],
      });
      return { text: 'Mam źródło.' };
    },
  });
  await converse({
    ...followUp,
    owner: 'another-admin',
    run: async (session) => {
      assert.deepEqual(creatorConversationSources(session.getMessages()), {
        links: [],
        previousQueries: [],
      });
      return { text: 'Brak źródeł w tej rozmowie.' };
    },
  });
});
