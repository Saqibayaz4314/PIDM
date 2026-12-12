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
      return line.replace(/\bURI=(["'])([^"']+)\1/gi, (full, quote, rawUri) => {
        try {
          const resolved = new URL(rawUri, baseUrl);
          if (!['http:', 'https:'].includes(resolved.protocol)) return full;
          return `URI=${quote}${makeProxyUrl(resolved.href, 'chunk.key')}${quote}`;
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

export async function startStreamRelay({ referer, origin, userAgent, isUrlAllowed } = {}) {
  const secret = randomBytes(24).toString('hex');
  const prefix = `/s/${secret}/`;
  const activeSockets = new Set();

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
      if (isUrlAllowed && !(await isUrlAllowed(targetUrl).catch(() => false))) {
        res.writeHead(403);
        res.end('Blocked URL');
        return;
      }

      const abort = new AbortController();
      res.once('close', () => { if (!res.writableEnded) abort.abort(); });

      const upstream = await fetch(targetUrl, {
        redirect: 'follow',
        signal: abort.signal,
        headers: cleanUpstreamHeaders({
          referer,
          origin,
          userAgent,
          range: req.headers.range
        })
      });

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
