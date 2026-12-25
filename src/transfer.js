import { setTimeout as sleep } from 'node:timers/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { Readable } from 'node:stream';

const transient = new Set([408, 429, 500, 502, 503, 504]);

const STATUS_TEXT = {
  400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 408: 'Request Timeout',
  409: 'Conflict', 410: 'Gone', 416: 'Range Not Satisfiable', 429: 'Too Many Requests', 500: 'Internal Server Error',
  501: 'Not Implemented', 502: 'Bad Gateway', 503: 'Service Unavailable', 504: 'Gateway Timeout'
};
const STATUS_HINTS = {
  401: 'The link requires a login. Open it in your browser first, or use a link that is publicly accessible.',
  403: 'The server denied access. The link may be expired, region-locked, or require a browser session PIDM does not have.',
  404: 'The server no longer has this file. Check the link or find a fresh one.',
  408: 'The server timed out. Retrying will usually recover this.',
  410: 'The file was removed from the server. Find a fresh link.',
  416: 'The server rejected the resume range. The download will restart cleanly.',
  429: 'The server is rate-limiting requests. Reduce connections and wait before retrying.',
  503: 'The server is temporarily unavailable. Retrying later usually recovers this.',
  504: 'The server gateway timed out. Retrying usually recovers this.'
};

export function describeHttpError(status) {
  const text = STATUS_TEXT[status] || `HTTP ${status}`;
  const hint = STATUS_HINTS[status];
  return `HTTP ${status} ${text}${hint ? ` — ${hint}` : ''}`;
}

export class TransferError extends Error {
  constructor(message, { retryable = false, retryAfter = 0, status } = {}) {
    super(message);
    this.status = status;
    this.retryable = retryable;
    this.retryAfter = retryAfter;
  }
}

export function retryAfter(value, now = Date.now()) {
  if (!value) return 0;
  if (/^\d+$/.test(value.trim())) return Number(value) * 1000;
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - now) : 0;
}

function createByteReader(socket, signal) {
  let buf = Buffer.alloc(0);
  let failure = null;
  let pending = null;
  const check = () => {
    if (!pending) return;
    if (buf.length >= pending.count) {
      const { count, resolve } = pending;
      pending = null;
      const head = buf.subarray(0, count);
      buf = buf.subarray(count);
      resolve(head);
    } else if (failure) {
      const { reject } = pending;
      pending = null;
      reject(failure);
    }
  };
  const onData = chunk => { buf = buf.length ? Buffer.concat([buf, chunk]) : chunk; check(); };
  const onError = err => { failure = failure || err; check(); };
  const onClose = () => { failure = failure || new Error('SOCKS5 connection closed unexpectedly'); check(); };
  const onAbort = () => {
    failure = signal.reason || new Error('Aborted');
    socket.destroy();
    check();
  };
  socket.on('data', onData);
  socket.once('error', onError);
  socket.once('close', onClose);
  signal?.addEventListener('abort', onAbort, { once: true });
  return {
    read(count) {
      if (signal?.aborted) return Promise.reject(signal.reason || new Error('Aborted'));
      if (buf.length >= count) {
        const head = buf.subarray(0, count);
        buf = buf.subarray(count);
        return Promise.resolve(head);
      }
      if (failure) return Promise.reject(failure);
      return new Promise((resolve, reject) => {
        pending = { count, resolve, reject };
      });
    },
    detach() {
      socket.off('data', onData);
      socket.off('error', onError);
      socket.off('close', onClose);
      signal?.removeEventListener('abort', onAbort);
      const rest = buf;
      buf = Buffer.alloc(0);
      return rest;
    }
  };
}

async function executeProxyOnce(url, options, proxy) {
  if (proxy.auth && !proxy.username) throw new Error('Re-enter your proxy credentials in Settings before downloading.');
  const parsed = new URL(url);
  const isHttps = parsed.protocol === 'https:';
  const proxyHost = proxy.host;
  const proxyPort = proxy.port || 8080;
  const proxyAuthHeader = proxy.auth && proxy.username
    ? 'Basic ' + Buffer.from(`${proxy.username}:${proxy.password || ''}`).toString('base64')
    : null;
  const signal = options.signal;

  if (proxy.type === 'socks5') {
    const hostBuf = Buffer.from(parsed.hostname);
    if (hostBuf.length > 255) throw new Error('Hostname too long for SOCKS5 proxy');
    signal?.throwIfAborted();
    const socket = net.connect(proxyPort, proxyHost);
    const reader = createByteReader(socket, signal);
    try {
      await new Promise((resolve, reject) => {
        const onErr = err => { signal?.removeEventListener('abort', onAbort); reject(err); };
        const onConn = () => { socket.off('error', onErr); signal?.removeEventListener('abort', onAbort); resolve(); };
        const onAbort = () => { socket.off('error', onErr); socket.off('connect', onConn); socket.destroy(); reject(signal.reason || new Error('Aborted')); };
        if (signal?.aborted) return onAbort();
        socket.once('error', onErr);
        socket.once('connect', onConn);
        signal?.addEventListener('abort', onAbort, { once: true });
      });
      const auth = proxy.auth && proxy.username ? { username: proxy.username, password: proxy.password || '' } : null;
      socket.write(Buffer.from(auth ? [0x05, 0x01, 0x02] : [0x05, 0x01, 0x00]));
      const greeting = await reader.read(2);
      if (greeting[0] !== 0x05) throw new Error('Invalid SOCKS5 greeting');
      if (greeting[1] === 0x02 && auth) {
        const u = Buffer.from(auth.username);
        const p = Buffer.from(auth.password);
        if (u.length > 255 || p.length > 255) throw new Error('SOCKS5 credentials exceed 255 bytes');
        const authBuf = Buffer.alloc(3 + u.length + p.length);
        authBuf[0] = 0x01; authBuf[1] = u.length; u.copy(authBuf, 2);
        authBuf[2 + u.length] = p.length; p.copy(authBuf, 3 + u.length);
        socket.write(authBuf);
        const authRes = await reader.read(2);
        if (authRes[1] !== 0x00) throw new Error('SOCKS5 auth failed');
      } else if (greeting[1] !== 0x00) {
        throw new Error(`Unsupported SOCKS5 auth: ${greeting[1]}`);
      }
      const reqBuf = Buffer.alloc(7 + hostBuf.length);
      reqBuf[0] = 0x05; reqBuf[1] = 0x01; reqBuf[2] = 0x00; reqBuf[3] = 0x03;
      reqBuf[4] = hostBuf.length;
      hostBuf.copy(reqBuf, 5);
      reqBuf.writeUInt16BE(Number(parsed.port) || (isHttps ? 443 : 80), 5 + hostBuf.length);
      socket.write(reqBuf);
      const replyHead = await reader.read(4);
      if (replyHead[0] !== 0x05 || replyHead[1] !== 0x00) {
        throw new Error(`SOCKS5 CONNECT failed with code ${replyHead[1]}`);
      }
      const atyp = replyHead[3];
      if (atyp === 0x01) await reader.read(6);
      else if (atyp === 0x04) await reader.read(18);
      else if (atyp === 0x03) {
        const lenBuf = await reader.read(1);
        await reader.read(lenBuf[0] + 2);
      } else {
        throw new Error(`Unsupported SOCKS5 address type: ${atyp}`);
      }
      const leftover = reader.detach();
      if (leftover.length) socket.unshift(leftover);
      const transport = isHttps
        ? await new Promise((resolve, reject) => {
          const tlsSocket = tls.connect({ socket, servername: parsed.hostname }, () => resolve(tlsSocket));
          tlsSocket.once('error', err => { socket.destroy(); reject(err); });
        })
        : socket;
      const client = isHttps ? https : http;
      return await new Promise((resolve, reject) => {
        const req = client.request(parsed, {
          createConnection: () => transport,
          headers: options.headers,
          method: options.method || 'GET',
          signal
        }, inc => {
          const res = new Response(Readable.toWeb(inc), { status: inc.statusCode, statusText: inc.statusMessage, headers: inc.headers });
          Object.defineProperty(res, 'url', { value: parsed.href });
          resolve(res);
        });
        req.on('error', err => { transport.destroy(); reject(err); });
        req.end();
      });
    } catch (error) {
      reader.detach();
      socket.destroy();
      throw error;
    }
  }

  // HTTP / HTTPS proxy
  if (isHttps) {
    return new Promise((resolve, reject) => {
      const connectReq = http.request({
        host: proxyHost,
        port: proxyPort,
        method: 'CONNECT',
        path: `${parsed.hostname}:${parsed.port || 443}`,
        headers: {
          Host: `${parsed.hostname}:${parsed.port || 443}`,
          ...(proxyAuthHeader ? { 'Proxy-Authorization': proxyAuthHeader } : {})
        },
        signal
      });
      connectReq.on('connect', (res, socket) => {
        if (res.statusCode !== 200) {
          socket.destroy();
          return reject(new Error(`Proxy CONNECT failed with HTTP ${res.statusCode}`));
        }
        const tlsSocket = tls.connect({ socket, servername: parsed.hostname }, () => {
          const req = https.request(parsed, {
            createConnection: () => tlsSocket,
            headers: options.headers,
            method: options.method || 'GET',
            signal
          }, inc => {
            const response = new Response(Readable.toWeb(inc), { status: inc.statusCode, statusText: inc.statusMessage, headers: inc.headers });
            Object.defineProperty(response, 'url', { value: parsed.href });
            resolve(response);
          });
          req.on('error', err => { tlsSocket.destroy(); reject(err); });
          req.end();
        });
        tlsSocket.on('error', err => { socket.destroy(); reject(err); });
      });
      connectReq.on('error', reject);
      connectReq.end();
    });
  }
  return new Promise((resolve, reject) => {
    const headers = { ...options.headers, Host: parsed.host };
    if (proxyAuthHeader) headers['Proxy-Authorization'] = proxyAuthHeader;
    const req = http.request({
      host: proxyHost,
      port: proxyPort,
      method: options.method || 'GET',
      path: parsed.href,
      headers,
      signal
    }, inc => {
      const response = new Response(Readable.toWeb(inc), { status: inc.statusCode, statusText: inc.statusMessage, headers: inc.headers });
      Object.defineProperty(response, 'url', { value: parsed.href });
      resolve(response);
    });
    req.on('error', reject);
    req.end();
  });
}

export async function executeFetch(url, options = {}, proxy = null) {
  if (!proxy || !proxy.enabled || !proxy.host) {
    return fetch(url, options);
  }
  const follow = options.redirect !== 'manual' && options.redirect !== 'error';
  let current = url;
  for (let hop = 0; hop <= 10; hop++) {
    const response = await executeProxyOnce(current, options, proxy);
    if (!follow || ![301, 302, 303, 307, 308].includes(response.status)) return response;
    const location = response.headers.get('location');
    if (!location) return response;
    await response.body?.cancel().catch(() => {});
    current = new URL(location, current).href;
  }
  throw new Error('Too many redirects');
}

// A lease covers the response body, not just receipt of the HTTP headers.
export class TransferPool {
  constructor({ connections = 12, perHost = 8, retries = 3, backoffMs = 250, stallMs = 30000, maxRetryWaitMs = 120000, proxy = null } = {}) {
    Object.assign(this, { connections, perHost, retries, backoffMs, stallMs, maxRetryWaitMs });
    this.active = 0;
    this.hosts = new Map();
    this.waiting = [];
    this.cooldowns = new Map();
    this.proxy = proxy;
  }

  setProxy(proxy) {
    this.proxy = proxy && proxy.enabled && proxy.host ? { ...proxy } : null;
  }

  acquire(host, signal) {
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      const entry = { host, signal, resolve, reject };
      entry.abort = () => {
        this.waiting = this.waiting.filter(item => item !== entry);
        reject(signal.reason);
      };
      signal.addEventListener('abort', entry.abort, { once: true });
      this.waiting.push(entry);
      this.drain();
    });
  }

  drain() {
    for (let index = 0; index < this.waiting.length && this.active < this.connections;) {
      const entry = this.waiting[index];
      if ((this.hosts.get(entry.host) || 0) >= this.perHost) { index++; continue; }
      this.waiting.splice(index, 1);
      entry.signal.removeEventListener('abort', entry.abort);
      this.active++;
      this.hosts.set(entry.host, (this.hosts.get(entry.host) || 0) + 1);
      let released = false;
      entry.resolve(() => {
        if (released) return;
        released = true;
        this.active--;
        const remaining = this.hosts.get(entry.host) - 1;
        if (remaining) this.hosts.set(entry.host, remaining); else this.hosts.delete(entry.host);
        this.drain();
      });
    }
  }

  async retry(url, signal, operation, onRetry = () => {}) {
    const host = new URL(url).hostname;
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      while ((this.cooldowns.get(host) || 0) > Date.now()) {
        const cooldown = this.cooldowns.get(host) - Date.now();
        if (cooldown > this.maxRetryWaitMs) throw new Error('Server requested a long wait. Retry this download later.');
        await sleep(cooldown, undefined, { signal });
      }
      this.cooldowns.delete(host);
      try { return await operation(); }
      catch (error) {
        signal.throwIfAborted();
        const retryable = error instanceof TransferError ? error.retryable : error instanceof TypeError && /fetch|terminated|network/i.test(error.message);
        if (!retryable || attempt >= this.retries) throw error;
        if (error.retryAfter > this.maxRetryWaitMs) throw new Error(`Server requested a wait of ${Math.ceil(error.retryAfter / 1000)} seconds. Retry later.`);
        const delay = Math.max(error.retryAfter || 0, Math.min(8000, this.backoffMs * 2 ** attempt));
        this.cooldowns.set(host, Math.max(this.cooldowns.get(host) || 0, Date.now() + delay));
        onRetry({ attempt: attempt + 1, delay });
      }
    }
  }

  async response(url, { signal, headers }, consume) {
    const host = new URL(url).hostname;
    let release;
    for (;;) {
      release = await this.acquire(host, signal);
      const cooldown = (this.cooldowns.get(host) || 0) - Date.now();
      if (cooldown <= 0) break;
      release();
      if (cooldown > this.maxRetryWaitMs) throw new Error('Server requested a long wait. Retry this download later.');
      await sleep(cooldown, undefined, { signal });
    }
    const timeout = new AbortController();
    const combined = AbortSignal.any([signal, timeout.signal]);
    let timer;
    let response;
    let lastActivity = Date.now();
    const pulse = () => { lastActivity = Date.now(); };
    const checkStall = () => {
      const remaining = this.stallMs - (Date.now() - lastActivity);
      if (remaining <= 0) { timeout.abort(new TransferError('Download stalled; the server stopped sending data', { retryable: true })); return; }
      timer = setTimeout(checkStall, remaining);
      timer.unref?.();
    };
    try {
      checkStall();
      response = await executeFetch(url, { headers, signal: combined, redirect: 'follow' }, this.proxy);
      if (!response.ok) {
        const delay = retryAfter(response.headers.get('retry-after'));
        if ([429, 503].includes(response.status) && delay) this.cooldowns.set(host, Math.max(this.cooldowns.get(host) || 0, Date.now() + delay));
        throw new TransferError(describeHttpError(response.status), { status: response.status, retryable: transient.has(response.status), retryAfter: delay });
      }
      return await consume(response, pulse, combined);
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      if (timeout.signal.aborted) throw timeout.signal.reason;
      throw error;
    } finally {
      clearTimeout(timer);
      if (response) await response.body?.cancel().catch(() => {});
      release();
    }
  }
}
