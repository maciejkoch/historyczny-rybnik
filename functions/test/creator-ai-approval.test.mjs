import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Timestamp } from 'firebase-admin/firestore';
import { genkitPlugin } from 'genkit/plugin';
import { createCreatorAi } from '../src/creator-ai.mjs';
import { CREATOR_MODEL_ID } from '../src/creator-ai-models.mjs';
import { sourcePdf } from './fixtures/source-pdf.mjs';

const draft = { name: 'Miejsce', description: 'Dotychczasowy opis' };
const patch = { description: 'Proponowany opis', historicalAddress: 'Rynek' };

function setup(initial, existingPlace = false, scan) {
  const modelInputs = [];
  const modelPlugin = () =>
    genkitPlugin('vertexai', async (ai) => {
      ai.defineModel({ name: `vertexai/${CREATOR_MODEL_ID}` }, async ({ messages, tools }) => {
        modelInputs.push({ messages, tools });
        const latest = messages.at(-1);
        const prompt = messages.find(({ role }) => role === 'system').content[0].text;
        const respond = (content) => ({
          finishReason: 'stop',
          message: { role: 'model', content },
        });
        const text = (value) => respond([{ text: value }]);
        const tool = (name, input) => respond([{ toolRequest: { name, ref: name, input } }]);
        const edit = (input) => tool('editDraft', input);

        if (scan) {
          if (latest.role === 'tool') {
            const result = latest.content[0].toolResponse;
            assert.equal(result.output.ok, true, result.output.error);
            if (result.name === 'generateScanImage')
              return edit({
                attachMaterial: { materialId: result.output.materialId, mentionId: 'wzmianka' },
                mentions: [{ id: 'wzmianka', title: 'Gazeta' }],
              });
            return text('Zapisano materiał.');
          }
          if (latest.content[0].text === 'Możesz już dodać materiał ze strony drugiej.')
            return tool('generateScanImage', scan);
          return text('Czy dodać stronę 2 do wzmianki?');
        }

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
  const conversations = new Map();
  const db = {
    collection: (name) => ({
      doc: (id) => ({
        name,
        id,
        get: async () => (name === 'placeDrafts' ? snapshot() : { exists: existingPlace }),
      }),
    }),
    runTransaction: (run) =>
      run({
        get: async (ref) =>
          ref.name === 'placeDrafts' ? snapshot() : { data: () => conversations.get(ref.id) },
        set: (ref, value, options) => {
          if (ref.name === 'creatorAiConversations') {
            conversations.set(
              ref.id,
              options?.merge ? { ...conversations.get(ref.id), ...value } : value,
            );
            return;
          }
          stored = { ...value, updatedAt: timestamp };
          writes.push(stored);
        },
        delete: (ref) => conversations.delete(ref.id),
      }),
  };
  const events = [];
  const files = new Map();
  const bucket = {
    file: (path) => ({
      save: async (bytes) => files.set(path, bytes),
      getMetadata: async () => [{ generation: '1' }],
      delete: async () => files.delete(path),
    }),
  };
  const openSources = () => ({
    read: async (id, validate) => {
      assert.equal(id, scan.sourceId);
      const metadata = { mimeType: 'application/pdf', pages: 2, name: 'Gazeta.pdf' };
      assert.equal(validate(metadata), undefined);
      return { metadata, bytes: sourcePdf() };
    },
  });
  const send = (input, uid = 'test-admin', admin = true) =>
    chat(
      db,
      {
        app: {},
        auth: { uid, token: { admin, firebase: { sign_in_provider: 'google.com' } } },
        data: { id: 'test-draft', ...input },
      },
      (event) => events.push(event),
      undefined,
      scan && openSources,
      scan && bucket,
    );
  return {
    send,
    writes,
    modelInputs,
    events,
    files,
  };
}

const propose = { message: 'Zmień opis i adres.' };

test('a new empty draft is edited directly via the normal chat request', async () => {
  const { send, modelInputs, writes, events } = setup({});
  const result = await send({ ...propose, includeHistory: true });
  assert.equal(result.history.turns[0].message, propose.message);
  assert.equal(result.history.turns[0].saved, true);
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

test('ordinary conversational approval adds a generated scan and its mention in one draft write', async () => {
  for (const box of [undefined, { left: 100, top: 100, right: 700, bottom: 700 }]) {
    const scan = { sourceId: randomUUID(), page: 2, ...(box && { box }) };
    const { send, files, writes, events } = setup(draft, false, scan);
    const { conversationId } = await send({ message: 'Dodaj stronę 2 do wzmianki.' });
    assert.equal(files.size, 0);
    assert.equal(writes.length, 0);
    await send({ conversationId, message: 'Możesz już dodać materiał ze strony drugiej.' });
    assert.equal(files.size, 2);
    assert.equal(writes.length, 1);
    const saved = events.find(({ type }) => type === 'saved').data;
    const [material] = saved.materials;
    assert.equal(material.source, 'Gazeta.pdf, s. 2');
    assert.deepEqual(saved.mentions[0].materialIds, [material.materialId]);
    assert.ok(files.has(material.storagePath));
    assert.ok(files.has(material.thumbnailPath));
  }
});
