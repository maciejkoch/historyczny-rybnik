import { parentPort, workerData } from 'node:worker_threads';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { SOURCE_MAX_PAGES } from './contracts/creator-source.mjs';

const loading = getDocument({
  data: workerData,
  isEvalSupported: false,
  enableXfa: false,
  stopAtErrors: true,
});
try {
  const { numPages: pages } = await loading.promise;
  parentPort.postMessage(pages >= 1 && pages <= SOURCE_MAX_PAGES ? { pages } : null);
} catch {
  parentPort.postMessage(null);
} finally {
  await loading.destroy();
}
