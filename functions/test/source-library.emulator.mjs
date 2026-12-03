import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, test } from 'node:test';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import sharp from 'sharp';
import {
  listSourceLibrary,
  previewLibrarySource,
  removeLibrarySource,
  uploadLibrarySource,
} from '../src/source-library.mjs';
import { sourcePdf } from './fixtures/source-pdf.mjs';

const projectId = 'demo-historyczny-rybnik';
const app = initializeApp({ projectId }, 'source-library-test');
const db = getFirestore(app, 'source-library-test');
const bucket = getStorage(app).bucket(`${projectId}.appspot.com`);
const auth = { uid: 'admin', token: { admin: true, firebase: { sign_in_provider: 'google.com' } } };
const req = (data = {}) => ({ data, auth, app: { appId: 'test' } });
after(() => deleteApp(app));

test('library exposes only validated metadata and private originals to Google administrators', async () => {
  const sourceId = randomUUID();
  const content = sourcePdf().toString('base64');
  const request = req({ sourceId, name: 'Ogłoszenia.pdf', content });
  const original = bucket.file(`private/source-library/${sourceId}/original`);
  await assert.rejects(uploadLibrarySource(db, bucket, { ...request, auth: null }), {
    code: 'unauthenticated',
  });
  await assert.rejects(listSourceLibrary(db, { data: {}, auth }), { code: 'unauthenticated' });
  await assert.rejects(
    previewLibrarySource(db, bucket, {
      ...req({ sourceId }),
      auth: { ...auth, token: { ...auth.token, admin: false } },
    }),
    { code: 'permission-denied' },
  );
  await assert.rejects(previewLibrarySource(db, bucket, req({ sourceId })), { code: 'not-found' });
  await assert.rejects(
    uploadLibrarySource(
      db,
      bucket,
      req({
        ...request.data,
        content: Buffer.from('not a PDF').toString('base64'),
      }),
    ),
    { code: 'invalid-argument' },
  );
  assert.equal((await original.exists())[0], false);

  const pdf = await uploadLibrarySource(db, bucket, request);
  assert.equal(pdf.pages, 2);
  assert.deepEqual(await uploadLibrarySource(db, bucket, request), pdf);
  assert.deepEqual(await previewLibrarySource(db, bucket, req({ sourceId })), {
    mimeType: 'application/pdf',
    content,
  });
  await assert.rejects(
    uploadLibrarySource(db, bucket, req({ ...request.data, name: 'Other.pdf' })),
    {
      code: 'failed-precondition',
    },
  );

  const image = await sharp({ create: { width: 1, height: 1, channels: 3, background: '#fff' } })
    .png()
    .toBuffer();
  const imageContent = image.toString('base64');
  const imageSource = await uploadLibrarySource(
    db,
    bucket,
    req({
      sourceId: randomUUID(),
      name: 'Zdjęcie.png',
      content: imageContent,
    }),
  );
  assert.equal(imageSource.pages, null);
  assert.deepEqual(await previewLibrarySource(db, bucket, req({ sourceId: imageSource.id })), {
    mimeType: 'image/png',
    content: imageContent,
  });

  const entry = db.collection('sourceRegistry').doc('stolarnia-glowik');
  await entry.create({ name: 'Stolarnia Głowik', aliases: [], description: 'Zakład stolarski.' });
  await entry
    .collection('sources')
    .doc(sourceId)
    .create({ pages: [{ from: 2, to: 2 }], note: 'Ogłoszenie.' });
  assert.deepEqual(await listSourceLibrary(db, req()), {
    sources: [pdf, imageSource],
    registry: [
      {
        id: entry.id,
        name: 'Stolarnia Głowik',
        aliases: [],
        description: 'Zakład stolarski.',
        sources: [{ sourceId, title: pdf.title, pages: [{ from: 2, to: 2 }], note: 'Ogłoszenie.' }],
      },
    ],
  });

  const removeRequest = req({ sourceId });
  await assert.rejects(removeLibrarySource(db, bucket, { ...removeRequest, app: null }), {
    code: 'unauthenticated',
  });
  await assert.rejects(
    removeLibrarySource(db, bucket, {
      ...removeRequest,
      auth: { ...auth, token: { ...auth.token, admin: false } },
    }),
    { code: 'permission-denied' },
  );

  const ref = db.collection('librarySources').doc(sourceId);
  const unavailable = {
    file: () => ({
      delete: async () => {
        throw new Error('Storage unavailable');
      },
    }),
  };
  await assert.rejects(removeLibrarySource(db, unavailable, removeRequest), /Storage unavailable/);
  assert.equal((await ref.get()).exists, true);
  assert.equal((await original.exists())[0], true);

  assert.deepEqual(await removeLibrarySource(db, bucket, removeRequest), { ok: true });
  assert.deepEqual(await removeLibrarySource(db, bucket, removeRequest), { ok: true });
  assert.equal((await ref.get()).exists, false);
  assert.equal((await original.exists())[0], false);
  assert.equal((await entry.collection('sources').doc(sourceId).get()).exists, true);
  assert.equal((await listSourceLibrary(db, req())).sources.length, 1);
  await assert.rejects(previewLibrarySource(db, bucket, removeRequest), { code: 'not-found' });
});
