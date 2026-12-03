import assert from 'node:assert/strict';
import { test } from 'node:test';
import { genkit, z } from 'genkit/beta';
import {
  createCreatorConversations,
  creatorConversationSources,
} from '../src/creator-ai-conversations.mjs';

test('a long Genkit conversation keeps its earliest messages and tool results', async () => {
  const converse = createCreatorConversations(genkit());
  const options = { send: () => {} };
  const result = { text: 'Odpowiedź.' };
  const sourceResult = {
    role: 'tool',
    content: [
      { toolResponse: { name: 'readSourceLink', ref: 'first-read', output: { ok: true } } },
    ],
  };
  const first = await converse({
    ...options,
    message: 'Pierwsza wiadomość.',
    run: async (session, _onChunk, turn) => {
      turn.modelMessages = [
        ...session.getMessages(),
        {
          role: 'model',
          content: [{ toolRequest: { name: 'readSourceLink', ref: 'first-read', input: {} } }],
        },
        sourceResult,
      ];
      return result;
    },
  });
  const messages = [...first.messages];
  const longText = 'Żółć '.repeat(950).trim();
  for (let index = 0; index < 13; index++) {
    const turn = await converse({
      ...options,
      messages,
      message: `Wiadomość ${index}. ${longText}`,
      run: async () => ({ text: longText }),
    });
    messages.push(...turn.messages);
  }
  await converse({
    ...options,
    messages,
    message: 'Kontynuuj.',
    run: async (session) => {
      const history = session.getMessages();
      assert.equal(history[0].content[0].text, 'Pierwsza wiadomość.');
      assert.deepEqual(history[2], sourceResult);
      assert.equal(history.filter(({ role }) => role === 'user').length, 15);
      assert.ok(Buffer.byteLength(JSON.stringify(history)) > 160_000);
      return result;
    },
  });
});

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

test('a later turn resumes native Genkit search history restored from stored messages', async () => {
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
  const chatOptions = { send: () => {} };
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
    messages: JSON.parse(JSON.stringify(first.messages)),
    message: 'Wykorzystaj znalezioną publikację.',
  };
  await createCreatorConversations(genkit())({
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
    messages: [],
    run: async (session) => {
      assert.deepEqual(creatorConversationSources(session.getMessages()), {
        links: [],
        previousQueries: [],
      });
      return { text: 'Brak źródeł w tej rozmowie.' };
    },
  });
});
