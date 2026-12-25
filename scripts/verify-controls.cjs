const { app, BrowserWindow, clipboard, ipcMain, session } = require('electron');
const { mkdtemp, readFile, rm } = require('node:fs/promises');
const { createServer } = require('node:http');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const assert = require('node:assert/strict');
const project = join(__dirname, '..');
const profile = join(project, '.cache', 'ui-controls-profile');
require('node:fs').mkdirSync(profile, { recursive: true });
app.setPath('userData', profile);
const clipboardPermissions = ['clipboard-read', 'clipboard-write', 'clipboard-sanitized-write'];

// Final-audit A3: functional control audit. Every interactive control is
// executed through the real UI against the real HTTP API and a fixture
// server; each check confirms the resulting state (dialog, API, persistence,
// or file on disk). This is the Phase 2-3 execution evidence.

const results = {};
const revealCalls = [];
const openCalls = [];
let fixtureBase;
let root;
let server;
let window;
let evaluate;
let wait;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

function pattern(size, seed) {
  const buffer = Buffer.alloc(size);
  for (let index = 0; index < size; index++) buffer[index] = (index * seed + seed) % 251;
  return buffer;
}

function serveRange(request, response, buffer, { etag = null, disposition = null } = {}) {
  const match = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range || '');
  const start = match ? Number(match[1]) : 0;
  const end = match ? Number(match[2]) : buffer.length - 1;
  const body = buffer.subarray(start, end + 1);
  response.writeHead(match ? 206 : 200, {
    'Content-Length': body.length,
    'Content-Type': 'application/octet-stream',
    ...(etag ? { ETag: etag } : {}),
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

const clipboardEquals = async expected => {
  for (let attempt = 0; attempt < 40; attempt++) {
    const value = clipboard.readText();
    if (String(value && typeof value.then === 'function' ? await value : value) === String(expected)) return;
    await delay(50);
  }
  const value = clipboard.readText();
  throw new Error('clipboard never matched: ' + expected + ', actual: ' + String(value && typeof value.then === 'function' ? await value : value));
};

function captureDownload(expectedName, timeout = 8000) {
  return new Promise((resolve, reject) => {
    const handler = (event, item) => {
      if (!item.getFilename().startsWith(expectedName)) return;
      event.preventDefault();
      item.cancel();
      session.defaultSession.removeListener('will-download', handler);
      resolve(true);
    };
    session.defaultSession.on('will-download', handler);
    setTimeout(() => {
      session.defaultSession.removeListener('will-download', handler);
      reject(new Error('download was not triggered: ' + expectedName));
    }, timeout);
  });
}

const rowByTitle = title => `[...document.querySelectorAll('#jobs .job:not([hidden])')].find(row => row.querySelector('.file-title').textContent === ${JSON.stringify(title)})`;
const rowStatus = title => `${rowByTitle(title)}?.dataset.status`;

app.whenReady().then(async () => {
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => callback(clipboardPermissions.includes(permission)));
  session.defaultSession.setPermissionCheckHandler((webContents, permission) => clipboardPermissions.includes(permission));
  root = await mkdtemp(join(tmpdir(), 'pidm-controls-'));
  const fixture = pattern(256 * 1024, 31);
  const img = pattern(32 * 1024, 37);
  const img2 = pattern(16 * 1024, 41);
  const fixtureServer = createServer((request, response) => {
    const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
    if (pathname === '/small') return serveRange(request, response, fixture, { etag: '"ui-small"' });
    if (pathname === '/named') return serveRange(request, response, fixture, { etag: '"ui-named"', disposition: 'attachment; filename="clipboard-named.bin"' });
    if (pathname === '/named2') return serveRange(request, response, fixture, { etag: '"ui-named2"', disposition: 'attachment; filename="ui-add.bin"' });
    if (pathname === '/b1') return serveRange(request, response, fixture, { etag: '"ui-b1"' });
    if (pathname === '/b2') return serveRange(request, response, fixture, { etag: '"ui-b2"' });
    if (pathname === '/b3') return serveRange(request, response, fixture, { etag: '"ui-b3"' });
    if (pathname === '/b4') return serveRange(request, response, fixture, { etag: '"ui-b4"' });
    if (pathname === '/img.png') return serveRange(request, response, img, { etag: '"ui-img"' });
    if (pathname === '/img2.png') return serveRange(request, response, img2, { etag: '"ui-img2"' });
    if (pathname === '/page1.html') { response.writeHead(200, { 'Content-Type': 'text/html' }); return response.end('<html><body><a href="/page2.html">next</a><img src="/img.png"></body></html>'); }
    if (pathname === '/page2.html') { response.writeHead(200, { 'Content-Type': 'text/html' }); return response.end('<html><body><a href="/img2.png">deep image</a></body></html>'); }
    response.writeHead(404);
    response.end();
  });
  await new Promise(resolve => fixtureServer.listen(0, '127.0.0.1', resolve));
  fixtureBase = `http://127.0.0.1:${fixtureServer.address().port}`;

  const { startServer } = await import('../src/server.js');
  const running = await startServer({
    root, listenPort: 0, allowPrivateUrls: true,
    onReveal: path => revealCalls.push(path),
    onOpenFile: path => openCalls.push(path)
  });
  server = running.server;
  const now = Date.now();
  const samples = [
    { id: '00000000-0000-0000-0000-000000000001', name: 'Design systems — session 04.mp4', url: 'https://video.example.com/watch/session04', mode: 'video', quality: 1080, status: 'downloading', queue: 'main', category: 'videos', createdAt: now - 3600000, received: 27472691, total: 98985574, parts: [] },
    { id: '00000000-0000-0000-0000-000000000002', name: 'Brand assets.zip', url: 'https://files.example.com/brand-assets.zip', mode: 'direct', status: 'completed', queue: 'main', category: 'archives', createdAt: now - 7200000, received: 15518924, total: 15518924, parts: [] },
    { id: '00000000-0000-0000-0000-000000000003', name: 'Workshop recording.mp4', url: 'https://video.example.com/workshop', mode: 'video', quality: 720, status: 'paused', queue: 'video', category: 'videos', createdAt: now - 10800000, received: 11534336, total: 90177536, parts: [] },
    { id: '00000000-0000-0000-0000-000000000004', name: 'Product reference.pdf', url: 'https://files.example.com/reference.pdf', mode: 'direct', status: 'failed', queue: 'main', category: 'documents', createdAt: now - 14400000, received: 0, total: null, error: 'The server declined the request (HTTP 403). Check the source link and retry.', parts: [] }
  ];
  for (const sample of samples) running.manager.jobs.set(sample.id, sample);
  ipcMain.handle('pidm:window', (event, action) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return { ok: false };
    if (action === 'minimize') win.minimize();
    else if (action === 'maximize' || action === 'maximize-toggle') win.isMaximized() ? win.unmaximize() : win.maximize();
    else if (action === 'close') win.close();
    else if (action === 'state') return { maximized: win.isMaximized() };
    return { ok: true };
  });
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
  await wait('document.querySelectorAll(".job:not([hidden])").length === 4');
  results.structure = true;

  // --- Phase 1: Add URL dialog -> real download -> completion dialog -> file on disk
  await evaluate('document.querySelector("#tb-add-url").click()');
  await wait('document.querySelector("#add-dialog").open === true');
  await wait('!!document.querySelector("#add-category-select option[value=archives]")', 20000);
  await evaluate(`(() => { const url = document.querySelector("#url"); url.value = ${JSON.stringify(fixtureBase + '/named2')}; url.dispatchEvent(new Event("input")); document.querySelector("#add-category-select").value = "archives"; document.querySelector("#queue").value = "main"; document.querySelector("#segments").value = "4"; document.querySelector("#add-download").click(); })()`);
  await wait(`!!(${rowByTitle('ui-add.bin')})`);
  await wait(`(${rowStatus('ui-add.bin')}) === "completed"`, 20000);
  assert.deepEqual(await readFile(join(root, 'ui-add.bin')), fixture);
  assert.equal([...running.manager.jobs.values()].find(j => j.name === 'ui-add.bin')?.category, 'archives', 'add dialog category is applied to the job');
  await wait('document.querySelector("#completed-dialog").open === true');
  assert.equal(await evaluate('document.querySelector("#completed-title").textContent'), 'ui-add.bin');
  assert.ok(await evaluate('!!document.querySelector("#completed-open-file") && !!document.querySelector("#completed-open-folder") && !!document.querySelector("#completed-copy-path")'));
  await evaluate('document.querySelector("#close-completed").click()');
  assert.equal(await evaluate('document.querySelector("#completed-dialog").open'), false);
  assert.ok(await evaluate('[...document.querySelectorAll(".toast")].some(t => t.textContent.includes("Download started"))'), 'success toast expected');
  results.addDialogRealDownload = true;

  // --- Phase 2: Add URL error path (invalid URL)
  await evaluate('document.querySelector("#tb-add-url").click()');
  await evaluate(`(() => { const url = document.querySelector("#url"); url.value = "not-a-url"; url.dispatchEvent(new Event("input")); document.querySelector("#add-download").click(); })()`);
  await wait('document.querySelector("#message").hidden === false');
  assert.ok((await evaluate('document.querySelector("#message").textContent')).length > 0);
  assert.equal(await evaluate('document.querySelector("#add-dialog").open'), true, 'dialog stays open on error');
  await evaluate('document.querySelector("#close-add").click()');
  results.addDialogErrorPath = true;

  // --- Phase 3: inline speed-limit control inside the add dialog
  await evaluate('document.querySelector("#tb-add-url").click()');
  await evaluate('(() => { const s = document.querySelector("#speed-limit"); s.value = "2048"; document.querySelector("#set-speed-limit").click(); })()');
  await wait('document.querySelector("#message").textContent.includes("Speed limit applied")');
  assert.equal((await apiJson('/api/settings')).json.speedLimit, 2048 * 1024);
  await evaluate('document.querySelector("#close-add").click()');
  results.addDialogSpeedLimit = true;

  // --- Phase 4: clipboard popup (accept + disable)
  running.setClipboardCandidate(fixtureBase + '/named');
  await wait('document.querySelector("#clipboard-popup").hidden === false');
  assert.equal(await evaluate('document.querySelector("#clipboard-url").textContent'), fixtureBase + '/named');
  await evaluate('document.querySelector("#clipboard-download").click()');
  await wait(`!!(${rowByTitle('clipboard-named.bin')})`);
  await wait(`(${rowStatus('clipboard-named.bin')}) === "completed"`, 20000);
  assert.deepEqual(await readFile(join(root, 'clipboard-named.bin')), fixture);
  await wait('document.querySelector("#clipboard-popup").hidden === true');
  running.setClipboardCandidate(fixtureBase + '/small');
  await wait('document.querySelector("#clipboard-popup").hidden === false');
  await evaluate('document.querySelector("#clipboard-disable").click()');
  await wait('document.querySelector("#clipboard-popup").hidden === true');
  assert.equal((await apiJson('/api/settings')).json.clipboardWatching, false);
  await apiJson('/api/settings', { method: 'POST', body: { clipboardWatching: true } });
  results.clipboardPopup = true;

  // --- Phase 5: batch add
  await evaluate('document.querySelector("#tb-batch").click()');
  assert.equal(await evaluate('document.querySelector("#batch-dialog").open'), true);
  await evaluate(`(() => { const t = document.querySelector("#batch-urls"); t.value = ${JSON.stringify(fixtureBase + '/b1\n' + fixtureBase + '/b2')}; document.querySelector("#batch-add").click(); })()`);
  for (const name of ['b1', 'b2']) {
    await wait(`!!(${rowByTitle(name)})`);
    await wait(`(${rowStatus(name)}) === "completed"`, 20000);
    assert.deepEqual(await readFile(join(root, name)), fixture);
  }
  assert.equal(await evaluate('document.querySelector("#batch-dialog").open'), false, 'batch dialog closes after adding');
  results.batchAdd = true;

  // --- Phase 6: import from file (JSON and plain-text paths)
  const importFile = async (name, content) => {
    await evaluate(`(() => {
      const input = document.querySelector("#import-file");
      const transfer = new DataTransfer();
      transfer.items.add(new File([${JSON.stringify(content)}], ${JSON.stringify(name)}, { type: "text/plain" }));
      input.files = transfer.files;
      input.dispatchEvent(new Event("change"));
    })()`);
  };
  await importFile('links.txt', fixtureBase + '/b3\n' + fixtureBase + '/b4');
  for (const name of ['b3', 'b4']) {
    await wait(`!!(${rowByTitle(name)})`);
    await wait(`(${rowStatus(name)}) === "completed"`, 20000);
    assert.deepEqual(await readFile(join(root, name)), fixture);
  }
  results.importFile = true;

  // --- Phase 7: context menu actions (copy URL, copy path, retry on failed)
  const retryId = '00000000-0000-0000-0000-000000000006';
  running.manager.jobs.set(retryId, { id: retryId, name: 'retry-ui.bin', url: fixtureBase + '/small', mode: 'direct', status: 'failed', queue: 'main', category: 'other', createdAt: Date.now(), received: 0, total: null, segmentsRequested: 4, error: 'HTTP 500 Internal Server Error', parts: [] });
  await wait(`!!(${rowByTitle('retry-ui.bin')})`);
  await evaluate(`${rowByTitle('retry-ui.bin')}.querySelector("[data-action=menu]").click()`);
  assert.equal(await evaluate('document.querySelector("#context-menu").hidden'), false);
  await evaluate('[...document.querySelectorAll("#context-menu button")].find(b => b.textContent === "Resume").click()');
  await wait(`(${rowStatus('retry-ui.bin')}) === "completed"`, 20000);
  assert.deepEqual(await readFile(join(root, 'retry-ui.bin')), fixture);
  // renderer clipboard API requires document focus; focus briefly for the copy actions
  window.show();
  window.focus();
  await delay(700);
  await evaluate(`${rowByTitle('ui-add.bin')}.querySelector("[data-action=menu]").click()`);
  await evaluate('[...document.querySelectorAll("#context-menu button")].find(b => b.textContent.includes("Copy URL")).click()');
  await clipboardEquals(fixtureBase + '/named2');
  assert.ok(await evaluate('[...document.querySelectorAll(".toast")].some(t => t.textContent.includes("URL copied to the clipboard"))'), 'copy URL success toast expected');
  await evaluate(`${rowByTitle('ui-add.bin')}.querySelector("[data-action=menu]").click()`);
  await evaluate('[...document.querySelectorAll("#context-menu button")].find(b => b.textContent.includes("Copy file path")).click()');
  await clipboardEquals(join(root, 'ui-add.bin'));
  assert.ok(await evaluate('[...document.querySelectorAll(".toast")].some(t => t.textContent.includes("File path copied to the clipboard"))'), 'copy path success toast expected');
  window.hide();
  await delay(300);
  results.contextMenu = true;

  // --- Phase 8: menu open-file / open-folder on a completed job
  await evaluate(`${rowByTitle('ui-add.bin')}.querySelector(".job-check").click()`);
  await evaluate('document.querySelector(".menu-item[data-menu=downloads] .menu-title").click()');
  await evaluate('document.querySelector("#menu-open-file").click()');
  await delay(300);
  assert.equal(openCalls.length, 1);
  assert.equal(openCalls[0], join(root, 'ui-add.bin'));
  await evaluate('document.querySelector(".menu-item[data-menu=downloads] .menu-title").click()');
  await evaluate('document.querySelector("#menu-open-folder").click()');
  await delay(300);
  assert.equal(revealCalls.length, 1);
  assert.equal(revealCalls[0], join(root, 'ui-add.bin'));
  results.menuOpenFileFolder = true;

  // --- Phase 9: export downloads (File menu) via will-download capture
  const exportPromise = captureDownload('pidm-downloads.json');
  await evaluate('document.querySelector(".menu-item[data-menu=file] .menu-title").click()');
  await evaluate('document.querySelector("#menu-export").click()');
  await exportPromise;
  results.exportDownloads = true;

  // --- Phase 10: view toggles (toolbar / sidebar / statusbar) + persistence
  await evaluate('document.querySelector("#view-toolbar").click()');
  assert.equal(await evaluate('document.querySelector("#toolbar").hidden'), true);
  await evaluate('document.querySelector("#view-toolbar").click()');
  assert.equal(await evaluate('document.querySelector("#toolbar").hidden'), false);
  await evaluate('document.querySelector("#view-sidebar").click()');
  assert.ok(await evaluate('document.querySelector("#sidebar").classList.contains("collapsed")'));
  await evaluate('document.querySelector("#view-sidebar").click()');
  assert.ok(await evaluate('!document.querySelector("#sidebar").classList.contains("collapsed")'));
  await evaluate('document.querySelector("#view-statusbar").click()');
  assert.equal(await evaluate('document.querySelector("#status-bar").hidden'), true);
  await evaluate('document.querySelector("#view-statusbar").click()');
  assert.equal(await evaluate('document.querySelector("#status-bar").hidden'), false);
  const viewPrefs = JSON.parse(await evaluate('localStorage.getItem("pidm.view")'));
  assert.deepEqual(viewPrefs, { toolbar: true, sidebar: true, statusbar: true });
  results.viewToggles = true;

  // --- Phase 11: column toggle
  await evaluate('document.querySelector("#col-category").click()');
  assert.ok(await evaluate('!document.querySelector("#jobs").style.gridTemplateColumns.includes("category") || JSON.parse(localStorage.getItem("pidm.columns")).hidden.category === true'));
  await evaluate('document.querySelector("#col-category").click()');
  assert.equal(JSON.parse(await evaluate('localStorage.getItem("pidm.columns")')).hidden.category, false);
  results.columnToggle = true;

  // --- Phase 12: compact mode (server-persisted preference)
  await evaluate('document.querySelector("#view-compact").click()');
  await delay(300);
  assert.equal((await apiJson('/api/settings')).json.preferences.compact, true);
  await evaluate('document.querySelector("#view-compact").click()');
  await delay(300);
  assert.equal((await apiJson('/api/settings')).json.preferences.compact, false);
  results.compactMode = true;

  // --- Phase 13: speed-limit dialog (Tools menu)
  await evaluate('document.querySelector(".menu-item[data-menu=tools] .menu-title").click()');
  await evaluate('document.querySelector("#menu-speed-limit").click()');
  assert.equal(await evaluate('document.querySelector("#speed-dialog").open'), true);
  await evaluate('(() => { const s = document.querySelector("#speed-input"); s.value = "1024"; document.querySelector("#speed-apply").click(); })()');
  await delay(300);
  assert.equal((await apiJson('/api/settings')).json.speedLimit, 1024 * 1024);
  await evaluate('document.querySelector("#close-speed").click()');
  results.speedDialog = true;

  // --- Phase 14: settings panel, every remaining control -> API -> reload persistence -> reset
  await evaluate('document.querySelector("#tb-settings").click()');
  await wait('document.querySelector("#settings-dialog").open === true && document.querySelectorAll("#set-default-queue option").length >= 4');
  await evaluate('(() => { const s = document.querySelector("#set-default-queue"); s.value = "video"; s.dispatchEvent(new Event("change")); })()');
  await delay(200);
  assert.equal((await apiJson('/api/settings')).json.defaultQueue, 'video');
  await evaluate('document.querySelector("#set-overwrite-replace").click()');
  await delay(200);
  assert.equal((await apiJson('/api/settings')).json.overwriteMode, 'replace');
  await evaluate('(() => { const s = document.querySelector("#set-main-max"); s.value = "2"; s.dispatchEvent(new Event("change")); })()');
  await delay(200);
  assert.equal((await apiJson('/api/settings')).json.queues.main.maxDownloads, 2);
  await evaluate('document.querySelector("#set-window-enabled").click()');
  await evaluate('(() => { const s = document.querySelector("#set-window-start"); s.value = "23:00"; s.dispatchEvent(new Event("change")); const e = document.querySelector("#set-window-stop"); e.value = "06:00"; e.dispatchEvent(new Event("change")); })()');
  await delay(200);
  const autoPause = (await apiJson('/api/settings')).json.autoPause;
  assert.equal(autoPause.enabled, true);
  assert.equal(autoPause.start, '23:00');
  assert.equal(autoPause.stop, '06:00');
  await evaluate('document.querySelector("#set-notifications").click()');
  await delay(200);
  assert.equal((await apiJson('/api/settings')).json.notifications, false);
  await evaluate('(() => { const s = document.querySelector("#set-toast-duration"); s.value = "4"; s.dispatchEvent(new Event("change")); })()');
  await delay(200);
  assert.equal((await apiJson('/api/settings')).json.preferences.toastDuration, 4);
  await evaluate('(() => { const s = document.querySelector("#set-toast-position"); s.value = "bottom"; s.dispatchEvent(new Event("change")); })()');
  await delay(200);
  assert.equal((await apiJson('/api/settings')).json.preferences.toastPosition, 'bottom');
  await evaluate('document.querySelector("#set-silent").click()');
  await delay(200);
  assert.equal((await apiJson('/api/settings')).json.preferences.silent, true);
  await evaluate('(() => { const s = document.querySelector("#set-row-height"); s.value = "48"; s.dispatchEvent(new Event("change")); })()');
  await delay(200);
  assert.equal((await apiJson('/api/settings')).json.preferences.rowHeight, 48);
  await evaluate('(() => { const s = document.querySelector("#set-font-size"); s.value = "16"; s.dispatchEvent(new Event("change")); })()');
  await delay(200);
  assert.equal((await apiJson('/api/settings')).json.preferences.fontSize, 16);
  await evaluate('document.querySelector("#set-python").click()');
  await delay(200);
  assert.equal((await apiJson('/api/settings')).json.pythonEnabled, true);
  await evaluate('(() => { const s = document.querySelector("#set-default-segments"); s.value = "2"; s.dispatchEvent(new Event("change")); })()');
  await delay(200);
  assert.equal((await apiJson('/api/settings')).json.defaultSegments, 2);
  await evaluate('document.querySelector("#close-settings").click()');
  // reload persistence
  await window.reload();
  await wait('document.querySelectorAll(".job:not([hidden])").length >= 4');
  await evaluate('document.querySelector("#tb-settings").click()');
  await wait('document.querySelector("#settings-dialog").open === true');
  assert.equal(await evaluate('document.querySelector("#set-default-queue").value'), 'video');
  assert.equal(await evaluate('document.querySelector("#set-default-segments").value'), '2');
  assert.equal(await evaluate('document.querySelector("#set-window-start").value'), '23:00');
  assert.equal(await evaluate('document.querySelector("#set-window-stop").value'), '06:00');
  assert.equal(await evaluate('document.querySelector("#set-row-height").value'), '48');
  assert.equal(await evaluate('document.querySelector("#set-font-size").value'), '16');
  assert.equal(await evaluate('document.querySelector("#set-python").checked'), true);
  // settings-page speed limit input (regression: it was shadowed by a duplicate id, so it never populated or applied)
  assert.equal(await evaluate('document.querySelector("#set-global-limit").value'), '1024', 'settings speed limit input is populated from saved settings');
  await evaluate('(() => { const s = document.querySelector("#set-global-limit"); s.value = "100"; s.dispatchEvent(new Event("change")); })()');
  let limitNow = null;
  for (let attempt = 0; attempt < 30; attempt++) {
    limitNow = (await apiJson('/api/settings')).json.speedLimit;
    if (limitNow === 102400) break;
    await delay(50);
  }
  assert.equal(limitNow, 102400, 'settings speed limit input applies the limit');
  await evaluate('(() => { const s = document.querySelector("#set-global-limit"); s.value = "0"; s.dispatchEvent(new Event("change")); })()');
  for (let attempt = 0; attempt < 30; attempt++) {
    limitNow = (await apiJson('/api/settings')).json.speedLimit;
    if (limitNow === 0) break;
    await delay(50);
  }
  assert.equal(limitNow, 0, 'settings speed limit input removes the limit');
  await evaluate('document.querySelector("#reset-settings").click()');
  await wait('[...document.querySelectorAll("#confirm-dialog[open] #confirm-accept")].some(b => b.textContent === "Reset")');
  await evaluate('[...document.querySelectorAll("#confirm-dialog[open] #confirm-accept")].find(b => b.textContent === "Reset").click()');
  await wait('document.querySelector("#settings-status").textContent.includes("restored")');
  const reset = (await apiJson('/api/settings')).json;
  assert.equal(reset.defaultQueue, 'main');
  assert.equal(reset.defaultSegments, 4);
  assert.equal(reset.speedLimit, 0);
  assert.equal(reset.overwriteMode, 'rename');
  assert.equal(reset.pythonEnabled, false, 'reset must not enable the Python booster');
  assert.equal(reset.autoPause.enabled, false);
  assert.equal(reset.preferences.toastDuration, 6);
  assert.equal(reset.preferences.toastPosition, 'top');
  assert.equal(reset.preferences.silent, false);
  assert.equal(reset.preferences.rowHeight, 56);
  assert.equal(reset.preferences.fontSize, 14);
  await evaluate('document.querySelector("#close-settings").click()');
  results.settingsPanel = true;
  results.settingsPersistence = true;
  results.settingsReset = true;

  // --- Phase 15: scheduler (add task -> API -> clear)
  await evaluate('document.querySelector("#tb-scheduler").click()');
  assert.equal(await evaluate('document.querySelector("#scheduler-dialog").open'), true);
  await evaluate('(() => { const d = document.querySelector("#task-date"); d.value = "2026-12-01"; const t = document.querySelector("#task-time"); t.value = "03:15"; const a = document.querySelector("#task-action"); a.value = "pause"; const r = document.querySelector("#task-repeat"); r.value = "daily"; const e = document.querySelector("#task-enabled"); e.checked = true; document.querySelector("#task-save").click(); })()');
  await wait('document.querySelector("#scheduler-status").textContent.includes("Task saved")');
  const tasks = (await apiJson('/api/scheduler')).json.tasks;
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].action, 'pause');
  assert.equal(tasks[0].repeat, 'daily');
  assert.equal(tasks[0].enabled, true);
  assert.ok((await evaluate('document.querySelector("#sched-tasks").textContent')).length > 0, 'task list renders the saved task');
  await evaluate('document.querySelector("#task-clear").click()');
  await delay(200);
  assert.equal(await evaluate('document.querySelector("#task-time").value'), '22:00', 'clear form resets the time');
  assert.ok(await evaluate('document.querySelector("#task-date").value.length > 0'), 'clear form resets the date');
  assert.equal((await apiJson('/api/scheduler')).json.tasks.length, 1, 'clear form does not delete saved tasks');
  await evaluate('document.querySelector("#sched-tasks .task-actions [data-action=remove]").click()');
  await wait('[...document.querySelectorAll("#confirm-dialog[open] #confirm-accept")].some(b => b.textContent === "Delete")');
  await evaluate('[...document.querySelectorAll("#confirm-dialog[open] #confirm-accept")].find(b => b.textContent === "Delete").click()');
  await wait('document.querySelector("#sched-tasks").textContent.includes("No tasks yet")');
  assert.equal((await apiJson('/api/scheduler')).json.tasks.length, 0);
  await evaluate('document.querySelector("#close-scheduler").click()');
  results.scheduler = true;

  // --- Phase 16: queue manager (create -> pause/start -> limit -> delete)
  await evaluate('document.querySelector(".menu-item[data-menu=tools] .menu-title").click()');
  await evaluate('document.querySelector("#menu-queue-manager").click()');
  assert.equal(await evaluate('document.querySelector("#queue-manager-dialog").open'), true);
  await evaluate('(() => { const n = document.querySelector("#qm-new-name"); n.value = "audit-q"; document.querySelector("#qm-create").click(); })()');
  await wait('document.querySelector("#qm-list").textContent.includes("audit-q")');
  assert.ok((await apiJson('/api/queues')).json.queues['audit-q'], 'queue persisted server-side');
  await evaluate('[...document.querySelectorAll("#qm-list button, #qm-list [role=option]")].find(b => b.textContent.includes("audit-q")).click()');
  await evaluate('document.querySelector("#qm-pause").click()');
  await delay(300);
  assert.equal((await apiJson('/api/queues')).json.queues['audit-q'].paused, true);
  await evaluate('document.querySelector("#qm-start").click()');
  await delay(300);
  assert.equal((await apiJson('/api/queues')).json.queues['audit-q'].paused, false);
  await evaluate('(() => { const s = document.querySelector("#qm-max"); s.value = "2"; s.dispatchEvent(new Event("change")); })()');
  await delay(300);
  assert.equal((await apiJson('/api/queues')).json.queues['audit-q'].maxDownloads, 2);
  await evaluate('document.querySelector("#qm-delete").click()');
  await wait('[...document.querySelectorAll("#confirm-dialog[open] #confirm-accept")].some(b => b.textContent === "Delete")');
  await evaluate('[...document.querySelectorAll("#confirm-dialog[open] #confirm-accept")].filter(b => b.textContent === "Delete").pop().click()');
  await delay(1500);
  const queueState = await evaluate('({ status: document.querySelector("#qm-status").textContent, list: document.querySelector("#qm-list").textContent, toasts: [...document.querySelectorAll(".toast")].map(t => t.textContent) })');
  assert.equal(queueState.list.includes('audit-q'), false, 'queue still listed after delete: ' + JSON.stringify(queueState));
  assert.equal((await apiJson('/api/queues')).json.queues['audit-q'], undefined);
  await evaluate('document.querySelector("#close-queue-manager").click()');
  results.queueManager = true;

  // --- Phase 17: site grabber (crawl -> results -> download)
  await evaluate('document.querySelector("#tb-grabber").click()');
  assert.equal(await evaluate('document.querySelector("#grabber-dialog").open'), true);
  await evaluate(`(() => { const u = document.querySelector("#grab-url"); u.value = ${JSON.stringify(fixtureBase + '/page1.html')}; document.querySelector("#grab-depth").value = "1"; document.querySelector("#grab-start").click(); })()`);
  await wait('document.querySelectorAll("#grab-results .grab-item").length >= 1', 20000);
  const grabText = await evaluate('document.querySelector("#grab-results").textContent');
  assert.ok(grabText.includes('img.png'), 'crawl lists resources from the start page: ' + grabText);
  assert.ok(grabText.includes('img2.png'), 'crawl follows links one level deep: ' + grabText);
  await evaluate('document.querySelector("#grab-select-all").click()');
  await wait('document.querySelector("#grab-download").disabled === true');
  await evaluate('document.querySelector("#grab-select-all").click()');
  await wait('document.querySelector("#grab-download").disabled === false');
  await evaluate('document.querySelector("#grab-download").click()');
  await wait(`!!(${rowByTitle('img.png')})`, 20000);
  await wait(`(${rowStatus('img.png')}) === "completed"`, 20000);
  assert.deepEqual(await readFile(join(root, 'img.png')), img);
  await evaluate('document.querySelector("#close-grabber").click()');
  results.grabber = true;

  // --- Phase 18: progress dialog (open, pause, open-folder, cancel-with-confirm)
  const progressId = '00000000-0000-0000-0000-000000000007';
  running.manager.jobs.set(progressId, { id: progressId, name: 'progress-ui.bin', url: fixtureBase + '/small', mode: 'direct', status: 'downloading', queue: 'main', category: 'other', createdAt: Date.now(), received: 65536, total: 262144, parts: [{ start: 0, end: 262143, done: 65536 }] });
  await wait(`!!(${rowByTitle('progress-ui.bin')})`);
  await evaluate(`${rowByTitle('progress-ui.bin')}.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))`);
  await wait('document.querySelector("#progress-dialog").open === true');
  assert.equal(await evaluate('document.querySelector("#progress-name").textContent'), 'progress-ui.bin');
  assert.ok(await evaluate('!!document.querySelector("#progress-meter") && !!document.querySelector("#progress-chart") && !!document.querySelector("#progress-segments")'));
  assert.equal(await evaluate('document.querySelector("#progress-open-folder").disabled'), true, 'open folder stays disabled while the file is incomplete');
  await evaluate('document.querySelector("#progress-pause").click()');
  await wait(`(${rowStatus('progress-ui.bin')}) === "paused"`);
  for (const close of ['close-confirm', 'cancel-confirm', 'escape', 'backdrop']) {
    await evaluate('document.querySelector("#progress-cancel").click()');
    await wait('document.querySelector("#confirm-dialog").open');
    assert.equal(await evaluate('document.activeElement.id'), 'cancel-confirm');
    if (close === 'escape') {
      await evaluate('document.querySelector("#confirm-dialog").dispatchEvent(new Event("cancel", { cancelable: true }))');
    } else if (close === 'backdrop') {
      await evaluate('document.querySelector("#confirm-dialog").dispatchEvent(new MouseEvent("click", { clientX: -1 }))');
    } else {
      await evaluate('document.getElementById("' + close + '").click()');
    }
    assert.equal(await evaluate('document.querySelector("#confirm-dialog").open'), false);
    assert.equal(await evaluate('document.querySelector("#progress-dialog").open'), true);
    assert.ok(running.manager.jobs.has(progressId));
  }
  await evaluate('document.querySelector("#progress-cancel").click()');
  await wait('[...document.querySelectorAll("#confirm-dialog[open] #confirm-accept")].some(b => b.textContent === "Remove")');
  await evaluate('[...document.querySelectorAll("#confirm-dialog[open] #confirm-accept")].filter(b => b.textContent === "Remove").pop().click()');
  await wait('document.querySelector("#progress-dialog").open === false');
  await wait(`!(${rowByTitle('progress-ui.bin')})`);
  // reveal path on a completed job (Downloads menu -> Open folder)
  await evaluate(`${rowByTitle('ui-add.bin')}.querySelector(".job-check").click()`);
  await evaluate('document.querySelector(".menu-item[data-menu=downloads] .menu-title").click()');
  await evaluate('document.querySelector("#menu-open-folder").click()');
  for (let attempt = 0; attempt < 60 && !revealCalls.some(path => path.endsWith('ui-add.bin')); attempt++) await delay(50);
  assert.ok(revealCalls.some(path => path.endsWith('ui-add.bin')), 'reveal called with the completed job path');
  results.progressDialog = true;

  // --- Phase 19: bulk toolbar actions (select-all, pause, resume, delete-all)
  const rowsBefore = await evaluate('document.querySelectorAll(".job:not([hidden])").length');
  assert.ok(rowsBefore >= 8, 'expected several rows before bulk actions, got ' + rowsBefore);
  await evaluate('document.querySelector("#select-all").click()');
  await wait('document.querySelectorAll("#jobs .job.selected").length > 0');
  await evaluate('document.querySelector("#tb-pause").click()');
  await delay(300);
  await evaluate('document.querySelector("#select-all").click()');
  await evaluate('document.querySelector("#tb-resume").click()');
  await delay(300);
  await evaluate('document.querySelector("#tb-delete-all").click()');
  await wait('[...document.querySelectorAll("#confirm-dialog[open] #confirm-accept")].some(b => b.textContent.includes("Delete"))');
  await evaluate('[...document.querySelectorAll("#confirm-dialog[open] #confirm-accept")].filter(b => b.textContent.includes("Delete")).pop().click()');
  await delay(2000);
  await wait('document.querySelectorAll(".job:not([hidden])").length === 0');
  assert.equal(await evaluate('document.querySelector("#empty-state").hidden'), false);
  assert.equal(await evaluate('document.querySelector("#count").textContent'), '0 files');
  assert.deepEqual(await readFile(join(root, 'ui-add.bin')), fixture, 'finished files stay on disk after delete-all');
  results.bulkActions = true;

  // --- Phase 20: keyboard shortcuts (Ctrl+N, Escape) and window controls
  window.show();
  window.focus();
  window.webContents.focus();
  await delay(500);
  window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'N', modifiers: ['control'] });
  window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'N', modifiers: ['control'] });
  await wait('document.querySelector("#add-dialog").open === true');
  window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
  window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
  await wait('document.querySelector("#add-dialog").open === false');
  await evaluate('document.querySelector("#win-maximize").click()');
  for (let attempt = 0; attempt < 80 && !window.isMaximized(); attempt++) await delay(50);
  assert.equal(window.isMaximized(), true);
  await evaluate('document.querySelector("#win-maximize").click()');
  for (let attempt = 0; attempt < 80 && window.isMaximized(); attempt++) await delay(50);
  assert.equal(window.isMaximized(), false);
  await evaluate('document.querySelector("#win-minimize").click()');
  for (let attempt = 0; attempt < 80 && !window.isMinimized(); attempt++) await delay(50);
  assert.equal(window.isMinimized(), true);
  window.restore();
  results.keyboardAndWindowControls = true;

  // --- Phase 21: remaining menu entries open/close their dialogs
  const menuDialog = async (menu, entry, dialogId, closeId) => {
    await evaluate(`document.querySelector(".menu-item[data-menu=${menu}] .menu-title").click()`);
    await evaluate(`document.querySelector("#${entry}").click()`);
    assert.equal(await evaluate(`document.querySelector("#${dialogId}").open`), true, entry + ' opens ' + dialogId);
    await evaluate(`document.querySelector("#${closeId}").click()`);
    assert.equal(await evaluate(`document.querySelector("#${dialogId}").open`), false);
  };
  await menuDialog('file', 'menu-batch', 'batch-dialog', 'close-batch');
  await menuDialog('tools', 'menu-scheduler', 'scheduler-dialog', 'close-scheduler');
  await menuDialog('tools', 'menu-grabber', 'grabber-dialog', 'close-grabber');
  await menuDialog('tools', 'menu-speed-limit', 'speed-dialog', 'close-speed');
  await menuDialog('tools', 'menu-history', 'history-dialog', 'close-history');
  await menuDialog('help', 'menu-about', 'about-dialog', 'close-about');
  await menuDialog('help', 'menu-docs', 'docs-dialog', 'close-docs');
  results.menuEntries = true;

  // --- Phase 22: history (search, filter, CSV export, clear)
  await evaluate('document.querySelector("#tb-history").click()');
  await wait('document.querySelector("#history-dialog").open === true && document.querySelectorAll("#history-list .history-row").length >= 1', 20000);
  const historyCount = await evaluate('document.querySelectorAll("#history-list .history-row").length');
  await evaluate('(() => { const s = document.querySelector("#history-search"); s.value = "clipboard"; s.dispatchEvent(new Event("input")); })()');
  await wait('document.querySelectorAll("#history-list .history-row").length >= 1');
  await evaluate('(() => { const s = document.querySelector("#history-search"); s.value = ""; s.dispatchEvent(new Event("input")); })()');
  const csvPromise = captureDownload('pidm-history.csv');
  await evaluate('document.querySelector("#history-export").click()');
  await csvPromise;
  const analyticsJson = captureDownload('pidm-analytics-');
  await evaluate('document.querySelector("#open-analytics").click()');
  await wait('document.querySelector("#analytics-dialog").open === true');
  await evaluate('document.querySelector("#export-json").click()');
  await analyticsJson;
  await evaluate('document.querySelector("#close-analytics").click()');
  await wait('document.querySelector("#history-dialog").open === true');
  await evaluate('document.querySelector("#history-clear").click()');
  await wait('[...document.querySelectorAll("#confirm-dialog[open] #confirm-accept")].some(b => b.textContent.includes("Clear history"))');
  await evaluate('[...document.querySelectorAll("#confirm-dialog[open] #confirm-accept")].find(b => b.textContent.includes("Clear history")).click()');
  await wait('document.querySelectorAll("#history-list .history-row").length === 0');
  assert.ok(historyCount >= 3, 'expected terminal events in history, got ' + historyCount);
  await evaluate('document.querySelector("#close-history").click()');
  results.history = true;
  results.analyticsExports = true;

  const total = Object.keys(results).length;
  console.log(JSON.stringify({ ...results, totalChecks: total, screenshots: false }));
  window.destroy();
  await new Promise(resolve => server.close(resolve));
  fixtureServer.closeAllConnections();
  await new Promise(resolve => fixtureServer.close(resolve));
  await rm(root, { recursive: true, force: true });
  app.quit();
}).catch(error => {
  console.error(error);
  window?.destroy();
  server?.close();
  app.exit(1);
});
