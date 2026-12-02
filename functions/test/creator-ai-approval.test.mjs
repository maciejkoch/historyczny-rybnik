import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Timestamp } from 'firebase-admin/firestore';
import { genkitPlugin } from 'genkit/plugin';
import { createCreatorAi } from '../src/creator-ai.mjs';

const draft = { name: 'Miejsce', description: 'Dotychczasowy opis' };
const patch = { description: 'Proponowany opis', historicalAddress: 'Rynek' };

function setup(initial, existingPlace = false) {
  const modelInputs = [];
  const modelPlugin = () =>
    genkitPlugin('vertexai', async (ai) => {
      ai.defineModel({ name: 'vertexai/gemini-3.5-flash-lite' }, async ({ messages, tools }) => {
        modelInputs.push({ messages, tools });
        const latest = messages.at(-1);
        const prompt = messages.find(({ role }) => role === 'system').content[0].text;
        const respond = (content) => ({
          finishReason: 'stop',
          message: { role: 'model', content },
        });
        const text = (value) => respond([{ text: value }]);
        const edit = (input) =>
          respond([{ toolRequest: { name: 'editDraft', ref: 'edit', input } }]);

        if (latest.role === 'tool') return text('Zapisano zmiany.');
        switch (latest.content[0].text) {
          case 'W porządku, dodaj sam adres.':
            assert.ok(messages.some((item) => item.content[0].text === 'Zmienić opis i adres?'));
            return edit({ historicalAddress: patch.historicalAddress });
          case 'Zostaw szkic bez zmian.':
            return text('Szkic pozostaje bez zmian.');
          case 'Użyj innego adresu.':
            return text('Czy zamiast Rynku wpisać ul. Sobieskiego?');
          case 'Tak, wpisz Sobieskiego.':
            assert.ok(messages.some((item) => item.content[0].text.includes('Sobieskiego?')));
            return edit({ historicalAddress: 'ul. Sobieskiego' });
          default:
            return prompt.includes('isEmptyNewDraft: true')
              ? edit(patch)
              : text('Zmienić opis i adres?');
        }
      });
    });
  const chat = createCreatorAi({ modelPlugin });
  const timestamp = Timestamp.fromMillis(0);
  let stored = { ...initial, createdAt: timestamp, updatedAt: timestamp };
  const snapshot = () => ({ id: 'test-draft', exists: true, data: () => stored });
  const writes = [];
  const db = {
    collection: (name) => ({
      doc: () => ({
        get: async () => (name === 'placeDrafts' ? snapshot() : { exists: existingPlace }),
      }),
    }),
    runTransaction: (run) =>
      run({
        get: async () => snapshot(),
        set: (_ref, value) => {
          stored = { ...value, updatedAt: timestamp };
          writes.push(stored);
        },
      }),
  };
  const events = [];
  const send = (input, uid = 'test-admin', admin = true) =>
    chat(
      db,
      {
        app: {},
        auth: { uid, token: { admin, firebase: { sign_in_provider: 'google.com' } } },
        data: { id: 'test-draft', ...input },
      },
      (event) => events.push(event),
    );
  return {
    send,
    writes,
    modelInputs,
    events,
  };
}

const propose = { message: 'Zmień opis i adres.' };

test('a new empty draft is edited directly via the normal chat request', async () => {
  const { send, modelInputs, writes, events } = setup({});
  await send(propose);
  assert.equal(writes.length, 1);
  assert.deepEqual(
    modelInputs[0].tools.map(({ name }) => name),
    ['editDraft'],
  );
  assert.match(modelInputs[0].messages[0].content[0].text, /isEmptyNewDraft: true/);
  assert.deepEqual(
    events.filter(({ type }) => type === 'saved'),
    [{ type: 'saved', data: patch }],
  );
});

test('filled drafts and existing places expose the same tool and the model handles partial approval', async () => {
  for (const [initial, existingPlace] of [
    [draft, false],
    [{}, true],
  ]) {
    const { send, modelInputs, writes, events } = setup(initial, existingPlace);
    const result = await send(propose);
    assert.equal(result.text, 'Zmienić opis i adres?');
    assert.match(modelInputs[0].messages[0].content[0].text, /isEmptyNewDraft: false/);
    assert.deepEqual(
      modelInputs[0].tools.map(({ name }) => name),
      ['editDraft'],
    );
    assert.deepEqual(writes, []);
    await send({ conversationId: result.conversationId, message: 'W porządku, dodaj sam adres.' });
    assert.equal(writes.length, 1);
    assert.deepEqual(
      events.filter(({ type }) => type === 'saved'),
      [{ type: 'saved', data: { ...initial, historicalAddress: patch.historicalAddress } }],
    );
  }
});

test('a refusal and a revision stay in the conversation until the model requests a write', async () => {
  const { send, writes, events } = setup(draft);
  const { conversationId } = await send(propose);
  assert.equal(
    (await send({ conversationId, message: 'Zostaw szkic bez zmian.' })).text,
    'Szkic pozostaje bez zmian.',
  );
  const revised = await send({ conversationId, message: 'Użyj innego adresu.' });
  assert.match(revised.text, /Sobieskiego/);
  assert.deepEqual(writes, []);

  await send({ conversationId, message: 'Tak, wpisz Sobieskiego.' });
  assert.deepEqual(
    events.filter(({ type }) => type === 'saved'),
    [{ type: 'saved', data: { ...draft, historicalAddress: 'ul. Sobieskiego' } }],
  );
});

test('decisions are ordinary chat messages and the authenticated API rejects legacy decision payloads', async () => {
  const { send, writes } = setup(draft);
  await assert.rejects(send(propose, 'reader', false), { code: 'permission-denied' });
  await assert.rejects(
    send({ decision: 'approve', proposalId: 'aa28c1d3-cca8-4ed1-84bd-b69ae78ac22e' }),
    { code: 'invalid-argument' },
  );
  assert.deepEqual(writes, []);
});
