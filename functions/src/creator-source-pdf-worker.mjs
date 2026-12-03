import { fileURLToPath } from 'node:url';
import { parentPort, workerData } from 'node:worker_threads';
import { AnnotationMode, getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { SOURCE_MAX_PAGES } from './contracts/creator-source.mjs';

const { data, page } = workerData;
const maxPagePixels = 12_000_000;
const maxPageSide = 8192;
const pdfAssets = new URL('../../', import.meta.resolve('pdfjs-dist/legacy/build/pdf.mjs'));
const assetPath = (name) => fileURLToPath(new URL(name, pdfAssets));
const loading = getDocument({
  data,
  isEvalSupported: false,
  enableXfa: false,
  stopAtErrors: true,
  ...(page === undefined
    ? {}
    : {
        cMapUrl: assetPath('cmaps/'),
        standardFontDataUrl: assetPath('standard_fonts/'),
        wasmUrl: assetPath('wasm/'),
        useWorkerFetch: false,
        canvasMaxAreaInBytes: 48_000_000,
      }),
});
try {
  const document = await loading.promise;
  const { numPages: pages } = document;
  if (pages < 1 || pages > SOURCE_MAX_PAGES || page > pages) {
    parentPort.postMessage(null);
  } else if (page === undefined) {
    parentPort.postMessage({ pages });
  } else {
    const pdfPage = await document.getPage(page);
    const { width, height } = pdfPage.getViewport({ scale: 1 });
    if (!Number.isFinite(width * height) || width <= 0 || height <= 0)
      throw new Error('Invalid PDF page dimensions');
    const scale = Math.min(
      4,
      Math.sqrt(maxPagePixels / (width * height)),
      maxPageSide / Math.max(width, height),
    );
    const viewport = pdfPage.getViewport({ scale });
    const canvasWidth = Math.floor(viewport.width);
    const canvasHeight = Math.floor(viewport.height);
    if (canvasWidth < 1 || canvasHeight < 1 || canvasWidth * canvasHeight > maxPagePixels)
      throw new Error('Invalid raster dimensions');
    const surface = document.canvasFactory.create(canvasWidth, canvasHeight);
    try {
      await pdfPage.render({
        canvasContext: surface.context,
        viewport,
        annotationMode: AnnotationMode.DISABLE,
      }).promise;
      parentPort.postMessage(surface.canvas.toBuffer('image/png'));
    } finally {
      document.canvasFactory.destroy(surface);
    }
  }
} catch {
  parentPort.postMessage(null);
} finally {
  await loading.destroy();
}
