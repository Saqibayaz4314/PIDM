const { app, BrowserWindow, ipcMain } = require('electron');
const { mkdtemp, readFile, readdir, stat } = require('node:fs/promises');
const { createServer } = require('node:http');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const assert = require('node:assert/strict');
const project = join(__dirname, '..');
const profile = join(project, '.cache', 'settings-profile');
require('node:fs').mkdirSync(profile, { recursive: true });
app.setPath('userData', profile);

// Final-audit A4: settings persistence audit (Phase 8). Every setting is
// exercised end to end: UI control / API endpoint -> engine effect -> file on
// disk -> app restart -> reloaded state. Includes the defaultSegments and
// defaultQueue application chains, invalid-input rejection, the downloadDir
// migration (records must survive a folder change AND a reset), overwrite
// modes, silent mode and toast timing, and reset-with-data-preservation.

const checks = [];
const results = {};
let failures = 0;
const record = (name, ok, detail = '') => {
  checks.push(name);
  results[name] = ok;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
  if (!ok) failures++;
};
const revealCalls = [];
const openCalls = [];
const launchAtLoginCalls = [];
const autoShutdownCalls = [];
let fixtureBase;
let root;
let altRoot;
let running;
let server;
let window;
let evaluate;
let wait;
let pickedDirectory = null;
let startServer = null;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

function pattern(size, seed) {
  const buffer = Buffer.alloc(size);
  for (let index = 0; index < size; index++) buffer[index] = (index * seed + seed) % 251;
  return buffer;
}

function serveRange(request, response, buffer, { disposition = null } = {}) {
  const match = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range || '');
  const start = match ? Number(match[1]) : 0;
  const end = match ? Number(match[2]) : buffer.length - 1;
  const body = buffer.subarray(start, end + 1);
  response.writeHead(match ? 206 : 200, {
    'Content-Length': body.length,
    'Content-Type': 'application/octet-stream',
    ...(disposition ? { 'Content-Disposition': disposition } : {}),
    ...(match ? { 'Content-Range': `bytes ${start}-${end}/${buffer.length}` } : {})
  });
  response.end(body);
}

async function apiJson(path, { method = 'GET', body } = {}) {
  const token = await evaluate('document.body.dataset.token');
  const headers = { 'X-Download-Token': token, ...(body ? { 'Content-Type': 'application/json' } : {}) };
  const bodyText = body ? JSON.stringify(body) : undefined;
  let response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, { method, headers, body: bodyText });
  if (response.status === 429) {
    await delay(2000);
    response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, { method, headers, body: bodyText });
  }
  return { status: response.status, json: await response.json().catch(() => ({})) };
}

async function getSettings() {
  const result = await apiJson('/api/settings');
  assert.equal(result.status, 200, 'GET /api/settings failed: ' + JSON.stringify(result.json));
  return result.json;
}

async function getJobs() {
  const result = await apiJson('/api/jobs');
  assert.equal(result.status, 200, 'GET /api/jobs failed: ' + JSON.stringify(result.json));
  return result.json;
}

async function waitJob(predicate, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const jobs = await getJobs();
    const job = jobs.find(predicate);
    if (job) return job;
    await delay(250);
  }
  throw new Error('job condition timed out');
}

async function waitJobStatus(name, status, timeoutMs = 20000) {
  return waitJob(job => job.name === name && job.status === status, timeoutMs);
}

async function restart() {
  await running.close();
  running = await startServer({
    root, listenPort: 0, allowPrivateUrls: true,
    onLaunchAtLogin: value => launchAtLoginCalls.push(value),
    onAutoShutdown: async () => autoShutdownCalls.push(Date.now()),
    onReveal: path => revealCalls.push(path),
    onOpenFile: path => openCalls.push(path)
  });
  server = running.server;
  await reload();
}

async function reload() {
  await window.loadURL(running.url);
  for (let attempt = 0; attempt < 120; attempt++) {
    const ready = await window.webContents.executeJavaScript('document.readyState === "complete" && !!document.querySelector("#jobs") && !!document.body.dataset.token && document.querySelector("#queue").options.length >= 4').catch(() => false);
    if (ready) return;
    await delay(50);
  }
  throw new Error('app did not become ready after reload');
}

app.whenReady().then(async () => {
  root = await mkdtemp(join(tmpdir(), 'pidm-settings-'));
  altRoot = await mkdtemp(join(tmpdir(), 'pidm-settings-alt-'));
  const fixture = pattern(128 * 1024, 29);
  const fixtureServer = createServer((request, response) => {
    const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
    if (pathname === '/s1') return serveRange(request, response, fixture);
    if (pathname === '/s2') return serveRange(request, response, fixture);
    if (pathname === '/s3') return serveRange(request, response, fixture);
    if (pathname === '/s4') return serveRange(request, response, fixture);
    if (pathname === '/s5') return serveRange(request, response, fixture);
    if (pathname === '/clip.bin') return serveRange(request, response, fixture, { disposition: 'attachment; filename="clip.bin"' });
    if (pathname === '/dir.bin') return serveRange(request, response, fixture);
    if (pathname === '/fixed.bin') return serveRange(request, response, fixture, { disposition: 'attachment; filename="settings-fixed.bin"' });
    response.writeHead(404);
    response.end();
  });
  await new Promise(resolve => fixtureServer.listen(0, '127.0.0.1', resolve));
  fixtureBase = `http://127.0.0.1:${fixtureServer.address().port}`;

  const { startServer: serverFactory } = await import('../src/server.js');
  startServer = serverFactory;
  running = await startServer({
    root, listenPort: 0, allowPrivateUrls: true,
    onLaunchAtLogin: value => launchAtLoginCalls.push(value),
    onAutoShutdown: async () => autoShutdownCalls.push(Date.now()),
    onReveal: path => revealCalls.push(path),
    onOpenFile: path => openCalls.push(path)
  });
  server = running.server;

  ipcMain.handle('pidm:window', (event, action) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return { ok: false };
    if (action === 'minimize') win.minimize();
    else if (action === 'maximize' || action === 'maximize-toggle') win.isMaximized() ? win.unmaximize() : win.maximize();
    else if (action === 'close') win.close();
    else if (action === 'state') return { maximized: win.isMaximized() };
    return { ok: true };
  });
  ipcMain.handle('pidm:pick-directory', () => pickedDirectory);
  window = new BrowserWindow({ show: false, width: 1280, height: 880, webPreferences: { preload: join(__dirname, '../src/preload.cjs'), sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  window.webContents.on('console-message', (event, level, message) => {
    const text = typeof message === 'string' ? message : String(event?.message ?? '');
    console.log('RENDERER', typeof level === 'number' ? level : event?.level, text);
  });
  await window.loadURL(running.url);
  evaluate = code => window.webContents.executeJavaScript(code).catch(error => { throw new Error('eval failed (' + code.slice(0, 160) + '): ' + error.message); });
  wait = async expression => {
    for (let attempt = 0; attempt < 120; attempt++) {
      if (await evaluate(expression)) return;
      await delay(50);
    }
    throw new Error('UI condition timed out: ' + expression);
  };
  const waitLong = async (expression, timeoutMs = 15000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (await evaluate(expression)) return;
      await delay(100);
    }
    throw new Error('UI condition timed out: ' + expression);
  };
  await wait('document.readyState === "complete" && !!document.querySelector("#jobs")');
  const ids = {};
  let recordIds = null;

  // --- Phase 1: baseline defaults
  {
    const settings = await getSettings();
    record('defaults.themeSystem', settings.theme === 'system', JSON.stringify(settings.theme));
    record('defaults.pythonDisabled', settings.pythonEnabled === false, JSON.stringify(settings.pythonEnabled));
    record('defaults.defaultSegments4', settings.defaultSegments === 4);
    record('defaults.defaultQueueMain', settings.defaultQueue === 'main');
    record('defaults.overwriteRename', settings.overwriteMode === 'rename');
    record('defaults.notificationsOn', settings.notifications === true);
    record('defaults.clipboardWatchingOn', settings.clipboardWatching === true);
    record('defaults.speedLimit0', settings.speedLimit === 0);
    record('defaults.autoShutdownOff', settings.autoShutdown === false);
    record('defaults.launchAtLoginOff', settings.launchAtLogin === false);
    record('defaults.startMinimizedOff', settings.startMinimized === false);
    record('defaults.closeToTrayOff', settings.closeToTray === false);
    record('defaults.downloadDirNull', settings.downloadDir === null);
    record('defaults.queuesMain3', settings.queues?.main?.maxDownloads === 3);
    record('defaults.autoPauseDisabled', settings.autoPause?.enabled === false && settings.autoPause?.start === '22:00' && settings.autoPause?.stop === '07:00' && Array.isArray(settings.autoPause?.days) && settings.autoPause.days.length === 0);
    record('defaults.toastDuration6', settings.preferences?.toastDuration === 6);
    record('defaults.toastPositionTop', settings.preferences?.toastPosition === 'top');
    record('defaults.silentFalse', settings.preferences?.silent === false);
    record('defaults.compactFalse', settings.preferences?.compact === false);
    record('defaults.fontSize14', settings.preferences?.fontSize === 14);
    record('defaults.rowHeight56', settings.preferences?.rowHeight === 56);
    record('defaults.categoriesEmpty', Array.isArray(settings.categories) && settings.categories.length === 0);
  }

  // --- Phase 2: invalid settings rejected, engine state untouched
  {
    const attempts = [
      ['theme', 'blue'], ['defaultSegments', 9], ['defaultSegments', 0], ['defaultSegments', '3'],
      ['preferences', { toastDuration: 99 }], ['preferences', { toastPosition: 'middle' }],
      ['preferences', { fontSize: 9 }], ['preferences', { rowHeight: 90 }], ['preferences', { unknownPref: 1 }],
      ['overwriteMode', 'overwrite'], ['notifications', 'yes'], ['categories', ['videos']],
      ['defaultQueue', ''], ['defaultQueue', 42], ['unknownSetting', 1]
    ];
    for (const [key, value] of attempts) {
      const result = await apiJson('/api/settings', { method: 'POST', body: { [key]: value } });
      record(`invalid.${key}.${JSON.stringify(value).replace(/[^a-zA-Z0-9]/g, '_').slice(0, 30)}`, result.status === 400, 'status ' + result.status);
    }
    const settings = await getSettings();
    record('invalid.engineUntouched', settings.theme === 'system' && settings.defaultSegments === 4 && settings.defaultQueue === 'main' && settings.overwriteMode === 'rename' && settings.preferences?.toastDuration === 6);
  }

  // --- Phase 3: defaultSegments application chain (job add + batch)
  {
    const updated = await apiJson('/api/settings', { method: 'POST', body: { defaultSegments: 3 } });
    record('segments.setTo3', updated.status === 200 && updated.json.defaultSegments === 3);
    const added = await apiJson('/api/jobs', { method: 'POST', body: { url: fixtureBase + '/s1', paused: true } });
    assert.equal(added.status, 201, 'add s1 failed: ' + JSON.stringify(added.json));
    ids.s1 = added.json.id;
    const job = await waitJob(item => item.id === ids.s1);
    record('segments.jobUsesDefault', job.segments === 3, 'segments ' + job.segments);
    const batch = await apiJson('/api/jobs/batch', { method: 'POST', body: { items: [{ url: fixtureBase + '/s2', paused: true }, { url: fixtureBase + '/s3', paused: true }] } });
    assert.equal(batch.status, 201, 'batch add failed: ' + JSON.stringify(batch.json));
    const [id2, id3] = batch.json.ids;
    ids.s2 = id2; ids.s3 = id3;
    const jobs = await getJobs();
    record('segments.batchUsesDefault', jobs.filter(item => item.id === id2 || item.id === id3).every(item => item.segments === 3));
    const batchOverride = await apiJson('/api/jobs/batch', { method: 'POST', body: { segments: 2, items: [{ url: fixtureBase + '/s4', paused: true, segments: 5 }, { url: fixtureBase + '/s5', paused: true }] } });
    assert.equal(batchOverride.status, 201, 'batch override failed: ' + JSON.stringify(batchOverride.json));
    const jobs2 = await getJobs();
    record('segments.batchPerItemWins', jobs2.find(item => item.id === batchOverride.json.ids[0])?.segments === 5);
    record('segments.batchTopLevelApplies', jobs2.find(item => item.id === batchOverride.json.ids[1])?.segments === 2);
    ids.s4 = batchOverride.json.ids[0];
    ids.s5 = batchOverride.json.ids[1];
  }

  // --- Phase 4: defaultQueue application chain (engine-level, API-driven adds)
  {
    let updated = await apiJson('/api/settings', { method: 'POST', body: { defaultQueue: 'video' } });
    record('queue.setToVideo', updated.status === 200 && updated.json.defaultQueue === 'video');
    const added = await apiJson('/api/jobs', { method: 'POST', body: { url: fixtureBase + '/s4', name: 'queue-check-1.bin', paused: true } });
    assert.equal(added.status, 201, 'queue check add failed: ' + JSON.stringify(added.json));
    const job = await waitJob(item => item.id === added.json.id);
    record('queue.jobUsesDefault', job.queue === 'video', 'queue ' + job.queue);
    const custom = await apiJson('/api/queues/create', { method: 'POST', body: { name: 'audit-q', maxDownloads: 2, paused: false } });
    record('queue.customCreated', custom.status === 201 && custom.json.queues?.['audit-q']?.maxDownloads === 2);
    updated = await apiJson('/api/settings', { method: 'POST', body: { defaultQueue: 'audit-q' } });
    record('queue.customAsDefault', updated.status === 200 && updated.json.defaultQueue === 'audit-q');
    const added2 = await apiJson('/api/jobs', { method: 'POST', body: { url: fixtureBase + '/s4', name: 'queue-check-2.bin', paused: true } });
    assert.equal(added2.status, 201);
    const job2 = await waitJob(item => item.id === added2.json.id);
    record('queue.jobUsesCustomDefault', job2.queue === 'audit-q', 'queue ' + job2.queue);
    await apiJson('/api/settings', { method: 'POST', body: { defaultQueue: 'video' } });
    await reload();
  }

  // --- Phase 5: add dialog reflects the defaults
  {
    await evaluate('document.querySelector("#tb-add-url").click()');
    await wait('document.querySelector("#add-dialog").open === true');
    await wait('!!document.querySelector("#add-category-select option[value=archives]")', 20000);
    const segmentsValue = await evaluate('document.querySelector("#segments").value');
    const segmentsCount = await evaluate('document.querySelector("#segments").options.length');
    const queueValue = await evaluate('document.querySelector("#queue").value');
    record('addDialog.segmentsDefault', segmentsValue === '3', segmentsValue);
    record('addDialog.segmentsOptions1to8', segmentsCount === 8, String(segmentsCount));
    record('addDialog.queueDefault', queueValue === 'video', queueValue);
    await evaluate('document.querySelector("#close-add").click()');
  }

  // --- Phase 6: clipboard popup applies the defaults; silent mode suppresses the dialog
  {
    const silent = await apiJson('/api/settings', { method: 'POST', body: { preferences: { silent: true } } });
    record('silent.setTrue', silent.status === 200 && silent.json.preferences?.silent === true);
    await reload();
    await evaluate(`(() => {
      window.__settingsCaptured = [];
      const original = window.fetch;
      window.fetch = function(...args) {
        const url = String(args[0]);
        const options = args[1] || {};
        if (url.endsWith('/api/jobs') && options.method === 'POST') window.__settingsCaptured.push(options.body);
        return original.apply(window, args);
      };
    })()`);
    running.setClipboardCandidate(fixtureBase + '/clip.bin');
    await wait('document.querySelector("#clipboard-popup").hidden === false');
    await evaluate('document.querySelector("#clipboard-download").click()');
    await wait('window.__settingsCaptured.length > 0');
    const captured = await evaluate('JSON.parse(window.__settingsCaptured[0])');
    record('clipboard.usesDefaultSegments', captured.segments === 3, 'segments ' + captured.segments);
    record('clipboard.usesDefaultQueue', captured.queue === 'video', 'queue ' + captured.queue);
    const job = await waitJobStatus('clip.bin', 'completed', 30000);
    record('clipboard.jobCompleted', job.status === 'completed');
    record('clipboard.jobUsesDefaultSegments', job.segments === 3, 'segments ' + job.segments);
    record('clipboard.jobUsesDefaultQueue', job.queue === 'video', 'queue ' + job.queue);
    await wait('[...document.querySelectorAll(".toast")].some(t => t.textContent.includes("has finished"))');
    record('silent.toastInsteadOfDialog', await evaluate('document.querySelector("#completed-dialog").open === false'));
  }

  // --- Phase 7: full settings write-through, then restart persistence
  {
    const patched = await apiJson('/api/settings', { method: 'POST', body: {
      theme: 'dark', notifications: false, clipboardWatching: false, overwriteMode: 'replace',
      preferences: { toastDuration: 4, toastPosition: 'bottom', silent: true, compact: true, fontSize: 16, rowHeight: 64 },
      launchAtLogin: true, startMinimized: true, closeToTray: true
    } });
    record('matrix.settingsAccepted', patched.status === 200, JSON.stringify(patched.json).slice(0, 200));
    const speed = await apiJson('/api/speed-limit', { method: 'POST', body: { limit: 512000 } });
    record('matrix.speedLimit', speed.status === 200 && speed.json.limit === 512000);
    // start === stop is defined as "never active" by pauseWindowActive, so this
    // window exercises persistence without pausing the fixture downloads.
    const window = await apiJson('/api/schedule/window', { method: 'POST', body: { enabled: true, start: '03:00', stop: '03:00', days: [0, 6] } });
    record('matrix.pauseWindow', window.status === 200 && window.json.autoPause?.enabled === true && window.json.autoPause?.start === '03:00' && window.json.autoPause?.stop === '03:00' && String(window.json.autoPause?.days) === '0,6');
    const shutdown = await apiJson('/api/auto-shutdown', { method: 'POST', body: { enabled: true } });
    record('matrix.autoShutdown', shutdown.status === 200 && shutdown.json.autoShutdown === true);
    const limit = await apiJson('/api/queues/main/limit', { method: 'POST', body: { maxDownloads: 5 } });
    record('matrix.mainQueueLimit', limit.status === 200 && limit.json.queue?.maxDownloads === 5);
    for (let attempt = 0; attempt < 40 && !launchAtLoginCalls.includes(true); attempt++) await delay(50);
    record('matrix.launchAtLoginWired', launchAtLoginCalls.includes(true), JSON.stringify(launchAtLoginCalls));

    const jobsBefore = await getJobs();
    const namesBefore = new Set(jobsBefore.map(item => item.id));
    await restart();
    const settings = await getSettings();
    record('restart.theme', settings.theme === 'dark');
    record('restart.notifications', settings.notifications === false);
    record('restart.clipboardWatching', settings.clipboardWatching === false);
    record('restart.overwriteMode', settings.overwriteMode === 'replace');
    record('restart.toastDuration', settings.preferences?.toastDuration === 4);
    record('restart.toastPosition', settings.preferences?.toastPosition === 'bottom');
    record('restart.silent', settings.preferences?.silent === true);
    record('restart.compact', settings.preferences?.compact === true);
    record('restart.fontSize', settings.preferences?.fontSize === 16);
    record('restart.rowHeight', settings.preferences?.rowHeight === 64);
    record('restart.speedLimit', settings.speedLimit === 512000);
    record('restart.autoShutdown', settings.autoShutdown === true);
    record('restart.launchAtLogin', settings.launchAtLogin === true);
    record('restart.startMinimized', settings.startMinimized === true);
    record('restart.closeToTray', settings.closeToTray === true);
    record('restart.autoPauseWindow', settings.autoPause?.enabled === true && settings.autoPause?.start === '03:00' && settings.autoPause?.stop === '03:00' && String(settings.autoPause?.days) === '0,6');
    record('restart.queuesMain5', settings.queues?.main?.maxDownloads === 5);
    record('restart.customQueueKept', Boolean(settings.queues?.['audit-q']));
    record('restart.defaultSegments', settings.defaultSegments === 3);
    record('restart.defaultQueue', settings.defaultQueue === 'video');
    const jobsAfter = await getJobs();
    const missing = [...namesBefore].filter(id => !jobsAfter.some(item => item.id === id));
    record('restart.jobsSurvive', missing.length === 0, 'missing: ' + missing.join(','));
    record('restart.jobStatusesKept', jobsAfter.filter(item => namesBefore.has(item.id)).every(item => item.status === 'paused' || item.status === 'completed'));
    await wait('document.documentElement.dataset.theme === "dark"');
    record('restart.themeAppliedToDom', true);
    await wait('document.body.classList.contains("compact") === true');
    record('restart.compactAppliedToDom', true);
    record('restart.fontSizeCssVar', await evaluate('document.documentElement.style.getPropertyValue("--ui-font-size")') === '16px');
    record('restart.rowHeightCssVar', await evaluate('document.documentElement.style.getPropertyValue("--ui-row-height")') === '64px');
  }

  // --- Phase 8: settings dialog reflects the persisted state
  {
    await evaluate('document.querySelector("#tb-settings").click()');
    await wait('document.querySelector("#settings-dialog").open === true');
    const values = await evaluate(`(() => {
      const $ = s => document.querySelector(s);
      return {
        queue: $('#set-default-queue').value,
        segments: $('#set-default-segments').value,
        globalLimit: $('#set-global-limit').value,
        mainMax: $('#set-main-max').value,
        replace: $('#set-overwrite-replace').checked,
        rename: $('#set-overwrite-rename').checked,
        toastDuration: $('#set-toast-duration').value,
        toastPosition: $('#set-toast-position').value,
        silent: $('#set-silent').checked,
        compact: $('#set-compact').checked,
        rowHeight: $('#set-row-height').value,
        fontSize: $('#set-font-size').value,
        notifications: $('#set-notifications').checked,
        clipboard: $('#set-clipboard').checked,
        windowEnabled: $('#set-window-enabled').checked,
        windowStart: $('#set-window-start').value,
        windowStop: $('#set-window-stop').value,
        days: [...document.querySelectorAll('#set-window-days input')].filter(i => i.checked).map(i => i.dataset.day).sort(),
        autoShutdown: $('#set-auto-shutdown').checked
      };
    })()`);
    record('dialog.reflectsDefaultQueue', values.queue === 'video', values.queue);
    record('dialog.reflectsDefaultSegments', values.segments === '3', values.segments);
    record('dialog.reflectsSpeedLimit', values.globalLimit === '500', values.globalLimit);
    record('dialog.reflectsMainMax', values.mainMax === '5', values.mainMax);
    record('dialog.reflectsOverwriteReplace', values.replace === true && values.rename === false);
    record('dialog.reflectsToastDuration', values.toastDuration === '4', values.toastDuration);
    record('dialog.reflectsToastPosition', values.toastPosition === 'bottom', values.toastPosition);
    record('dialog.reflectsSilent', values.silent === true);
    record('dialog.reflectsCompact', values.compact === true);
    record('dialog.reflectsRowHeight', values.rowHeight === '64', values.rowHeight);
    record('dialog.reflectsFontSize', values.fontSize === '16', values.fontSize);
    record('dialog.reflectsNotificationsOff', values.notifications === false);
    record('dialog.reflectsClipboardOff', values.clipboard === false);
    record('dialog.reflectsPauseWindow', values.windowEnabled === true && values.windowStart === '03:00' && values.windowStop === '03:00');
    record('dialog.reflectsPauseDays', String(values.days) === '0,6', String(values.days));
    record('dialog.reflectsAutoShutdown', values.autoShutdown === true);
    await evaluate('document.querySelector("#close-settings").click()');
  }

  // --- Phase 9: download folder change (UI browse) + restart keeps records (the migration fix)
  {
    await evaluate('document.querySelector("#tb-settings").click()');
    await wait('document.querySelector("#settings-dialog").open === true');
    pickedDirectory = altRoot;
    await evaluate('document.querySelector("#browse-download-dir").click()');
    const deadline = Date.now() + 10000;
    let downloadDir = null;
    while (Date.now() < deadline) {
      const settings = await getSettings();
      if (settings.downloadDir === altRoot) { downloadDir = settings.downloadDir; break; }
      await delay(250);
    }
    record('dirchange.browseAppliesFolder', downloadDir === altRoot, String(downloadDir));
    await evaluate('document.querySelector("#close-settings").click()');
    const added = await apiJson('/api/jobs', { method: 'POST', body: { url: fixtureBase + '/dir.bin' } });
    assert.equal(added.status, 201, 'dir.bin add failed: ' + JSON.stringify(added.json));
    ids.dirbin = added.json.id;
    const job = await waitJobStatus('dir.bin', 'completed', 30000);
    record('dirchange.downloadLandsInNewFolder', job.status === 'completed' && job.path === join(altRoot, 'dir.bin'), job.path);
    const fileStat = await stat(join(altRoot, 'dir.bin')).catch(() => null);
    record('dirchange.fileOnDisk', fileStat?.size === 128 * 1024, 'size ' + (fileStat?.size ?? 'missing'));
    await restart();
    const settings = await getSettings();
    record('dirchange.persistsAcrossRestart', settings.downloadDir === altRoot, String(settings.downloadDir));
    const jobs = await getJobs();
    record('dirchange.recordsSurviveRestart', jobs.some(item => item.id === ids.dirbin && item.status === 'completed'), 'dir.bin found');
    const pausedIds = ['s1', 's2', 's3', 's4', 's5'].map(key => ids[key]).filter(Boolean);
    record('dirchange.earlierRecordsSurvive', pausedIds.every(id => jobs.some(item => item.id === id)));
  }

  // --- Phase 10: overwrite modes (replace + rename)
  {
    const first = await apiJson('/api/jobs', { method: 'POST', body: { url: fixtureBase + '/fixed.bin' } });
    assert.equal(first.status, 201);
    await waitJobStatus('settings-fixed.bin', 'completed', 30000);
    const second = await apiJson('/api/jobs', { method: 'POST', body: { url: fixtureBase + '/fixed.bin' } });
    assert.equal(second.status, 201);
    await waitJob(item => item.id === second.json.id && item.status === 'completed', 30000);
    let listing = (await readdir(altRoot)).filter(name => name.startsWith('settings-fixed'));
    record('overwrite.replaceKeepsOneFile', listing.length === 1 && listing[0] === 'settings-fixed.bin', listing.join(','));
    const replaceJob = await waitJob(item => item.id === second.json.id);
    record('overwrite.replaceSamePath', replaceJob.path === join(altRoot, 'settings-fixed.bin'), replaceJob.path);
    await apiJson('/api/settings', { method: 'POST', body: { overwriteMode: 'rename' } });
    const third = await apiJson('/api/jobs', { method: 'POST', body: { url: fixtureBase + '/fixed.bin' } });
    assert.equal(third.status, 201);
    await waitJob(item => item.id === third.json.id && item.status === 'completed', 30000);
    listing = (await readdir(altRoot)).filter(name => name.startsWith('settings-fixed')).sort();
    record('overwrite.renameKeepsBoth', String(listing) === 'settings-fixed (2).bin,settings-fixed.bin', listing.join(','));
    const renameJob = await waitJob(item => item.id === third.json.id);
    record('overwrite.renameNewPath', renameJob.path === join(altRoot, 'settings-fixed (2).bin'), renameJob.path);
  }

  // --- Phase 11: silent toast timing + non-silent completion dialog + auto-shutdown wiring
  {
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline && autoShutdownCalls.length === 0) await delay(200);
    record('autoShutdown.wiredOnIdle', autoShutdownCalls.length > 0, 'calls ' + autoShutdownCalls.length);
    const fourth = await apiJson('/api/jobs', { method: 'POST', body: { url: fixtureBase + '/fixed.bin' } });
    assert.equal(fourth.status, 201);
    await waitJob(item => item.id === fourth.json.id && item.status === 'completed', 30000);
    const toastDeadline = Date.now() + 8000;
    let toastSeen = false;
    while (Date.now() < toastDeadline) {
      toastSeen = await evaluate('[...document.querySelectorAll(".toast")].some(t => t.textContent.includes("has finished"))');
      if (toastSeen) break;
      await delay(100);
    }
    if (!toastSeen) {
      record('dbg.phase11DialogState', await evaluate('document.querySelector("#completed-dialog").open'));
      record('dbg.phase11Toasts', await evaluate('[...document.querySelectorAll(".toast")].map(t => t.textContent).join(" | ")'));
    }
    record('silent.toastAfterCompletion', toastSeen);
    record('silent.dialogStaysClosed', await evaluate('document.querySelector("#completed-dialog").open === false'));
    await waitLong('document.querySelectorAll(".toast").length === 0', 15000);
    record('toastDuration.autoDismissIn4s', await evaluate('document.querySelectorAll(".toast").length === 0'));
    await evaluate('document.querySelector("#tb-settings").click()');
    await wait('document.querySelector("#settings-dialog").open === true');
    await evaluate('document.querySelector("#set-silent").click()');
    await wait('document.querySelector("#set-silent").checked === false');
    await evaluate('document.querySelector("#close-settings").click()');
    const fifth = await apiJson('/api/jobs', { method: 'POST', body: { url: fixtureBase + '/fixed.bin' } });
    assert.equal(fifth.status, 201);
    await waitJob(item => item.id === fifth.json.id && item.status === 'completed', 30000);
    await wait('document.querySelector("#completed-dialog").open === true');
    record('completionDialog.appearsWhenNotSilent', true);
    await evaluate('document.querySelector("#close-completed").click()');
    record('completionDialog.closes', await evaluate('document.querySelector("#completed-dialog").open === false'));
  }

  // --- Phase 12: reset settings restores defaults AND preserves every record
  {
    recordIds = new Set((await getJobs()).map(item => item.id));
    await evaluate('document.querySelector("#tb-settings").click()');
    await wait('document.querySelector("#settings-dialog").open === true');
    await evaluate('document.querySelector("#reset-settings").click()');
    await wait('[...document.querySelectorAll("#confirm-dialog[open] #confirm-accept")].some(b => b.textContent === "Reset")');
    await evaluate('[...document.querySelectorAll("#confirm-dialog[open] #confirm-accept")].find(b => b.textContent === "Reset").click()');
    const deadline = Date.now() + 10000;
    let settings = null;
    while (Date.now() < deadline) {
      const current = await getSettings();
      if (current.theme === 'system') { settings = current; break; }
      await delay(250);
    }
    assert.ok(settings, 'reset never landed');
    record('reset.theme', settings.theme === 'system');
    record('reset.defaultQueue', settings.defaultQueue === 'main');
    record('reset.defaultSegments', settings.defaultSegments === 4);
    record('reset.overwriteMode', settings.overwriteMode === 'rename');
    record('reset.toastDuration', settings.preferences?.toastDuration === 6);
    record('reset.silent', settings.preferences?.silent === false);
    record('reset.compact', settings.preferences?.compact === false);
    record('reset.notifications', settings.notifications === true);
    record('reset.clipboardWatching', settings.clipboardWatching === true);
    record('reset.speedLimit', settings.speedLimit === 0);
    record('reset.autoShutdown', settings.autoShutdown === false);
    record('reset.autoPause', settings.autoPause?.enabled === false);
    record('reset.mainQueueLimit', settings.queues?.main?.maxDownloads === 3);
    record('reset.customQueueRemoved', !settings.queues?.['audit-q']);
    record('reset.downloadDirNull', settings.downloadDir === null);
    record('reset.launchAtLoginOff', settings.launchAtLogin === false);
    record('reset.launchAtLoginWired', launchAtLoginCalls.includes(false), JSON.stringify(launchAtLoginCalls));
    const jobs = await getJobs();
    const found = jobs.filter(item => recordIds.has(item.id)).length;
    record('reset.recordsPreserved', found === recordIds.size, `${found}/${recordIds.size}`);
    const completedKept = jobs.filter(item => item.status === 'completed').every(item => item.path);
    record('reset.savedPathsKept', completedKept);
    await evaluate('document.querySelector("#close-settings").click()');
    await restart();
    const after = await getSettings();
    record('reset.persistsAcrossRestart', after.theme === 'system' && after.defaultQueue === 'main' && after.defaultSegments === 4 && after.downloadDir === null && after.overwriteMode === 'rename');
    const jobsAfter = await getJobs();
    const foundAfter = jobsAfter.filter(item => recordIds.has(item.id)).length;
    record('reset.recordsSurviveRestart', foundAfter === recordIds.size, `${foundAfter}/${recordIds.size}`);
    await wait('document.documentElement.dataset.theme === (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light")');
    record('reset.themeSystemAppliedToDom', true);
  }

  // --- Phase 13: on-disk sanity (database really lives at the default root again)
  {
    const diskSettings = JSON.parse(await readFile(join(root, 'settings.json'), 'utf8'));
    record('disk.anchorSettingsReset', diskSettings.downloadDir === null && diskSettings.defaultSegments === 4 && diskSettings.defaultQueue === 'main');
    const diskJobs = JSON.parse(await readFile(join(root, 'downloads.json'), 'utf8'));
    const found = diskJobs.filter(item => recordIds.has(item.id)).length;
    record('disk.recordsAtAnchor', found === recordIds.size, `${found}/${recordIds.size}`);
    const altListing = await readdir(altRoot).catch(() => []);
    record('disk.completedFilesStillOnDisk', altListing.includes('dir.bin') && altListing.includes('settings-fixed.bin') && altListing.includes('settings-fixed (2).bin'));
  }

  // --- Summary
  console.log(JSON.stringify({ totalChecks: checks.length, failures, results, screenshots: false }));
  await running.close();
  fixtureServer.closeAllConnections();
  await new Promise(resolve => fixtureServer.close(resolve));
  app.exit(failures ? 1 : 0);
}).catch(error => {
  console.error('HARNESS FAILURE:', error);
  app.exit(1);
});
