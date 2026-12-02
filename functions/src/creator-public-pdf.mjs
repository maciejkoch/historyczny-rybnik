import { lookup } from 'node:dns/promises';
import { get } from 'node:https';
import { BlockList } from 'node:net';
import { SOURCE_MAX_PDF_BYTES } from './contracts/creator-source.mjs';
import { publicSourceUrl } from './creator-ai-links.mjs';
import { inspectSourcePdf } from './creator-source-pdf.mjs';

const redirectStatuses = new Set([301, 302, 303, 307, 308]);
const denied = new BlockList();
for (const [address, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
])
  denied.addSubnet(address, bits, 'ipv4');

const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
for (const [address, bits] of [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20],
])
  denied.addSubnet(address, bits, 'ipv6');

export class PublicPdfError extends Error {
  code = 'invalid-argument';
}

function isPublic({ address, family }) {
  if (family === 4) return !denied.check(address, 'ipv4');
  return family === 6 && globalV6.check(address, 'ipv6') && !denied.check(address, 'ipv6');
}

function resolveAddresses(hostname, resolve, signal) {
  signal.throwIfAborted();
  return new Promise((accept, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    Promise.resolve()
      .then(() => resolve(hostname, { all: true }))
      .then(accept, reject)
      .finally(() => signal.removeEventListener('abort', onAbort));
  });
}

function requestPdf(url, addresses, signal, request) {
  return new Promise((resolve, reject) => {
    request(
      url,
      {
        signal,
        agent: false,
        rejectUnauthorized: true,
        headers: { Accept: 'application/pdf, application/octet-stream;q=0.9' },
        // Fix the socket's DNS results to the addresses checked for this hop.
        lookup: (_hostname, options, callback) => {
          if (options.all) return callback(null, addresses);
          const endpoint = addresses[0];
          callback(null, endpoint.address, endpoint.family);
        },
      },
      resolve,
    ).once('error', reject);
  });
}

async function readPdf(response) {
  const size = Number(response.headers['content-length'] ?? 0);
  if (size > SOURCE_MAX_PDF_BYTES) throw new PublicPdfError('PDF przekracza limit 20 MiB.');
  const chunks = [];
  let length = 0;
  let headerChecked = false;
  for await (const chunk of response) {
    length += chunk.length;
    if (length > SOURCE_MAX_PDF_BYTES) throw new PublicPdfError('PDF przekracza limit 20 MiB.');
    chunks.push(chunk);
    if (!headerChecked && length >= 8) {
      const header = Buffer.concat(chunks).toString('latin1', 0, 8);
      if (!/^%PDF-\d\.\d$/u.test(header)) throw new PublicPdfError('Adres nie zwrócił pliku PDF.');
      headerChecked = true;
    }
  }
  if (!headerChecked) throw new PublicPdfError('Adres nie zwrócił pliku PDF.');
  return Buffer.concat(chunks, length);
}

export async function downloadPublicPdf(address, signal, { resolve = lookup, request = get } = {}) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
  let next = address;
  for (let hop = 0; hop <= 3; hop++) {
    const href = publicSourceUrl(next);
    if (!href) throw new PublicPdfError('Potrzebny jest bezpośredni publiczny URL HTTPS do PDF-u.');
    const url = new URL(href);
    const addresses = await resolveAddresses(url.hostname, resolve, deadline);
    if (!addresses.length || !addresses.every(isPublic))
      throw new PublicPdfError('Adres PDF-u musi być dostępny publicznie.');
    deadline.throwIfAborted();
    const response = await requestPdf(url, addresses, deadline, request);
    try {
      if (redirectStatuses.has(response.statusCode) && response.headers.location) {
        next = new URL(response.headers.location, url).href;
        continue;
      }
      if (response.statusCode !== 200)
        throw new PublicPdfError('Serwer źródłowy nie udostępnił pliku PDF.');
      return await readPdf(response);
    } finally {
      response.destroy();
    }
  }
  throw new PublicPdfError('Adres PDF-u przekierowuje zbyt wiele razy.');
}

export function creatorTurnSources({ attachments, links, signal, download = downloadPublicPdf }) {
  let document;
  async function downloadSource(url) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await download(url, signal);
      } catch (error) {
        signal.throwIfAborted();
        const timedOut =
          error.name === 'TimeoutError' || ['ABORT_ERR', 'ETIMEDOUT'].includes(error.code);
        if (!timedOut && !['ECONNRESET', 'EAI_AGAIN'].includes(error.code)) throw error;
        if (attempt === 1)
          throw new PublicPdfError(
            timedOut
              ? 'Serwer źródłowy nie zwrócił PDF-u w limicie czasu.'
              : 'Połączenie z serwerem źródłowym przerwano podczas pobierania PDF-u.',
          );
      }
    }
  }
  async function load(url) {
    const bytes = await downloadSource(url);
    let pages;
    try {
      ({ pages } = await inspectSourcePdf(bytes, signal));
    } catch (error) {
      signal.throwIfAborted();
      if (error.name === 'TimeoutError')
        throw new PublicPdfError('Przekroczono czas sprawdzania pobranego PDF-u.');
      throw new PublicPdfError(
        'Nie udało się otworzyć pobranego PDF-u lub plik przekracza limit stron.',
      );
    }
    return {
      bytes,
      url,
      metadata: { name: new URL(url).hostname, mimeType: 'application/pdf', pages },
    };
  }

  return {
    list: () => attachments.list(),
    async read({ sourceId, url }, check) {
      if (Boolean(sourceId) === Boolean(url))
        throw new PublicPdfError('Podaj jedno źródło dokumentu.');
      if (sourceId) return attachments.read(sourceId, check);

      const address = publicSourceUrl(url);
      if (!address || !links.includes(address))
        throw new PublicPdfError('Wybierz publiczny URL PDF-u dostępny w tej rozmowie.');
      if (document && document.address !== address)
        throw new PublicPdfError('W jednej odpowiedzi można pobrać jeden publiczny PDF.');
      document ??= { address, source: load(address) };
      const source = await document.source;
      const reason = check(source.metadata);
      if (reason) throw new PublicPdfError(reason);
      return source;
    },
  };
}
