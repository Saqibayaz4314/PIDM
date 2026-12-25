const { spawn } = require('node:child_process');
const { readFileSync, existsSync } = require('node:fs');
const { join } = require('node:path');
const { homedir } = require('node:os');

const PORT = 17341;
const BASE_URL = `http://127.0.0.1:${PORT}`;

function getToken() {
  const locations = [
    join(process.env.APPDATA || '', 'personal-downloader', '.api-token'),
    join(homedir(), 'Downloads', 'Personal Downloader', '.api-token'),
    join(process.cwd(), '.api-token')
  ];
  for (const loc of locations) {
    try {
      if (existsSync(loc)) {
        const token = readFileSync(loc, 'utf8').trim();
        if (/^[a-f0-9]{64}$/.test(token)) return token;
      }
    } catch {}
  }
  return null;
}

async function queryDesktop(path, options = {}) {
  const token = getToken();
  const headers = { 'Content-Type': 'application/json', ...(token ? { 'X-Download-Token': token } : {}) };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3000);
  try {
    const res = await fetch(`${BASE_URL}/api/${path}`, {
      ...options,
      headers: { ...headers, ...options.headers },
      signal: controller.signal
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  } finally {
    clearTimeout(timeout);
  }
}

function launchDesktop() {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const possiblePaths = [
    join(__dirname, '..', '..', '..', 'PIDM.exe'),
    join(process.env.LOCALAPPDATA || '', 'Programs', 'PIDM', 'PIDM.exe'),
    join(__dirname, '..', 'release', 'win-unpacked', 'PIDM.exe'),
    join(__dirname, '..', '..', 'PIDM.exe'),
    join(__dirname, '..', 'PIDM.exe')
  ];
  for (const exe of possiblePaths) {
    if (exe && existsSync(exe)) {
      spawn(exe, [], { detached: true, stdio: 'ignore', env }).unref();
      return true;
    }
  }
  // Dev mode fallback: avoid spawning npx.cmd directly on Windows Node 22+
  const electronExe = join(__dirname, '..', 'node_modules', 'electron', 'dist', 'electron.exe');
  try {
    if (existsSync(electronExe)) {
      spawn(electronExe, ['.'], { cwd: join(__dirname, '..'), detached: true, stdio: 'ignore', env }).unref();
      return true;
    }
  } catch {}
  return false;
}

const MAX_MESSAGE_BYTES = 1024 * 1024;

function sendNativeMessage(msg) {
  const buffer = Buffer.from(JSON.stringify(msg), 'utf8');
  const header = Buffer.alloc(4);
  header.writeUInt32LE(buffer.length, 0);
  process.stdout.write(header);
  process.stdout.write(buffer);
}

let inputBuffer = Buffer.alloc(0);

process.stdin.on('data', async chunk => {
  inputBuffer = Buffer.concat([inputBuffer, chunk]);
  while (inputBuffer.length >= 4) {
    const msgLen = inputBuffer.readUInt32LE(0);
    if (msgLen === 0 || msgLen > MAX_MESSAGE_BYTES) {
      inputBuffer = Buffer.alloc(0);
      sendNativeMessage({ ok: false, error: 'Invalid native message length' });
      break;
    }
    if (inputBuffer.length < 4 + msgLen) break;
    const msgBytes = inputBuffer.subarray(4, 4 + msgLen);
    inputBuffer = inputBuffer.subarray(4 + msgLen);

    let message;
    try {
      message = JSON.parse(msgBytes.toString('utf8'));
    } catch {
      sendNativeMessage({ ok: false, error: 'Malformed JSON' });
      continue;
    }

    try {
      if (message.type === 'ping') {
        const pingRes = await queryDesktop('stats').catch(() => null);
        sendNativeMessage({ ok: true, version: '0.3.0', running: Boolean(pingRes?.ok) });
      } else if (message.type === 'status') {
        const stats = await queryDesktop('stats');
        sendNativeMessage({ ok: stats.ok, running: stats.ok, stats: stats.data });
      } else if (message.type === 'launch') {
        const already = await queryDesktop('stats').catch(() => null);
        if (already?.ok) {
          sendNativeMessage({ ok: true, alreadyRunning: true, message: 'PIDM is already running' });
        } else {
          const launched = launchDesktop();
          sendNativeMessage({ ok: launched, message: launched ? 'PIDM launched' : 'Could not find PIDM executable' });
        }
      } else if (message.type === 'open-manager') {
        const result = await queryDesktop('browser/open-manager', { method: 'POST' });
        if (!result.ok) launchDesktop();
        sendNativeMessage({ ok: true });
      } else if (message.type === 'download' && message.url) {
        const result = await queryDesktop('jobs', {
          method: 'POST',
          body: JSON.stringify({
            url: message.url,
            name: message.name,
            mode: message.mode || 'auto',
            referer: message.referer,
            origin: message.origin,
            userAgent: message.userAgent
          })
        });
        sendNativeMessage(result.ok ? { ok: true, id: result.data.id } : { ok: false, error: result.data.error || 'Failed to add download' });
      } else {
        sendNativeMessage({ ok: false, error: `Unknown message type: ${message.type}` });
      }
    } catch (err) {
      sendNativeMessage({ ok: false, error: err.message });
    }
  }
});
