import { z } from 'zod';
import { creatorIdRequestSchema, draftDataSchema } from './creator.mjs';

export const AI_MESSAGE_LIMIT = 6000;
export const AI_HISTORY_LIMIT = 12;
export const aiChatRequestSchema = creatorIdRequestSchema.extend({
  message: z.string().trim().min(1).max(AI_MESSAGE_LIMIT),
  history: z
    .array(
      z.strictObject({
        role: z.enum(['user', 'model']),
        text: z.string().min(1).max(AI_MESSAGE_LIMIT),
      }),
    )
    .max(AI_HISTORY_LIMIT),
});
export const aiChatEventSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('progress'), text: z.string() }),
  z.strictObject({ type: z.literal('saved'), data: draftDataSchema }),
]);
export const aiChatReplySchema = z.strictObject({
  text: z.string().min(1).max(AI_MESSAGE_LIMIT),
  approval: z.boolean(),
  costUsd: z.number().nonnegative(),
  costComplete: z.boolean(),
});
