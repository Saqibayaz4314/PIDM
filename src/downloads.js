import { link, mkdir, open, rm, copyFile, stat, statfs, readdir, rename, cp, writeFile, readFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { basename, join, isAbsolute } from 'node:path';
import { homedir } from 'node:os';
import { randomUUID, createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { downloadMedia, discoverStreamInHtml, mediaMode, mediaInput, mediaSource, videoQuality, ffmpegAvailable } from './media.js';
import { probeFtp, downloadFtp } from './ftp.js';
import { TorrentEngine, isMagnetUrl, isTorrentUrl, parseMagnetInfo } from './torrent.js';
import { TransferPool, TransferError } from './transfer.js';
import { writeHistory, readHistory } from './history.js';
import { runtimeResources } from './resources.js';

const MAX_SEGMENTS = 8;
const ALLOWED_STATES = new Set(['queued', 'downloading', 'paused', 'completed', 'failed']);
const STORAGE = 'positioned-v1';
const startLock = Symbol('startLock');
const PYTHON_DOWNLOADER = runtimeResources().pythonDownloader;
const DEFAULT_QUEUES = {
  main: { paused: false, maxDownloads: 3, maxConnections: 8, priority: 0, sequential: true },
  video: { paused: false, maxDownloads: 1, maxConnections: 8, priority: 0, sequential: true },
  music: { paused: false, maxDownloads: 1, maxConnections: 8, priority: 0, sequential: true },
  night: { paused: true, maxDownloads: 2, maxConnections: 4, priority: 0, sequential: true }
};
export const BUILTIN_CATEGORIES = ['documents', 'music', 'videos', 'programs', 'archives', 'images', 'other'];
const CATEGORY_PATTERN = /^[a-z0-9][a-z0-9 -]{0,39}$/i;
const QUEUE_PATTERN = /^[a-z0-9][a-z0-9 -]{0,39}$/i;
const TASK_ACTIONS = new Set(['start', 'stop', 'pause', 'resume']);
const TASK_REPEATS = new Set(['once', 'daily', 'weekly']);
export const DEFAULT_PREFERENCES = { toastDuration: 6, toastPosition: 'top', silent: false, compact: false, fontSize: 14, rowHeight: 56 };

export function pauseWindowActive(now, window) {
  if (!window?.enabled) return false;
  const date = new Date(now);
  if (Array.isArray(window.days) && window.days.length && !window.days.includes(date.getDay())) return false;
  const [startHour, startMinute] = String(window.start || '22:00').split(':').map(Number);
  const [stopHour, stopMinute] = String(window.stop || '07:00').split(':').map(Number);
  const start = startHour * 60 + startMinute;
  const stop = stopHour * 60 + stopMinute;
  const current = date.getHours() * 60 + date.getMinutes();
  if (start === stop) return false;
  return start < stop ? current >= start && current < stop : current >= start || current < stop;
}

function safeName(value) {
  return String(value || 'download').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '').slice(0, 180) || 'download';
}
function nameFromUrl(url) {
  try { return safeName(decodeURIComponent(basename(new URL(url).pathname) || 'download')); }
  catch { return 'download'; }
}
function contentDispositionFilename(value) {
  if (!value) return null;
  const star = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/i.exec(value);
  if (star) {
    try { return decodeURIComponent(star[1].trim().replace(/^"|"$/g, '')); } catch {}
  }
  const plain = /filename\s*=\s*"?([^";]+)"?/i.exec(value);
  return plain ? plain[1].trim() : null;
}
const TYPE_EXTENSIONS = {
  'application/pdf': 'pdf', 'application/zip': 'zip', 'application/x-7z-compressed': '7z', 'application/x-rar-compressed': 'rar',
  'application/gzip': 'gz', 'application/x-tar': 'tar', 'application/x-bzip2': 'bz2', 'application/x-xz': 'xz',
  'application/json': 'json', 'application/xml': 'xml', 'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.ms-powerpoint': 'ppt', 'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/x-msdownload': 'exe', 'application/vnd.android.package-archive': 'apk',
  'text/plain': 'txt', 'text/csv': 'csv', 'text/html': 'html',
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg', 'image/avif': 'avif', 'image/bmp': 'bmp', 'image/x-icon': 'ico',
  'video/mp4': 'mp4', 'video/webm': 'webm', 'video/x-matroska': 'mkv', 'video/quicktime': 'mov',
  'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/flac': 'flac', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/webm': 'weba'
};
function nameForType(name, contentType) {
  const ext = TYPE_EXTENSIONS[contentType];
  if (!ext || /\.[a-z0-9]{1,5}$/i.test(name)) return null;
  return name + '.' + ext;
}
function segmentPlan(total, count, minimum) {
  const size = Math.max(minimum, Math.ceil(total / (count === 1 ? 1 : count * 2)));
  const parts = [];
  for (let start = 0; start < total; start += size) parts.push({ start, end: Math.min(total - 1, start + size - 1), done: 0 });
  return parts;
}

function formatBytes(value) {
  if (!Number.isFinite(value) || value < 0) return 'unknown size';
  const unit = Math.min(4, Math.max(0, Math.floor(Math.log(value) / Math.log(1024))));
  return (value / Math.pow(1024, unit)).toFixed(unit ? 1 : 0) + ' ' + ['B', 'KB', 'MB', 'GB', 'TB'][unit];
}
async function writeAt(handle, chunk, position) {
  let offset = 0;
  while (offset < chunk.length) {
    const { bytesWritten } = await handle.write(chunk, offset, chunk.length - offset, position + offset);
    if (!bytesWritten) throw new Error('Disk write did not make progress');
    offset += bytesWritten;
  }
}

function directRequestHeaders(job, extra = {}) {
  return {
    'Accept-Encoding': 'identity',
    ...(job.referer ? { Referer: job.referer } : {}),
    ...(job.origin ? { Origin: job.origin } : {}),
    ...(job.userAgent ? { 'User-Agent': job.userAgent } : {}),
    ...extra
  };
}

export class DownloadManager {
  constructor(root = join(homedir(), 'Downloads', 'Personal Downloader'), onChange, options = {}) {
    this.root = root;
    this.dataDir = options.dataDir || options.stateDir || root;
    this.dataRoot = this.dataDir;
    this.onChange = onChange;
    this.jobs = new Map();
    this.controllers = new Map();
    this.activeRuns = new Map();
    this.activeHosts = new Map();
    this.pendingSave = Promise.resolve();
    this.pool = new TransferPool(options.transfer);
    this.maxDownloads = options.maxDownloads ?? 3;
    this.maxPerHost = options.maxPerHost ?? 2;
    this.minimumChunk = options.minimumChunk ?? 256 * 1024;
    this.notifyInterval = options.notifyInterval ?? 250;
    this.lastNotify = 0;
    this.closing = false;
    this.starting = false;
    this.allowPrivateUrls = options.allowPrivateUrls === true;
    this.isUrlAllowed = typeof options.isUrlAllowed === 'function' ? options.isUrlAllowed : null;
    this.pythonEnabled = options.pythonEnabled === true;
    this.speedLimit = options.speedLimit ?? 0; // bytes per second, 0 = unlimited
    this.scheduleAt = options.scheduleAt ?? null; // timestamp to start all queued jobs
    this.autoShutdown = options.autoShutdown ?? false;
    this.queues = Object.fromEntries(Object.entries(DEFAULT_QUEUES).map(([name, settings]) => [name, { ...settings }]));
    this.stopAt = options.stopAt ?? null; // timestamp to pause all active jobs
    this.autoPause = options.autoPause ?? { enabled: false, start: '22:00', stop: '07:00', days: [] };
    this.notifications = options.notifications !== false;
    this.clipboardWatching = options.clipboardWatching !== false;
    this.theme = ['light', 'dark', 'system'].includes(options.theme) ? options.theme : 'system';
    this.defaultQueue = String(options.defaultQueue || 'main').slice(0, 40) || 'main';
    this.defaultSegments = Math.min(8, Math.max(1, Number(options.defaultSegments) || 4));
    this.categories = Array.isArray(options.categories) ? options.categories.map(String) : [];
    this.preferences = { ...DEFAULT_PREFERENCES };
    this.overwriteMode = 'rename';
    this.downloadDir = null;
    this.scheduledTasks = [];
    this.taskTimers = new Map();
    this.launchAtLogin = Boolean(options.launchAtLogin);
    this.startMinimized = Boolean(options.startMinimized);
    this.closeToTray = Boolean(options.closeToTray);
    this.torrentSeedRatio = Number.isFinite(Number(options.torrentSeedRatio)) ? Math.max(0, Number(options.torrentSeedRatio)) : 0;
    this.torrentUploadLimit = Number.isFinite(Number(options.torrentUploadLimit)) ? Math.max(0, Math.round(Number(options.torrentUploadLimit))) : 0;
    this.torrentEngine = new TorrentEngine({
      ...(options.torrent || {}),
      stateDir: join(this.dataDir, '.parts'),
      downloadDir: this.root,
      seedRatio: this.torrentSeedRatio,
      downloadLimit: this.speedLimit,
      uploadLimit: this.torrentUploadLimit
    });
    this.proxy = options.proxy && typeof options.proxy === 'object' ? {
      enabled: Boolean(options.proxy.enabled),
      type: options.proxy.type === 'socks5' ? 'socks5' : 'http',
      host: typeof options.proxy.host === 'string' ? options.proxy.host.trim() : '',
      port: Number(options.proxy.port) || 8080,
      auth: Boolean(options.proxy.auth),
      username: options.proxy.username || '',
      password: options.proxy.password || ''
    } : { enabled: false, type: 'http', host: '', port: 8080, auth: false, username: '', password: '' };
    if (this.proxy.enabled) this.pool.setProxy(this.proxy);
    this._autoPaused = new Set(); // ids paused by the recurring window, resumed when it ends
    this._queuePaused = new Set(); // ids paused by a queue pause, resumed when that queue is unpaused
    this._speedTimer = null;
    this._bandwidth = { total: 0, window: [], peak: 0, activeMs: 0, since: null };
    this.onAutoShutdown = options.onAutoShutdown;
    this.pendingSettingsSave = Promise.resolve();
    this.pendingAnalyticsSave = Promise.resolve();
    this.analytics = [];
    this.scheduleTimer = undefined;
    this.stopTimer = undefined;
    this.windowTimer = undefined;
    this.windowEndTimer = undefined;
    this.jobTimer = undefined;
    this.freeSpace = options.freeSpace ?? (async () => {
      try {
        const space = await statfs(this.root);
        return Number(space.bavail) * Number(space.bsize);
      } catch { return null; }
    });
  }

  async init() {
    const settingsShape = value => value && typeof value === 'object' && !Array.isArray(value);
    if (this.dataDir !== this.root) {
      try {
        await mkdir(this.dataDir, { recursive: true });
        for (const name of ['downloads.json', 'settings.json', 'analytics.json', '.api-token']) {
          const src = join(this.root, name);
          const dst = join(this.dataDir, name);
          await copyFile(src, dst, constants.COPYFILE_EXCL).catch(() => {});
          await rm(src, { force: true }).catch(() => {});
        }
      } catch { /* best-effort migration */ }
    }
    const anchor = await readHistory(this.dataDir, 'settings.json', {}, settingsShape);
    let recovered = anchor.recovered;
    const initial = anchor.value;
    const preferred = typeof initial.downloadDir === 'string' && initial.downloadDir && initial.downloadDir !== this.root ? initial.downloadDir : null;
    if (preferred) {
      try {
        await mkdir(join(this.dataDir, '.parts'), { recursive: true });
        await mkdir(preferred, { recursive: true });
        if (this.dataDir === this.root) {
          for (const name of ['downloads.json', 'settings.json', 'analytics.json']) {
            await copyFile(join(this.root, name), join(preferred, name), constants.COPYFILE_EXCL).catch(error => {
              if (error.code !== 'EEXIST' && error.code !== 'ENOENT') throw error;
            });
          }
        }
        this.root = preferred;
        if (!this.explicitDataDir) this.dataDir = preferred;
      } catch { /* keep the original folder when the preferred one is unusable */ }
    }
    await mkdir(join(this.dataDir, '.parts'), { recursive: true });
    await mkdir(this.root, { recursive: true });
    const stored = await readHistory(this.dataDir, 'downloads.json', [], Array.isArray);
    recovered ||= stored.recovered;
    for (const entry of stored.value) {
      if (!entry?.id || !ALLOWED_STATES.has(entry.status)) continue;
      if (entry.status === 'downloading' || entry.status === 'queued') entry.status = 'paused';
      entry.detail = entry.cleanupPending ? 'Downloaded. Temporary data cleanup will be retried when removing this entry.' : null;
      this.jobs.set(entry.id, entry);
    }
    const settingsStored = await readHistory(this.dataDir, 'settings.json', {}, settingsShape);
    recovered ||= settingsStored.recovered;
    const settings = settingsStored.value;
    this.speedLimit = Math.max(0, Number(settings.speedLimit) || 0);
    this.scheduleAt = Number.isFinite(settings.scheduleAt) ? settings.scheduleAt : null;
    this.autoShutdown = Boolean(settings.autoShutdown);
    const analyticsStored = await readHistory(this.dataDir, 'analytics.json', [], Array.isArray);
    recovered ||= analyticsStored.recovered;
    this.analytics = analyticsStored.value;
    for (const [name, value] of Object.entries(settings.queues || {})) {
      if (typeof value !== 'object' || value === null) continue;
      this.queues[name] = {
        paused: Boolean(value.paused),
        maxDownloads: Math.min(16, Math.max(1, Number(value.maxDownloads) || 1)),
        maxConnections: Number.isInteger(value.maxConnections) ? Math.min(16, Math.max(1, value.maxConnections)) : 8,
        priority: Number.isFinite(Number(value.priority)) ? Number(value.priority) : 0,
        sequential: value.sequential !== false
      };
    }
    if (settings.proxy && typeof settings.proxy === 'object') {
      this.proxy = {
        enabled: Boolean(settings.proxy.enabled),
        type: settings.proxy.type === 'socks5' ? 'socks5' : 'http',
        host: typeof settings.proxy.host === 'string' ? settings.proxy.host.trim() : '',
        port: Number.isInteger(settings.proxy.port) && settings.proxy.port >= 1 && settings.proxy.port <= 65535 ? settings.proxy.port : 8080,
        auth: Boolean(settings.proxy.auth),
        username: typeof settings.proxy.username === 'string' ? settings.proxy.username : '',
        password: typeof settings.proxy.password === 'string' ? settings.proxy.password : ''
      };
      this.pool.setProxy(this.proxy);
    }
    this.stopAt = Number.isFinite(settings.stopAt) ? settings.stopAt : null;
    if (settings.autoPause && typeof settings.autoPause === 'object') this.autoPause = { ...this.autoPause, ...settings.autoPause };
    this.notifications = settings.notifications === undefined ? this.notifications : Boolean(settings.notifications);
    this.clipboardWatching = settings.clipboardWatching === undefined ? this.clipboardWatching : Boolean(settings.clipboardWatching);
    if (['light', 'dark', 'system'].includes(settings.theme)) this.theme = settings.theme;
    if (typeof settings.defaultQueue === 'string') this.defaultQueue = settings.defaultQueue.slice(0, 40) || 'main';
    if (Number.isInteger(settings.defaultSegments)) this.defaultSegments = Math.min(8, Math.max(1, settings.defaultSegments));
    if (Array.isArray(settings.categories)) this.categories = [...new Set(settings.categories.map(String).filter(name => CATEGORY_PATTERN.test(name) && !BUILTIN_CATEGORIES.includes(name.toLowerCase())))];
    this.launchAtLogin = Boolean(settings.launchAtLogin);
    this.startMinimized = Boolean(settings.startMinimized);
    this.closeToTray = Boolean(settings.closeToTray);
    if (settings.preferences && typeof settings.preferences === 'object') this.preferences = { ...this.preferences, ...settings.preferences };
    this.overwriteMode = settings.overwriteMode === 'replace' ? 'replace' : 'rename';
    this.downloadDir = typeof settings.downloadDir === 'string' && settings.downloadDir ? settings.downloadDir : null;
    this.pythonEnabled = settings.pythonEnabled === undefined ? this.pythonEnabled : Boolean(settings.pythonEnabled);
    if (Number.isFinite(Number(settings.torrentSeedRatio))) this.torrentSeedRatio = Math.max(0, Math.min(10, Number(settings.torrentSeedRatio)));
    if (Number.isFinite(Number(settings.torrentUploadLimit))) this.torrentUploadLimit = Math.max(0, Math.round(Number(settings.torrentUploadLimit)));
    this.torrentEngine.downloadDir = this.root;
    void this.torrentEngine.setGlobalLimits({ downloadLimit: this.speedLimit, uploadLimit: this.torrentUploadLimit, seedRatio: this.torrentSeedRatio });
    if (Array.isArray(settings.scheduledTasks)) {
      this.scheduledTasks = settings.scheduledTasks.filter(task => task && typeof task === 'object' && typeof task.id === 'string' && TASK_ACTIONS.has(task.action) && TASK_REPEATS.has(task.repeat) && Number.isFinite(task.at));
    }
    for (const job of this.jobs.values()) job.queue ??= 'main';
    await this.persist();
    if (recovered) {
      // A quarantined file left the folder without a live copy. Rebuild valid
      // settings and analytics files now; the corrupt originals are preserved
      // as .corrupt-* backups next to them.
      await this.persistSettings();
      const writing = this.pendingAnalyticsSave.catch(() => {}).then(() => writeHistory(this.dataDir, JSON.stringify(this.analytics), 'analytics.json'));
      this.pendingAnalyticsSave = writing;
      await writing;
    }
    this.armSchedule();
    this.armStop();
    this.armWindow();
    this.armTasks();
  }

  list() {
    const now = Date.now();
    return [...this.jobs.values()].map(job => {
      const window = job._window = (job._window || []).filter(entry => now - entry.t <= 5000);
      const speed = job.mode === 'torrent' && job._torrentSpeed > 0 ? job._torrentSpeed : window.reduce((sum, entry) => sum + entry.b, 0) / 5;
      const eta = speed > 0 && job.total && job.received < job.total ? Math.ceil((job.total - job.received) / speed) : null;
      return {
        id: job.id, url: job.url, name: job.name, status: job.status, total: job.total, received: job.received,
        error: job.error, mode: job.mode, quality: job.quality, detail: job.detail,
        createdAt: job.createdAt ?? null, startedAt: job.startedAt ?? null, completedAt: job.completedAt ?? null,
        speed: job.status === 'downloading' ? Math.round(speed) : 0, eta,
        ranges: Boolean(job.ranges), finalUrl: job.finalUrl ?? null, checksum: job.checksum ?? null,
        queue: job.queue ?? 'main', priority: job.priority ?? 0, startAt: job.startAt ?? null,
        category: job.category ?? null, segments: job.segmentsRequested,
        torrent: job.torrent ?? null,
        path: job.savedPath ?? join(this.root, job.name)
      };
    });
  }

  stats() {
    const now = Date.now();
    const windowMs = 60000;
    const recent = this._bandwidth.window.filter(e => now - e.t <= windowMs);
    const speed = recent.reduce((sum, e) => sum + e.b, 0) / (windowMs / 1000);
    this._bandwidth.window = recent;
    this._bandwidth.peak = Math.max(this._bandwidth.peak, Math.round(recent.filter(e => now - e.t <= 5000).reduce((sum, e) => sum + e.b, 0) / 5));
    const totals = { downloading: 0, completed: 0, failed: 0, paused: 0, queued: 0 };
    for (const job of this.jobs.values()) totals[job.status] = (totals[job.status] || 0) + 1;
    const finished = totals.completed + totals.failed;
    return {
      speed, totalBytes: this._bandwidth.total, totals,
      averageSpeed: this._bandwidth.activeMs ? Math.round(this._bandwidth.total / (this._bandwidth.activeMs / 1000)) : 0,
      peakSpeed: this._bandwidth.peak,
      successRate: finished ? Math.round((totals.completed / finished) * 100) : null,
      speedLimit: this.speedLimit
    };
  }

  setSpeedLimit(bytesPerSecond) {
    this.speedLimit = Math.max(0, Number(bytesPerSecond) || 0);
    void this.torrentEngine.setGlobalLimits({ downloadLimit: this.speedLimit });
    return this.persistSettings();
  }

  setSchedule(timestamp) {
    const value = timestamp ? Number(timestamp) : null;
    if (value !== null && (!Number.isFinite(value) || value <= Date.now())) throw new Error('Schedule time must be in the future');
    this.scheduleAt = value;
    this.armSchedule();
    return this.persistSettings();
  }

  setAutoShutdown(enabled) {
    this.autoShutdown = Boolean(enabled);
    return this.persistSettings();
  }

  settingsSnapshot() {
    return {
      speedLimit: this.speedLimit, scheduleAt: this.scheduleAt, autoShutdown: this.autoShutdown, queues: this.queues,
      stopAt: this.stopAt, autoPause: this.autoPause, notifications: this.notifications, clipboardWatching: this.clipboardWatching,
      theme: this.theme, defaultQueue: this.defaultQueue, defaultSegments: this.defaultSegments, categories: this.categories,
      launchAtLogin: this.launchAtLogin, startMinimized: this.startMinimized, closeToTray: this.closeToTray,
      preferences: this.preferences, overwriteMode: this.overwriteMode, downloadDir: this.downloadDir,
      pythonEnabled: this.pythonEnabled, scheduledTasks: this.scheduledTasks,
      torrentSeedRatio: this.torrentSeedRatio, torrentUploadLimit: this.torrentUploadLimit
    };
  }

  async persistSettings() {
    const snapshot = JSON.stringify(this.settingsSnapshot(), null, 2);
    const writing = this.pendingSettingsSave.catch(() => {}).then(() => writeHistory(this.dataDir, snapshot, 'settings.json'));
    this.pendingSettingsSave = writing;
    await writing;
  }

  getSettings() {
    return {
      theme: this.theme,
      notifications: this.notifications,
      clipboardWatching: this.clipboardWatching,
      defaultQueue: this.defaultQueue,
      defaultSegments: this.defaultSegments,
      categories: [...this.categories],
      launchAtLogin: this.launchAtLogin,
      startMinimized: this.startMinimized,
      closeToTray: this.closeToTray,
      speedLimit: this.speedLimit,
      scheduleAt: this.scheduleAt,
      autoShutdown: this.autoShutdown,
      autoPause: { ...this.autoPause },
      queues: Object.fromEntries(Object.entries(this.queues).map(([name, value]) => [name, { ...value }])),
      preferences: { ...this.preferences },
      overwriteMode: this.overwriteMode,
      downloadDir: this.downloadDir,
      pythonEnabled: this.pythonEnabled,
      torrentSeedRatio: this.torrentSeedRatio,
      torrentUploadLimit: this.torrentUploadLimit,
      proxy: { ...this.proxy }
    };
  }

  async setSettings(patch) {
    if (!patch || typeof patch !== 'object') throw new Error('Settings must be an object');
    if (patch.reset === true) return this.resetSettings();
    for (const [key, value] of Object.entries(patch)) {
      if (key === 'theme') {
        if (!['light', 'dark', 'system'].includes(value)) throw new Error('Theme must be light, dark, or system');
        this.theme = value;
      } else if (key === 'defaultQueue') {
        if (typeof value !== 'string' || !value.trim()) throw new Error('Default queue is required');
        this.defaultQueue = value.trim().slice(0, 40);
      } else if (key === 'defaultSegments') {
        if (!Number.isInteger(value) || value < 1 || value > 8) throw new Error('Connections must be 1-8');
        this.defaultSegments = value;
      } else if (key === 'categories') {
        if (!Array.isArray(value)) throw new Error('Categories must be a list of names');
        for (const name of value) {
          if (typeof name !== 'string' || !CATEGORY_PATTERN.test(name) || BUILTIN_CATEGORIES.includes(name.toLowerCase())) throw new Error('Invalid category name: ' + String(name));
        }
        this.categories = [...new Set(value.map(name => name.trim()))];
      } else if (key === 'preferences') {
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Preferences must be an object');
        const next = { ...this.preferences };
        for (const [pref, prefValue] of Object.entries(value)) {
          if (pref === 'toastDuration') {
            if (!Number.isInteger(prefValue) || prefValue < 0 || prefValue > 60) throw new Error('Popup duration must be 0-60 seconds');
            next.toastDuration = prefValue;
          } else if (pref === 'toastPosition') {
            if (!['top', 'bottom'].includes(prefValue)) throw new Error('Popup position must be top or bottom');
            next.toastPosition = prefValue;
          } else if (['silent', 'compact'].includes(pref)) {
            if (typeof prefValue !== 'boolean') throw new Error(`${pref} must be true or false`);
            next[pref] = prefValue;
          } else if (pref === 'fontSize') {
            if (!Number.isInteger(prefValue) || prefValue < 12 || prefValue > 20) throw new Error('Font size must be 12-20');
            next.fontSize = prefValue;
          } else if (pref === 'rowHeight') {
            if (!Number.isInteger(prefValue) || prefValue < 40 || prefValue > 72) throw new Error('Row height must be 40-72');
            next.rowHeight = prefValue;
          } else {
            throw new Error('Unknown preference: ' + pref);
          }
        }
        this.preferences = next;
      } else if (key === 'overwriteMode') {
        if (!['rename', 'replace'].includes(value)) throw new Error('Overwrite mode must be rename or replace');
        this.overwriteMode = value;
      } else if (key === 'downloadDir') {
        await this.setDownloadDir(value === null || value === '' ? null : value);
      } else if (key === 'proxy') {
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Proxy settings must be an object');
        this.proxy = {
          enabled: Boolean(value.enabled),
          type: value.type === 'socks5' ? 'socks5' : 'http',
          host: typeof value.host === 'string' ? value.host.trim().slice(0, 255) : '',
          port: Number.isInteger(value.port) && value.port >= 1 && value.port <= 65535 ? value.port : 8080,
          auth: Boolean(value.auth),
          username: typeof value.username === 'string' ? value.username.slice(0, 100) : '',
          password: typeof value.password === 'string' ? value.password.slice(0, 100) : ''
        };
        this.pool.setProxy(this.proxy);
      } else if (key === 'torrentSeedRatio') {
        const ratio = Number(value);
        if (!Number.isFinite(ratio) || ratio < 0 || ratio > 10) throw new Error('Seed ratio must be between 0 and 10');
        this.torrentSeedRatio = ratio;
        void this.torrentEngine.setGlobalLimits({ seedRatio: this.torrentSeedRatio });
      } else if (key === 'torrentUploadLimit') {
        const limit = Number(value);
        if (!Number.isFinite(limit) || limit < 0) throw new Error('Torrent upload limit must be 0 or greater');
        this.torrentUploadLimit = Math.round(limit);
        void this.torrentEngine.setGlobalLimits({ uploadLimit: this.torrentUploadLimit });
      } else if (['notifications', 'clipboardWatching', 'launchAtLogin', 'startMinimized', 'closeToTray', 'pythonEnabled'].includes(key)) {
        if (typeof value !== 'boolean') throw new Error(`${key} must be true or false`);
        this[key] = value;
      } else {
        throw new Error('Unknown setting: ' + key);
      }
    }
    await this.persistSettings();
    return this.getSettings();
  }

  async setDownloadDir(dir) {
    const target = dir === null || dir === '' || dir === undefined ? this.dataRoot : String(dir);
    if (!isAbsolute(target)) throw new Error('The download folder must be an absolute path');
    if (target === this.root) {
      this.downloadDir = target === this.dataRoot ? null : target;
      await this.persistSettings();
      this.notify(true);
      return;
    }
    if ([...this.jobs.values()].some(job => job.status === 'downloading' || (job.status !== 'completed' && job.received > 0))) {
      throw new Error('Pause all active downloads before changing the folder');
    }
    await mkdir(join(target, '.parts'), { recursive: true });
    this.downloadDir = target === this.dataRoot ? null : target;
    if (target !== this.root) {
      // The live database travels with the folder; copy it over before switching
      // so both the new folder and a later return to the default folder keep every record.
      if (!this.explicitDataDir) {
        for (const name of ['downloads.json', 'settings.json', 'analytics.json']) {
          await copyFile(join(this.root, name), join(target, name)).catch(error => {
            if (error.code !== 'ENOENT') throw error;
          });
        }
      }
      if (target !== this.dataRoot) {
        // The app always boots from dataRoot, so leave a pointer there naming the
        // current folder; init() follows it on the next start.
        await writeHistory(this.dataRoot, JSON.stringify(this.settingsSnapshot(), null, 2), 'settings.json');
      }
      this.root = target;
      if (!this.explicitDataDir) this.dataDir = target;
    }
    await this.persistSettings();
    this.notify(true);
  }

  async addQueue(name, options = {}) {
    const queue = String(name).trim().slice(0, 40);
    if (!QUEUE_PATTERN.test(queue)) throw new Error('Queue names use letters, numbers, spaces and dashes (up to 40 characters)');
    if (this.queues[queue]) throw new Error('That queue already exists');
    this.queues[queue] = {
      paused: Boolean(options.paused),
      maxDownloads: Math.min(16, Math.max(1, Number(options.maxDownloads) || 1))
    };
    await this.persistSettings();
    this.start();
    return this.queues[queue];
  }

  async removeQueue(name) {
    const queue = String(name).slice(0, 40);
    if (!this.queues[queue]) throw new Error('Queue not found');
    if (DEFAULT_QUEUES[queue]) throw new Error('Built-in queues cannot be deleted');
    if ([...this.jobs.values()].some(job => job.queue === queue)) throw new Error('Move the downloads out of this queue first');
    delete this.queues[queue];
    await this.persistSettings();
  }

  async resetSettings() {
    await this.setDownloadDir(null);
    this.queues = Object.fromEntries(Object.entries(DEFAULT_QUEUES).map(([name, settings]) => [name, { ...settings }]));
    this.speedLimit = 0;
    this.scheduleAt = null;
    this.stopAt = null;
    this.autoShutdown = false;
    this.autoPause = { enabled: false, start: '22:00', stop: '07:00', days: [] };
    this.notifications = true;
    this.clipboardWatching = true;
    this.theme = 'system';
    this.defaultQueue = 'main';
    this.defaultSegments = 4;
    this.preferences = { ...DEFAULT_PREFERENCES };
    this.overwriteMode = 'rename';
    this.pythonEnabled = false;
    this.scheduledTasks = [];
    this.launchAtLogin = false;
    this.startMinimized = false;
    this.closeToTray = false;
    this.torrentSeedRatio = 0;
    this.torrentUploadLimit = 0;
    void this.torrentEngine.setGlobalLimits({ downloadLimit: 0, uploadLimit: 0, seedRatio: 0 });
    this.proxy = { enabled: false, type: 'http', host: '', port: 8080, auth: false, username: '', password: '' };
    this.pool.setProxy(this.proxy);
    this.armSchedule();
    this.armStop();
    this.armWindow();
    this.armTasks();
    await this.persistSettings();
    this.start();
    return this.getSettings();
  }

  listTasks() {
    return this.scheduledTasks.map(task => ({ ...task }));
  }

  validateTask(input) {
    if (!input || typeof input !== 'object') throw new Error('Task details are required');
    const at = new Date(input.at);
    if (!Number.isFinite(at.getTime())) throw new Error('Pick a valid date and time');
    if (!TASK_ACTIONS.has(input.action)) throw new Error('Unknown task action');
    if (!TASK_REPEATS.has(input.repeat)) throw new Error('Unknown repeat setting');
    return { id: typeof input.id === 'string' && input.id ? input.id : randomUUID(), at: at.getTime(), action: input.action, repeat: input.repeat, enabled: input.enabled !== false };
  }

  nextTaskRun(task) {
    const base = new Date(task.at);
    if (!Number.isFinite(base.getTime())) return null;
    const now = Date.now();
    if (task.repeat === 'daily' || task.repeat === 'weekly') {
      const next = new Date(now);
      next.setHours(base.getHours(), base.getMinutes(), 0, 0);
      if (task.repeat === 'weekly') next.setDate(next.getDate() + ((base.getDay() - next.getDay() + 7) % 7));
      const step = task.repeat === 'weekly' ? 7 : 1;
      while (next.getTime() <= now) next.setDate(next.getDate() + step);
      return next.getTime();
    }
    return base.getTime() > now ? base.getTime() : null;
  }

  armTasks() {
    for (const timer of this.taskTimers.values()) clearTimeout(timer);
    this.taskTimers.clear();
    for (const task of this.scheduledTasks) {
      if (!task.enabled) continue;
      const at = this.nextTaskRun(task);
      if (at === null) continue;
      const timer = setTimeout(() => {
        this.taskTimers.delete(task.id);
        void this.runTask(task);
      }, at - Date.now());
      timer.unref?.();
      this.taskTimers.set(task.id, timer);
    }
  }

  async taskAction(action) {
    if (action === 'start') {
      for (const queue of Object.values(this.queues)) queue.paused = false;
      const ids = [...this.jobs.values()].filter(job => ['queued', 'paused', 'failed'].includes(job.status)).map(job => job.id);
      await Promise.all(ids.map(id => this.resume(id).catch(() => {})));
      await this.persistSettings();
      this.start();
      return;
    }
    if (action === 'stop' || action === 'pause') { await this.stopNow(); return; }
    if (action === 'resume') {
      const ids = [...this.jobs.values()].filter(job => job.status === 'paused').map(job => job.id);
      await Promise.all(ids.map(id => this.resume(id).catch(() => {})));
      this.start();
    }
  }

  async runTask(task) {
    try { await this.taskAction(task.action); } catch { /* a scheduled task never breaks the app */ }
    if (task.repeat === 'once') {
      this.scheduledTasks = this.scheduledTasks.filter(entry => entry.id !== task.id);
      await this.persistSettings();
    }
    this.armTasks();
    this.notify(true);
  }

  async setTask(input) {
    const task = this.validateTask(input);
    const index = this.scheduledTasks.findIndex(entry => entry.id === task.id);
    if (index === -1) this.scheduledTasks.push(task);
    else this.scheduledTasks[index] = task;
    await this.persistSettings();
    this.armTasks();
    return this.listTasks();
  }

  async removeTask(id) {
    this.scheduledTasks = this.scheduledTasks.filter(entry => entry.id !== id);
    await this.persistSettings();
    this.armTasks();
    return this.listTasks();
  }

  getAnalytics() { return this.analytics; }

  async recordAnalytics(job) {
    this.analytics.push({
      at: Date.now(), status: job.status,
      bytes: job.status === 'completed' ? (job.total ?? job.received ?? 0) : (job.received ?? 0),
      name: job.name, mode: job.mode, quality: typeof job.quality === 'number' ? job.quality : null
    });
    if (this.analytics.length > 5000) this.analytics.splice(0, this.analytics.length - 5000);
    const snapshot = JSON.stringify(this.analytics);
    const writing = this.pendingAnalyticsSave.catch(() => {}).then(() => writeHistory(this.dataDir, snapshot, 'analytics.json'));
    this.pendingAnalyticsSave = writing;
    await writing;
  }

  setStopAt(timestamp) {
    const value = timestamp ? Number(timestamp) : null;
    if (value !== null && (!Number.isFinite(value) || value <= Date.now())) throw new Error('Stop time must be in the future');
    this.stopAt = value;
    this.armStop();
    return this.persistSettings();
  }

  setPauseWindow(window) {
    if (typeof window !== 'object' || window === null) throw new Error('Window settings are required');
    const enabled = Boolean(window.enabled);
    const start = String(window.start || '22:00');
    const stop = String(window.stop || '07:00');
    if (!/^\d{1,2}:\d{2}$/.test(start) || !/^\d{1,2}:\d{2}$/.test(stop)) throw new Error('Window times must be HH:MM');
    const [sh, sm] = start.split(':').map(Number);
    const [eh, em] = stop.split(':').map(Number);
    if (sh > 23 || sm > 59 || eh > 23 || em > 59) throw new Error('Window times must be HH:MM');
    const days = Array.isArray(window.days) ? [...new Set(window.days.map(Number).filter(day => Number.isInteger(day) && day >= 0 && day <= 6))] : [];
    this.autoPause = { enabled, start, stop, days };
    this.armWindow();
    if (enabled && pauseWindowActive(Date.now(), this.autoPause)) void this.onWindowStart();
    else if (!pauseWindowActive(Date.now(), this.autoPause)) this.onWindowEnd();
    return this.persistSettings();
  }

  queueSettings(name) {
    return this.queues[name] || { paused: false, maxDownloads: 1 };
  }

  async setQueuePaused(name, paused) {
    const queue = String(name).slice(0, 40) || 'main';
    this.queues[queue] = { ...this.queueSettings(queue), paused: Boolean(paused) };
    if (paused) {
      const ids = [...this.jobs.values()].filter(job => job.queue === queue && ['downloading', 'queued'].includes(job.status)).map(job => job.id);
      for (const id of ids) {
        this._queuePaused.add(id);
        await this.pause(id);
      }
    } else {
      for (const id of [...this._queuePaused]) {
        this._queuePaused.delete(id);
        if (this.jobs.get(id)?.status === 'paused') await this.resume(id);
      }
    }
    await this.persistSettings();
    this.start();
    this.notify(true);
  }

  async setQueueLimit(name, maxDownloads) {
    const queue = String(name).slice(0, 40) || 'main';
    const value = Number(maxDownloads);
    if (!Number.isInteger(value) || value < 1 || value > 16) throw new Error('Queue limit must be a whole number from 1 to 16');
    this.queues[queue] = { ...this.queueSettings(queue), maxDownloads: value };
    await this.persistSettings();
    this.start();
  }

  async setQueueSettings(name, patch = {}) {
    const queue = String(name).slice(0, 40) || 'main';
    const current = this.queueSettings(queue);
    const updated = { ...current };
    if (patch.maxDownloads !== undefined) {
      const value = Number(patch.maxDownloads);
      if (!Number.isInteger(value) || value < 1 || value > 16) throw new Error('Queue limit must be a whole number from 1 to 16');
      updated.maxDownloads = value;
    }
    if (patch.maxConnections !== undefined) {
      const conn = Number(patch.maxConnections);
      if (!Number.isInteger(conn) || conn < 1 || conn > 16) throw new Error('Max connections must be 1-16');
      updated.maxConnections = conn;
    }
    if (patch.priority !== undefined) {
      updated.priority = Number(patch.priority) || 0;
    }
    if (patch.sequential !== undefined) {
      updated.sequential = Boolean(patch.sequential);
    }
    this.queues[queue] = updated;
    await this.persistSettings();
    this.start();
    return updated;
  }

  async setJobPriority(id, priority) {
    const job = this.jobs.get(id);
    if (!job) throw new Error('Download not found');
    const value = Number(priority);
    if (!Number.isFinite(value)) throw new Error('Priority must be a number');
    job.priority = Math.round(value);
    await this.persist();
    this.start();
  }

  async setJobQueue(id, queue) {
    const job = this.jobs.get(id);
    if (!job) throw new Error('Download not found');
    job.queue = String(queue).slice(0, 40) || 'main';
    await this.persist();
    this.start();
  }

  armStop() {
    clearTimeout(this.stopTimer);
    this.stopTimer = undefined;
    if (!this.stopAt) return;
    const delay = this.stopAt - Date.now();
    if (delay <= 0) {
      this.stopAt = null;
      void this.persistSettings().catch(() => {});
      queueMicrotask(() => this.stopNow());
      return;
    }
    this.stopTimer = setTimeout(() => {
      this.stopTimer = undefined;
      this.stopAt = null;
      void this.persistSettings().catch(() => {});
      this.stopNow();
    }, delay);
    this.stopTimer.unref?.();
  }

  stopNow() {
    const ids = [...this.jobs.values()].filter(job => ['downloading', 'queued'].includes(job.status)).map(job => job.id);
    return Promise.all(ids.map(id => this.pause(id)));
  }

  armWindow() {
    clearTimeout(this.windowTimer);
    clearTimeout(this.windowEndTimer);
    this.windowTimer = undefined;
    this.windowEndTimer = undefined;
    if (!this.autoPause?.enabled) return;
    const [startHour, startMinute] = String(this.autoPause.start).split(':').map(Number);
    const [stopHour, stopMinute] = String(this.autoPause.stop).split(':').map(Number);
    const days = this.autoPause.days || [];
    const occurrence = (hour, minute, from, filterDays) => {
      const date = new Date(from);
      date.setHours(hour, minute, 0, 0);
      while (date <= from || (filterDays && days.length && !days.includes(date.getDay()))) date.setDate(date.getDate() + 1);
      return date;
    };
    if (pauseWindowActive(Date.now(), this.autoPause)) {
      const end = occurrence(stopHour, stopMinute, new Date(), false);
      this.windowEndTimer = setTimeout(() => { this.windowEndTimer = undefined; this.onWindowEnd(); }, end - Date.now());
      this.windowEndTimer.unref?.();
    } else {
      const start = occurrence(startHour, startMinute, new Date(), true);
      this.windowTimer = setTimeout(() => { this.windowTimer = undefined; this.onWindowStart(); }, start - Date.now());
      this.windowTimer.unref?.();
    }
  }

  async onWindowStart() {
    const ids = [...this.jobs.values()].filter(job => ['downloading', 'queued'].includes(job.status)).map(job => job.id);
    this._autoPaused = new Set(ids);
    for (const id of ids) await this.pause(id);
    this.armWindow();
    this.notify(true);
  }

  onWindowEnd() {
    const ids = [...this._autoPaused];
    this._autoPaused = new Set();
    for (const id of ids) {
      const job = this.jobs.get(id);
      if (job?.status === 'paused') {
        job.status = 'queued';
        job.detail = null;
      }
    }
    this.armWindow();
    void this.persist().then(() => this.start());
  }

  armJobSchedule() {
    clearTimeout(this.jobTimer);
    this.jobTimer = undefined;
    let earliest = null;
    for (const job of this.jobs.values()) {
      if (job.status !== 'queued' || !Number.isFinite(job.startAt)) continue;
      if (earliest === null || job.startAt < earliest) earliest = job.startAt;
    }
    if (earliest === null) return;
    const delay = earliest - Date.now();
    if (delay <= 0) { queueMicrotask(() => this.start()); return; }
    this.jobTimer = setTimeout(() => { this.jobTimer = undefined; this.start(); }, delay);
    this.jobTimer.unref?.();
  }

  armSchedule() {
    clearTimeout(this.scheduleTimer);
    this.scheduleTimer = undefined;
    if (!this.scheduleAt) return;
    const delay = this.scheduleAt - Date.now();
    if (delay <= 0) {
      this.scheduleAt = null;
      void this.persistSettings().catch(() => {});
      queueMicrotask(() => this.start());
      return;
    }
    this.scheduleTimer = setTimeout(() => {
      this.scheduleTimer = undefined;
      this.scheduleAt = null;
      void this.persistSettings().catch(() => {});
      this.start();
    }, delay);
    this.scheduleTimer.unref?.();
  }

  notify(immediate = false) {
    if (typeof this.onChange !== 'function' || this.closing) return;
    if (immediate || Date.now() - this.lastNotify >= this.notifyInterval) {
      clearTimeout(this.notification);
      this.notification = undefined;
      this.lastNotify = Date.now();
      this.onChange(this.list());
    } else if (!this.notification) {
      this.notification = setTimeout(() => { this.notification = undefined; this.notify(true); }, this.notifyInterval - (Date.now() - this.lastNotify));
      this.notification.unref?.();
    }
  }

  async persist() {
    const snapshot = JSON.stringify([...this.jobs.values()], null, 2);
    const writing = this.pendingSave.catch(() => {}).then(async () => {
      await writeHistory(this.dataDir, snapshot);
      this.notify();
    });
    this.pendingSave = writing;
    await writing;
  }

  async add(url, requestedName, segments = this.defaultSegments, requestedMode = 'auto', browserMedia = {}, usePython = false) {
    if (this.closing) throw new Error('PIDM is closing');
    let torrentBytes = null;
    let effectiveUrl = url;
    let effectiveMode = requestedMode;
    if (browserMedia?.torrentBase64) {
      if (typeof browserMedia.torrentBase64 !== 'string') throw new Error('Invalid torrent file data');
      torrentBytes = Buffer.from(browserMedia.torrentBase64, 'base64');
      if (!torrentBytes.length || torrentBytes.length > 10 * 1024 * 1024) throw new Error('Torrent file must be between 1 byte and 10 MB');
      const fileHash = createHash('sha256').update(torrentBytes).digest('hex');
      if (!effectiveUrl) effectiveUrl = `torrent://local/${fileHash}`;
      effectiveMode = 'torrent';
    }
    const input = mediaInput(effectiveUrl, browserMedia);
    if (!Number.isInteger(segments) || segments < 1 || segments > MAX_SEGMENTS) throw new Error('Connections must be 1-8');
    const resolvedMode = mediaMode(input.url, effectiveMode);
    if (resolvedMode === 'torrent') effectiveMode = 'torrent';
    const quality = videoQuality(browserMedia.quality);
    const checksum = browserMedia.checksum === undefined || browserMedia.checksum === null ? null : String(browserMedia.checksum).toLowerCase();
    if (checksum !== null && !/^[a-f0-9]{64}$/.test(checksum)) throw new Error('Checksum must be a 64-character SHA-256 value');
    const queue = String(browserMedia.queue || (this.queues[this.defaultQueue] ? this.defaultQueue : 'main')).slice(0, 40) || 'main';
    const priority = Number.isFinite(Number(browserMedia.priority)) ? Math.round(Number(browserMedia.priority)) : 0;
    const category = browserMedia.category === undefined || browserMedia.category === null ? null : this.normalizeCategory(browserMedia.category);
    const paused = browserMedia.paused === true;
    const startAt = browserMedia.startAt === undefined || browserMedia.startAt === null ? null : Number(browserMedia.startAt);
    if (startAt !== null && (!Number.isFinite(startAt) || startAt < 0)) throw new Error('Start time is invalid');
    const selectFile = browserMedia.selectFile ? String(browserMedia.selectFile).trim() : null;
    if (selectFile !== null && selectFile !== '' && !/^[\d,-]+$/.test(selectFile)) throw new Error('Invalid torrent file selection');
    const defaultName = isMagnetUrl(input.url) ? parseMagnetInfo(input.url).name : nameFromUrl(input.url);
    const name = safeName(requestedName || defaultName);
    for (const existing of this.jobs.values()) {
      if (existing.url === input.url && existing.name === name && ['queued', 'downloading', 'paused'].includes(existing.status)) {
        const error = new Error('This download is already in the list. Change its name to add it again.');
        error.statusCode = 409;
        throw error;
      }
    }
    const job = {
      id: randomUUID(), ...input, name, explicitName: Boolean(requestedName),
      mode: effectiveMode, quality, checksum, segmentsRequested: segments,
      status: paused ? 'paused' : 'queued', queue, priority, category, startAt,
      createdAt: Date.now(), startedAt: null, completedAt: null,
      total: null, received: 0, error: null, detail: null, parts: [], usePython,
      selectFile: selectFile || null, torrent: null
    };
    if (torrentBytes) {
      await mkdir(join(this.dataDir, '.parts'), { recursive: true });
      await writeFile(this.torrentFilePath(job), torrentBytes);
    }
    this.jobs.set(job.id, job);
    await this.persist();
    this.start();
    this.armJobSchedule();
    return job.id;
  }

  normalizeCategory(value) {
    const name = String(value).trim();
    if (BUILTIN_CATEGORIES.includes(name.toLowerCase())) return name.toLowerCase();
    if (!CATEGORY_PATTERN.test(name)) throw new Error('Category names use letters, numbers, spaces and dashes (up to 40 characters)');
    const existing = this.categories.find(entry => entry.toLowerCase() === name.toLowerCase());
    if (existing) return existing;
    this.categories.push(name);
    void this.persistSettings().catch(() => {});
    return name;
  }

  async setJobCategory(id, category) {
    const job = this.jobs.get(id);
    if (!job) throw new Error('Download not found');
    job.category = category === null || category === '' ? null : this.normalizeCategory(category);
    await this.persist();
  }

  async addCategory(name) {
    const value = String(name).trim();
    if (!CATEGORY_PATTERN.test(value)) throw new Error('Category names use letters, numbers, spaces and dashes (up to 40 characters)');
    if (BUILTIN_CATEGORIES.includes(value.toLowerCase())) throw new Error('That category is built in');
    if (this.categories.some(entry => entry.toLowerCase() === value.toLowerCase())) throw new Error('That category already exists');
    this.categories.push(value);
    await this.persistSettings();
    return value;
  }

  async renameCategory(name, newName) {
    const value = String(newName).trim();
    if (!CATEGORY_PATTERN.test(value)) throw new Error('Category names use letters, numbers, spaces and dashes (up to 40 characters)');
    if (BUILTIN_CATEGORIES.includes(value.toLowerCase())) throw new Error('That category is built in');
    const index = this.categories.findIndex(entry => entry.toLowerCase() === String(name).toLowerCase());
    if (index === -1) throw new Error('Category not found');
    if (this.categories.some((entry, i) => i !== index && entry.toLowerCase() === value.toLowerCase())) throw new Error('That category already exists');
    const previous = this.categories[index];
    this.categories[index] = value;
    for (const job of this.jobs.values()) if (job.category === previous) job.category = value;
    await this.persistSettings();
    await this.persist();
    return value;
  }

  async removeCategory(name) {
    const index = this.categories.findIndex(entry => entry.toLowerCase() === String(name).toLowerCase());
    if (index === -1) throw new Error('Category not found');
    const [previous] = this.categories.splice(index, 1);
    for (const job of this.jobs.values()) if (job.category === previous) job.category = null;
    await this.persistSettings();
    await this.persist();
  }

  clearAnalytics() {
    this.analytics = [];
    const writing = this.pendingAnalyticsSave.catch(() => {}).then(() => writeHistory(this.dataDir, '[]', 'analytics.json'));
    this.pendingAnalyticsSave = writing;
    return writing;
  }

  start() {
    if (this.closing || this.starting) return;
    if (this.scheduleAt && this.scheduleAt > Date.now()) { this.armSchedule(); return; }
    if (this.stopAt !== null && Date.now() >= this.stopAt) { this.armStop(); return; }
    if (pauseWindowActive(Date.now(), this.autoPause)) return;
    this.starting = true;
    try {
      const queued = [...this.jobs.values()]
        .filter(job => job.status === 'queued' && !this.activeRuns.has(job.id))
        .sort((a, b) => (b.priority - a.priority) || ((a.createdAt || 0) - (b.createdAt || 0)));
      for (const job of queued) {
        if (this.activeRuns.size >= this.maxDownloads) break;
        if (job.startAt && job.startAt > Date.now()) continue;
        const queue = this.queueSettings(job.queue);
        if (queue.paused) continue;
        const runningInQueue = [...this.activeRuns.keys()].filter(id => this.jobs.get(id)?.queue === job.queue).length;
        if (runningInQueue >= queue.maxDownloads) continue;
        const host = (job.mode === 'torrent' || /^(?:magnet|torrent):/i.test(job.url)) ? `torrent:${job.id}` : new URL(job.url).hostname;
        if ((this.activeHosts.get(host) || 0) >= this.maxPerHost) continue;
        const controller = new AbortController();
        this.controllers.set(job.id, controller);
        this.activeHosts.set(host, (this.activeHosts.get(host) || 0) + 1);
        job.status = 'downloading';
        job.startedAt ??= Date.now();
        const run = this.run(job, controller.signal).finally(() => {
          this.controllers.delete(job.id);
          this.activeRuns.delete(job.id);
          const remaining = this.activeHosts.get(host) - 1;
          if (remaining) this.activeHosts.set(host, remaining); else this.activeHosts.delete(host);
          if (this.activeRuns.size === 0 && this._bandwidth.since) {
            this._bandwidth.activeMs += Date.now() - this._bandwidth.since;
            this._bandwidth.since = null;
          }
          this.starting = false;
          this.start();
          this.armJobSchedule();
          if (this.autoShutdown && this.activeRuns.size === 0 && ![...this.jobs.values()].some(item => ['queued', 'downloading'].includes(item.status))) void this.onAutoShutdown?.();
        });
        this.activeRuns.set(job.id, run);
        void run.catch(() => {});
      }
    } finally {
      this.starting = false;
    }
  }

  async pause(id) {
    const job = this.jobs.get(id);
    if (!job) throw new Error('Download not found');
    if (!['downloading', 'queued'].includes(job.status)) return;
    job.status = 'paused';
    job.detail = null;
    this.controllers.get(id)?.abort(new Error('Download paused'));
    await this.activeRuns.get(id);
    await this.persist();
    this.notify(true);
  }

  async resume(id) {
    if (this.closing) throw new Error('PIDM is closing');
    const job = this.jobs.get(id);
    if (!job) throw new Error('Download not found');
    if (!['paused', 'failed'].includes(job.status)) return;
    job.status = 'queued';
    job.error = null;
    job.detail = null;
    await this.persist();
    this.start();
  }

  async remove(id) {
    const job = this.jobs.get(id);
    if (!job) throw new Error('Download not found');
    await this.pause(id);
    await this.activeRuns.get(id);
    await this.clearParts(job, false);
    this.jobs.delete(id);
    this._queuePaused.delete(id);
    this._autoPaused.delete(id);
    await this.persist();
    this.notify(true);
  }

  async close() {
    if (this.closing) return;
    this.closing = true;
    clearTimeout(this.notification);
    clearTimeout(this.scheduleTimer);
    clearTimeout(this.stopTimer);
    clearTimeout(this.windowTimer);
    clearTimeout(this.windowEndTimer);
    clearTimeout(this.jobTimer);
    for (const timer of this.taskTimers.values()) clearTimeout(timer);
    this.taskTimers.clear();
    const paused = await Promise.allSettled([...this.jobs.values()].map(job => this.pause(job.id)));
    const settled = await Promise.allSettled([...this.activeRuns.values()]);
    await this.torrentEngine.shutdown().catch(() => {});
    await this.pendingSave;
    await this.pendingSettingsSave;
    await this.pendingAnalyticsSave;
    const failed = [...paused, ...settled].find(result => result.status === 'rejected');
    if (failed) throw failed.reason;
  }

  async setTorrentFiles(id, selectFile) {
    const job = this.jobs.get(id);
    if (!job) throw new Error('Download not found');
    const clean = selectFile ? String(selectFile).trim() : null;
    if (clean !== null && clean !== '' && !/^[\d,-]+$/.test(clean)) throw new Error('Invalid torrent file selection');
    job.selectFile = clean || null;
    if (job._torrentGid) {
      await this.torrentEngine.changeOption(job._torrentGid, { 'select-file': job.selectFile || '' }).catch(() => {});
    }
    await this.persist();
    this.notify(true);
  }

  retryNote(job) {
    return ({ attempt, delay }) => {
      job.detail = 'Retry ' + attempt + '/' + this.pool.retries + ' — waiting ' + Math.ceil(delay / 1000) + 's for the server';
      this.notify(true);
    };
  }

  async probe(job, signal) {
    return this.pool.retry(job.url, signal, () => this.pool.response(job.url, { signal, headers: directRequestHeaders(job, { Range: 'bytes=0-0' }) }, async response => {
      if (response.headers.get('content-type')?.toLowerCase().startsWith('text/html')) return { webpage: true };
      const range = response.status === 206 ? /^bytes 0-0\/(\d+)$/.exec(response.headers.get('content-range') || '') : null;
      if (response.status === 206 && !range) throw new Error('Invalid server probe range');
      const length = range ? Number(range[1]) : Number(response.headers.get('content-length'));
      return { total: Number.isSafeInteger(length) && length > 0 ? length : null, ranges: Boolean(range), etag: response.headers.get('etag'), lastModified: response.headers.get('last-modified'), finalUrl: response.url, filename: contentDispositionFilename(response.headers.get('content-disposition')), contentType: response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() };
    }), this.retryNote(job));
  }

  async runMedia(job, signal) {
    const source = mediaSource(job);
    const directory = this.mediaPath(job);
    await mkdir(directory, { recursive: true });
    let lastReceived = 0;
    const runDownload = (targetUrl, ref, orig = job.origin) => downloadMedia(targetUrl, {
      root: directory, signal, quality: job.quality, referer: ref, origin: orig, userAgent: job.userAgent,
      pageUrl: job.url,
      preferredTitle: job.name,
      isUrlAllowed: this.isUrlAllowed,
      onResolved: resolved => {
        if (resolved.mediaUrl) job.mediaUrl = resolved.mediaUrl;
        if (resolved.referer) job.referer = resolved.referer;
        if (resolved.origin) job.origin = resolved.origin;
      },
      fragments: Math.min(4, job.segmentsRequested),
      onProgress: (received, total) => {
        if (received !== null && received < lastReceived) lastReceived = 0;
        const delta = received === null ? 0 : Math.max(0, received - lastReceived);
        if (received !== null) lastReceived = received;
        if (delta > 0) {
          if (!this._bandwidth.since) this._bandwidth.since = Date.now();
          this._bandwidth.total += delta;
          this._bandwidth.window.push({ t: Date.now(), b: delta });
          job._window = job._window || [];
          job._window.push({ t: Date.now(), b: delta });
        }
        if (received !== null) job.received = received;
        if (total !== null) job.total = total;
        this.notify();
      },
      onTitle: title => { job.name = safeName(title); this.notify(); },
      onDetail: detail => { job.detail = detail; this.notify(true); }
    });

    let output;
    try {
      output = await runDownload(source.target, source.referer, job.origin);
    } catch (error) {
      if (!job.mediaUrl && /Unsupported URL/i.test(error.message)) {
        const discovered = await discoverStreamInHtml(job.url, { userAgent: job.userAgent, referer: job.referer, isUrlAllowed: this.isUrlAllowed, signal }).catch(() => null);
        if (discovered?.mediaUrl) {
          job.mediaUrl = discovered.mediaUrl;
          if (discovered.referer) job.referer = discovered.referer;
          if (discovered.origin) job.origin = discovered.origin;
          if (!job.explicitName && discovered.title) job.name = safeName(discovered.title);
          lastReceived = 0;
          output = await runDownload(discovered.mediaUrl, discovered.referer || job.referer || job.url, discovered.origin || job.origin);
        } else {
          throw error;
        }
      } else {
        throw error;
      }
    }
    job.name = output.name;
    job.received = output.size;
    job.total = output.size;
    if (job.checksum) await this.verifyChecksum(job, join(directory, output.name), signal);
    await this.publish(job, join(directory, output.name), signal);
  }

  async runFtp(job, signal) {
    const info = await probeFtp(job.url, { signal, allowPrivateUrls: this.allowPrivateUrls });
    signal.throwIfAborted();
    job.detail = null;
    if (!job.explicitName && info.filename) job.name = safeName(info.filename);
    if (job.parts.length && (job.total !== info.total || job.lastModified !== info.lastModified || !info.ranges)) {
      await this.clearParts(job);
    }
    Object.assign(job, {
      total: info.total,
      etag: null,
      lastModified: info.lastModified,
      finalUrl: info.finalUrl,
      ranges: Boolean(info.ranges)
    });
    if (job.total !== null) {
      const needed = job.total + 64 * 1024 * 1024;
      const free = await this.freeSpace();
      if (free !== null && free < needed) {
        throw new Error(`Not enough disk space: the download needs ${formatBytes(needed)} but only ${formatBytes(free)} is free`);
      }
    }
    const fresh = !job.parts.length;
    if (fresh) job.parts = [{ start: 0, end: info.total ? info.total - 1 : null, done: 0 }];
    const handle = await this.prepareFile(job, fresh);
    let done = job.parts[0].done || 0;
    if (!info.ranges && done > 0) {
      done = 0;
      job.parts[0].done = 0;
      job.received = 0;
      await handle.truncate(0);
    }
    try {
      await this.persist();
      let lastCheckpoint = Date.now();
      let windowBytes = 0;
      let windowStart = Date.now();
      await downloadFtp(job.url, {
        offset: done,
        signal,
        allowPrivateUrls: this.allowPrivateUrls,
        onData: async chunk => {
          signal.throwIfAborted();
          if (this.speedLimit > 0) {
            const now = Date.now();
            if (now - windowStart >= 1000) { windowStart = now; windowBytes = 0; }
            windowBytes += chunk.length;
            if (windowBytes > this.speedLimit) {
              await new Promise(resolve => setTimeout(resolve, 1000));
              windowStart = Date.now();
              windowBytes = 0;
            }
          }
          await writeAt(handle, chunk, done);
          done += chunk.length;
          job.received = done;
          if (!this._bandwidth.since) this._bandwidth.since = Date.now();
          this._bandwidth.total += chunk.length;
          this._bandwidth.window.push({ t: Date.now(), b: chunk.length });
          job._window = job._window || [];
          job._window.push({ t: Date.now(), b: chunk.length });
          this.notify();
          if (Date.now() - lastCheckpoint >= 1000) {
            lastCheckpoint = Date.now();
            await handle.sync();
            job.parts[0].done = done;
            await this.persist();
          }
        }
      });
      await handle.sync();
      job.parts[0].done = done;
      await this.persist();
      signal.throwIfAborted();
      const size = (await handle.stat()).size;
      if (job.total !== null && (size !== job.total || job.received !== job.total)) {
        throw new Error('Downloaded file size does not match the source');
      }
    } finally {
      await handle.close();
    }
    signal.throwIfAborted();
    if (job.checksum) await this.verifyChecksum(job, this.dataPath(job), signal);
    await this.publish(job, this.dataPath(job), signal);
  }

  async runTorrent(job, signal) {
    const stagingDir = this.torrentPath(job);
    await mkdir(stagingDir, { recursive: true });
    let torrentBase64 = null;
    try {
      torrentBase64 = (await readFile(this.torrentFilePath(job))).toString('base64');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (!torrentBase64) {
      const savedMeta = (await readdir(stagingDir)).find(name => /^[a-f0-9]{40}\.torrent$/i.test(name));
      if (savedMeta) {
        torrentBase64 = (await readFile(join(stagingDir, savedMeta))).toString('base64');
      }
    }

    let gid = torrentBase64
      ? await this.torrentEngine.addTorrent(torrentBase64, { dir: stagingDir, selectFile: job.selectFile, seedRatio: this.torrentSeedRatio })
      : await this.torrentEngine.addUri(job.url, { dir: stagingDir, selectFile: job.selectFile, seedRatio: this.torrentSeedRatio });
    job._torrentGid = gid;
    let lastReceived = job.received || 0;
    let finalStatus = null;

    const waitTick = (ms = 800) => new Promise(resolve => {
      if (signal.aborted) { resolve(); return; }
      const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, ms);
      const onAbort = () => { clearTimeout(timer); resolve(); };
      signal.addEventListener('abort', onAbort, { once: true });
    });

    try {
      let consecutiveRpcErrors = 0;
      while (!signal.aborted) {
        let st;
        try {
          st = await this.torrentEngine.status(gid);
          if (st.followedBy?.length) {
            gid = st.followedBy[0];
            job._torrentGid = gid;
            lastReceived = 0;
            st = await this.torrentEngine.status(gid);
          }
          consecutiveRpcErrors = 0;
        } catch (pollError) {
          if (signal.aborted) break;
          consecutiveRpcErrors++;
          const isTransient = pollError.name === 'TimeoutError' || /timeout|aborted|ECONNREFUSED|fetch failed/i.test(pollError.message || '');
          if (!isTransient || consecutiveRpcErrors > 10) throw pollError;
          job.detail = 'Waiting for torrent engine response...';
          this.notify();
          await waitTick(1000);
          continue;
        }
        if (st.isMetadata) {
          job._torrentSpeed = 0;
          job.total = null;
          job.received = 0;
          job.detail = st.connections > 0
            ? `Fetching torrent metadata (Peers: ${st.connections})...`
            : 'Searching DHT & trackers for peers...';
        } else {
          job._torrentSpeed = st.downloadSpeed || 0;
          if (!job.explicitName && st.name) job.name = safeName(st.name);
          if (st.total !== null) job.total = st.total;
          if (st.received >= 0) {
            const delta = st.received > lastReceived ? st.received - lastReceived : 0;
            lastReceived = st.received;
            job.received = st.received;
            if (delta > 0) {
              if (!this._bandwidth.since) this._bandwidth.since = Date.now();
              this._bandwidth.total += delta;
              this._bandwidth.window.push({ t: Date.now(), b: delta });
              job._window = job._window || [];
              job._window.push({ t: Date.now(), b: delta });
            }
          }
          job.torrent = {
            infoHash: st.infoHash,
            seeders: st.seeders,
            connections: st.connections,
            uploadSpeed: st.uploadSpeed,
            files: st.files.slice(0, 200),
            selectFile: job.selectFile ?? null
          };
          job.detail = st.total === null
            ? 'Preparing torrent files...'
            : `Seeds: ${st.seeders} · Peers: ${st.connections}`;
        }
        this.notify();

        if (st.status === 'complete') { finalStatus = st; break; }
        if (st.status === 'error') throw new Error(st.errorMessage || 'Torrent download failed');
        if (st.status === 'removed') throw new Error('Torrent task was removed');
        await waitTick();
      }
      signal.throwIfAborted();
      await this.publishTorrent(job, stagingDir, finalStatus, signal);
    } finally {
      delete job._torrentGid;
      delete job._torrentSpeed;
      if (signal.aborted) {
        await this.torrentEngine.pause(gid).catch(() => {});
        await this.torrentEngine.remove(gid).catch(() => {});
      }
    }
  }

  async moveEntry(src, dest) {
    try {
      await rename(src, dest);
    } catch (error) {
      if (error.code !== 'EXDEV') throw error;
      await cp(src, dest, { recursive: true, force: false, errorOnExist: true });
      await rm(src, { recursive: true, force: true });
    }
  }

  async publishTorrent(job, stagingDir, statusInfo, signal) {
    signal.throwIfAborted();
    const entries = (await readdir(stagingDir)).filter(entry => {
      if (entry.endsWith('.aria2')) return false;
      if (statusInfo?.infoHash && entry.toLowerCase() === `${statusInfo.infoHash.toLowerCase()}.torrent`) return false;
      return true;
    });
    if (!entries.length) throw new Error('Torrent finished without output files');
    let targetName = safeName(job.name.replace(/\.torrent$/i, '') || 'torrent');
    let dest = join(this.root, targetName);
    const exists = await stat(dest).then(() => true, err => err.code !== 'ENOENT');
    if (exists) {
      if (this.overwriteMode === 'replace') await rm(dest, { recursive: true, force: true });
      else {
        targetName = await this.nextAvailableName(targetName);
        dest = join(this.root, targetName);
      }
    }
    job.name = targetName;
    if (entries.length === 1) {
      await this.moveEntry(join(stagingDir, entries[0]), dest);
    } else {
      await mkdir(dest, { recursive: true });
      for (const entry of entries) {
        await this.moveEntry(join(stagingDir, entry), join(dest, entry));
      }
    }
    job.status = 'completed';
    job.completedAt = Date.now();
    job.total = job.received;
    job.savedPath = dest;
    this.recordAnalytics(job).catch(() => {});
    try { await this.clearParts(job, false); }
    catch { job.cleanupPending = true; }
  }

  async run(job, signal) {
    try {
      await this.persist();
      signal.throwIfAborted();
      const effectiveMode = mediaMode(job.url, job.mode || 'auto');
      if (effectiveMode === 'torrent' || isMagnetUrl(job.url) || isTorrentUrl(job.url) || (effectiveMode === 'direct' && job.name.toLowerCase().endsWith('.torrent') && job.mode === 'auto')) {
        job.mode = 'torrent';
        await this.runTorrent(job, signal);
      } else if (/^ftps?:/i.test(job.url)) await this.runFtp(job, signal);
      else if (effectiveMode === 'video') await this.runMedia(job, signal);
      else if (job.usePython && this.pythonEnabled) await this.runPython(job, signal);
      else {
        const info = await this.probe(job, signal);
        signal.throwIfAborted();
        job.detail = null;
        if (info.webpage) {
          job.mode = 'video';
          await this.persist();
          await this.runMedia(job, signal);
        } else {
          await this.runFile(job, info, signal);
          const isTorrentPayload = (job.mode || 'auto') === 'auto' && (
            info.contentType === 'application/x-bittorrent' ||
            (info.filename && info.filename.toLowerCase().endsWith('.torrent')) ||
            job.name.toLowerCase().endsWith('.torrent')
          );
          if (isTorrentPayload && job.savedPath) {
            const torrentBuf = await readFile(job.savedPath).catch(() => null);
            if (torrentBuf?.length && torrentBuf.length <= 10 * 1024 * 1024) {
              await rm(job.savedPath, { force: true }).catch(() => {});
              await mkdir(join(this.dataDir, '.parts'), { recursive: true });
              await writeFile(this.torrentFilePath(job), torrentBuf);
              job.status = 'downloading';
              job.mode = 'torrent';
              job.savedPath = null;
              job.completedAt = null;
              job.received = 0;
              job.total = null;
              job.name = safeName((info.filename || job.name).replace(/\.torrent$/i, '') || 'torrent');
              job.explicitName = false;
              await this.persist();
              await this.runTorrent(job, signal);
            }
          }
        }
      }
    } catch (error) {
      if (job.status !== 'paused') {
        job.status = 'failed';
        job.error = error.code === 'ENOSPC' ? 'Not enough disk space to finish the download. Free up space and try again.' : error.message;
        this.recordAnalytics(job).catch(() => {});
      }
    } finally {
      job.detail = job.cleanupPending ? 'Downloaded. Temporary data cleanup will be retried when removing this entry.' : null;
      await this.persist();
      this.notify(true);
    }
  }

  async runPython(job, signal) {
    // Use the job-owned staging path. Publishing directly to the final name
    // makes the exclusive finalization step fail with EEXIST.
    const output = this.dataPath(job);
    const args = [PYTHON_DOWNLOADER, job.finalUrl || job.url, output, String(job.segmentsRequested)];
    const python = spawn(process.platform === 'win32' ? 'python' : 'python3', args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks = [];
    let err = '';
    python.stdout.on('data', c => chunks.push(c));
    python.stderr.on('data', c => { err += c.toString(); const m = /Progress:\s*([\d,]+)\s*\/\s*([\d,]+)/.exec(c.toString()); if (m) { job.received = Number(m[1].replace(/,/g, '')); job.total = Number(m[2].replace(/,/g, '')); this.notify(); } });
    const abort = () => { python.kill(); rejectAbort?.(new Error('Download cancelled')); };
    let rejectAbort;
    const code = await new Promise((resolve, reject) => {
      rejectAbort = reject;
      python.on('error', reject);
      python.on('close', resolve);
      signal.addEventListener('abort', abort, { once: true });
    });
    signal.removeEventListener('abort', abort);
    signal.throwIfAborted();
    if (code !== 0) throw new Error(err || `Python downloader exited with code ${code}`);
    const { stat } = await import('node:fs/promises');
    const size = (await stat(output)).size;
    job.total = size;
    job.received = size;
    await this.publish(job, output, signal);
  }

  partPath(job, index) { return join(this.dataDir, '.parts', job.id + '.' + index); }
  dataPath(job) { return join(this.dataDir, '.parts', job.id + '.data'); }
  torrentFilePath(job) {
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(job.id)) throw new Error('Invalid download identity');
    return join(this.dataDir, '.parts', job.id + '.torrentfile');
  }
  torrentPath(job) {
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(job.id)) throw new Error('Invalid download identity');
    return join(this.dataDir, '.parts', job.id + '.torrent');
  }
  mediaPath(job) {
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(job.id)) throw new Error('Invalid download identity');
    return join(this.dataDir, '.parts', job.id + '.media');
  }

  async clearParts(job, resetProgress = true) {
    const legacyCount = job.storage === STORAGE ? job.legacyPartCount || 0 : job.parts.length;
    await Promise.all([
      rm(this.dataPath(job), { force: true }),
      rm(join(this.dataDir, '.parts', job.id + '.assembling'), { force: true }),
      rm(this.mediaPath(job), { recursive: true, force: true }),
      rm(this.torrentPath(job), { recursive: true, force: true }),
      rm(this.torrentFilePath(job), { force: true }),
      ...Array.from({ length: legacyCount }, (_, index) => rm(this.partPath(job, index), { force: true }))
    ]);
    job.parts = [];
    delete job.legacyPartCount;
    delete job.cleanupPending;
    if (resetProgress) job.received = 0;
  }

  async prepareFile(job, fresh = false) {
    if (fresh) {
      const handle = await open(this.dataPath(job), 'w+');
      job.storage = STORAGE;
      job.received = 0;
      return handle;
    }
    const positioned = job.storage === STORAGE;
    const handle = await open(this.dataPath(job), positioned ? 'r+' : 'w+').catch(async error => {
      if (!positioned || error.code !== 'ENOENT') throw error;
      for (const part of job.parts) part.done = 0;
      return open(this.dataPath(job), 'w+');
    });
    try {
      if (!positioned) {
        // Migrate older per-part files once. Keep them until the new manifest is saved.
        for (const [index, part] of job.parts.entries()) {
          part.done = 0;
          const legacy = await open(this.partPath(job, index), 'r').catch(error => {
            if (error.code === 'ENOENT') return null;
            throw error;
          });
          if (!legacy) continue;
          try {
            const size = (await legacy.stat()).size;
            if (part.end === null || size > part.end - part.start + 1) continue;
            for await (const chunk of legacy.createReadStream({ autoClose: false })) {
              await writeAt(handle, chunk, part.start + part.done);
              part.done += chunk.length;
            }
          } finally { await legacy.close(); }
        }
        await handle.sync();
        job.legacyPartCount = job.parts.length;
        job.storage = STORAGE;
        await this.persist();
        await Promise.all(job.parts.map((_, index) => rm(this.partPath(job, index), { force: true })));
        delete job.legacyPartCount;
      } else {
        const size = (await handle.stat()).size;
        for (const part of job.parts) {
          if (!Number.isSafeInteger(part.done) || part.done < 0 || part.start + part.done > size || (part.end !== null && part.done > part.end - part.start + 1)) part.done = 0;
        }
      }
      job.received = job.parts.reduce((sum, part) => sum + part.done, 0);
      return handle;
    } catch (error) { await handle.close(); throw error; }
  }

  async runFile(job, info, signal) {
    if (!job.explicitName) {
      const detected = info.filename ? safeName(info.filename) : nameForType(job.name, info.contentType);
      if (detected) job.name = detected;
    }
    if (job.parts.length && (job.total !== info.total || job.etag !== info.etag || job.lastModified !== info.lastModified || (!info.etag && !info.lastModified))) await this.clearParts(job);
    Object.assign(job, { total: info.total, etag: info.etag, lastModified: info.lastModified, finalUrl: info.finalUrl, ranges: Boolean(info.ranges) });
    if (job.total !== null) {
      const needed = job.total + 64 * 1024 * 1024;
      const free = await this.freeSpace();
      if (free !== null && free < needed) throw new Error(`Not enough disk space: the download needs ${formatBytes(needed)} but only ${formatBytes(free)} is free`);
    }
    const fresh = !job.parts.length;
    if (fresh) job.parts = info.ranges ? segmentPlan(info.total, job.segmentsRequested, this.minimumChunk) : [{ start: 0, end: null, done: 0 }];
    const handle = await this.prepareFile(job, fresh);
    const cursors = new Map(job.parts.map((part, index) => [index, part.done]));
    try {
      await this.persist();
      const pending = job.parts.map((part, index) => index).filter(index => job.parts[index].end === null || job.parts[index].done < job.parts[index].end - job.parts[index].start + 1);
      let next = 0;
      const local = new AbortController();
      const combined = AbortSignal.any([signal, local.signal]);
      let firstError;
      let saving;
      let lastCheckpoint = Date.now();
      const checkpoint = async (force = false) => {
        if (saving) { await saving; if (!force) return; }
        if (!force && Date.now() - lastCheckpoint < 1000) return;
        lastCheckpoint = Date.now();
        // Snapshot only writes already completed before fsync. Later writes are
        // not advertised as resumable until a later checkpoint or graceful pause.
        const completedWrites = [...cursors];
        saving = (async () => {
          await handle.sync();
          for (const [index, done] of completedWrites) job.parts[index].done = done;
          await this.persist();
        })();
        try { await saving; } finally { saving = undefined; }
      };
      const worker = async () => {
        while (next < pending.length && !combined.aborted) {
          const index = pending[next++];
          try { await this.downloadPart(job, job.parts[index], index, handle, cursors, combined, checkpoint); }
          catch (error) { if (!firstError) firstError = error; local.abort(error); }
        }
      };
      await Promise.allSettled(Array.from({ length: Math.min(job.segmentsRequested, pending.length) }, worker));
      // Commit partial prefixes only after all writers stop and the staging data is synced.
      await checkpoint(true);
      if (firstError) throw firstError;
      signal.throwIfAborted();
      const size = (await handle.stat()).size;
      if (job.total !== null && (size !== job.total || job.received !== job.total)) throw new Error('Downloaded file size does not match the source');
    } finally { await handle.close(); }
    signal.throwIfAborted();
    if (job.checksum) await this.verifyChecksum(job, this.dataPath(job), signal);
    await this.publish(job, this.dataPath(job), signal);
  }

  async verifyChecksum(job, path, signal) {
    const hash = createHash('sha256');
    const handle = await open(path, 'r');
    try {
      for await (const chunk of handle.createReadStream({ autoClose: false })) {
        signal.throwIfAborted();
        hash.update(chunk);
      }
    } finally { await handle.close(); }
    const actual = hash.digest('hex');
    if (actual !== job.checksum) throw new Error(`Checksum mismatch: expected ${job.checksum}, downloaded ${actual}. The file may be corrupted or altered in transit.`);
  }

  async publish(job, source, signal) {
    signal.throwIfAborted();
    if (this.overwriteMode === 'replace') await rm(join(this.root, job.name), { force: true });
    for (;;) {
      try {
        await link(source, join(this.root, job.name));
        break;
      } catch (error) {
        if (error.code === 'EEXIST') { job.name = await this.nextAvailableName(job.name); continue; }
        if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'EXDEV'].includes(error.code)) throw error;
        try {
          await copyFile(source, join(this.root, job.name), constants.COPYFILE_EXCL);
          break;
        } catch (copyError) {
          if (copyError.code === 'EEXIST') { job.name = await this.nextAvailableName(job.name); continue; }
          throw copyError;
        }
      }
    }
    job.status = 'completed';
    job.completedAt = Date.now();
    job.total = job.received;
    job.savedPath = join(this.root, job.name);
    this.recordAnalytics(job).catch(() => {});
    try { await this.clearParts(job, false); }
    catch { job.cleanupPending = true; }
  }

  async nextAvailableName(name) {
    const dot = name.lastIndexOf('.');
    const base = dot > 0 ? name.slice(0, dot) : name;
    const extension = dot > 0 ? name.slice(dot) : '';
    for (let index = 2; index < 1000; index++) {
      const candidate = `${base} (${index})${extension}`;
      const exists = await stat(join(this.root, candidate)).then(() => true, error => error.code !== 'ENOENT');
      if (!exists) return candidate;
    }
    throw new Error('File already exists: ' + name);
  }

  async downloadPart(job, part, index, handle, cursors, signal, checkpoint) {
    await this.pool.retry(job.finalUrl, signal, async () => {
      signal.throwIfAborted();
      let done = cursors.get(index);
      // Retrying an unvalidated stream must restart that segment, never append old bytes.
      if (part.end === null || (!job.etag && !job.lastModified)) {
        job.received -= done;
        done = 0;
        cursors.set(index, 0);
        if (part.end === null) await handle.truncate(0);
      }
      if (part.end !== null && done === part.end - part.start + 1) {
        return;
      }
      const start = part.start + done;
      const headers = directRequestHeaders(job);
      if (part.end !== null) headers.Range = 'bytes=' + start + '-' + part.end;
      if (headers.Range && job.etag) headers['If-Range'] = job.etag;
      else if (headers.Range && job.lastModified) headers['If-Range'] = job.lastModified;
      await this.pool.response(job.finalUrl, { signal, headers }, async (response, pulse, requestSignal) => {
        if (part.end !== null && (response.status !== 206 || response.headers.get('content-range') !== 'bytes ' + start + '-' + part.end + '/' + job.total)) throw new Error('Server range response changed; cannot safely resume');
        job.detail = null;
        const startTime = Date.now();
        let windowBytes = 0;
        let windowStart = startTime;
        for await (const chunk of response.body) {
          requestSignal.throwIfAborted();
          if (part.end !== null && done + chunk.length > part.end - part.start + 1) throw new Error('Server sent bytes outside the requested range');
          if (this.speedLimit > 0) {
            const now = Date.now();
            if (now - windowStart >= 1000) { windowStart = now; windowBytes = 0; }
            windowBytes += chunk.length;
            if (windowBytes > this.speedLimit) {
              await new Promise(resolve => setTimeout(resolve, 1000));
              windowStart = Date.now(); windowBytes = 0;
            }
          }
          await writeAt(handle, chunk, part.start + done);
          done += chunk.length;
          cursors.set(index, done);
          job.received += chunk.length;
          if (!this._bandwidth.since) this._bandwidth.since = Date.now();
          this._bandwidth.total += chunk.length;
          this._bandwidth.window.push({ t: Date.now(), b: chunk.length });
          job._window = job._window || [];
          job._window.push({ t: Date.now(), b: chunk.length });
          pulse();
          this.notify();
          await checkpoint();
        }
        if (part.end !== null && done !== part.end - part.start + 1) throw new TransferError('Incomplete range response', { retryable: true });
      });
    }, this.retryNote(job));
  }
}
