import net from 'node:net';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { runtimeResources } from './resources.js';

const defaultAria2 = runtimeResources().aria2;

/**
 * Return true if the string is a valid BitTorrent magnet URI.
 */
export function isMagnetUrl(url) {
  if (typeof url !== 'string' || !/^magnet:\?/i.test(url.trim())) return false;
  try {
    const parsed = new URL(url.trim());
    const xts = parsed.searchParams.getAll('xt');
    return xts.some(xt =>
      /^urn:btih:(?:[a-f0-9]{40}|[a-z2-7]{32})$/i.test(xt) ||
      /^urn:btmh:1220[a-f0-9]{64}$/i.test(xt)
    );
  } catch {
    return false;
  }
}

/**
 * Extract display name, infoHash, and trackers from a magnet URI.
 */
export function parseMagnetInfo(url) {
  if (!isMagnetUrl(url)) throw new Error('Invalid magnet link');
  const parsed = new URL(url.trim());
  const xts = parsed.searchParams.getAll('xt');
  let infoHash = null;
  for (const xt of xts) {
    const btih = /^urn:btih:([a-f0-9]{40}|[a-z2-7]{32})$/i.exec(xt);
    if (btih) { infoHash = btih[1].toLowerCase(); break; }
    const btmh = /^urn:btmh:1220([a-f0-9]{64})$/i.exec(xt);
    if (btmh) { infoHash = btmh[1].toLowerCase(); break; }
  }
  const dn = parsed.searchParams.get('dn');
  const trackers = parsed.searchParams.getAll('tr').filter(Boolean);
  return {
    infoHash,
    name: dn ? dn.trim() : `Torrent-${(infoHash || 'magnet').slice(0, 8)}`,
    trackers
  };
}

/**
 * Return true if the URL is a magnet URI or an HTTP(S) .torrent link.
 */
export function isTorrentUrl(url) {
  if (isMagnetUrl(url)) return true;
  if (typeof url !== 'string') return false;
  try {
    const parsed = new URL(url.trim());
    return ['http:', 'https:'].includes(parsed.protocol) && /\.torrent$/i.test(parsed.pathname);
  } catch {
    return false;
  }
}

export function torrentAvailable(command = defaultAria2) {
  return existsSync(command);
}

async function freeLoopbackPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(err => err ? reject(err) : resolve(port));
    });
  });
}

function normalizeStatus(raw) {
  const total = Number(raw.totalLength) || 0;
  const received = Number(raw.completedLength) || 0;
  const files = Array.isArray(raw.files) ? raw.files.map(file => ({
    index: Number(file.index),
    path: file.path || '',
    length: Number(file.length) || 0,
    completedLength: Number(file.completedLength) || 0,
    selected: file.selected === 'true' || file.selected === true
  })) : [];
  const isMetadata = !raw.bittorrent?.info && /^\[MEMORY\]\[METADATA\]/i.test(raw.files?.[0]?.path || '');
  return {
    gid: raw.gid,
    status: raw.status, // active | waiting | paused | error | complete | removed
    isMetadata,
    total: total > 0 ? total : null,
    received,
    downloadSpeed: Number(raw.downloadSpeed) || 0,
    uploadSpeed: Number(raw.uploadSpeed) || 0,
    seeders: Number(raw.numSeeders) || 0,
    connections: Number(raw.connections) || 0,
    infoHash: raw.infoHash || null,
    name: raw.bittorrent?.info?.name || null,
    dir: raw.dir || null,
    files,
    followedBy: Array.isArray(raw.followedBy) ? raw.followedBy : [],
    errorCode: raw.errorCode || null,
    errorMessage: raw.errorMessage || null
  };
}

/**
 * Manages a local loopback-only aria2c JSON-RPC daemon for BitTorrent and magnet transfers.
 */
export class TorrentEngine {
  constructor({ command = defaultAria2, stateDir, downloadDir, seedRatio = 0, downloadLimit = 0, uploadLimit = 0, rpcUrl = null, secret = null, localOnly = false } = {}) {
    this.command = command;
    this.localOnly = localOnly;
    this.stateDir = stateDir;
    this.downloadDir = downloadDir;
    this.seedRatio = Number.isFinite(Number(seedRatio)) && Number(seedRatio) >= 0 ? Number(seedRatio) : 0;
    this.downloadLimit = Number.isFinite(Number(downloadLimit)) && Number(downloadLimit) >= 0 ? Math.round(Number(downloadLimit)) : 0;
    this.uploadLimit = Number.isFinite(Number(uploadLimit)) && Number(uploadLimit) >= 0 ? Math.round(Number(uploadLimit)) : 0;
    this.rpcUrl = rpcUrl;
    this._externalRpc = Boolean(rpcUrl);
    this.secret = secret || randomBytes(24).toString('hex');
    this.child = null;
    this.starting = null;
    this.closing = false;
    this._id = 1;
  }

  async ensureStarted() {
    if (this.closing) throw new Error('PIDM is closing');
    if (this._externalRpc && this.rpcUrl) return;
    if (this.starting) return this.starting;
    if (this.child && this.child.exitCode === null && this.rpcUrl) return;

    this.starting = (async () => {
      if (!existsSync(this.command)) {
        throw new Error('Torrent support (aria2c) is not installed. Run npm run setup:aria2');
      }
      if (this.stateDir) await mkdir(this.stateDir, { recursive: true });
      if (this.downloadDir) await mkdir(this.downloadDir, { recursive: true });

      const port = await freeLoopbackPort();
      const args = [
        '--no-conf=true',
        '--enable-rpc=true',
        // 10 MiB of uploaded metainfo expands to 13.34 MiB in JSON.
        '--rpc-max-request-size=16M',
        '--rpc-save-upload-metadata=false',
        '--pause-metadata=true',
        '--rpc-listen-all=false',
        `--rpc-listen-port=${port}`,
        `--rpc-secret=${this.secret}`,
        '--file-allocation=none',
        ...(this.localOnly ? ['--enable-dht=false'] : ['--enable-dht=true', '--dht-entry-point=dht.transmissionbt.com:6881']),
        '--enable-peer-exchange=true',
        this.localOnly ? '--bt-enable-lpd=false' : '--bt-enable-lpd=true',
        '--bt-max-peers=80',
        '--disk-cache=64M',
        '--bt-request-peer-speed-limit=200K',
        '--bt-tracker-connect-timeout=10',
        '--bt-tracker-timeout=10',
        '--follow-torrent=true',
        '--bt-save-metadata=true',
        '--continue=true',
        '--allow-overwrite=true',
        '--auto-file-renaming=false',
        `--seed-ratio=${this.seedRatio > 0 ? this.seedRatio.toFixed(2) : '0.0'}`,
        ...(this.seedRatio <= 0 ? ['--seed-time=0'] : []),
        `--max-overall-download-limit=${this.downloadLimit}`,
        `--max-overall-upload-limit=${this.uploadLimit}`,
        '--quiet=true',
        '--check-integrity=true'
      ];
      if (this.downloadDir) args.push(`--dir=${this.downloadDir}`);
      if (this.stateDir) {
        args.push(`--dht-file-path=${join(this.stateDir, 'dht.dat')}`);
        args.push(`--dht-file-path6=${join(this.stateDir, 'dht6.dat')}`);
      }

      const child = spawn(this.command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      let stderr = '';
      let startupError;
      child.stdout.resume();
      child.once('error', error => { startupError = error; });
      child.stderr.on('data', chunk => {
        if (stderr.length < 4096) stderr += chunk.toString('utf8');
      });
      this.child = child;
      this.rpcUrl = `http://127.0.0.1:${port}/jsonrpc`;

      child.once('exit', () => {
        if (this.child === child) {
          this.child = null;
          this.rpcUrl = null;
        }
      });

      const deadline = Date.now() + 10000;
      while (Date.now() < deadline) {
        if (startupError) throw startupError;
        if (child.exitCode !== null || child.signalCode !== null) {
          throw new Error(`Torrent engine exited early (${child.exitCode})${stderr ? `: ${stderr.trim()}` : ''}`);
        }
        try {
          await this.rpc('aria2.getVersion');
          return;
        } catch {
          await new Promise(r => setTimeout(r, 100));
        }
      }
      throw new Error('Torrent engine failed to start RPC interface');
    })();

    try {
      await this.starting;
    } catch (error) {
      const failed = this.child;
      this.child = null;
      this.rpcUrl = null;
      if (failed?.pid && failed.exitCode === null && failed.signalCode === null) failed.kill();
      throw error;
    } finally {
      this.starting = null;
    }
  }

  async rpc(method, params = []) {
    if (!this.rpcUrl) throw new Error('Torrent engine is not running');
    const id = String(this._id++);
    const response = await fetch(this.rpcUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id,
        method,
        params: [`token:${this.secret}`, ...params]
      }),
      signal: AbortSignal.timeout(method === 'aria2.getVersion' ? 1500 : 30000)
    });
    const payload = await response.json();
    if (!response.ok || payload.error) {
      throw new Error(payload.error?.message?.trim() || `Torrent RPC failed (${response.status})`);
    }
    return payload.result;
  }

  async addUri(uri, { dir, selectFile, seedRatio, paused } = {}) {
    if (isMagnetUrl(uri) && !new URL(uri).searchParams.getAll('xt').some(xt => /^urn:btih:/i.test(xt))) {
      throw new Error('This engine requires a BitTorrent v1 or hybrid magnet. Choose a link containing btih.');
    }
    await this.ensureStarted();
    const options = {};
    if (dir) options.dir = dir;
    if (selectFile) options['select-file'] = selectFile;
    if (seedRatio !== undefined) {
      const ratio = Number(seedRatio);
      options['seed-ratio'] = ratio > 0 ? ratio.toFixed(2) : '0.0';
      if (ratio <= 0) options['seed-time'] = '0';
    }
    if (paused) options.pause = 'true';
    return this.rpc('aria2.addUri', [[uri], options]);
  }

  async addTorrent(base64Torrent, { dir, selectFile, seedRatio, paused } = {}) {
    await this.ensureStarted();
    const options = {};
    if (dir) options.dir = dir;
    if (selectFile) options['select-file'] = selectFile;
    if (seedRatio !== undefined) {
      const ratio = Number(seedRatio);
      options['seed-ratio'] = ratio > 0 ? ratio.toFixed(2) : '0.0';
      if (ratio <= 0) options['seed-time'] = '0';
    }
    if (paused) options.pause = 'true';
    return this.rpc('aria2.addTorrent', [base64Torrent, [], options]);
  }

  async status(gid) {
    await this.ensureStarted();
    const raw = await this.rpc('aria2.tellStatus', [
      gid,
      ['gid', 'status', 'totalLength', 'completedLength', 'downloadSpeed', 'uploadSpeed', 'numSeeders', 'connections', 'infoHash', 'bittorrent', 'dir', 'files', 'followedBy', 'errorCode', 'errorMessage']
    ]);
    return normalizeStatus(raw);
  }

  async pause(gid) {
    if (!this.rpcUrl) return;
    await this.rpc('aria2.forcePause', [gid]).catch(() => {});
  }

  async resume(gid) {
    await this.ensureStarted();
    await this.rpc('aria2.unpause', [gid]);
  }

  async remove(gid) {
    if (!this.rpcUrl) return;
    await this.rpc('aria2.forceRemove', [gid]).catch(() => {});
    await this.rpc('aria2.removeDownloadResult', [gid]).catch(() => {});
  }

  async changeOption(gid, options) {
    if (!this.rpcUrl) return;
    await this.rpc('aria2.changeOption', [gid, options]);
  }

  async setGlobalLimits({ downloadLimit, uploadLimit, seedRatio } = {}) {
    if (downloadLimit !== undefined) this.downloadLimit = Math.max(0, Math.round(Number(downloadLimit) || 0));
    if (uploadLimit !== undefined) this.uploadLimit = Math.max(0, Math.round(Number(uploadLimit) || 0));
    if (seedRatio !== undefined) this.seedRatio = Math.max(0, Number(seedRatio) || 0);
    if (!this.rpcUrl) return;
    await this.rpc('aria2.changeGlobalOption', [{
      'max-overall-download-limit': String(this.downloadLimit),
      'max-overall-upload-limit': String(this.uploadLimit)
    }]).catch(() => {});
  }

  async shutdown() {
    this.closing = true;
    if (this.starting) await this.starting.catch(() => {});
    if (this.rpcUrl && !this._externalRpc) {
      await this.rpc('aria2.forceShutdown').catch(() => {});
    }
    const child = this.child;
    if (child && child.exitCode === null) {
      await new Promise(resolve => {
        const timer = setTimeout(() => {
          if (process.platform === 'win32' && child.exitCode === null) {
            const killer = spawn(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'), ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' });
            killer.once('close', resolve);
            killer.once('error', () => { child.kill(); resolve(); });
          } else {
            child.kill();
            resolve();
          }
        }, 2500);
        child.once('exit', () => { clearTimeout(timer); resolve(); });
      });
    }
    this.child = null;
    this.rpcUrl = null;
  }
}
