import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { basename, join, resolve, sep } from 'node:path';
import { runtimeResources } from './resources.js';
import { isMagnetUrl, isTorrentUrl } from './torrent.js';
import { inspectHlsStream, startStreamRelay } from './stream-relay.js';

const resources = runtimeResources();
const defaultCommand = resources.extractor;
const ffmpegDirectory = resources.ffmpeg;

function numberOrNull(value) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

export function mediaMode(url, requested = 'auto') {
  if (!['auto', 'direct', 'video', 'torrent'].includes(requested)) throw new Error('Mode must be auto, direct, video, or torrent');
  if (isMagnetUrl(url) || requested === 'torrent') return 'torrent';
  if (/^torrent:\/\/local\//i.test(url)) return 'torrent';
  const parsed = new URL(url);
  if (parsed.protocol === 'ftp:' || parsed.protocol === 'ftps:') {
    if (requested === 'video') throw new Error('Video mode is only supported for HTTP and HTTPS URLs');
    return 'direct';
  }
  if (requested === 'auto' && isTorrentUrl(url)) return 'torrent';
  if (requested === 'auto' && /\.(?:m3u8|mpd)$/i.test(parsed.pathname)) return 'video';
  const host = parsed.hostname.toLowerCase();
  if (host === 'youtu.be' || ((host === 'youtube.com' || host.endsWith('.youtube.com')) && /^\/(watch|shorts|live|embed)(\/|$)/.test(parsed.pathname))) return 'video';
  if ((host === 'noodlemagazine.com' || host.endsWith('.noodlemagazine.com')) && parsed.pathname.startsWith('/watch/')) return 'video';
  return requested === 'auto' ? 'direct' : requested;
}

function safeOriginHeader(value) {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || /[\r\n]/.test(value) || value.length > 512) throw new Error('Invalid browser origin');
  let parsed;
  try { parsed = new URL(value); } catch { throw new Error('Invalid browser origin'); }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('Invalid browser origin');
  return parsed.origin;
}

export function mediaInput(url, { mediaUrl, userAgent, referer, origin } = {}) {
  const safeOrigin = safeOriginHeader(origin);
  if (isMagnetUrl(url)) {
    return { url: url.trim(), mediaUrl: undefined, userAgent, referer, ...(safeOrigin ? { origin: safeOrigin } : {}) };
  }
  if (/^torrent:\/\/local\/[a-f0-9]{64}$/i.test(url || '')) {
    return { url: url.trim(), mediaUrl: undefined, userAgent, referer, ...(safeOrigin ? { origin: safeOrigin } : {}) };
  }
  const parsed = new URL(url);
  if (!['http:', 'https:', 'ftp:', 'ftps:'].includes(parsed.protocol)) throw new Error('Only HTTP, HTTPS, FTP, FTPS, and magnet URLs are supported');
  let source;
  if (mediaUrl) {
    source = new URL(mediaUrl);
    if (!['http:', 'https:'].includes(source.protocol)) throw new Error('Media URL must use HTTP or HTTPS');
  }
  if (userAgent !== undefined && (typeof userAgent !== 'string' || /[\r\n]/.test(userAgent) || userAgent.length > 1024)) throw new Error('Invalid browser user agent');
  if (referer !== undefined && (typeof referer !== 'string' || /[\r\n]/.test(referer) || referer.length > 2048)) throw new Error('Invalid browser referer');
  return { url: parsed.href, mediaUrl: source?.href, userAgent, referer, ...(safeOrigin ? { origin: safeOrigin } : {}) };
}

export function mediaSource(input) {
  const host = new URL(input.url).hostname.toLowerCase();
  const youtube = host === 'youtu.be' || host === 'youtube.com' || host.endsWith('.youtube.com');
  if (youtube) {
    const page = new URL(input.url);
    const video = host === 'youtu.be' ? page.pathname.length > 1 :
      (page.pathname === '/watch' && page.searchParams.get('v')) || /^\/(shorts|embed|live)\/[^/]+/.test(page.pathname);
    if (!video) throw new Error('Open a YouTube video first, then use PIDM on its watch page. The YouTube homepage and channel pages are not video links.');
  }
  const captured = !youtube && input.mediaUrl;
  return { target: captured || input.url, referer: input.referer || (captured ? input.url : undefined) };
}

export function videoQuality(value = 'best') {
  if (value === 'best' || (Number.isSafeInteger(value) && value > 0)) return value;
  throw new Error('Video quality must be best or a positive resolution');
}

export function formatSelection(quality = 'best', merging = true) {
  videoQuality(quality);
  const filter = quality === 'best' ? '' : `[height=${quality}]`;
  return merging ? `bv*${filter}+ba/b${filter}/bv${filter}` : `b${filter}`;
}

export function qualityChoices(formats) {
  if (!Array.isArray(formats)) throw new Error('Video engine returned an invalid format list');
  const heights = new Map();
  for (const format of formats) {
    if (!format || typeof format !== 'object' || format.has_drm || format.vcodec === 'none') continue;
    if (Number.isSafeInteger(format.height) && format.height > 0) {
      const existing = heights.get(format.height);
      if (!existing || (format.vcodec && !existing.vcodec)) heights.set(format.height, format);
    }
  }
  const names = new Map([[1440, '1440p (2K/QHD)'], [2160, '2160p (4K)'], [4320, '4320p (8K)']]);
  return [{ value: 'best', label: 'Best available', note: 'Let yt-dlp choose the optimal stream' }, ...[...heights.keys()].sort((left, right) => right - left).map(height => ({ value: height, label: names.get(height) || `${height}p`, note: `${height}p resolution` }))];
}

async function runEngine(args, { signal, command = defaultCommand, commandPrefix = [], onLine }) {
  signal.throwIfAborted();
  if (!existsSync(command)) throw new Error('Video support is not installed. Run npm run setup:media');
  const environment = { ...process.env };
  if (process.versions.electron) environment.ELECTRON_RUN_AS_NODE = '1';
  const child = spawn(command, [...commandPrefix, '--ignore-config', '--no-playlist', '--encoding', 'utf-8', '--js-runtimes', `node:${process.execPath}`, ...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: environment });
  const buffers = new Map();
  let lastError = '';
  let protocolError;
  let stopping;
  const stop = () => {
    if (stopping || child.exitCode !== null || child.signalCode !== null) return;
    if (process.platform !== 'win32') { child.kill(); return; }
    stopping = new Promise(complete => {
      const killer = spawn(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'), ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' });
      killer.once('error', () => { child.kill(); complete(); });
      killer.once('close', () => complete());
    });
  };
  const readLine = line => {
    if (line.includes('ERROR:')) lastError = line.slice(line.indexOf('ERROR:')).slice(0, 600);
    onLine(line);
  };
  const readChunk = stream => chunk => {
    if (protocolError) return;
    try {
      const value = `${buffers.get(stream) || ''}${chunk}`;
      if (Buffer.byteLength(value) > 4 * 1024 * 1024) throw new Error('Video engine output exceeded 4 MiB per line');
      const lines = value.split(/\r?\n/);
      buffers.set(stream, lines.pop());
      for (const line of lines) readLine(line);
    } catch (error) { protocolError = error; stop(); }
  };
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', readChunk('stdout'));
  child.stderr.on('data', readChunk('stderr'));
  signal.addEventListener('abort', stop, { once: true });
  if (signal.aborted) stop();
  try {
    const code = await new Promise((complete, fail) => {
      child.once('error', fail);
      child.once('close', complete);
    });
    if (signal.aborted) throw new Error('Video operation cancelled');
    if (protocolError) throw new Error(`Invalid video engine output: ${protocolError.message}`);
    for (const value of buffers.values()) if (value) readLine(value);
    if (code !== 0) throw new Error(lastError || `Video engine exited with code ${code}`);
  } finally {
    signal.removeEventListener('abort', stop);
    await stopping;
  }
}

function browserHeaders({ referer, origin, userAgent, targetUrl = '' }) {
  const safeOrigin = safeOriginHeader(origin);
  const isManifest = /\.(?:m3u8|mpd)(?:$|[?#])/i.test(targetUrl);
  return [
    ...(referer ? ['--referer', referer] : []),
    ...(safeOrigin ? ['--add-header', `Origin:${safeOrigin}`] : []),
    ...(isManifest ? ['--add-header', 'Accept:*/*', '--add-header', 'Sec-Fetch-Mode:cors'] : []),
    ...(userAgent ? ['--user-agent', userAgent] : [])
  ];
}

let ffmpegValid = null;
export function ffmpegAvailable() {
  if (ffmpegValid !== null) return ffmpegValid;
  const ffmpeg = join(ffmpegDirectory, 'ffmpeg.exe');
  try {
    const result = spawnSync(ffmpeg, ['-version'], { windowsHide: true, timeout: 15000, encoding: 'utf8' });
    ffmpegValid = result.status === 0 && /ffmpeg version/i.test(result.stdout || '');
  } catch { ffmpegValid = false; }
  return ffmpegValid;
}

const PACKED_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';

function readQuotedLiteral(source, start) {
  const quote = source[start];
  if (quote !== "'" && quote !== '"') return null;
  let value = '';
  for (let i = start + 1; i < source.length; i++) {
    const ch = source[i];
    if (ch === '\\' && i + 1 < source.length) {
      const next = source[i + 1];
      if (next === 'n') value += '\n';
      else if (next === 'r') value += '\r';
      else if (next === 't') value += '\t';
      else value += next;
      i++;
      continue;
    }
    if (ch === quote) return { value, end: i + 1 };
    value += ch;
  }
  return null;
}

function encodePackedIndex(index, radix) {
  if (radix <= 1) return '';
  if (index === 0) return '0';
  let n = index;
  let out = '';
  while (n > 0) {
    out = PACKED_ALPHABET[n % radix] + out;
    n = Math.floor(n / radix);
  }
  return out;
}

export function unpackPackedJs(html) {
  const outputs = [];
  const markerRe = /eval\s*\(\s*function\s*\(\s*p\s*,\s*a\s*,\s*c\s*,\s*k\s*,\s*e\s*,\s*[dr]\s*\)/g;
  let match;
  let count = 0;
  while ((match = markerRe.exec(html)) && count < 8) {
    count++;
    const callIdx = html.indexOf('}(', match.index);
    if (callIdx === -1) continue;
    let cursor = callIdx + 2;
    while (cursor < html.length && /\s/.test(html[cursor])) cursor++;
    const payloadLit = readQuotedLiteral(html, cursor);
    if (!payloadLit || payloadLit.value.length > 512 * 1024) continue;
    const tail = html.slice(payloadLit.end, payloadLit.end + 512 * 1024);
    const argsMatch = /^\s*,\s*(\d{1,2})\s*,\s*(\d{1,5})\s*,\s*(['"])([\s\S]*?)\3\.split\(\s*(['"])\|\5\s*\)/.exec(tail);
    if (!argsMatch) continue;
    const radix = Number(argsMatch[1]);
    const wordCount = Number(argsMatch[2]);
    if (radix < 2 || radix > 62 || wordCount <= 0 || wordCount > 50000) continue;
    const dict = argsMatch[4].split('|');
    const lookup = new Map();
    for (let i = Math.min(wordCount, dict.length) - 1; i >= 0; i--) {
      if (dict[i]) lookup.set(encodePackedIndex(i, radix), dict[i]);
    }
    const unpacked = payloadLit.value.replace(/\b[0-9a-zA-Z]+\b/g, token => lookup.get(token) ?? token);
    outputs.push(unpacked);
  }
  return outputs;
}

function extractStreamsAndEmbeds(html, pageUrl) {
  const candidates = [];
  const seenStreams = new Set();
  const pushCandidate = raw => {
    if (!raw) return;
    const cleaned = raw
      .replace(/\\\//g, '/')
      .replace(/\\u0026/gi, '&')
      .replace(/&amp;/g, '&')
      .trim();
    if (!cleaned || /^(?:blob:|data:|javascript:|#)/i.test(cleaned)) return;
    if (/\.(?:ts|m4s|aac|vtt|srt|png|jpe?g|gif|webp|css|js)(?:$|[?#])/i.test(cleaned)) return;
    try {
      const resolved = new URL(cleaned, pageUrl);
      if (!['http:', 'https:'].includes(resolved.protocol)) return;
      if (seenStreams.has(resolved.href)) return;
      seenStreams.add(resolved.href);
      candidates.push(resolved.href);
    } catch {}
  };

  const blocks = [html, ...unpackPackedJs(html)];
  for (const block of blocks) {
    for (const m of block.matchAll(/<meta[^>]+property=["']og:video(?::url|:secure_url)?["'][^>]+content=["']([^"']+)["']/gi)) pushCandidate(m[1]);
    for (const m of block.matchAll(/<(?:video|source)[^>]+(?:src|data-src)=["']([^"']+)["']/gi)) pushCandidate(m[1]);
    for (const m of block.matchAll(/["']?(?:contentUrl|file|hls\d*|streamUrl|videoUrl|mp4Url|backup|src)["']?\s*:\s*["'](https?:[^"']+|\/[^"']+\.(?:m3u8|mpd|mp4|webm)[^"']*)["']/gi)) pushCandidate(m[1]);
    for (const m of block.matchAll(/atob\s*\(\s*["']([A-Za-z0-9+/=]{16,1024})["']\s*\)/g)) {
      try {
        const decoded = Buffer.from(m[1], 'base64').toString('utf8');
        if (/^https?:\/\/\S+\.(?:m3u8|mpd|mp4|webm|m4v)(?:\?\S*)?$/i.test(decoded)) pushCandidate(decoded);
      } catch {}
    }
    for (const m of block.matchAll(/(https?:\\?\/\\?\/[^"'\s<>\\]+\.(?:m3u8|mpd|mp4|webm|m4v)(?:[^"'\s<>\\]*)?)/gi)) pushCandidate(m[1]);
  }

  const embeds = [];
  const seenEmbeds = new Set();
  for (const m of html.matchAll(/<iframe[^>]+(?:src|data-src)=["']([^"']+)["']/gi)) {
    const raw = (m[1] || '').replace(/&amp;/g, '&').trim();
    if (!raw || /^(?:about:|javascript:|data:)/i.test(raw)) continue;
    try {
      const resolved = new URL(raw, pageUrl);
      if (!['http:', 'https:'].includes(resolved.protocol)) continue;
      const lower = resolved.href.toLowerCase();
      if (/(?:doubleclick|googlesyndication|googletagmanager|googleadservices|recaptcha|hcaptcha|turnstile|facebook\.com\/plugins|platform\.twitter|analytics)/i.test(lower)) continue;
      if (seenEmbeds.has(resolved.href)) continue;
      seenEmbeds.add(resolved.href);
      let score = 0;
      if (/\/(?:e|embed|player|play|v)\//i.test(resolved.pathname) || /(?:player|embed|stream|voe|dood|lulu|sb|vid|filemoon|wish|jk)/i.test(resolved.hostname)) score += 3;
      embeds.push({ url: resolved.href, score });
    } catch {}
  }
  embeds.sort((a, b) => b.score - a.score);

  const manifest = candidates.find(u => /\.(?:m3u8|mpd)(?:$|[?#])/i.test(u));
  return {
    mediaUrl: manifest || candidates[0] || null,
    embeds: embeds.map(e => e.url)
  };
}

export async function discoverStreamInHtml(pageUrl, { userAgent, referer, signal, depth = 0, maxDepth = 2, isUrlAllowed, visited = new Set() } = {}) {
  if (visited.has(pageUrl)) return null;
  visited.add(pageUrl);

  const response = await fetch(pageUrl, {
    redirect: 'follow',
    signal,
    headers: {
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Encoding': 'identity',
      ...(referer ? { 'Referer': referer } : {}),
      ...(userAgent ? { 'User-Agent': userAgent } : {})
    }
  });
  if (!response.ok) return null;
  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  if (!contentType.includes('html') && !contentType.includes('json') && !contentType.includes('javascript')) {
    await response.body?.cancel().catch(() => {});
    return null;
  }
  const buffer = await response.arrayBuffer();
  if (buffer.byteLength > 1536 * 1024) return null;
  const html = Buffer.from(buffer).toString('utf8');
  // Do not attempt to scrape CAPTCHA or bot-challenge pages.
  if (/\b(?:cf-turnstile|g-recaptcha|h-captcha|__cf_chl_opt)\b/i.test(html)) return null;

  const titleMatch = /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']|<title[^>]*>([^<]+)<\/title>/i.exec(html);
  const title = (titleMatch?.[1] || titleMatch?.[2] || '').trim() || null;

  const { mediaUrl, embeds } = extractStreamsAndEmbeds(html, pageUrl);
  if (mediaUrl) {
    return depth === 0
      ? { mediaUrl, title }
      : { mediaUrl, title, referer: pageUrl, origin: new URL(pageUrl).origin };
  }

  if (depth >= maxDepth || !embeds.length) return null;
  for (const embedUrl of embeds.slice(0, 3)) {
    if (visited.has(embedUrl)) continue;
    if (isUrlAllowed && !(await isUrlAllowed(embedUrl).catch(() => false))) continue;
    const inner = await discoverStreamInHtml(embedUrl, {
      userAgent,
      referer: pageUrl,
      signal,
      depth: depth + 1,
      maxDepth,
      isUrlAllowed,
      visited
    }).catch(() => null);
    if (inner?.mediaUrl) {
      return {
        mediaUrl: inner.mediaUrl,
        title: title || inner.title,
        referer: inner.referer || embedUrl,
        origin: inner.origin || new URL(embedUrl).origin
      };
    }
  }
  return null;
}

function fallbackTitleFromUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    const seg = parsed.pathname.split('/').filter(Boolean).pop();
    return seg && seg !== 'master.m3u8' && seg !== 'playlist.m3u8' ? decodeURIComponent(seg) : parsed.hostname;
  } catch {
    return 'Video download';
  }
}

function sanitizeOutputStem(value) {
  return String(value || '')
    .replace(/\.(?:mp4|mkv|webm|mov|m4v|flv|avi|m3u8|mpd)$/i, '')
    .replace(/[<>:"/\\|?*\u0000-\u001f%]/g, '_')
    .replace(/[. ]+$/, '')
    .slice(0, 120);
}

async function probeStreamReadable(targetUrl, { referer, origin, userAgent, isUrlAllowed, signal, rangeZero = false }) {
  if (isUrlAllowed && !(await isUrlAllowed(targetUrl).catch(() => false))) return false;
  const response = await fetch(targetUrl, {
    redirect: 'follow',
    signal,
    headers: {
      'Accept': '*/*',
      'Sec-Fetch-Mode': 'cors',
      ...(rangeZero ? { 'Range': 'bytes=0-0' } : {}),
      ...(referer ? { 'Referer': referer } : {}),
      ...(origin ? { 'Origin': origin } : {}),
      ...(userAgent ? { 'User-Agent': userAgent } : {})
    }
  }).catch(() => null);
  if (!response) return false;
  await response.body?.cancel().catch(() => {});
  return response.ok || response.status === 206;
}

const RELAY_TRIGGER_ERROR = /\bHTTP Error (?:401|403|410)\b|SSLError|EOF occurred in violation of protocol|tlsv1 alert|WRONG_VERSION_NUMBER|UNEXPECTED_EOF_WHILE_READING/i;

export async function inspectMedia(url, { mediaUrl, userAgent, referer, origin, isUrlAllowed, signal = AbortSignal.timeout(45000), command, commandPrefix } = {}) {
  const input = mediaInput(url, { mediaUrl, userAgent, referer, origin });
  const source = mediaSource(input);
  const runInspect = async (targetUrl, ref, orig) => {
    // Direct media requests can block inside a bundled extractor subprocess.
    // Keep the network connection in PIDM so cancellation also closes the
    // upstream socket when Windows cannot stop the full child process tree.
    if (command || !/\.(?:mp4|webm|m4v|mov|mkv|flv)(?:$|[?#])/i.test(targetUrl)) {
      return extract(targetUrl, ref, orig);
    }
    signal.throwIfAborted();
    const relay = await startStreamRelay({ referer: ref, origin: orig, userAgent: input.userAgent, isUrlAllowed, signal });
    try {
      signal.throwIfAborted();
      const result = await extract(relay.proxyUrl(targetUrl, 'source.mp4'));
      return { ...result, title: fallbackTitleFromUrl(targetUrl) };
    } finally {
      await relay.close();
    }
  };
  const extract = async (targetUrl, ref, orig) => {
    let info;
    let formats;
    await runEngine([
      '--skip-download', '--simulate', '--socket-timeout', '15', '--retries', '1', '--extractor-retries', '1',
      '--print', 'PD_INFO:%(.{id,title})j',
      '--print', 'PD_FORMATS:%(formats.:.{height,vcodec,acodec,has_drm})j',
      ...browserHeaders({ referer: ref, origin: orig, userAgent: input.userAgent, targetUrl }),
      targetUrl
    ], { signal, command, commandPrefix, onLine: line => {
      if (line.startsWith('PD_INFO:')) info = JSON.parse(line.slice('PD_INFO:'.length));
      if (line.startsWith('PD_FORMATS:')) formats = JSON.parse(line.slice('PD_FORMATS:'.length));
    } });
    if (!info || typeof info.title !== 'string') throw new Error('Video engine did not report video details');
    return { title: info.title, qualities: qualityChoices(formats), mergingAvailable: ffmpegAvailable() };
  };

  const inspectWithRelayFallback = async (targetUrl, ref, orig, knownTitle = null) => {
    if (!command && /\.m3u8(?:$|[?#])/i.test(targetUrl)) {
      try {
        const hls = await inspectHlsStream(targetUrl, {
          referer: ref, origin: orig, userAgent: input.userAgent, isUrlAllowed, mergingAvailable: ffmpegAvailable(), signal
        });
        return { ...hls, title: knownTitle || fallbackTitleFromUrl(input.url),
          resolvedMediaUrl: targetUrl, resolvedReferer: ref, resolvedOrigin: orig };
      } catch {
        signal.throwIfAborted();
        // Keep extractor support for nonstandard endpoints.
      }
    }
    try {
      return await runInspect(targetUrl, ref, orig);
    } catch (err) {
      signal.throwIfAborted();
      if (!command && /\.(?:mp4|webm|m4v|mov|mkv|flv)(?:$|[?#])/i.test(targetUrl)) {
        const directOk = await probeStreamReadable(targetUrl, {
          referer: ref, origin: orig, userAgent: input.userAgent, isUrlAllowed, signal, rangeZero: true
        });
        if (directOk) {
          return {
            title: knownTitle || fallbackTitleFromUrl(input.url),
            qualities: [{ value: 'best', label: 'Original video file', note: 'Direct multi-segment download' }],
            mergingAvailable: ffmpegAvailable(),
            directFile: true,
            resolvedMediaUrl: targetUrl,
            resolvedReferer: ref,
            resolvedOrigin: orig
          };
        }
      }
      if (!command && (/\.m3u8(?:$|[?#])/i.test(targetUrl) || (input.mediaUrl && /Unsupported URL|manifest|m3u8/i.test(err.message)))) {
        try {
          const hls = await inspectHlsStream(targetUrl, {
            referer: ref, origin: orig, userAgent: input.userAgent, isUrlAllowed, mergingAvailable: ffmpegAvailable(), signal
          });
          return {
            ...hls,
            title: knownTitle || fallbackTitleFromUrl(input.url),
            resolvedMediaUrl: targetUrl,
            resolvedReferer: ref,
            resolvedOrigin: orig
          };
        } catch (hlsErr) {
          if ((hlsErr.statusCode === 403 || hlsErr.statusCode === 410) && input.url !== targetUrl && /^https?:/i.test(input.url)) {
            const refreshed = await discoverStreamInHtml(input.url, { userAgent: input.userAgent, referer: input.referer, isUrlAllowed, signal }).catch(() => null);
            if (refreshed?.mediaUrl) {
              const rRef = refreshed.referer || input.referer || input.url;
              const rOrig = refreshed.origin || input.origin || safeOriginHeader(rRef);
              const hls = await inspectHlsStream(refreshed.mediaUrl, {
                referer: rRef, origin: rOrig, userAgent: input.userAgent, isUrlAllowed, mergingAvailable: ffmpegAvailable(), signal
              });
              return {
                ...hls,
                title: refreshed.title && !/^loading/i.test(refreshed.title) ? refreshed.title : (knownTitle || fallbackTitleFromUrl(input.url)),
                resolvedMediaUrl: refreshed.mediaUrl,
                resolvedReferer: rRef,
                resolvedOrigin: rOrig
              };
            }
          }
        }
      }
      throw err;
    }
  };

  try {
    return await inspectWithRelayFallback(source.target, source.referer, input.origin);
  } catch (error) {
    if (!input.mediaUrl && !command && /Unsupported URL/i.test(error.message) && /^https?:/i.test(input.url)) {
      const discovered = await discoverStreamInHtml(input.url, { userAgent: input.userAgent, referer: input.referer, isUrlAllowed, signal }).catch(() => null);
      if (discovered?.mediaUrl) {
        const resolvedRef = discovered.referer || input.referer || input.url;
        const resolvedOrig = discovered.origin || input.origin || safeOriginHeader(resolvedRef);
        const usableTitle = discovered.title && !/^loading/i.test(discovered.title) ? discovered.title : null;
        const result = await inspectWithRelayFallback(discovered.mediaUrl, resolvedRef, resolvedOrig, usableTitle);
        return {
          ...result,
          title: usableTitle || result.title,
          resolvedMediaUrl: result.resolvedMediaUrl || discovered.mediaUrl,
          resolvedReferer: result.resolvedReferer || resolvedRef,
          resolvedOrigin: result.resolvedOrigin || resolvedOrig
        };
      }
    }
    throw error;
  }
}

export async function downloadMedia(url, { root, signal, quality = 'best', hls = false, fragments = 4, referer, origin, userAgent, pageUrl, preferredTitle, isUrlAllowed, onResolved = () => {}, onProgress = () => {}, onTitle = () => {}, onDetail = () => {}, command, commandPrefix }) {
  if (!Number.isInteger(fragments) || fragments < 1 || fragments > 4) throw new Error('Video fragment connections must be 1-4');
  const merging = ffmpegAvailable();
  if (videoQuality(quality) !== 'best' && !merging) throw new Error('Quality selection needs FFmpeg. Run npm run setup:ffmpeg');

  const runDownloadEngine = async (targetUrl, headersOpts, outputStem = null) => {
    let reportedPath;
    const outputTemplate = outputStem
      ? `${outputStem} [%(height,format_id|source)s].%(ext)s`
      : '%(title).140B [%(id)s] [%(height,format_id|source)s].%(ext)s';
    await runEngine([
      '--continue', '--no-overwrites', '--newline', '--no-simulate', '--progress', '--windows-filenames',
      '--concurrent-fragments', String(fragments), '--socket-timeout', '45',
      '--retries', '6', '--fragment-retries', '8', '--no-skip-unavailable-fragments',
      '--retry-sleep', 'http:exp=1:8', '--retry-sleep', 'fragment:exp=1:8',
      '--format', formatSelection(quality, merging),
      ...(merging ? ['--ffmpeg-location', ffmpegDirectory] : []),
      '--paths', root,
      '--output', outputTemplate,
      '--progress-template', 'download:PD_PROGRESS:%(progress.downloaded_bytes)s:%(progress.total_bytes)s:%(progress.total_bytes_estimate)s',
      '--print', 'before_dl:PD_TITLE:%(title)j',
      '--print', 'after_move:PD_FILE:%(filepath)j',
      ...headersOpts, targetUrl
    ], { signal, command, commandPrefix, onLine: line => {
      const progress = /^PD_PROGRESS:(\d+|NA):(\d+|NA):(\d+|NA)/.exec(line);
      if (progress) onProgress(numberOrNull(progress[1]), numberOrNull(progress[2]) ?? numberOrNull(progress[3]));
      if (/^\[(?:Merger|FixupM3u8|VideoRemuxer)\]/.test(line)) onDetail('Merging & finalizing video...');
      if (line.startsWith('PD_TITLE:') && !outputStem) {
        const title = JSON.parse(line.slice('PD_TITLE:'.length));
        if (typeof title === 'string') onTitle(title);
      }
      if (line.startsWith('PD_FILE:')) {
        const file = JSON.parse(line.slice('PD_FILE:'.length));
        if (typeof file === 'string') reportedPath = file;
      }
    } });
    return reportedPath;
  };

  let reportedPath;
  const playlist = hls || /\.m3u8(?:$|[?#])/i.test(url);
  if (!command && playlist) {
    // Route playlists and all their relative resources through the same
    // scoped relay so the chosen media headers and byte ranges stay intact.
    const relay = await startStreamRelay({
      signal,
      referer, origin, userAgent, isUrlAllowed,
      refreshStream: pageUrl && pageUrl !== url ? async ({ signal: refreshSignal }) => {
        const found = await discoverStreamInHtml(pageUrl, { userAgent, referer, isUrlAllowed, signal: refreshSignal });
        if (found?.mediaUrl) onResolved(found);
        return found;
      } : undefined
    });
    try {
      onDetail('Reading HLS playlist and downloading segments...');
      const stem = sanitizeOutputStem(preferredTitle || fallbackTitleFromUrl(pageUrl || url)) || 'video';
      reportedPath = await runDownloadEngine(relay.proxyUrl(url, 'playlist.m3u8'), [], stem);
    } finally { await relay.close(); }
  } else try {
    reportedPath = await runDownloadEngine(url, browserHeaders({ referer, origin, userAgent, targetUrl: url }), null);
  } catch (error) {
    signal.throwIfAborted();
    if (command || !RELAY_TRIGGER_ERROR.test(error.message) || !/^https?:/i.test(url)) throw error;

    let workingUrl = url;
    let workingRef = referer;
    let workingOrig = origin;
    const refreshFromPage = async ({ signal: refreshSignal } = {}) => {
      if (!pageUrl || !/^https?:/i.test(pageUrl) || pageUrl === url) return null;
      const refreshed = await discoverStreamInHtml(pageUrl, { userAgent, referer: workingRef || pageUrl, isUrlAllowed, signal: refreshSignal || signal }).catch(() => null);
      if (!refreshed?.mediaUrl) return null;
      const nextRef = refreshed.referer || workingRef || pageUrl;
      const nextOrig = refreshed.origin || workingOrig || safeOriginHeader(nextRef);
      onResolved({ mediaUrl: refreshed.mediaUrl, referer: nextRef, origin: nextOrig });
      return { mediaUrl: refreshed.mediaUrl, referer: nextRef, origin: nextOrig };
    };

    let readable = await probeStreamReadable(workingUrl, { referer: workingRef, origin: workingOrig, userAgent, isUrlAllowed, signal });
    if (!readable) {
      const refreshed = await refreshFromPage();
      if (refreshed?.mediaUrl) {
        workingUrl = refreshed.mediaUrl;
        workingRef = refreshed.referer;
        workingOrig = refreshed.origin;
        readable = await probeStreamReadable(workingUrl, { referer: workingRef, origin: workingOrig, userAgent, isUrlAllowed, signal });
      }
    }
    if (!readable) throw error;

    const relay = await startStreamRelay({
      signal,
      referer: workingRef,
      origin: workingOrig,
      userAgent,
      isUrlAllowed,
      refreshStream: pageUrl && pageUrl !== workingUrl ? refreshFromPage : undefined
    });
    try {
      const hint = /\.(?:m3u8)(?:$|[?#])/i.test(workingUrl) ? 'playlist.m3u8' : 'video.mp4';
      const stem = sanitizeOutputStem(preferredTitle || fallbackTitleFromUrl(pageUrl || workingUrl)) || 'video';
      reportedPath = await runDownloadEngine(relay.proxyUrl(workingUrl, hint), [], stem);
    } finally {
      await relay.close();
    }
  }
  if (!reportedPath) throw new Error('Video engine did not report an output file');
  const output = resolve(root, reportedPath);
  const parent = `${resolve(root)}${sep}`;
  if (!output.toLowerCase().startsWith(parent.toLowerCase())) throw new Error('Video output escaped the download directory');
  let size;
  try {
    size = (await stat(output)).size;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const found = await locateOutput(root);
    if (!found) throw new Error(merging
      ? 'The video engine skipped audio/video merging because FFmpeg is broken or missing. Run: npm run setup:ffmpeg'
      : 'The video engine finished without leaving an output file');
    size = found.size;
    return { name: basename(found.path), size };
  }
  return { name: basename(output), size };
}

async function locateOutput(root) {
  const names = await readdir(root);
  const candidates = names.filter(name => !/\.(part|ytdl|temp|download)$/i.test(name) && !/\.f\d{1,5}\./i.test(name));
  if (candidates.length !== 1) return null;
  const path = join(root, candidates[0]);
  return { path, size: (await stat(path)).size };
}
