import { startServer, browserOrigin } from './src/server.js';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';

const smoke = process.argv.includes('--smoke');
const temp = smoke ? await mkdtemp(join(tmpdir(), 'pidm-preview-')) : null;
const root = join(temp || homedir(), 'Downloads', 'PIDM Preview');
const dataDir = join(temp || process.env.LOCALAPPDATA || homedir(), 'PIDM Preview', 'Profile');
try {
  const app = await startServer({ root, dataDir, listenPort: smoke ? 0 : 17341 });
  if (smoke) {
    try {
      for (const path of ['', 'style.css', 'app.js', 'api/jobs', 'api/settings']) {
        const response = await fetch(app.url + path, { headers: { 'X-Download-Token': app.token } });
        assert.equal(response.status, 200, path);
        assert.ok((await response.text()).length > 0);
      }
      assert.equal((await fetch(app.url + 'api/jobs')).status, 401);
      const pairing = await fetch(app.url + 'api/browser/connect', { method: 'POST', headers: { Origin: browserOrigin } });
      assert.equal((await pairing.json()).token, app.token);
      console.log('Preview UI assets, API, token checks and extension pairing passed.');
    } finally {
      await app.close();
    }
  } else {
    console.log('PIDM Preview is running at ' + app.url);
    console.log('Download folder: ' + app.manager.root);
    console.log('Keep this window open. Press Ctrl+C to save progress and stop.');
    const open = spawn('explorer.exe', [app.url], { windowsHide: true, stdio: 'ignore' });
    open.once('error', () => console.log('Open the address above in your browser.'));
    let stopping;
    const stop = () => {
      stopping ??= app.close().catch(error => {
        console.error('Unable to save state:', error.message);
        process.exitCode = 1;
      });
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  }
} catch (error) {
  console.error(error.code === 'EADDRINUSE' ? 'Close the existing PIDM app or tray process before starting the preview.' : error.message);
  process.exitCode = 1;
} finally {
  if (temp) await rm(temp, { recursive: true, force: true, maxRetries: 4 });
}
