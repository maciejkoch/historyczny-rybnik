import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Timestamp } from 'firebase-admin/firestore';
import { genkitPlugin } from 'genkit/plugin';
import { approvedDraftPatch } from '../src/creator-ai-approval.mjs';
import { createCreatorAi } from '../src/creator-ai.mjs';

const draft = { name: 'Miejsce', description: 'Dotychczasowy opis' };
const proposal = {
  proposal: 'Zmieńmy opis i adres.',
  patch: { description: 'Proponowany opis', historicalAddress: 'Rynek' },
};
const baseline = { description: draft.description, historicalAddress: undefined };

test('approval saves only the remembered patch and detects changes to its fields', () => {
  const pending = { ...proposal, baseline };
  assert.deepEqual(approvedDraftPatch(pending, draft), proposal.patch);
  assert.deepEqual(approvedDraftPatch(pending, { ...draft, name: 'Inna nazwa' }), proposal.patch);
  assert.equal(approvedDraftPatch(pending, { ...draft, description: 'Ręczna edycja' }), null);
  assert.equal(approvedDraftPatch(null, draft), null);
});

function setup(initial, existingPlace = false) {
  const modelTurns = [];
  const modelInputs = [];
  const modelPlugin = () =>
    genkitPlugin('vertexai', async (ai) => {
      ai.defineModel({ name: 'vertexai/gemini-3.5-flash-lite' }, async ({ messages, tools }) => {
        const latest = messages.at(-1);
        modelTurns.push(tools.map(({ name }) => name));
        modelInputs.push(JSON.stringify({ messages, tools }));
        const respond = (content) => ({
          finishReason: 'stop',
          message: { role: 'model', content },
        });
        if (latest.role === 'tool') return respond([{ text: 'Wykonano zmianę.' }]);
        const input =
          latest.content[0].text === 'Tylko adres.'
            ? { proposal: 'Zmieńmy adres.', patch: { historicalAddress: 'Rynek' } }
            : proposal;
        return respond([{ toolRequest: { name: 'editDraft', ref: 'edit', input } }]);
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
    modelTurns,
    modelInputs,
    events,
    update: (patch) => {
      stored = { ...stored, ...patch };
    },
  };
}

const propose = { message: 'Zmień opis i adres.' };

function decision({ conversationId, approval }, choice = 'approve') {
  return { conversationId, proposalId: approval.proposalId, decision: choice };
}

test('the same edit tool saves a new empty draft directly', async () => {
  const { send, modelTurns, writes, events } = setup({});
  const result = await send(propose);
  assert.equal(result.approval, null);
  assert.equal(writes.length, 1);
  assert.deepEqual(modelTurns, [['editDraft'], ['editDraft']]);
  assert.deepEqual(
    events.filter(({ type }) => type === 'saved'),
    [{ type: 'saved', data: proposal.patch }],
  );
});

test('the edit tool interrupts populated drafts and drafts of existing places', async () => {
  for (const [initial, existingPlace] of [
    [draft, false],
    [{}, true],
  ]) {
    const { send, modelTurns, writes } = setup(initial, existingPlace);
    const result = await send(propose);
    assert.deepEqual(result.approval.patch, proposal.patch);
    assert.equal(result.text, proposal.proposal);
    assert.deepEqual(writes, []);
    const approved = await send(decision(result));
    assert.deepEqual(approved.savedDraft, { ...initial, ...proposal.patch });
    assert.equal(approved.costUsd, 0);
    assert.equal(approved.approval, null);
    assert.deepEqual(modelTurns, [['editDraft']]);
    assert.equal(writes.length, 1);
    assert.equal((await send(decision(result))).savedDraft, undefined);
    assert.equal(writes.length, 1);
  }
});

test('a narrowed proposal gets a new id and requires its own approval', async () => {
  const { send, writes } = setup(draft);
  const original = await send(propose);
  const narrower = await send({ message: 'Tylko adres.', conversationId: original.conversationId });
  assert.notEqual(narrower.approval.proposalId, original.approval.proposalId);
  assert.deepEqual(narrower.approval.patch, { historicalAddress: 'Rynek' });
  assert.equal((await send(decision(original))).savedDraft, undefined);
  assert.deepEqual(writes, []);
  const approved = await send(decision(narrower));
  assert.deepEqual(approved.savedDraft, { ...draft, historicalAddress: 'Rynek' });
  assert.equal(writes.length, 1);
});

test('approval requires access, the original session, and unchanged fields', async () => {
  const { send, modelTurns, writes, update } = setup(draft);
  const result = await send(propose);
  await assert.rejects(send(decision(result), 'reader', false), { code: 'permission-denied' });
  await assert.rejects(send({ ...decision(result), patch: {} }), { code: 'invalid-argument' });
  assert.equal((await send(decision(result), 'another-admin')).savedDraft, undefined);
  update({ description: 'Ręczna edycja' });
  const conflict = await send(decision(result));
  assert.match(conflict.text, /Szkic zmienił się/);
  assert.equal(conflict.approval, null);
  assert.deepEqual(modelTurns, [['editDraft']]);
  assert.deepEqual(writes, []);
});

test('decisions use no model and stay out of subsequent model requests', async () => {
  const { send, modelTurns, modelInputs, writes } = setup(draft);
  const result = await send(propose);
  assert.equal((await send(decision(result, 'reject'))).approval, null);
  assert.equal((await send(decision(result))).savedDraft, undefined);
  assert.deepEqual(writes, []);
  await send({ ...propose, conversationId: result.conversationId });
  assert.doesNotMatch(modelInputs.at(-1), /Odrzucam|Propozycja odrzucona|nie jest już dostępna/);

  const next = await send(propose);
  const approved = await send({
    message: 'Zatwierdzam przedstawiony plan.',
    conversationId: next.conversationId,
  });
  assert.deepEqual(approved.savedDraft, { ...draft, ...proposal.patch });
  assert.deepEqual(modelTurns, [['editDraft'], ['editDraft'], ['editDraft']]);
  assert.equal(writes.length, 1);
  await send({ message: 'Tylko adres.', conversationId: next.conversationId });
  const followup = modelInputs.at(-1);
  assert.match(followup, /Zmieńmy opis i adres/);
  assert.doesNotMatch(followup, /zatwierdz|oczekując[ae] na decyzję/iu);
});
