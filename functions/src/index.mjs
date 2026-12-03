import { creatorAiHistory } from './creator-ai-history.mjs';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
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
import { onCall, onRequest } from 'firebase-functions/v2/https';
import { readLocations } from './service.mjs';
import { publicWeb } from './public-web.mjs';
initializeApp();
const sourceBucket = creatorSourceBucket();
const db = getFirestore('places-dev');
const options = {
  region: 'europe-central2',
  serviceAccount: 'places-dev-api@historyczny-rybnik.iam.gserviceaccount.com',
  enforceAppCheck: true,
  maxInstances: 3,
  minInstances: 0,
  memory: '256MiB',
  timeoutSeconds: 30,
  cors: [
    'https://historyczny-rybnik-dev.web.app',
    ...[1, 2, 3].map((slot) => `https://historyczny-rybnik-dev-${slot}.web.app`),
    /^http:\/\/localhost(:\d+)?$/,
  ],
};
export const placesDevRead = onCall(options, (request) => readLocations(db, request));
const webOptions = {
  region: 'europe-central2',
  serviceAccount: 'places-dev-build@historyczny-rybnik.iam.gserviceaccount.com',
  maxInstances: 3,
  minInstances: 0,
  memory: '512MiB',
  timeoutSeconds: 30,
};
const render = async (request, context) => {
  const bundle = await import('../ssr/server.mjs');
  return bundle.renderPlace(request, context);
};
export const placesDevWeb = onRequest(webOptions, publicWeb(db, render));
export const placesDevWeb1 = onRequest(webOptions, publicWeb(db, render));
export const placesDevWeb2 = onRequest(webOptions, publicWeb(db, render));
export const placesDevWeb3 = onRequest(webOptions, publicWeb(db, render));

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
} from './creator.mjs';
export const placesDevCreatorList = onCall(options, (request) => listCreatorPlaces(db, request));
export const placesDevCreatorCreate = onCall(options, (request) => createCreatorDraft(db, request));
export const placesDevCreatorOpen = onCall(options, (request) => openCreatorDraft(db, request));
export const placesDevCreatorDelete = onCall({ ...options, timeoutSeconds: 60 }, (request) =>
  deleteCreatorDraft(db, request, undefined, sourceBucket),
);
export const placesDevCreatorSourceList = onCall(options, (request) =>
  listCreatorSources(db, request),
);
export const placesDevCreatorSourceUpload = onCall(
  { ...options, memory: '512MiB', timeoutSeconds: 60, concurrency: 2 },
  (request) => uploadCreatorSource(db, sourceBucket, request),
);
export const placesDevCreatorSourceRemove = onCall(options, (request) =>
  removeCreatorSource(db, sourceBucket, request),
);
export const placesDevSourceLibrary = onCall(options, (request) => listSourceLibrary(db, request));
export const placesDevSourceLibraryUpload = onCall(
  { ...options, memory: '512MiB', timeoutSeconds: 60, concurrency: 2 },
  (request) => uploadLibrarySource(db, sourceBucket, request),
);
export const placesDevSourceLibraryPreview = onCall(
  { ...options, memory: '512MiB', concurrency: 2 },
  (request) => previewLibrarySource(db, sourceBucket, request),
);
export const placesDevSourceLibraryRemove = onCall(options, (request) =>
  removeLibrarySource(db, sourceBucket, request),
);

export const placesDevCreatorSave = onCall(options, (request) => saveCreatorDraft(db, request));
export const placesDevCreatorUpload = onCall(
  { ...options, memory: '512MiB', timeoutSeconds: 60 },
  (request) =>
    uploadCreatorMaterial(db, getStorage().bucket('historyczny-rybnik-dev-files'), request),
);

export const placesDevCreatorPublish = onCall(options, (request) =>
  publishCreatorDraft(db, request),
);
export const placesDevCreatorRestore = onCall(options, (request) =>
  restoreCreatorDraft(db, request),
);
export const placesDevCreatorUnpublish = onCall(options, (request) =>
  unpublishCreatorPlace(db, request),
);
export const placesDevCreatorValidate = onCall(options, (request) =>
  validateCreatorPublication(db, request),
);

export const placesDevCreatorAiHistory = onCall(options, (request) =>
  creatorAiHistory(db, request, false),
);
export const placesDevCreatorAiClear = onCall(options, (request) =>
  creatorAiHistory(db, request, true),
);

// Use the dev API identity. Grant model prediction separately from the database IAM binding.
export const placesDevCreatorAi = onCall(
  { ...options, memory: '512MiB', timeoutSeconds: 100, concurrency: 2, maxInstances: 2 },
  async (request, response) => {
    const { runCreatorAi } = await import('./creator-ai.mjs');
    return runCreatorAi(
      db,
      request,
      (event) => request.acceptsStreaming && response.sendChunk(event),
      response.signal,
      (id) => openCreatorSources(db, sourceBucket, id),
      getStorage().bucket('historyczny-rybnik-dev-files'),
    );
  },
);
