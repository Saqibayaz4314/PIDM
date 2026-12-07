const { app, BrowserWindow } = require('electron');
const { mkdirSync } = require('node:fs');
const { mkdtemp, writeFile, mkdir, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const assert = require('node:assert/strict');
const project = join(__dirname, '..');
const profile = join(project, '.cache', 'ui-preview-profile');
mkdirSync(profile, { recursive: true });
app.setPath('userData', profile);
let server;
let root;
let window;
async function writeWithRetry(path, data) {
  for (let attempt = 0; ; attempt++) {
    try {
      await writeFile(path, data);
      return;
    } catch (error) {
      if (error.code !== 'EBUSY' && error.code !== 'EPERM' || attempt >= 20) throw error;
      await new Promise(complete => setTimeout(complete, 150));
    }
  }
}
async function forceFrame() {
  const [width, height] = window.getSize();
  window.setSize(width, height + 1);
  window.setSize(width, height);
  await new Promise(complete => setTimeout(complete, 200));
}
app.whenReady().then(async () => {
  root = await mkdtemp(join(tmpdir(), 'pidm-ui-'));
  const { startServer } = await import('../src/server.js');
  const running = await startServer({ root, listenPort: 0 });
  server = running.server;
  const now = Date.now();
  const samples = [
    { id: '00000000-0000-0000-0000-000000000001', name: 'Design systems — session 04.mp4', url: 'https://video.example.com/watch/session04', mode: 'video', quality: 1080, status: 'downloading', queue: 'main', category: 'videos', createdAt: now - 3600000, received: 27472691, total: 98985574, parts: [] },
    { id: '00000000-0000-0000-0000-000000000002', name: 'Brand assets.zip', url: 'https://files.example.com/brand-assets.zip', mode: 'direct', status: 'completed', queue: 'main', category: 'archives', createdAt: now - 7200000, received: 15518924, total: 15518924, parts: [] },
    { id: '00000000-0000-0000-0000-000000000003', name: 'Workshop recording.mp4', url: 'https://video.example.com/workshop', mode: 'video', quality: 720, status: 'paused', queue: 'video', category: 'videos', createdAt: now - 10800000, received: 11534336, total: 90177536, parts: [] },
    { id: '00000000-0000-0000-0000-000000000004', name: 'Product reference.pdf', url: 'https://files.example.com/reference.pdf', mode: 'direct', status: 'failed', queue: 'main', category: 'documents', createdAt: now - 14400000, received: 0, total: null, error: 'The server declined the request (HTTP 403). Check the source link and retry.', parts: [] }
  ];
  for (const sample of samples) running.manager.jobs.set(sample.id, sample);
  window = new BrowserWindow({ show: false, width: 1280, height: 880, backgroundColor: '#f5f6f9', webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  await window.loadURL(running.url);
  const evaluate = code => window.webContents.executeJavaScript(code);
  const wait = async expression => {
    for (let attempt = 0; attempt < 80; attempt++) {
      if (await evaluate(expression)) return;
      await new Promise(complete => setTimeout(complete, 50));
    }
    throw new Error('UI condition timed out: ' + expression);
  };
  const visibleRows = `[...document.querySelectorAll('#jobs .job:not([hidden])')].sort((a, b) => parseFloat(a.style.top) - parseFloat(b.style.top))`;
  await wait('document.querySelectorAll(".job:not([hidden])").length === 4');
  // no dialog may render at load (regression: dialogs stacked visible at startup)
  assert.equal(await evaluate('document.querySelectorAll("dialog[open]").length'), 0);
  assert.equal(await evaluate('[...document.querySelectorAll("dialog.dialog")].filter(d => getComputedStyle(d).display !== "none").length'), 0);
  // header, menu bar, toolbar
  assert.equal(await evaluate('document.querySelectorAll(".menu-item").length'), 5);
  assert.ok((await evaluate('document.querySelector(".tb-version").textContent')).length > 0);
  for (const id of ['tb-add-url', 'tb-batch', 'tb-resume', 'tb-pause', 'tb-stop', 'tb-stop-all', 'tb-delete', 'tb-delete-all', 'tb-scheduler', 'tb-grabber', 'tb-settings', 'tb-history']) {
    assert.ok(await evaluate('!!document.querySelector("#' + id + '")'), 'toolbar button ' + id);
  }
  assert.ok(await evaluate('!!document.querySelector("#sb-status") && !!document.querySelector("#speed-text") && !!document.querySelector("#mini-graph")'));
  // menu bar interaction: File menu opens and Add URL entry works
  await evaluate('document.querySelector(".menu-item[data-menu=file] .menu-title").click()');
  assert.equal(await evaluate('document.querySelector(".menu-item[data-menu=file] .menu-drop").hidden'), false);
  assert.ok((await evaluate('document.querySelector(".menu-item[data-menu=file] .menu-drop").textContent')).includes('Add URL'));
  await evaluate('document.querySelector("#menu-add-url").click()');
  await wait('document.querySelector("#add-dialog").open === true');
  await evaluate('document.querySelector("#close-add").click()');
  assert.equal(await evaluate('document.querySelector("#add-dialog").open'), false);
  // theme switching + screenshots
  const output = join(project, 'ui-preview');
  await mkdir(output, { recursive: true });
  for (const theme of ['light', 'dark']) {
    await evaluate('document.querySelector("[data-theme-choice=' + theme + ']").click()');
    assert.equal(await evaluate('document.documentElement.dataset.theme'), theme);
    assert.equal(await evaluate('localStorage.getItem("pidm-theme")'), theme);
    assert.equal(await evaluate('getComputedStyle(document.body).backgroundColor'), theme === 'light' ? 'rgb(244, 247, 252)' : 'rgb(13, 21, 38)');
    assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth'));
    await new Promise(complete => setTimeout(complete, 120));
    await forceFrame();
    await writeWithRetry(join(output, 'pidm-' + theme + '.png'), (await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG());
  }
  // sortable columns (visual order = style.top order under virtualization)
  await evaluate('document.querySelector(".col[data-sort=name]").click()');
  assert.equal(await evaluate('(' + visibleRows + ')[0].querySelector(".file-title").textContent'), 'Brand assets.zip');
  assert.equal(await evaluate('document.querySelector(".col[data-sort=name] .sort-arrow").textContent'), '▲');
  await evaluate('document.querySelector(".col[data-sort=name]").click()');
  assert.equal(await evaluate('(' + visibleRows + ')[0].querySelector(".file-title").textContent'), 'Workshop recording.mp4');
  assert.equal(await evaluate('document.querySelector(".col[data-sort=name] .sort-arrow").textContent'), '▼');
  assert.equal(await evaluate('document.querySelectorAll(".col[data-sort]").length'), 8);
  // context menu → properties dialog (visual first row, not DOM first)
  await evaluate('(' + visibleRows + ')[0].querySelector("[data-action=menu]").click()');
  assert.equal(await evaluate('document.querySelector("#context-menu").hidden'), false);
  assert.ok((await evaluate('document.querySelector("#context-menu").textContent')).includes('Copy URL'));
  assert.ok((await evaluate('document.querySelector("#context-menu").textContent')).includes('Properties'));
  await evaluate('[...document.querySelectorAll("#context-menu button")].find(b => b.textContent === "Properties").click()');
  assert.equal(await evaluate('document.querySelector("#properties-dialog").open'), true);
  assert.equal(await evaluate('document.querySelector("#properties-title").textContent'), 'Workshop recording.mp4');
  assert.ok(await evaluate('document.querySelectorAll("#properties-list .property-label").length >= 8'));
  await evaluate('document.querySelector("#close-properties").click()');
  // row pause action + row identity stability
  await evaluate('window.previewRow = document.querySelector("[data-id=\\"00000000-0000-0000-0000-000000000001\\"]"); previewRow.querySelector("[data-action=pause]").click()');
  await wait('document.querySelector("[data-id=\\"00000000-0000-0000-0000-000000000001\\"]").dataset.status === "paused"');
  assert.ok(await evaluate('previewRow === document.querySelector("[data-id=\\"00000000-0000-0000-0000-000000000001\\"]")'));
  // sidebar filters with live counts
  await evaluate('document.querySelector("[data-filter=paused]").click()');
  await wait('document.querySelectorAll(".job:not([hidden])").length === 2');
  assert.equal(await evaluate('document.querySelector("#count").textContent'), '2 files');
  assert.equal(await evaluate('document.querySelector("[data-count=paused]").textContent'), '2');
  await evaluate('document.querySelector("[data-filter=all]").click()');
  await wait('document.querySelectorAll(".job:not([hidden])").length === 4');
  // search + empty state
  await evaluate('const search = document.querySelector("#search"); search.value = "no-such-file"; search.dispatchEvent(new Event("input"))');
  await wait('document.querySelectorAll(".job:not([hidden])").length === 0');
  assert.equal(await evaluate('document.querySelector("#empty-state").hidden'), false);
  await evaluate('document.querySelector("#search-clear").click()');
  await wait('document.querySelectorAll(".job:not([hidden])").length === 4');
  // integration dialog
  await evaluate('document.querySelector("[data-open-integration]").click()');
  assert.equal(await evaluate('document.querySelector("#integration-dialog").open'), true);
  await evaluate('document.querySelector("#close-integration").click()');
  assert.equal(await evaluate('document.querySelector("#integration-dialog").open'), false);
  // completion dialog on queued → completed transition (startAt in the future keeps the engine from picking it up)
  const transitionId = '00000000-0000-0000-0000-000000000005';
  running.manager.jobs.set(transitionId, { id: transitionId, name: 'finished-samples.pdf', url: 'https://files.example.com/finished.pdf', mode: 'direct', status: 'queued', queue: 'main', category: 'documents', createdAt: Date.now(), startAt: Date.now() + 3600000, received: 0, total: null, parts: [] });
  await wait('document.querySelectorAll(".job:not([hidden])").length === 5');
  running.manager.jobs.get(transitionId).status = 'completed';
  running.manager.jobs.get(transitionId).received = 4096;
  running.manager.jobs.get(transitionId).total = 4096;
  await wait('document.querySelector("#completed-dialog").open === true');
  assert.equal(await evaluate('document.querySelector("#completed-title").textContent'), 'finished-samples.pdf');
  await evaluate('document.querySelector("#close-completed").click()');
  // diagnostics dialog
  assert.ok(await evaluate('!!document.querySelector("#checksum")'));
  await evaluate('document.querySelector("#open-diagnostics").click()');
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await evaluate('document.querySelectorAll("#diagnostics-list .property-label").length > 5')) break;
    await new Promise(complete => setTimeout(complete, 50));
  }
  assert.equal(await evaluate('document.querySelector("#diagnostics-dialog").open'), true);
  const diagnosticsText = await evaluate('document.querySelector("#diagnostics-list").textContent');
  assert.ok(diagnosticsText.includes('PIDM version'));
  assert.ok(diagnosticsText.includes('FFmpeg'));
  assert.ok(diagnosticsText.includes('Torrent engine'));
  assert.ok(diagnosticsText.includes('Total transferred'));
  assert.equal(await evaluate('document.querySelectorAll("#diagnostics-list .status-chip").length'), 4);
  await evaluate('document.querySelector("#close-diagnostics").click()');
  // analytics dashboard
  await evaluate('document.querySelector("#open-analytics").click()');
  await wait('document.querySelectorAll("#analytics-summary .analytics-chip").length === 4');
  assert.equal(await evaluate('document.querySelector("#analytics-dialog").open'), true);
  assert.equal(await evaluate('document.querySelectorAll("#daily-chart .chart-column").length'), 14);
  const chips = await evaluate('[...document.querySelectorAll("#analytics-summary .analytics-chip")].map(c => c.textContent)');
  assert.ok(chips.some(text => text.includes('Total downloaded')));
  assert.ok(chips.some(text => text.includes('Success rate')));
  assert.ok(await evaluate('!!document.querySelector("#export-csv") && !!document.querySelector("#export-json")'));
  await evaluate('document.querySelector("#close-analytics").click()');
  // settings dialog with persisted preferences
  assert.equal(await evaluate('document.querySelectorAll("[data-theme-choice]").length'), 9, 'header + view menu + settings theme choices');
  await evaluate('document.querySelector("#open-settings").click()');
  await wait('document.querySelector("#settings-dialog").open === true && document.querySelectorAll("#set-default-queue option").length >= 4');
  assert.equal(await evaluate('document.querySelector("#set-default-segments").value'), '4');
  assert.equal(await evaluate('document.querySelector("#set-window-start").value'), '22:00');
  await evaluate('const s = document.querySelector("#set-default-segments"); s.value = "2"; s.dispatchEvent(new Event("change"))');
  await wait('document.querySelector("#settings-status").textContent.length > 0');
  const persisted = await evaluate(`(async () => { const token = document.body.dataset.token; const res = await fetch('/api/settings', { headers: { 'X-Download-Token': token } }); return (await res.json()).defaultSegments; })()`);
  assert.equal(persisted, 2);
  await evaluate('document.querySelector("#set-close-to-tray").click()');
  await wait('document.querySelector("#settings-status").textContent.length > 0');
  await evaluate('document.querySelector("#close-settings").click()');
  assert.equal(await evaluate('document.querySelector("#settings-dialog").open'), false);
  // compact layout screenshot
  await window.setSize(860, 820);
  assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth'));
  await forceFrame();
  await writeWithRetry(join(output, 'pidm-compact.png'), (await window.webContents.capturePage()).toPNG());
  // reload: theme persists server-side
  await window.reload();
  await wait('document.querySelectorAll(".job:not([hidden])").length === 5');
  assert.equal(await evaluate('document.documentElement.dataset.theme'), 'dark');
  console.log(JSON.stringify({ themes: ['light', 'dark'], themePersists: true, dialogsHiddenAtLoad: true, header: true, menuBar: true, toolbar: true, filters: true, search: true, integrationDialog: true, pauseAction: true, stableRows: true, compactLayout: true, sortableColumns: true, contextMenu: true, propertiesDialog: true, completionDialog: true, checksumField: true, diagnosticsDialog: true, analyticsDashboard: true, settingsDialog: true, screenshots: output }));
  window.destroy();
  await new Promise(complete => server.close(complete));
  await rm(root, { recursive: true, force: true });
  app.quit();
}).catch(async error => {
  console.error(error);
  window?.destroy();
  server?.close();
  app.exit(1);
});
