import { z } from 'zod';
import { creatorIdRequestSchema, draftDataSchema } from './creator.mjs';

export const AI_MESSAGE_LIMIT = 6000;
export const AI_HISTORY_LIMIT = 12;
export const WEB_SEARCH_QUERY_RATE_USD = 0.014;
export const aiChatRequestSchema = creatorIdRequestSchema.extend({
  message: z.string().trim().min(1).max(AI_MESSAGE_LIMIT),
  webSearch: z.boolean().optional(),
  pendingApproval: z.boolean().optional(),
  history: z
    .array(
      z.strictObject({
        role: z.enum(['user', 'model']),
        text: z.string().min(1).max(AI_MESSAGE_LIMIT),
      }),
    )
    .max(AI_HISTORY_LIMIT),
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
  aiSourceEventSchema,
  z.strictObject({ type: z.literal('saved'), data: draftDataSchema }),
]);
export const aiChatReplySchema = z.strictObject({
  text: z.string().min(1).max(AI_MESSAGE_LIMIT),
  approval: z.boolean(),
  costUsd: z.number().nonnegative(),
  costComplete: z.boolean(),
  searchQueries: z.int().nonnegative().nullable().optional(),
});
