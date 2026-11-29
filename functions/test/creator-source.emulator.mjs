import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, test } from 'node:test';
import { readFileSync } from 'node:fs';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import {
  createCreatorDraft,
  deleteCreatorDraft,
  openCreatorDraft,
  publishCreatorDraft,
  restoreCreatorDraft,
  saveCreatorDraft,
} from '../src/creator.mjs';
import {
  listCreatorSources,
  openCreatorSources,
  removeCreatorSource,
  uploadCreatorSource,
} from '../src/creator-source.mjs';
import {
  SOURCE_MAX_IMAGE_BYTES,
  SOURCE_MAX_PDF_BYTES,
  SOURCE_MAX_REQUEST_BYTES,
} from '../src/contracts/creator-source.mjs';
import { sourcePdf } from './fixtures/source-pdf.mjs';

const projectId = 'demo-historyczny-rybnik';
const app = initializeApp({ projectId }, 'creator-source-test');
const db = getFirestore(app, 'creator-source-test');
const bucket = getStorage(app).bucket(projectId + '.appspot.com');
const auth = { uid: 'admin', token: { admin: true, firebase: { sign_in_provider: 'google.com' } } };
const req = (data = {}) => ({ data, auth, app: { appId: 'test' } });
const fixture = JSON.parse(
  readFileSync(new URL('../../data/places.fixture.json', import.meta.url)),
);
const {
  id: _id,
  createdAt,
  updatedAt,
  published: _published,
  ...place
} = (Array.isArray(fixture) ? fixture : fixture.places)[0];
const content = sourcePdf().toString('base64');
const list = (id) => listCreatorSources(db, req({ id }));
const upload = (id, sourceId, name = 'Synthetic.pdf', bytes = content) =>
  uploadCreatorSource(db, bucket, req({ id, sourceId, name, content: bytes }));
const remove = (id, sourceId) => removeCreatorSource(db, bucket, req({ id, sourceId }));

test('sources require Google admin and App Check and cannot be opened against another place', async () => {
  const draft = await createCreatorDraft(db, req());
  const other = await createCreatorDraft(db, req());
  const sourceId = randomUUID();
  const data = { id: draft.id, sourceId, name: 'Synthetic.pdf', content };
  await assert.rejects(uploadCreatorSource(db, bucket, { ...req(data), auth: null }), {
    code: 'unauthenticated',
  });
  await assert.rejects(listCreatorSources(db, { data: { id: draft.id }, auth }), {
    code: 'unauthenticated',
  });
  await assert.rejects(
    removeCreatorSource(db, bucket, {
      ...req({ id: draft.id, sourceId }),
      auth: { ...auth, token: { ...auth.token, admin: false } },
    }),
    { code: 'permission-denied' },
  );
  await assert.rejects(upload('absent-draft', sourceId), { code: 'not-found' });
  await assert.rejects(
    upload(draft.id, sourceId, 'fake.pdf', Buffer.from('not an image').toString('base64')),
    {
      code: 'invalid-argument',
    },
  );
  const metadata = await upload(draft.id, sourceId);
  assert.equal(metadata.pages, 2);
  assert.equal(metadata.mimeType, 'application/pdf');
  assert.deepEqual(await upload(draft.id, sourceId), metadata);
  assert.deepEqual(await list(draft.id), [{ ...metadata, status: 'ready' }]);
  assert.deepEqual(await list(other.id), []);
  await assert.rejects(openCreatorSources(db, bucket, other.id).read(sourceId), {
    code: 'not-found',
  });
  await remove(other.id, sourceId);
  assert.deepEqual(
    (await openCreatorSources(db, bucket, draft.id).read(sourceId)).bytes,
    sourcePdf(),
  );
  const [files] = await bucket.getFiles({ prefix: `private/creator-sources/${draft.id}/` });
  assert.equal(files.length, 1);
  await remove(draft.id, sourceId);
  assert.deepEqual(await list(draft.id), []);
  assert.equal((await files[0].exists())[0], false);
});

test('publication and restore preserve private sources, and draft deletion removes objects and metadata', async () => {
  const published = await createCreatorDraft(db, req());
  const source = await upload(published.id, randomUUID());
  const candidate = { ...place, slug: 'creator-private-source-fixture' };
  await saveCreatorDraft(db, req({ id: published.id, data: candidate }));
  assert.equal(
    (await publishCreatorDraft(db, req({ id: published.id, data: candidate }))).ok,
    true,
  );
  await openCreatorDraft(db, req({ id: published.id }));
  await restoreCreatorDraft(db, req({ id: published.id }));
  assert.deepEqual(await list(published.id), [{ ...source, status: 'ready' }]);
  assert.equal((await db.doc(`places/${published.id}`).get()).data().sources, undefined);
  await assert.rejects(deleteCreatorDraft(db, req({ id: published.id }), undefined, bucket), {
    code: 'failed-precondition',
  });

  const draft = await createCreatorDraft(db, req());
  await upload(draft.id, randomUUID());
  const [files] = await bucket.getFiles({ prefix: `private/creator-sources/${draft.id}/` });
  assert.equal(files.length, 1);
  const unavailable = {
    file: () => ({
      delete: async () => {
        throw new Error('temporary failure');
      },
    }),
  };
  await assert.rejects(
    deleteCreatorDraft(db, req({ id: draft.id }), undefined, unavailable),
    /temporary failure/,
  );
  assert.equal((await db.doc(`placeDrafts/${draft.id}`).get()).exists, true);
  await assert.rejects(upload(draft.id, randomUUID()), { code: 'failed-precondition' });
  await deleteCreatorDraft(db, req({ id: draft.id }), undefined, bucket);
  assert.equal((await files[0].exists())[0], false);
  assert.equal((await db.doc(`creatorSourceSets/${draft.id}`).get()).exists, false);
  await assert.rejects(list(draft.id), { code: 'not-found' });
});

test('PDFs can reach 20 MiB and images retain their 8 MiB limit', async () => {
  const draft = await createCreatorDraft(db, req());
  const pdf = sourcePdf();
  const xref = pdf.indexOf('xref\n');
  const padding = Buffer.alloc(SOURCE_MAX_PDF_BYTES - pdf.length, 32);
  const trailer = pdf
    .subarray(xref)
    .toString()
    .replace(
      /startxref\n\d+/,
      `startxref\n${xref + padding.length - (String(xref + padding.length).length - String(xref).length)}`,
    );
  const paddedPdf = Buffer.concat([
    pdf.subarray(0, xref),
    padding.subarray(trailer.length - (pdf.length - xref)),
    Buffer.from(trailer),
  ]);
  assert.equal(paddedPdf.length, SOURCE_MAX_PDF_BYTES);
  const sourceId = randomUUID();
  assert.ok(
    Buffer.byteLength(
      JSON.stringify({
        data: { id: draft.id, sourceId, name: 'Limit.pdf', content: paddedPdf.toString('base64') },
      }),
    ) < SOURCE_MAX_REQUEST_BYTES,
  );
  assert.equal(
    (await upload(draft.id, sourceId, 'Limit.pdf', paddedPdf.toString('base64'))).size,
    SOURCE_MAX_PDF_BYTES,
  );
  await assert.rejects(
    upload(
      draft.id,
      randomUUID(),
      'Too large.pdf',
      Buffer.concat([paddedPdf, Buffer.from(' ')]).toString('base64'),
    ),
    { code: 'invalid-argument' },
  );
  await assert.rejects(
    upload(
      draft.id,
      randomUUID(),
      'Disguised.pdf',
      Buffer.alloc(SOURCE_MAX_IMAGE_BYTES + 1).toString('base64'),
    ),
    { code: 'invalid-argument' },
  );
  await deleteCreatorDraft(db, req({ id: draft.id }), undefined, bucket);
});

after(() => deleteApp(app));
