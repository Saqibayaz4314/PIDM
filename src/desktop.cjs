const { app, BrowserWindow, dialog, shell, Notification, clipboard, Tray, Menu, nativeImage, ipcMain, screen } = require('electron');
const { join, resolve } = require('node:path');
const { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync } = require('node:fs');

// The packaged smoke test owns an isolated profile and an ephemeral port.
const smokeRoot = process.env.PIDM_SMOKE_ROOT ? resolve(process.env.PIDM_SMOKE_ROOT) : null;
if (smokeRoot) {
  const profile = join(smokeRoot, 'profile');
  mkdirSync(profile, { recursive: true });
  app.setPath('userData', profile);
} else {
  app.setPath('userData', join(app.getPath('appData'), 'personal-downloader'));
}
app.setName('Ultra Download Manager');

let closeService;
let quitting = false;
let mainWindow;
let clipboardTimer;
let trayTimer;
let tray;
let stateTimer;
app.setAppUserModelId('com.personaldownloader.desktop');

const windowStateFile = join(app.getPath('userData'), 'window-state.json');
function loadWindowState() {
  try {
    const state = JSON.parse(readFileSync(windowStateFile, 'utf8'));
    if (Number.isInteger(state.width) && Number.isInteger(state.height) && state.width >= 820 && state.height >= 620) {
      const bounds = { width: state.width, height: state.height };
      if (Number.isInteger(state.x) && Number.isInteger(state.y)) {
        const visible = screen.getAllDisplays().some(display => {
          const area = display.workArea;
          return state.x < area.x + area.width - 40 && state.x + state.width > area.x + 40 && state.y >= area.y - 8 && state.y < area.y + area.height - 8;
        });
        if (visible) { bounds.x = state.x; bounds.y = state.y; }
      }
      return { ...bounds, maximized: Boolean(state.maximized) };
    }
  } catch { /* missing or corrupt state falls back to defaults */ }
  return null;
}
function saveWindowState(window) {
  try {
    if (!existsSync(app.getPath('userData'))) mkdirSync(app.getPath('userData'), { recursive: true });
    const bounds = window.getNormalBounds();
    const tmp = windowStateFile + '.tmp';
    writeFileSync(tmp, JSON.stringify({ ...bounds, maximized: window.isMaximized() }));
    renameSync(tmp, windowStateFile);
  } catch { /* best effort */ }
}

function formatBytes(value) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let size = value;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) { size /= 1024; unit++; }
  return `${size >= 100 ? Math.round(size) : size.toFixed(1)} ${units[unit]}`;
}

function showJobNotification(job, manager) {
  if (!Notification.isSupported() || manager.notifications === false) return;
  const done = job.status === 'completed';
  const notification = new Notification({
    title: done ? 'Download complete' : 'Download failed',
    body: done
      ? `"${job.name}" has finished${job.total ? ` (${formatBytes(job.total)})` : ''}`
      : `"${job.name}" failed: ${job.error || 'unknown error'}`,
    icon: join(__dirname, '../assets/pidm-64.png')
  });
  notification.on('click', () => {
    mainWindow?.show();
    mainWindow?.focus();
  });
  notification.show();
}

async function api(running, path, options = {}) {
  const response = await fetch(running.url + path, { ...options, headers: { 'X-Download-Token': running.token, 'Content-Type': 'application/json', ...options.headers } });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || 'HTTP ' + response.status);
  return result;
}

function createTray(running) {
  const image = nativeImage.createFromPath(join(__dirname, '../assets/pidm-16.png'));
  tray = new Tray(image);
  let lastActiveState = null;
  const refresh = async () => {
    try {
      const stats = running.manager.stats();
      const active = stats.totals.downloading + stats.totals.queued;
      tray.setToolTip(active
        ? `Ultra Download Manager — ${formatBytes(stats.speed)}/s · ${active} active`
        : 'Ultra Download Manager');
      const hasActive = active > 0;
      if (lastActiveState !== hasActive) {
        lastActiveState = hasActive;
        tray.setContextMenu(Menu.buildFromTemplate([
          { label: 'Show Main Window', click: () => { mainWindow?.show(); mainWindow?.focus(); } },
          { type: 'separator' },
          { label: 'Pause All', enabled: hasActive, click: () => api(running, 'api/jobs/pause-all', { method: 'POST' }).catch(() => {}) },
          { label: 'Resume All', click: () => api(running, 'api/jobs/resume-all', { method: 'POST' }).catch(() => {}) },
          { label: 'Open Download Folder', click: () => shell.openPath(running.manager.root) },
          { label: 'Settings', click: () => { mainWindow?.show(); mainWindow?.focus(); mainWindow?.webContents.send('pidm:open-settings'); } },
          { type: 'separator' },
          { label: 'Exit', click: () => app.quit() }
        ]));
      }
    } catch { /* tray refresh is best-effort */ }
  };
  refresh();
  trayTimer = setInterval(refresh, 2000);
  tray.on('click', () => {
    if (mainWindow?.isVisible() && !mainWindow.isMinimized()) mainWindow.hide();
    else { mainWindow?.show(); mainWindow?.focus(); }
  });
}

const primary = app.requestSingleInstanceLock();
if (!primary) app.quit();
app.on('second-instance', () => {
  if (mainWindow?.isMinimized()) mainWindow.restore();
  mainWindow?.show();
  mainWindow?.focus();
});

if (primary) app.whenReady().then(async () => {
  const { startServer } = await import('./server.js');
  const { runtimeResources } = await import('./resources.js');
  let previousJobs = new Map();
  const userData = app.getPath('userData');
  const running = await startServer({
    dataDir: userData,
    ...(smokeRoot ? { root: join(smokeRoot, 'downloads'), listenPort: 0 } : {}),
    allowPrivateUrls: process.env.PIDM_ALLOW_PRIVATE_URLS === '1',
    onAutoShutdown: async () => app.quit(),
    onOpenExtension: async () => {
      const error = await shell.openPath(runtimeResources().extension);
      if (error) throw new Error(error);
    },
    onOpenManager: async () => {
      if (mainWindow?.isMinimized()) mainWindow.restore();
      mainWindow?.show();
      mainWindow?.focus();
    },
    onReveal: async path => {
      const error = await shell.showItemInFolder(path);
      if (error) throw new Error(error);
    },
    onOpenFile: async path => {
      const error = await shell.openPath(path);
      if (error) throw new Error(error);
    },
    onLaunchAtLogin: enabled => { if (!smokeRoot) app.setLoginItemSettings({ openAtLogin: enabled }); },
    onChange: jobs => {
      const current = new Map();
      for (const job of jobs) {
        const before = previousJobs.get(job.id);
        if (!smokeRoot && before && before.status !== job.status && (job.status === 'completed' || job.status === 'failed')) showJobNotification(job, running.manager);
        current.set(job.id, job);
      }
      previousJobs = current;
    }
  });
  closeService = running.close;
  if (!smokeRoot) app.setLoginItemSettings({ openAtLogin: running.manager.launchAtLogin });
  const trustedOrigin = new URL(running.url).origin;
  const isTrustedSender = event => {
    if (!mainWindow || event.sender !== mainWindow.webContents) return false;
    try { return new URL(event.senderFrame?.url || event.sender.getURL()).origin === trustedOrigin; }
    catch { return false; }
  };
  ipcMain.handle('pidm:window', (event, action) => {
    if (!isTrustedSender(event)) return { ok: false };
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window) return { ok: false };
    if (action === 'minimize') window.minimize();
    else if (action === 'maximize' || action === 'maximize-toggle') window.isMaximized() ? window.unmaximize() : window.maximize();
    else if (action === 'close') window.close();
    else if (action === 'quit') app.quit();
    else if (action === 'state') return { maximized: window.isMaximized() };
    return { ok: true };
  });
  ipcMain.handle('pidm:pick-directory', async event => {
    if (!isTrustedSender(event)) return null;
    const window = BrowserWindow.fromWebContents(event.sender);
    const result = await dialog.showOpenDialog(window, { title: 'Choose destination folder', properties: ['openDirectory', 'createDirectory'], defaultPath: running.manager.root });
    return result.canceled ? null : result.filePaths[0] || null;
  });
  ipcMain.handle('pidm:open-settings', event => {
    if (!isTrustedSender(event)) return { ok: false };
    mainWindow?.webContents.send('pidm:open-settings');
    return { ok: true };
  });
  const restored = loadWindowState();
  const window = new BrowserWindow({
    width: restored?.width ?? 1240,
    height: restored?.height ?? 820,
    x: restored?.x,
    y: restored?.y,
    minWidth: 820,
    minHeight: 620,
    title: 'Ultra Download Manager',
    icon: join(__dirname, '../assets/pidm-256.png'),
    frame: false,
    autoHideMenuBar: true,
    backgroundColor: '#0d1526',
    webPreferences: { preload: join(__dirname, 'preload.cjs'), nodeIntegration: false, contextIsolation: true, sandbox: true }
  });
  mainWindow = window;
  if (restored?.maximized) window.maximize();
  window.on('maximize', () => window.webContents.send('pidm:maximized', true));
  window.on('unmaximize', () => window.webContents.send('pidm:maximized', false));
  const persistStateSoon = () => {
    clearTimeout(stateTimer);
    stateTimer = setTimeout(() => saveWindowState(window), 400);
  };
  window.on('resize', persistStateSoon);
  window.on('move', persistStateSoon);
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, targetUrl) => {
    try {
      if (new URL(targetUrl).origin !== trustedOrigin) event.preventDefault();
    } catch {
      event.preventDefault();
    }
  });
  await window.loadURL(running.url);
  if (!smokeRoot) createTray(running);
  if (running.manager.startMinimized) window.hide();
  window.on('close', event => {
    if (!quitting && running.manager.closeToTray) {
      event.preventDefault();
      window.hide();
    }
  });

  let lastClipboard = null;
  const pollClipboard = () => {
    if (running.manager.clipboardWatching === false) return;
    try {
      const url = clipboard.readText().trim();
      if (url && url !== lastClipboard && /^(?:https?:\/\/|ftps?:\/\/|magnet:\?)/i.test(url)) {
        lastClipboard = url;
        running.setClipboardCandidate(url);
      }
    } catch { /* clipboard unavailable */ }
  };
  if (smokeRoot) {
    writeFileSync(join(smokeRoot, 'ready.json'), JSON.stringify({ url: running.url, pid: process.pid }));
  } else {
    pollClipboard();
    clipboardTimer = setInterval(pollClipboard, 1500);
  }
}).catch(error => {
  console.error(error);
  if (!smokeRoot) dialog.showErrorBox('PIDM', error.code === 'EADDRINUSE' ? 'Another downloader is using the local connection. Close the other copy and open PIDM again.' : error.message);
  app.quit();
});

app.on('window-all-closed', () => app.quit());
app.on('before-quit', event => {
  clearInterval(clipboardTimer);
  clearInterval(trayTimer);
  clearTimeout(stateTimer);
  if (mainWindow) saveWindowState(mainWindow);
  tray?.destroy();
  if (!closeService || quitting) return;
  event.preventDefault();
  quitting = true;
  void closeService().then(() => app.quit()).catch(error => {
    quitting = false;
    dialog.showErrorBox('PIDM', 'Could not save downloads before closing: ' + error.message);
  });
});
