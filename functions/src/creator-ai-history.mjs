import { createHash, randomUUID } from 'node:crypto';
import { HttpsError } from 'firebase-functions/v2/https';
import { authorizeCreator } from './creator.mjs';
import { creatorIdRequestSchema } from './contracts/creator.mjs';
import {
  CREATOR_AI_CONVERSATIONS,
  aiChatHistorySchema,
  aiChatTurnSchema,
} from './contracts/creator-ai.mjs';
const MAX_HISTORY_BYTES = 850_000;
// Allow the streaming request (100 seconds in Functions) to finish before taking over.
const LEASE_MS = 150_000;

function conversationRef(db, uid, id) {
  const key = createHash('sha256')
    .update(JSON.stringify([uid, id]))
    .digest('hex');
  return db.collection(CREATOR_AI_CONVERSATIONS).doc(key);
}

function history(data) {
  const turns = data?.turns ? JSON.parse(data.turns) : [];
  return aiChatHistorySchema.parse({
    turns: turns.map(({ display }) => display),
    truncated: data?.truncated ?? false,
  });
}

function requireDraft(draft) {
  if (!draft.exists) throw new HttpsError('not-found', 'Szkic jest niedostępny.');
}

function requireIdle(data) {
  if (data?.leaseUntil > Date.now())
    throw new HttpsError('failed-precondition', 'Poczekaj na zakończenie odpowiedzi AI.');
}

export async function creatorAiHistory(db, request, clear, checkAccess = authorizeCreator) {
  checkAccess(request);
  const parsed = creatorIdRequestSchema.safeParse(request.data);
  if (!parsed.success)
    throw new HttpsError('invalid-argument', 'Nieprawidłowy identyfikator szkicu.');
  const { id } = parsed.data;
  const draft = db.collection('placeDrafts').doc(id);
  const ref = conversationRef(db, request.auth.uid, id);
  return db.runTransaction(async (tx) => {
    const [existing, conversation] = await Promise.all([tx.get(draft), tx.get(ref)]);
    requireDraft(existing);
    if (!clear) return history(conversation.data());
    requireIdle(conversation.data());
    tx.delete(ref);
    return history();
  });
}

export async function saveCreatorAiTurn(db, uid, id, message, signal, run) {
  const draft = db.collection('placeDrafts').doc(id);
  const ref = conversationRef(db, uid, id);
  const lease = randomUUID();
  const previous = await db.runTransaction(async (tx) => {
    const [existing, conversation] = await Promise.all([tx.get(draft), tx.get(ref)]);
    requireDraft(existing);
    const data = conversation.data();
    requireIdle(data);
    signal.throwIfAborted();
    tx.set(
      ref,
      {
        draftId: id,
        lease,
        leaseUntil: Date.now() + LEASE_MS,
        conversationId: data?.conversationId ?? lease,
      },
      { merge: true },
    );
    return data;
  });
  const conversationId = previous?.conversationId ?? lease;
  try {
    const turns = previous?.turns ? JSON.parse(previous.turns) : [];
    const { result, messages, saved, sources } = await run(turns.flatMap((turn) => turn.messages));
    signal.throwIfAborted();
    const display = aiChatTurnSchema.parse({ ...result, message, saved, sources });
    const current = { display, messages };
    let truncated = previous?.truncated ?? false;
    if (Buffer.byteLength(JSON.stringify(current)) > MAX_HISTORY_BYTES) {
      // Preserve the visible exchange if tool outputs alone exceed the storage budget.
      current.messages = [
        { role: 'user', content: [{ text: message }] },
        { role: 'model', content: [{ text: display.text }] },
      ];
      truncated = true;
    }
    turns.push(current);
    const serialized = turns.map((turn) => JSON.stringify(turn));
    let bytes = serialized.reduce((sum, turn) => sum + Buffer.byteLength(turn) + 1, 1);
    let first = 0;
    while (bytes > MAX_HISTORY_BYTES && first < serialized.length - 1) {
      bytes -= Buffer.byteLength(serialized[first++]) + 1;
      truncated = true;
    }
    const data = { turns: '[' + serialized.slice(first).join(',') + ']', truncated };
    await db.runTransaction(async (tx) => {
      const [existing, conversation] = await Promise.all([tx.get(draft), tx.get(ref)]);
      requireDraft(existing);
      if (conversation.data()?.lease !== lease)
        throw new HttpsError('aborted', 'Rozmowa została zmieniona. Otwórz ją ponownie.');
      signal.throwIfAborted();
      tx.set(ref, { draftId: id, conversationId, ...data });
    });
    return { ...result, conversationId, history: history(data) };
  } catch (error) {
    // Release only our own lease. A failed cleanup still expires automatically.
    await db
      .runTransaction(async (tx) => {
        const data = (await tx.get(ref)).data();
        if (data?.lease !== lease) return;
        if (data.turns)
          tx.set(ref, {
            draftId: id,
            conversationId,
            turns: data.turns,
            truncated: data.truncated,
          });
        else tx.delete(ref);
      })
      .catch(() => {});
    throw error;
  }
}
