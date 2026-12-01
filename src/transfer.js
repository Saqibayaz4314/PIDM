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
  constructor(message, { retryable = false, retryAfter = 0 } = {}) {
    super(message);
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

export async function executeFetch(url, options = {}, proxy = null) {
  if (!proxy || !proxy.enabled || !proxy.host) {
    return fetch(url, options);
  }

  const parsed = new URL(url);
  const isHttps = parsed.protocol === 'https:';
  const proxyHost = proxy.host;
  const proxyPort = proxy.port || 8080;
  const proxyAuthHeader = proxy.auth && proxy.username
    ? 'Basic ' + Buffer.from(`${proxy.username}:${proxy.password || ''}`).toString('base64')
    : null;

  if (proxy.type === 'socks5') {
    return new Promise((resolve, reject) => {
      const socket = net.connect(proxyPort, proxyHost);
      socket.once('error', reject);
      socket.once('connect', () => {
        const auth = proxy.auth && proxy.username ? { username: proxy.username, password: proxy.password || '' } : null;
        if (auth) socket.write(Buffer.from([0x05, 0x01, 0x02]));
        else socket.write(Buffer.from([0x05, 0x01, 0x00]));

        socket.once('data', greeting => {
          if (greeting[0] !== 0x05) return reject(new Error('Invalid SOCKS5 greeting'));
          const sendConnect = () => {
            const hostBuf = Buffer.from(parsed.hostname);
            const req = Buffer.alloc(7 + hostBuf.length);
            req[0] = 0x05; req[1] = 0x01; req[2] = 0x00; req[3] = 0x03;
            req[4] = hostBuf.length;
            hostBuf.copy(req, 5);
            req.writeUInt16BE(Number(parsed.port) || (isHttps ? 443 : 80), 5 + hostBuf.length);
            socket.write(req);
            socket.once('data', reply => {
              if (reply[0] === 0x05 && reply[1] === 0x00) {
                if (isHttps) {
                  const tlsSocket = tls.connect({ socket, servername: parsed.hostname }, () => {
                    const req = https.request(parsed, {
                      createConnection: () => tlsSocket,
                      headers: options.headers,
                      method: options.method || 'GET',
                      signal: options.signal
                    }, inc => {
                      resolve(new Response(Readable.toWeb(inc), { status: inc.statusCode, statusText: inc.statusMessage, headers: inc.headers }));
                    });
                    req.on('error', reject);
                    req.end();
                  });
                  tlsSocket.on('error', reject);
                } else {
                  const req = http.request(parsed, {
                    createConnection: () => socket,
                    headers: options.headers,
                    method: options.method || 'GET',
                    signal: options.signal
                  }, inc => {
                    resolve(new Response(Readable.toWeb(inc), { status: inc.statusCode, statusText: inc.statusMessage, headers: inc.headers }));
                  });
                  req.on('error', reject);
                  req.end();
                }
              } else {
                reject(new Error(`SOCKS5 CONNECT failed with code ${reply[1]}`));
              }
            });
          };

          if (greeting[1] === 0x02 && auth) {
            const u = Buffer.from(auth.username);
            const p = Buffer.from(auth.password);
            const authBuf = Buffer.alloc(3 + u.length + p.length);
            authBuf[0] = 0x01; authBuf[1] = u.length; u.copy(authBuf, 2);
            authBuf[2 + u.length] = p.length; p.copy(authBuf, 3 + u.length);
            socket.write(authBuf);
            socket.once('data', res => {
              if (res[1] === 0x00) sendConnect();
              else reject(new Error('SOCKS5 auth failed'));
            });
          } else if (greeting[1] === 0x00) {
            sendConnect();
          } else {
            reject(new Error(`Unsupported SOCKS5 auth: ${greeting[1]}`));
          }
        });
      });
    });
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
        signal: options.signal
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
            signal: options.signal
          }, inc => {
            resolve(new Response(Readable.toWeb(inc), { status: inc.statusCode, statusText: inc.statusMessage, headers: inc.headers }));
          });
          req.on('error', reject);
          req.end();
        });
        tlsSocket.on('error', reject);
      });
      connectReq.on('error', reject);
      connectReq.end();
    });
  } else {
    return new Promise((resolve, reject) => {
      const headers = { ...options.headers, Host: parsed.host };
      if (proxyAuthHeader) headers['Proxy-Authorization'] = proxyAuthHeader;
      const req = http.request({
        host: proxyHost,
        port: proxyPort,
        method: options.method || 'GET',
        path: parsed.href,
        headers,
        signal: options.signal
      }, inc => {
        resolve(new Response(Readable.toWeb(inc), { status: inc.statusCode, statusText: inc.statusMessage, headers: inc.headers }));
      });
      req.on('error', reject);
      req.end();
    });
  }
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
        throw new TransferError(describeHttpError(response.status), { retryable: transient.has(response.status), retryAfter: delay });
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
