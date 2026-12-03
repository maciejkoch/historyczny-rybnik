import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { createCreatorDraft, deleteCreatorDraft } from '../src/creator.mjs';
import { creatorAiHistory, saveCreatorAiTurn } from '../src/creator-ai-history.mjs';

const app = initializeApp({ projectId: 'demo-historyczny-rybnik' }, 'creator-ai-history-test');
const db = getFirestore(app, 'creator-ai-history-test');
const req = (data = {}, uid = 'alice', admin = true) => ({
  data,
  auth: { uid, token: { admin, firebase: { sign_in_provider: 'google.com' } } },
  app: { appId: 'test' },
});
const empty = { turns: [], truncated: false };
const signal = new AbortController().signal;
const modelMessage = { role: 'model', content: [{ text: 'Odpowiedź' }] };
const toolMessage = {
  role: 'tool',
  content: [{ toolResponse: { name: 'readSourceLink', output: { ok: true } } }],
};
const turn = {
  messages: [toolMessage, modelMessage],
  result: { text: 'Odpowiedź', costUsd: 0.02, costComplete: true, searchQueries: 1 },
  saved: true,
  sources: [{ type: 'source', text: 'Źródło' }],
};

after(() => deleteApp(app));

test('history and model context belong to the authenticated admin and draft', async () => {
  const { id } = await createCreatorDraft(db, req());
  const other = await createCreatorDraft(db, req());
  const read = (uid = 'alice', draft = id) => creatorAiHistory(db, req({ id: draft }, uid), false);
  assert.deepEqual(await read(), empty);

  await saveCreatorAiTurn(db, 'alice', id, 'Zbadaj źródło', signal, async (messages) => {
    assert.deepEqual(messages, []);
    return turn;
  });
  const result = await read();
  assert.equal(result.turns[0].message, 'Zbadaj źródło');
  assert.equal(result.turns[0].saved, true);
  assert.deepEqual(result.turns[0].sources, turn.sources);
  assert.equal(result.turns[0].messages, undefined);
  assert.deepEqual(await read('bob'), empty);
  assert.deepEqual(await read('alice', other.id), empty);

  await assert.rejects(creatorAiHistory(db, req({ id, uid: 'bob' }), false), {
    code: 'invalid-argument',
  });
  await assert.rejects(creatorAiHistory(db, req({ id }, 'alice', false), true), {
    code: 'permission-denied',
  });
  await assert.rejects(creatorAiHistory(db, { ...req({ id }), app: undefined }, false), {
    code: 'unauthenticated',
  });

  await saveCreatorAiTurn(db, 'alice', id, 'Kontynuuj', signal, async (messages) => {
    assert.deepEqual(messages, turn.messages);
    return turn;
  });
  await saveCreatorAiTurn(db, 'bob', id, 'Osobna wiadomość', signal, async () => turn);
  assert.equal((await read()).turns.length, 2);
  assert.deepEqual(await creatorAiHistory(db, req({ id }), true), empty);
  assert.deepEqual(await read(), empty);
  assert.equal((await read('bob')).turns.length, 1);
  await saveCreatorAiTurn(db, 'alice', id, 'Nowa rozmowa', signal, async (messages) => {
    assert.deepEqual(messages, []);
    return turn;
  });
  await deleteCreatorDraft(db, req({ id }));
  await assert.rejects(read(), { code: 'not-found' });
  assert.equal(
    (await db.collection('creatorAiConversations').where('draftId', '==', id).get()).size,
    0,
  );
});

test('a concurrent clear or send is rejected and an interrupted turn releases its lease', async () => {
  const { id } = await createCreatorDraft(db, req());
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const controller = new AbortController();
  const running = saveCreatorAiTurn(
    db,
    'alice',
    id,
    'Trwa odpowiedź',
    controller.signal,
    async () => {
      started.resolve();
      await finish.promise;
      return turn;
    },
  );
  await started.promise;
  try {
    await assert.rejects(creatorAiHistory(db, req({ id }), true), { code: 'failed-precondition' });
    await assert.rejects(
      saveCreatorAiTurn(db, 'alice', id, 'Za wcześnie', signal, async () => turn),
      { code: 'failed-precondition' },
    );
  } finally {
    controller.abort();
    finish.resolve();
    await assert.rejects(running, { name: 'AbortError' });
  }
  assert.deepEqual(await creatorAiHistory(db, req({ id }), false), empty);
  await saveCreatorAiTurn(db, 'alice', id, 'Ponowna próba', signal, async () => turn);
  assert.equal((await creatorAiHistory(db, req({ id }), false)).turns.length, 1);
});

test('the storage limit drops complete old turns and preserves the latest exchange', async () => {
  const { id } = await createCreatorDraft(db, req());
  const large = {
    ...turn,
    messages: [
      { role: 'user', content: [{ text: 'Wiadomość' }] },
      { role: 'tool', content: [{ data: 'ż'.repeat(250_000) }] },
      modelMessage,
    ],
  };
  await saveCreatorAiTurn(db, 'alice', id, 'Starsza tura', signal, async () => large);
  await saveCreatorAiTurn(db, 'alice', id, 'Nowsza tura', signal, async () => large);
  const history = await creatorAiHistory(db, req({ id }), false);
  assert.equal(history.truncated, true);
  assert.deepEqual(
    history.turns.map(({ message }) => message),
    ['Nowsza tura'],
  );
  await saveCreatorAiTurn(db, 'alice', id, 'Dalsza tura', signal, async (messages) => {
    assert.deepEqual(messages, large.messages);
    return turn;
  });
});
