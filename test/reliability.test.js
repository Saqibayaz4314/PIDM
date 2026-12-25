import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { DownloadManager } from '../src/downloads.js';

async function fixture(t, separate = false) {
  const root = await mkdtemp(join(tmpdir(), 'pidm-safety-'));
  const dataDir = separate ? join(root, 'profile') : root;
  const manager = new DownloadManager(root, undefined, { dataDir });
  t.after(async () => {
    await manager.close();
    await rm(root, { recursive: true, force: true });
  });
  return { root, dataDir, manager };
}

test('desktop keeps existing and legacy history separate across directory changes', async t => {
  const { root, dataDir, manager } = await fixture(t, true);
  await mkdir(dataDir);
  const legacy = join(root, 'downloads.json');
  await writeFile(legacy, '[{"id":"old","status":"paused"}]');
  await writeFile(join(dataDir, 'downloads.json'), '[]');
  await manager.init();
  assert.equal(manager.jobs.size, 0);
  assert.equal(JSON.parse(await readFile(legacy))[0].id, 'old');
  const target = join(root, 'custom');
  await mkdir(target);
  await writeFile(join(target, 'settings.json'), 'unrelated');
  await manager.setDownloadDir(target);
  assert.equal(manager.dataDir, dataDir);
  assert.equal(await readFile(join(target, 'settings.json'), 'utf8'), 'unrelated');
  await manager.setDownloadDir(null);
  assert.equal(manager.root, root);
});

test('failed replacement preserves original bytes and leaves no temporary output', async t => {
  const { root, manager } = await fixture(t);
  await manager.init();
  manager.overwriteMode = 'replace';
  const name = 'original.bin';
  await writeFile(join(root, name), 'keep');
  await assert.rejects(manager.publish({ name }, join(root, 'missing'), new AbortController().signal), { code: 'ENOENT' });
  assert.equal(await readFile(join(root, name), 'utf8'), 'keep');
  assert.equal((await readdir(root)).some(f => f.endsWith('.tmp')), false);
});

test('simultaneous pause and resume waits for the aborted run to settle', async t => {
  const { manager } = await fixture(t);
  await manager.init();
  let runs = 0;
  manager.run = async (job, signal) => {
    runs++;
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    await new Promise(resolve => setTimeout(resolve, 25));
    if (job.status !== 'paused') job.status = 'failed';
  };
  const id = await manager.add('https://example.invalid/a.bin');
  await Promise.all([manager.pause(id), manager.resume(id)]);
  assert.equal(runs, 2);
  assert.equal(manager.jobs.get(id).status, 'downloading');
});

test('resume counts synced bytes on the same volume and API exposes progress', async t => {
  const { manager } = await fixture(t);
  await manager.init();
  const job = { id: 'demo', name: 'demo.bin', ranges: true, storage: 'positioned-v1',
    total: 4096, parts: [{ start: 0, end: 4095, done: 3072 }] };
  manager.jobs.set(job.id, job);
  manager.freeSpace = async () => 64 * 1024 * 1024 + 1024;
  await assert.rejects(manager.checkSpace(job), /disk space/);
  await writeFile(manager.dataPath(job), Buffer.alloc(3072));
  await manager.checkSpace(job);
  assert.deepEqual(manager.list()[0].parts, job.parts);
});

test('parallel workers share one speed budget and pause cancels pending waits', async t => {
  const { manager } = await fixture(t);
  manager.speedLimit = 65536;
  const controller = new AbortController();
  const start = performance.now();
  await Promise.all(Array.from({ length: 4 }, () => manager.pace(8192, controller.signal)));
  assert.ok(performance.now() - start >= 450);
  const waiting = manager.pace(65536, controller.signal);
  controller.abort();
  await assert.rejects(waiting, { name: 'AbortError' });
});

test('offline interception falls back to the browser and immediate retry can succeed', async () => {
  let intercept, attempts = 0;
  const events = [];
  const noop = { addListener() {} };
  const chrome = {
    runtime: { onInstalled: noop, onMessage: noop },
    contextMenus: { onClicked: noop }, action: { onClicked: noop }, tabs: {},
    storage: { local: { async get(defaults) { return { ...defaults, autoDownload: true }; } } },
    downloads: {
      onDeterminingFilename: { addListener(fn) { intercept = fn; } },
      async cancel(id) { events.push('cancel ' + id); },
      async erase() { events.push('erase'); }
    }
  };
  const script = await readFile(new URL('../extension/background.js', import.meta.url), 'utf8');
  runInNewContext(script.replace("import { api } from './connection.js';", ''), {
    chrome, URL, console: { warn() {} },
    async api() { if (++attempts === 1) throw Error('offline'); return { id: 'accepted' }; }
  });
  const submit = id => new Promise(resolve => intercept({ id, url: 'https://example.org/a.zip' }, resolve));
  await submit(1);
  assert.deepEqual(events, []);
  await submit(2);
  assert.deepEqual(events, ['cancel 2', 'erase']);
});
