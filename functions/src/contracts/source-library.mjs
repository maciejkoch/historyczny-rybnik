import { z } from 'zod';
import {
  SOURCE_MAX_PAGES,
  sourceIdSchema,
  sourceMetadataSchema,
  sourceUploadSchema,
} from './creator-source.mjs';
import { idSchema } from './places.mjs';

export const libraryUploadSchema = sourceUploadSchema.omit({ id: true });
export const librarySourceRequestSchema = z.strictObject({ sourceId: sourceIdSchema });
export const librarySourceSchema = sourceMetadataSchema.extend({
  title: z.string().trim().min(1).max(180),
});
export const libraryPreviewSchema = z.strictObject({
  mimeType: sourceMetadataSchema.shape.mimeType,
  content: libraryUploadSchema.shape.content,
});

const registryMetadata = z.strictObject({
  name: z.string().trim().min(1).max(200),
  aliases: z.array(z.string().trim().min(1).max(200)),
  description: z.string().trim().max(2000),
});
export const registrySourceDetailsSchema = z.strictObject({
  pages: z.array(
    z
      .strictObject({
        from: z.int().positive().max(SOURCE_MAX_PAGES),
        to: z.int().positive().max(SOURCE_MAX_PAGES),
      })
      .refine(({ from, to }) => from <= to),
  ),
  note: z.string().trim().max(1000),
});
export const registryEntrySchema = registryMetadata.extend({
  id: idSchema,
  sources: z.array(
    registrySourceDetailsSchema.extend({
      sourceId: sourceIdSchema,
      title: librarySourceSchema.shape.title,
    }),
  ),
});
export const sourceLibrarySchema = z.strictObject({
  sources: z.array(librarySourceSchema),
  registry: z.array(registryEntrySchema),
});
