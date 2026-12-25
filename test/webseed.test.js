import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { startServer } from '../src/server.js';

function encode(v) {
  if (typeof v === 'number') return Buffer.from('i' + v + 'e');
  if (Array.isArray(v)) return Buffer.concat([Buffer.from('l'), ...v.map(encode), Buffer.from('e')]);
  if (Buffer.isBuffer(v) || typeof v === 'string') {
    return Buffer.concat([Buffer.from(Buffer.byteLength(v) + ':'), Buffer.from(v)]);
  }
  return Buffer.concat([Buffer.from('d'), ...Object.keys(v).sort().flatMap(k => [encode(k), encode(v[k])]), Buffer.from('e')]);
}

test('real aria2 downloads a private multi-file torrent through the upload endpoint above 2 MiB RPC', { timeout: 35000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'pidm-webseed-'));
  const payload = { 'a.bin': Buffer.alloc(65536, 90), 'b.bin': Buffer.alloc(65536, 5) };
  const source = createServer((req, res) => {
    if (req.url.startsWith('/announce')) return res.end(encode({ interval: 60, peers: '' }));
    const file = payload[req.url.split('/').pop()];
    if (!file) { res.writeHead(404); res.end(); return; }
    const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
    const start = range ? +range[1] : 0;
    const end = range?.[2] ? +range[2] : file.length - 1;
    res.writeHead(range ? 206 : 200, { 'Content-Length': end-start+1, 'Accept-Ranges': 'bytes',
      ...(range ? { 'Content-Range': 'bytes ' + start + '-' + end + '/' + file.length } : {}) });
    res.end(file.subarray(start,end+1));
  });
  await new Promise(r => source.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + source.address().port;
  const torrent = encode({ announce: base + '/announce', comment: 'x'.repeat(2 * 1024 * 1024),
    'url-list': [base + '/'], info: { private: 1, name: 'Demo',
      files: Object.entries(payload).map(([name, bytes]) => ({ length: bytes.length, path: [name] })),
      'piece length': 65536, pieces: Buffer.concat(Object.values(payload).map(b => createHash('sha1').update(b).digest())) } });
  const app = await startServer({ root, listenPort: 0, allowPrivateUrls: true });
  try {
    app.manager.torrentEngine.localOnly = true;
    const response = await fetch(app.url + 'api/jobs/torrent', { method: 'POST',
      headers: { 'X-Download-Token': app.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Demo', torrentBase64: torrent.toString('base64') }) });
    const { id, error } = await response.json();
    assert.ok(id, error);
    const job = app.manager.jobs.get(id);
    const until = Date.now() + 23000;
    while (['queued', 'downloading'].includes(job.status) && Date.now() < until) await new Promise(r => setTimeout(r, 100));
    assert.equal(job.status, 'completed', job.error || job.detail);
    for (const [name, data] of Object.entries(payload)) assert.deepEqual(await readFile(join(job.savedPath, name)), data);
  } finally {
    await app.close();
    source.closeAllConnections();
    await new Promise(r => source.close(r));
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

// A loopback tracker and a single peer serve the metadata and one synthetic
// piece. No external torrent, public tracker or installed client is required.
test('real magnet follows metadata to an unpaused payload and verified file', { timeout: 55000 }, async () => {
  const { createServer: createPeer } = await import('node:net');
  const root = await mkdtemp(join(tmpdir(), 'pidm-magnet-'));
  const bytes = Buffer.alloc(16384, 77);
  const sha1 = input => createHash('sha1').update(input).digest();
  const info = encode({ length: bytes.length, name: 'level.bin', 'piece length': bytes.length, pieces: sha1(bytes) });
  const hash = sha1(info);
  const sockets = new Set();
  let metadataSent = false;
  function number(value) { const n = Buffer.alloc(4); n.writeUInt32BE(value); return n; }
  const seed = createPeer(socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    const send = (id, ...payload) => {
      const body = Buffer.concat([Buffer.from([id]), ...payload]);
      socket.write(Buffer.concat([number(body.length), body]));
    };
    let pending = Buffer.alloc(0);
    let ready = false;
    let extensionId = 1;
    socket.on('data', chunk => {
      pending = Buffer.concat([pending, chunk]);
      if (!ready) {
        if (pending.length < 68) return;
        const handshake = Buffer.from(pending.subarray(0, 68));
        pending = pending.subarray(68);
        if (!handshake.subarray(28, 48).equals(hash)) return socket.destroy();
        handshake.fill(0, 20, 28);
        handshake[25] = 16;
        handshake.write('-PD0001-123456789012', 48);
        socket.write(handshake);
        send(5, Buffer.from([128]));
        send(20, Buffer.from([0]), encode({ m: { ut_metadata: 1 }, metadata_size: info.length }));
        send(1);
        ready = true;
      }
      while (pending.length >= 4) {
        const size = pending.readUInt32BE();
        if (pending.length < size + 4) return;
        const msg = pending.subarray(4, 4 + size);
        pending = pending.subarray(4 + size);
        if (msg[0] === 20 && msg[1] === 0) {
          extensionId = Number(/ut_metadatai(\d+)e/.exec(msg.toString('latin1'))?.[1] || 1);
        } else if (msg[0] === 20 && msg[1] === 1) {
          metadataSent = true;
          send(20, Buffer.from([extensionId]), encode({ msg_type: 1, piece: 0, total_size: info.length }), info);
        } else if (msg[0] === 6 && msg.length === 13) {
          const pos = msg.readUInt32BE(5);
          send(7, msg.subarray(1, 9), bytes.subarray(pos, pos + msg.readUInt32BE(9)));
        }
      }
    });
  });
  await new Promise(r => seed.listen(0, '127.0.0.1', r));
  const peer = Buffer.from([127, 0, 0, 1, 0, 0]);
  peer.writeUInt16BE(seed.address().port, 4);
  const tracker = createServer((req, res) => res.end(encode({ interval: 5, complete: 1, incomplete: 0, peers: peer })));
  await new Promise(r => tracker.listen(0, '127.0.0.1', r));
  const url = 'magnet:?xt=urn:btih:' + hash.toString('hex') + '&tr=' + encodeURIComponent('http://127.0.0.1:' + tracker.address().port + '/announce');
  const app = await startServer({ root, listenPort: 0, allowPrivateUrls: true });
  try {
    app.manager.torrentEngine.localOnly = true;
    const id = await app.manager.add(url);
    const job = app.manager.jobs.get(id);
    const until = Date.now() + 40000;
    while (['queued', 'downloading'].includes(job.status) && Date.now() < until) await new Promise(r => setTimeout(r, 150));
    assert.equal(job.status, 'completed', job.error || job.detail);
    assert.ok(metadataSent);
    assert.deepEqual(await readFile(job.savedPath), bytes);
  } finally {
    await app.close();
    for (const socket of sockets) socket.destroy();
    seed.close();
    tracker.closeAllConnections();
    tracker.close();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
});
