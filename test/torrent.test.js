import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { isMagnetUrl, parseMagnetInfo, isTorrentUrl, torrentAvailable, TorrentEngine } from '../src/torrent.js';
import { startServer } from '../src/server.js';

const SAMPLE_HASH = '0123456789abcdef0123456789abcdef01234567';
const SAMPLE_MAGNET = `magnet:?xt=urn:btih:${SAMPLE_HASH}&dn=FitGirl%20Sample%20Repack&tr=udp%3A%2F%2Ftracker.example.com%3A6969`;

test('isMagnetUrl, parseMagnetInfo, and isTorrentUrl validate magnet and .torrent links', () => {
  assert.equal(isMagnetUrl(SAMPLE_MAGNET), true);
  assert.equal(isMagnetUrl('https://example.com/file.zip'), false);
  assert.equal(isMagnetUrl('magnet:?dn=MissingHash'), false);

  const parsed = parseMagnetInfo(SAMPLE_MAGNET);
  assert.equal(parsed.infoHash, SAMPLE_HASH);
  assert.equal(parsed.name, 'FitGirl Sample Repack');
  assert.deepEqual(parsed.trackers, ['udp://tracker.example.com:6969']);

  assert.equal(isTorrentUrl(SAMPLE_MAGNET), true);
  assert.equal(isTorrentUrl('https://example.com/linux.iso.torrent?token=1'), true);
  assert.equal(isTorrentUrl('https://example.com/linux.iso'), false);
});

test('TorrentEngine spawns real bundled aria2c and shuts down cleanly', async () => {
  assert.equal(torrentAvailable(), true, 'Expected bundled aria2c.exe to be installed');
  const dir = await mkdtemp(join(tmpdir(), 'pidm-aria2-real-'));
  const engine = new TorrentEngine({ stateDir: dir, downloadDir: dir });
  try {
    await engine.ensureStarted();
    const version = await engine.rpc('aria2.getVersion');
    assert.ok(version.version);
    assert.ok(Array.isArray(version.enabledFeatures));
    assert.ok(version.enabledFeatures.includes('BitTorrent'));
  } finally {
    await engine.shutdown();
    await rm(dir, { recursive: true, force: true });
  }
});

test('TorrentEngine JSON-RPC client handles addUri, addTorrent, status, pause, resume, remove', async () => {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const payload = JSON.parse(body);
    calls.push(payload);
    assert.equal(payload.params[0], 'token:test-secret');
    let result = 'OK';
    if (payload.method === 'aria2.addUri') result = 'gid-1';
    else if (payload.method === 'aria2.addTorrent') result = 'gid-2';
    else if (payload.method === 'aria2.tellStatus') {
      result = {
        gid: payload.params[1],
        status: 'active',
        totalLength: '1048576',
        completedLength: '524288',
        downloadSpeed: '204800',
        uploadSpeed: '10240',
        numSeeders: '12',
        connections: '8',
        infoHash: SAMPLE_HASH,
        bittorrent: { info: { name: 'Repack-Game' } },
        files: [{ index: '1', path: 'C:/tmp/Repack-Game/setup.exe', length: '1048576', completedLength: '524288', selected: 'true' }]
      };
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: payload.id, result }));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const engine = new TorrentEngine({ rpcUrl: `http://127.0.0.1:${server.address().port}/jsonrpc`, secret: 'test-secret' });
  try {
    const g1 = await engine.addUri(SAMPLE_MAGNET, { seedRatio: 0 });
    assert.equal(g1, 'gid-1');
    const g2 = await engine.addTorrent('dGVzdA==', { selectFile: '1' });
    assert.equal(g2, 'gid-2');
    const st = await engine.status('gid-1');
    assert.equal(st.total, 1048576);
    assert.equal(st.received, 524288);
    assert.equal(st.seeders, 12);
    assert.equal(st.name, 'Repack-Game');
    assert.equal(st.files[0].selected, true);
    await engine.pause('gid-1');
    await engine.resume('gid-1');
    await engine.remove('gid-1');
    assert.ok(calls.some(c => c.method === 'aria2.forcePause'));
    assert.ok(calls.some(c => c.method === 'aria2.unpause'));
    assert.ok(calls.some(c => c.method === 'aria2.forceRemove'));
  } finally {
    await engine.shutdown();
    await new Promise(r => server.close(r));
  }
});

test('server and DownloadManager handle magnet probe, followedBy completion, .torrent upload, and torrent settings', async () => {
  const dirsByGid = new Map();
  let polls = 0;
  const rpcServer = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const payload = JSON.parse(body);
    let result = 'OK';
    if (payload.method === 'aria2.addUri' || payload.method === 'aria2.addTorrent') {
      const opts = payload.params[payload.method === 'aria2.addUri' ? 2 : 3] || {};
      const gid = payload.method === 'aria2.addUri' ? 'meta-gid' : 'file-gid';
      dirsByGid.set(gid, opts.dir);
      if (gid === 'file-gid') {
        const gameDir = join(opts.dir, 'MyRepack');
        await mkdir(gameDir, { recursive: true });
        await writeFile(join(gameDir, 'setup.exe'), 'repack-binary');
        await writeFile(join(opts.dir, `${SAMPLE_HASH}.torrent`), 'metadata');
      }
      result = gid;
    } else if (payload.method === 'aria2.tellStatus') {
      const gid = payload.params[1];
      if (gid === 'meta-gid') {
        const staging = dirsByGid.get('meta-gid');
        dirsByGid.set('data-gid', staging);
        const gameDir = join(staging, 'FitGirl Sample Repack');
        await mkdir(gameDir, { recursive: true });
        await writeFile(join(gameDir, 'setup.exe'), 'fitgirl-data');
        await writeFile(join(staging, `${SAMPLE_HASH}.torrent`), 'meta');
        result = { gid: 'meta-gid', status: 'complete', followedBy: ['data-gid'], totalLength: '0', completedLength: '0' };
      } else if (gid === 'data-gid') {
        polls++;
        result = {
          gid: 'data-gid',
          status: 'complete',
          totalLength: '12',
          completedLength: '12',
          downloadSpeed: '1200',
          uploadSpeed: '0',
          numSeeders: '5',
          connections: '3',
          infoHash: SAMPLE_HASH,
          bittorrent: { info: { name: 'FitGirl Sample Repack' } },
          files: [{ index: '1', path: 'FitGirl Sample Repack/setup.exe', length: '12', completedLength: '12', selected: 'true' }]
        };
      } else {
        result = {
          gid: 'file-gid',
          status: 'complete',
          totalLength: '13',
          completedLength: '13',
          downloadSpeed: '1300',
          uploadSpeed: '0',
          numSeeders: '2',
          connections: '1',
          infoHash: SAMPLE_HASH,
          bittorrent: { info: { name: 'MyRepack' } },
          files: [{ index: '1', path: 'MyRepack/setup.exe', length: '13', completedLength: '13', selected: 'true' }]
        };
      }
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: payload.id, result }));
  });
  await new Promise(r => rpcServer.listen(0, '127.0.0.1', r));

  const root = await mkdtemp(join(tmpdir(), 'pidm-torrent-srv-'));
  const app = await startServer({ root, dataDir: root, listenPort: 0, allowPrivateUrls: true });
  app.manager.torrentEngine.rpcUrl = `http://127.0.0.1:${rpcServer.address().port}/jsonrpc`;
  app.manager.torrentEngine._externalRpc = true;
  try {
    const diag = await (await fetch(`${app.url}api/diagnostics`, { headers: { 'X-Download-Token': app.token } })).json();
    assert.equal(diag.aria2, true);

    const probeRes = await fetch(`${app.url}api/probe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Download-Token': app.token },
      body: JSON.stringify({ url: SAMPLE_MAGNET })
    });
    assert.equal(probeRes.status, 200);
    const probe = await probeRes.json();
    assert.equal(probe.protocol, 'magnet:');
    assert.equal(probe.name, 'FitGirl Sample Repack');

    const settingsRes = await fetch(`${app.url}api/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Download-Token': app.token },
      body: JSON.stringify({ torrentSeedRatio: 1.5, torrentUploadLimit: 51200 })
    });
    assert.equal(settingsRes.status, 200);
    const settings = await settingsRes.json();
    assert.equal(settings.torrentSeedRatio, 1.5);
    assert.equal(settings.torrentUploadLimit, 51200);

    const addMagnet = await fetch(`${app.url}api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Download-Token': app.token },
      body: JSON.stringify({ url: SAMPLE_MAGNET })
    });
    assert.equal(addMagnet.status, 201);
    const { id: magnetId } = await addMagnet.json();

    const addFile = await fetch(`${app.url}api/jobs/torrent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Download-Token': app.token },
      body: JSON.stringify({ torrentBase64: Buffer.from('d8:announce15:http://test/ok4:infod4:name8:MyRepackee').toString('base64'), name: 'MyRepack' })
    });
    assert.equal(addFile.status, 201);
    const { id: fileId } = await addFile.json();

    let jobs = [];
    for (let i = 0; i < 60; i++) {
      jobs = await (await fetch(`${app.url}api/jobs`, { headers: { 'X-Download-Token': app.token } })).json();
      const j1 = jobs.find(j => j.id === magnetId);
      const j2 = jobs.find(j => j.id === fileId);
      if (j1?.status === 'completed' && j2?.status === 'completed') break;
      await new Promise(r => setTimeout(r, 50));
    }
    const j1 = jobs.find(j => j.id === magnetId);
    const j2 = jobs.find(j => j.id === fileId);
    assert.equal(j1?.status, 'completed', j1?.error);
    assert.equal(j2?.status, 'completed', j2?.error);
    assert.ok(polls >= 1);
    assert.equal(await readFile(join(root, 'FitGirl Sample Repack', 'setup.exe'), 'utf8'), 'fitgirl-data');
    assert.equal(await readFile(join(root, 'MyRepack', 'setup.exe'), 'utf8'), 'repack-binary');
  } finally {
    await app.close();
    await new Promise(r => rpcServer.close(r));
    await rm(root, { recursive: true, force: true });
  }
});

test('TorrentEngine requests key-filtered tellStatus without bitfield and runTorrent recovers from transient RPC timeouts', async () => {
  let tellStatusKeys = null;
  let tellStatusAttempts = 0;
  let stagingDir = '';
  const rpcServer = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (payload.method === 'aria2.addUri') {
      stagingDir = payload.params?.[2]?.dir || '';
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: payload.id, result: 'retry-gid' }));
      return;
    }
    if (payload.method === 'aria2.tellStatus') {
      tellStatusKeys = payload.params?.[2];
      tellStatusAttempts++;
      if (tellStatusAttempts === 1) {
        // Trigger `fetch failed` inside fetch()
        res.destroy();
        return;
      }
      await mkdir(join(stagingDir, 'BigRepack'), { recursive: true });
      await writeFile(join(stagingDir, 'BigRepack', 'setup.exe'), 'repack-ok');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        jsonrpc: '2.0',
        id: payload.id,
        result: {
          gid: 'retry-gid',
          status: 'complete',
          totalLength: '9',
          completedLength: '9',
          downloadSpeed: '900',
          uploadSpeed: '0',
          numSeeders: '3',
          connections: '2',
          infoHash: SAMPLE_HASH,
          bittorrent: { info: { name: 'BigRepack' } },
          files: [{ index: '1', path: 'BigRepack/setup.exe', length: '9', completedLength: '9', selected: 'true' }]
        }
      }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: payload.id, result: 'OK' }));
  });
  await new Promise(r => rpcServer.listen(0, '127.0.0.1', r));

  const root = await mkdtemp(join(tmpdir(), 'pidm-torrent-retry-'));
  const app = await startServer({ root, dataDir: root, listenPort: 0, allowPrivateUrls: true });
  app.manager.torrentEngine.rpcUrl = `http://127.0.0.1:${rpcServer.address().port}/jsonrpc`;
  app.manager.torrentEngine._externalRpc = true;
  const origStatus = app.manager.torrentEngine.status.bind(app.manager.torrentEngine);
  let wrappedCalls = 0;
  app.manager.torrentEngine.status = async (gid) => {
    wrappedCalls++;
    if (wrappedCalls === 1) {
      throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
    }
    return origStatus(gid);
  };

  try {
    const addRes = await fetch(`${app.url}api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Download-Token': app.token },
      body: JSON.stringify({ url: SAMPLE_MAGNET })
    });
    assert.equal(addRes.status, 201);
    const { id } = await addRes.json();

    let job = null;
    for (let i = 0; i < 60; i++) {
      const jobs = await (await fetch(`${app.url}api/jobs`, { headers: { 'X-Download-Token': app.token } })).json();
      job = jobs.find(j => j.id === id);
      if (job?.status === 'completed' || job?.status === 'failed') break;
      await new Promise(r => setTimeout(r, 100));
    }

    assert.equal(job?.status, 'completed', job?.error);
    assert.ok(wrappedCalls >= 3);
    assert.ok(tellStatusAttempts >= 2);
    assert.ok(Array.isArray(tellStatusKeys));
    assert.equal(tellStatusKeys.includes('bitfield'), false);
    assert.ok(tellStatusKeys.includes('completedLength'));
    assert.equal(await readFile(join(root, 'BigRepack', 'setup.exe'), 'utf8'), 'repack-ok');
  } finally {
    await app.close();
    await new Promise(r => rpcServer.close(r));
    await rm(root, { recursive: true, force: true });
  }
});
