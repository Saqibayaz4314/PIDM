import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DownloadManager } from '../src/downloads.js';
import { startServer } from '../src/server.js';

const data = Buffer.from(Array.from({ length: 1024 * 1024 }, (_, index) => index % 251));

async function fixture({ ranges = true, slow = false } = {}) {
  const server = createServer((request, response) => {
    const range = ranges ? /^bytes=(\d+)-(\d*)$/.exec(request.headers.range || '') : null;
    const start = range ? Number(range[1]) : 0;
    const end = range ? Math.min(data.length - 1, range[2] ? Number(range[2]) : data.length - 1) : data.length - 1;
    const content = data.subarray(start, end + 1);
    response.writeHead(range ? 206 : 200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': content.length,
      ETag: '"fixture-1"',
      ...(range ? { 'Content-Range': `bytes ${start}-${end}/${data.length}` } : {})
    });
    if (!slow) return response.end(content);
    let offset = 0;
    const timer = setInterval(() => {
      if (response.destroyed) return clearInterval(timer);
      if (offset >= content.length) return clearInterval(timer), response.end();
      response.write(content.subarray(offset, offset + 2048));
      offset += 2048;
    }, 5);
    response.on('close', () => clearInterval(timer));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { server, url: `http://127.0.0.1:${server.address().port}/file.bin` };
}

async function waitFor(manager, id, expected) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const job = manager.jobs.get(id);
    if (job.status === expected) return job;
    if (job.status === 'failed' && expected !== 'failed') throw new Error(job.error);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error(`Timed out waiting for ${expected}`);
}

test('segmented download reconstructs exact bytes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'personal-downloader-'));
  const { server, url } = await fixture();
  let manager;
  try {
    manager = new DownloadManager(root);
    await manager.init();
    const id = await manager.add(url, 'sample.bin', 4);
    await waitFor(manager, id, 'completed');
    assert.deepEqual(await readFile(join(root, 'sample.bin')), data);
    assert.equal(manager.jobs.get(id).received, data.length);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await manager.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('pause and resume preserves verified range parts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'personal-downloader-'));
  const { server, url } = await fixture({ slow: true });
  let manager;
  try {
    manager = new DownloadManager(root);
    await manager.init();
    const id = await manager.add(url, 'resumed.bin', 4);
    await waitFor(manager, id, 'downloading');
    await new Promise(resolve => setTimeout(resolve, 60));
    await manager.pause(id);
    assert.equal(manager.jobs.get(id).status, 'paused');
    await manager.resume(id);
    await waitFor(manager, id, 'completed');
    assert.deepEqual(await readFile(join(root, 'resumed.bin')), data);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await manager.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('server without ranges downloads as a single stream', async () => {
  const root = await mkdtemp(join(tmpdir(), 'personal-downloader-'));
  const { server, url } = await fixture({ ranges: false });
  let manager;
  try {
    manager = new DownloadManager(root);
    await manager.init();
    const id = await manager.add(url, 'single.bin', 4);
    await waitFor(manager, id, 'completed');
    assert.deepEqual(await readFile(join(root, 'single.bin')), data);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await manager.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('paused download resumes after manager restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'personal-downloader-'));
  const { server, url } = await fixture({ slow: true });
  let first;
  let second;
  try {
    first = new DownloadManager(root);
    await first.init();
    const id = await first.add(url, 'restarted.bin', 4);
    await waitFor(first, id, 'downloading');
    await new Promise(resolve => setTimeout(resolve, 60));
    await first.pause(id);
    second = new DownloadManager(root);
    await second.init();
    assert.equal(second.jobs.get(id).status, 'paused');
    await second.resume(id);
    await waitFor(second, id, 'completed');
    assert.deepEqual(await readFile(join(root, 'restarted.bin')), data);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await first.close();
    try { await second.close(); } catch { /* may not have been created */ }
    await rm(root, { recursive: true, force: true });
  }
});

test('local API requires token and accepts a paired link', async () => {
  const root = await mkdtemp(join(tmpdir(), 'personal-downloader-'));
  const source = await fixture();
  let extensionOpens = 0;
  const app = await startServer({ root, listenPort: 0, allowPrivateUrls: true, onOpenExtension: async () => { extensionOpens++; } });
  let restarted;
  try {
    const unauthorized = await fetch(`${app.url}api/jobs`);
    assert.equal(unauthorized.status, 401);
    const blockedExtension = await fetch(`${app.url}api/browser/extension`, { method: 'POST' });
    assert.equal(blockedExtension.status, 401);
    assert.equal(extensionOpens, 0);
    const openExtension = await fetch(`${app.url}api/browser/extension`, { method: 'POST', headers: { 'X-Download-Token': app.token } });
    assert.equal(openExtension.status, 200);
    assert.equal(extensionOpens, 1);
    const response = await fetch(`${app.url}api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Download-Token': app.token },
      body: JSON.stringify({ url: source.url, name: 'paired.bin', segments: 2 })
    });
    assert.equal(response.status, 201);
    await waitFor(app.manager, (await response.json()).id, 'completed');
    assert.deepEqual(await readFile(join(root, 'paired.bin')), data);
    const id = app.manager.list()[0].id;
    const denied = await fetch(`${app.url}api/jobs/${id}/remove`, { method: 'POST' });
    assert.equal(denied.status, 401);
    const removed = await fetch(`${app.url}api/jobs/${id}/remove`, { method: 'POST', headers: { 'X-Download-Token': app.token } });
    assert.equal(removed.status, 200);
    assert.deepEqual(app.manager.list(), []);
    assert.deepEqual(await readFile(join(root, 'paired.bin')), data);
    restarted = new DownloadManager(root);
    await restarted.init();
    assert.deepEqual(restarted.list(), []);
  } finally {
    app.server.closeAllConnections();
    source.server.closeAllConnections();
    await Promise.all([new Promise(resolve => app.server.close(resolve)), new Promise(resolve => source.server.close(resolve))]);
    await app.manager.close();
    try { await restarted.close(); } catch { /* may not have been created */ }
    await rm(root, { recursive: true, force: true });
  }
});

test('removing an active download stops its writer and clears only its partial files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'personal-remove-'));
  const { server, url } = await fixture({ slow: true });
  const manager = new DownloadManager(root);
  try {
    await manager.init();
    const id = await manager.add(url, 'cancelled.bin', 2);
    await waitFor(manager, id, 'downloading');
    await new Promise(resolve => setTimeout(resolve, 60));
    await manager.remove(id);
    assert.deepEqual(manager.list(), []);
    assert.equal(manager.controllers.has(id), false);
    assert.deepEqual(await readdir(join(root, '.parts')), []);
    assert.deepEqual(JSON.parse(await readFile(join(root, 'downloads.json'), 'utf8')), []);
  } finally {
    for (const job of manager.list()) await manager.pause(job.id);
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await manager.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('Content-Disposition and content-type name the saved file when the URL has none', async () => {
  const root = await mkdtemp(join(tmpdir(), 'personal-names-'));
  const pdf = Buffer.from('pdf-fixture');
  const server = createServer((request, response) => {
    if (request.url === '/download.php') {
      response.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Length': pdf.length, 'Content-Disposition': 'attachment; filename="report-final.pdf"' });
      return response.end(pdf);
    }
    if (request.url === '/image?id=5') {
      response.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': pdf.length });
      return response.end(pdf);
    }
    response.writeHead(404);
    response.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const manager = new DownloadManager(root);
  try {
    await manager.init();
    const fromHeader = await manager.add(`http://127.0.0.1:${port}/download.php`, undefined, 2);
    await waitFor(manager, fromHeader, 'completed');
    assert.equal(manager.jobs.get(fromHeader).name, 'report-final.pdf');
    assert.deepEqual(await readFile(join(root, 'report-final.pdf')), pdf);
    assert.equal((await readdir(root)).includes('download.php'), false);

    const fromType = await manager.add(`http://127.0.0.1:${port}/image?id=5`, undefined, 2);
    await waitFor(manager, fromType, 'completed');
    assert.equal(manager.jobs.get(fromType).name, 'image.png');
    assert.deepEqual(await readFile(join(root, 'image.png')), pdf);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await manager.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('jobs record created, started and completed timestamps', async () => {
  const root = await mkdtemp(join(tmpdir(), 'personal-downloader-'));
  const { server, url } = await fixture({ slow: true });
  let manager;
  try {
    manager = new DownloadManager(root);
    await manager.init();
    const before = Date.now();
    const id = await manager.add(url, 'dated.bin', 2);
    const created = manager.jobs.get(id);
    assert.ok(created.createdAt >= before && created.createdAt <= Date.now(), 'createdAt is set on add');
    assert.equal(created.completedAt, null);
    await waitFor(manager, id, 'completed');
    const job = manager.jobs.get(id);
    assert.ok(job.startedAt >= created.createdAt, 'startedAt is set when the job begins');
    assert.ok(job.completedAt >= job.startedAt, 'completedAt is set when the job finishes');
    const listed = manager.list().find(entry => entry.id === id);
    assert.equal(listed.createdAt, created.createdAt);
    assert.equal(listed.completedAt, job.completedAt);
    assert.equal(listed.ranges, true);
    assert.ok(listed.finalUrl.endsWith('/file.bin'));
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await manager.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('an identical URL and name is rejected as a duplicate while a new name is allowed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'personal-downloader-'));
  const { server, url } = await fixture();
  let manager;
  try {
    manager = new DownloadManager(root);
    await manager.init();
    const first = await manager.add(url, 'dupe.bin', 1);
    await assert.rejects(manager.add(url, 'dupe.bin', 1), error => error.statusCode === 409 && /already in the list/.test(error.message));
    const second = await manager.add(url, 'dupe-copy.bin', 1);
    assert.notEqual(first, second);
    await waitFor(manager, first, 'completed');
    await waitFor(manager, second, 'completed');
    assert.deepEqual(await readFile(join(root, 'dupe.bin')), data);
    assert.deepEqual(await readFile(join(root, 'dupe-copy.bin')), data);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await manager.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('HTTP errors carry actionable guidance', async () => {
  const root = await mkdtemp(join(tmpdir(), 'personal-downloader-'));
  const server = createServer((request, response) => { response.writeHead(403, { 'Content-Type': 'text/html' }); response.end('denied'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/secret.zip`;
  let manager;
  try {
    manager = new DownloadManager(root);
    await manager.init();
    const id = await manager.add(url, 'secret.zip', 1);
    await waitFor(manager, id, 'failed');
    assert.match(manager.jobs.get(id).error, /HTTP 403 Forbidden/);
    assert.match(manager.jobs.get(id).error, /expired|region|browser session/);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await manager.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('an expected SHA-256 checksum is verified before publishing and a mismatch fails the job', async () => {
  const root = await mkdtemp(join(tmpdir(), 'personal-downloader-'));
  const { server, url } = await fixture();
  const { createHash } = await import('node:crypto');
  const correct = createHash('sha256').update(data).digest('hex');
  let manager;
  try {
    manager = new DownloadManager(root);
    await manager.init();
    const good = await manager.add(url, 'verified.bin', 2, 'auto', { checksum: correct });
    await waitFor(manager, good, 'completed');
    assert.deepEqual(await readFile(join(root, 'verified.bin')), data);

    const bad = await manager.add(url, 'mismatch.bin', 2, 'auto', { checksum: 'f'.repeat(64) });
    await waitFor(manager, bad, 'failed');
    assert.match(manager.jobs.get(bad).error, /Checksum mismatch/);
    assert.equal((await readdir(root)).includes('mismatch.bin'), false, 'a corrupted file is never published');
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await manager.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('insufficient disk space fails before any request is sent', async () => {
  const root = await mkdtemp(join(tmpdir(), 'personal-downloader-'));
  const { server, url } = await fixture();
  let manager;
  try {
    manager = new DownloadManager(root, undefined, { freeSpace: async () => 1024 });
    await manager.init();
    const id = await manager.add(url, 'nospace.bin', 2);
    await waitFor(manager, id, 'failed');
    assert.match(manager.jobs.get(id).error, /Not enough disk space/);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await manager.close();
    await rm(root, { recursive: true, force: true });
  }
});
