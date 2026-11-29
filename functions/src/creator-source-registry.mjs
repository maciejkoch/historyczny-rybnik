import { Storage } from '@google-cloud/storage';
import { HttpsError } from 'firebase-functions/v2/https';

export const sourceRegistry = (db, id) => db.collection('creatorSourceSets').doc(id);
export const emptySourceSet = () => ({ deleting: false, entries: [] });

export function availableSourceSet(snapshot) {
  const set = snapshot.data() ?? emptySourceSet();
  if (set.deleting) throw new HttpsError('failed-precondition', 'Trwa usuwanie szkicu.');
  return set;
}

export const uploadInProgress = (entry) =>
  entry.state === 'uploading' && entry.leaseUntil > Date.now();
export const sourceFile = (bucket, id, entry) =>
  bucket.file(`private/creator-sources/${id}/${entry.objectId}`);

export async function deleteSourceFile(bucket, id, entry) {
  await sourceFile(bucket, id, entry).delete({ ignoreNotFound: true });
}

export function creatorSourceBucket(authClient) {
  return new Storage({
    projectId: 'historyczny-rybnik',
    ...(authClient ? { authClient } : {}),
    timeout: 20_000,
    retryOptions: { autoRetry: false },
  }).bucket('historyczny-rybnik-dev-files');
}
