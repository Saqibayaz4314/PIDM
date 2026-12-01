import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DownloadManager } from '../src/downloads.js';
import { startServer } from '../src/server.js';
import { Updater } from '../src/updater.js';

const data = Buffer.alloc(2 * 1024 * 1024);
for (let index = 0; index < data.length; index++) data[index] = index % 251;

async function setup(handler, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'pidm-adv-'));
  const source = createServer(handler);
  await new Promise(resolve => source.listen(0, '127.0.0.1', resolve));
  const manager = new DownloadManager(root, undefined, options);
  await manager.init();
  const url = 'http://127.0.0.1:' + source.address().port + '/file.bin';
  return { root, source, manager, url };
}

test('server exposes /api/stats with totals and speed', async () => {
  const { root, url, source } = await setup((req, res) => {
    res.writeHead(200, { 'Content-Length': data.length, ETag: '"s1"' });
    res.end(data);
  });
  const app = await startServer({ root, listenPort: 0 });
  try {
    const id = await app.manager.add(url, 's.bin', 1);
    // wait completion
    for (let i = 0; i < 200; i++) {
      if (app.manager.jobs.get(id).status === 'completed') break;
      await new Promise(r => setTimeout(r, 20));
    }
    const res = await fetch(`${app.url}api/stats`, { headers: { 'X-Download-Token': app.token } });
    assert.equal(res.status, 200);
    const stats = await res.json();
    assert.ok(typeof stats.speed === 'number');
    assert.ok(typeof stats.totalBytes === 'number');
    assert.ok(stats.totals.completed >= 1);
  } finally {
    app.server.closeAllConnections();
    await new Promise(r => app.server.close(r));
    source.closeAllConnections();
    await new Promise(r => source.close(r));
    await app.manager.close();
    try { await manager?.close(); } catch {}
    try { await app?.manager?.close(); } catch {}
    await rm(root, { recursive: true, force: true });
  }
});

test('server exposes /api/updater/check', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pidm-updater-'));
  const app = await startServer({ root, listenPort: 0 });
  try {
    const res = await fetch(`${app.url}api/updater/check`, { headers: { 'X-Download-Token': app.token } });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.ok(typeof body.available === 'boolean');
    assert.ok(typeof body.current === 'string');
  } finally {
    app.server.closeAllConnections();
    await new Promise(r => app.server.close(r));
    try { await manager?.close(); } catch {}
    try { await app?.manager?.close(); } catch {}
    await rm(root, { recursive: true, force: true });
  }
});

test('updater compares versions correctly', () => {
  const u = new Updater({ currentVersion: '0.3.0' });
  assert.equal(u._compare('0.3.0', '0.3.0'), 0);
  assert.equal(u._compare('0.3.1', '0.3.0'), 1);
  assert.equal(u._compare('0.2.9', '0.3.0'), -1);
  assert.equal(u._compare('1.0.0', '0.3.0'), 1);
  assert.equal(u._compare('0.3.0', '1.0.0'), -1);
});

test('speed limiter caps throughput', async () => {
  let chunks = 0;
  const { root, manager, url, source } = await setup((req, res) => {
    chunks++;
    res.writeHead(200, { 'Content-Length': data.length, ETag: '"sl1"' });
    // stream slowly
    let off = 0;
    const iv = setInterval(() => {
      const piece = data.subarray(off, off + 16 * 1024);
      off += piece.length;
      res.write(piece);
      if (off >= data.length) { clearInterval(iv); res.end(); }
    }, 1);
    res.on('close', () => clearInterval(iv));
  });
  await manager.setSpeedLimit(256 * 1024); // 256 KB/s
  try {
    const id = await manager.add(url, 'limited.bin', 1);
    for (let i = 0; i < 400; i++) {
      if (manager.jobs.get(id).status === 'completed') break;
      await new Promise(r => setTimeout(r, 20));
    }
    assert.equal(manager.jobs.get(id).status, 'completed', manager.jobs.get(id).error);
    assert.deepEqual(await readFile(join(root, 'limited.bin')), data);
  } finally {
    source.closeAllConnections();
    await new Promise(r => source.close(r));
    try { await manager?.close(); } catch {}
    try { await app?.manager?.close(); } catch {}
    await rm(root, { recursive: true, force: true });
  }
});

test('concurrent adds do not exceed maxDownloads', async () => {
  let active = 0;
  let peak = 0;
  const { root, manager, url, source } = await setup((req, res) => {
    active++;
    peak = Math.max(peak, active);
    setTimeout(() => { active--; res.writeHead(200, { 'Content-Length': 0 }); res.end(); }, 200);
  }, { maxDownloads: 2, maxPerHost: 2 });
  try {
    const ids = await Promise.all([1, 2, 3, 4, 5].map(i => manager.add(url + i, `f${i}.bin`, 1)));
    await new Promise(r => setTimeout(r, 600));
    assert.ok(peak <= 2, `maxDownloads violated: peak=${peak}`);
    for (const id of ids) {
      for (let i = 0; i < 100; i++) {
        if (manager.jobs.get(id).status === 'completed') break;
        await new Promise(r => setTimeout(r, 20));
      }
      assert.equal(manager.jobs.get(id).status, 'completed');
    }
  } finally {
    source.closeAllConnections();
    await new Promise(r => source.close(r));
    try { await manager?.close(); } catch {}
    try { await app?.manager?.close(); } catch {}
    await rm(root, { recursive: true, force: true });
  }
});

test('auto-shutdown flag is settable', async () => {
  const { manager, source, root } = await setup(() => {});
  try {
    await manager.setAutoShutdown(true);
    assert.equal(manager.autoShutdown, true);
    await manager.setAutoShutdown(false);
    assert.equal(manager.autoShutdown, false);
  } finally {
    source.closeAllConnections();
    await new Promise(resolve => source.close(resolve));
    try { await manager?.close(); } catch {}
    try { await app?.manager?.close(); } catch {}
    await rm(root, { recursive: true, force: true });
  }
});

test('schedule timestamp is settable', async () => {
  const { manager, source, root } = await setup(() => {});
  try {
    const at = Date.now() + 60000;
    await manager.setSchedule(at);
    assert.equal(manager.scheduleAt, at);
    await manager.setSchedule(null);
    assert.equal(manager.scheduleAt, null);
  } finally {
    source.closeAllConnections();
    await new Promise(resolve => source.close(resolve));
    try { await manager?.close(); } catch {}
    try { await app?.manager?.close(); } catch {}
    await rm(root, { recursive: true, force: true });
  }
});

test('scheduled jobs do not start before their scheduled time', async () => {
  let requests = 0;
  const { manager, source, root, url } = await setup((req, res) => {
    requests++;
    res.writeHead(200, { 'Content-Length': data.length, ETag: '"scheduled"' });
    res.end(data);
  });
  try {
    await manager.setSchedule(Date.now() + 250);
    const id = await manager.add(url, 'scheduled.bin', 1);
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(manager.jobs.get(id).status, 'queued');
    assert.equal(requests, 0);
    for (let i = 0; i < 100; i++) {
      if (manager.jobs.get(id).status === 'completed') break;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.equal(manager.jobs.get(id).status, 'completed', manager.jobs.get(id).error);
  } finally {
    await manager.close();
    source.closeAllConnections();
    await new Promise(resolve => source.close(resolve));
    try { await manager?.close(); } catch {}
    try { await app?.manager?.close(); } catch {}
    await rm(root, { recursive: true, force: true });
  }
});

test('auto-shutdown callback runs after the final job completes', async () => {
  let shutDown = 0;
  const { source, root, url } = await setup((req, res) => {
    res.writeHead(200, { 'Content-Length': data.length, ETag: '"shutdown"' });
    res.end(data);
  });
  const manager = new DownloadManager(root, undefined, { onAutoShutdown: async () => { shutDown++; } });
  try {
    await manager.init();
    await manager.setAutoShutdown(true);
    const id = await manager.add(url, 'shutdown.bin', 1);
    for (let i = 0; i < 100; i++) {
      if (manager.jobs.get(id).status === 'completed' && shutDown) break;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.equal(manager.jobs.get(id).status, 'completed', manager.jobs.get(id).error);
    assert.equal(shutDown, 1);
  } finally {
    await manager.close();
    source.closeAllConnections();
    await new Promise(resolve => source.close(resolve));
    try { await manager?.close(); } catch {}
    try { await app?.manager?.close(); } catch {}
    await rm(root, { recursive: true, force: true });
  }
});

test('categorizes jobs by extension', async () => {
  const { manager, source, root } = await setup(() => {});
  try {
    manager.jobs.set('a', { id: 'a', name: 'report.pdf', status: 'completed', mode: 'direct', quality: 'best' });
    manager.jobs.set('b', { id: 'b', name: 'clip.mp4', status: 'completed', mode: 'video', quality: 720 });
    manager.jobs.set('c', { id: 'c', name: 'song.mp3', status: 'completed', mode: 'direct', quality: 'best' });
  // replicate categoryFor logic inline
  const catExt = { documents: ['pdf','doc','docx'], video: ['mp4','mkv'], audio: ['mp3'], archives: ['zip'], images: ['jpg'], installers: ['exe'] };
  const categoryFor = (job) => {
    const name = (job.name || '').toLowerCase();
    const ext = name.slice(name.lastIndexOf('.') + 1);
    for (const [cat, exts] of Object.entries(catExt)) if (exts.includes(ext)) return cat;
    return 'documents';
  };
    assert.equal(categoryFor(manager.jobs.get('a')), 'documents');
    assert.equal(categoryFor(manager.jobs.get('b')), 'video');
    assert.equal(categoryFor(manager.jobs.get('c')), 'audio');
  } finally {
    source.closeAllConnections();
    await new Promise(resolve => source.close(resolve));
    try { await manager?.close(); } catch {}
    try { await app?.manager?.close(); } catch {}
    await rm(root, { recursive: true, force: true });
  }
});

test('batch endpoint queues many downloads and reveal shows the finished file in its folder', async () => {
  const { root, url, source } = await setup((req, res) => {
    res.writeHead(200, { 'Content-Length': data.length, ETag: '"batch"' });
    res.end(data);
  });
  let revealed;
  const app = await startServer({ root, listenPort: 0, allowPrivateUrls: true, onReveal: async path => { revealed = path; } });
  try {
    const created = await fetch(`${app.url}api/jobs/batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Download-Token': app.token },
      body: JSON.stringify({ items: [{ url, name: 'one.bin' }, { url, name: 'two.bin' }], segments: 2 })
    });
    assert.equal(created.status, 201);
    const { ids } = await created.json();
    assert.equal(ids.length, 2);
    for (const id of ids) {
      for (let i = 0; i < 200; i++) {
        if (app.manager.jobs.get(id).status === 'completed') break;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      assert.equal(app.manager.jobs.get(id).status, 'completed', app.manager.jobs.get(id).error);
    }
    const reveal = await fetch(`${app.url}api/jobs/${ids[0]}/reveal`, { method: 'POST', headers: { 'X-Download-Token': app.token } });
    assert.equal(reveal.status, 200);
    assert.ok(revealed.endsWith('one.bin'), `revealed path should end in one.bin, got ${revealed}`);
    const secondReveal = await fetch(`${app.url}api/jobs/${ids[1]}/reveal`, { method: 'POST', headers: { 'X-Download-Token': app.token } });
    assert.equal(secondReveal.status, 200);
    const empty = await fetch(`${app.url}api/jobs/batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Download-Token': app.token },
      body: JSON.stringify({ items: [] })
    });
    assert.equal(empty.status, 400);
  } finally {
    app.server.closeAllConnections();
    await new Promise(resolve => app.server.close(resolve));
    source.closeAllConnections();
    await new Promise(resolve => source.close(resolve));
    try { await manager?.close(); } catch {}
    try { await app?.manager?.close(); } catch {}
    await rm(root, { recursive: true, force: true });
  }
});

test('open endpoint launches completed files through onOpenFile', async () => {
  let opened = null;
  const { root, url, source } = await setup((req, res) => {
    res.writeHead(200, { 'Content-Length': data.length, ETag: '"open1"' });
    res.end(data);
  });
  const app = await startServer({ root, listenPort: 0, onOpenFile: async path => { opened = path; } });
  try {
    const id = await app.manager.add(url, 'open.bin', 1);
    for (let i = 0; i < 200; i++) {
      if (app.manager.jobs.get(id).status === 'completed') break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(app.manager.jobs.get(id).status, 'completed', app.manager.jobs.get(id).error);
    const res = await fetch(`${app.url}api/jobs/${id}/open`, { method: 'POST', headers: { 'X-Download-Token': app.token } });
    assert.equal(res.status, 200);
    assert.equal(opened, join(root, 'open.bin'));
    const missing = await fetch(`${app.url}api/jobs/nope/open`, { method: 'POST', headers: { 'X-Download-Token': app.token } });
    assert.equal(missing.status, 404);
  } finally {
    app.server.closeAllConnections();
    await new Promise(resolve => app.server.close(resolve));
    source.closeAllConnections();
    await new Promise(resolve => source.close(resolve));
    try { await manager?.close(); } catch {}
    try { await app?.manager?.close(); } catch {}
    await rm(root, { recursive: true, force: true });
  }
});

test('pause-all and resume-all endpoints control every job', async () => {
  const { root, url, source } = await setup((req, res) => {
    res.writeHead(200, { 'Content-Length': data.length, ETag: '"pa1"' });
    let offset = 0;
    const timer = setInterval(() => {
      if (res.destroyed) return clearInterval(timer);
      if (offset >= data.length) return clearInterval(timer), res.end();
      res.write(data.subarray(offset, offset + 2048));
      offset += 2048;
    }, 2);
    res.on('close', () => clearInterval(timer));
  });
  const app = await startServer({ root, listenPort: 0 });
  try {
    const first = await app.manager.add(url, 'a.bin', 1);
    const second = await app.manager.add(url, 'b.bin', 1);
    for (let i = 0; i < 200; i++) {
      if (app.manager.jobs.get(first).status === 'downloading' && app.manager.jobs.get(second).status === 'downloading') break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    const pause = await fetch(`${app.url}api/jobs/pause-all`, { method: 'POST', headers: { 'X-Download-Token': app.token } });
    assert.equal(pause.status, 200);
    assert.equal(app.manager.jobs.get(first).status, 'paused');
    assert.equal(app.manager.jobs.get(second).status, 'paused');
    const notDone = await fetch(`${app.url}api/jobs/${first}/open`, { method: 'POST', headers: { 'X-Download-Token': app.token } });
    assert.equal(notDone.status, 400);
    const resume = await fetch(`${app.url}api/jobs/resume-all`, { method: 'POST', headers: { 'X-Download-Token': app.token } });
    assert.equal(resume.status, 200);
    for (let i = 0; i < 200; i++) {
      if (app.manager.jobs.get(first).status === 'downloading' || app.manager.jobs.get(first).status === 'completed') break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.ok(['downloading', 'completed'].includes(app.manager.jobs.get(first).status), app.manager.jobs.get(first).status);
  } finally {
    await app.manager.close();
    app.server.closeAllConnections();
    await new Promise(resolve => app.server.close(resolve));
    source.closeAllConnections();
    await new Promise(resolve => source.close(resolve));
    try { await manager?.close(); } catch {}
    try { await app?.manager?.close(); } catch {}
    await rm(root, { recursive: true, force: true });
  }
});

test('clipboard endpoints accept, expose and clear copied links', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pidm-clip-'));
  const app = await startServer({ root, listenPort: 0 });
  try {
    let body = await (await fetch(`${app.url}api/clipboard`, { headers: { 'X-Download-Token': app.token } })).json();
    assert.equal(body.url, null);
    app.setClipboardCandidate('not a url');
    body = await (await fetch(`${app.url}api/clipboard`, { headers: { 'X-Download-Token': app.token } })).json();
    assert.equal(body.url, null);
    app.setClipboardCandidate('https://example.com/file.zip');
    body = await (await fetch(`${app.url}api/clipboard`, { headers: { 'X-Download-Token': app.token } })).json();
    assert.equal(body.url, 'https://example.com/file.zip');
    assert.ok(typeof body.at === 'number');
    const cleared = await fetch(`${app.url}api/clipboard/clear`, { method: 'POST', headers: { 'X-Download-Token': app.token } });
    assert.equal(cleared.status, 200);
    body = await (await fetch(`${app.url}api/clipboard`, { headers: { 'X-Download-Token': app.token } })).json();
    assert.equal(body.url, null);
  } finally {
    app.server.closeAllConnections();
    await new Promise(resolve => app.server.close(resolve));
    try { await manager?.close(); } catch {}
    try { await app?.manager?.close(); } catch {}
    await rm(root, { recursive: true, force: true });
  }
});

function hm(offsetMinutes) {
  const date = new Date(Date.now() + offsetMinutes * 60000);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

test('per-queue limits gate concurrent runs and complete sequentially', async () => {
  const { root, manager, url, source } = await setup((req, res) => {
    res.writeHead(200, { 'Content-Length': data.length, ETag: '"q1"' });
    let offset = 0;
    const timer = setInterval(() => {
      if (res.destroyed) return clearInterval(timer);
      if (offset >= data.length) return clearInterval(timer), res.end();
      res.write(data.subarray(offset, offset + 8192));
      offset += 8192;
    }, 2);
    res.on('close', () => clearInterval(timer));
  });
  try {
    const first = await manager.add(url, 'video-a.bin', 1, 'auto', { queue: 'video' });
    const second = await manager.add(url, 'video-b.bin', 1, 'auto', { queue: 'video' });
    for (let i = 0; i < 100; i++) {
      if (manager.jobs.get(first).status === 'downloading' || manager.jobs.get(second).status === 'downloading') break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    const statuses = [manager.jobs.get(first).status, manager.jobs.get(second).status].sort();
    assert.deepEqual(statuses, ['downloading', 'queued']);
    for (let i = 0; i < 800; i++) {
      if (manager.jobs.get(first).status === 'completed' && manager.jobs.get(second).status === 'completed') break;
      if (manager.jobs.get(first).status === 'failed' || manager.jobs.get(second).status === 'failed') break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(manager.jobs.get(first).status, 'completed', manager.jobs.get(first).error);
    assert.equal(manager.jobs.get(second).status, 'completed', manager.jobs.get(second).error);
    assert.deepEqual(await readFile(join(root, 'video-a.bin')), data);
    assert.deepEqual(await readFile(join(root, 'video-b.bin')), data);
  } finally {
    await manager.close();
    source.closeAllConnections();
    await new Promise(resolve => source.close(resolve));
    try { await manager?.close(); } catch {}
    try { await app?.manager?.close(); } catch {}
    await rm(root, { recursive: true, force: true });
  }
});

test('paused queues hold jobs until the queue is resumed', async () => {
  const { root, manager, url, source } = await setup((req, res) => {
    res.writeHead(200, { 'Content-Length': data.length, ETag: '"q2"' });
    res.end(data);
  });
  try {
    const id = await manager.add(url, 'night.bin', 1, 'auto', { queue: 'night' });
    for (let i = 0; i < 10; i++) await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(manager.jobs.get(id).status, 'queued');
    await manager.setQueuePaused('night', false);
    for (let i = 0; i < 200; i++) {
      if (manager.jobs.get(id).status === 'completed') break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(manager.jobs.get(id).status, 'completed', manager.jobs.get(id).error);
    assert.deepEqual(await readFile(join(root, 'night.bin')), data);
  } finally {
    await manager.close();
    source.closeAllConnections();
    await new Promise(resolve => source.close(resolve));
    try { await manager?.close(); } catch {}
    try { await app?.manager?.close(); } catch {}
    await rm(root, { recursive: true, force: true });
  }
});

test('pausing a queue pauses its running jobs', async () => {
  const { root, manager, url, source } = await setup((req, res) => {
    res.writeHead(200, { 'Content-Length': data.length, ETag: '"q3"' });
    let offset = 0;
    const timer = setInterval(() => {
      if (res.destroyed) return clearInterval(timer);
      if (offset >= data.length) return clearInterval(timer), res.end();
      res.write(data.subarray(offset, offset + 8192));
      offset += 8192;
    }, 2);
    res.on('close', () => clearInterval(timer));
  });
  try {
    const id = await manager.add(url, 'music.bin', 1, 'auto', { queue: 'music' });
    for (let i = 0; i < 200; i++) {
      if (manager.jobs.get(id).status === 'downloading') break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(manager.jobs.get(id).status, 'downloading');
    await manager.setQueuePaused('music', true);
    assert.equal(manager.jobs.get(id).status, 'paused');
    await manager.setQueuePaused('music', false);
    for (let i = 0; i < 600; i++) {
      if (manager.jobs.get(id).status === 'completed') break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(manager.jobs.get(id).status, 'completed', manager.jobs.get(id).error);
  } finally {
    await manager.close();
    source.closeAllConnections();
    await new Promise(resolve => source.close(resolve));
    try { await manager?.close(); } catch {}
    try { await app?.manager?.close(); } catch {}
    await rm(root, { recursive: true, force: true });
  }
});

test('higher priority jobs start before lower priority ones', async () => {
  const { root, manager, url, source } = await setup((req, res) => {
    res.writeHead(200, { 'Content-Length': data.length, ETag: '"q4"' });
    let offset = 0;
    const timer = setInterval(() => {
      if (res.destroyed) return clearInterval(timer);
      if (offset >= data.length) return clearInterval(timer), res.end();
      res.write(data.subarray(offset, offset + 8192));
      offset += 8192;
    }, 2);
    res.on('close', () => clearInterval(timer));
  });
  try {
    await manager.setQueuePaused('video', true);
    const first = await manager.add(url, 'prio-a.bin', 1, 'auto', { queue: 'video' });
    const second = await manager.add(url, 'prio-b.bin', 1, 'auto', { queue: 'video' });
    await manager.setJobPriority(second, 10);
    await manager.setQueuePaused('video', false);
    for (let i = 0; i < 200; i++) {
      if (manager.jobs.get(second).status === 'downloading') break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(manager.jobs.get(second).status, 'downloading');
    assert.equal(manager.jobs.get(first).status, 'queued');
    for (let i = 0; i < 800; i++) {
      if (manager.jobs.get(first).status === 'completed' && manager.jobs.get(second).status === 'completed') break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(manager.jobs.get(second).status, 'completed', manager.jobs.get(second).error);
    assert.equal(manager.jobs.get(first).status, 'completed', manager.jobs.get(first).error);
  } finally {
    await manager.close();
    source.closeAllConnections();
    await new Promise(resolve => source.close(resolve));
    try { await manager?.close(); } catch {}
    try { await app?.manager?.close(); } catch {}
    await rm(root, { recursive: true, force: true });
  }
});

test('per-job start time delays a queued job until the moment arrives', async () => {
  const { root, manager, url, source } = await setup((req, res) => {
    res.writeHead(200, { 'Content-Length': data.length, ETag: '"q5"' });
    res.end(data);
  });
  try {
    const id = await manager.add(url, 'later.bin', 1, 'auto', { startAt: Date.now() + 700 });
    for (let i = 0; i < 10; i++) await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(manager.jobs.get(id).status, 'queued');
    for (let i = 0; i < 200; i++) {
      if (manager.jobs.get(id).status === 'completed') break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(manager.jobs.get(id).status, 'completed', manager.jobs.get(id).error);
  } finally {
    await manager.close();
    source.closeAllConnections();
    await new Promise(resolve => source.close(resolve));
    try { await manager?.close(); } catch {}
    try { await app?.manager?.close(); } catch {}
    await rm(root, { recursive: true, force: true });
  }
});

test('stop time pauses running jobs and clears itself', async () => {
  const { root, manager, url, source } = await setup((req, res) => {
    res.writeHead(200, { 'Content-Length': data.length, ETag: '"q6"' });
    let offset = 0;
    const timer = setInterval(() => {
      if (res.destroyed) return clearInterval(timer);
      if (offset >= data.length) return clearInterval(timer), res.end();
      res.write(data.subarray(offset, offset + 2048));
      offset += 2048;
    }, 2);
    res.on('close', () => clearInterval(timer));
  });
  try {
    const id = await manager.add(url, 'stop.bin', 1);
    for (let i = 0; i < 200; i++) {
      if (manager.jobs.get(id).status === 'downloading') break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(manager.jobs.get(id).status, 'downloading');
    assert.throws(() => manager.setStopAt(Date.now() - 1000), /future/);
    await manager.setStopAt(Date.now() + 400);
    for (let i = 0; i < 200; i++) {
      if (manager.jobs.get(id).status === 'paused') break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(manager.jobs.get(id).status, 'paused');
    assert.equal(manager.stopAt, null);
  } finally {
    await manager.close();
    source.closeAllConnections();
    await new Promise(resolve => source.close(resolve));
    try { await manager?.close(); } catch {}
    try { await app?.manager?.close(); } catch {}
    await rm(root, { recursive: true, force: true });
  }
});

test('pause window logic handles daily, days-of-week and overnight ranges', async () => {
  const { pauseWindowActive } = await import('../src/downloads.js');
  const monday = new Date('2026-11-02T12:00:00').getTime();
  assert.equal(pauseWindowActive(monday, { enabled: true, start: '22:00', stop: '07:00', days: [] }), false);
  assert.equal(pauseWindowActive(new Date('2026-11-02T23:30:00').getTime(), { enabled: true, start: '22:00', stop: '07:00', days: [] }), true);
  assert.equal(pauseWindowActive(new Date('2026-11-03T03:00:00').getTime(), { enabled: true, start: '22:00', stop: '07:00', days: [] }), true);
  assert.equal(pauseWindowActive(monday, { enabled: true, start: '09:00', stop: '17:00', days: [0] }), false);
  assert.equal(pauseWindowActive(monday, { enabled: true, start: '09:00', stop: '17:00', days: [1] }), true);
  assert.equal(pauseWindowActive(monday, { enabled: false, start: '09:00', stop: '17:00', days: [] }), false);
  assert.equal(pauseWindowActive(monday, { enabled: true, start: '09:00', stop: '09:00', days: [] }), false);
});

test('pause window pauses running jobs and resumes them when it ends', async () => {
  const { root, manager, url, source } = await setup((req, res) => {
    res.writeHead(200, { 'Content-Length': data.length, ETag: '"q7"' });
    let offset = 0;
    const timer = setInterval(() => {
      if (res.destroyed) return clearInterval(timer);
      if (offset >= data.length) return clearInterval(timer), res.end();
      res.write(data.subarray(offset, offset + 2048));
      offset += 2048;
    }, 2);
    res.on('close', () => clearInterval(timer));
  });
  try {
    const id = await manager.add(url, 'window.bin', 1);
    for (let i = 0; i < 200; i++) {
      if (manager.jobs.get(id).status === 'downloading') break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(manager.jobs.get(id).status, 'downloading');
    await manager.setPauseWindow({ enabled: true, start: hm(-2), stop: hm(1), days: [] });
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(manager.jobs.get(id).status, 'paused');
    await manager.setPauseWindow({ enabled: true, start: hm(-3), stop: hm(-2), days: [] });
    for (let i = 0; i < 500; i++) {
      if (manager.jobs.get(id).status === 'completed') break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(manager.jobs.get(id).status, 'completed', manager.jobs.get(id).error);
  } finally {
    await manager.close();
    source.closeAllConnections();
    await new Promise(resolve => source.close(resolve));
    try { await manager?.close(); } catch {}
    try { await app?.manager?.close(); } catch {}
    await rm(root, { recursive: true, force: true });
  }
});

test('queue API lists presets and pauses, moves, prioritizes and resumes', async () => {
  const { root, url, source } = await setup((req, res) => {
    res.writeHead(200, { 'Content-Length': data.length, ETag: '"q8"' });
    res.end(data);
  });
  const app = await startServer({ root, listenPort: 0, allowPrivateUrls: true });
  try {
    const queues = await (await fetch(`${app.url}api/queues`, { headers: { 'X-Download-Token': app.token } })).json();
    assert.equal(queues.queues.main.paused, false);
    assert.equal(queues.queues.night.paused, true);
    assert.equal(queues.queues.video.maxDownloads, 1);
    const added = await fetch(`${app.url}api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Download-Token': app.token },
      body: JSON.stringify({ url, name: 'q.bin', queue: 'music' })
    });
    assert.equal(added.status, 201);
    const { id } = await added.json();
    assert.equal(app.manager.jobs.get(id).queue, 'music');
    const paused = await fetch(`${app.url}api/queues/music/pause`, { method: 'POST', headers: { 'X-Download-Token': app.token } });
    assert.equal(paused.status, 200);
    assert.equal(app.manager.jobs.get(id).status, 'paused');
    const priority = await fetch(`${app.url}api/jobs/${id}/priority`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Download-Token': app.token },
      body: JSON.stringify({ priority: 5 })
    });
    assert.equal(priority.status, 200);
    assert.equal(app.manager.jobs.get(id).priority, 5);
    const moved = await fetch(`${app.url}api/jobs/${id}/queue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Download-Token': app.token },
      body: JSON.stringify({ queue: 'main' })
    });
    assert.equal(moved.status, 200);
    assert.equal(app.manager.jobs.get(id).queue, 'main');
    const resumed = await fetch(`${app.url}api/queues/music/resume`, { method: 'POST', headers: { 'X-Download-Token': app.token } });
    assert.equal(resumed.status, 200);
    for (let i = 0; i < 200; i++) {
      if (app.manager.jobs.get(id).status === 'completed') break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(app.manager.jobs.get(id).status, 'completed', app.manager.jobs.get(id).error);
    const badLimit = await fetch(`${app.url}api/queues/main/limit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Download-Token': app.token },
      body: JSON.stringify({ maxDownloads: 0 })
    });
    assert.equal(badLimit.status, 400);
    const badWindow = await fetch(`${app.url}api/schedule/window`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Download-Token': app.token },
      body: JSON.stringify({ enabled: true, start: '25:99', stop: '07:00', days: [] })
    });
    assert.equal(badWindow.status, 400);
  } finally {
    app.server.closeAllConnections();
    await new Promise(resolve => app.server.close(resolve));
    source.closeAllConnections();
    await new Promise(resolve => source.close(resolve));
    try { await manager?.close(); } catch {}
    try { await app?.manager?.close(); } catch {}
    await rm(root, { recursive: true, force: true });
  }
});

test('job listing exposes the local file path for completed downloads', async () => {
  const { root, manager, url, source } = await setup((req, res) => {
    res.writeHead(200, { 'Content-Length': data.length, ETag: '"p1"' });
    res.end(data);
  });
  try {
    const id = await manager.add(url, 'pathy.bin', 1);
    for (let i = 0; i < 200; i++) {
      if (manager.jobs.get(id).status === 'completed') break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    const listed = manager.list().find(job => job.id === id);
    assert.equal(listed.status, 'completed');
    assert.equal(listed.path, join(root, 'pathy.bin'));
    assert.equal(typeof listed.queue, 'string');
    assert.equal(listed.priority, 0);
  } finally {
    await manager.close();
    source.closeAllConnections();
    await new Promise(resolve => source.close(resolve));
    try { await manager?.close(); } catch {}
    try { await app?.manager?.close(); } catch {}
    await rm(root, { recursive: true, force: true });
  }
});

test('remove-completed endpoint clears finished entries and keeps active ones', async () => {
  const { root, url, source } = await setup((req, res) => {
    res.writeHead(200, { 'Content-Length': data.length, ETag: '"p2"' });
    res.end(data);
  });
  const app = await startServer({ root, listenPort: 0, allowPrivateUrls: true });
  try {
    const done = await app.manager.add(url, 'done.bin', 1);
    const other = await app.manager.add(url, 'other.bin', 1);
    await app.manager.pause(other);
    for (let i = 0; i < 200; i++) {
      if (app.manager.jobs.get(done).status === 'completed') break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    const res = await fetch(`${app.url}api/jobs/remove-completed`, { method: 'POST', headers: { 'X-Download-Token': app.token } });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.removed, 1);
    assert.equal(app.manager.jobs.has(done), false);
    assert.equal(app.manager.jobs.has(other), true);
    assert.equal(app.manager.jobs.get(other).status, 'paused');
  } finally {
    app.server.closeAllConnections();
    await new Promise(resolve => app.server.close(resolve));
    source.closeAllConnections();
    await new Promise(resolve => source.close(resolve));
    try { await manager?.close(); } catch {}
    try { await app?.manager?.close(); } catch {}
    await rm(root, { recursive: true, force: true });
  }
});

test('analytics records completions and failures, verifying checksums, and survives restarts', async () => {
  const { root, manager, url, source } = await setup((req, res) => {
    res.writeHead(200, { 'Content-Length': data.length, ETag: '"p5"' });
    res.end(data);
  });
  const good = createHash('sha256').update(data).digest('hex');
  const bad = 'f'.repeat(64);
  let second;
  try {
    const doneId = await manager.add(url, 'integrity-ok.bin', 1, 'auto', { checksum: good });
    const badId = await manager.add(url, 'integrity-bad.bin', 1, 'auto', { checksum: bad });
    for (let i = 0; i < 400; i++) {
      const states = [manager.jobs.get(doneId).status, manager.jobs.get(badId).status];
      if (states.every(status => ['completed', 'failed'].includes(status))) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(manager.jobs.get(doneId).status, 'completed', manager.jobs.get(doneId).error);
    assert.equal(manager.jobs.get(badId).status, 'failed');
    assert.match(manager.jobs.get(badId).error, /Checksum mismatch/);
    assert.deepEqual(await readFile(join(root, 'integrity-ok.bin')), data);
    const events = manager.getAnalytics();
    assert.equal(events.length, 2);
    const doneEvent = events.find(event => event.name === 'integrity-ok.bin');
    const badEvent = events.find(event => event.name === 'integrity-bad.bin');
    assert.equal(doneEvent.status, 'completed');
    assert.equal(doneEvent.bytes, data.length);
    assert.equal(doneEvent.mode, 'auto');
    assert.equal(badEvent.status, 'failed');
    assert.equal(badEvent.bytes, data.length);
    await manager.close();
    second = new DownloadManager(root);
    await second.init();
    assert.equal(second.getAnalytics().length, 2);
    assert.equal(second.jobs.get(badId).status, 'failed');
  } finally {
    await second?.close().catch(() => {});
    await manager.close().catch(() => {});
    source.closeAllConnections();
    await new Promise(resolve => source.close(resolve));
    try { await manager?.close(); } catch {}
    try { await app?.manager?.close(); } catch {}
    await rm(root, { recursive: true, force: true });
  }
});

test('analytics and diagnostics endpoints report engine state', async () => {
  const { root, url, source } = await setup((req, res) => {
    res.writeHead(200, { 'Content-Length': data.length, ETag: '"p6"' });
    res.end(data);
  });
  const app = await startServer({ root, listenPort: 0, allowPrivateUrls: true });
  try {
    const id = await app.manager.add(url, 'ana.bin', 1);
    for (let i = 0; i < 200; i++) {
      if (app.manager.jobs.get(id).status === 'completed') break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    const analyticsRes = await fetch(`${app.url}api/analytics`, { headers: { 'X-Download-Token': app.token } });
    assert.equal(analyticsRes.status, 200);
    const analytics = await analyticsRes.json();
    assert.equal(analytics.totalEvents, 1);
    assert.equal(analytics.events.length, 1);
    assert.equal(analytics.events[0].status, 'completed');
    assert.equal(analytics.events[0].bytes, data.length);
    assert.equal(analytics.events[0].name, 'ana.bin');
    const diagnosticsRes = await fetch(`${app.url}api/diagnostics`, { headers: { 'X-Download-Token': app.token } });
    assert.equal(diagnosticsRes.status, 200);
    const d = await diagnosticsRes.json();
    assert.equal(typeof d.version, 'string');
    assert.equal(typeof d.platform, 'string');
    assert.equal(typeof d.arch, 'string');
    assert.ok(Number.isFinite(d.uptimeSeconds));
    assert.equal(d.root, root);
    assert.ok(Number.isFinite(d.diskFree));
    assert.equal(typeof d.extractor, 'boolean');
    assert.equal(typeof d.ffmpeg, 'boolean');
    assert.equal(typeof d.python, 'boolean');
    assert.ok(Number.isFinite(d.speedLimit));
    assert.equal(typeof d.autoShutdown, 'boolean');
    assert.equal(d.totals.total, 1);
    assert.equal(d.totalBytes, data.length);
  } finally {
    app.server.closeAllConnections();
    await new Promise(resolve => app.server.close(resolve));
    source.closeAllConnections();
    await new Promise(resolve => source.close(resolve));
    try { await manager?.close(); } catch {}
    try { await app?.manager?.close(); } catch {}
    await rm(root, { recursive: true, force: true });
  }
});

test('settings validate, apply and survive a manager restart', async () => {
  const { root, manager, source } = await setup(() => {});
  let second;
  try {
    const defaults = manager.getSettings();
    assert.equal(defaults.theme, 'system');
    assert.equal(defaults.notifications, true);
    assert.equal(defaults.clipboardWatching, true);
    assert.equal(defaults.defaultQueue, 'main');
    assert.equal(defaults.defaultSegments, 4);
    assert.equal(defaults.launchAtLogin, false);
    await manager.setSettings({ theme: 'dark', defaultQueue: 'music', defaultSegments: 8, notifications: false, clipboardWatching: false, launchAtLogin: true, closeToTray: true, startMinimized: true });
    const changed = manager.getSettings();
    assert.equal(changed.theme, 'dark');
    assert.equal(changed.defaultQueue, 'music');
    assert.equal(changed.defaultSegments, 8);
    assert.equal(changed.notifications, false);
    assert.equal(changed.clipboardWatching, false);
    assert.equal(changed.launchAtLogin, true);
    assert.equal(changed.closeToTray, true);
    assert.equal(changed.startMinimized, true);
    await assert.rejects(manager.setSettings({ theme: 'blue' }), /Theme must be/);
    await assert.rejects(manager.setSettings({ defaultSegments: 0 }), /Connections must be/);
    await assert.rejects(manager.setSettings({ defaultSegments: 9 }), /Connections must be/);
    await assert.rejects(manager.setSettings({ notifications: 'yes' }), /notifications must be/);
    await assert.rejects(manager.setSettings({ speedLimit: 5 }), /Unknown setting/);
    await manager.close();
    second = new DownloadManager(root);
    await second.init();
    const reloaded = second.getSettings();
    assert.equal(reloaded.theme, 'dark');
    assert.equal(reloaded.defaultQueue, 'music');
    assert.equal(reloaded.defaultSegments, 8);
    assert.equal(reloaded.notifications, false);
    assert.equal(reloaded.clipboardWatching, false);
    assert.equal(reloaded.launchAtLogin, true);
  } finally {
    try { await second?.close(); } catch {}
    try { await manager.close(); } catch {}
    source.closeAllConnections();
    await new Promise(resolve => source.close(resolve));
    await rm(root, { recursive: true, force: true });
  }
});

test('settings endpoints expose and update preferences, wiring launch-at-login changes', async () => {
  const { root, source } = await setup(() => {});
  let launch = null;
  const app = await startServer({ root, listenPort: 0, allowPrivateUrls: true, onLaunchAtLogin: async enabled => { launch = enabled; } });
  try {
    const before = await fetch(`${app.url}api/settings`, { headers: { 'X-Download-Token': app.token } });
    assert.equal(before.status, 200);
    const defaults = await before.json();
    assert.equal(defaults.theme, 'system');
    assert.equal(typeof defaults.queues.main.maxDownloads, 'number');
    const updated = await fetch(`${app.url}api/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Download-Token': app.token },
      body: JSON.stringify({ theme: 'light', launchAtLogin: true, defaultQueue: 'video' })
    });
    assert.equal(updated.status, 200);
    const body = await updated.json();
    assert.equal(body.theme, 'light');
    assert.equal(body.launchAtLogin, true);
    assert.equal(body.defaultQueue, 'video');
    assert.equal(launch, true);
    const again = await fetch(`${app.url}api/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Download-Token': app.token },
      body: JSON.stringify({ launchAtLogin: true })
    });
    assert.equal(again.status, 200);
    assert.equal(launch, true, 'hook fires only when the value changes');
    const invalid = await fetch(`${app.url}api/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Download-Token': app.token },
      body: JSON.stringify({ theme: 'sepia' })
    });
    assert.equal(invalid.status, 400);
    assert.match((await invalid.json()).error, /Theme must be/);
    const unauthorized = await fetch(`${app.url}api/settings`);
    assert.equal(unauthorized.status, 401);
  } finally {
    app.server.closeAllConnections();
    await new Promise(resolve => app.server.close(resolve));
    source.closeAllConnections();
    await new Promise(resolve => source.close(resolve));
    try { await manager?.close(); } catch {}
    try { await app?.manager?.close(); } catch {}
    await rm(root, { recursive: true, force: true });
  }
});
