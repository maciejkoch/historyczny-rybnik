import { Worker } from 'node:worker_threads';

export function inspectSourcePdf(bytes) {
  return new Promise((resolve, reject) => {
    // PDF.js parses untrusted files. Keep parsing off the request thread and
    // terminate inspection that exceeds the budget.
    const data = Uint8Array.from(bytes);
    const worker = new Worker(new URL('./creator-source-pdf-worker.mjs', import.meta.url), {
      workerData: data,
      transferList: [data.buffer],
      resourceLimits: { maxOldGenerationSizeMb: 64, maxYoungGenerationSizeMb: 16 },
      stdout: true,
      stderr: true,
    });
    worker.stdout.resume();
    worker.stderr.resume();
    const deadline = AbortSignal.timeout(12_000);
    const abort = () => {
      void worker.terminate();
      reject(deadline.reason);
    };
    deadline.addEventListener('abort', abort, { once: true });
    worker.once('message', (result) => {
      if (result) resolve(result);
      else reject(new Error('PDF processing failed'));
    });
    worker.once('error', reject);
    worker.once('exit', () => {
      deadline.removeEventListener('abort', abort);
      reject(new Error('PDF worker stopped'));
    });
  });
}
