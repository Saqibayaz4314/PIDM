import net from 'node:net';
import tls from 'node:tls';
import { isIP } from 'node:net';
import { lookup } from 'node:dns/promises';
import { basename } from 'node:path';

const PRIVATE_NETS = new net.BlockList();
PRIVATE_NETS.addSubnet('0.0.0.0', 8, 'ipv4');
PRIVATE_NETS.addSubnet('10.0.0.0', 8, 'ipv4');
PRIVATE_NETS.addSubnet('100.64.0.0', 10, 'ipv4');
PRIVATE_NETS.addSubnet('127.0.0.0', 8, 'ipv4');
PRIVATE_NETS.addSubnet('169.254.0.0', 16, 'ipv4');
PRIVATE_NETS.addSubnet('172.16.0.0', 12, 'ipv4');
PRIVATE_NETS.addSubnet('192.0.0.0', 24, 'ipv4');
PRIVATE_NETS.addSubnet('192.168.0.0', 16, 'ipv4');
PRIVATE_NETS.addSubnet('198.18.0.0', 15, 'ipv4');
PRIVATE_NETS.addSubnet('224.0.0.0', 4, 'ipv4');
PRIVATE_NETS.addSubnet('240.0.0.0', 4, 'ipv4');
PRIVATE_NETS.addAddress('::', 'ipv6');
PRIVATE_NETS.addAddress('::1', 'ipv6');
PRIVATE_NETS.addSubnet('fc00::', 7, 'ipv6');
PRIVATE_NETS.addSubnet('fe80::', 10, 'ipv6');
PRIVATE_NETS.addSubnet('ff00::', 8, 'ipv6');

function parseMappedIpv4(ip) {
  const dotted = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
  if (dotted && isIP(dotted[1]) === 4) return dotted[1];
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(ip);
  if (!hex) return null;
  const hi = parseInt(hex[1], 16);
  const lo = parseInt(hex[2], 16);
  return `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
}

export function isPrivateIp(address) {
  const ip = String(address || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!ip) return true;
  const mapped = parseMappedIpv4(ip);
  if (mapped) return PRIVATE_NETS.check(mapped, 'ipv4');
  const family = isIP(ip);
  if (family === 4) return PRIVATE_NETS.check(ip, 'ipv4');
  if (family === 6) return PRIVATE_NETS.check(ip, 'ipv6');
  return true;
}

export async function resolveFtpHost(hostname, allowPrivateUrls = false) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) throw new Error('FTP hostname is required');
  if (!allowPrivateUrls && (host.endsWith('.internal') || host.endsWith('.local'))) {
    throw new Error('URL is not publicly reachable');
  }
  const addresses = isIP(host) ? [{ address: host, family: isIP(host) }] : await lookup(host, { all: true, verbatim: true });
  if (!addresses.length) throw new Error('Unable to resolve FTP host');
  if (!allowPrivateUrls && addresses.some(entry => isPrivateIp(entry.address))) {
    throw new Error('URL is not publicly reachable');
  }
  return addresses[0];
}

export function parseFtpUrl(urlString) {
  const parsed = new URL(urlString);
  if (parsed.protocol !== 'ftp:' && parsed.protocol !== 'ftps:') {
    throw new Error('Only FTP and FTPS URLs are supported');
  }
  const implicitTls = parsed.protocol === 'ftps:' && Number(parsed.port) === 990;
  const explicitTls = parsed.protocol === 'ftps:' && !implicitTls;
  const port = Number(parsed.port) || (implicitTls ? 990 : 21);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid FTP port');
  const remotePath = decodeURIComponent(parsed.pathname || '/');
  if (!remotePath || remotePath === '/' || remotePath.endsWith('/')) {
    throw new Error('FTP URL must point to a file, not a directory');
  }
  if (/[\r\n]/.test(remotePath)) throw new Error('Invalid characters in FTP path');
  const username = parsed.username ? decodeURIComponent(parsed.username) : 'anonymous';
  const password = parsed.password ? decodeURIComponent(parsed.password) : 'anonymous@example.com';
  if (/[\r\n]/.test(username) || /[\r\n]/.test(password)) throw new Error('Invalid FTP credentials');
  const filename = basename(remotePath) || 'download';
  return {
    protocol: parsed.protocol,
    hostname: parsed.hostname.replace(/^\[|\]$/g, ''),
    port,
    username,
    password,
    remotePath,
    filename,
    implicitTls,
    explicitTls
  };
}

function createReplyReader(socket, timeoutMs, signal) {
  let buffer = '';
  let multilineCode = null;
  let multilineText = [];
  const queue = [];
  const waiters = [];
  let failure = null;

  const fail = err => {
    if (failure) return;
    failure = err;
    while (waiters.length) waiters.shift().reject(err);
  };

  const pushReply = reply => {
    if (waiters.length) waiters.shift().resolve(reply);
    else queue.push(reply);
  };

  const onData = chunk => {
    buffer += chunk.toString('utf8');
    for (;;) {
      const nl = buffer.indexOf('\n');
      if (nl === -1) break;
      const line = buffer.slice(0, nl).replace(/\r$/, '');
      buffer = buffer.slice(nl + 1);
      if (multilineCode !== null) {
        multilineText.push(line);
        if (line.startsWith(multilineCode + ' ')) {
          const code = Number(multilineCode);
          const text = multilineText.join('\n');
          multilineCode = null;
          multilineText = [];
          pushReply({ code, text });
        }
        continue;
      }
      const match = /^(\d{3})([ -])(.*)$/.exec(line);
      if (!match) continue;
      if (match[2] === '-') {
        multilineCode = match[1];
        multilineText = [match[3]];
      } else {
        pushReply({ code: Number(match[1]), text: match[3] });
      }
    }
  };

  const onError = err => fail(err);
  const onClose = () => fail(new Error('FTP connection closed unexpectedly'));
  const onAbort = () => fail(new Error('Download cancelled'));

  socket.on('data', onData);
  socket.once('error', onError);
  socket.once('close', onClose);
  signal?.addEventListener('abort', onAbort, { once: true });

  const detach = () => {
    socket.off('data', onData);
    socket.off('error', onError);
    socket.off('close', onClose);
    signal?.removeEventListener('abort', onAbort);
  };

  const next = () => {
    if (queue.length) return Promise.resolve(queue.shift());
    if (failure) return Promise.reject(failure);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = waiters.findIndex(w => w.resolve === wrappedResolve);
        if (idx !== -1) waiters.splice(idx, 1);
        reject(new Error('FTP control response timed out'));
      }, timeoutMs);
      const wrappedResolve = val => { clearTimeout(timer); resolve(val); };
      const wrappedReject = err => { clearTimeout(timer); reject(err); };
      waiters.push({ resolve: wrappedResolve, reject: wrappedReject });
    });
  };

  return { next, detach };
}

async function connectSocket({ host, port, family, useTls, servername, timeoutMs, signal }) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (err, sock) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (err) {
        sock?.destroy();
        reject(err);
      } else {
        resolve(sock);
      }
    };
    const sock = useTls
      ? tls.connect({ host, port, family, servername })
      : net.connect({ host, port, family });
    const onAbort = () => done(new Error('Download cancelled'), sock);
    const timer = setTimeout(() => done(new Error('FTP connection timed out'), sock), timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });
    sock.once('error', err => done(err, sock));
    sock.once(useTls ? 'secureConnect' : 'connect', () => done(null, sock));
  });
}

async function upgradeControlTls(socket, servername, timeoutMs, signal) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (err, tlsSock) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve(tlsSock);
    };
    const tlsSock = tls.connect({ socket, servername });
    const onAbort = () => done(new Error('Download cancelled'));
    const timer = setTimeout(() => done(new Error('FTPS TLS handshake timed out')), timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });
    tlsSock.once('error', err => done(err));
    tlsSock.once('secureConnect', () => done(null, tlsSock));
  });
}

function parseEpsvPort(text) {
  const match = /\(\|\|\|(\d+)\|\)/.exec(text || '');
  if (!match) return null;
  const port = Number(match[1]);
  return Number.isInteger(port) && port > 0 && port <= 65535 ? port : null;
}

function parsePasvPort(text) {
  const match = /(\d+),(\d+),(\d+),(\d+),(\d+),(\d+)/.exec(text || '');
  if (!match) return null;
  const port = (Number(match[5]) << 8) + Number(match[6]);
  return Number.isInteger(port) && port > 0 && port <= 65535 ? port : null;
}

function parseMdtm(text) {
  const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/.exec(String(text || '').trim());
  if (!match) return null;
  const iso = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}Z`;
  const date = Date.parse(iso);
  return Number.isFinite(date) ? new Date(date).toUTCString() : null;
}

async function openFtpSession(target, { signal, allowPrivateUrls = false, timeoutMs = 30000 } = {}) {
  const resolved = await resolveFtpHost(target.hostname, allowPrivateUrls);
  let control = await connectSocket({
    host: resolved.address,
    port: target.port,
    family: resolved.family,
    useTls: target.implicitTls,
    servername: target.hostname,
    timeoutMs,
    signal
  });
  let reader = createReplyReader(control, timeoutMs, signal);

  const send = async (command, expectedCodes) => {
    signal?.throwIfAborted();
    await new Promise((resolve, reject) => {
      control.write(command + '\r\n', err => err ? reject(err) : resolve());
    });
    const reply = await reader.next();
    if (expectedCodes && !expectedCodes.includes(reply.code)) {
      throw new Error(`FTP error ${reply.code}: ${reply.text}`);
    }
    return reply;
  };

  try {
    const greeting = await reader.next();
    if (greeting.code !== 220) throw new Error(`FTP server rejected connection (${greeting.code})`);

    if (target.explicitTls) {
      const auth = await send('AUTH TLS');
      if (auth.code !== 234) throw new Error(`FTPS AUTH TLS failed (${auth.code})`);
      reader.detach();
      control = await upgradeControlTls(control, target.hostname, timeoutMs, signal);
      reader = createReplyReader(control, timeoutMs, signal);
    }

    const userReply = await send(`USER ${target.username}`);
    if (userReply.code === 331) {
      const passReply = await send(`PASS ${target.password}`);
      if (passReply.code !== 230 && passReply.code !== 202) {
        throw new Error(`FTP authentication failed (${passReply.code})`);
      }
    } else if (userReply.code !== 230 && userReply.code !== 202) {
      throw new Error(`FTP authentication failed (${userReply.code})`);
    }

    if (target.implicitTls || target.explicitTls) {
      await send('PBSZ 0', [200]);
      await send('PROT P', [200]);
    }

    await send('TYPE I', [200]);

    const openData = async () => {
      let dataPort = null;
      const epsv = await send('EPSV');
      if (epsv.code === 229) dataPort = parseEpsvPort(epsv.text);
      if (!dataPort) {
        const pasv = await send('PASV', [227]);
        dataPort = parsePasvPort(pasv.text);
      }
      if (!dataPort) throw new Error('FTP server returned an invalid passive data port');
      // Always connect to the validated control IP to prevent PASV SSRF pivots.
      return connectSocket({
        host: resolved.address,
        port: dataPort,
        family: resolved.family,
        useTls: target.implicitTls || target.explicitTls,
        servername: target.hostname,
        timeoutMs,
        signal
      });
    };

    const close = async () => {
      reader.detach();
      control.on('error', () => {});
      try {
        if (!control.destroyed) {
          if (signal?.aborted) control.destroy();
          else control.end('QUIT\r\n');
        }
      } catch {
        control.destroy();
      }
    };

    return { send, openData, close, nextReply: () => reader.next(), control };
  } catch (error) {
    reader.detach();
    control.destroy();
    throw error;
  }
}

/**
 * Probe an FTP/FTPS file URL for size, resume capability, and modification date.
 */
export async function probeFtp(url, { signal, allowPrivateUrls = false, timeoutMs = 15000 } = {}) {
  const target = parseFtpUrl(url);
  const session = await openFtpSession(target, { signal, allowPrivateUrls, timeoutMs });
  try {
    let total = null;
    const sizeReply = await session.send(`SIZE ${target.remotePath}`);
    if (sizeReply.code === 213) {
      const parsedSize = Number(sizeReply.text.trim());
      if (Number.isSafeInteger(parsedSize) && parsedSize >= 0) total = parsedSize;
    }
    let lastModified = null;
    const mdtmReply = await session.send(`MDTM ${target.remotePath}`);
    if (mdtmReply.code === 213) lastModified = parseMdtm(mdtmReply.text);

    let ranges = false;
    if (total !== null) {
      const restReply = await session.send('REST 0');
      ranges = restReply.code === 350;
    }

    return {
      total: total !== null && total > 0 ? total : null,
      ranges,
      etag: null,
      lastModified,
      finalUrl: url,
      filename: target.filename,
      contentType: null,
      protocol: target.protocol
    };
  } finally {
    await session.close();
  }
}

/**
 * Stream an FTP/FTPS file from an optional byte offset into the caller's onData handler.
 */
export async function downloadFtp(url, { offset = 0, signal, allowPrivateUrls = false, timeoutMs = 30000, onData } = {}) {
  const target = parseFtpUrl(url);
  const session = await openFtpSession(target, { signal, allowPrivateUrls, timeoutMs });
  let dataSocket;
  const onAbort = () => {
    dataSocket?.destroy();
    session.control.destroy();
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    dataSocket = await session.openData();
    if (offset > 0) {
      const restReply = await session.send(`REST ${offset}`);
      if (restReply.code !== 350) throw new Error('FTP server refused resume offset');
    }
    const retrReply = await session.send(`RETR ${target.remotePath}`);
    if (retrReply.code !== 150 && retrReply.code !== 125) {
      throw new Error(`FTP transfer failed (${retrReply.code}: ${retrReply.text})`);
    }

    await new Promise((resolve, reject) => {
      let finished = false;
      let processing = Promise.resolve();
      const stallTimer = () => {
        clearTimeout(timer);
        timer = setTimeout(() => fail(new Error('FTP data stream stalled')), timeoutMs);
      };
      let timer = setTimeout(() => fail(new Error('FTP data stream stalled')), timeoutMs);

      const fail = err => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        dataSocket.destroy();
        reject(err);
      };

      dataSocket.on('data', chunk => {
        clearTimeout(timer);
        dataSocket.pause();
        processing = processing.then(async () => {
          signal?.throwIfAborted();
          if (onData) await onData(chunk);
        }).then(() => {
          if (!finished && !dataSocket.destroyed) { stallTimer(); dataSocket.resume(); }
        }, err => fail(err));
      });

      dataSocket.once('error', err => fail(err));
      dataSocket.once('end', () => {
        processing.then(() => {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          resolve();
        }, err => fail(err));
      });
    });

    signal?.throwIfAborted();
    const completeReply = await session.nextReply();
    if (completeReply.code !== 226 && completeReply.code !== 250) {
      throw new Error(`FTP transfer did not complete cleanly (${completeReply.code})`);
    }
  } finally {
    signal?.removeEventListener('abort', onAbort);
    dataSocket?.destroy();
    await session.close();
  }
}
