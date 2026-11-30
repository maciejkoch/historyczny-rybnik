import { createHash, randomUUID } from 'node:crypto';
import { HttpsError } from 'firebase-functions/v2/https';
import sharp from 'sharp';
import { authorizeCreator } from './creator.mjs';
import { creatorIdRequestSchema } from './contracts/creator.mjs';
import {
  SOURCE_MAX_IMAGE_BYTES,
  SOURCE_MAX_PDF_BYTES,
  SOURCE_MAX_FILES,
  sourceListSchema,
  sourceManagementListSchema,
  sourceMetadataSchema,
  sourceRequestSchema,
  sourceUploadSchema,
} from './contracts/creator-source.mjs';
import { inspectSourcePdf } from './creator-source-pdf.mjs';
import {
  availableSourceSet,
  deleteSourceFile,
  sourceFile,
  sourceRegistry,
  uploadInProgress,
} from './creator-source-registry.mjs';

const IMAGE_TYPES = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
const UPLOAD_LEASE_MS = 120_000;
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const invalidFile = () =>
  new HttpsError(
    'invalid-argument',
    'Wybierz czytelny PDF do 20 MiB lub obraz JPEG, PNG albo WebP do 8 MiB.',
  );

function parse(schema, data) {
  const result = schema.safeParse(data);
  if (!result.success)
    throw new HttpsError('invalid-argument', 'Nieprawidłowe dane źródła lub za duży plik.');
  return result.data;
}

function resizeSourceImage(bytes) {
  return sharp(bytes, { limitInputPixels: 24_000_000, failOn: 'error' })
    .autoOrient()
    .resize({ width: 1800, height: 1800, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 85 });
}

async function inspect(bytes) {
  if (/^%PDF-\d\.\d/.test(bytes.subarray(0, 8).toString('ascii'))) {
    try {
      const { pages } = await inspectSourcePdf(bytes);
      return { mimeType: 'application/pdf', pages };
    } catch {
      throw new HttpsError('invalid-argument', 'Nie udało się otworzyć PDF-u. Limit to 500 stron.');
    }
  }
  if (bytes.length > SOURCE_MAX_IMAGE_BYTES)
    throw new HttpsError('invalid-argument', 'Obraz może mieć maksymalnie 8 MiB.');
  try {
    const image = sharp(bytes, { limitInputPixels: 24_000_000, failOn: 'error' });
    const { format, pages } = await image.metadata();
    if (!Object.hasOwn(IMAGE_TYPES, format) || (pages ?? 1) !== 1) throw invalidFile();
    await resizeSourceImage(bytes).toBuffer();
    return { mimeType: IMAGE_TYPES[format], pages: null };
  } catch {
    throw invalidFile();
  }
}

async function readSet(db, id) {
  return db.runTransaction(
    async (tx) => {
      const [draft, set] = await Promise.all([
        tx.get(db.collection('placeDrafts').doc(id)),
        tx.get(sourceRegistry(db, id)),
      ]);
      if (!draft.exists) throw new HttpsError('not-found', 'Szkic jest niedostępny.');
      return availableSourceSet(set);
    },
    { readOnly: true },
  );
}

export async function listCreatorSources(db, request, checkAccess = authorizeCreator) {
  checkAccess(request);
  const { id } = parse(creatorIdRequestSchema, request.data);
  const set = await readSet(db, id);
  return sourceManagementListSchema.parse(
    set.entries.map((entry) => ({
      ...entry.metadata,
      status: entry.state === 'uploading' && !uploadInProgress(entry) ? 'failed' : entry.state,
    })),
  );
}

export function openCreatorSources(db, bucket, id) {
  return {
    list: () =>
      readSet(db, id).then(({ entries }) =>
        sourceListSchema.parse(
          entries.filter(({ state }) => state === 'ready').map(({ metadata }) => metadata),
        ),
      ),
    async read(sourceId, limit) {
      const set = await readSet(db, id);
      const entry = set.entries.find(
        ({ metadata, state }) => metadata.id === sourceId && state === 'ready',
      );
      if (!entry) throw new HttpsError('not-found', 'Źródło jest niedostępne dla tego miejsca.');
      const metadata = sourceMetadataSchema.parse(entry.metadata);
      const reason = limit?.(metadata);
      if (reason) throw new HttpsError('resource-exhausted', reason);
      const chunks = [];
      let size = 0;
      for await (const chunk of sourceFile(bucket, id, entry).createReadStream()) {
        size += chunk.length;
        if (size > metadata.size) throw new Error('Invalid source size');
        chunks.push(chunk);
      }
      const bytes = Buffer.concat(chunks);
      if (size !== metadata.size || sha256(bytes) !== entry.hash)
        throw new Error('Invalid source content');
      return { metadata, bytes };
    },
  };
}

export async function uploadCreatorSource(db, bucket, request, checkAccess = authorizeCreator) {
  checkAccess(request);
  const { id, sourceId, name, content } = parse(sourceUploadSchema, request.data);
  const bytes = Buffer.from(content, 'base64');
  if (!bytes.length || bytes.length > SOURCE_MAX_PDF_BYTES || bytes.toString('base64') !== content)
    throw invalidFile();
  await readSet(db, id);
  const hash = sha256(bytes);
  const metadata = sourceMetadataSchema.parse({
    id: sourceId,
    name,
    size: bytes.length,
    ...(await inspect(bytes)),
  });
  const ref = sourceRegistry(db, id);
  const draftRef = db.collection('placeDrafts').doc(id);
  const token = randomUUID();
  const entry = await db.runTransaction(async (tx) => {
    const [draft, snapshot] = await Promise.all([tx.get(draftRef), tx.get(ref)]);
    if (!draft.exists) throw new HttpsError('not-found', 'Szkic jest niedostępny.');
    const set = availableSourceSet(snapshot);
    const previous = set.entries.find((item) => item.metadata.id === sourceId);
    if (previous) {
      if (
        previous.hash !== hash ||
        previous.metadata.name !== name ||
        previous.state === 'deleting'
      )
        throw new HttpsError('failed-precondition', 'Wybierz plik ponownie.');
      if (previous.state === 'ready') return previous;
      if (uploadInProgress(previous))
        throw new HttpsError(
          'failed-precondition',
          'Plik jest już przesyłany. Spróbuj ponownie za chwilę.',
        );
    } else if (set.entries.length >= SOURCE_MAX_FILES) {
      throw new HttpsError('resource-exhausted', 'Jedno miejsce może mieć maksymalnie 20 źródeł.');
    }
    const pending = {
      metadata,
      hash,
      objectId: previous?.objectId ?? randomUUID(),
      state: 'uploading',
      token,
      leaseUntil: Date.now() + UPLOAD_LEASE_MS,
    };
    tx.set(ref, { ...set, entries: [...set.entries.filter((item) => item !== previous), pending] });
    return pending;
  });
  if (entry.state === 'ready') return entry.metadata;

  const file = sourceFile(bucket, id, entry);
  const finish = (state) =>
    db.runTransaction(async (tx) => {
      const snapshot = await tx.get(ref);
      const set = snapshot.data();
      const current = set?.entries.find((item) => item.objectId === entry.objectId);
      if (set?.deleting || current?.state !== 'uploading' || current.token !== token)
        return { updated: false, untracked: !current };
      tx.set(ref, {
        ...set,
        entries: set.entries.map((item) =>
          item === current ? { ...item, state, leaseUntil: 0 } : item,
        ),
      });
      return { updated: true };
    });

  try {
    try {
      await file.save(bytes, {
        resumable: false,
        timeout: 20_000,
        contentType: metadata.mimeType,
        metadata: { cacheControl: 'private, no-store', metadata: { sha256: hash } },
        preconditionOpts: { ifGenerationMatch: 0 },
      });
    } catch (error) {
      if (Number(error.code) !== 412 || (await file.getMetadata())[0].metadata?.sha256 !== hash)
        throw error;
    }
    const result = await finish('ready');
    if (!result.updated) {
      if (result.untracked) await deleteSourceFile(bucket, id, entry);
      throw new HttpsError('failed-precondition', 'Przesyłanie źródła zostało przerwane.');
    }
    return metadata;
  } catch (error) {
    await finish('uploading');
    throw error;
  }
}

export async function removeCreatorSource(db, bucket, request, checkAccess = authorizeCreator) {
  checkAccess(request);
  const { id, sourceId } = parse(sourceRequestSchema, request.data);
  const ref = sourceRegistry(db, id);
  const entry = await db.runTransaction(async (tx) => {
    const [draft, snapshot] = await Promise.all([
      tx.get(db.collection('placeDrafts').doc(id)),
      tx.get(ref),
    ]);
    if (!draft.exists) throw new HttpsError('not-found', 'Szkic jest niedostępny.');
    const set = availableSourceSet(snapshot);
    const item = set.entries.find(({ metadata }) => metadata.id === sourceId);
    if (!item) return null;
    if (uploadInProgress(item))
      throw new HttpsError('failed-precondition', 'Poczekaj na zakończenie przesyłania.');
    tx.set(ref, {
      ...set,
      entries: set.entries.map((other) =>
        other === item ? { ...item, state: 'deleting' } : other,
      ),
    });
    return item;
  });
  if (entry) {
    await deleteSourceFile(bucket, id, entry);
    await db.runTransaction(async (tx) => {
      const snapshot = await tx.get(ref);
      const set = snapshot.data();
      if (!set || set.deleting) return;
      const entries = set.entries.filter((item) => item.objectId !== entry.objectId);
      if (entries.length) tx.set(ref, { ...set, entries });
      else tx.delete(ref);
    });
  }
  return { ok: true };
}
