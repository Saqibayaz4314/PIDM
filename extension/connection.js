const base = 'http://127.0.0.1:17341';
const NATIVE_HOST = 'com.personaldownloader.pidm';

export function createConnection({
  request = globalThis.fetch,
  storage = globalThis.chrome?.storage.local,
  sendNative = globalThis.chrome?.runtime?.sendNativeMessage
    ? (host, msg) => globalThis.chrome.runtime.sendNativeMessage(host, msg)
    : null
} = {}) {
  let connecting;

  async function tryConnectOnce() {
    const response = await request(`${base}/api/browser/connect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(3000)
    });
    if (!response.ok) throw new Error('Update and open PIDM, then retry the connection.');
    const result = await response.json();
    if (typeof result.token !== 'string' || !/^[a-f0-9]{64}$/.test(result.token)) {
      throw new Error('PIDM returned an invalid connection. Restart the app and retry.');
    }
    await storage.set({ token: result.token });
    return result.token;
  }

  async function autoLaunchAndConnect() {
    if (typeof sendNative !== 'function') return null;
    try {
      const reply = await sendNative(NATIVE_HOST, { type: 'launch' });
      if (!reply?.ok) return null;
    } catch {
      return null;
    }
    const deadline = Date.now() + 7000;
    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 450));
      try {
        return await tryConnectOnce();
      } catch {
        // Keep waiting while Electron starts its local server
      }
    }
    return null;
  }

  async function connect() {
    if (connecting) return connecting;
    connecting = (async () => {
      try {
        return await tryConnectOnce();
      } catch (err) {
        if (/Update and open PIDM|invalid connection/i.test(err.message)) throw err;
        const woken = await autoLaunchAndConnect();
        if (woken) return woken;
        throw new Error('Open PIDM on this computer, then try again.');
      }
    })();
    try { return await connecting; } finally { connecting = undefined; }
  }

  async function api(path, body, signal) {
    let token = (await storage.get('token')).token || await connect();
    const send = () => request(`${base}/api/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Download-Token': token },
      body: JSON.stringify(body),
      signal,
      credentials: 'omit',
      redirect: 'error'
    });
    let response;
    try {
      response = await send();
    } catch (error) {
      if (signal?.aborted) throw error;
      token = await connect();
      try {
        response = await send();
      } catch (retryError) {
        if (signal?.aborted) throw retryError;
        throw new Error('Open PIDM on this computer, then try again.');
      }
    }
    if (response.status === 401) {
      token = await connect();
      response = await send();
    }
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
    return result;
  }

  return { connect, api };
}

export const { connect, api } = createConnection();
