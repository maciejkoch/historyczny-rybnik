import { Worker } from 'node:worker_threads';
import { SOURCE_MAX_PDF_BYTES, SOURCE_MAX_PAGES } from './contracts/creator-source.mjs';

const renderConcurrency = 2;
let activeRenders = 0;

export function inspectSourcePdf(bytes, signal) {
  return runPdfWorker(bytes, undefined, signal);
}

export async function renderSourcePdfPage(bytes, page, signal) {
  signal?.throwIfAborted();
  if (!Number.isInteger(page) || page < 1 || page > SOURCE_MAX_PAGES)
    throw new RangeError('Invalid PDF page');
  if (!bytes.length || bytes.length > SOURCE_MAX_PDF_BYTES)
    throw new RangeError('Invalid PDF size');
  if (activeRenders >= renderConcurrency) throw new Error('PDF renderer is busy');

  activeRenders++;
  try {
    const image = await runPdfWorker(bytes, page, signal);
    return Buffer.from(image.buffer, image.byteOffset, image.byteLength);
  } finally {
    activeRenders--;
  }
}

function runPdfWorker(bytes, page, signal) {
  return new Promise((resolve, reject) => {
    // Keep untrusted PDF parsing off the request thread and bound the worker lifetime.
    const data = Uint8Array.from(bytes);
    const worker = new Worker(new URL('./creator-source-pdf-worker.mjs', import.meta.url), {
      workerData: { data, page },
      transferList: [data.buffer],
      resourceLimits: { maxOldGenerationSizeMb: 64, maxYoungGenerationSizeMb: 16 },
      stdout: true,
      stderr: true,
    });
    worker.stdout.resume();
    worker.stderr.resume();
    const timeout = AbortSignal.timeout(12_000);
    const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let result;
    let failure;
    const abort = () => {
      failure = deadline.reason;
      void worker.terminate();
    };
    deadline.addEventListener('abort', abort, { once: true });
    worker.once('message', (message) => {
      result = message;
    });
    worker.once('error', () => {
      failure ??= new Error('PDF processing failed');
    });
    worker.once('exit', () => {
      deadline.removeEventListener('abort', abort);
      if (failure || !result) reject(failure ?? new Error('PDF processing failed'));
      else resolve(result);
    });
    if (deadline.aborted) abort();
  });
}
