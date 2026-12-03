import { HttpsError } from 'firebase-functions/v2/https';
import { z } from 'zod';
import {
  libraryPreviewSchema,
  librarySourceRequestSchema,
  librarySourceSchema,
  libraryUploadSchema,
  registrySourceDetailsSchema,
  sourceLibrarySchema,
} from './contracts/source-library.mjs';
import { authorizeCreator } from './creator.mjs';
import {
  decodeSourceUpload,
  inspectSourceFile,
  readSourceBytes,
  sha256,
} from './creator-source-file.mjs';

const storedLibrarySourceSchema = librarySourceSchema.extend({
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  storagePath: z.string(),
  publisherUrl: z.url({ protocol: /^https?$/ }).optional(),
});
const pathFor = (id) => `private/source-library/${id}/original`;
const emptyRequest = z.strictObject({});
const compareByTitle = (a, b) => a.title.localeCompare(b.title, 'pl');

function parseRequest(schema, data) {
  const parsed = schema.safeParse(data);
  if (!parsed.success) throw new HttpsError('invalid-argument', 'Nieprawidłowe dane źródła.');
  return parsed.data;
}

function publicMetadata({ id, title, name, mimeType, size, pages }) {
  return librarySourceSchema.parse({ id, title, name, mimeType, size, pages });
}

export async function listSourceLibrary(db, request, checkAccess = authorizeCreator) {
  checkAccess(request);
  parseRequest(emptyRequest, request.data);
  return db.runTransaction(
    async (tx) => {
      const [catalog, entries] = await Promise.all([
        tx.get(db.collection('librarySources')),
        tx.get(db.collection('sourceRegistry')),
      ]);
      const sources = catalog.docs.map((doc) => publicMetadata({ ...doc.data(), id: doc.id }));
      const byId = new Map(sources.map((source) => [source.id, source]));
      const registry = await Promise.all(
        entries.docs.map(async (doc) => {
          const links = await tx.get(doc.ref.collection('sources'));
          const references = links.docs.flatMap((link) => {
            const source = byId.get(link.id);
            if (!source) return [];
            const details = registrySourceDetailsSchema.parse(link.data());
            return [{ ...details, sourceId: source.id, title: source.title }];
          });
          return { ...doc.data(), id: doc.id, sources: references.sort(compareByTitle) };
        }),
      );
      return sourceLibrarySchema.parse({
        sources: sources.sort(compareByTitle),
        registry: registry.sort((a, b) => a.name.localeCompare(b.name, 'pl')),
      });
    },
    { readOnly: true },
  );
}

export async function uploadLibrarySource(db, bucket, request, checkAccess = authorizeCreator) {
  checkAccess(request);
  const { sourceId, name, content } = parseRequest(libraryUploadSchema, request.data);
  const bytes = decodeSourceUpload(content);
  const hash = sha256(bytes);
  const ref = db.collection('librarySources').doc(sourceId);
  const storagePath = pathFor(sourceId);

  function existingSource(snapshot) {
    if (!snapshot.exists) return null;
    const source = storedLibrarySourceSchema.parse(snapshot.data());
    if (source.sha256 !== hash || source.name !== name)
      throw new HttpsError('failed-precondition', 'Wybierz plik ponownie.');
    return publicMetadata(source);
  }

  const existing = existingSource(await ref.get());
  if (existing) return existing;
  const metadata = librarySourceSchema.parse({
    id: sourceId,
    name,
    title: name,
    size: bytes.length,
    ...(await inspectSourceFile(bytes)),
  });
  const file = bucket.file(storagePath);
  try {
    await file.save(bytes, {
      resumable: false,
      timeout: 20_000,
      contentType: metadata.mimeType,
      metadata: { cacheControl: 'private, no-store', metadata: { sha256: hash } },
      preconditionOpts: { ifGenerationMatch: 0 },
    });
  } catch (error) {
    if (Number(error.code) !== 412) throw error;
    if ((await file.getMetadata())[0].metadata?.sha256 !== hash)
      throw new HttpsError('failed-precondition', 'Wybierz plik ponownie.');
  }

  // If the previous attempt stopped after storing the file, the same request completes the record.
  return db.runTransaction(async (tx) => {
    const current = existingSource(await tx.get(ref));
    if (current) return current;
    tx.create(ref, storedLibrarySourceSchema.parse({ ...metadata, sha256: hash, storagePath }));
    return metadata;
  });
}

export async function previewLibrarySource(db, bucket, request, checkAccess = authorizeCreator) {
  checkAccess(request);
  const { sourceId } = parseRequest(librarySourceRequestSchema, request.data);
  const snapshot = await db.collection('librarySources').doc(sourceId).get();
  if (!snapshot.exists) throw new HttpsError('not-found', 'Źródło jest niedostępne.');
  const source = storedLibrarySourceSchema.parse(snapshot.data());
  const bytes = await readSourceBytes(bucket.file(pathFor(sourceId)), source, source.sha256);
  return libraryPreviewSchema.parse({
    mimeType: source.mimeType,
    content: bytes.toString('base64'),
  });
}

export async function removeLibrarySource(db, bucket, request, checkAccess = authorizeCreator) {
  checkAccess(request);
  const { sourceId } = parseRequest(librarySourceRequestSchema, request.data);
  const ref = db.collection('librarySources').doc(sourceId);
  const source = await ref.get();
  if (!source.exists) return { ok: true };

  // Keep the catalogue entry available for a retry if deleting the original fails.
  await bucket.file(pathFor(sourceId)).delete({ ignoreNotFound: true });
  await db.runTransaction(async (tx) => {
    const current = await tx.get(ref);
    if (current.updateTime?.isEqual(source.updateTime)) tx.delete(ref);
  });
  return { ok: true };
}
