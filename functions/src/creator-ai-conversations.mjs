import { AsyncLocalStorage } from 'node:async_hooks';
import { HttpsError } from 'firebase-functions/v2/https';
import { chatSourceLinks, MAX_CHAT_LINKS, publicSourceUrl } from './creator-ai-links.mjs';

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
  const turns = new AsyncLocalStorage();
  const agent = ai.defineCustomAgent(
    { name: 'creatorConversation' },
    async (session, { sendChunk }) => {
      const turn = turns.getStore();
      const reply = (text) => ({ role: 'model', content: [{ text }] });
      await session.run(async () => {
        try {
          turn.result = await turn.run(session, (chunk) => sendChunk({ modelChunk: chunk }), turn);
        } catch (error) {
          turn.error = error;
          throw error;
        }
        const history = turn.modelMessages ?? session.getMessages();
        turn.messages = [...history, reply(turn.result.text)];
        session.setMessages(turn.messages);
      });
      return { message: reply(turn.result.text) };
    },
  );

  return async ({ messages = [], message, signal, send, run }) => {
    const chat = agent.chat({ state: { messages, artifacts: [] } });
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
    return { result: turn.result, messages: turn.messages.slice(messages.length) };
  };
}
