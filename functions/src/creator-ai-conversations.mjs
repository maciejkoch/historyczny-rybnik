import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { HttpsError } from 'firebase-functions/v2/https';
import { InMemorySessionStore } from 'genkit/beta';
import { AI_HISTORY_LIMIT } from './contracts/creator-ai.mjs';
import { chatSourceLinks, MAX_CHAT_LINKS, publicSourceUrl } from './creator-ai-links.mjs';

function keepCompleteTurns(messages) {
  const starts = messages
    .flatMap(({ role }, index) => (role === 'user' ? [index] : []))
    .slice(-AI_HISTORY_LIMIT);
  for (const start of starts) {
    const history = messages.slice(start);
    if (Buffer.byteLength(JSON.stringify(history)) <= 160_000 || start === starts.at(-1))
      return history;
  }
  return messages;
}

export function creatorConversationSources(messages) {
  const links = new Set();
  const queries = new Set();
  let lastQuery;
  for (const message of messages) {
    if (message.role === 'user') {
      const text = message.content.map((part) => part.text ?? '').join(' ');
      for (const url of chatSourceLinks(text)) {
        links.delete(url);
        links.add(url);
      }
      lastQuery = text
        .replace(/https?:\/\/\S+/giu, ' ')
        .replace(/\s+/gu, ' ')
        .trim()
        .slice(0, 200);
    }
    if (message.role !== 'tool') continue;
    for (const { toolResponse } of message.content) {
      if (toolResponse?.name === 'readSourceLink' && toolResponse.output?.ok) {
        const address = publicSourceUrl(toolResponse.output.url);
        if (address) {
          links.delete(address);
          links.add(address);
        }
      }
      if (toolResponse?.name !== 'searchWeb' || !toolResponse.output?.ok) continue;
      for (const { url } of toolResponse.output.readableLinks ?? []) {
        const address = publicSourceUrl(url);
        if (address) {
          links.delete(address);
          links.add(address);
        }
      }
      if (lastQuery) {
        queries.delete(lastQuery);
        queries.add(lastQuery);
      }
    }
  }
  return {
    links: [...links].reverse().slice(0, MAX_CHAT_LINKS),
    previousQueries: [...queries].slice(-3),
  };
}

export function createCreatorConversations(ai) {
  const store = new InMemorySessionStore();
  const turns = new AsyncLocalStorage();
  const agent = ai.defineCustomAgent(
    { name: 'creatorConversation', store },
    async (session, { sendChunk }) => {
      const turn = turns.getStore();
      await session.run(async () => {
        try {
          turn.result = await turn.run(session, (chunk) => sendChunk({ modelChunk: chunk }), turn);
        } catch (error) {
          turn.error = error;
          throw error;
        }
        const history = turn.modelMessages ?? session.getMessages();
        session.setMessages(
          keepCompleteTurns([
            ...history,
            { role: 'model', content: [{ text: turn.assistantText ?? turn.result.text }] },
          ]),
        );
        session.updateCustom(() => ({ pendingApproval: turn.pendingApproval }));
      });
      return { message: session.getMessages().at(-1) };
    },
  );

  return async ({ owner, id, conversationId, message, signal, send, run }) => {
    const currentId = conversationId ?? randomUUID();
    const chat = agent.chat({ sessionId: JSON.stringify([owner, id, currentId]) });
    const turn = { run };
    try {
      await turns.run(turn, async () => {
        const stream = chat.sendStream(message, { abortSignal: signal });
        const [response] = await Promise.all([
          stream.response,
          (async () => {
            for await (const chunk of stream.stream) {
              if (chunk.text) await send({ type: 'text', text: chunk.text });
            }
          })(),
        ]);
        if (response.finishReason === 'aborted') {
          signal?.throwIfAborted();
          throw new HttpsError('unavailable', 'AI nie ukończyło odpowiedzi.');
        }
      });
    } catch (error) {
      throw turn.error ?? error;
    }
    if (!turn.result) throw new HttpsError('unavailable', 'AI nie ukończyło odpowiedzi.');
    return { ...turn.result, conversationId: currentId };
  };
}
