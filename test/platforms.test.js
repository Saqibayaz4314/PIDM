import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { gzipSync } from 'node:zlib';
import { mkdtemp, readFile, rm, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { startStreamRelay } from '../src/stream-relay.js';
import { mediaMode } from '../src/media.js';
import { DownloadManager } from '../src/downloads.js';

async function serve(t, handle) {
  const server = createServer(handle);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(r => server.close(r));
  });
  return 'http://127.0.0.1:' + server.address().port;
}

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'pidm-routing-'));
  const manager = new DownloadManager(root);
  await manager.init();
  t.after(async () => {
    await manager.close();
    await rm(root, { recursive: true, force: true, maxRetries: 4 });
  });
  return manager;
}

test('HLS handles extensionless playlists and query-only segments with the same path', async t => {
  const base = await serve(t, (req, res) => {
    if (req.headers.referer !== 'https://example.org/player') return res.writeHead(403).end();
    if (req.url === '/start') return res.writeHead(302, { location: '/cdn/master' }).end();
    if (req.url === '/cdn/master') return res.end('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2000\nvariant?q=hi\n');
    if (req.url === '/cdn/variant?q=hi') return res.end('#EXTM3U\n#EXTINF:2,\nseg?id=11\n#EXTINF:2,\nseg?id=12\n#EXT-X-ENDLIST\n');
    const bytes = gzipSync(req.url);
    res.writeHead(200, { 'Content-Encoding': 'gzip', 'Content-Length': bytes.length });
    res.end(bytes);
  });
  const relay = await startStreamRelay({ referer: 'https://example.org/player' });
  t.after(() => relay.close());
  const read = async url => (await (await fetch(url)).text()).split('\n').filter(l => l.startsWith('http'));
  const [variant] = await read(relay.proxyUrl(base + '/start'));
  assert.match(variant, /\.m3u8\?/);
  const urls = await read(variant);
  assert.equal(urls.length, 2);
  assert.deepEqual(await Promise.all(urls.map(async u => (await fetch(u)).text())), ['/cdn/seg?id=11', '/cdn/seg?id=12']);
});

test('automatic media routing recognizes both suffixes and extensionless manifest MIME types', async t => {
  assert.equal(mediaMode('https://example.org/file.M3U8?t=1'), 'video');
  assert.equal(mediaMode('https://example.org/file.mpd'), 'video');
  assert.equal(mediaMode('https://example.org/file.m3u8', 'direct'), 'direct');
  const base = await serve(t, (_, res) => res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' }).end('#EXTM3U\n'));
  const manager = await fixture(t);
  let hls;
  manager.runMedia = async job => { hls = job.hls; job.status = 'completed'; };
  const id = await manager.add(base + '/manifest');
  await manager.activeRuns.get(id);
  assert.equal(hls, true);
});

test('dataset redirects tolerate rejected range probes and never publish login HTML', async t => {
  const bytes = Buffer.alloc(100000, 86);
  const base = await serve(t, (req, res) => {
    if (req.url === '/private.zip') return res.writeHead(302, { Location: '/login' }).end();
    if (req.url === '/login') return res.writeHead(200, { 'Content-Type': 'text/html' }).end('<title>Sign in</title>');
    if (req.url === '/dataset.zip') return res.writeHead(302, { Location: '/blob?id=local' }).end();
    if (req.headers.range) return res.writeHead(416).end();
    res.writeHead(200, { 'Content-Length': bytes.length, 'Content-Type': 'application/zip' });
    res.end(bytes);
  });
  const manager = await fixture(t);
  const id = await manager.add(base + '/dataset.zip');
  await manager.activeRuns.get(id);
  assert.deepEqual(await readFile(join(manager.root, 'dataset.zip')), bytes);
  const bad = await manager.add(base + '/private.zip');
  await manager.activeRuns.get(bad);
  assert.match(manager.jobs.get(bad).error, /direct download URL/);
  await assert.rejects(readFile(join(manager.root, 'private.zip')), { code: 'ENOENT' });
});

test('torrent output preserves existing folders and excludes unselected files and metadata', async t => {
  const manager = await fixture(t);
  manager.overwriteMode = 'replace';
  const id = await manager.add('magnet:?xt=urn:btih:' + 'a'.repeat(40), 'Demo', 1, 'torrent', { paused: true });
  const job = manager.jobs.get(id);
  const dir = manager.torrentPath(job);
  await mkdir(join(manager.root, 'Demo'));
  await writeFile(join(manager.root, 'Demo', 'save.dat'), 'keep');
  await mkdir(join(dir, 'Demo'), { recursive: true });
  await writeFile(join(dir, 'Demo', 'selected.bin'), 'payload');
  await writeFile(join(dir, 'Demo', 'ignored.bin'), 'skip');
  await writeFile(join(dir, 'info.torrent'), 'meta');
  const files = [{ path: 'Demo/selected.bin', selected: true, length: 7 }, { path: 'Demo/ignored.bin', selected: false, length: 4 }];
  await manager.publishTorrent(job, dir, { files, name: 'Demo' }, new AbortController().signal);
  assert.equal(await readFile(join(manager.root, 'Demo', 'save.dat'), 'utf8'), 'keep');
  assert.equal(await readFile(join(job.savedPath, 'selected.bin'), 'utf8'), 'payload');
  await assert.rejects(readFile(join(job.savedPath, 'ignored.bin')), { code: 'ENOENT' });
});
