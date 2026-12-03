import { z } from 'zod';
import { creatorIdRequestSchema, draftDataSchema } from './creator.mjs';

export const CREATOR_AI_CONVERSATIONS = 'creatorAiConversations';
export const AI_MESSAGE_LIMIT = 6000;
export const WEB_SEARCH_QUERY_RATE_USD = 0.014;
export const aiChatRequestSchema = creatorIdRequestSchema.extend({
  message: z.string().trim().min(1).max(AI_MESSAGE_LIMIT),
  webSearch: z.boolean().optional(),
  conversationId: z.uuid().optional(),
  includeHistory: z.boolean().optional(),
});
export const aiSourceEventSchema = z.strictObject({
  type: z.literal('source'),
  text: z.string().min(1).max(500),
  usage: z
    .strictObject({
      inputTokens: z.int().nonnegative().nullable(),
      cachedInputTokens: z.int().nonnegative().nullable(),
      elapsedMs: z.int().nonnegative(),
      costUsd: z.number().nonnegative().nullable(),
    })
    .optional(),
});
export const aiChatEventSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('progress'), text: z.string() }),
  z.strictObject({ type: z.literal('text'), text: z.string() }),
  aiSourceEventSchema,
  z.strictObject({ type: z.literal('saved'), data: draftDataSchema }),
]);
export const aiChatReplySchema = z.strictObject({
  text: z
    .string()
    .min(1)
    .max(64 * 1024),
  conversationId: z.uuid(),
  costUsd: z.number().nonnegative(),
  costComplete: z.boolean(),
  searchQueries: z.int().nonnegative().nullable().optional(),
});

export const aiChatTurnSchema = aiChatReplySchema.omit({ conversationId: true }).extend({
  message: aiChatRequestSchema.shape.message,
  saved: z.boolean(),
  sources: z.array(aiSourceEventSchema),
});
export const aiChatHistorySchema = z.strictObject({
  turns: z.array(aiChatTurnSchema),
  truncated: z.boolean(),
});
export const aiChatResultSchema = aiChatReplySchema.extend({
  history: aiChatHistorySchema.optional(),
});
