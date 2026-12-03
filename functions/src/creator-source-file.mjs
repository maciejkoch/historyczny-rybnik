import { createHash } from 'node:crypto';
import { HttpsError } from 'firebase-functions/v2/https';
import sharp from 'sharp';
import { SOURCE_MAX_IMAGE_BYTES, SOURCE_MAX_PDF_BYTES } from './contracts/creator-source.mjs';
import { inspectSourcePdf } from './creator-source-pdf.mjs';

const IMAGE_TYPES = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const invalidFile = () =>
  new HttpsError(
    'invalid-argument',
    'Wybierz czytelny PDF do 20 MiB lub obraz JPEG, PNG albo WebP do 8 MiB.',
  );

function resizeSourceImage(bytes) {
  return sharp(bytes, { limitInputPixels: 24_000_000, failOn: 'error' })
    .autoOrient()
    .resize({ width: 1800, height: 1800, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 85 });
}

export async function inspectSourceFile(bytes) {
  if (/^%PDF-\d\.\d/.test(bytes.subarray(0, 8).toString('ascii'))) {
    try {
      const { pages } = await inspectSourcePdf(bytes);
      return { mimeType: 'application/pdf', pages };
    } catch {
      throw new HttpsError('invalid-argument', 'Nie udało się otworzyć PDF-u. Limit to 500 stron.');
    }
  }
  if (bytes.length > SOURCE_MAX_IMAGE_BYTES)
    throw new HttpsError('invalid-argument', 'Obraz może mieć maksymalnie 8 MiB.');
  try {
    const image = sharp(bytes, { limitInputPixels: 24_000_000, failOn: 'error' });
    const { format, pages } = await image.metadata();
    if (!Object.hasOwn(IMAGE_TYPES, format) || (pages ?? 1) !== 1) throw invalidFile();
    await resizeSourceImage(bytes).toBuffer();
    return { mimeType: IMAGE_TYPES[format], pages: null };
  } catch {
    throw invalidFile();
  }
}

export function decodeSourceUpload(content) {
  const bytes = Buffer.from(content, 'base64');
  if (!bytes.length || bytes.length > SOURCE_MAX_PDF_BYTES || bytes.toString('base64') !== content)
    throw invalidFile();
  return bytes;
}

export async function readSourceBytes(file, metadata, hash) {
  const chunks = [];
  let size = 0;
  for await (const chunk of file.createReadStream()) {
    size += chunk.length;
    if (size > metadata.size) throw new Error('Invalid source size');
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  if (size !== metadata.size || sha256(bytes) !== hash) throw new Error('Invalid source content');
  return bytes;
}
