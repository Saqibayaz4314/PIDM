import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { probeFtp, downloadFtp, parseFtpUrl, resolveFtpHost } from '../src/ftp.js';
import { DownloadManager } from '../src/downloads.js';
import { startServer } from '../src/server.js';

function startMockFtpServer(files, { expectedUser = 'anonymous', expectedPass = null, supportRest = true } = {}) {
  const dataServers = new Set();
  const server = net.createServer(control => {
    control.on('error', () => {});
    let buffer = '';
    let user = null;
    let authed = false;
    let offset = 0;
    let dataServer = null;
    let dataSocketPromise = null;

    const write = line => control.write(line + '\r\n');
    write('220-Welcome to Mock FTP');
    write('220 Ready');

    control.on('data', chunk => {
      buffer += chunk.toString('utf8');
      for (;;) {
        const nl = buffer.indexOf('\n');
        if (nl === -1) break;
        const line = buffer.slice(0, nl).replace(/\r$/, '');
        buffer = buffer.slice(nl + 1);
        const space = line.indexOf(' ');
        const cmd = (space === -1 ? line : line.slice(0, space)).toUpperCase();
        const arg = space === -1 ? '' : line.slice(space + 1);

        if (cmd === 'USER') {
          user = arg;
          write('331 Password required');
        } else if (cmd === 'PASS') {
          if (user === expectedUser && (expectedPass === null || arg === expectedPass)) {
            authed = true;
            write('230 Login OK');
          } else {
            write('530 Login incorrect');
          }
        } else if (!authed) {
          write('530 Not logged in');
        } else if (cmd === 'TYPE') {
          write('200 Type set to I');
        } else if (cmd === 'EPSV') {
          dataServer = net.createServer();
          dataServers.add(dataServer);
          dataSocketPromise = new Promise(resolve => dataServer.once('connection', resolve));
          dataServer.listen(0, '127.0.0.1', () => {
            const port = dataServer.address().port;
            write(`229 Entering Extended Passive Mode (|||${port}|)`);
          });
        } else if (cmd === 'SIZE') {
          const entry = files[arg];
          if (!entry) write('550 File not found');
          else write(`213 ${entry.length}`);
        } else if (cmd === 'MDTM') {
          if (!files[arg]) write('550 File not found');
          else write('213 20261031120000');
        } else if (cmd === 'REST') {
          if (!supportRest) write('502 Command not implemented');
          else {
            offset = Number(arg) || 0;
            write(`350 Restarting at ${offset}`);
          }
        } else if (cmd === 'RETR') {
          const entry = files[arg];
          if (!entry) {
            write('550 File not found');
            dataServer?.close();
          } else {
            write('150 Opening binary mode data connection');
            Promise.resolve(dataSocketPromise).then(sock => {
              sock.on('error', () => {});
              const slice = entry.subarray(offset);
              offset = 0;
              sock.end(slice, () => {
                dataServer?.close();
                dataServers.delete(dataServer);
                write('226 Transfer complete');
              });
            });
          }
        } else if (cmd === 'QUIT') {
          write('221 Goodbye');
          control.end();
        } else {
          write('502 Unknown command');
        }
      }
    });

    control.on('close', () => {
      dataServer?.close();
    });
  });

  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        port: server.address().port,
        close: () => new Promise(done => {
          for (const ds of dataServers) ds.close();
          server.close(() => done());
        })
      });
    });
  });
}

test('parseFtpUrl validates protocol and extracts credentials/path', () => {
  const parsed = parseFtpUrl('ftps://alice:secret@files.example.com:2121/dir/game%20pack.iso');
  assert.equal(parsed.protocol, 'ftps:');
  assert.equal(parsed.hostname, 'files.example.com');
  assert.equal(parsed.port, 2121);
  assert.equal(parsed.username, 'alice');
  assert.equal(parsed.password, 'secret');
  assert.equal(parsed.remotePath, '/dir/game pack.iso');
  assert.equal(parsed.filename, 'game pack.iso');
  assert.equal(parsed.explicitTls, true);
  assert.throws(() => parseFtpUrl('http://example.com/a.zip'), /Only FTP and FTPS/);
  assert.throws(() => parseFtpUrl('ftp://example.com/folder/'), /not a directory/);
});

test('resolveFtpHost blocks private IPs by default and allows when flag is set', async () => {
  await assert.rejects(() => resolveFtpHost('127.0.0.1', false), /not publicly reachable/);
  const ok = await resolveFtpHost('127.0.0.1', true);
  assert.equal(ok.address, '127.0.0.1');
});

test('probeFtp and downloadFtp support full transfer and REST resume', async () => {
  const payload = Buffer.from('0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'.repeat(200));
  const srv = await startMockFtpServer(
    { '/releases/sample.bin': payload },
    { expectedUser: 'user1', expectedPass: 'pass1' }
  );
  try {
    const url = `ftp://user1:pass1@127.0.0.1:${srv.port}/releases/sample.bin`;
    const info = await probeFtp(url, { allowPrivateUrls: true });
    assert.equal(info.total, payload.length);
    assert.equal(info.ranges, true);
    assert.equal(info.filename, 'sample.bin');
    assert.ok(info.lastModified);

    const split = 1000;
    const chunks = [];
    await downloadFtp(url, {
      offset: split,
      allowPrivateUrls: true,
      onData: async chunk => { chunks.push(Buffer.from(chunk)); }
    });
    const received = Buffer.concat(chunks);
    assert.equal(received.length, payload.length - split);
    assert.equal(
      createHash('sha256').update(received).digest('hex'),
      createHash('sha256').update(payload.subarray(split)).digest('hex')
    );
  } finally {
    await srv.close();
  }
});

test('DownloadManager downloads and verifies FTP jobs via server API', async () => {
  const payload = Buffer.from('PIDM-FTP-TEST-PAYLOAD-'.repeat(500));
  const checksum = createHash('sha256').update(payload).digest('hex');
  const srv = await startMockFtpServer({ '/pub/game-patch.zip': payload });
  const root = await mkdtemp(join(tmpdir(), 'pidm-ftp-mgr-'));
  const app = await startServer({ root, dataDir: root, listenPort: 0, allowPrivateUrls: true });
  try {
    const url = `ftp://127.0.0.1:${srv.port}/pub/game-patch.zip`;
    const probeRes = await fetch(`${app.url}api/probe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Download-Token': app.token },
      body: JSON.stringify({ url })
    });
    assert.equal(probeRes.status, 200);
    const probeData = await probeRes.json();
    assert.equal(probeData.total, payload.length);
    assert.equal(probeData.name, 'game-patch.zip');
    assert.equal(probeData.protocol, 'ftp:');

    const addRes = await fetch(`${app.url}api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Download-Token': app.token },
      body: JSON.stringify({ url, checksum })
    });
    assert.equal(addRes.status, 201);
    const { id } = await addRes.json();

    let job;
    for (let i = 0; i < 50; i++) {
      const jobs = await (await fetch(`${app.url}api/jobs`, { headers: { 'X-Download-Token': app.token } })).json();
      job = jobs.find(j => j.id === id);
      if (job?.status === 'completed' || job?.status === 'failed') break;
      await new Promise(r => setTimeout(r, 50));
    }
    assert.equal(job?.status, 'completed', job?.error);
    const saved = await readFile(join(root, 'game-patch.zip'));
    assert.equal(createHash('sha256').update(saved).digest('hex'), checksum);
  } finally {
    await app.close();
    await srv.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('server rejects private FTP URLs when allowPrivateUrls is false', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pidm-ftp-ssrf-'));
  const app = await startServer({ root, dataDir: root, listenPort: 0, allowPrivateUrls: false });
  try {
    const res = await fetch(`${app.url}api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Download-Token': app.token },
      body: JSON.stringify({ url: 'ftp://127.0.0.1:21/secret.bin' })
    });
    assert.equal(res.status, 400);
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});
