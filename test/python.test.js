import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DownloadManager } from '../src/downloads.js';

const execute = promisify(execFile);
const python = process.platform === 'win32' ? 'python' : 'python3';
const script = join(process.cwd(), 'tools', 'pidm_downloader.py');

const data = Buffer.alloc(4 * 1024 * 1024);
for (let i = 0; i < data.length; i++) data[i] = i % 251;

async function setup(handler) {
  const root = await mkdtemp(join(tmpdir(), 'pidm-python-'));
  const source = createServer(handler);
  await new Promise(resolve => source.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + source.address().port + '/file.bin';
  return { root, source, url };
}

async function pythonDownload(url, output, connections = 4) {
  await execute(python, [script, url, output, String(connections)], { windowsHide: true });
}

test('python downloader reconstructs exact bytes with multiple connections', async () => {
  const { root, source, url } = await setup((req, res) => {
    const m = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range || '');
    const start = m ? Number(m[1]) : 0;
    const end = m ? Number(m[2]) : data.length - 1;
    const body = data.subarray(start, end + 1);
    res.writeHead(m ? 206 : 200, {
      'Content-Length': body.length, 'Content-Type': 'application/octet-stream',
      ETag: '"py-v1"', ...(m ? { 'Content-Range': `bytes ${start}-${end}/${data.length}` } : {}),
    });
    res.end(body);
  });
  try {
    const output = join(root, 'out.bin');
    await pythonDownload(url, output, 4);
    assert.deepEqual(await readFile(output), data);
    assert.equal((await stat(output)).size, data.length);
  } finally {
    source.closeAllConnections();
    await new Promise(resolve => source.close(resolve));
    await rm(root, { recursive: true, force: true });
  }
});

test('python downloader resumes from existing partial staging', async () => {
  const { root, source, url } = await setup((req, res) => {
    const m = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range || '');
    const start = m ? Number(m[1]) : 0;
    const end = m ? Number(m[2]) : data.length - 1;
    const body = data.subarray(start, end + 1);
    res.writeHead(m ? 206 : 200, {
      'Content-Length': body.length, 'Content-Type': 'application/octet-stream',
      ETag: '"py-v2"', ...(m ? { 'Content-Range': `bytes ${start}-${end}/${data.length}` } : {}),
    });
    res.end(body);
  });
  try {
    const output = join(root, 'resume.bin');
    // Write a partial staging file to simulate resume
    const fs = await import('node:fs/promises');
    const staging = output + '.pidm-part';
    await fs.writeFile(staging, data.subarray(0, 1024));
    await pythonDownload(url, output, 2);
    assert.deepEqual(await readFile(output), data);
  } finally {
    source.closeAllConnections();
    await new Promise(resolve => source.close(resolve));
    await rm(root, { recursive: true, force: true });
  }
});

test('DownloadManager invokes the Python booster with the real Python script', async () => {
  const { root, source, url } = await setup((req, res) => {
    const m = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range || '');
    const start = m ? Number(m[1]) : 0;
    const end = m ? Number(m[2]) : data.length - 1;
    const body = data.subarray(start, end + 1);
    res.writeHead(m ? 206 : 200, { 'Content-Length': body.length, ETag: '"py-manager"', ...(m ? { 'Content-Range': `bytes ${start}-${end}/${data.length}` } : {}) });
    res.end(body);
  });
  try {
    const manager = new DownloadManager(root, undefined, { pythonEnabled: true });
    await manager.init();
    const id = await manager.add(url, 'manager-python.bin', 4, 'direct', {}, true);
    for (let i = 0; i < 200; i++) {
      if (manager.jobs.get(id).status !== 'downloading' && manager.jobs.get(id).status !== 'queued') break;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.equal(manager.jobs.get(id).status, 'completed', manager.jobs.get(id).error);
    assert.deepEqual(await readFile(join(root, 'manager-python.bin')), data);
  } finally {
    source.closeAllConnections();
    await new Promise(resolve => source.close(resolve));
    await rm(root, { recursive: true, force: true });
  }
});

test('Python booster defaults off and stays off after settings reset', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pidm-pydefault-'));
  try {
    const manager = new DownloadManager(root);
    assert.equal(manager.pythonEnabled, false, 'booster must be opt-in (Python is not required for the installed app)');
    await manager.init();
    await manager.resetSettings();
    assert.equal(manager.pythonEnabled, false, 'resetSettings must not silently enable the booster');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
