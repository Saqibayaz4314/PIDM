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

test('python downloader repairs gaps and reuses only verified segments', async () => {
  const starts = [];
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
    // A later worker completed first, leaving an invalid prefix.
    const fs = await import('node:fs/promises');
    const staging = output + '.pidm-part';
    const { createHash } = await import('node:crypto');
    const hash = bytes => createHash('sha256').update(bytes).digest('hex');
    const half = data.length / 2;
    await fs.writeFile(staging, Buffer.concat([Buffer.alloc(half), data.subarray(half)]));
    await fs.writeFile(staging + '.json', JSON.stringify({
      identity: [hash(url), data.length, '"py-v2"', null],
      parts: { ['0-' + (half - 1)]: hash(data.subarray(0, half)),
        [half + '-' + (data.length - 1)]: hash(data.subarray(half)) }
    }));
    source.on('request', req => starts.push(req.headers.range));
    await pythonDownload(url, output, 2);
    assert.deepEqual(starts, ['bytes=0-0', 'bytes=0-' + (half - 1)]);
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
  const manager = new DownloadManager(root, undefined, { pythonEnabled: true });
  try {
    await manager.init();
    const id = await manager.add(url, 'manager-python.bin', 4, 'direct', {}, true);
    for (let i = 0; i < 200; i++) {
      if (manager.jobs.get(id).status !== 'downloading' && manager.jobs.get(id).status !== 'queued') break;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.equal(manager.jobs.get(id).status, 'completed', manager.jobs.get(id).error);
    assert.deepEqual(await readFile(join(root, 'manager-python.bin')), data);
  } finally {
    await manager.close();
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

test('python downloader single-stream reports cumulative progress', async () => {
  const payload = Buffer.alloc(600 * 1024, 42);
  const { root, source, url } = await setup((req, res) => {
    res.writeHead(200, { 'Content-Length': payload.length, 'Content-Type': 'application/octet-stream' });
    res.end(payload);
  });
  try {
    const output = join(root, 'single.bin');
    const result = await execute(python, [script, url, output, '2'], { windowsHide: true });
    const matches = [...result.stderr.matchAll(/Progress:\s*([\d,]+)\s*\/\s*([\d,]+)/g)];
    assert.ok(matches.length >= 1, 'expected progress output');
    const values = matches.map(m => Number(m[1].replace(/,/g, '')));
    assert.equal(values.at(-1), payload.length, 'final progress must equal full file size');
    assert.deepEqual(await readFile(output), payload);
  } finally {
    source.closeAllConnections();
    await new Promise(resolve => source.close(resolve));
    await rm(root, { recursive: true, force: true });
  }
});
