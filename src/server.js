import { createServer } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { lookup } from 'node:dns/promises';
import { DownloadManager } from './downloads.js';
import { inspectMedia, ffmpegAvailable } from './media.js';
import { probeFtp, isPrivateIp } from './ftp.js';
import { isMagnetUrl, parseMagnetInfo, torrentAvailable } from './torrent.js';
import { runtimeResources } from './resources.js';
import { Updater } from './updater.js';

const directory = fileURLToPath(new URL('../web/', import.meta.url));
const port = 17341;
// Pinned to the public key shipped in PIDM's extension manifest.
export const browserOrigin = 'chrome-extension://gdidlebocdbpeoecpociegenlcalfgif';
const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const updater = new Updater({ currentVersion: version });

function sameToken(expected, provided) {
  if (typeof provided !== 'string') return false;
  const left = Buffer.from(expected);
  const right = Buffer.from(provided);
  return left.length === right.length && timingSafeEqual(left, right);
}

async function readBody(request, maxBytes = 64 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) throw Object.assign(new Error('Request too large'), { statusCode: 413 });
    chunks.push(chunk);
  }
  try { return size ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}; }
  catch { throw Object.assign(new Error('Invalid JSON request'), { statusCode: 400 }); }
}

function send(response, status, value, headers = {}) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': browserOrigin,
    'Vary': 'Origin',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    ...headers
  });
  response.end(JSON.stringify(value));
}

function invalid(message) {
  const error = new Error(message);
  error.statusCode = 400;
  return error;
}

function rateLimit() {
  const hits = new Map();
  const windowMs = 60000;
  // Measured legitimate baseline: the desktop UI polls jobs+stats every second,
  // the clipboard every couple of seconds and queues periodically (~160/min), and a
  // busy user adds settings saves, probes and queue/grabber calls on top (~100/min
  // in a heavy minute). 600/min keeps that well clear of the limit while still
  // bounding runaway clients at 10 requests/second.
  const max = 600;
  return (ip) => {
    const now = Date.now();
    if (hits.size > 100) {
      for (const [key, value] of hits) if (now > value.reset) hits.delete(key);
    }
    const entry = hits.get(ip) || { count: 0, reset: now + windowMs };
    if (now > entry.reset) { entry.count = 0; entry.reset = now + windowMs; hits.set(ip, entry); }
    entry.count++;
    hits.set(ip, entry);
    return entry.count > max;
  };
}

const isRateLimited = rateLimit();

function clientIp(request) {
  return request.socket?.remoteAddress || 'unknown';
}

async function pythonAvailable() {
  try {
    const { execFile } = await import('node:child_process');
    await new Promise((resolve, reject) => {
      execFile(process.platform === 'win32' ? 'python' : 'python3', ['--version'], { timeout: 5000, windowsHide: true }, err => err ? reject(err) : resolve());
    });
    await readFile(PYTHON_DOWNLOADER_PATH, 'utf8');
    return true;
  } catch { return false; }
}

const PYTHON_DOWNLOADER_PATH = runtimeResources().pythonDownloader;

async function isAllowedUrl(urlString, allowPrivateUrls = false) {
  if (isMagnetUrl(urlString)) return true;
  try {
    const url = new URL(urlString);
    if (!['http:', 'https:', 'ftp:', 'ftps:'].includes(url.protocol)) return false;
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (allowPrivateUrls) return true;
    if (host.endsWith('.internal') || host.endsWith('.local')) return false;
    const addresses = isIP(host) ? [{ address: host }] : await lookup(host, { all: true, verbatim: true });
    if (!addresses.length || addresses.some(entry => isPrivateIp(entry.address))) return false;
    return true;
  } catch { return false; }
}

async function fetchAllowed(urlString, options = {}, allowPrivateUrls = false, maxRedirects = 8) {
  let current = new URL(urlString);
  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (!(await isAllowedUrl(current.href, allowPrivateUrls))) {
      throw Object.assign(new Error('URL is not publicly reachable'), { statusCode: 400 });
    }
    const response = await fetch(current.href, { ...options, redirect: 'manual' });
    const location = response.headers.get('location');
    if (![301, 302, 303, 307, 308].includes(response.status) || !location) return response;
    await response.body?.cancel().catch(() => {});
    current = new URL(location, current);
  }
  throw new Error('Too many redirects');
}

function isAllowedHostHeader(hostHeader, boundHost, boundPort) {
  if (!hostHeader) return true;
  const lower = String(hostHeader).toLowerCase();
  const allowed = new Set([
    `${boundHost.toLowerCase()}:${boundPort}`,
    `127.0.0.1:${boundPort}`,
    `localhost:${boundPort}`,
    `[::1]:${boundPort}`
  ]);
  return allowed.has(lower);
}

function contentDispositionFilename(value) {
  if (!value) return null;
  const star = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/i.exec(value);
  if (star) {
    try { return decodeURIComponent(star[1].trim().replace(/^"|"$/g, '')); } catch {}
  }
  const plain = /filename\s*=\s*"?([^";]+)"?/i.exec(value);
  return plain ? plain[1].trim() : null;
}

const GRAB_EXTENSIONS = {
  image: new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'bmp', 'ico', 'avif']),
  document: new Set(['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'csv', 'rtf', 'odt']),
  video: new Set(['mp4', 'webm', 'mkv', 'mov', 'avi', 'flv', 'm4v']),
  audio: new Set(['mp3', 'wav', 'aac', 'flac', 'ogg', 'wma', 'm4a']),
  archive: new Set(['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz', 'iso']),
  other: new Set(['exe', 'msi', 'dmg', 'pkg', 'apk', 'json', 'xml'])
};
const GRAB_PAGE_EXTENSIONS = /\.(?:exe|msi|dmg|pkg|apk|json|xml|css|js|zip|rar|7z|tar|gz|bz2|xz|iso|mp4|webm|mkv|mov|avi|flv|m4v|mp3|wav|aac|flac|ogg|wma|m4a|jpe?g|png|gif|webp|svg|bmp|ico|avif|pdf|docx?|xlsx?|pptx?|txt|csv|rtf|odt)$/i;
function grabType(pathname) {
  const ext = pathname.split('.').pop().split(/[?#]/)[0].toLowerCase();
  for (const [type, extensions] of Object.entries(GRAB_EXTENSIONS)) if (extensions.has(ext)) return type;
  return 'other';
}
async function crawlSite(startUrl, depth, wanted, allowPrivateUrls = false) {
  const origin = new URL(startUrl).origin;
  const pages = new Set([startUrl]);
  const resources = new Map();
  const queue = [{ url: startUrl, level: 0 }];
  const pageCap = 25;
  const resourceCap = 500;
  while (queue.length && pages.size <= pageCap && resources.size < resourceCap) {
    const { url, level } = queue.shift();
    let text = null;
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15000);
      try {
        const response = await fetchAllowed(url, { signal: controller.signal, headers: { 'Accept-Encoding': 'identity' } }, allowPrivateUrls);
        if (response.ok && (response.headers.get('content-type') || '').includes('text/html')) {
          const buffer = await response.arrayBuffer();
          if (buffer.byteLength <= 2 * 1024 * 1024) text = Buffer.from(buffer).toString('utf8');
        } else {
          await response.body?.cancel().catch(() => {});
        }
      } finally { clearTimeout(timeout); }
    } catch { continue; }
    if (text === null) continue;
    for (const match of text.matchAll(/(?:href|src)\s*=\s*["']([^"']+)["']/gi)) {
      if (resources.size >= resourceCap) break;
      let target;
      try { target = new URL(match[1], url); } catch { continue; }
      if (target.origin !== origin) continue;
      target.hash = '';
      const href = target.href;
      const type = grabType(target.pathname);
      if (wanted.has(type) && !resources.has(href)) {
        resources.set(href, { url: href, name: decodeURIComponent(target.pathname.split('/').pop() || 'download'), type });
      } else if (type === 'other' && level < depth && !pages.has(href) && !GRAB_PAGE_EXTENSIONS.test(target.pathname)) {
        pages.add(href);
        queue.push({ url: href, level: level + 1 });
      }
    }
  }
  return { base: origin, pages: pages.size, resources: [...resources.values()] };
}

export async function startServer({ root, dataDir, host = '127.0.0.1', listenPort = port, onChange, onOpenExtension, onOpenManager, onReveal, onOpenFile, onAutoShutdown, onLaunchAtLogin, allowPrivateUrls = false } = {}) {
  const manager = new DownloadManager(root, onChange, { dataDir, onAutoShutdown, allowPrivateUrls, isUrlAllowed: candidate => isAllowedUrl(candidate, allowPrivateUrls) });
  const inspections = new Map();
  let clipboardCandidate = null;
  await manager.init();
  const tokenPath = join(manager.dataDir || manager.root, '.api-token');
  let token = await readFile(tokenPath, 'utf8').catch(() => null);
  if (!token) {
    token = randomBytes(32).toString('hex');
    await writeFile(tokenPath, token, { flag: 'wx', mode: 0o600 }).catch(async error => {
      if (error.code !== 'EEXIST') throw error;
      token = await readFile(tokenPath, 'utf8');
    });
  }
  let boundPort = listenPort;
  const server = createServer(async (request, response) => {
    try {
      const ip = clientIp(request);
      if (isRateLimited(ip)) {
        response.writeHead(429, { 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': browserOrigin }); response.end(JSON.stringify({ error: 'Too many requests' })); return;
      }
      const pathname = new URL(request.url, `http://${host}`).pathname;
      if (pathname === '/api/browser/connect') {
        if (request.headers.origin !== browserOrigin || request.headers.host !== `${host}:${boundPort}`) {
          response.writeHead(403, { 'Cache-Control': 'no-store' }); response.end(); return;
        }
        const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': browserOrigin, 'Vary': 'Origin' };
        if (request.method === 'OPTIONS') {
          response.writeHead(204, { ...headers, 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Methods': 'POST' }); response.end(); return;
        }
        if (request.method !== 'POST') { response.writeHead(405, headers); response.end(); return; }
        response.writeHead(200, headers); response.end(JSON.stringify({ token })); return;
      }
      if (request.method === 'OPTIONS' && pathname.startsWith('/api/')) {
        response.writeHead(204, { 'Access-Control-Allow-Origin': browserOrigin, 'Access-Control-Allow-Headers': 'Content-Type, X-Download-Token', 'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS', 'Vary': 'Origin' });
        response.end();
        return;
      }
      if (pathname.startsWith('/api/')) {
        if (!isAllowedHostHeader(request.headers.host, host, boundPort)) return send(response, 403, { error: 'Forbidden host' });
        if (!sameToken(token, request.headers['x-download-token'])) return send(response, 401, { error: 'Pairing token required' });
        if (request.method === 'POST' && pathname === '/api/browser/extension') {
          if (!onOpenExtension) throw new Error('Open the extension folder from the desktop app.');
          await onOpenExtension();
          return send(response, 200, { ok: true });
        }
        if (request.method === 'POST' && pathname === '/api/browser/open-manager') {
          await onOpenManager?.();
          return send(response, 200, { ok: true, url: `http://${host}:${boundPort}/` });
        }
        if (request.method === 'POST' && pathname === '/api/media/formats') {
          const { url, mediaUrl, userAgent, referer, origin } = await readBody(request);
          if (!(await isAllowedUrl(url, allowPrivateUrls)) || (mediaUrl && !(await isAllowedUrl(mediaUrl, allowPrivateUrls))) || (referer && !(await isAllowedUrl(referer, allowPrivateUrls))) || (origin && !(await isAllowedUrl(origin, allowPrivateUrls)))) return send(response, 400, { error: 'URL is not publicly reachable' });
          const controller = new AbortController();
          const cancel = () => controller.abort();
          const timeout = setTimeout(cancel, 45000);
          response.once('close', cancel);
          const inspecting = inspectMedia(url, { mediaUrl, userAgent, referer, origin, isUrlAllowed: candidate => isAllowedUrl(candidate, allowPrivateUrls), signal: controller.signal });
          inspections.set(controller, inspecting);
          try {
            const formats = await inspecting;
            return send(response, 200, formats);
          } catch (error) {
            if (!error.statusCode && error.name !== 'AbortError') error.statusCode = 422;
            throw error;
          } finally {
            clearTimeout(timeout);
            inspections.delete(controller);
            response.removeListener('close', cancel);
          }
        }
        if (request.method === 'GET' && pathname === '/api/jobs') return send(response, 200, manager.list());
        if (request.method === 'GET' && pathname === '/api/stats') return send(response, 200, manager.stats());
        if (request.method === 'POST' && pathname === '/api/probe') {
          const { url } = await readBody(request);
          if (!(await isAllowedUrl(url, allowPrivateUrls))) return send(response, 400, { error: 'URL is not publicly reachable' });
          if (isMagnetUrl(url)) {
            const info = parseMagnetInfo(url);
            return send(response, 200, { total: null, name: info.name, contentType: 'application/x-bittorrent', finalUrl: url, protocol: 'magnet:', infoHash: info.infoHash, trackers: info.trackers.length });
          }
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), 15000);
          try {
            if (/^ftps?:/i.test(url)) {
              const info = await probeFtp(url, { signal: controller.signal, allowPrivateUrls });
              return send(response, 200, { total: info.total, name: info.filename, contentType: null, finalUrl: info.finalUrl, protocol: info.protocol });
            }
            const info = await fetchAllowed(url, { signal: controller.signal, headers: { Range: 'bytes=0-0', 'Accept-Encoding': 'identity' } }, allowPrivateUrls);
            const contentType = (info.headers.get('content-type') || '').split(';')[0].trim().toLowerCase() || null;
            if (contentType === 'text/html' || /mpegurl|dash\+xml/i.test(contentType || '')) {
              await info.body?.cancel().catch(() => {});
              return send(response, 200, { webpage: true, contentType });
            }
            const range = info.status === 206 ? /^bytes 0-0\/(\d+)$/.exec(info.headers.get('content-range') || '') : null;
            const total = range ? Number(range[1]) : Number(info.headers.get('content-length'));
            const name = contentDispositionFilename(info.headers.get('content-disposition'));
            await info.body?.cancel().catch(() => {});
            return send(response, 200, { total: Number.isSafeInteger(total) && total > 0 ? total : null, name, contentType, finalUrl: info.url });
          } catch {
            return send(response, 200, { total: null, name: null, contentType: null, finalUrl: null });
          } finally { clearTimeout(timeout); }
        }
        if (request.method === 'POST' && pathname === '/api/grabber') {
          const { url, depth, types } = await readBody(request);
          if (!(await isAllowedUrl(url, allowPrivateUrls))) return send(response, 400, { error: 'URL is not publicly reachable' });
          const levels = Math.min(2, Math.max(0, Number.isInteger(depth) ? depth : 0));
          const wanted = new Set(Array.isArray(types) && types.length ? types.filter(type => typeof type === 'string') : Object.keys(GRAB_EXTENSIONS));
          return send(response, 200, await crawlSite(url, levels, wanted, allowPrivateUrls));
        }
        if (request.method === 'GET' && pathname === '/api/scheduler') {
          return send(response, 200, { tasks: manager.listTasks() });
        }
        if (request.method === 'POST' && pathname === '/api/scheduler') {
          const { task } = await readBody(request);
          try { return send(response, 200, { tasks: await manager.setTask(task) }); }
          catch (error) { throw invalid(error.message); }
        }
        const taskDelete = /^\/api\/scheduler\/([a-f0-9-]+)\/delete$/.exec(pathname);
        if (request.method === 'POST' && taskDelete) {
          return send(response, 200, { tasks: await manager.removeTask(taskDelete[1]) });
        }
        if (request.method === 'POST' && pathname === '/api/queues/create') {
          const { name, maxDownloads, paused } = await readBody(request);
          try { await manager.addQueue(name, { maxDownloads, paused }); }
          catch (error) { throw invalid(error.message); }
          return send(response, 201, { queues: manager.queues });
        }
        const queueDelete = /^\/api\/queues\/([^/]+)\/delete$/.exec(pathname);
        if (request.method === 'POST' && queueDelete) {
          try { await manager.removeQueue(decodeURIComponent(queueDelete[1])); }
          catch (error) { throw invalid(error.message); }
          return send(response, 200, { queues: manager.queues });
        }
        if (request.method === 'POST' && pathname === '/api/jobs/batch') {
          const { items, segments, mode, userAgent, referer, origin } = await readBody(request);
          if (!Array.isArray(items) || items.length < 1 || items.length > 200) throw invalid('Batch must contain 1-200 items');
          for (const item of items) {
            if (!item || typeof item.url !== 'string') throw invalid('Each batch item needs a URL');
            if (item.segments !== undefined && (!Number.isInteger(item.segments) || item.segments < 1 || item.segments > 8)) throw invalid('Connections must be 1-8');
            if (!(await isAllowedUrl(item.url, allowPrivateUrls))) return send(response, 400, { error: `URL is not publicly reachable: ${item.url}` });
            if (item.mediaUrl && !(await isAllowedUrl(item.mediaUrl, allowPrivateUrls))) return send(response, 400, { error: 'URL is not publicly reachable' });
            if (item.referer && !(await isAllowedUrl(item.referer, allowPrivateUrls))) return send(response, 400, { error: 'URL is not publicly reachable' });
            if (item.origin && !(await isAllowedUrl(item.origin, allowPrivateUrls))) return send(response, 400, { error: 'URL is not publicly reachable' });
          }
          const ids = [];
          for (const item of items) {
            ids.push(await manager.add(item.url, item.name, item.segments ?? segments, item.mode ?? mode ?? 'auto', { mediaUrl: item.mediaUrl, userAgent: item.userAgent ?? userAgent, quality: item.quality, referer: item.referer ?? referer, origin: item.origin ?? origin, checksum: item.checksum, category: item.category, queue: item.queue, paused: item.paused }));
          }
          return send(response, 201, { ids });
        }
        if (request.method === 'POST' && pathname === '/api/jobs/torrent') {
          const { torrentBase64, name, segments, queue, priority, startAt, paused, category, selectFile } = await readBody(request, 15 * 1024 * 1024);
          if (typeof torrentBase64 !== 'string' || !torrentBase64.trim()) throw invalid('Torrent file data is required');
          let id;
          try {
            id = await manager.add(null, name, segments, 'torrent', { torrentBase64: torrentBase64.trim(), queue, priority, startAt, paused, category, selectFile });
          } catch (err) {
            if (err.statusCode) throw err;
            throw invalid(err.message);
          }
          return send(response, 201, { id });
        }
        const torrentFilesRoute = /^\/api\/jobs\/([a-f0-9-]+)\/files$/.exec(pathname);
        if (request.method === 'POST' && torrentFilesRoute) {
          const { selectFile } = await readBody(request);
          try { await manager.setTorrentFiles(torrentFilesRoute[1], selectFile); }
          catch (error) { throw invalid(error.message); }
          return send(response, 200, { ok: true });
        }
        if (request.method === 'POST' && pathname === '/api/jobs') {
          const { url, name, segments, mode, mediaUrl, userAgent, quality, usePython, referer, origin, checksum, queue, priority, startAt, paused, category, selectFile, hls } = await readBody(request);
          if (!(await isAllowedUrl(url, allowPrivateUrls)) || (mediaUrl && !(await isAllowedUrl(mediaUrl, allowPrivateUrls))) || (referer && !(await isAllowedUrl(referer, allowPrivateUrls))) || (origin && !(await isAllowedUrl(origin, allowPrivateUrls)))) return send(response, 400, { error: 'URL is not publicly reachable' });
          let id;
          try {
            id = await manager.add(url, name, segments, mode, { mediaUrl, userAgent, quality, referer, origin, hls, checksum, queue, priority, startAt, paused, category, selectFile }, Boolean(usePython));
          } catch (err) {
            if (err.statusCode) throw err;
            throw invalid(err.message);
          }
          return send(response, 201, { id });
        }
        if (request.method === 'GET' && pathname === '/api/categories') {
          return send(response, 200, { builtin: ['documents', 'music', 'videos', 'programs', 'archives', 'images', 'other'], custom: manager.categories });
        }
        if (request.method === 'POST' && pathname === '/api/categories') {
          const { name } = await readBody(request);
          try { await manager.addCategory(name); }
          catch (error) { throw invalid(error.message); }
          return send(response, 201, { categories: manager.categories });
        }
        const categoryRoute = /^\/api\/categories\/([^/]+)$/.exec(pathname);
        if (categoryRoute) {
          const name = decodeURIComponent(categoryRoute[1]);
          if (request.method === 'POST') {
            const { name: newName } = await readBody(request);
            try { await manager.renameCategory(name, newName); }
            catch (error) { throw invalid(error.message); }
            return send(response, 200, { categories: manager.categories });
          }
          if (request.method === 'DELETE') {
            try { await manager.removeCategory(name); }
            catch (error) { throw invalid(error.message); }
            return send(response, 200, { categories: manager.categories });
          }
        }
        const categoryMove = /^\/api\/jobs\/([a-f0-9-]+)\/category$/.exec(pathname);
        if (request.method === 'POST' && categoryMove) {
          const { category } = await readBody(request);
          try { await manager.setJobCategory(categoryMove[1], category); }
          catch (error) { throw invalid(error.message); }
          return send(response, 200, { ok: true });
        }
        if (request.method === 'POST' && pathname === '/api/analytics/clear') {
          await manager.clearAnalytics();
          return send(response, 200, { ok: true });
        }
        if (request.method === 'GET' && pathname === '/api/python/status') {
          return send(response, 200, { available: await pythonAvailable() });
        }
        if (request.method === 'GET' && pathname === '/api/analytics') {
          const events = manager.getAnalytics();
          return send(response, 200, { events: events.slice(-1000), totalEvents: events.length });
        }
        if (request.method === 'GET' && pathname === '/api/diagnostics') {
          const stats = manager.stats();
          return send(response, 200, {
            version, platform: process.platform, arch: process.arch,
            uptimeSeconds: Math.floor(process.uptime()),
            root: manager.root,
            diskFree: await manager.freeSpace(),
            extractor: existsSync(runtimeResources().extractor),
            ffmpeg: ffmpegAvailable(),
            aria2: torrentAvailable(),
            python: await pythonAvailable(),
            speedLimit: manager.speedLimit,
            autoShutdown: manager.autoShutdown,
            totals: { ...stats.totals, total: Object.values(stats.totals).reduce((sum, count) => sum + count, 0), active: stats.totals.downloading + stats.totals.queued },
            successRate: stats.successRate,
            averageSpeed: stats.averageSpeed,
            peakSpeed: stats.peakSpeed,
            totalBytes: stats.totalBytes
          });
        }
        if (request.method === 'GET' && pathname === '/api/settings') {
          return send(response, 200, manager.getSettings());
        }
        if (request.method === 'POST' && pathname === '/api/settings') {
          const patch = await readBody(request);
          const before = manager.launchAtLogin;
          let settings;
          try { settings = patch && patch.reset === true ? await manager.resetSettings() : await manager.setSettings(patch); }
          catch (error) { throw invalid(error.message); }
          if (settings.launchAtLogin !== before) await onLaunchAtLogin?.(settings.launchAtLogin);
          return send(response, 200, settings);
        }
        if (request.method === 'GET' && pathname === '/api/updater/check') {
          const result = await updater.check();
          return send(response, 200, result);
        }
        if (request.method === 'POST' && pathname === '/api/speed-limit') {
          const { limit } = await readBody(request);
          await manager.setSpeedLimit(limit);
          return send(response, 200, { ok: true, limit: manager.speedLimit });
        }
        if (request.method === 'POST' && pathname === '/api/schedule') {
          const { at } = await readBody(request);
          await manager.setSchedule(at);
          return send(response, 200, { ok: true, scheduleAt: manager.scheduleAt });
        }
        if (request.method === 'POST' && pathname === '/api/schedule/stop') {
          const { at } = await readBody(request);
          await manager.setStopAt(at);
          return send(response, 200, { ok: true, stopAt: manager.stopAt });
        }
        if (request.method === 'POST' && pathname === '/api/schedule/window') {
          const { enabled, start, stop, days } = await readBody(request);
          try { await manager.setPauseWindow({ enabled, start, stop, days }); }
          catch (error) { throw invalid(error.message); }
          return send(response, 200, { ok: true, autoPause: manager.autoPause });
        }
        if (request.method === 'GET' && pathname === '/api/queues') {
          const counts = {};
          for (const job of manager.jobs.values()) {
            const queue = job.queue ?? 'main';
            counts[queue] = counts[queue] || {};
            counts[queue][job.status] = (counts[queue][job.status] || 0) + 1;
          }
          return send(response, 200, {
            queues: Object.fromEntries(Object.entries(manager.queues).map(([name, settings]) => [name, { ...settings, counts: counts[name] || {} }])),
            scheduleAt: manager.scheduleAt, stopAt: manager.stopAt, autoPause: manager.autoPause
          });
        }
        const queueAction = /^\/api\/queues\/([^/]+)\/(pause|resume|limit|settings)$/.exec(pathname);
        if (request.method === 'POST' && queueAction) {
          const name = decodeURIComponent(queueAction[1]);
          if (queueAction[2] === 'pause' || queueAction[2] === 'resume') {
            await manager.setQueuePaused(name, queueAction[2] === 'pause');
          } else if (queueAction[2] === 'limit') {
            const { maxDownloads } = await readBody(request);
            try { await manager.setQueueLimit(name, maxDownloads); }
            catch (error) { throw invalid(error.message); }
          } else if (queueAction[2] === 'settings') {
            const patch = await readBody(request);
            try { await manager.setQueueSettings(name, patch); }
            catch (error) { throw invalid(error.message); }
          }
          return send(response, 200, { ok: true, queue: manager.queueSettings(name) });
        }
        const priorityMatch = /^\/api\/jobs\/([a-f0-9-]+)\/priority$/.exec(pathname);
        if (request.method === 'POST' && priorityMatch) {
          const { priority } = await readBody(request);
          await manager.setJobPriority(priorityMatch[1], priority);
          return send(response, 200, { ok: true });
        }
        const queueMove = /^\/api\/jobs\/([a-f0-9-]+)\/queue$/.exec(pathname);
        if (request.method === 'POST' && queueMove) {
          const { queue } = await readBody(request);
          await manager.setJobQueue(queueMove[1], queue);
          return send(response, 200, { ok: true });
        }
        if (request.method === 'POST' && pathname === '/api/auto-shutdown') {
          const { enabled } = await readBody(request);
          await manager.setAutoShutdown(enabled);
          return send(response, 200, { ok: true, autoShutdown: manager.autoShutdown });
        }
        const reveal = /^\/api\/jobs\/([a-f0-9-]+)\/reveal$/.exec(pathname);
        if (request.method === 'POST' && reveal) {
          const job = manager.jobs.get(reveal[1]);
          if (!job) return send(response, 404, { error: 'Download not found' });
          if (job.status !== 'completed') return send(response, 400, { error: 'Wait for the download to finish first' });
          if (!onReveal) throw new Error('Show in folder works in the desktop app');
          await onReveal(job.savedPath ?? join(manager.root, job.name));
          return send(response, 200, { ok: true });
        }
        const open = /^\/api\/jobs\/([a-f0-9-]+)\/open$/.exec(pathname);
        if (request.method === 'POST' && open) {
          const job = manager.jobs.get(open[1]);
          if (!job) return send(response, 404, { error: 'Download not found' });
          if (job.status !== 'completed') return send(response, 400, { error: 'Wait for the download to finish first' });
          if (!onOpenFile) throw new Error('Open file works in the desktop app');
          await onOpenFile(job.savedPath ?? join(manager.root, job.name));
          return send(response, 200, { ok: true });
        }
        if (request.method === 'POST' && (pathname === '/api/jobs/pause-all' || pathname === '/api/jobs/resume-all')) {
          const action = pathname === '/api/jobs/pause-all' ? 'pause' : 'resume';
          await Promise.all([...manager.jobs.keys()].map(id => manager[action](id).catch(() => {})));
          return send(response, 200, { ok: true });
        }
        if (request.method === 'POST' && pathname === '/api/jobs/remove-completed') {
          const ids = [...manager.jobs.values()].filter(job => job.status === 'completed').map(job => job.id);
          await Promise.all(ids.map(id => manager.remove(id).catch(() => {})));
          return send(response, 200, { ok: true, removed: ids.length });
        }
        if (request.method === 'GET' && pathname === '/api/clipboard') {
          return send(response, 200, clipboardCandidate || { url: null });
        }
        if (request.method === 'POST' && pathname === '/api/clipboard/clear') {
          const { url } = await readBody(request).catch(() => ({}));
          if (clipboardCandidate && (!url || clipboardCandidate.url === url)) clipboardCandidate = null;
          return send(response, 200, { ok: true });
        }
        const match = /^\/api\/jobs\/([a-f0-9-]+)\/(pause|resume|remove)$/.exec(pathname);
        if (request.method === 'POST' && match) {
          await manager[match[2]](match[1]);
          return send(response, 200, { ok: true });
        }
        return send(response, 404, { error: 'Not found' });
      }
      if (request.method !== 'GET') return send(response, 405, { error: 'Method not allowed' });
      if (pathname === '/') {
        const html = (await readFile(join(directory, 'index.html'), 'utf8')).replace('__TOKEN__', token).replace('__VERSION__', version);
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; object-src 'none'" });
        response.end(html);
        return;
      }
      const assets = new Map([
        ['/app.js', ['app.js', 'text/javascript']], ['/theme.js', ['theme.js', 'text/javascript']],
        ['/style.css', ['style.css', 'text/css']], ['/icons.svg', ['icons.svg', 'image/svg+xml']],
        ['/logo.svg', ['../assets/pidm.svg', 'image/svg+xml']]
      ]);
      if (assets.has(pathname)) {
        const [file, type] = assets.get(pathname);
        response.writeHead(200, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store' });
        response.end(await readFile(join(directory, file)));
        return;
      }
      send(response, 404, { error: 'Not found' });
    } catch (error) {
      const status = error.statusCode || 500;
      if (status >= 500) console.error('PIDM API error:', error);
      send(response, status, { error: status >= 500 ? 'Internal server error' : error.message });
    }
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(listenPort, host, resolve));
  boundPort = server.address().port;
  const close = async () => {
    const stopping = manager.close();
    for (const controller of inspections.keys()) controller.abort(new Error('PIDM is closing'));
    server.closeAllConnections();
    const [stopped] = await Promise.allSettled([stopping, ...inspections.values()]);
    if (stopped.status === 'rejected') throw stopped.reason;
    if (server.listening) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  };
  return {
    server, manager, token, close, url: `http://${host}:${server.address().port}/`,
    setClipboardCandidate(url) {
      clipboardCandidate = typeof url === 'string' && (/^(?:https?|ftps?):\/\//i.test(url) || isMagnetUrl(url)) ? { url, at: Date.now() } : null;
    },
    get clipboardCandidate() { return clipboardCandidate; }
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { url } = await startServer({ allowPrivateUrls: process.env.PIDM_ALLOW_PRIVATE_URLS === '1' });
  process.stdout.write(`Personal Downloader: ${url}\n`);
}
