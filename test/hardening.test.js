import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isPrivateIp } from '../src/ftp.js';
import { DownloadManager } from '../src/downloads.js';
import { startServer } from '../src/server.js';
import { executeFetch } from '../src/transfer.js';

test('isPrivateIp blocks IPv4-mapped IPv6 hex, unspecified, loopback, and private ranges', () => {
  for (const addr of [
    '127.0.0.1',
    '10.0.0.1',
    '172.16.5.4',
    '192.168.1.10',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '::',
    '::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:a9fe:a9fe',
    '::ffff:c0a8:101',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    'ff02::1'
  ]) {
    assert.equal(isPrivateIp(addr), true, `Expected private/reserved: ${addr}`);
  }
  for (const addr of ['1.1.1.1', '8.8.8.8', '93.184.216.34', '2606:2800:220:1:248:1893:25c8:1946', '::ffff:5db8:d822']) {
    assert.equal(isPrivateIp(addr), false, `Expected public: ${addr}`);
  }
});

test('server blocks IPv4-mapped IPv6 hex SSRF URLs and returns 404 for unknown jobs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pidm-hardening-srv-'));
  const app = await startServer({ root, dataDir: root, listenPort: 0, allowPrivateUrls: false });
  try {
    const post = (path, body) => fetch(app.url + 'api/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Download-Token': app.token },
      body: JSON.stringify(body)
    });
    const ssrf1 = await post('jobs', { url: 'http://[::ffff:127.0.0.1]/secret' });
    assert.equal(ssrf1.status, 400);
    const ssrfRef = await post('jobs', { url: 'https://example.com/file.bin', referer: 'http://[::ffff:127.0.0.1]/' });
    assert.equal(ssrfRef.status, 400);
    const ssrfBatch = await post('jobs/batch', { items: [{ url: 'https://example.com/file.bin', referer: 'http://127.0.0.1/' }] });
    assert.equal(ssrfBatch.status, 400);
    const missing = await post('jobs/00000000-0000-0000-0000-000000000099/remove', {});
    assert.equal(missing.status, 404);
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('setSettings is atomic on invalid patches and hides proxy password from getSettings', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pidm-hardening-set-'));
  const manager = new DownloadManager(root, undefined, { dataDir: root });
  try {
    await manager.init();
    assert.equal(manager.theme, 'system');
    await assert.rejects(manager.setSettings({ theme: 'dark', unknownKey: 123 }), /Unknown setting/);
    assert.equal(manager.theme, 'system', 'failed patch must not partially mutate settings');

    await assert.rejects(manager.setSettings({ proxy: { enabled: true, host: '', port: 8080 } }), /proxy server address/i);

    await manager.setSettings({ proxy: { enabled: true, type: 'http', host: 'proxy.example', port: 8080, auth: true, username: 'alice', password: 'secret' } });
    const exposed = manager.getSettings();
    assert.equal(exposed.proxy.password, undefined);
    assert.equal(exposed.proxy.hasPassword, true);

    // Updating another proxy field without sending password preserves session password.
    await manager.setSettings({ proxy: { enabled: true, type: 'http', host: 'proxy.example', port: 8888, auth: true, username: 'alice' } });
    assert.equal(manager.proxy.password, 'secret');
    assert.equal(manager.proxy.port, 8888);
  } finally {
    await manager.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('resuming one paused queue does not resume jobs paused by another queue', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pidm-hardening-q-'));
  const manager = new DownloadManager(root, undefined, { dataDir: root });
  try {
    await manager.init();
    const mkJob = (id, queue) => ({
      id, url: `https://example.invalid/${id}.bin`, name: `${id}.bin`, mode: 'direct',
      status: 'queued', queue, priority: 0, createdAt: Date.now(), total: null, received: 0, parts: []
    });
    manager.jobs.set('job-main', mkJob('job-main', 'main'));
    manager.jobs.set('job-video', mkJob('job-video', 'video'));
    await manager.setQueuePaused('main', true);
    await manager.setQueuePaused('video', true);
    assert.equal(manager.jobs.get('job-main').status, 'paused');
    assert.equal(manager.jobs.get('job-video').status, 'paused');
    await manager.setQueuePaused('main', false);
    assert.notEqual(manager.jobs.get('job-main').status, 'paused');
    assert.equal(manager.jobs.get('job-video').status, 'paused');
  } finally {
    await manager.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('executeFetch follows redirects through an HTTP proxy and handles split SOCKS5 replies', async () => {
  const target = http.createServer((req, res) => {
    if (req.url === '/redir') {
      res.writeHead(302, { Location: '/final' });
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ok-via-proxy');
  });
  await new Promise(resolve => target.listen(0, '127.0.0.1', resolve));
  const targetPort = target.address().port;

  // Simple HTTP forwarding proxy
  const httpProxy = http.createServer((req, res) => {
    const parsed = new URL(req.url);
    const upstream = http.request({ host: parsed.hostname, port: parsed.port, path: parsed.pathname + parsed.search, method: req.method, headers: req.headers }, inc => {
      res.writeHead(inc.statusCode, inc.headers);
      inc.pipe(res);
    });
    req.pipe(upstream);
  });
  await new Promise(resolve => httpProxy.listen(0, '127.0.0.1', resolve));
  const proxyPort = httpProxy.address().port;

  // Minimal SOCKS5 server that sends greeting bytes split across two writes
  const socks = net.createServer(client => {
    let stage = 0;
    let buf = Buffer.alloc(0);
    client.on('data', chunk => {
      buf = Buffer.concat([buf, chunk]);
      if (stage === 0 && buf.length >= 3) {
        buf = buf.subarray(3);
        stage = 1;
        client.write(Buffer.from([0x05]));
        setTimeout(() => client.write(Buffer.from([0x00])), 15);
      } else if (stage === 1 && buf.length >= 5) {
        const len = buf[4];
        if (buf.length < 7 + len) return;
        const host = buf.subarray(5, 5 + len).toString('utf8');
        const port = buf.readUInt16BE(5 + len);
        stage = 2;
        const upstream = net.connect(port, host, () => {
          const reply = Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0]);
          client.write(reply.subarray(0, 3));
          setTimeout(() => {
            client.write(reply.subarray(3));
            client.pipe(upstream);
            upstream.pipe(client);
          }, 15);
        });
        upstream.on('error', () => client.destroy());
      }
    });
  });
  await new Promise(resolve => socks.listen(0, '127.0.0.1', resolve));
  const socksPort = socks.address().port;

  try {
    const httpRes = await executeFetch(
      `http://127.0.0.1:${targetPort}/redir`,
      {},
      { enabled: true, type: 'http', host: '127.0.0.1', port: proxyPort }
    );
    assert.equal(httpRes.status, 200);
    assert.equal(await httpRes.text(), 'ok-via-proxy');

    const socksRes = await executeFetch(
      `http://127.0.0.1:${targetPort}/redir`,
      {},
      { enabled: true, type: 'socks5', host: '127.0.0.1', port: socksPort }
    );
    assert.equal(socksRes.status, 200);
    assert.equal(await socksRes.text(), 'ok-via-proxy');
  } finally {
    target.closeAllConnections();
    httpProxy.closeAllConnections();
    socks.close();
    await new Promise(resolve => target.close(resolve));
    await new Promise(resolve => httpProxy.close(resolve));
  }
});
