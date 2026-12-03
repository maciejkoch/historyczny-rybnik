import { creatorAiHistory } from './creator-ai-history.mjs';
// Local-only API. This entry point is never exported by Firebase Functions.
import express from 'express';
import { createRequire } from 'node:module';
import { Firestore } from '@google-cloud/firestore';
import { GoogleAuth, OAuth2Client } from 'google-auth-library';
import { Storage } from '@google-cloud/storage';
import { creatorSourceBucket } from './creator-source-registry.mjs';
import {
  listCreatorSources,
  openCreatorSources,
  removeCreatorSource,
  uploadCreatorSource,
} from './creator-source.mjs';
import { uploadCreatorMaterial } from './creator-material.mjs';
import {
  listSourceLibrary,
  previewLibrarySource,
  removeLibrarySource,
  uploadLibrarySource,
} from './source-library.mjs';
import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import {
  listCreatorPlaces,
  createCreatorDraft,
  openCreatorDraft,
  deleteCreatorDraft,
  saveCreatorDraft,
  publishCreatorDraft,
  validateCreatorPublication,
  restoreCreatorDraft,
  unpublishCreatorPlace,
  requireCreatorIdentity,
} from './creator.mjs';
import { HttpsError } from 'firebase-functions/v2/https';
import { createCreatorAi } from './creator-ai.mjs';
import { SOURCE_MAX_REQUEST_BYTES } from './contracts/creator-source.mjs';
import { authenticateLocal } from './creator-local-auth.mjs';
if (
  process.env.FIRESTORE_EMULATOR_HOST ||
  process.env.FIREBASE_AUTH_EMULATOR_HOST ||
  process.env.K_SERVICE ||
  process.env.FUNCTION_TARGET
) {
  throw new Error(
    'Local creator requires the real dev database and must not run in a deployed function.',
  );
}
const projectId = 'historyczny-rybnik';
const options = { projectId, databaseId: 'places-dev' };
let storageAuthClient;
let metricsCredentials;
const metrics = process.argv.includes('--genkit-metrics');
if (process.argv.includes('--firebase-cli')) {
  const requireRoot = createRequire(new URL('../../package.json', import.meta.url));
  const { getGlobalDefaultAccount } = requireRoot('firebase-tools/lib/auth');
  const { clientId, clientSecret } = requireRoot('firebase-tools/lib/api');
  const account = getGlobalDefaultAccount();
  if (!account) throw new Error('Sign in with firebase login first');
  const oauth = { clientId: clientId(), clientSecret: clientSecret() };
  const authClient = new OAuth2Client(oauth);
  if (metrics) {
    metricsCredentials = {
      type: 'authorized_user',
      client_id: oauth.clientId,
      client_secret: oauth.clientSecret,
      refresh_token: account.tokens.refresh_token,
    };
  }
  authClient.setCredentials({ refresh_token: account.tokens.refresh_token });
  storageAuthClient = authClient;
  options.auth = new GoogleAuth({ authClient, projectId });
}
const db = new Firestore(options);
const storage = new Storage({
  projectId,
  ...(storageAuthClient ? { authClient: storageAuthClient } : {}),
});
const bucket = storage.bucket('historyczny-rybnik-dev-files');
const sourceBucket = creatorSourceBucket(storageAuthClient);
const auth = getAuth(initializeApp({ projectId }));
const app = express();
app.use((req, res, next) => {
  const origin = req.get('origin');
  if (
    req.get('host') !== '127.0.0.1:5002' ||
    !['http://localhost:4200', 'http://localhost:4300'].includes(origin)
  )
    return res.status(403).end();
  res.set('Access-Control-Allow-Origin', origin);
  res.set(
    'Access-Control-Allow-Headers',
    'Content-Type, X-Firebase-AppCheck, Authorization, Firebase-Instance-ID-Token',
  );
  res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.set('Vary', 'Origin');
  if (req.method === 'OPTIONS') return res.status(204).end();
  next();
});
const parseCreatorRequest = express.json({ limit: '12mb' });
const parseSourceUpload = express.json({ limit: SOURCE_MAX_REQUEST_BYTES });
if (metrics) {
  const { enableLocalCreatorMetrics } = await import('./creator-local-metrics.mjs');
  await enableLocalCreatorMetrics(projectId, metricsCredentials);
}
const runAi = createCreatorAi({
  metrics,
  authClient: storageAuthClient,
  checkAccess: requireCreatorIdentity,
});
let runningAi = false;
const handlers = {
  placesDevCreatorAi: runAi,
  placesDevCreatorAiHistory: (db, request, check) => creatorAiHistory(db, request, false, check),
  placesDevCreatorAiClear: (db, request, check) => creatorAiHistory(db, request, true, check),
  placesDevCreatorList: listCreatorPlaces,
  placesDevCreatorCreate: createCreatorDraft,
  placesDevCreatorOpen: openCreatorDraft,
  placesDevCreatorDelete: (db, request, check) =>
    deleteCreatorDraft(db, request, check, sourceBucket),
  placesDevCreatorSourceList: listCreatorSources,
  placesDevCreatorSourceUpload: (db, request, check) =>
    uploadCreatorSource(db, sourceBucket, request, check),
  placesDevCreatorSourceRemove: (db, request, check) =>
    removeCreatorSource(db, sourceBucket, request, check),
  placesDevSourceLibrary: listSourceLibrary,
  placesDevSourceLibraryUpload: (db, request, check) =>
    uploadLibrarySource(db, sourceBucket, request, check),
  placesDevSourceLibraryPreview: (db, request, check) =>
    previewLibrarySource(db, sourceBucket, request, check),
  placesDevSourceLibraryRemove: (db, request, check) =>
    removeLibrarySource(db, sourceBucket, request, check),
  placesDevCreatorSave: saveCreatorDraft,
  placesDevCreatorPublish: publishCreatorDraft,
  placesDevCreatorValidate: validateCreatorPublication,
  placesDevCreatorRestore: restoreCreatorDraft,
  placesDevCreatorUnpublish: unpublishCreatorPlace,
  placesDevCreatorUpload: (db, request) => uploadCreatorMaterial(db, bucket, request, true),
};
for (const [name, handler] of Object.entries(handlers)) {
  const parser = ['placesDevCreatorSourceUpload', 'placesDevSourceLibraryUpload'].includes(name)
    ? parseSourceUpload
    : parseCreatorRequest;
  app.post('/historyczny-rybnik/europe-central2/' + name, parser, async (req, res) => {
    const streaming = handler === runAi && req.get('accept') === 'text/event-stream';
    const send = (body) => res.write('data: ' + JSON.stringify(body) + '\n\n');
    if (streaming) res.set('Content-Type', 'text/event-stream');
    try {
      const identity = await authenticateLocal(req.get('authorization'), (token) =>
        auth.verifyIdToken(token),
      );
      const request = { data: req.body?.data, auth: identity };
      if (handler === runAi) {
        if (runningAi) throw new HttpsError('resource-exhausted', 'AI już pracuje.');
        runningAi = true;
        const controller = new AbortController();
        res.once('close', () => controller.abort());
        try {
          const result = await runAi(
            db,
            request,
            (event) => streaming && send({ message: event }),
            controller.signal,
            (id) => openCreatorSources(db, sourceBucket, id),
            bucket,
          );
          if (res.destroyed) return;
          if (streaming) {
            send({ result });
            res.end();
          } else {
            res.json({ result });
          }
        } finally {
          runningAi = false;
        }
      } else {
        res.json({ result: await handler(db, request, requireCreatorIdentity) });
      }
    } catch (error) {
      const codes = {
        unauthenticated: [401, 'UNAUTHENTICATED'],
        'permission-denied': [403, 'PERMISSION_DENIED'],
        'invalid-argument': [400, 'INVALID_ARGUMENT'],
        'not-found': [404, 'NOT_FOUND'],
        aborted: [409, 'ABORTED'],
        'failed-precondition': [400, 'FAILED_PRECONDITION'],
        unavailable: [503, 'UNAVAILABLE'],
        'resource-exhausted': [429, 'RESOURCE_EXHAUSTED'],
      };
      const [status, code] = codes[error.code] ?? [500, 'INTERNAL'];
      const body = {
        error: {
          status: code,
          message: status === 500 ? 'Operacja nie powiodła się.' : error.message,
        },
      };
      if (res.destroyed) return;
      if (streaming) {
        send(body);
        res.end();
      } else {
        res.status(status).json(body);
      }
    }
  });
}
app.use((error, _req, res, next) => {
  if (error.type !== 'entity.too.large') return next(error);
  res.status(413).json({ error: { status: 'INVALID_ARGUMENT', message: 'Plik jest za duży.' } });
});
app.listen(5002, '127.0.0.1', () =>
  console.log(
    'Local creator API: 127.0.0.1:5002; database: places-dev' +
      (metrics ? '; Genkit metrics export enabled' : ''),
  ),
);
