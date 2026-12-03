import { z } from 'zod';
import { creatorIdRequestSchema } from './creator.mjs';

export const SOURCE_MAX_IMAGE_BYTES = 8 * 1024 * 1024;
export const SOURCE_MAX_PDF_BYTES = 20 * 1024 * 1024;
const SOURCE_MAX_BASE64_BYTES = Math.ceil(SOURCE_MAX_PDF_BYTES / 3) * 4;
export const SOURCE_MAX_REQUEST_BYTES = SOURCE_MAX_BASE64_BYTES + 4096;
export const SOURCE_MAX_FILES = 20;
export const SOURCE_MAX_PAGES = 500;
export const SOURCE_MIME_TYPES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];

export const sourceIdSchema = z.uuid();
const sourceNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(180)
  .regex(/^[^/\\\p{C}]+$/u);
export const sourceRequestSchema = creatorIdRequestSchema.extend({ sourceId: sourceIdSchema });
export const sourceUploadSchema = sourceRequestSchema.extend({
  name: sourceNameSchema,
  content: z.string().min(4).max(SOURCE_MAX_BASE64_BYTES),
});
export const sourceMetadataSchema = z.strictObject({
  id: sourceIdSchema,
  name: sourceNameSchema,
  mimeType: z.enum(SOURCE_MIME_TYPES),
  size: z.int().positive().max(SOURCE_MAX_PDF_BYTES),
  pages: z.int().positive().max(SOURCE_MAX_PAGES).nullable(),
});
export const sourceListSchema = z.array(sourceMetadataSchema).max(SOURCE_MAX_FILES);
export const sourceManagementListSchema = z
  .array(
    sourceMetadataSchema.extend({
      status: z.enum(['ready', 'uploading', 'failed', 'deleting']),
    }),
  )
  .max(SOURCE_MAX_FILES);
