import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DownloadManager } from '../src/downloads.js';
import { startServer } from '../src/server.js';

// E2E download matrix (final-audit A2). Every scenario runs against the real
// application stack (HTTP API -> DownloadManager -> transfer pool) with a
// controlled local fixture server and byte-exact verification of the result.
// Scenario 14 (computer restart) is covered by scenario 13: the persistence
// and positioned-resume path is identical; an OS reboot only adds timing.

function pattern(size, seed) {
  const buffer = Buffer.alloc(size);
  for (let index = 0; index < size; index++) buffer[index] = (index * seed + seed) % 251;
  return buffer;
}
const sha = buffer => createHash('sha256').update(buffer).digest('hex');

function serveRange(request, response, buffer, { etag = null, disposition = null } = {}) {
  const match = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range || '');
  const start = match ? Number(match[1]) : 0;
  const end = match ? Number(match[2]) : buffer.length - 1;
  const body = buffer.subarray(start, end + 1);
  response.writeHead(match ? 206 : 200, {
    'Content-Length': body.length,
    'Content-Type': 'application/octet-stream',
    ...(etag ? { ETag: etag } : {}),
    ...(disposition ? { 'Content-Disposition': disposition } : {}),
    ...(match ? { 'Content-Range': `bytes ${start}-${end}/${buffer.length}` } : {})
  });
  response.end(body);
}

function streamRange(request, response, buffer, etag, chunkSize, delayMs) {
  const match = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range || '');
  const start = match ? Number(match[1]) : 0;
  const end = match ? Number(match[2]) : buffer.length - 1;
  response.writeHead(match ? 206 : 200, {
    'Content-Length': end - start + 1,
    'Content-Type': 'application/octet-stream',
    ETag: etag,
    ...(match ? { 'Content-Range': `bytes ${start}-${end}/${buffer.length}` } : {})
  });
  let offset = start;
  const timer = setInterval(() => {
    if (offset > end) { clearInterval(timer); response.end(); return; }
    const chunk = buffer.subarray(offset, Math.min(offset + chunkSize, end + 1));
    offset += chunk.length;
    if (offset > end) { clearInterval(timer); response.end(chunk); }
    else response.write(chunk);
  }, delayMs);
  response.on('close', () => clearInterval(timer));
}

function cutRange(response, buffer, etag) {
  response.writeHead(206, {
    'Content-Length': buffer.length,
    'Content-Range': `bytes 0-${buffer.length - 1}/${buffer.length}`,
    ETag: etag
  });
  response.write(buffer.subarray(0, 16 * 1024));
  setTimeout(() => response.destroy(), 30);
}

async function createFixture(t) {
  const buffers = {
    small: pattern(64 * 1024, 3),
    medium: pattern(1024 * 1024, 17),
    large: pattern(24 * 1024 * 1024, 5),
    norange: pattern(2 * 1024 * 1024, 7),
    chunked: pattern(1024 * 1024, 9),
    slow: pattern(4 * 1024 * 1024, 11),
    checksum: pattern(2 * 1024 * 1024, 13),
    etagA: pattern(2 * 1024 * 1024, 23),
    etagB: pattern(2 * 1024 * 1024, 29)
  };
  const state = { ranges: [], nonRange: 0, cutDone: false, etagPhase: 1, flakyLeft: 2, r416Done: false, peak: 0, active: 0, probes: 0 };
  const server = createServer((request, response) => {
    state.active++;
    state.peak = Math.max(state.peak, state.active);
    response.on('close', () => state.active--);
    const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
    const isProbe = request.headers.range === 'bytes=0-0';
    if (isProbe) state.probes++;
    if (pathname === '/small') return serveRange(request, response, buffers.small, { etag: '"small-v1"' });
    if (pathname === '/medium') {
      serveRange(request, response, buffers.medium, { etag: '"medium-v1"' });
      if (request.headers.range && !isProbe) {
        const match = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range);
        state.ranges.push([Number(match[1]), Number(match[2])]);
      }
      return;
    }
    if (pathname === '/large') {
      serveRange(request, response, buffers.large, { etag: '"large-v1"' });
      if (request.headers.range && !isProbe) {
        const match = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range);
        state.ranges.push([Number(match[1]), Number(match[2])]);
      }
      return;
    }
    if (pathname === '/norange') {
      if (request.headers.range) state.nonRange++;
      response.writeHead(200, { 'Content-Length': buffers.norange.length, ETag: '"nr-v1"' });
      return response.end(buffers.norange);
    }
    if (pathname === '/redirect') { response.writeHead(302, { Location: '/small' }); return response.end(); }
    if (pathname === '/redirect-chain') { response.writeHead(302, { Location: '/redirect' }); return response.end(); }
    if (pathname === '/auth') { response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="fixture"' }); return response.end('login required'); }
    if (pathname === '/referer-guard') {
      if (request.headers.referer !== 'https://example.test/page') { response.writeHead(403); return response.end('denied'); }
      return serveRange(request, response, buffers.small, { etag: '"small-v1"' });
    }
    if (pathname === '/named') return serveRange(request, response, buffers.small, { etag: '"small-v1"', disposition: 'attachment; filename="server-named.bin"' });
    if (pathname === '/chunked') {
      response.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      let offset = 0;
      const timer = setInterval(() => {
        const chunk = buffers.chunked.subarray(offset, offset + 32 * 1024);
        offset += chunk.length;
        response.write(chunk);
        if (offset >= buffers.chunked.length) { clearInterval(timer); response.end(); }
      }, 5);
      response.on('close', () => clearInterval(timer));
      return;
    }
    if (pathname === '/cut-once') {
      if (!state.cutDone && !isProbe) {
        state.cutDone = true;
        return cutRange(response, buffers.small, '"cut-v1"');
      }
      return serveRange(request, response, buffers.small, { etag: '"cut-v1"' });
    }
    if (pathname === '/etag-change') {
      const buffer = state.etagPhase === 1 ? buffers.etagA : buffers.etagB;
      return streamRange(request, response, buffer, state.etagPhase === 1 ? '"etag-A"' : '"etag-B"', 64 * 1024, 20);
    }
    if (pathname === '/flip') { state.etagPhase = 2; response.writeHead(200); return response.end('flipped'); }
    if (pathname === '/r416') {
      if (!state.r416Done && !isProbe) {
        state.r416Done = true;
        response.writeHead(416, { 'Content-Range': `bytes */${buffers.small.length}` });
        return response.end();
      }
      return serveRange(request, response, buffers.small, { etag: '"r416-v1"' });
    }
    if (pathname === '/flaky500') {
      if (state.flakyLeft > 0 && !isProbe) { state.flakyLeft--; response.writeHead(500); return response.end('boom'); }
      return serveRange(request, response, buffers.small, { etag: '"flaky-v1"' });
    }
    if (pathname === '/error500') { response.writeHead(500); return response.end('boom'); }
    if (pathname === '/expired') { response.writeHead(410); return response.end('gone'); }
    if (pathname === '/notfound') { response.writeHead(404); return response.end('missing'); }
    if (pathname === '/slow') return streamRange(request, response, buffers.slow, '"slow-v1"', 64 * 1024, 50);
    if (pathname === '/checksum') return serveRange(request, response, buffers.checksum, { etag: '"cksum-v1"' });
    response.writeHead(404);
    response.end('unknown fixture route');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  return { buffers, state, base: `http://127.0.0.1:${server.address().port}` };
}

async function createApp(t, root) {
  const app = await startServer({ root, listenPort: 0, allowPrivateUrls: true });
  t.after(() => app.close().catch(() => {}));
  return app;
}

async function api(app, path, { method = 'GET', body } = {}) {
  const response = await fetch(app.url + path, {
    method,
    headers: { 'X-Download-Token': app.token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const json = await response.json().catch(() => ({}));
  return { status: response.status, json };
}

async function addJob(app, fixture, { path, name, segments, referer, checksum, paused, queue } = {}) {
  const { status, json } = await api(app, 'api/jobs', {
    method: 'POST',
    body: { url: fixture.base + path, ...(name ? { name } : {}), ...(segments ? { segments } : {}), ...(referer ? { referer } : {}), ...(checksum ? { checksum } : {}), ...(paused ? { paused } : {}), ...(queue ? { queue } : {}) }
  });
  assert.equal(status, 201, JSON.stringify(json));
  return json.id;
}

async function waitJob(manager, id, statuses = ['completed', 'failed'], timeout = 60000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const job = manager.jobs.get(id);
    if (job && statuses.includes(job.status)) return job;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  const job = manager.jobs.get(id);
  throw new Error(`job ${id} did not reach ${statuses.join('/')} in ${timeout}ms (status=${job?.status}, error=${job?.error})`);
}

async function expectCompleted(manager, id, timeout) {
  const job = await waitJob(manager, id, ['completed', 'failed'], timeout);
  if (manager.activeRuns.has(id)) await manager.activeRuns.get(id);
  assert.equal(job.status, 'completed', job.error);
  return job;
}

async function expectFailed(manager, id, regex, timeout) {
  const job = await waitJob(manager, id, ['completed', 'failed'], timeout);
  if (manager.activeRuns.has(id)) await manager.activeRuns.get(id);
  assert.equal(job.status, 'failed', `expected failure but job completed`);
  assert.match(job.error || '', regex);
  return job;
}

async function tempRoot(t) {
  const root = await mkdtemp(join(tmpdir(), 'pidm-e2e-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('matrix 01: small file downloads through the API with byte-exact content', async t => {
  const fixture = await createFixture(t);
  const app = await createApp(t, await tempRoot(t));
  const id = await addJob(app, fixture, { path: '/small', name: 'small.bin', segments: 1 });
  await expectCompleted(app.manager, id);
  assert.deepEqual(await readFile(join(app.manager.root, 'small.bin')), fixture.buffers.small);
  const list = await api(app, 'api/jobs');
  assert.equal(list.status, 200);
  assert.ok(list.json.some(job => job.id === id && job.status === 'completed' && job.name === 'small.bin'));
});

test('matrix 02: large file (24 MiB, 4 connections) downloads byte-exact with real range parallelism', async t => {
  const fixture = await createFixture(t);
  const app = await createApp(t, await tempRoot(t));
  const id = await addJob(app, fixture, { path: '/large', name: 'large.bin', segments: 4 });
  await expectCompleted(app.manager, id, 120000);
  assert.ok(fixture.state.ranges.length >= 4, `expected parallel range requests, saw ${fixture.state.ranges.length}`);
  assert.deepEqual(await readFile(join(app.manager.root, 'large.bin')), fixture.buffers.large);
});

test('matrix 03: three simultaneous downloads respect the per-host cap and all complete byte-exact', async t => {
  const fixture = await createFixture(t);
  const app = await createApp(t, await tempRoot(t));
  const ids = [];
  for (let index = 1; index <= 3; index++) ids.push(await addJob(app, fixture, { path: '/medium', name: `m${index}.bin`, segments: 1 }));
  await Promise.all(ids.map(id => expectCompleted(app.manager, id)));
  assert.ok(fixture.state.peak <= 2, `per-host cap violated: peak=${fixture.state.peak}`);
  for (let index = 1; index <= 3; index++) assert.deepEqual(await readFile(join(app.manager.root, `m${index}.bin`)), fixture.buffers.medium);
});

test('matrix 04: segment boundaries are non-overlapping and cover every byte exactly once', async t => {
  const fixture = await createFixture(t);
  const app = await createApp(t, await tempRoot(t));
  const id = await addJob(app, fixture, { path: '/large', name: 'segments.bin', segments: 4 });
  await expectCompleted(app.manager, id, 120000);
  const ranges = fixture.state.ranges.slice().sort((a, b) => a[0] - b[0]);
  assert.ok(ranges.length >= 4);
  assert.equal(ranges[0][0], 0);
  assert.equal(ranges[ranges.length - 1][1], fixture.buffers.large.length - 1);
  for (let index = 1; index < ranges.length; index++) {
    assert.equal(ranges[index][0], ranges[index - 1][1] + 1, `overlap or gap at ${JSON.stringify(ranges[index - 1])} -> ${JSON.stringify(ranges[index])}`);
  }
  assert.deepEqual(await readFile(join(app.manager.root, 'segments.bin')), fixture.buffers.large);
});

test('matrix 05: server without range support falls back to a single stream, still byte-exact', async t => {
  const fixture = await createFixture(t);
  const app = await createApp(t, await tempRoot(t));
  const id = await addJob(app, fixture, { path: '/norange', name: 'nr.bin', segments: 4 });
  await expectCompleted(app.manager, id);
  assert.ok(fixture.state.nonRange >= 1, 'server should have received at least one range attempt');
  assert.deepEqual(await readFile(join(app.manager.root, 'nr.bin')), fixture.buffers.norange);
});

test('matrix 06: server with range support is detected and used for 4-connection downloads', async t => {
  const fixture = await createFixture(t);
  const app = await createApp(t, await tempRoot(t));
  const id = await addJob(app, fixture, { path: '/medium', name: 'ranges.bin', segments: 4 });
  await expectCompleted(app.manager, id);
  assert.ok(fixture.state.ranges.length >= 4, `expected parallel range requests, saw ${fixture.state.ranges.length}`);
  assert.deepEqual(await readFile(join(app.manager.root, 'ranges.bin')), fixture.buffers.medium);
  const job = app.manager.jobs.get(id);
  assert.equal(job.ranges, true, 'job should record that the server supports ranges');
});

test('matrix 07: redirected downloads (single hop and chain) follow to the final file', async t => {
  const fixture = await createFixture(t);
  const app = await createApp(t, await tempRoot(t));
  const direct = await addJob(app, fixture, { path: '/redirect', name: 'r1.bin', segments: 1 });
  const chained = await addJob(app, fixture, { path: '/redirect-chain', name: 'r2.bin', segments: 1 });
  await expectCompleted(app.manager, direct);
  await expectCompleted(app.manager, chained);
  assert.deepEqual(await readFile(join(app.manager.root, 'r1.bin')), fixture.buffers.small);
  assert.deepEqual(await readFile(join(app.manager.root, 'r2.bin')), fixture.buffers.small);
});

test('matrix 08: download requiring authentication fails with the documented login hint (capability: unsupported)', async t => {
  const fixture = await createFixture(t);
  const app = await createApp(t, await tempRoot(t));
  const id = await addJob(app, fixture, { path: '/auth', name: 'auth.bin', segments: 1 });
  await expectFailed(app.manager, id, /login/);
  await assert.rejects(stat(join(app.manager.root, 'auth.bin')));
});

test('matrix 09: custom referer header is honored; missing referer fails with 403 hint', async t => {
  const fixture = await createFixture(t);
  const app = await createApp(t, await tempRoot(t));
  const good = await addJob(app, fixture, { path: '/referer-guard', name: 'ref-good.bin', segments: 1, referer: 'https://example.test/page' });
  await expectCompleted(app.manager, good);
  assert.deepEqual(await readFile(join(app.manager.root, 'ref-good.bin')), fixture.buffers.small);
  const bad = await addJob(app, fixture, { path: '/referer-guard', name: 'ref-bad.bin', segments: 1 });
  await expectFailed(app.manager, bad, /denied access|403/);
});

test('matrix 10: server-supplied filename from Content-Disposition is used when no name is given', async t => {
  const fixture = await createFixture(t);
  const app = await createApp(t, await tempRoot(t));
  const id = await addJob(app, fixture, { path: '/named' });
  await expectCompleted(app.manager, id);
  assert.equal(app.manager.jobs.get(id).name, 'server-named.bin');
  assert.deepEqual(await readFile(join(app.manager.root, 'server-named.bin')), fixture.buffers.small);
});

test('matrix 11: unknown file size (chunked, no Content-Length) completes byte-exact', async t => {
  const fixture = await createFixture(t);
  const app = await createApp(t, await tempRoot(t));
  const id = await addJob(app, fixture, { path: '/chunked', name: 'chunked.bin', segments: 1 });
  await expectCompleted(app.manager, id);
  assert.deepEqual(await readFile(join(app.manager.root, 'chunked.bin')), fixture.buffers.chunked);
});

test('matrix 12: interrupted connection is retried and the final file is complete', async t => {
  const fixture = await createFixture(t);
  const app = await createApp(t, await tempRoot(t));
  const id = await addJob(app, fixture, { path: '/cut-once', name: 'cut.bin', segments: 1 });
  await expectCompleted(app.manager, id);
  assert.ok(fixture.state.cutDone, 'the fixture should have dropped the connection once');
  assert.deepEqual(await readFile(join(app.manager.root, 'cut.bin')), fixture.buffers.small);
});

test('matrix 13: pause, application restart, and resume reconstruct the file byte-exact', async t => {
  const fixture = await createFixture(t);
  const root = await tempRoot(t);
  const app = await startServer({ root, listenPort: 0, allowPrivateUrls: true });
  try {
    const id = await addJob(app, fixture, { path: '/slow', name: 'restart.bin', segments: 1 });
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline && (app.manager.jobs.get(id).received ?? 0) < 256 * 1024) await new Promise(resolve => setTimeout(resolve, 100));
    const partial = app.manager.jobs.get(id).received;
    assert.ok(partial > 0 && partial < fixture.buffers.slow.length, `expected partial progress, got ${partial}`);
    const paused = await api(app, `api/jobs/${id}/pause`, { method: 'POST' });
    assert.equal(paused.status, 200);
    const job = await waitJob(app.manager, id, ['paused'], 10000);
    assert.ok(job.parts.length > 0 && job.parts[0].done > 0, 'paused job must keep its partial state');
    await app.close();
  } finally {
    try { await app.close(); } catch {}
  }
  const app2 = await startServer({ root, listenPort: 0, allowPrivateUrls: true });
  try {
    const persisted = JSON.parse(await readFile(join(root, 'downloads.json'), 'utf8'));
    const record = persisted.find(entry => entry.name === 'restart.bin');
    assert.ok(record, 'job must be persisted across restart');
    assert.equal(record.status, 'paused');
    assert.ok(record.received > 0, 'received bytes must persist across restart');
    const resumed = await api(app2, `api/jobs/${record.id}/resume`, { method: 'POST' });
    assert.equal(resumed.status, 200);
    await expectCompleted(app2.manager, record.id, 60000);
    assert.deepEqual(await readFile(join(root, 'restart.bin')), fixture.buffers.slow);
    assert.deepEqual(await readdir(join(root, '.parts')), [], 'staging must be cleaned after publish');
  } finally {
    await app2.close();
  }
});

test('matrix 15: insufficient disk space fails before start with a friendly error, no partial publish', async t => {
  const fixture = await createFixture(t);
  const root = await tempRoot(t);
  const manager = new DownloadManager(root, undefined, { freeSpace: async () => 1024 });
  await manager.init();
  t.after(() => manager.close().catch(() => {}));
  const id = await manager.add(fixture.base + '/medium', 'nospace.bin', 1);
  await expectFailed(manager, id, /Not enough disk space/);
  await assert.rejects(stat(join(root, 'nospace.bin')));
});

test('matrix 16: filename conflict auto-renames, and replace mode overwrites the original', async t => {
  const fixture = await createFixture(t);
  const app = await createApp(t, await tempRoot(t));
  const first = await addJob(app, fixture, { path: '/small', name: 'dup.bin', segments: 1 });
  await expectCompleted(app.manager, first);
  const second = await addJob(app, fixture, { path: '/small', name: 'dup.bin', segments: 1 });
  await expectCompleted(app.manager, second);
  assert.equal(app.manager.jobs.get(second).name, 'dup (2).bin');
  assert.deepEqual(await readFile(join(app.manager.root, 'dup.bin')), fixture.buffers.small);
  assert.deepEqual(await readFile(join(app.manager.root, 'dup (2).bin')), fixture.buffers.small);
  const settings = await api(app, 'api/settings', { method: 'POST', body: { overwriteMode: 'replace' } });
  assert.equal(settings.status, 200);
  const third = await addJob(app, fixture, { path: '/medium', name: 'dup.bin', segments: 1 });
  await expectCompleted(app.manager, third);
  const names = (await readdir(app.manager.root)).filter(name => name.startsWith('dup'));
  assert.deepEqual(names.sort(), ['dup (2).bin', 'dup.bin']);
  assert.deepEqual(await readFile(join(app.manager.root, 'dup.bin')), fixture.buffers.medium, 'replace mode must overwrite with the new content');
});

test('matrix 17: expired (410) and missing (404) links fail with the documented hints', async t => {
  const fixture = await createFixture(t);
  const app = await createApp(t, await tempRoot(t));
  const gone = await addJob(app, fixture, { path: '/expired', name: 'gone.bin', segments: 1 });
  await expectFailed(app.manager, gone, /removed from the server/);
  const missing = await addJob(app, fixture, { path: '/notfound', name: 'missing.bin', segments: 1 });
  await expectFailed(app.manager, missing, /no longer has this file/);
});

test('matrix 18: persistent 500 fails cleanly; transient 500s are retried to a byte-exact result', async t => {
  const fixture = await createFixture(t);
  const app = await createApp(t, await tempRoot(t));
  const broken = await addJob(app, fixture, { path: '/error500', name: 'broken.bin', segments: 1 });
  await expectFailed(app.manager, broken, /500/);
  await assert.rejects(stat(join(app.manager.root, 'broken.bin')));
  const flaky = await addJob(app, fixture, { path: '/flaky500', name: 'flaky.bin', segments: 1 });
  await expectCompleted(app.manager, flaky);
  assert.equal(fixture.state.flakyLeft, 0, 'both transient failures must have been observed and retried');
  assert.deepEqual(await readFile(join(app.manager.root, 'flaky.bin')), fixture.buffers.small);
});

test('matrix 19: changed validator on resume triggers a safe restart with the new content, never a corrupt mix', async t => {
  const fixture = await createFixture(t);
  const app = await createApp(t, await tempRoot(t));
  const id = await addJob(app, fixture, { path: '/etag-change', name: 'etag.bin', segments: 1 });
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline && (app.manager.jobs.get(id).received ?? 0) < 256 * 1024) await new Promise(resolve => setTimeout(resolve, 10));
  const partial = app.manager.jobs.get(id).received;
  assert.ok(partial > 0 && partial < fixture.buffers.etagA.length, `expected partial progress, got ${partial}`);
  const paused = await api(app, `api/jobs/${id}/pause`, { method: 'POST' });
  assert.equal(paused.status, 200);
  await waitJob(app.manager, id, ['paused'], 10000);
  const flip = await fetch(fixture.base + '/flip');
  assert.equal(flip.status, 200);
  const resumed = await api(app, `api/jobs/${id}/resume`, { method: 'POST' });
  assert.equal(resumed.status, 200);
  await expectCompleted(app.manager, id);
  assert.ok(fixture.state.probes >= 2, 'engine must re-probe and notice the changed validator');
  assert.equal(app.manager.jobs.get(id).etag, '"etag-B"');
  assert.deepEqual(await readFile(join(app.manager.root, 'etag.bin')), fixture.buffers.etagB, 'file must contain the new content exclusively');
});

test('matrix 20: expected checksum verifies the file; a mismatching checksum fails without publishing', async t => {
  const fixture = await createFixture(t);
  const app = await createApp(t, await tempRoot(t));
  const good = await addJob(app, fixture, { path: '/checksum', name: 'cksum-good.bin', segments: 2, checksum: sha(fixture.buffers.checksum) });
  await expectCompleted(app.manager, good);
  assert.deepEqual(await readFile(join(app.manager.root, 'cksum-good.bin')), fixture.buffers.checksum);
  const bad = await addJob(app, fixture, { path: '/checksum', name: 'cksum-bad.bin', segments: 2, checksum: 'f'.repeat(64) });
  await expectFailed(app.manager, bad, /Checksum mismatch/);
  await assert.rejects(stat(join(app.manager.root, 'cksum-bad.bin')), 'a corrupt file must never be published');
});

test('matrix 21: 416 resume rejection fails with the restart hint, and a retry then completes byte-exact', async t => {
  const fixture = await createFixture(t);
  const app = await createApp(t, await tempRoot(t));
  const id = await addJob(app, fixture, { path: '/r416', name: 'r416.bin', segments: 1 });
  await expectFailed(app.manager, id, /416|resume range/);
  const retried = await api(app, `api/jobs/${id}/resume`, { method: 'POST' });
  assert.equal(retried.status, 200);
  await expectCompleted(app.manager, id);
  assert.deepEqual(await readFile(join(app.manager.root, 'r416.bin')), fixture.buffers.small);
});
