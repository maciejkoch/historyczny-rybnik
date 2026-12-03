import { isDeepStrictEqual } from 'node:util';
import { FieldValue, GeoPoint } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import { CREATOR_AI_CONVERSATIONS } from './contracts/creator-ai.mjs';
import { requireApp } from './service.mjs';
import {
  availableSourceSet,
  deleteSourceFile,
  sourceRegistry,
  uploadInProgress,
} from './creator-source-registry.mjs';
import { publicationCandidate, validatePublication } from './contracts/publication.mjs';
import {
  creatorEmptyRequestSchema,
  creatorIdRequestSchema,
  creatorListResponseSchema,
  creatorSaveRequestSchema,
  draftDataSchema,
  draftResponseSchema,
} from './contracts/creator.mjs';

const fields = [
  'name',
  'slug',
  'description',
  'tags',
  'documentedPeriod',
  'existsToday',
  'historicalAddress',
  'location',
  'mentions',
  'materials',
];
export function requireCreatorIdentity(request) {
  if (!request.auth || request.auth.token.firebase?.sign_in_provider !== 'google.com')
    throw new HttpsError('unauthenticated', 'Google authentication required');
  if (request.auth.token.admin !== true)
    throw new HttpsError('permission-denied', 'Administrator role required');
}
export function authorizeCreator(request) {
  requireApp(request);
  requireCreatorIdentity(request);
}
function validate(schema, value) {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new HttpsError('invalid-argument', 'Invalid request');
  return parsed.data;
}
function data(value) {
  const result = Object.fromEntries(
    fields.filter((field) => value[field] !== undefined).map((field) => [field, value[field]]),
  );
  const point = result.location?.coordinates;
  if (point && typeof point.latitude === 'number' && typeof point.longitude === 'number')
    result.location = {
      ...result.location,
      coordinates: { lat: point.latitude, lng: point.longitude },
    };
  return draftDataSchema.parse(result);
}
function draftDto(snapshot) {
  const value = snapshot.data();
  return draftResponseSchema.parse({
    id: snapshot.id,
    data: data(value),
    createdAt: value.createdAt.toDate().toISOString(),
    updatedAt: value.updatedAt.toDate().toISOString(),
  });
}
export async function listCreatorPlaces(db, request, checkAccess = authorizeCreator) {
  checkAccess(request);
  validate(creatorEmptyRequestSchema, request.data);
  const [places, drafts] = await Promise.all([
    db.collection('places').where('published', '==', true).limit(1001).get(),
    db.collection('placeDrafts').limit(1001).get(),
  ]);
  if (places.size > 1000 || drafts.size > 1000)
    throw new HttpsError('resource-exhausted', 'Catalogue too large');
  const index = new Map(drafts.docs.map((doc) => [doc.id, doc]));
  const items = places.docs.map((place) => {
    const draft = index.get(place.id);
    index.delete(place.id);
    const published = data(place.data());
    const edited = draft && data(draft.data());
    const normalized = (value) =>
      publicationCandidate(place.id, value, '2000-01-01T00:00:00Z', '2000-01-01T00:00:00Z');
    return {
      id: place.id,
      name: edited?.name || published.name,
      tagId: (edited?.tags ?? published.tags)?.[0]?.id || null,
      status:
        edited && !isDeepStrictEqual(normalized(edited), normalized(published))
          ? 'modified'
          : 'published',
    };
  });
  for (const doc of index.values()) {
    const draft = data(doc.data());
    items.push({
      id: doc.id,
      name: draft.name ?? '',
      tagId: draft.tags?.[0]?.id || null,
      status: 'draft',
    });
  }
  items.sort((a, b) => a.name.localeCompare(b.name, 'pl') || a.id.localeCompare(b.id));
  return creatorListResponseSchema.parse({ places: items });
}
export async function createCreatorDraft(db, request, checkAccess = authorizeCreator) {
  checkAccess(request);
  validate(creatorEmptyRequestSchema, request.data);
  const ref = db.collection('placeDrafts').doc();
  await ref.create({
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  });
  return draftDto(await ref.get());
}
export async function openCreatorDraft(db, request, checkAccess = authorizeCreator) {
  checkAccess(request);
  const { id } = validate(creatorIdRequestSchema, request.data);
  const ref = db.collection('placeDrafts').doc(id),
    place = db.collection('places').doc(id);
  await db.runTransaction(async (tx) => {
    const [draft, published] = await Promise.all([tx.get(ref), tx.get(place)]);
    if (draft.exists) return;
    if (!published.exists || published.data().published !== true)
      throw new HttpsError('not-found', 'Place unavailable');
    data(published.data());
    const copy = Object.fromEntries(fields.map((field) => [field, published.data()[field]]));
    tx.create(ref, {
      ...copy,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
  });
  const saved = await ref.get();
  if (!saved.exists) throw new HttpsError('not-found', 'Draft unavailable');
  return draftDto(saved);
}
export async function deleteCreatorDraft(db, request, checkAccess = authorizeCreator, bucket) {
  checkAccess(request);
  const { id } = validate(creatorIdRequestSchema, request.data);
  const ref = db.collection('placeDrafts').doc(id);
  const place = db.collection('places').doc(id);
  const sources = sourceRegistry(db, id);
  const conversations = db.collection(CREATOR_AI_CONVERSATIONS).where('draftId', '==', id);
  const removeDraft = async (tx, published) => {
    const historyRefs = await tx.get(conversations.select());
    for (const conversation of historyRefs.docs) tx.delete(conversation.ref);
    if (published.exists) tx.delete(place);
    tx.delete(ref);
    tx.delete(sources);
  };
  const entries = await db.runTransaction(async (tx) => {
    const [draft, published, snapshot] = await Promise.all([
      tx.get(ref),
      tx.get(place),
      tx.get(sources),
    ]);
    if (!draft.exists) throw new HttpsError('not-found', 'Draft unavailable');
    if (published.exists && published.data().published === true)
      throw new HttpsError('failed-precondition', 'Place cannot be deleted');
    const entries = snapshot.data()?.entries ?? [];
    if (entries.length === 0) {
      await removeDraft(tx, published);
      return [];
    }
    if (entries.some(uploadInProgress))
      throw new HttpsError('failed-precondition', 'Poczekaj na zakończenie przesyłania źródeł.');
    if (!bucket) throw new HttpsError('unavailable', 'Usuwanie źródeł jest niedostępne.');
    tx.set(sources, { deleting: true, entries });
    return entries;
  });
  if (entries.length) {
    for (const entry of entries) await deleteSourceFile(bucket, id, entry);
    await db.runTransaction(async (tx) => {
      const [draft, published, snapshot] = await Promise.all([
        tx.get(ref),
        tx.get(place),
        tx.get(sources),
      ]);
      if (!draft.exists) return;
      if (!snapshot.data()?.deleting || published.data()?.published === true)
        throw new HttpsError('failed-precondition', 'Nie można dokończyć usuwania szkicu.');
      await removeDraft(tx, published);
    });
  }
  return { ok: true };
}

export async function saveCreatorDraft(db, request, checkAccess = authorizeCreator) {
  checkAccess(request);
  const { id, data: content } = validate(creatorSaveRequestSchema, request.data);
  await writeDraft(db, id, () => content);
  return { ok: true };
}

async function writeDraft(db, id, update) {
  const ref = db.collection('placeDrafts').doc(id);
  return db.runTransaction(async (tx) => {
    const current = await tx.get(ref);
    if (!current.exists) throw new HttpsError('not-found', 'Draft unavailable');
    const content = update(current);
    tx.set(ref, {
      ...content,
      createdAt: current.data().createdAt,
      updatedAt: FieldValue.serverTimestamp(),
    });
    return content;
  });
}

export async function readCreatorAiDraft(db, id) {
  const [draft, place] = await Promise.all([
    db.collection('placeDrafts').doc(id).get(),
    db.collection('places').doc(id).get(),
  ]);
  if (!draft.exists) throw new HttpsError('not-found', 'Draft unavailable');
  return { data: draftDto(draft).data, existingPlace: place.exists };
}

export async function patchCreatorAiDraft(db, id, patch, expectedDraft, signal, attachment) {
  return writeDraft(db, id, (current) => {
    signal.throwIfAborted();
    const previous = data(current.data());
    if (!isDeepStrictEqual(previous, expectedDraft))
      throw new HttpsError('failed-precondition', 'Draft changed');
    for (const material of patch.materials ?? []) {
      if (
        !previous.materials?.some((stored) =>
          [
            'materialId',
            'storagePath',
            'thumbnailPath',
            'sha256',
            'thumbnailSha256',
            'width',
            'height',
          ].every((key) => stored[key] === material[key]),
        )
      )
        throw new HttpsError('invalid-argument', 'Use an existing draft material');
    }
    const updated = { ...previous, ...patch };
    if (attachment) {
      const { material, mentionId } = attachment;
      const { materialId } = material;
      const materials = updated.materials ?? [];
      if (!materials.some((entry) => entry.materialId === materialId))
        updated.materials = [...materials, material];
      if (mentionId) {
        if (!updated.mentions?.some((mention) => mention.id === mentionId))
          throw new HttpsError('invalid-argument', 'Mention unavailable for material');
        updated.mentions = updated.mentions.map((mention) =>
          mention.id === mentionId
            ? {
                ...mention,
                materialIds: [...new Set([...(mention.materialIds ?? []), materialId])],
              }
            : mention,
        );
      }
    }
    return validate(draftDataSchema, updated);
  });
}

export async function validateCreatorPublication(db, request, checkAccess = authorizeCreator) {
  checkAccess(request);
  const { id, data: expected } = validate(creatorSaveRequestSchema, request.data);
  const [draft, current] = await Promise.all([
    db.collection('placeDrafts').doc(id).get(),
    db.collection('places').doc(id).get(),
  ]);
  if (!draft.exists || !isDeepStrictEqual(data(draft.data()), expected))
    throw new HttpsError('failed-precondition', 'Draft changed');
  const now = new Date().toISOString();
  const result = validatePublication(id, expected, now, now);
  if (!result.success)
    return {
      ok: false,
      issues: result.error.issues.map((issue) => ({
        path: issue.path.map(String),
        code: issue.code,
      })),
    };
  const slug = result.data.slug;
  if (current.exists && current.data().slug !== slug)
    return { ok: false, issues: [{ path: ['slug'], code: 'slug_changed' }] };
  const matches = await db.collection('places').where('slug', '==', slug).limit(2).get();
  if (matches.docs.some((doc) => doc.id !== id))
    return { ok: false, issues: [{ path: ['slug'], code: 'slug_taken' }] };
  return { ok: true, issues: [] };
}
export async function publishCreatorDraft(db, request, checkAccess = authorizeCreator) {
  checkAccess(request);
  const { id, data: expected } = validate(creatorSaveRequestSchema, request.data);
  const draftRef = db.collection('placeDrafts').doc(id);
  const placeRef = db.collection('places').doc(id);
  return db.runTransaction(async (tx) => {
    const [draft, current, sources] = await Promise.all([
      tx.get(draftRef),
      tx.get(placeRef),
      tx.get(sourceRegistry(db, id)),
    ]);
    availableSourceSet(sources);
    if (!draft.exists) throw new HttpsError('not-found', 'Draft unavailable');
    if (!isDeepStrictEqual(data(draft.data()), expected))
      throw new HttpsError('failed-precondition', 'Draft changed');
    const now = new Date().toISOString();
    const result = validatePublication(id, data(draft.data()), now, now);
    if (!result.success)
      return {
        ok: false,
        issues: result.error.issues.map((issue) => ({
          path: issue.path.map(String),
          code: issue.code,
        })),
      };
    const value = result.data;
    if (current.exists && current.data().slug !== value.slug)
      return { ok: false, issues: [{ path: ['slug'], code: 'slug_changed' }] };
    const matches = await tx.get(db.collection('places').where('slug', '==', value.slug).limit(2));
    if (matches.docs.some((doc) => doc.id !== id))
      return { ok: false, issues: [{ path: ['slug'], code: 'slug_taken' }] };
    const { id: _id, ...record } = value;
    tx.set(placeRef, {
      ...record,
      location: {
        ...value.location,
        coordinates: value.location.coordinates
          ? new GeoPoint(value.location.coordinates.lat, value.location.coordinates.lng)
          : null,
      },
      createdAt: current.exists ? current.data().createdAt : FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    return { ok: true, issues: [] };
  });
}
export async function restoreCreatorDraft(db, request, checkAccess = authorizeCreator) {
  checkAccess(request);
  const { id } = validate(creatorIdRequestSchema, request.data);
  const draftRef = db.collection('placeDrafts').doc(id),
    placeRef = db.collection('places').doc(id);
  await db.runTransaction(async (tx) => {
    const [draft, place] = await Promise.all([tx.get(draftRef), tx.get(placeRef)]);
    if (!draft.exists || !place.exists || place.data().published !== true)
      throw new HttpsError('failed-precondition', 'Published place unavailable');
    const content = data(place.data());
    const coordinates = place.data().location.coordinates;
    tx.set(draftRef, {
      ...content,
      location: { ...content.location, coordinates },
      createdAt: draft.data().createdAt,
      updatedAt: FieldValue.serverTimestamp(),
    });
  });
  return { ok: true };
}
export async function unpublishCreatorPlace(db, request, checkAccess = authorizeCreator) {
  checkAccess(request);
  const { id } = validate(creatorIdRequestSchema, request.data);
  const draftRef = db.collection('placeDrafts').doc(id),
    placeRef = db.collection('places').doc(id);
  await db.runTransaction(async (tx) => {
    const [draft, place] = await Promise.all([tx.get(draftRef), tx.get(placeRef)]);
    if (!draft.exists || !place.exists || place.data().published !== true)
      throw new HttpsError('failed-precondition', 'Published place unavailable');
    tx.update(placeRef, { published: false, updatedAt: FieldValue.serverTimestamp() });
  });
  return { ok: true };
}
