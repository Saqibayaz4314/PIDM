import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from '../src/server.js';
import { downloadMedia, discoverStreamInHtml, unpackPackedJs, mediaMode, inspectMedia, qualityChoices, formatSelection, videoQuality, mediaInput, mediaSource } from '../src/media.js';
import { parseHlsQualities, rewriteM3u8Manifest, inspectHlsStream, startStreamRelay } from '../src/stream-relay.js';

test('website video mode selects extractor without changing direct links', () => {
  assert.equal(mediaMode('https://www.youtube.com/watch?v=example'), 'video');
  assert.equal(mediaMode('https://www.youtube.com/watch?v=example', 'direct'), 'video');
  assert.equal(mediaMode('https://noodlemagazine.com/watch/-123_456'), 'video');
  assert.equal(mediaMode('https://example.test/file.zip'), 'direct');
  assert.equal(mediaMode('https://example.test/watch/123', 'video'), 'video');
  assert.throws(() => mediaMode('https://example.test/file', 'unknown'));
});

test('quality list contains only observed non-DRM video resolutions', () => {
  const choices = qualityChoices([
    { height: 27, vcodec: 'none', acodec: 'none' },
    { height: 480, vcodec: 'h264' },
    { height: 1080, vcodec: 'h264' },
    { height: 1080, vcodec: 'vp9' },
    { height: 1440, vcodec: 'vp9' },
    { height: 2160, vcodec: 'av1' },
    { height: 4320, vcodec: 'av1', has_drm: true },
    { height: null, vcodec: 'h264' }, null
  ]);
  assert.deepEqual(choices.map(choice => choice.value), ['best', 2160, 1440, 1080, 480]);
  assert.equal(choices[1].label, '2160p (4K)');
  assert.deepEqual(qualityChoices([{ vcodec: 'h264' }]), [{ value: 'best', label: 'Best available', note: 'Let yt-dlp choose the optimal stream' }]);
  assert.throws(() => qualityChoices(null));
});

test('selected resolution cannot silently fall back to a lower quality', () => {
  assert.equal(formatSelection(1080), 'bv*[height=1080]+ba/b[height=1080]/bv[height=1080]');
  assert.equal(formatSelection('best'), 'bv*+ba/b/bv');
  assert.equal(formatSelection(720, false), 'b[height=720]');
  for (const invalid of [0, -1, 1080.5, '1080', '1080]+ba', null]) assert.throws(() => videoQuality(invalid));
});

test('YouTube quality detection uses the full page while other players retain captured source and referrer', () => {
  const youtube = mediaInput('https://www.youtube.com/watch?v=fixture', { mediaUrl: 'https://cdn.test/current360.mp4' });
  assert.equal(mediaSource(youtube).target, youtube.url);
  assert.throws(() => mediaSource(mediaInput('https://www.youtube.com/')), /Open a YouTube video first/);
  assert.throws(() => mediaSource(mediaInput('https://www.youtube.com/@channel')), /Open a YouTube video first/);
  const player = mediaInput('https://example.test/watch', { mediaUrl: 'https://cdn.test/master.m3u8', userAgent: 'Fixture' });
  assert.deepEqual(mediaSource(player), { target: player.mediaUrl, referer: player.url });
});

test('inspection projects engine metadata to selectable qualities', async () => {
  const script = fileURLToPath(new URL('../fixtures/fake-media.cjs', import.meta.url));
  const result = await inspectMedia('https://example.test/watch', { command: process.execPath, commandPrefix: [script] });
  assert.equal(result.title, 'Sample ｜ اردو');
  assert.deepEqual(result.qualities.map(choice => choice.value), ['best', 2160, 1080, 480]);
  assert.equal(Object.hasOwn(result, 'formats'), false);
});

test('media process reports title, bytes, and finished file', async () => {
  const root = await mkdtemp(join(tmpdir(), 'personal-media-'));
  const script = fileURLToPath(new URL('../fixtures/fake-media.cjs', import.meta.url));
  const progress = [];
  const titles = [];
  try {
    const output = await downloadMedia('https://example.test/watch/123', {
      root,
      signal: new AbortController().signal,
      command: process.execPath,
      commandPrefix: [script],
      onProgress: (received, total) => progress.push([received, total]),
      onTitle: title => titles.push(title)
    });
    assert.equal(output.name, 'sample ｜ اردو [fixture].mp4');
    assert.equal(output.size, 128);
    assert.deepEqual(progress, [[128, 128]]);
    assert.deepEqual(titles, ['Sample ｜ اردو\nFixture']);
    assert.equal((await readFile(join(root, output.name))).length, 128);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('mediaSource preserves explicit iframe referer and discoverStreamInHtml extracts embedded m3u8 streams', async () => {
  const iframePlayer = mediaInput('https://parent.example.test/video', {
    mediaUrl: 'https://cdn.example.test/video/master.m3u8',
    referer: 'https://embed.example.test/play/123'
  });
  assert.deepEqual(mediaSource(iframePlayer), {
    target: 'https://cdn.example.test/video/master.m3u8',
    referer: 'https://embed.example.test/play/123'
  });

  const server = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<html><head><title>Sample Embed</title></head><body><script>const cfg = {"file":"https:\\/\\/cdn.example.test\\/hls\\/stream.m3u8?t=1"};</script></body></html>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const discovered = await discoverStreamInHtml(`http://127.0.0.1:${server.address().port}/play/123`);
    assert.deepEqual(discovered, {
      mediaUrl: 'https://cdn.example.test/hls/stream.m3u8?t=1',
      title: 'Sample Embed'
    });
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('discoverStreamInHtml safely unpacks p,a,c,k,e,d embed scripts, resolves iframe embeds, and respects SSRF and challenge guards', async () => {
  const packed = "eval(function(p,a,c,k,e,d){return p}('5(\"6\").7({8:[{9:\"0://1.2.3/4/a.b?c=d\"}]});',36,14,'https|cdn|embedhost|test|hls|jwplayer|v|setup|sources|file|master|m3u8|token|ok'.split('|'),0,{}))";
  const [unpacked] = unpackPackedJs(packed);
  assert.match(unpacked, /https:\/\/cdn\.embedhost\.test\/hls\/master\.m3u8\?token=ok/);

  const b64 = Buffer.from('https://cdn.embedhost.test/mp4/movie.mp4?sig=ok').toString('base64');
  let embedServer;
  const watchServer = createServer((req, res) => {
    if (req.url === '/watch/ep1') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<html><head><title>Episode 1</title></head><body><iframe src="https://ads.doubleclick.net/ad"></iframe><iframe src="http://127.0.0.1:${embedServer.address().port}/e/xyz"></iframe></body></html>`);
      return;
    }
    if (req.url === '/turnstile') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<div class="cf-turnstile"></div><video src="https://cdn.test/no.mp4"></video>');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(`<script>const x = atob("${b64}");</script>`);
  });
  embedServer = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<html><head><title>Embed Player</title></head><body><script>${packed}</script></body></html>`);
  });
  await Promise.all([
    new Promise(r => watchServer.listen(0, '127.0.0.1', r)),
    new Promise(r => embedServer.listen(0, '127.0.0.1', r))
  ]);

  try {
    const port = watchServer.address().port;
    const ePort = embedServer.address().port;
    const resolved = await discoverStreamInHtml(`http://127.0.0.1:${port}/watch/ep1`, { isUrlAllowed: async () => true });
    assert.deepEqual(resolved, {
      mediaUrl: 'https://cdn.embedhost.test/hls/master.m3u8?token=ok',
      title: 'Episode 1',
      referer: `http://127.0.0.1:${ePort}/e/xyz`,
      origin: `http://127.0.0.1:${ePort}`
    });

    // SSRF guard must block disallowed iframe targets
    const blocked = await discoverStreamInHtml(`http://127.0.0.1:${port}/watch/ep1`, { isUrlAllowed: async () => false });
    assert.equal(blocked, null);

    // Anti-bot challenge pages must never be scraped
    const challenged = await discoverStreamInHtml(`http://127.0.0.1:${port}/turnstile`);
    assert.equal(challenged, null);

    // atob() base64 fallback
    const b64Found = await discoverStreamInHtml(`http://127.0.0.1:${port}/b64`);
    assert.equal(b64Found?.mediaUrl, 'https://cdn.embedhost.test/mp4/movie.mp4?sig=ok');
  } finally {
    await Promise.all([
      new Promise(r => watchServer.close(r)),
      new Promise(r => embedServer.close(r))
    ]);
  }
});

test('direct downloads forward Referer, Origin, and User-Agent headers required by protected video CDNs', async () => {
  const payload = Buffer.alloc(64 * 1024, 0x41);
  const server = createServer((req, res) => {
    if (
      req.headers.referer !== 'https://embed.example.test/e/99' ||
      req.headers.origin !== 'https://embed.example.test' ||
      req.headers['user-agent'] !== 'CustomTestUA/1.0'
    ) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    const range = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range || '');
    if (range) {
      const start = Number(range[1]);
      const end = Number(range[2]);
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${payload.length}`,
        'Content-Length': String(end - start + 1),
        'Accept-Ranges': 'bytes',
        'Content-Type': 'video/mp4'
      });
      res.end(payload.subarray(start, end + 1));
      return;
    }
    res.writeHead(200, { 'Content-Length': String(payload.length), 'Content-Type': 'video/mp4' });
    res.end(payload);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const root = await mkdtemp(join(tmpdir(), 'pidm-origin-'));
  const app = await startServer({ root, dataDir: root, listenPort: 0, allowPrivateUrls: true });
  try {
    const res = await fetch(`${app.url}api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Download-Token': app.token },
      body: JSON.stringify({
        url: `http://127.0.0.1:${server.address().port}/tokenhash123`,
        name: 'StrictCdnVideo.mp4',
        mode: 'auto',
        segments: 2,
        referer: 'https://embed.example.test/e/99',
        origin: 'https://embed.example.test',
        userAgent: 'CustomTestUA/1.0'
      })
    });
    assert.equal(res.status, 201);
    const { id } = await res.json();
    let job;
    for (let i = 0; i < 60; i++) {
      const jobs = await (await fetch(`${app.url}api/jobs`, { headers: { 'X-Download-Token': app.token } })).json();
      job = jobs.find(j => j.id === id);
      if (job?.status === 'completed' || job?.status === 'failed') break;
      await new Promise(r => setTimeout(r, 50));
    }
    assert.equal(job?.status, 'completed', job?.error);
    const saved = await readFile(join(root, 'StrictCdnVideo.mp4'));
    assert.equal(saved.length, payload.length);
  } finally {
    await app.close();
    await new Promise(r => server.close(r));
    await rm(root, { recursive: true, force: true });
  }
});

test('stream-relay parses HLS qualities, rewrites AES-128 manifests, and enforces token and SSRF checks', async () => {
  const masterSample = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=1280x720,CODECS="avc1.64001f,mp4a.40.2"\n720/index.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=600000,RESOLUTION=640x360\n360/index.m3u8\n';
  const choices = parseHlsQualities(masterSample);
  assert.deepEqual(choices.map(c => c.value), ['best', 720, 360]);

  const variantSample = '#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXT-X-KEY:METHOD=AES-128,URI="/keys/k.key"\n#EXTINF:10,\nseg01.ts\n';
  const rewritten = rewriteM3u8Manifest(variantSample, 'https://cdn.example.test/hls/720/index.m3u8', u => `http://127.0.0.1:9999/s/tok?u=${encodeURIComponent(u)}`);
  assert.match(rewritten, /URI="http:\/\/127\.0\.0\.1:9999\/s\/tok\?u=https%3A%2F%2Fcdn\.example\.test%2Fkeys%2Fk\.key"/);
  assert.match(rewritten, /http:\/\/127\.0\.0\.1:9999\/s\/tok\?u=https%3A%2F%2Fcdn\.example\.test%2Fhls%2F720%2Fseg01\.ts/);

  const upstream = createServer((req, res) => {
    if (
      req.headers.referer !== 'https://embed.example.test/' ||
      req.headers.origin !== 'https://embed.example.test' ||
      req.headers['user-agent'] !== 'RelayUA/1.0' ||
      req.headers['sec-fetch-mode'] !== 'cors'
    ) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    if (req.url === '/hls/master.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      res.end('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=1280x720\n/hls/sub.m3u8\n');
      return;
    }
    if (req.url === '/hls/sub.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      res.end('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="/hls/key.bin"\n#EXTINF:5,\n/hls/seg1.jpg\n');
      return;
    }
    if (req.url === '/hls/key.bin') {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end(Buffer.from('0123456789abcdef'));
      return;
    }
    if (req.url === '/hls/seg1.jpg') {
      res.writeHead(200, { 'Content-Type': 'image/jpeg' });
      res.end(Buffer.from('SEGMENTBYTES'));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise(r => upstream.listen(0, '127.0.0.1', r));
  const uPort = upstream.address().port;

  let allowRemote = true;
  const relay = await startStreamRelay({
    referer: 'https://embed.example.test/',
    origin: 'https://embed.example.test',
    userAgent: 'RelayUA/1.0',
    isUrlAllowed: async () => allowRemote
  });

  try {
    const hlsInfo = await inspectHlsStream(`http://127.0.0.1:${uPort}/hls/master.m3u8`, {
      referer: 'https://embed.example.test/',
      origin: 'https://embed.example.test',
      userAgent: 'RelayUA/1.0',
      mergingAvailable: true
    });
    assert.deepEqual(hlsInfo.qualities.map(q => q.value), ['best', 720]);

    const proxiedMaster = relay.proxyUrl(`http://127.0.0.1:${uPort}/hls/master.m3u8`, 'master.m3u8');
    // Missing secret token must be rejected
    const badTokenUrl = proxiedMaster.replace(/\/s\/[^/]+\//, '/s/wrongtoken/');
    assert.equal((await fetch(badTokenUrl)).status, 403);

    const mRes = await fetch(proxiedMaster);
    assert.equal(mRes.status, 200);
    const mBody = await mRes.text();
    const proxiedSub = mBody.split('\n').find(l => l.startsWith('http://127.0.0.1:'));
    assert.ok(proxiedSub, 'Master playlist lines must be rewritten through loopback relay');

    const sRes = await fetch(proxiedSub);
    assert.equal(sRes.status, 200);
    const sBody = await sRes.text();
    const keyLine = sBody.split('\n').find(l => l.startsWith('#EXT-X-KEY'));
    const segLine = sBody.split('\n').find(l => l.startsWith('http://127.0.0.1:'));
    assert.match(segLine, /\/seg\.ts\?u=/, 'Disguised .jpg segment must be hinted as .ts for player compatibility');
    const keyUrl = /URI="([^"]+)"/.exec(keyLine)[1];
    assert.equal(await (await fetch(keyUrl)).text(), '0123456789abcdef');
    assert.equal(await (await fetch(segLine)).text(), 'SEGMENTBYTES');

    allowRemote = false;
    assert.equal((await fetch(proxiedMaster)).status, 403, 'SSRF gate must reject disallowed upstream targets');

    // Verify 429 Retry-After backoff recovers transparently inside stream relay
    allowRemote = true;
    let throttledHits = 0;
    const rateServer = createServer((req, res) => {
      throttledHits++;
      if (throttledHits <= 2) {
        res.writeHead(429, { 'Retry-After': '0' });
        res.end('Too Many Requests');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'video/mp2t' });
      res.end('RECOVERED');
    });
    await new Promise(r => rateServer.listen(0, '127.0.0.1', r));
    try {
      const rateUrl = relay.proxyUrl(`http://127.0.0.1:${rateServer.address().port}/seg.ts`, 'seg.ts');
      const recovered = await fetch(rateUrl);
      assert.equal(recovered.status, 200);
      assert.equal(await recovered.text(), 'RECOVERED');
      assert.equal(throttledHits, 3);
    } finally {
      await new Promise(r => rateServer.close(r));
    }
  } finally {
    await relay.close();
    await new Promise(r => upstream.close(r));
  }
});

test('stream-relay refreshes expired 403 segment tokens mid-stream for multi-hour HLS downloads', async () => {
  let refreshes = 0;
  const cdn = createServer((req, res) => {
    const reqUrl = new URL(req.url, 'http://127.0.0.1');
    if (reqUrl.pathname === '/hls/master.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      res.end('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=1280x720\n/hls/sub.m3u8?t=fresh\n');
      return;
    }
    if (reqUrl.pathname === '/hls/sub.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      res.end('#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10,\n/hls/seg900.ts?t=fresh\n');
      return;
    }
    if (reqUrl.pathname === '/hls/seg900.ts') {
      if (reqUrl.searchParams.get('t') !== 'fresh') {
        res.writeHead(403);
        res.end('Expired token');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'video/mp2t' });
      res.end('FRESH_SEGMENT_DATA');
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise(r => cdn.listen(0, '127.0.0.1', r));
  const port = cdn.address().port;

  const relay = await startStreamRelay({
    referer: 'https://embed.example.test/',
    origin: 'https://embed.example.test',
    userAgent: 'LongHlsUA/1.0',
    refreshStream: async () => {
      refreshes++;
      return { mediaUrl: `http://127.0.0.1:${port}/hls/master.m3u8?t=fresh` };
    }
  });

  try {
    const expiredSegUrl = relay.proxyUrl(`http://127.0.0.1:${port}/hls/seg900.ts?t=expired`, 'seg.ts');
    const res = await fetch(expiredSegUrl);
    assert.equal(res.status, 200);
    assert.equal(await res.text(), 'FRESH_SEGMENT_DATA');
    assert.equal(refreshes, 1);

    // Subsequent fetch with an old URL must hit the updated token cache immediately without another refresh
    const cachedRes = await fetch(expiredSegUrl);
    assert.equal(cachedRes.status, 200);
    assert.equal(await cachedRes.text(), 'FRESH_SEGMENT_DATA');
    assert.equal(refreshes, 1);

    // #EXT-X-MAP extensionless init segment preserves init.mp4 hint for fMP4/AV1 HLS streams
    const fmp4Manifest = '#EXTM3U\n#EXT-X-MAP:URI="/hls/init_header"\n#EXTINF:6,\n/hls/seg1.m4s\n';
    const rewrittenFmp4 = rewriteM3u8Manifest(fmp4Manifest, 'https://cdn.example.test/hls/240p.m3u8', (u, fb) => `http://127.0.0.1:1/${fb}?u=${encodeURIComponent(u)}`);
    assert.match(rewrittenFmp4, /URI="http:\/\/127\.0\.0\.1:1\/init\.mp4\?/);
  } finally {
    await relay.close();
    await new Promise(r => cdn.close(r));
  }
});

test('/api/media/formats returns 422 error details instead of 500 Internal server error on failed inspection', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pidm-formats-err-'));
  const app = await startServer({ root, dataDir: root, listenPort: 0, allowPrivateUrls: true });
  try {
    const res = await fetch(`${app.url}api/media/formats`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Download-Token': app.token },
      body: JSON.stringify({ url: 'http://127.0.0.1:1/unreachable-video' })
    });
    assert.equal(res.status, 422);
    const body = await res.json();
    assert.ok(body.error && body.error !== 'Internal server error', `Expected specific inspection error, got: ${body.error}`);
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});
