import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import sharp from 'sharp';
import { creatorAiScanTools } from '../src/creator-ai-scans.mjs';
import { creatorAiSourceTools } from '../src/creator-ai-sources.mjs';
import { SOURCE_MAX_PDF_BYTES } from '../src/contracts/creator-source.mjs';
import { creatorTurnSources, downloadPublicPdf } from '../src/creator-public-pdf.mjs';
import { sourcePdf } from './fixtures/source-pdf.mjs';

const url = 'https://archives.example.org/files/document';
const signal = () => new AbortController().signal;
const publicAddress = { address: '93.184.215.14', family: 4 };

function network({ addresses = {}, responses = {} } = {}) {
  const resolved = [];
  const requested = [];
  return {
    resolved,
    requested,
    resolve: async (hostname) => {
      resolved.push(hostname);
      return addresses[hostname] ?? [publicAddress];
    },
    request(address, options, onResponse) {
      options.lookup(address.hostname, { all: true }, (error, entries) => {
        assert.ifError(error);
        requested.push({ address: address.href, entries });
      });
      assert.equal(options.rejectUnauthorized, true);
      assert.equal(options.agent, false);
      const {
        statusCode = 200,
        headers = {},
        body = [sourcePdf()],
      } = responses[address.href] ?? {};
      queueMicrotask(() => onResponse(Object.assign(Readable.from(body), { statusCode, headers })));
      return new EventEmitter();
    },
  };
}

test('the PDF downloader accepts an extensionless HTTPS URL and checks addresses on every hop', async () => {
  const redirected = 'https://media.example.org/pdf?id=100';
  const ipv6 = { address: '2606:4700::1111', family: 6 };
  const io = network({
    addresses: { 'media.example.org': [ipv6] },
    responses: {
      [url]: { statusCode: 302, headers: { location: redirected }, body: [] },
      [redirected]: { headers: { 'content-type': 'application/octet-stream' } },
    },
  });
  assert.deepEqual(await downloadPublicPdf(url, signal(), io), sourcePdf());
  assert.deepEqual(io.resolved, ['archives.example.org', 'media.example.org']);
  assert.deepEqual(io.requested, [
    { address: url, entries: [publicAddress] },
    { address: redirected, entries: [ipv6] },
  ]);
});

test('the PDF downloader refuses non-public DNS results and unsafe redirect targets', async () => {
  for (const address of [
    { address: '127.0.0.1', family: 4 },
    { address: '169.254.169.254', family: 4 },
    { address: '::ffff:127.0.0.1', family: 6 },
    { address: 'fd00::1', family: 6 },
  ]) {
    const io = network({ addresses: { 'archives.example.org': [publicAddress, address] } });
    await assert.rejects(downloadPublicPdf(url, signal(), io), /publicznie/);
    assert.deepEqual(io.requested, []);
  }
  for (const redirect of ['http://media.example.org/pdf', 'https://127.0.0.1/pdf']) {
    const io = network({
      responses: { [url]: { statusCode: 302, headers: { location: redirect } } },
    });
    await assert.rejects(downloadPublicPdf(url, signal(), io), /publiczny URL HTTPS/);
    assert.equal(io.requested.length, 1);
  }
  const redirect = 'https://media.example.org/pdf';
  const io = network({
    addresses: { 'media.example.org': [{ address: '10.0.0.5', family: 4 }] },
    responses: { [url]: { statusCode: 302, headers: { location: redirect } } },
  });
  await assert.rejects(downloadPublicPdf(url, signal(), io), /publicznie/);
  assert.equal(io.requested.length, 1);
});

test('the PDF downloader validates PDF bytes and the streamed size independently of headers', async () => {
  for (const response of [
    {
      headers: { 'content-type': 'application/pdf' },
      body: [Buffer.from('<html>not a PDF</html>')],
    },
    { body: [Buffer.from('%PDF-1.7'), Buffer.alloc(SOURCE_MAX_PDF_BYTES)] },
    { headers: { 'content-length': String(SOURCE_MAX_PDF_BYTES + 1) } },
  ]) {
    await assert.rejects(
      downloadPublicPdf(url, signal(), network({ responses: { [url]: response } })),
      /nie zwrócił pliku PDF|limit 20 MiB/,
    );
  }
});

test('public PDF reading retries a transient download failure once and reuses the result', async () => {
  let downloads = 0;
  const sources = creatorTurnSources({
    attachments: {},
    links: [url],
    signal: signal(),
    download: async () => {
      if (++downloads === 1) throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' });
      return sourcePdf();
    },
  });
  const first = await sources.read({ url }, () => {});
  const later = await sources.read({ url }, () => {});
  assert.equal(first, later);
  assert.equal(downloads, 2);
});

test('full analysis, region analysis and crop share the original public PDF with a page citation', async () => {
  const box = { left: 100, top: 200, right: 550, bottom: 700 };
  const files = new Map();
  let downloads = 0;
  const turnSignal = signal();
  const sources = creatorTurnSources({
    attachments: {},
    links: [url],
    signal: turnSignal,
    download: async () => {
      downloads++;
      return sourcePdf();
    },
  });
  const dynamicTool = ({ name }, invoke) => ({ name, invoke });
  const [, analyzeSource] = creatorAiSourceTools({
    ai: { dynamicTool },
    draftId: 'url-pdf-test',
    sources,
    signal: turnSignal,
    send: () => {},
    accountUsage: () => null,
    analyze: async ([{ media }]) => {
      assert.equal(media.contentType, 'application/pdf');
      assert.deepEqual(Buffer.from(media.url.split(',')[1], 'base64'), sourcePdf());
      return {
        output: {
          findings: [
            { page: 2, status: 'found', detail: 'Prostokąt' },
            { page: 3, status: 'found', detail: 'Nieistniejąca strona' },
          ],
        },
      };
    },
  });
  const scans = creatorAiScanTools({
    ai: {
      dynamicTool,
      generate: async ({ prompt, system }) => {
        assert.match(prompt[0].media.url, /^data:image\/jpeg;base64,/u);
        if (system.includes('Ustaw matches')) {
          const region = await sharp(
            Buffer.from(prompt[0].media.url.split(',')[1], 'base64'),
          ).metadata();
          assert.deepEqual([region.width, region.height], [540, 600]);
          return { output: { matches: true, evidence: 'Czarny prostokąt' } };
        }
        return { output: { box, wholePageAboutPlace: false } };
      },
    },
    sources,
    bucket: {
      file: (path) => ({
        save: async (bytes) => files.set(path, bytes),
        getMetadata: async () => [{ generation: '1' }],
        delete: async () => files.delete(path),
      }),
    },
    signal: turnSignal,
    send: () => {},
    accountUsage: () => {},
  });
  const [analyze, generate] = scans.tools;
  assert.equal(
    (
      await analyzeSource.invoke({
        url: 'https://other.example.org/file',
        question: 'Gdzie jest prostokąt?',
      })
    ).ok,
    false,
  );
  assert.equal(downloads, 0);
  const full = await analyzeSource.invoke({ url, question: 'Gdzie jest prostokąt?' });
  assert.equal(full.url, url);
  assert.deepEqual(
    full.findings.map(({ page }) => page),
    [2],
  );
  const page = { url, page: full.findings[0].page };
  const analysis = await analyze.invoke({ ...page, fragment: 'tekst' });
  assert.equal(analysis.ok, true, analysis.error);
  assert.equal(analysis.wholePageAboutPlace, false);
  assert.equal((await generate.invoke({ ...page, analysisId: analysis.analysisId })).ok, false);
  const result = await generate.invoke({ analysisId: analysis.analysisId, presentation: 'crop' });
  assert.equal(result.ok, true, result.error);
  assert.equal(result.presentation, 'crop');
  assert.equal(downloads, 1);
  const { material } = scans.generated.get(result.materialId);
  assert.equal(material.sourceUrl, url + '#page=2');
  assert.match(material.source, /s\. 2$/u);
  const image = await sharp(files.get(material.storagePath)).metadata();
  const thumb = await sharp(files.get(material.thumbnailPath)).metadata();
  assert.deepEqual([image.width, image.height], [540, 600]);
  assert.deepEqual([thumb.width, thumb.height], [360, 400]);
  await scans.cleanup();
  assert.equal(files.size, 0);
});

test('only a verified fragment can be framed, on the same page that was verified', async () => {
  const files = new Map();
  const turnSignal = signal();
  const sources = creatorTurnSources({
    attachments: {},
    links: [url],
    signal: turnSignal,
    download: async () => sourcePdf(),
  });
  const scans = creatorAiScanTools({
    ai: {
      dynamicTool: (_definition, invoke) => invoke,
      generate: async ({ system, prompt }) => ({
        output: system.includes('Ustaw matches')
          ? { matches: prompt[1].text === 'Czarny prostokąt', evidence: 'Czarny prostokąt' }
          : { box: { left: 100, top: 200, right: 550, bottom: 700 }, wholePageAboutPlace: false },
      }),
    },
    sources,
    bucket: {
      file: (path) => ({
        save: async (bytes) => files.set(path, bytes),
        getMetadata: async () => [{ generation: '1' }],
        delete: async () => files.delete(path),
      }),
    },
    signal: turnSignal,
    send: () => {},
    accountUsage: () => {},
  });
  const [analyze, generate] = scans.tools;
  assert.equal((await generate({ url, page: 2 })).ok, false);
  const rejected = await analyze({ url, page: 1, fragment: 'Inny fragment' });
  assert.equal(rejected.ok, false);
  assert.equal(files.size, 0);
  const accepted = await analyze({ url, page: 2, fragment: 'Czarny prostokąt' });
  assert.equal(accepted.ok, true, accepted.error);
  const result = await generate({ analysisId: accepted.analysisId });
  assert.equal(result.ok, true, result.error);
  assert.equal(result.presentation, 'framed-page');
  const { material } = scans.generated.get(result.materialId);
  const { data, info } = await sharp(files.get(material.storagePath))
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height], [1200, 1200]);
  const [red, green, blue] = data.subarray((350 * info.width + 125) * info.channels);
  assert.ok(red > green + 50 && red > blue + 50);
  await scans.cleanup();
});

test('a PDF read failure reports its stage without exposing internal details', async () => {
  const scans = creatorAiScanTools({
    ai: { dynamicTool: (_definition, invoke) => invoke },
    sources: {
      read: async () => {
        throw new Error('Untrusted details');
      },
    },
    bucket: {},
    signal: signal(),
    send: () => {},
  });
  const [analyze] = scans.tools;
  assert.deepEqual(await analyze({ url, page: 5, fragment: 'tekst' }), {
    ok: false,
    error: 'Nie udało się odczytać pliku PDF ze źródła.',
  });
});
