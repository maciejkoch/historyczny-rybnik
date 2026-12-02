import { z } from 'zod';
import { creatorIdRequestSchema, draftDataSchema } from './creator.mjs';

export const AI_MESSAGE_LIMIT = 6000;
export const WEB_SEARCH_QUERY_RATE_USD = 0.014;
const aiMessageRequestSchema = creatorIdRequestSchema.extend({
  message: z.string().trim().min(1).max(AI_MESSAGE_LIMIT),
  webSearch: z.boolean().optional(),
  conversationId: z.uuid().optional(),
});
const aiDecisionRequestSchema = creatorIdRequestSchema.extend({
  conversationId: z.uuid(),
  proposalId: z.uuid(),
  decision: z.enum(['approve', 'reject']),
});
export const aiChatRequestSchema = z.union([aiMessageRequestSchema, aiDecisionRequestSchema]);
export const aiApprovalSchema = z.strictObject({
  proposalId: z.uuid(),
  patch: draftDataSchema,
});
export const AI_APPROVAL_MESSAGES = {
  approve: 'Zatwierdzam przedstawiony plan.',
  reject: 'Odrzucam przedstawiony plan.',
};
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
  approval: aiApprovalSchema.nullable(),
  savedDraft: draftDataSchema.optional(),
  conversationId: z.uuid(),
  costUsd: z.number().nonnegative(),
  costComplete: z.boolean(),
  searchQueries: z.int().nonnegative().nullable().optional(),
});
