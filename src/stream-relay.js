import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { qualityChoices } from './media.js';

function cleanUpstreamHeaders({ referer, origin, userAgent, range }) {
  return {
    'Accept': '*/*',
    'Sec-Fetch-Mode': 'cors',
    ...(referer ? { 'Referer': referer } : {}),
    ...(origin ? { 'Origin': origin } : {}),
    ...(userAgent ? { 'User-Agent': userAgent } : {}),
    ...(range ? { 'Range': range } : {})
  };
}

function hintFilename(targetUrl, fallback = 'stream.ts') {
  try {
    const base = new URL(targetUrl).pathname.split('/').pop() || '';
    const clean = base.replace(/[^a-z0-9._-]/gi, '');
    if (/\.(?:m3u8|mpd|ts|m4s|mp4|webm|aac|key|vtt)$/i.test(clean)) return clean.slice(-48);
  } catch {}
  return fallback;
}

export function parseHlsQualities(m3u8Text) {
  const formats = [];
  const lines = String(m3u8Text || '').split(/\r?\n/);
  for (const line of lines) {
    if (!line.startsWith('#EXT-X-STREAM-INF:')) continue;
    const resMatch = /\bRESOLUTION=(\d+)x(\d+)\b/i.exec(line);
    const codecsMatch = /\bCODECS="([^"]+)"/i.exec(line);
    const height = resMatch ? Number(resMatch[2]) : null;
    if (Number.isSafeInteger(height) && height > 0) {
      formats.push({
        height,
        vcodec: codecsMatch?.[1]?.split(',')[0] || 'h264',
        acodec: codecsMatch?.[1]?.includes(',') ? codecsMatch[1].split(',')[1] : 'aac',
        has_drm: false
      });
    }
  }
  if (!formats.length && /#EXTM3U/i.test(m3u8Text)) {
    formats.push({ vcodec: 'h264', acodec: 'aac', has_drm: false });
  }
  return qualityChoices(formats);
}

export function rewriteM3u8Manifest(text, baseUrl, makeProxyUrl) {
  const lines = String(text || '').split(/\r?\n/);
  return lines.map(line => {
    const trimmed = line.trim();
    if (!trimmed) return line;
    if (trimmed.startsWith('#')) {
      const uriFallback = /^#EXT-X-MAP\b/i.test(trimmed) ? 'init.mp4' : 'chunk.key';
      return line.replace(/\bURI=(["'])([^"']+)\1/gi, (full, quote, rawUri) => {
        try {
          const resolved = new URL(rawUri, baseUrl);
          if (!['http:', 'https:'].includes(resolved.protocol)) return full;
          return `URI=${quote}${makeProxyUrl(resolved.href, uriFallback)}${quote}`;
        } catch {
          return full;
        }
      });
    }
    try {
      const resolved = new URL(trimmed, baseUrl);
      if (!['http:', 'https:'].includes(resolved.protocol)) return line;
      const hint = /\.m3u8(?:$|[?#])/i.test(resolved.href) ? 'playlist.m3u8' : 'seg.ts';
      return makeProxyUrl(resolved.href, hint);
    } catch {
      return line;
    }
  }).join('\n');
}

export async function inspectHlsStream(url, { referer, origin, userAgent, signal, isUrlAllowed, mergingAvailable = false } = {}) {
  const parsed = new URL(url);
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('Stream URL must use HTTP or HTTPS');
  if (isUrlAllowed && !(await isUrlAllowed(parsed.href).catch(() => false))) {
    throw new Error('URL is not publicly reachable');
  }
  const response = await fetch(parsed.href, {
    redirect: 'follow',
    signal,
    headers: cleanUpstreamHeaders({ referer, origin, userAgent })
  });
  if (isUrlAllowed && response.url && !(await isUrlAllowed(response.url).catch(() => false))) {
    await response.body?.cancel().catch(() => {});
    throw new Error('URL is not publicly reachable');
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    const error = new Error(`HTTP Error ${response.status}`);
    error.statusCode = response.status;
    throw error;
  }
  const buffer = await response.arrayBuffer();
  if (buffer.byteLength > 4 * 1024 * 1024) throw new Error('Stream manifest exceeded 4 MiB');
  const text = Buffer.from(buffer).toString('utf8');
  if (!text.trimStart().startsWith('#EXTM3U')) {
    throw new Error('Stream response is not a valid HLS playlist');
  }
  return {
    title: null,
    qualities: parseHlsQualities(text),
    mergingAvailable
  };
}

export function parseVariantUrls(m3u8Text, baseUrl) {
  const variants = [];
  const lines = String(m3u8Text || '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line.startsWith('#EXT-X-STREAM-INF:')) continue;
    const resMatch = /\bRESOLUTION=(\d+)x(\d+)\b/i.exec(line);
    const height = resMatch ? Number(resMatch[2]) : null;
    for (let j = i + 1; j < lines.length; j++) {
      const next = lines[j].trim();
      if (!next) continue;
      if (next.startsWith('#')) break;
      try {
        variants.push({ height, url: new URL(next, baseUrl).href });
      } catch {}
      break;
    }
  }
  return variants;
}

export function extractManifestResourceUrls(m3u8Text, baseUrl) {
  const urls = [];
  const lines = String(m3u8Text || '').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('#')) {
      for (const m of line.matchAll(/\bURI=(["'])([^"']+)\1/gi)) {
        try {
          const resolved = new URL(m[2], baseUrl);
          if (['http:', 'https:'].includes(resolved.protocol)) urls.push(resolved.href);
        } catch {}
      }
      continue;
    }
    try {
      const resolved = new URL(trimmed, baseUrl);
      if (['http:', 'https:'].includes(resolved.protocol)) urls.push(resolved.href);
    } catch {}
  }
  return urls;
}

export async function startStreamRelay({ referer, origin, userAgent, isUrlAllowed, refreshStream } = {}) {
  const secret = randomBytes(24).toString('hex');
  const prefix = `/s/${secret}/`;
  const activeSockets = new Set();
  const tokenMap = new Map();
  let currentRef = referer;
  let currentOrigin = origin;
  let cooldownUntil = 0;
  let lastRefreshAt = 0;
  let refreshPromise = null;

  const indexManifestUrls = (m3u8Text, baseUrl) => {
    for (const fullUrl of extractManifestResourceUrls(m3u8Text, baseUrl)) {
      try {
        const pathname = new URL(fullUrl).pathname;
        tokenMap.set(pathname, fullUrl);
        if (tokenMap.size > 10000) tokenMap.delete(tokenMap.keys().next().value);
      } catch {}
    }
  };

  const tryRefreshTokens = async (failedUrl, signal) => {
    if (typeof refreshStream !== 'function') return null;
    if (!refreshPromise) {
      if (Date.now() - lastRefreshAt < 15000) return null;
      refreshPromise = (async () => {
        try {
          const refreshed = await refreshStream({ signal });
          if (!refreshed?.mediaUrl) return;
          if (refreshed.referer) currentRef = refreshed.referer;
          if (refreshed.origin) currentOrigin = refreshed.origin;
          const headers = cleanUpstreamHeaders({ referer: currentRef, origin: currentOrigin, userAgent });
          const masterRes = await fetch(refreshed.mediaUrl, { redirect: 'follow', signal, headers });
          if (!masterRes.ok) { await masterRes.body?.cancel().catch(() => {}); return; }
          const masterText = await masterRes.text();
          const masterBase = masterRes.url || refreshed.mediaUrl;
          indexManifestUrls(masterText, masterBase);
          const variants = parseVariantUrls(masterText, masterBase);
          for (const variant of variants.slice(0, 4)) {
            if (isUrlAllowed && !(await isUrlAllowed(variant.url).catch(() => false))) continue;
            const vRes = await fetch(variant.url, { redirect: 'follow', signal, headers });
            if (!vRes.ok) { await vRes.body?.cancel().catch(() => {}); continue; }
            const vText = await vRes.text();
            indexManifestUrls(vText, vRes.url || variant.url);
          }
          lastRefreshAt = Date.now();
        } finally {
          refreshPromise = null;
        }
      })();
    }
    await refreshPromise.catch(() => {});
    try {
      const latest = tokenMap.get(new URL(failedUrl).pathname);
      return latest && latest !== failedUrl ? latest : null;
    } catch {
      return null;
    }
  };

  const sleepAbort = (ms, signal) => new Promise(resolve => {
    if (ms <= 0 || signal?.aborted) { resolve(); return; }
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(timer); resolve(); };
    signal?.addEventListener('abort', onAbort, { once: true });
  });

  const retryDelayMs = (response, attempt) => {
    const raw = response?.headers?.get('retry-after');
    if (raw) {
      const secs = Number(raw);
      if (Number.isFinite(secs) && secs >= 0) return Math.min(30000, Math.max(500, Math.round(secs * 1000)));
      const dateMs = Date.parse(raw);
      if (Number.isFinite(dateMs)) return Math.min(30000, Math.max(500, dateMs - Date.now()));
    }
    return Math.min(12000, 1200 * (2 ** attempt));
  };

  const server = createServer(async (req, res) => {
    try {
      const parsedReq = new URL(req.url || '/', 'http://127.0.0.1');
      if (!parsedReq.pathname.startsWith(prefix)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      const encoded = parsedReq.searchParams.get('u');
      if (!encoded) {
        res.writeHead(400);
        res.end('Missing URL');
        return;
      }
      let targetUrl;
      try {
        targetUrl = Buffer.from(encoded, 'base64url').toString('utf8');
        const check = new URL(targetUrl);
        if (!['http:', 'https:'].includes(check.protocol)) throw new Error('Invalid scheme');
      } catch {
        res.writeHead(400);
        res.end('Invalid URL');
        return;
      }
      try {
        const cachedFresh = tokenMap.get(new URL(targetUrl).pathname);
        if (cachedFresh) targetUrl = cachedFresh;
      } catch {}
      if (isUrlAllowed && !(await isUrlAllowed(targetUrl).catch(() => false))) {
        res.writeHead(403);
        res.end('Blocked URL');
        return;
      }

      const abort = new AbortController();
      res.once('close', () => { if (!res.writableEnded) abort.abort(); });

      let upstream;
      let refreshedOnce = false;
      for (let attempt = 0; attempt < 5; attempt++) {
        const waitCooldown = cooldownUntil - Date.now();
        if (waitCooldown > 0) await sleepAbort(waitCooldown, abort.signal);
        if (abort.signal.aborted) return;

        const headers = cleanUpstreamHeaders({
          referer: currentRef,
          origin: currentOrigin,
          userAgent,
          range: req.headers.range
        });

        try {
          upstream = await fetch(targetUrl, { redirect: 'follow', signal: abort.signal, headers });
        } catch (err) {
          if (abort.signal.aborted || attempt === 4) throw err;
          await sleepAbort(1000 * (attempt + 1), abort.signal);
          continue;
        }

        if ((upstream.status === 403 || upstream.status === 410) && !refreshedOnce && typeof refreshStream === 'function') {
          refreshedOnce = true;
          await upstream.body?.cancel().catch(() => {});
          const freshUrl = await tryRefreshTokens(targetUrl, abort.signal);
          if (freshUrl && (!isUrlAllowed || (await isUrlAllowed(freshUrl).catch(() => false)))) {
            targetUrl = freshUrl;
            continue;
          }
          res.writeHead(upstream.status);
          res.end();
          return;
        }

        if ((upstream.status === 429 || upstream.status === 502 || upstream.status === 503) && attempt < 4) {
          const delay = retryDelayMs(upstream, attempt);
          await upstream.body?.cancel().catch(() => {});
          if (upstream.status === 429) cooldownUntil = Math.max(cooldownUntil, Date.now() + delay);
          await sleepAbort(delay, abort.signal);
          continue;
        }
        break;
      }

      if (!upstream) {
        if (!res.headersSent) res.writeHead(502);
        res.end();
        return;
      }

      if (isUrlAllowed && upstream.url && !(await isUrlAllowed(upstream.url).catch(() => false))) {
        await upstream.body?.cancel().catch(() => {});
        res.writeHead(403);
        res.end('Blocked redirect');
        return;
      }

      const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
      const isPlaylist = /mpegurl/i.test(contentType) || /\.m3u8(?:$|[?#])/i.test(upstream.url || targetUrl);

      if (upstream.ok && isPlaylist) {
        const text = await upstream.text();
        if (text.trimStart().startsWith('#EXTM3U')) {
          indexManifestUrls(text, upstream.url || targetUrl);
        }
        const rewritten = text.trimStart().startsWith('#EXTM3U')
          ? rewriteM3u8Manifest(text, upstream.url || targetUrl, makeProxyUrl)
          : text;
        const body = Buffer.from(rewritten, 'utf8');
        res.writeHead(upstream.status, {
          'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
          'Content-Length': String(body.length),
          'Cache-Control': 'no-store'
        });
        res.end(body);
        return;
      }

      const outHeaders = { 'Content-Type': contentType, 'Cache-Control': 'no-store' };
      const len = upstream.headers.get('content-length');
      const contentRange = upstream.headers.get('content-range');
      const acceptRanges = upstream.headers.get('accept-ranges');
      if (len) outHeaders['Content-Length'] = len;
      if (contentRange) outHeaders['Content-Range'] = contentRange;
      if (acceptRanges) outHeaders['Accept-Ranges'] = acceptRanges;

      res.writeHead(upstream.status, outHeaders);
      if (!upstream.body) {
        res.end();
        return;
      }
      const nodeStream = Readable.fromWeb(upstream.body);
      nodeStream.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
      nodeStream.pipe(res);
    } catch {
      if (!res.headersSent) res.writeHead(502);
      if (!res.writableEnded) res.end();
    }
  });

  server.on('connection', socket => {
    activeSockets.add(socket);
    socket.once('close', () => activeSockets.delete(socket));
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  server.unref?.();
  const basePort = server.address().port;

  function makeProxyUrl(targetUrl, fallback = 'playlist.m3u8') {
    const file = hintFilename(targetUrl, fallback);
    const enc = Buffer.from(targetUrl, 'utf8').toString('base64url');
    return `http://127.0.0.1:${basePort}${prefix}${file}?u=${enc}`;
  }

  return {
    proxyUrl: makeProxyUrl,
    async close() {
      for (const socket of activeSockets) socket.destroy();
      activeSockets.clear();
      await new Promise(resolve => server.close(() => resolve()));
    }
  };
}
