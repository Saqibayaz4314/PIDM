const token = document.body.dataset.token;
const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];

const jobsElement = $('#jobs');
const tableScroll = $('#table-scroll');
const tableHead = $('#table-head');
const messageElement = $('#message');
const qualityElement = $('#quality');
const videoOptions = $('#video-options');
const inspectButton = $('#inspect-video');
const integrationDialog = $('#integration-dialog');
const urlInput = $('#url');

const views = new Map();
const pending = new Set();
const selected = new Set();
const speedSamples = [];
let jobs = [];
let settings = {};
let categoriesState = { builtin: [], custom: [] };
let queuesState = { queues: {}, autoPause: null };
let schedulerTasks = [];
let historyEvents = [];
let filter = 'all';
let category = 'all';
let sortKey = null;
let sortDesc = false;
let anchorIndex = -1;
let lastVisible = [];
let inspectedUrl = null;
let inspectedMediaUrl = null;
let inspectedSource = null;
let inspection;
let probeController = null;
let refreshing = false;
let refreshRequested = false;
let updateAvailable = false;
let updateLatest = '';
let suppressSortClick = false;
let appVersion = $('#app-version')?.textContent || '';
const completionQueue = [];
let suppressCompletionDialog = false;
let activeCompletion = null;
let progressJobId = null;
const progressSamples = [];
let schedMonth = new Date();
let schedSelected = new Date();
let editingTaskId = null;
let qmSelected = null;
let grabResults = [];
let pendingTorrentFile = null;
const SUPPORTED_URL_RE = /^(?:https?:\/\/|ftps?:\/\/|magnet:\?)/i;

const catTitles = { all: 'All', documents: 'Documents', music: 'Music', videos: 'Videos', programs: 'Programs', archives: 'Archives', images: 'Images', other: 'Other' };
const catIcons = { all: 'grid', documents: 'file', music: 'music', videos: 'film', programs: 'package', archives: 'archive', images: 'image', other: 'more' };
const statuses = { downloading: ['Downloading', 'download'], queued: ['Queued', 'clock'], completed: ['Completed', 'check'], paused: ['Paused', 'pause'], failed: ['Failed', 'alert'] };
const statusOrder = { downloading: 0, queued: 1, paused: 2, failed: 3, completed: 4 };
const catExt = {
  documents: ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'rtf', 'odt', 'csv'],
  music: ['mp3', 'wav', 'aac', 'flac', 'ogg', 'wma', 'm4a'],
  videos: ['mp4', 'mkv', 'webm', 'mov', 'avi', 'flv', 'wmv', 'm4v'],
  programs: ['exe', 'msi', 'dmg', 'pkg', 'apk'],
  archives: ['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz', 'iso'],
  images: ['jpg', 'jpeg', 'png', 'gif', 'bmp', 'webp', 'svg', 'ico', 'avif']
};
const grabIcons = { image: 'image', document: 'file', video: 'film', audio: 'music', archive: 'archive', other: 'download' };

/* ---------- helpers ---------- */
function icon(name) {
  const element = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  element.setAttribute('class', 'icon');
  element.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', '/icons.svg#' + name);
  element.append(use);
  return element;
}
function textElement(tag, className) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  return element;
}
function actionButton(action, label, symbol, danger) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'icon-button' + (danger ? ' danger' : '');
  button.dataset.action = action;
  button.title = label;
  button.setAttribute('aria-label', label);
  button.append(icon(symbol));
  return button;
}
function notify(message, tone = 'success') {
  messageElement.textContent = message;
  messageElement.dataset.tone = tone;
  messageElement.hidden = !message;
  clearTimeout(notify.timer);
  if (message) notify.timer = setTimeout(() => notify('', tone), 5000);
}
async function api(path, options = {}) {
  let response;
  for (let attempt = 0; ; attempt++) {
    response = await fetch('/api/' + path, { ...options, headers: { 'X-Download-Token': token, 'Content-Type': 'application/json', ...options.headers } });
    if (response.status !== 429 || attempt >= 1) break;
    await new Promise(resolve => setTimeout(resolve, 1200));
  }
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'HTTP ' + response.status);
  return result;
}
function formatBytes(value) {
  if (!Number.isFinite(value) || value < 0) return 'Size unknown';
  if (value === 0) return '0 B';
  const unit = Math.min(4, Math.max(0, Math.floor(Math.log(value) / Math.log(1024))));
  return (value / Math.pow(1024, unit)).toFixed(unit ? 1 : 0) + ' ' + ['B', 'KB', 'MB', 'GB', 'TB'][unit];
}
function formatSpeed(bytesPerSec) {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '0 B/s';
  const unit = Math.min(4, Math.max(0, Math.floor(Math.log(bytesPerSec) / Math.log(1024))));
  return (bytesPerSec / Math.pow(1024, unit)).toFixed(unit ? 1 : 0) + ' ' + ['B/s', 'KB/s', 'MB/s', 'GB/s', 'TB/s'][unit];
}
function formatEta(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '—';
  if (seconds < 60) return Math.ceil(seconds) + 's';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return minutes + 'm ' + Math.ceil(seconds % 60) + 's';
  return Math.floor(minutes / 60) + 'h ' + (minutes % 60) + 'm';
}
function formatDate(timestamp) {
  if (!timestamp) return '—';
  const date = new Date(timestamp);
  const now = new Date();
  const isToday = date.toDateString() === now.toDateString();
  const timeStr = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  if (isToday) return 'Today ' + timeStr;
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' ' + timeStr;
}
function progressRatio(job) { return job.total ? Math.min(1, (job.received || 0) / job.total) : 0; }
function categoryFor(job) {
  const name = (job.name || '').toLowerCase();
  const ext = name.slice(name.lastIndexOf('.') + 1);
  for (const [cat, extensions] of Object.entries(catExt)) if (extensions.includes(ext)) return cat;
  if (job.mode === 'video' || typeof job.quality === 'number') return 'videos';
  return 'other';
}
function effectiveCategory(job) { return job.category ?? categoryFor(job); }
function matchesFilter(job, selected, cat) {
  if (selected !== 'all' && job.status !== selected) return false;
  if (cat !== 'all' && effectiveCategory(job) !== cat) return false;
  return true;
}
function closeOnBackdrop(dialog) {
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const bounds = dialog.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close();
  });
}
function propertyRow(label, value) {
  const dt = textElement('dt', 'property-label');
  dt.textContent = label;
  const dd = textElement('dd', 'property-value');
  dd.textContent = value;
  return [dt, dd];
}
async function copyText(value, label) {
  try {
    await navigator.clipboard.writeText(value);
    toast(label + ' copied to the clipboard.', { tone: 'info' });
  } catch {
    toast('Copying was blocked by the browser. Select the text manually instead.', { tone: 'error' });
  }
}

/* ---------- toasts ---------- */
const toastsElement = textElement('div', 'toasts');
toastsElement.setAttribute('aria-live', 'polite');
document.body.append(toastsElement);
function toast(message, { tone = 'info', title = '', actions = [], sticky = false } = {}) {
  const item = textElement('div', 'toast');
  item.dataset.tone = tone;
  const iconWrap = textElement('span', 'toast-icon');
  iconWrap.append(icon({ success: 'check', error: 'alert', warning: 'alert', info: 'download' }[tone] || 'download'));
  const body = textElement('div', 'toast-body');
  if (title) {
    const heading = textElement('strong', 'toast-title');
    heading.textContent = title;
    body.append(heading);
  }
  const text = textElement('p', 'toast-text');
  text.textContent = message;
  body.append(text);
  if (actions.length) {
    const row = textElement('div', 'toast-actions');
    for (const action of actions) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'toast-action' + (action.tone === 'primary' ? ' primary' : '');
      button.textContent = action.label;
      button.addEventListener('click', () => {
        dismiss();
        void Promise.resolve().then(() => action.run()).catch(error => toast(error.message, { tone: 'error' }));
      });
      row.append(button);
    }
    body.append(row);
  }
  item.append(iconWrap, body);
  const close = actionButton('close', 'Dismiss', 'close');
  close.classList.add('toast-close');
  close.addEventListener('click', dismiss);
  item.append(close);
  placeToasts();
  toastsElement.append(item);
  let timer = null;
  function dismiss() {
    if (item.dataset.dismissed) return;
    item.dataset.dismissed = 'true';
    clearTimeout(timer);
    item.remove();
  }
  const duration = Number(settings.preferences?.toastDuration ?? 6);
  if (!sticky && duration > 0) timer = setTimeout(dismiss, duration * 1000);
  return dismiss;
}
const confirmation = $('#confirm-dialog');
let pendingConfirmation = null;

function confirmAction(message, title, { label = 'Confirm', run }) {
  if (confirmation.open) return;
  const owner = document.activeElement?.closest('dialog[open]') || $('dialog[open]');
  $('#confirm-title').textContent = title;
  $('#confirm-message').textContent = message;
  const accept = $('#confirm-accept');
  accept.textContent = label;
  accept.className = label.startsWith('Pause') ? 'button primary' : 'button danger';
  pendingConfirmation = { run, owner };
  confirmation.showModal();
}
function finishConfirmation(accepted) {
  if (!confirmation.open) return;
  const request = pendingConfirmation;
  pendingConfirmation = null;
  confirmation.close();
  if (!accepted || !request || (request.owner && !request.owner.open)) return;
  void Promise.resolve().then(request.run).catch(error => toast(error.message, { tone: 'error' }));
}
$('#confirm-accept').addEventListener('click', () => finishConfirmation(true));
$('#close-confirm').addEventListener('click', () => finishConfirmation(false));
$('#cancel-confirm').addEventListener('click', () => finishConfirmation(false));
confirmation.addEventListener('cancel', event => {
  event.preventDefault();
  finishConfirmation(false);
});
document.addEventListener('close', event => {
  if (event.target.open) return;
  if (event.target === confirmation) pendingConfirmation = null;
  if (event.target === pendingConfirmation?.owner) finishConfirmation(false);
  if (toastsElement.parentElement === event.target) placeToasts();
}, true);

function placeToasts() {
  const host = document.activeElement?.closest('dialog[open]') || $('dialog[open]');
  // Keep notifications out of the way of a pending decision.
  const target = host && host !== confirmation ? host : document.body;
  if (toastsElement.parentElement !== target) target.append(toastsElement);
}
function applyPreferences() {
  const prefs = settings.preferences || {};
  document.documentElement.style.setProperty('--ui-row-height', (prefs.rowHeight || 56) + 'px');
  document.documentElement.style.setProperty('--ui-font-size', (prefs.fontSize || 14) + 'px');
  document.body.classList.toggle('compact', Boolean(prefs.compact));
  toastsElement.dataset.position = prefs.toastPosition === 'bottom' ? 'bottom' : 'top';
  $('#view-compact').checked = Boolean(prefs.compact);
  applyColumns();
}

/* ---------- prompt dialog ---------- */
const promptDialog = $('#prompt-dialog');
function openPrompt(title, value = '') {
  return new Promise(resolve => {
    let settled = false;
    const done = result => {
      if (settled) return;
      settled = true;
      promptDialog.close();
      resolve(result);
    };
    $('#prompt-title').textContent = title;
    $('#prompt-input').value = value;
    $('#prompt-status').textContent = '';
    const ok = () => {
      const v = $('#prompt-input').value.trim();
      if (!v) { $('#prompt-status').textContent = 'Enter a value first.'; return; }
      done(v);
    };
    $('#ok-prompt').onclick = ok;
    $('#cancel-prompt').onclick = () => done(null);
    $('#close-prompt').onclick = () => done(null);
    $('#prompt-input').onkeydown = event => { if (event.key === 'Enter') ok(); };
    promptDialog.onclose = () => { if (!promptDialog.open) done(null); };
    promptDialog.showModal();
  });
}

/* ---------- transitions ---------- */
const previousStatuses = new Map();
const pageStartedAt = Date.now();
function detectTransitions(list) {
  const currentIds = new Set(list.map(job => job.id));
  for (const id of previousStatuses.keys()) if (!currentIds.has(id)) previousStatuses.delete(id);
  for (const job of list) {
    const before = previousStatuses.get(job.id);
    previousStatuses.set(job.id, job.status);
    if (before === job.status) continue;
    // A fast download can finish between two polls: it is first seen as
    // completed. Treat that as a completion too, but only for jobs created
    // during this page session so historical rows never replay events.
    const firstSightFinished = before === undefined && job.createdAt >= pageStartedAt;
    if (before === undefined && !firstSightFinished) continue;
    if (job.status === 'completed') {
      if (suppressCompletionDialog || settings.preferences?.silent) {
        toast('"' + job.name + '" has finished.', {
          tone: 'success',
          title: 'Download complete',
          actions: [
            { label: 'Open file', tone: 'primary', run: () => api('jobs/' + job.id + '/open', { method: 'POST' }) },
            { label: 'Open folder', run: () => api('jobs/' + job.id + '/reveal', { method: 'POST' }) }
          ]
        });
      } else {
        completionQueue.push(job);
        showNextCompletion();
      }
    } else if (job.status === 'failed') {
      if (settings?.preferences?.silent || $('dialog[open]')) {
        toast(job.error || 'The download failed.', {
          tone: 'error',
          title: 'Download failed',
          actions: [{ label: 'Retry', tone: 'primary', run: () => api('jobs/' + job.id + '/resume', { method: 'POST' }) }]
        });
      } else {
        showErrorDialog(job);
      }
    }
  }
}

/* ---------- columns ---------- */
const columnState = loadColumnState();
function loadColumnState() {
  const state = {
    order: ['check', 'num', 'name', 'size', 'status', 'progress', 'speed', 'eta', 'category', 'date'],
    widths: { check: 36, num: 38, name: 'minmax(240px, 3fr)', size: 90, status: 120, progress: 135, speed: 90, eta: 85, category: 100, date: 135 },
    hidden: { actions: true }
  };
  try {
    const saved = JSON.parse(localStorage.getItem('pidm.columns') || '{}');
    if (Array.isArray(saved.order) && saved.order.length >= 8) {
      state.order = saved.order.filter(k => k !== 'actions');
    }
    if (saved.widths && typeof saved.widths === 'object') {
      state.widths = { ...state.widths, ...saved.widths };
      if (typeof state.widths.name === 'string' && !state.widths.name.includes('minmax')) {
        state.widths.name = 'minmax(240px, 3fr)';
      }
    }
    if (saved.hidden && typeof saved.hidden === 'object') state.hidden = { ...state.hidden, ...saved.hidden, actions: true };
  } catch { /* defaults */ }
  for (const key of Object.keys(state.hidden)) {
    const checkbox = $('#col-' + key);
    if (checkbox) checkbox.checked = !state.hidden[key];
  }
  return state;
}
function saveColumnState() {
  localStorage.setItem('pidm.columns', JSON.stringify({ order: columnState.order, widths: columnState.widths, hidden: columnState.hidden }));
}
function columnTemplate() {
  return columnState.order
    .filter(key => !columnState.hidden[key])
    .map(key => {
      const w = columnState.widths[key];
      if (key === 'name') return typeof w === 'string' && w.includes('minmax') ? w : 'minmax(220px, 2.5fr)';
      return typeof w === 'number' ? 'minmax(0,' + w + 'px)' : (w ?? 'auto');
    })
    .join(' ');
}
function applyColumns() {
  const template = columnTemplate();
  tableHead.style.gridTemplateColumns = template;
  for (const view of views.values()) view.row.style.gridTemplateColumns = template;
}
function updateSortIndicators() {
  $$('.col[data-sort]').forEach(col => {
    const active = col.dataset.sort === sortKey;
    col.classList.toggle('sorted', active);
    const arrow = col.querySelector('.sort-arrow');
    if (arrow) arrow.textContent = active ? (sortDesc ? '▼' : '▲') : '';
  });
}
const sorters = {
  name: (a, b) => a.name.localeCompare(b.name),
  size: (a, b) => (a.total ?? -1) - (b.total ?? -1),
  status: (a, b) => (statusOrder[a.status] ?? 9) - (statusOrder[b.status] ?? 9),
  progress: (a, b) => progressRatio(a) - progressRatio(b),
  speed: (a, b) => (a.speed || 0) - (b.speed || 0),
  eta: (a, b) => (a.eta ?? 1e12) - (b.eta ?? 1e12),
  category: (a, b) => effectiveCategory(a).localeCompare(effectiveCategory(b)),
  date: (a, b) => (a.createdAt || 0) - (b.createdAt || 0)
};

/* ---------- table rows ---------- */
function createView(id) {
  const row = textElement('article', 'job');
  row.dataset.id = id;
  row.style.gridTemplateColumns = columnTemplate();
  const checkCell = textElement('div', 'col');
  const check = document.createElement('input');
  check.type = 'checkbox';
  check.className = 'job-check';
  check.setAttribute('aria-label', 'Select download');
  checkCell.append(check);
  const numCell = textElement('div', 'col job-num');
  const fileCell = textElement('div', 'col file-cell');
  const fileIcon = textElement('div', 'file-icon');
  const info = textElement('div', 'file-info');
  const title = textElement('strong', 'file-title');
  const source = textElement('small', 'file-source');
  const error = textElement('p', 'job-error');
  info.append(title, source, error);
  fileCell.append(fileIcon, info);
  const sizeCell = textElement('div', 'col job-size');
  const statusCell = textElement('div', 'col status-cell');
  const badge = textElement('span', 'status-badge');
  const meta = textElement('small', 'job-meta');
  statusCell.append(badge, meta);
  const progressCell = textElement('div', 'col progress-cell');
  const progress = textElement('progress', 'job-progress');
  const progressText = textElement('span', 'progress-text');
  progressCell.append(progress, progressText);
  const speedCell = textElement('div', 'col job-speed');
  const etaCell = textElement('div', 'col job-eta');
  const catCell = textElement('div', 'col');
  const catBadge = textElement('span', 'job-cat');
  catCell.append(catBadge);
  const dateCell = textElement('div', 'col job-date');
  const actions = textElement('div', 'col job-actions');
  actions.hidden = true;
  const toggle = actionButton('pause', 'Pause download', 'pause');
  const menu = actionButton('menu', 'More actions', 'more');
  const reveal = actionButton('reveal', 'Show in folder', 'folder');
  const remove = actionButton('remove', 'Remove from list; completed file is kept', 'trash', true);
  actions.append(toggle, menu, reveal, remove);
  row.append(checkCell, numCell, fileCell, sizeCell, statusCell, progressCell, speedCell, etaCell, catCell, dateCell, actions);
  return { row, check, num: numCell, fileIcon, title, source, error, size: sizeCell, badge, meta, progress, progressText, speed: speedCell, eta: etaCell, cat: catBadge, date: dateCell, toggle, menu, reveal, remove };
}
function updateView(view, job, index) {
  const ext = (job.name.split('.').pop() || '').toLowerCase();
  const video = job.mode === 'video' || typeof job.quality === 'number' || /\.(mp4|mkv|webm|mov|avi|flv|m4v)$/i.test(job.name);
  view.row.dataset.status = job.status;
  view.row.dataset.category = effectiveCategory(job);
  view.row.classList.toggle('selected', selected.has(job.id));
  view.check.checked = selected.has(job.id);
  view.num.textContent = String(index + 1);
  view.title.textContent = job.name;
  view.title.title = job.name;
  
  let fileKind = 'file';
  let iconName = 'file';
  if (job.mode === 'torrent') { fileKind = 'torrent'; iconName = 'package'; }
  else if (video || catExt.videos.includes(ext)) { fileKind = 'video'; iconName = 'film'; }
  else if (catExt.programs.includes(ext) || ext === 'iso') { fileKind = 'program'; iconName = 'package'; }
  else if (catExt.archives.includes(ext)) { fileKind = 'archive'; iconName = 'archive'; }
  else if (catExt.images.includes(ext)) { fileKind = 'image'; iconName = 'image'; }
  else if (catExt.music.includes(ext)) { fileKind = 'music'; iconName = 'music'; }
  else if (catExt.documents.includes(ext)) { fileKind = 'document'; iconName = 'file'; }

  view.fileIcon.className = 'file-icon ' + fileKind;
  if (view.fileIcon.dataset.kind !== fileKind) {
    view.fileIcon.replaceChildren(icon(iconName));
    view.fileIcon.dataset.kind = fileKind;
  }
  if (job.mode === 'torrent') {
    const seeds = job.torrent?.seeders;
    view.source.textContent = typeof seeds === 'number' && job.status === 'downloading' ? `Torrent · ${seeds} seeds` : 'Torrent / Magnet';
  } else {
    try {
      const parsed = new URL(job.url);
      view.source.textContent = /^ftps?:$/i.test(parsed.protocol) ? `${parsed.hostname} (${parsed.protocol.slice(0, -1).toUpperCase()})` : parsed.hostname;
    } catch { view.source.textContent = 'Download'; }
  }
  view.source.title = job.url;
  const status = statuses[job.status] || [job.status, 'clock'];
  if (view.badge.dataset.state !== job.status) {
    view.badge.replaceChildren(icon(status[1]), document.createTextNode(status[0]));
    view.badge.dataset.state = job.status;
  }
  if (job.status === 'queued') {
    view.meta.textContent = job.startAt && job.startAt > Date.now() ? 'Scheduled ' + formatDate(job.startAt) : 'Waiting in queue';
  } else if (job.status === 'downloading') {
    view.meta.textContent = job.mode === 'torrent' ? 'Torrent · ' + (job.queue || 'main') : 'Queue: ' + (job.queue || 'main');
  } else if (job.status === 'completed') {
    view.meta.textContent = 'Saved to disk';
  } else if (job.status === 'failed') {
    view.meta.textContent = 'Click Resume to retry';
  } else {
    view.meta.textContent = job.received ? formatBytes(job.received) + ' saved' : 'Waiting to resume';
  }
  let size = job.total ? formatBytes(job.total) : formatBytes(job.received);
  if (video && job.status === 'downloading' && !job.total) size = 'Stream · ' + formatBytes(job.received);
  view.size.textContent = size;
  view.size.title = job.total ? formatBytes(job.received) + ' / ' + formatBytes(job.total) : size;

  const ratio = job.total ? Math.min(1, (job.received || 0) / job.total) : 0;
  if (job.status === 'completed') {
    view.progress.max = 100;
    view.progress.value = 100;
    view.progress.hidden = false;
    view.progressText.textContent = '100%';
    view.progressText.dataset.fill = 'high';
    view.progressText.hidden = false;
  } else if (job.status === 'queued') {
    view.progress.max = 100;
    view.progress.value = 0;
    view.progress.hidden = false;
    view.progressText.textContent = '0%';
    delete view.progressText.dataset.fill;
    view.progressText.hidden = false;
  } else {
    view.progress.max = job.total || 1;
    if (job.total) view.progress.value = Math.min(job.received || 0, job.total);
    else if (job.status === 'downloading') view.progress.removeAttribute('value');
    else view.progress.value = 0;
    view.progress.hidden = false;
    view.progressText.textContent = job.total ? Math.round(ratio * 100) + '%' : (video && job.status === 'downloading' ? 'Stream' : '—');
    if (job.total && ratio >= 0.55) view.progressText.dataset.fill = 'high';
    else delete view.progressText.dataset.fill;
    view.progressText.hidden = false;
  }

  view.speed.textContent = job.status === 'downloading' ? formatSpeed(job.speed || 0) : '—';
  view.eta.textContent = job.status === 'downloading' && job.eta ? formatEta(job.eta) : '—';
  const cat = effectiveCategory(job);
  view.cat.textContent = catTitles[cat] || cat;
  view.cat.title = catTitles[cat] || cat;
  view.date.textContent = formatDate(job.createdAt);
  view.date.title = formatDate(job.createdAt);
  view.error.textContent = job.error || job.detail || '';
  view.error.hidden = !job.error && !job.detail;
  const active = ['downloading', 'queued'].includes(job.status);
  view.toggle.hidden = !['downloading', 'queued', 'paused', 'failed'].includes(job.status);
  view.reveal.hidden = job.status !== 'completed';
  const action = active ? 'pause' : 'resume';
  if (view.toggle.dataset.action !== action) {
    view.toggle.dataset.action = action;
    view.toggle.replaceChildren(icon(active ? 'pause' : 'play'));
  }
  view.toggle.title = active ? 'Pause download' : 'Resume download';
  view.toggle.setAttribute('aria-label', view.toggle.title);
  view.toggle.disabled = pending.has(job.id);
  view.menu.disabled = pending.has(job.id);
  view.remove.disabled = pending.has(job.id);
}
function sortVisible(list) {
  if (sortKey && sorters[sortKey]) {
    list.sort(sorters[sortKey]);
    if (sortDesc) list.reverse();
  } else {
    list.reverse();
  }
}
function render() {
  for (const id of selected) if (!jobs.some(job => job.id === id)) selected.delete(id);
  $$('[data-count]').forEach(element => {
    const key = element.dataset.count;
    const value = key.startsWith('cat-') ? key.slice(4) : null;
    const count = value !== null
      ? jobs.filter(job => effectiveCategory(job) === value).length
      : jobs.filter(job => matchesFilter(job, key, 'all')).length;
    element.textContent = String(count);
  });
  $$('.nav-item[data-filter]').forEach(item => {
    const on = item.dataset.filter === filter;
    item.classList.toggle('selected', on);
    if (on) item.setAttribute('aria-current', 'page'); else item.removeAttribute('aria-current');
  });
  $$('.nav-item[data-category]').forEach(item => {
    const on = item.dataset.category === category;
    item.classList.toggle('selected', on);
    if (on) item.setAttribute('aria-current', 'page'); else item.removeAttribute('aria-current');
  });
  const term = $('#search').value.trim().toLowerCase();
  const scope = $('#search-scope').value;
  const visible = jobs.filter(job => {
    if (!matchesFilter(job, filter, category)) return false;
    if (!term) return true;
    const cat = effectiveCategory(job);
    const haystack = scope === 'name' ? job.name
      : scope === 'url' ? job.url
      : scope === 'category' ? cat + ' ' + (catTitles[cat] || '')
      : scope === 'status' ? job.status
      : job.name + ' ' + job.url + ' ' + job.status + ' ' + (catTitles[cat] || '');
    return haystack.toLowerCase().includes(term);
  });
  sortVisible(visible);
  lastVisible = visible;
  updateSortIndicators();
  $('#select-all').checked = visible.length > 0 && visible.every(job => selected.has(job.id));
  $('#select-all').indeterminate = visible.length > 0 && !$('#select-all').checked && visible.some(job => selected.has(job.id));
  const rowHeight = Number(settings.preferences?.rowHeight) || 56;
  $('#table-spacer').style.height = (visible.length * rowHeight) + 'px';
  const scrollTop = tableScroll.scrollTop;
  const start = Math.max(0, Math.floor(scrollTop / rowHeight) - 6);
  const end = Math.min(visible.length, Math.ceil((scrollTop + tableScroll.clientHeight) / rowHeight) + 6);
  const live = new Set(jobs.map(job => job.id));
  for (const [id, view] of views) if (!live.has(id)) { view.row.remove(); views.delete(id); }
  const wanted = new Set();
  for (let i = start; i < end; i++) wanted.add(visible[i].id);
  for (const [id, view] of views) if (!wanted.has(id)) view.row.hidden = true;
  for (let i = start; i < end; i++) {
    const job = visible[i];
    let view = views.get(job.id);
    if (!view) {
      view = createView(job.id);
      views.set(job.id, view);
      jobsElement.append(view.row);
    }
    updateView(view, job, i);
    view.row.style.top = (i * rowHeight) + 'px';
    view.row.hidden = false;
  }
  if (views.size > 150) {
    for (const [id, view] of views) {
      if (views.size <= 150) break;
      if (view.row.hidden) { view.row.remove(); views.delete(id); }
    }
  }
  $('#count').textContent = visible.length + (visible.length === 1 ? ' file' : ' files');
  $('#empty-state').hidden = visible.length > 0;
  $('#empty-title').textContent = term ? 'No matching downloads' : (filter !== 'all' || category !== 'all') ? 'No downloads here' : 'Ready when you are';
  $('#empty-copy').textContent = term ? 'Try a different search or scope.' : 'Use Add URL or Batch to start downloading.';
  const active = jobs.filter(job => ['downloading', 'queued'].includes(job.status)).length;
  $('#library-summary').textContent = jobs.length + ' downloads · ' + active + ' active';
  updateToolbarAndMenus();
}
function updateToolbarAndMenus() {
  const sel = [...selected].map(id => jobs.find(job => job.id === id)).filter(Boolean);
  const any = sel.length > 0;
  const canResume = sel.some(job => ['paused', 'failed'].includes(job.status));
  const canPause = sel.some(job => ['downloading', 'queued'].includes(job.status));
  $('#tb-resume').disabled = !canResume;
  $('#tb-pause').disabled = !canPause;
  $('#tb-stop').disabled = !any;
  $('#tb-delete').disabled = !any;
  $('#menu-resume').disabled = !canResume;
  $('#menu-pause').disabled = !canPause;
  $('#menu-stop').disabled = !any;
  $('#menu-delete').disabled = !any;
  $('#menu-properties').disabled = sel.length !== 1;
  $('#menu-open-file').disabled = !(sel.length === 1 && sel[0].status === 'completed');
  $('#menu-open-folder').disabled = !(sel.length === 1 && sel[0].status === 'completed');
}
function singleSelected() {
  if (selected.size !== 1) return null;
  const id = [...selected][0];
  return jobs.find(job => job.id === id) || null;
}
function selectOnly(id, index) {
  selected.clear();
  selected.add(id);
  anchorIndex = index;
}
function toggleSelect(id, index) {
  if (selected.has(id)) selected.delete(id);
  else selected.add(id);
  anchorIndex = index;
}
function selectRange(from, to) {
  const [a, b] = from < to ? [from, to] : [to, from];
  for (let i = a; i <= b; i++) if (lastVisible[i]) selected.add(lastVisible[i].id);
}
async function toggleJob(job) {
  const action = ['downloading', 'queued'].includes(job.status) ? 'pause' : 'resume';
  try {
    await api('jobs/' + job.id + '/' + action, { method: 'POST' });
    await refresh();
  } catch (error) { toast(error.message, { tone: 'error' }); }
}
async function runSelected(action) {
  const ids = [...selected];
  if (!ids.length) return toast('Select downloads first.', { tone: 'warning' });
  const results = await Promise.allSettled(ids.map(id => api('jobs/' + id + '/' + action, { method: 'POST' })));
  const failures = results.filter(result => result.status === 'rejected').length;
  toast(failures
    ? 'Applied to ' + (ids.length - failures) + ' of ' + ids.length + ' downloads.'
    : (action === 'resume' ? 'Selected downloads are back in the queue.' : 'Selected downloads are paused.'),
  { tone: failures ? 'warning' : 'success', title: action === 'resume' ? 'Resumed' : 'Paused' });
  await refresh();
}
function removeSelected() {
  requestRemoval([...selected]);
}
function requestRemoval(ids, all = false) {
  if (!ids.length) return toast('Select downloads first.', { tone: 'warning' });
  const job = ids.length === 1 && jobs.find(item => item.id === ids[0]);
  const subject = job ? '"' + job.name + '"' : ids.length + ' downloads';
  const title = all ? 'Delete all downloads' : job ? 'Remove download' : 'Remove downloads';
  const warning = job && job.status === 'completed'
    ? 'The finished file stays on disk.'
    : 'Finished files stay on disk. Partial data will be discarded.';
  confirmAction('Remove ' + subject + ' from the list? ' + warning, title, {
    label: all ? 'Delete all' : 'Remove',
    run: async () => {
      // Only remove jobs included in the prompt, even if a refresh added more.
      const queue = ids.filter(id => !pending.has(id));
      let failures = ids.length - queue.length;
      const removing = new Set(queue);
      for (let i = completionQueue.length - 1; i >= 0; i--) {
        if (removing.has(completionQueue[i].id)) completionQueue.splice(i, 1);
      }
      queue.forEach(id => pending.add(id));
      render();
      async function worker() {
        while (queue.length) {
          const id = queue.pop();
          try {
            await api('jobs/' + id + '/remove', { method: 'POST' });
            selected.delete(id);
            if (id === progressJobId) progressDialog.close();
            if (activeCompletion?.id === id && completedDialog.open) completedDialog.close();
            if (activeErrorJob?.id === id && errorDialog?.open) errorDialog.close();
          } catch {
            failures++;
          } finally {
            pending.delete(id);
          }
        }
      }
      await Promise.all(Array.from({ length: Math.min(4, queue.length) }, worker));
      await refresh();
      render();
      if (failures) toast('Could not remove ' + failures + ' of ' + ids.length + ' downloads. Please retry.', { tone: 'error' });
    }
  });
}
function handleRowAction(id, action, anchorElement) {
  if (action === 'remove') return requestRemoval([id]);
  if (action === 'menu') {
    const job = jobs.find(item => item.id === id);
    if (job) openContextMenu(job, anchorElement);
    return;
  }
  if (pending.has(id)) return;
  pending.add(id);
  render();
  api('jobs/' + id + '/' + action, { method: 'POST' })
    .then(() => refresh())
    .catch(error => toast(error.message, { tone: 'error' }))
    .finally(() => { pending.delete(id); render(); });
}
jobsElement.addEventListener('click', event => {
  const row = event.target.closest('.job[data-id]');
  if (!row) return;
  const id = row.dataset.id;
  const index = lastVisible.findIndex(job => job.id === id);
  if (event.target.closest('button[data-action]')) {
    handleRowAction(id, event.target.closest('button[data-action]').dataset.action, event.target.closest('button[data-action]'));
    return;
  }
  if (event.target.closest('.job-check')) {
    toggleSelect(id, index);
    render();
    return;
  }
  if (event.ctrlKey || event.metaKey) toggleSelect(id, index);
  else if (event.shiftKey && anchorIndex >= 0) selectRange(anchorIndex, index);
  else {
    if (selected.size === 1 && selected.has(id)) {
      selected.clear();
      anchorIndex = -1;
    } else {
      selectOnly(id, index);
    }
  }
  render();
});
tableScroll.addEventListener('click', event => {
  if (event.target === tableScroll || event.target === jobsElement || event.target.id === 'table-spacer') {
    if (selected.size) {
      selected.clear();
      anchorIndex = -1;
      render();
    }
  }
});
jobsElement.addEventListener('dblclick', event => {
  const row = event.target.closest('.job[data-id]');
  if (!row || event.target.closest('button, input')) return;
  const job = jobs.find(item => item.id === row.dataset.id);
  if (!job) return;
  if (['downloading', 'queued', 'paused', 'failed'].includes(job.status)) openProgress(job);
  else openProperties(job);
});
jobsElement.addEventListener('contextmenu', event => {
  const row = event.target.closest('.job[data-id]');
  if (!row) return;
  event.preventDefault();
  const job = jobs.find(item => item.id === row.dataset.id);
  if (!job) return;
  if (!selected.has(job.id)) { selected.clear(); selected.add(job.id); render(); }
  openContextMenu(job, { getBoundingClientRect: () => ({ left: event.clientX, bottom: event.clientY, width: 0, height: 0 }) });
});
$('#select-all').addEventListener('change', event => {
  if (event.target.checked) lastVisible.forEach(job => selected.add(job.id));
  else lastVisible.forEach(job => selected.delete(job.id));
  anchorIndex = 0;
  render();
});
tableScroll.addEventListener('scroll', render);

/* ---------- column resize & reorder ---------- */
tableHead.addEventListener('click', event => {
  if (suppressSortClick) { suppressSortClick = false; return; }
  const col = event.target.closest('.col[data-sort]');
  if (!col || event.target.closest('.col-resizer')) return;
  const key = col.dataset.sort;
  if (sortKey === key) sortDesc = !sortDesc;
  else { sortKey = key; sortDesc = false; }
  render();
});
tableHead.addEventListener('mousedown', event => {
  if (event.button !== 0) return;
  const resizer = event.target.closest('.col-resizer');
  if (resizer) {
    const col = resizer.closest('.col');
    const key = col.dataset.col;
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = col.getBoundingClientRect().width;
    const move = ev => {
      const width = Math.max(44, Math.round(startWidth + ev.clientX - startX));
      columnState.widths[key] = width;
      applyColumns();
    };
    const up = () => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
      saveColumnState();
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
    return;
  }
  const col = event.target.closest('.col[data-col]');
  if (!col) return;
  const key = col.dataset.col;
  const startX = event.clientX;
  let moved = false;
  const move = ev => {
    if (!moved && Math.abs(ev.clientX - startX) < 6) return;
    moved = true;
    col.style.opacity = '.5';
    const others = columnState.order.filter(entry => entry !== key);
    let insert = others.length;
    for (let i = 0; i < others.length; i++) {
      const el = tableHead.querySelector('.col[data-col="' + others[i] + '"]');
      if (el && ev.clientX < el.getBoundingClientRect().left + el.getBoundingClientRect().width / 2) { insert = i; break; }
    }
    const next = [...others];
    next.splice(insert, 0, key);
    if (next.join() !== columnState.order.join()) {
      columnState.order = next;
      applyColumns();
    }
  };
  const up = () => {
    col.style.opacity = '';
    document.removeEventListener('mousemove', move);
    document.removeEventListener('mouseup', up);
    if (moved) {
      suppressSortClick = true;
      saveColumnState();
    }
  };
  document.addEventListener('mousemove', move);
  document.addEventListener('mouseup', up);
});

/* ---------- context menu ---------- */
const contextMenu = $('#context-menu');
function closeContextMenu() {
  contextMenu.hidden = true;
  contextMenu.replaceChildren();
}
function contextMenuItem(label, symbol, run) {
  const button = document.createElement('button');
  button.type = 'button';
  button.append(icon(symbol), document.createTextNode(label));
  button.addEventListener('click', () => {
    closeContextMenu();
    void run();
  });
  return button;
}
function contextSubmenu(label, symbol, entries) {
  const wrap = textElement('div', 'menu-sub');
  const trigger = contextMenuItem(label, symbol, () => {});
  const arrow = textElement('span', 'menu-kbd');
  arrow.textContent = '›';
  trigger.append(arrow);
  const menu = textElement('div', 'menu-sub-menu');
  for (const entry of entries) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = entry.label;
    button.addEventListener('click', () => {
      closeContextMenu();
      void entry.run().catch(error => toast(error.message, { tone: 'error' }));
    });
    menu.append(button);
  }
  wrap.append(trigger, menu);
  return wrap;
}
function openContextMenu(job, anchor) {
  contextMenu.replaceChildren();
  const act = async (action, message, body) => {
    try { await api('jobs/' + job.id + '/' + action, { method: 'POST', body: body ? JSON.stringify(body) : undefined }); if (message) toast(message, { tone: 'info' }); await refresh(); }
    catch (error) { toast(error.message, { tone: 'error' }); }
  };
  if (['paused', 'failed'].includes(job.status)) contextMenu.append(contextMenuItem('Resume', 'play', () => act('resume')));
  if (['downloading', 'queued'].includes(job.status)) contextMenu.append(contextMenuItem('Pause', 'pause', () => act('pause')));
  if (job.status === 'completed') {
    contextMenu.append(contextMenuItem('Open file', 'play', () => act('open')));
    contextMenu.append(contextMenuItem('Open folder', 'folder', () => act('reveal')));
  }
  contextMenu.append(contextMenuItem('Copy URL', 'link', () => copyText(job.url, 'URL')));
  if (job.status === 'completed') contextMenu.append(contextMenuItem('Copy file path', 'copy', () => copyText(job.path, 'File path')));
  const catChoices = categoriesState.builtin.map(name => ({ label: catTitles[name] || name, run: () => act('category', 'Category updated.', { category: name }) })).concat(
    categoriesState.custom.map(name => ({ label: name, run: () => api('jobs/' + job.id + '/category', { method: 'POST', body: JSON.stringify({ category: name }) }) }))
  );
  catChoices.push({ label: 'No category', run: () => api('jobs/' + job.id + '/category', { method: 'POST', body: JSON.stringify({ category: null }) }) });
  contextMenu.append(contextSubmenu('Category', 'grid', catChoices));
  const queueChoices = Object.keys(queuesState.queues || { main: {} }).map(name => ({
    label: name,
    run: () => api('jobs/' + job.id + '/queue', { method: 'POST', body: JSON.stringify({ queue: name }) })
  }));
  contextMenu.append(contextSubmenu('Move to queue', 'layers', queueChoices));
  contextMenu.append(contextSubmenu('Priority', 'speed', [
    { label: 'High', run: () => api('jobs/' + job.id + '/priority', { method: 'POST', body: JSON.stringify({ priority: 1 }) }) },
    { label: 'Normal', run: () => api('jobs/' + job.id + '/priority', { method: 'POST', body: JSON.stringify({ priority: 0 }) }) },
    { label: 'Low', run: () => api('jobs/' + job.id + '/priority', { method: 'POST', body: JSON.stringify({ priority: -1 }) }) }
  ]));
  contextMenu.append(contextMenuItem('Properties', 'file', () => openProperties(job)));
  contextMenu.append(contextMenuItem('Remove from list', 'trash', () => {
    requestRemoval([job.id]);
  }));
  contextMenu.hidden = false;
  const bounds = anchor.getBoundingClientRect();
  contextMenu.style.left = Math.max(8, Math.min(bounds.left, window.innerWidth - 260 - 8)) + 'px';
  contextMenu.style.top = Math.max(8, Math.min(bounds.bottom + 6, window.innerHeight - contextMenu.offsetHeight - 8)) + 'px';
}
document.addEventListener('click', event => {
  if (contextMenu.hidden || contextMenu.contains(event.target)) return;
  if (event.target.closest('button[data-action=menu]')) return;
  closeContextMenu();
});
document.addEventListener('keydown', event => { if (event.key === 'Escape') { closeContextMenu(); closeMenus(); } });

/* ---------- menubar ---------- */
function closeMenus() {
  $$('.menu-item').forEach(item => {
    item.classList.remove('open');
    const title = item.querySelector('.menu-title');
    if (title) title.setAttribute('aria-expanded', 'false');
    const drop = item.querySelector('.menu-drop');
    if (drop) drop.hidden = true;
  });
}
$$('.menu-item').forEach(item => {
  const title = item.querySelector('.menu-title');
  const drop = item.querySelector('.menu-drop');
  title.addEventListener('click', () => {
    const opening = drop.hidden;
    closeMenus();
    if (opening) { item.classList.add('open'); drop.hidden = false; title.setAttribute('aria-expanded', 'true'); }
  });
  item.addEventListener('mouseenter', () => {
    if ($$('.menu-item.open').length) { closeMenus(); item.classList.add('open'); drop.hidden = false; title.setAttribute('aria-expanded', 'true'); }
  });
});
document.addEventListener('click', event => {
  if (event.target.closest('.menu-drop input[type=checkbox], .menu-drop label, .menu-drop .menu-label')) return;
  if (!event.target.closest('.menubar')) closeMenus();
});
function menuEntry(id, run) {
  const element = $(id);
  element.addEventListener('click', () => {
    closeMenus();
    run();
  });
}
menuEntry('#menu-add-url', () => openAddDialog());
menuEntry('#menu-batch', () => $('#batch-dialog').showModal());
menuEntry('#menu-import', () => $('#import-file').click());
menuEntry('#menu-export', () => exportDownloads());
menuEntry('#menu-exit', () => { if (window.pidm) window.pidm.window('quit'); else window.close(); });
menuEntry('#menu-resume', () => runSelected('resume'));
menuEntry('#menu-pause', () => runSelected('pause'));
menuEntry('#menu-stop', () => runSelected('pause'));
menuEntry('#menu-delete', () => removeSelected());
menuEntry('#menu-properties', () => { const job = singleSelected(); if (job) openProperties(job); });
menuEntry('#menu-open-file', () => { const job = singleSelected(); if (job) void api('jobs/' + job.id + '/open', { method: 'POST' }).catch(error => toast(error.message, { tone: 'error' })); });
menuEntry('#menu-open-folder', () => { const job = singleSelected(); if (job) void api('jobs/' + job.id + '/reveal', { method: 'POST' }).catch(error => toast(error.message, { tone: 'error' })); });
menuEntry('#menu-scheduler', () => openScheduler());
menuEntry('#menu-queue-manager', () => openQueueManager());
menuEntry('#menu-grabber', () => $('#grabber-dialog').showModal());
menuEntry('#menu-speed-limit', () => openSpeedDialog());
menuEntry('#menu-history', () => openHistory());
menuEntry('#menu-integration', () => integrationDialog.showModal());
menuEntry('#menu-docs', () => $('#docs-dialog').showModal());
menuEntry('#menu-about', () => openAbout());
menuEntry('#menu-updates', () => void checkForUpdates(true));
menuEntry('#open-diagnostics', () => openDiagnostics());
menuEntry('#open-analytics', () => openAnalytics());

/* ---------- view prefs ---------- */
const viewPrefs = loadViewPrefs();
function loadViewPrefs() {
  let prefs = { toolbar: true, sidebar: true, statusbar: true };
  try { prefs = { ...prefs, ...JSON.parse(localStorage.getItem('pidm.view') || '{}') }; } catch { /* defaults */ }
  return prefs;
}
function saveViewPrefs() {
  localStorage.setItem('pidm.view', JSON.stringify(viewPrefs));
}
function setSidebar(open, persist = true) {
  viewPrefs.sidebar = Boolean(open);
  $('#sidebar').classList.toggle('collapsed', !viewPrefs.sidebar);
  $('#sidebar-expand').hidden = viewPrefs.sidebar;
  $('#view-sidebar').checked = viewPrefs.sidebar;
  if (persist) saveViewPrefs();
}
function restoreViewPrefs() {
  $('#view-toolbar').checked = viewPrefs.toolbar;
  $('#view-statusbar').checked = viewPrefs.statusbar;
  $('#toolbar').hidden = !viewPrefs.toolbar;
  $('#status-bar').hidden = !viewPrefs.statusbar;
  setSidebar(viewPrefs.sidebar, false);
}
$('#view-toolbar').addEventListener('change', event => {
  viewPrefs.toolbar = event.target.checked;
  $('#toolbar').hidden = !viewPrefs.toolbar;
  saveViewPrefs();
});
$('#view-statusbar').addEventListener('change', event => {
  viewPrefs.statusbar = event.target.checked;
  $('#status-bar').hidden = !viewPrefs.statusbar;
  saveViewPrefs();
});
$('#view-sidebar').addEventListener('change', event => setSidebar(event.target.checked));
$('#view-compact').addEventListener('change', event => {
  const prefs = { ...(settings.preferences || {}), compact: event.target.checked };
  void api('settings', { method: 'POST', body: JSON.stringify({ preferences: prefs }) })
    .then(result => { settings = result; applyPreferences(); render(); })
    .catch(error => toast(error.message, { tone: 'error' }));
});
$$('#view-toolbar, #view-sidebar, #view-statusbar, #view-compact').forEach(() => {});
['num', 'size', 'status', 'progress', 'speed', 'eta', 'category', 'date'].forEach(key => {
  $('#col-' + key).addEventListener('change', event => {
    columnState.hidden[key] = !event.target.checked;
    saveColumnState();
    applyColumns();
    render();
  });
});

/* ---------- toolbar ---------- */
function wireModalToggle(buttonSelector, dialogSelector, openFn) {
  const btn = $(buttonSelector);
  const dialog = $(dialogSelector);
  if (!btn || !dialog) return;
  // Observe the dialog itself so menu opens and failed loads stay in sync.
  const sync = () => {
    btn.classList.toggle('active', dialog.open);
    btn.setAttribute('aria-expanded', String(dialog.open));
  };
  sync();
  new MutationObserver(sync).observe(dialog, { attributes: true, attributeFilter: ['open'] });
  btn.addEventListener('click', async () => {
    if (dialog.open) return dialog.close();
    if (confirmation.open) return;
    try {
      await openFn();
    } catch (error) {
      toast(error.message, { tone: 'error' });
    }
  });
}

wireModalToggle('#tb-add-url', '#add-dialog', () => openAddDialog());
wireModalToggle('#tb-batch', '#batch-dialog', () => $('#batch-dialog').showModal());
$('#tb-resume').addEventListener('click', () => runSelected('resume'));
$('#tb-pause').addEventListener('click', () => runSelected('pause'));
$('#tb-stop').addEventListener('click', () => runSelected('pause'));
$('#tb-stop-all').addEventListener('click', () => {
  confirmAction('Pause every active download? Queued downloads will wait until you resume them.', 'Pause all downloads', {
    label: 'Pause all',
    run: async () => {
      await api('jobs/pause-all', { method: 'POST' });
      toast('All active downloads are paused.', { tone: 'info', title: 'Paused' });
      await refresh();
    }
  });
});
$('#tb-delete').addEventListener('click', () => removeSelected());
$('#tb-delete-all').addEventListener('click', () => {
  if (!jobs.length) return toast('The list is already empty.', { tone: 'info' });
  requestRemoval(jobs.map(job => job.id), true);
});
wireModalToggle('#tb-scheduler', '#scheduler-dialog', () => openScheduler());
wireModalToggle('#tb-grabber', '#grabber-dialog', () => $('#grabber-dialog').showModal());
wireModalToggle('#tb-settings', '#settings-dialog', () => openSettings());
wireModalToggle('#tb-history', '#history-dialog', () => openHistory());
wireModalToggle('#open-settings', '#settings-dialog', () => openSettings());
$('#search').addEventListener('input', () => {
  $('#search-clear').hidden = !$('#search').value;
  render();
});
$('#search-scope').addEventListener('change', render);
$('#search-clear').addEventListener('click', () => {
  $('#search').value = '';
  $('#search-clear').hidden = true;
  render();
});

/* ---------- sidebar ---------- */
$$('.nav-item[data-filter]').forEach(item => item.addEventListener('click', () => {
  filter = filter === item.dataset.filter ? 'all' : item.dataset.filter;
  render();
}));
$$('.nav-item[data-category]').forEach(item => item.addEventListener('click', () => {
  category = category === item.dataset.category ? 'all' : item.dataset.category;
  render();
}));
$('#sidebar-collapse').addEventListener('click', () => setSidebar(false));
$('#sidebar-expand').addEventListener('click', () => setSidebar(true));
$('#add-category').addEventListener('click', async () => {
  const name = await openPrompt('New category name');
  if (!name) return;
  try {
    const result = await api('categories', { method: 'POST', body: JSON.stringify({ name }) });
    categoriesState.custom = result.categories;
    category = name;
    renderCustomCategories();
    render();
  } catch (error) { toast(error.message, { tone: 'error' }); }
});
function renderCustomCategories() {
  const container = $('#custom-categories');
  container.replaceChildren();
  for (const name of categoriesState.custom) {
    const item = textElement('button', 'nav-item');
    item.type = 'button';
    item.dataset.category = name;
    item.append(icon('more'));
    const span = textElement('span', '');
    span.textContent = name;
    const actions = textElement('span', 'cat-actions');
    const rename = document.createElement('button');
    rename.type = 'button';
    rename.title = 'Rename category';
    rename.append(icon('edit'));
    rename.addEventListener('click', async event => {
      event.stopPropagation();
      const newName = await openPrompt('Rename category', name);
      if (!newName || newName === name) return;
      try {
        const result = await api('categories/' + encodeURIComponent(name), { method: 'POST', body: JSON.stringify({ name: newName }) });
        categoriesState.custom = result.categories;
        if (category === name) category = newName;
        renderCustomCategories();
        render();
      } catch (error) { toast(error.message, { tone: 'error' }); }
    });
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'danger';
    remove.title = 'Delete category';
    remove.append(icon('trash'));
    remove.addEventListener('click', async event => {
      event.stopPropagation();
      confirmAction('Delete the category "' + name + '"? Downloads keep their files and become uncategorized.', 'Delete category', {
        label: 'Delete',
        run: async () => {
          try {
            const result = await api('categories/' + encodeURIComponent(name), { method: 'DELETE' });
            categoriesState.custom = result.categories;
            if (category === name) category = 'all';
            renderCustomCategories();
            render();
          } catch (error) { toast(error.message, { tone: 'error' }); }
        }
      });
    });
    actions.append(rename, remove);
    const count = textElement('b', '');
    count.dataset.count = 'cat-' + name;
    count.textContent = '0';
    item.append(span, actions, count);
    item.addEventListener('click', () => { category = name; render(); });
    container.append(item);
  }
  render();
}

/* ---------- status bar ---------- */
function renderMiniGraph() {
  const graph = $('#mini-graph');
  const max = Math.max(1, ...speedSamples);
  graph.replaceChildren(...speedSamples.map(value => {
    const bar = document.createElement('i');
    bar.style.height = Math.max(2, Math.round(value / max * 16)) + 'px';
    return bar;
  }));
}
function updateStatusBar(stats) {
  $('#speed-text').textContent = formatSpeed(stats.speed);
  $('#sb-active').textContent = stats.totals.downloading + (stats.totals.downloading === 1 ? ' Download' : ' Downloads');
  $('#sb-queued').textContent = stats.totals.queued + ' Queued';
  const libraryBytes = jobs.reduce((sum, j) => sum + (j.total || j.received || 0), 0);
  const transferred = stats.totalBytes || 0;
  $('#sb-downloaded').textContent = libraryBytes > 0 ? formatBytes(transferred) + ' / ' + formatBytes(libraryBytes) : formatBytes(transferred) + ' transferred';
  speedSamples.push(Math.round(stats.speed));
  if (speedSamples.length > 60) speedSamples.shift();
  renderMiniGraph();
  $('#connection').classList.remove('offline');
  $('#connection').lastElementChild.textContent = 'Connected';
  $('#sb-dot').classList.remove('offline');
  $('#sb-status').textContent = 'Ready';
  const sbNet = $('#sb-network')?.lastElementChild;
  if (sbNet) sbNet.textContent = 'Network: Connected';
}

/* ---------- add dialog ---------- */
let categoriesPromise = null;
function loadCategories() {
  if (!categoriesPromise) {
    categoriesPromise = api('categories')
      .then(state => { categoriesState = state; renderCustomCategories(); return state; })
      .catch(() => categoriesState);
  }
  return categoriesPromise;
}
let settingsPromise = null;
function loadSettings() {
  if (!settingsPromise) {
    settingsPromise = api('settings')
      .then(result => { settings = result; applyPreferences(); prefillAddForm(); return result; })
      .catch(error => { settingsPromise = null; throw error; });
  }
  return settingsPromise;
}
function populateAddCategory() {
  const select = $('#add-category-select');
  select.replaceChildren(new Option('Automatic', ''));
  for (const name of categoriesState.builtin) select.append(new Option(catTitles[name] || name, name));
  for (const name of categoriesState.custom) select.append(new Option(name, name));
}
function populateQueueSelects() {
  const names = Object.keys(settings.queues || { main: {} });
  const select = $('#queue');
  select.replaceChildren(...names.map(name => new Option(name, name)));
  if (names.includes(settings.defaultQueue || 'main')) select.value = settings.defaultQueue || 'main';
}
function populateSegmentSelect() {
  const select = $('#segments');
  select.replaceChildren(...Array.from({ length: 8 }, (_, i) => new Option(String(i + 1), String(i + 1))));
  const value = String(settings.defaultSegments || 4);
  if ([...select.options].some(option => option.value === value)) select.value = value;
}
function clearPendingTorrentFile() {
  pendingTorrentFile = null;
  const chip = $('#torrent-file-chip');
  if (chip) chip.hidden = true;
  const input = $('#torrent-file-input');
  if (input) input.value = '';
}
async function setPendingTorrentFile(file) {
  if (!file) return;
  if (file.size > 10 * 1024 * 1024) {
    notify('Torrent file must be under 10 MB.', 'error');
    return;
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  pendingTorrentFile = {
    name: file.name.replace(/\.torrent$/i, ''),
    fileName: file.name,
    size: file.size,
    base64: btoa(binary)
  };
  $('#torrent-file-name').textContent = `${file.name} (${formatBytes(file.size)})`;
  $('#torrent-file-chip').hidden = false;
  $('#mode').value = 'torrent';
  $('#url').value = '';
  $('#url-meta').hidden = true;
  notify('');
}
async function openAddDialog(prefillUrl = '', torrentFile = null) {
  await Promise.all([loadCategories(), loadSettings().catch(() => {})]);
  populateAddCategory();
  populateQueueSelects();
  populateSegmentSelect();
  clearPendingTorrentFile();
  $('#mode').value = 'auto';
  $('#url').value = prefillUrl;
  if (prefillUrl) $('#url').dispatchEvent(new Event('input'));
  if (torrentFile) await setPendingTorrentFile(torrentFile);
  $('#url-meta').hidden = true;
  $('#add-destination').value = settings.downloadDir || 'Default Downloads folder';
  if (confirmation.open) return;
  $('#add-dialog').showModal();
  setTimeout(() => $('#url').focus(), 0);
}
$('#browse-torrent')?.addEventListener('click', () => $('#torrent-file-input')?.click());
$('#clear-torrent-file')?.addEventListener('click', () => clearPendingTorrentFile());
$('#torrent-file-input')?.addEventListener('change', async () => {
  const file = $('#torrent-file-input').files[0];
  if (file) await setPendingTorrentFile(file);
});
$('#paste-url').addEventListener('click', async () => {
  try {
    const text = await navigator.clipboard.readText();
    if (text) {
      $('#url').value = text.trim();
      $('#url').dispatchEvent(new Event('input'));
    }
  } catch {
    toast('Clipboard reading was blocked — press Ctrl+V inside the link field instead.', { tone: 'warning' });
  }
});
$('#close-add').addEventListener('click', () => $('#add-dialog').close());
$('#cancel-add').addEventListener('click', () => $('#add-dialog').close());
urlInput.addEventListener('input', () => {
  inspection?.abort();
  inspectedUrl = null;
  inspectedMediaUrl = null;
  inspectedSource = null;
  videoOptions.hidden = true;
  inspectState(false);
  probeController?.abort();
  probeController = new AbortController();
  const current = probeController;
  const url = urlInput.value.trim();
  if (url && pendingTorrentFile) clearPendingTorrentFile();
  if ($('#mode').value === 'torrent' && !/^magnet:/i.test(url)) $('#mode').value = 'auto';
  const meta = $('#url-meta');
  if (!SUPPORTED_URL_RE.test(url)) { meta.hidden = true; return; }
  setTimeout(async () => {
    if (current.signal.aborted || urlInput.value.trim() !== url) return;
    try {
      const result = await api('probe', { method: 'POST', body: JSON.stringify({ url }), signal: current.signal });
      if (current.signal.aborted) return;
      if (result.protocol === 'magnet:') {
        meta.hidden = false;
        meta.textContent = `Magnet torrent: ${result.name || 'Torrent'}${result.trackers ? ' · ' + result.trackers + ' trackers' : ''}`;
        $('#mode').value = 'torrent';
      } else if (result.webpage) {
        meta.hidden = false;
        meta.textContent = 'Web page — use Video qualities to find the media stream.';
      } else if (result.total || result.name) {
        meta.hidden = false;
        const proto = result.protocol ? result.protocol.slice(0, -1).toUpperCase() + ' · ' : '';
        meta.textContent = proto + (result.name || 'File') + (result.total ? ' · ' + formatBytes(result.total) : '') + ' — details reported by the server.';
      } else {
        meta.hidden = false;
        meta.textContent = 'The server did not report file details; they will be detected when the download starts.';
      }
    } catch { /* aborted or unreachable */ }
  }, 500);
});
function inspectState(busy) {
  inspectButton.disabled = busy;
  inspectButton.classList.toggle('busy', busy);
  const span = inspectButton.querySelector('span');
  if (span) span.textContent = busy ? 'Finding qualities…' : 'Video qualities';
  inspectButton.querySelector('use').setAttribute('href', '/icons.svg#' + (busy ? 'refresh' : 'film'));
}
inspectButton.addEventListener('click', async () => {
  if (!urlInput.reportValidity()) return;
  inspection?.abort();
  const current = new AbortController();
  inspection = current;
  const url = urlInput.value;
  inspectState(true);
  notify('');
  try {
    const result = await api('media/formats', { method: 'POST', body: JSON.stringify({ url }), signal: current.signal });
    if (current.signal.aborted || urlInput.value !== url) return;
    qualityElement.replaceChildren(...result.qualities.map(quality => {
      const option = new Option(quality.label, quality.value);
      option.disabled = quality.value !== 'best' && !result.mergingAvailable;
      option.title = quality.note || '';
      return option;
    }));
    const best = result.qualities.find(quality => quality.value === 'best');
    qualityElement.value = best ? best.value : (result.qualities[0]?.value || 'best');
    inspectedUrl = url;
    inspectedMediaUrl = result.resolvedMediaUrl || null;
    inspectedSource = { referer: result.resolvedReferer, origin: result.resolvedOrigin, hls: result.hls };
    $('#video-title').textContent = result.title;
    $('#mode').value = 'video';
    $('#quality-note').textContent = result.qualities.length > 1 ? 'Pick a resolution. Audio is merged automatically when the source provides separate streams.' : 'One source stream is available; its resolution is not reported.';
    $('#quality-hint').classList.toggle('hidden', result.qualities.length <= 1);
    videoOptions.hidden = false;
  } catch (error) { if (!current.signal.aborted) notify(error.message, 'error'); }
  finally { if (inspection === current) inspectState(false); }
});
$('#add-form').addEventListener('submit', async event => {
  event.preventDefault();
  const checksumInput = $('#checksum');
  const checksum = checksumInput.value.trim().toLowerCase();
  if (checksum && !/^[a-f0-9]{64}$/.test(checksum)) return notify('The checksum must be a 64-character SHA-256 value.', 'error');
  const button = $('#add-download');
  button.disabled = true;
  const url = urlInput.value.trim();
  if (!url && !pendingTorrentFile) return notify('Paste a download link / magnet URI or pick a .torrent file.', 'error');
  if (url && !SUPPORTED_URL_RE.test(url)) return notify('Enter a valid http://, https://, ftp://, ftps://, or magnet:? link.', 'error');
  const selected = inspectedUrl === url ? qualityElement.value : 'best';
  const resolvedMedia = inspectedUrl === url ? inspectedMediaUrl : null;
  try {
    if (pendingTorrentFile) {
      await api('jobs/torrent', {
        method: 'POST',
        body: JSON.stringify({
          torrentBase64: pendingTorrentFile.base64,
          name: pendingTorrentFile.name,
          segments: Number($('#segments').value),
          queue: $('#queue').value,
          category: $('#add-category-select').value || null,
          priority: Number($('#add-priority').value),
          paused: !$('#start-immediately').checked
        })
      });
    } else {
      await api('jobs', {
        method: 'POST',
        body: JSON.stringify({
          url,
          mediaUrl: resolvedMedia || undefined,
          ...(inspectedUrl === url ? inspectedSource : {}),
          mode: $('#mode').value,
          segments: Number($('#segments').value),
          quality: selected === 'best' ? 'best' : Number(selected),
          usePython: $('#use-python').checked,
          queue: $('#queue').value,
          category: $('#add-category-select').value || null,
          priority: Number($('#add-priority').value),
          paused: !$('#start-immediately').checked,
          checksum: checksum || undefined
        })
      });
    }
    const paused = !$('#start-immediately').checked;
    urlInput.value = '';
    checksumInput.value = '';
    clearPendingTorrentFile();
    inspectedUrl = null;
    videoOptions.hidden = true;
    $('#url-meta').hidden = true;
    $('#add-dialog').close();
    toast(paused
      ? 'Download added to the queue. Use Resume when you are ready.'
      : 'Download added and started.', { tone: 'success', title: paused ? 'Download queued' : 'Download started' });
    await refresh();
  } catch (error) { notify(error.message, 'error'); }
  finally { button.disabled = false; }
});
$('#set-speed-limit').addEventListener('click', async () => {
  const kb = Number($('#speed-limit').value);
  if (!Number.isFinite(kb) || kb < 0) return notify('Enter a valid KB/s limit', 'error');
  try {
    await api('speed-limit', { method: 'POST', body: JSON.stringify({ limit: kb * 1024 }) });
    settings.speedLimit = kb * 1024;
    notify(kb ? 'Speed limit applied.' : 'Speed limit removed.');
  } catch (error) { notify(error.message, 'error'); }
});
$('#set-schedule').addEventListener('click', async () => {
  const at = $('#schedule-at').value;
  if (!at) return notify('Pick a start time', 'error');
  try {
    await api('schedule', { method: 'POST', body: JSON.stringify({ at: new Date(at).getTime() }) });
    notify('Queued downloads will start at the selected time.');
  } catch (error) { notify(error.message, 'error'); }
});
$('#auto-shutdown').addEventListener('change', async () => {
  await api('auto-shutdown', { method: 'POST', body: JSON.stringify({ enabled: $('#auto-shutdown').checked }) });
});
$('#browse-destination').addEventListener('click', () => void browseDownloadDir());
async function browseDownloadDir() {
  if (!window.pidm) return toast('The folder picker works in the desktop app.', { tone: 'warning' });
  const path = await window.pidm.pickDirectory();
  if (!path) return;
  try {
    settings = await api('settings', { method: 'POST', body: JSON.stringify({ downloadDir: path }) });
    $('#add-destination').value = path;
    $('#set-download-dir').value = path;
    toast('Download folder changed. New downloads go to ' + path + '.', { tone: 'success' });
  } catch (error) { toast(error.message, { tone: 'error' }); }
}
function prefillAddForm() {
  $('#queue').replaceChildren(...Object.keys(settings.queues || { main: {} }).map(name => new Option(name, name)));
  if ([...$('#queue').options].some(option => option.value === settings.defaultQueue)) $('#queue').value = settings.defaultQueue;
  $('#segments').value = String(settings.defaultSegments || 4);
  $('#use-python').checked = settings.pythonEnabled !== false;
  $('#add-destination').value = settings.downloadDir || 'Default Downloads folder';
}

/* ---------- batch dialog ---------- */
function batchLinks() {
  return [...new Set($('#batch-urls').value.split(/\r?\n/).map(line => line.trim()).filter(line => SUPPORTED_URL_RE.test(line)))];
}
$('#batch-urls').addEventListener('input', () => {
  const count = batchLinks().length;
  $('#batch-count').textContent = count + (count === 1 ? ' link' : ' links');
});
$('#batch-add').addEventListener('click', async () => {
  const button = $('#batch-add');
  const urls = batchLinks();
  if (!urls.length) return toast('Paste at least one HTTP or HTTPS link.', { tone: 'warning' });
  if (urls.length > 200) return toast('Add at most 200 links at once.', { tone: 'warning' });
  button.disabled = true;
  try {
    const result = await api('jobs/batch', { method: 'POST', body: JSON.stringify({ items: urls.map(url => ({ url })) }) });
    $('#batch-urls').value = '';
    $('#batch-count').textContent = '0 links';
    $('#batch-dialog').close();
    toast('Added ' + result.ids.length + (result.ids.length === 1 ? ' download' : ' downloads') + ' to your library.', { tone: 'success', title: 'Batch added' });
    await refresh();
  } catch (error) { toast(error.message, { tone: 'error' }); }
  finally { button.disabled = false; }
});
$('#close-batch').addEventListener('click', () => $('#batch-dialog').close());
$('#cancel-batch').addEventListener('click', () => $('#batch-dialog').close());

/* ---------- progress window ---------- */
const progressDialog = $('#progress-dialog');
function openProgress(job) {
  progressJobId = job.id;
  progressSamples.length = 0;
  $('#progress-name').textContent = job.name;
  const cat = effectiveCategory(job);
  const iconName = catIcons[cat] || (job.mode === 'video' ? 'film' : 'file');
  const iconEl = $('#progress-file-icon');
  if (iconEl) {
    iconEl.className = 'file-icon ' + (cat === 'videos' || job.mode === 'video' ? 'video' : '');
    iconEl.replaceChildren(icon(iconName));
  }
  updateProgress(job);
  progressDialog.showModal();
}
function updateProgress(job) {
  const ratio = job.total ? Math.min(1, (job.received || 0) / job.total) : (job.status === 'completed' ? 1 : 0);
  $('#progress-percent').textContent = (job.total || job.status === 'completed' ? Math.round(ratio * 100) : 0) + '%';
  $('#progress-downloaded').textContent = formatBytes(job.received) + (job.total ? ' of ' + formatBytes(job.total) : '');
  $('#progress-meter').firstElementChild.style.width = (ratio * 100) + '%';
  $('#progress-speed').textContent = job.status === 'downloading' ? formatSpeed(job.speed || 0) : '—';
  const elapsed = job.startedAt ? Math.max(1, (job.completedAt || Date.now()) - job.startedAt) / 1000 : 0;
  $('#progress-avg').textContent = elapsed && job.received ? formatSpeed(job.received / elapsed) : '—';
  $('#progress-eta').textContent = job.status === 'downloading' && job.eta ? formatEta(job.eta) : (job.status === 'completed' ? 'Done' : '—');
  $('#progress-segments').textContent = String(job.segments || 'auto');
  $('#progress-queue').textContent = job.queue || 'main';
  const cat = effectiveCategory(job);
  $('#progress-category').textContent = catTitles[cat] || '—';
  const statusEl = $('#progress-status');
  statusEl.textContent = statuses[job.status][0] + (job.error ? ' — ' + job.error : '') + (job.detail ? ' — ' + job.detail : '');
  statusEl.dataset.tone = job.status === 'failed' ? 'error' : job.status === 'completed' ? 'success' : '';
  const active = ['downloading', 'queued'].includes(job.status);
  const resumable = ['paused', 'failed'].includes(job.status);
  const pauseButton = $('#progress-pause');
  const resumeButton = $('#progress-resume');
  if (pauseButton) {
    pauseButton.disabled = !active;
    pauseButton.hidden = job.status === 'completed';
  }
  if (resumeButton) {
    resumeButton.disabled = !resumable;
    resumeButton.hidden = job.status === 'completed';
  }
  const folderBtn = $('#progress-open-folder');
  if (folderBtn) {
    folderBtn.hidden = job.status !== 'completed';
    folderBtn.disabled = job.status !== 'completed';
  }
  if (job.status === 'downloading' && job.speed > 0) {
    progressSamples.push(job.speed);
    if (progressSamples.length > 48) progressSamples.shift();
  }
  const chart = $('#progress-chart');
  const max = Math.max(1, ...progressSamples);
  chart.replaceChildren(...progressSamples.map(value => {
    const bar = document.createElement('i');
    bar.style.height = Math.max(2, Math.round(value / max * 52)) + 'px';
    return bar;
  }));
  const partsList = $('#progress-parts-list');
  if (partsList) {
    if (job.mode === 'torrent' && Array.isArray(job.torrent?.files) && job.torrent.files.length > 0) {
      partsList.replaceChildren(...job.torrent.files.map(file => {
        const row = document.createElement('label');
        row.className = 'torrent-file-row';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = file.selected !== false;
        cb.disabled = job.status === 'completed';
        cb.addEventListener('change', async () => {
          const allChecked = [...partsList.querySelectorAll('input[type=checkbox]')].map((el, idx) => el.checked ? job.torrent.files[idx].index : null).filter(Boolean);
          if (!allChecked.length) {
            cb.checked = true;
            return toast('Select at least one file.', { tone: 'warning' });
          }
          await api(`jobs/${job.id}/files`, { method: 'POST', body: JSON.stringify({ selectFile: allChecked.join(',') }) }).catch(err => toast(err.message, { tone: 'error' }));
        });
        const name = textElement('span', 'tf-name');
        name.textContent = file.path || `File #${file.index}`;
        name.title = file.path || '';
        const size = textElement('span', 'tf-size');
        const pct = file.length ? Math.min(100, Math.round((file.completedLength / file.length) * 100)) : 0;
        size.textContent = `${formatBytes(file.length)} (${pct}%)`;
        row.append(cb, name, size);
        return row;
      }));
    } else if (Array.isArray(job.parts) && job.parts.length > 0) {
      partsList.replaceChildren(...job.parts.map((part, index) => {
        const item = document.createElement('div');
        item.className = 'segment-item';
        const total = part.end !== null ? (part.end - part.start + 1) : null;
        const pct = total ? Math.min(100, Math.round(((part.done || 0) / total) * 100)) : 0;
        const header = document.createElement('div');
        header.className = 'segment-header';
        const labelSpan = document.createElement('span');
        labelSpan.textContent = `Segment #${index + 1}`;
        const valueSpan = document.createElement('span');
        valueSpan.textContent = `${formatBytes(part.done || 0)}${total ? ' / ' + formatBytes(total) : ''} (${total ? pct + '%' : 'active'})`;
        header.append(labelSpan, valueSpan);
        const bar = document.createElement('div');
        bar.className = 'segment-bar';
        const fill = document.createElement('div');
        fill.className = 'segment-bar-fill';
        fill.style.width = (total ? pct : 100) + '%';
        bar.append(fill);
        item.append(header, bar);
        return item;
      }));
    } else {
      partsList.replaceChildren(textElement('p', 'meta-note', 'Single connection stream'));
    }
  }
}
$('#close-progress').addEventListener('click', () => progressDialog.close());
progressDialog.addEventListener('close', () => { if (!progressDialog.open) progressJobId = null; });
$('#progress-pause').addEventListener('click', async () => {
  const job = jobs.find(item => item.id === progressJobId);
  if (!job) return;
  await api('jobs/' + job.id + '/pause', { method: 'POST' }).catch(err => toast(err.message, { tone: 'error' }));
  await refresh();
});
$('#progress-resume').addEventListener('click', async () => {
  const job = jobs.find(item => item.id === progressJobId);
  if (!job) return;
  await api('jobs/' + job.id + '/resume', { method: 'POST' }).catch(err => toast(err.message, { tone: 'error' }));
  await refresh();
});
$('#progress-details-toggle').addEventListener('click', () => {
  const panel = $('#progress-segments-panel');
  if (panel) panel.open = !panel.open;
});
$('#progress-cancel').addEventListener('click', () => {
  const job = jobs.find(item => item.id === progressJobId);
  if (!job) return;
  requestRemoval([job.id]);
});
$('#progress-open-folder').addEventListener('click', async () => {
  const job = jobs.find(item => item.id === progressJobId);
  if (!job) return;
  try { await api('jobs/' + job.id + '/reveal', { method: 'POST' }); }
  catch (error) { toast(error.message, { tone: 'error' }); }
});

/* ---------- completion dialog ---------- */
const completedDialog = $('#completed-dialog');
function showNextCompletion() {
  if ($('dialog[open]')) return;
  if (suppressCompletionDialog || settings.preferences?.silent) { completionQueue.length = 0; return; }
  while (completionQueue.length && (pending.has(completionQueue[0].id) || !jobs.some(item => item.id === completionQueue[0].id && item.status === 'completed'))) completionQueue.shift();
  const job = completionQueue.shift();
  if (!job) return;
  activeCompletion = job;
  $('#completed-title').textContent = job.name;
  $('#completed-summary').textContent = formatBytes(job.received) + ' downloaded' + (job.path ? ' · saved to your Downloads folder' : '');
  $('#completed-suppress-check').checked = suppressCompletionDialog;
  completedDialog.showModal();
}
completedDialog.addEventListener('close', () => {
  activeCompletion = null;
});
document.addEventListener('close', () => {
  if (completionQueue.length) setTimeout(showNextCompletion, 0);
}, true);
$('#close-completed').addEventListener('click', () => completedDialog.close());
$('#completed-open-file').addEventListener('click', async () => {
  const job = activeCompletion;
  if (!job) return;
  try { await api('jobs/' + job.id + '/open', { method: 'POST' }); }
  catch (error) { toast(error.message, { tone: 'error' }); }
});
$('#completed-open-folder').addEventListener('click', async () => {
  const job = activeCompletion;
  if (!job) return;
  try { await api('jobs/' + job.id + '/reveal', { method: 'POST' }); }
  catch (error) { toast(error.message, { tone: 'error' }); }
});
$('#completed-copy-path').addEventListener('click', () => {
  const job = activeCompletion;
  if (job) void copyText(job.path, 'File path');
});
$('#completed-suppress-check').addEventListener('change', event => {
  suppressCompletionDialog = event.target.checked;
  if (suppressCompletionDialog) completedDialog.close();
});

/* ---------- error dialog ---------- */
const errorDialog = $('#error-dialog');
let activeErrorJob = null;
function showErrorDialog(job) {
  activeErrorJob = job;
  $('#error-title').textContent = job.name || 'Download failed';
  $('#error-reason').textContent = job.error || 'The download encountered an error.';
  $('#error-url').textContent = job.url || '';
  if (errorDialog) errorDialog.showModal();
}
$('#close-error')?.addEventListener('click', () => errorDialog?.close());
$('#error-close')?.addEventListener('click', () => errorDialog?.close());
$('#error-retry')?.addEventListener('click', async () => {
  const job = activeErrorJob;
  errorDialog?.close();
  if (!job) return;
  try {
    await api('jobs/' + job.id + '/resume', { method: 'POST' });
    await refresh();
  } catch (error) { toast(error.message, { tone: 'error' }); }
});
$('#error-details')?.addEventListener('click', () => {
  const job = activeErrorJob;
  errorDialog?.close();
  if (job) openProperties(job);
});

/* ---------- properties ---------- */
const propertiesDialog = $('#properties-dialog');
function openProperties(job) {
  $('#properties-title').textContent = job.name;
  const cat = effectiveCategory(job);
  const entries = [
    ['File name', job.name],
    ['URL', job.url],
    ['Final URL', job.finalUrl || job.url],
    ['Status', (statuses[job.status] || [job.status])[0]],
    ['Size', formatBytes(job.received) + (job.total ? ' of ' + formatBytes(job.total) : '')],
    ['Mode', job.mode === 'video' ? 'Video' : job.mode === 'direct' ? 'Direct file' : 'Automatic'],
    ['Quality', typeof job.quality === 'number' ? job.quality + 'p' : '—'],
    ['Category', catTitles[cat] || cat],
    ['Queue', job.queue || 'main'],
    ['Priority', String(job.priority ?? 0)],
    ['Speed', job.status === 'downloading' ? formatSpeed(job.speed || 0) : '—'],
    ['ETA', job.eta ? formatEta(job.eta) : '—'],
    ['SHA-256 checksum', job.checksum || '—'],
    ...(job.checksum ? [['Integrity', job.status === 'completed' ? 'Verified (SHA-256 match)' : job.status === 'failed' ? 'Verification failed — see Error' : 'Will verify on completion']] : []),
    ['Added', formatDate(job.createdAt)],
    ['Started', formatDate(job.startedAt)],
    ['Completed', formatDate(job.completedAt)],
    ['Saved to', job.status === 'completed' ? job.path : '—'],
    ['Error', job.error || '—']
  ];
  $('#properties-list').replaceChildren(...entries.flatMap(([label, value]) => propertyRow(label, value)));
  propertiesDialog.showModal();
}
$('#close-properties').addEventListener('click', () => propertiesDialog.close());

/* ---------- diagnostics ---------- */
const diagnosticsDialog = $('#diagnostics-dialog');
const diagnosticsList = $('#diagnostics-list');
const diagnosticsStatus = $('#diagnostics-status');
const capability = available => ({ available, label: available ? 'Available' : 'Missing', tone: available ? 'good' : 'bad' });
function openDiagnostics() {
  diagnosticsList.replaceChildren();
  diagnosticsStatus.textContent = 'Gathering system information…';
  diagnosticsDialog.showModal();
  void (async () => {
    try {
      const d = await api('diagnostics');
      const rows = [
        ['PIDM version', 'v' + d.version],
        ['Platform', d.platform + ' · ' + d.arch],
        ['Uptime', formatEta(d.uptimeSeconds)],
        ['Download folder', d.root],
        ['Free disk space', typeof d.diskFree === 'number' ? formatBytes(d.diskFree) : 'Unknown'],
        ['Video engine', capability(d.extractor)],
        ['FFmpeg (video merging)', capability(d.ffmpeg)],
        ['Torrent engine (aria2)', capability(d.aria2)],
        ['Python engine', capability(d.python)],
        ['Speed limit', d.speedLimit ? formatBytes(d.speedLimit) + '/s' : 'Unlimited'],
        ['Auto shutdown', d.autoShutdown ? 'On after downloads finish' : 'Off'],
        ['Downloads total', String(d.totals.total)],
        ['Downloads active', String(d.totals.active)],
        ['Success rate', Number.isFinite(d.successRate) ? Math.round(d.successRate * 100) + '%' : '—'],
        ['Average speed', d.averageSpeed ? formatSpeed(d.averageSpeed) : '—'],
        ['Peak speed', d.peakSpeed ? formatSpeed(d.peakSpeed) : '—'],
        ['Total transferred', formatBytes(d.totalBytes)]
      ];
      diagnosticsList.replaceChildren(...rows.flatMap(([label, value]) => {
        if (typeof value === 'object') {
          const dt = textElement('dt', 'property-label');
          dt.textContent = label;
          const dd = textElement('dd', 'property-value');
          const chip = textElement('span', 'status-chip');
          chip.dataset.tone = value.tone;
          chip.textContent = value.label;
          dd.append(chip);
          return [dt, dd];
        }
        return propertyRow(label, value);
      }));
      diagnosticsStatus.textContent = '';
    } catch (error) {
      diagnosticsStatus.textContent = error.message;
    }
  })();
}
$('#close-diagnostics').addEventListener('click', () => diagnosticsDialog.close());

/* ---------- analytics ---------- */
const analyticsDialog = $('#analytics-dialog');
const analyticsSummary = $('#analytics-summary');
const dailyChart = $('#daily-chart');
const categoryChart = $('#category-chart');
let analyticsEvents = [];
let analyticsExportCache = { csv: '', json: '' };
function analyticsChip(label, value, tone = '') {
  const chip = textElement('div', 'analytics-chip');
  if (tone) chip.dataset.tone = tone;
  const valueElement = textElement('strong', 'analytics-value');
  valueElement.textContent = value;
  const labelElement = textElement('span', 'analytics-label');
  labelElement.textContent = label;
  chip.append(valueElement, labelElement);
  return chip;
}
function renderBarChart(container, entries) {
  container.replaceChildren();
  const total = entries.reduce((sum, entry) => sum + entry.value, 0);
  const max = Math.max(1, ...entries.map(entry => entry.value));
  for (const entry of entries) {
    const column = textElement('div', 'chart-column');
    const bar = textElement('div', 'chart-bar');
    bar.title = entry.label + ': ' + formatBytes(entry.value) + (total ? ' (' + Math.round(entry.value / total * 100) + '%)' : '');
    bar.style.height = Math.max(2, Math.round(entry.value / max * 100)) + '%';
    const name = textElement('span', 'chart-label');
    name.textContent = entry.label;
    column.append(bar, name);
    container.append(column);
  }
  if (!entries.length) {
    const empty = textElement('span', 'chart-empty');
    empty.textContent = 'No activity recorded yet.';
    container.append(empty);
  }
}
function buildAnalyticsExport() {
  const header = 'at,status,bytes,name,mode,quality';
  const rows = analyticsEvents.map(event => [event.at, event.status, event.bytes, '"' + String(event.name ?? '').replaceAll('"', '""') + '"', event.mode ?? '', event.quality ?? ''].join(','));
  analyticsExportCache.csv = [header, ...rows].join('\r\n');
  analyticsExportCache.json = JSON.stringify(analyticsEvents, null, 2);
}
function exportAnalytics(kind) {
  const blob = new Blob([kind === 'csv' ? analyticsExportCache.csv : analyticsExportCache.json], { type: kind === 'csv' ? 'text/csv' : 'application/json' });
  const link = document.createElement('a');
  const stamp = new Date().toISOString().slice(0, 10);
  link.href = URL.createObjectURL(blob);
  link.download = 'pidm-analytics-' + stamp + '.' + kind;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}
function openAnalytics() {
  analyticsDialog.showModal();
  void (async () => {
    try {
      const result = await api('analytics');
      analyticsEvents = result.events;
      const finished = analyticsEvents.filter(event => ['completed', 'failed'].includes(event.status));
      const completed = analyticsEvents.filter(event => event.status === 'completed');
      const failed = analyticsEvents.filter(event => event.status === 'failed');
      const bytes = completed.reduce((sum, event) => sum + (event.bytes || 0), 0);
      const rate = finished.length ? Math.round(completed.length / finished.length * 100) : null;
      analyticsSummary.replaceChildren(
        analyticsChip('Total downloaded', formatBytes(bytes), 'good'),
        analyticsChip('Completed', String(completed.length), 'good'),
        analyticsChip('Failed', String(failed.length), failed.length ? 'bad' : ''),
        analyticsChip('Success rate', rate === null ? '—' : rate + '%')
      );
      const days = [];
      for (let offset = 13; offset >= 0; offset--) {
        const day = new Date();
        day.setHours(0, 0, 0, 0);
        day.setDate(day.getDate() - offset);
        const next = day.getTime() + 86400000;
        const dayBytes = completed.filter(event => event.at >= day.getTime() && event.at < next).reduce((sum, event) => sum + (event.bytes || 0), 0);
        days.push({ label: day.toLocaleDateString([], { month: 'numeric', day: 'numeric' }), value: dayBytes });
      }
      renderBarChart(dailyChart, days);
      const byCategory = new Map();
      for (const event of completed) {
        const name = categoryFor(event);
        byCategory.set(name, (byCategory.get(name) || 0) + (event.bytes || 0));
      }
      renderBarChart(categoryChart, [...byCategory.entries()].map(([name, value]) => ({ label: catTitles[name] || name, value })).sort((a, b) => b.value - a.value));
      buildAnalyticsExport();
    } catch (error) {
      analyticsSummary.replaceChildren();
      dailyChart.replaceChildren();
      categoryChart.replaceChildren();
      const status = textElement('p', 'dialog-status');
      status.textContent = error.message;
      analyticsSummary.append(status);
    }
  })();
}
$('#close-analytics').addEventListener('click', () => analyticsDialog.close());
$('#export-csv').addEventListener('click', () => exportAnalytics('csv'));
$('#export-json').addEventListener('click', () => exportAnalytics('json'));

/* ---------- history ---------- */
const historyDialog = $('#history-dialog');
function openHistory() {
  historyDialog.showModal();
  void (async () => {
    try {
      const result = await api('analytics');
      historyEvents = result.events.slice().reverse();
      renderHistory();
    } catch (error) {
      $('#history-status').textContent = error.message;
    }
  })();
}
function renderHistory() {
  const term = $('#history-search').value.trim().toLowerCase();
  const mode = $('#history-filter').value;
  const list = $('#history-list');
  list.replaceChildren();
  const allCount = historyEvents.length;
  const compCount = historyEvents.filter(e => e.status === 'completed').length;
  const failCount = historyEvents.filter(e => e.status === 'failed').length;
  const allEl = $('#hist-tab-all-cnt'); if (allEl) allEl.textContent = '(' + allCount + ')';
  const compEl = $('#hist-tab-comp-cnt'); if (compEl) compEl.textContent = '(' + compCount + ')';
  const failEl = $('#hist-tab-fail-cnt'); if (failEl) failEl.textContent = '(' + failCount + ')';
  const filtered = historyEvents.filter(event => (mode === 'all' || event.status === mode) && (!term || String(event.name || '').toLowerCase().includes(term)));
  for (const event of filtered) {
    const row = textElement('div', 'history-row');
    const ico = textElement('div', 'file-icon ' + (event.status === 'completed' ? 'success-icon' : 'error-icon'));
    ico.append(icon(event.status === 'completed' ? 'check' : 'alert'));
    const name = textElement('span', 'h-name');
    name.textContent = event.name || 'Download';
    name.title = event.name || 'Download';
    const meta = textElement('span', 'h-meta');
    meta.textContent = formatBytes(event.bytes) + ' • ' + formatDate(event.at);
    const actions = textElement('span', 'h-actions');
    if (event.status === 'completed') {
      const match = jobs.find(j => j.id === event.id || j.name === event.name);
      if (match) {
        const openBtn = document.createElement('button');
        openBtn.className = 'icon-button';
        openBtn.type = 'button';
        openBtn.title = 'Open file';
        openBtn.append(icon('play'));
        openBtn.addEventListener('click', e => {
          e.stopPropagation();
          api('jobs/' + match.id + '/open', { method: 'POST' }).catch(err => toast(err.message, { tone: 'error' }));
        });
        const folderBtn = document.createElement('button');
        folderBtn.className = 'icon-button';
        folderBtn.type = 'button';
        folderBtn.title = 'Open folder';
        folderBtn.append(icon('folder'));
        folderBtn.addEventListener('click', e => {
          e.stopPropagation();
          api('jobs/' + match.id + '/reveal', { method: 'POST' }).catch(err => toast(err.message, { tone: 'error' }));
        });
        actions.append(openBtn, folderBtn);
      }
    }
    row.append(ico, name, meta, actions);
    list.append(row);
  }
  $('#history-count').textContent = filtered.length + ' records' + (historyEvents.length ? ' of ' + historyEvents.length : '');
}
$$('.hist-tab-btn').forEach(btn => btn.addEventListener('click', () => {
  $$('.hist-tab-btn').forEach(b => b.classList.toggle('active', b === btn));
  $('#history-filter').value = btn.dataset.tab;
  renderHistory();
}));
$('#history-search').addEventListener('input', renderHistory);
$('#history-filter').addEventListener('change', renderHistory);
$('#history-export').addEventListener('click', () => {
  const term = $('#history-search').value.trim().toLowerCase();
  const mode = $('#history-filter').value;
  const filtered = historyEvents.filter(event => (mode === 'all' || event.status === mode) && (!term || String(event.name || '').toLowerCase().includes(term)));
  const header = 'at,status,bytes,name,mode,quality';
  const rows = filtered.map(event => [event.at, event.status, event.bytes, '"' + String(event.name ?? '').replaceAll('"', '""') + '"', event.mode ?? '', event.quality ?? ''].join(','));
  const blob = new Blob([[header, ...rows].join('\r\n')], { type: 'text/csv' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = 'pidm-history.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
});
$('#history-clear').addEventListener('click', () => {
  if (!historyEvents.length) return toast('History is already empty.', { tone: 'info' });
  confirmAction('Clear the download history? Downloaded files stay on disk — only the records are removed.', 'Clear history', {
    label: 'Clear history',
    run: async () => {
      await api('analytics/clear', { method: 'POST' });
      historyEvents = [];
      renderHistory();
      toast('Download history cleared. Files were not touched.', { tone: 'success' });
    }
  });
});
$('#close-history').addEventListener('click', () => historyDialog.close());

/* ---------- settings ---------- */
const settingsDialog = $('#settings-dialog');
const settingsStatus = $('#settings-status');
let settingsNoteTimer;
function settingsNote(message, tone = '') {
  settingsStatus.textContent = message || '';
  settingsStatus.dataset.tone = tone;
  clearTimeout(settingsNoteTimer);
  if (message) settingsNoteTimer = setTimeout(() => { settingsStatus.textContent = ''; }, 4000);
}
function populateSettings() {
  $('#set-notifications').checked = settings.notifications !== false;
  const notifGen = $('#set-notifications-gen');
  if (notifGen) notifGen.checked = settings.notifications !== false;
  $('#set-clipboard').checked = settings.clipboardWatching !== false;
  const queueSelect = $('#set-default-queue');
  queueSelect.replaceChildren(...Object.keys(settings.queues || {}).map(name => new Option(name, name)));
  queueSelect.value = settings.queues?.[settings.defaultQueue] ? settings.defaultQueue : (queueSelect.options[0]?.value || 'main');
  $('#set-default-segments').value = String(settings.defaultSegments || 4);
  $('#set-global-limit').value = Math.round((settings.speedLimit || 0) / 1024);
  $('#set-main-max').value = String(Math.min(8, settings.queues?.main?.maxDownloads || 3));
  const ratioEl = $('#set-torrent-ratio');
  if (ratioEl) ratioEl.value = String(settings.torrentSeedRatio ?? 0);
  const uploadEl = $('#set-torrent-upload-limit');
  if (uploadEl) uploadEl.value = String(Math.round((settings.torrentUploadLimit || 0) / 1024));
  $('#set-auto-shutdown').checked = Boolean(settings.autoShutdown);
  const pauseWindow = settings.autoPause || {};
  $('#set-window-enabled').checked = Boolean(pauseWindow.enabled);
  $('#set-window-start').value = pauseWindow.start || '22:00';
  $('#set-window-stop').value = pauseWindow.stop || '07:00';
  $$('#set-window-days input').forEach(input => {
    input.checked = Array.isArray(pauseWindow.days) && pauseWindow.days.includes(Number(input.dataset.day));
  });
  $('#set-launch-at-login').checked = Boolean(settings.launchAtLogin);
  $('#set-start-minimized').checked = Boolean(settings.startMinimized);
  $('#set-close-to-tray').checked = Boolean(settings.closeToTray);
  $('#set-download-dir').value = settings.downloadDir || 'Default Downloads folder';
  $('#set-overwrite-replace').checked = settings.overwriteMode === 'replace';
  $('#set-overwrite-rename').checked = settings.overwriteMode !== 'replace';
  $('#set-python').checked = settings.pythonEnabled !== false;
  const prefs = settings.preferences || {};
  $('#set-toast-duration').value = String(prefs.toastDuration ?? 6);
  $('#set-toast-position').value = prefs.toastPosition === 'bottom' ? 'bottom' : 'top';
  $('#set-silent').checked = Boolean(prefs.silent);
  $('#set-compact').checked = Boolean(prefs.compact);
  $('#set-row-height').value = String(prefs.rowHeight ?? 56);
  $('#set-font-size').value = String(prefs.fontSize ?? 14);
  const proxy = settings.proxy || {};
  $('#set-proxy-enabled').checked = Boolean(proxy.enabled);
  $('#set-proxy-type').value = proxy.type || 'http';
  $('#set-proxy-host').value = proxy.host || '';
  $('#set-proxy-port').value = String(proxy.port || 8080);
  $('#set-proxy-auth').checked = Boolean(proxy.auth);
  const authFields = $('#proxy-auth-fields');
  if (authFields) authFields.hidden = !proxy.auth;
  const userEl = $('#set-proxy-user');
  if (userEl) userEl.value = proxy.username || '';
  const passEl = $('#set-proxy-pass');
  if (passEl) {
    passEl.value = '';
    passEl.placeholder = proxy.hasPassword ? 'Saved for this session' : 'Password';
  }
}
async function applySettings(patch, message) {
  try {
    settings = await api('settings', { method: 'POST', body: JSON.stringify(patch) });
    settingsNote(message || 'Settings saved.');
    applyPreferences();
    render();
    return true;
  } catch (error) {
    settingsNote(error.message, 'error');
    return false;
  }
}
function openSettings() {
  if (confirmation.open) return;
  settingsNote('');
  void (async () => {
    try {
      settings = await api('settings');
      populateSettings();
      applyPreferences();
      if (!confirmation.open) settingsDialog.showModal();
    } catch (error) { toast(error.message, { tone: 'error' }); }
  })();
}
$('#close-settings').addEventListener('click', () => settingsDialog.close());
$('#close-settings-2').addEventListener('click', () => settingsDialog.close());
$$('[data-settings-page]').forEach(button => button.addEventListener('click', () => {
  $$('[data-settings-page]').forEach(item => item.classList.toggle('selected', item === button));
  $$('.settings-page').forEach(page => { page.hidden = page.dataset.page !== button.dataset.settingsPage; });
}));
$('#set-notifications').addEventListener('change', event => {
  const notifGen = $('#set-notifications-gen');
  if (notifGen) notifGen.checked = event.target.checked;
  void applySettings({ notifications: event.target.checked }, 'Notifications ' + (event.target.checked ? 'enabled' : 'disabled') + '.');
});
$('#set-notifications-gen')?.addEventListener('change', event => {
  $('#set-notifications').checked = event.target.checked;
  void applySettings({ notifications: event.target.checked }, 'Notifications ' + (event.target.checked ? 'enabled' : 'disabled') + '.');
});
$('#set-clipboard').addEventListener('change', event => applySettings({ clipboardWatching: event.target.checked }, 'Clipboard watching ' + (event.target.checked ? 'enabled' : 'disabled') + '.'));
$('#set-default-queue').addEventListener('change', event => applySettings({ defaultQueue: event.target.value }));
$('#set-default-segments').addEventListener('change', event => applySettings({ defaultSegments: Number(event.target.value) }));
$('#set-launch-at-login').addEventListener('change', event => applySettings({ launchAtLogin: event.target.checked }, 'Launch at login ' + (event.target.checked ? 'enabled' : 'disabled') + '.'));
$('#set-start-minimized').addEventListener('change', event => applySettings({ startMinimized: event.target.checked }));
$('#set-close-to-tray').addEventListener('change', event => applySettings({ closeToTray: event.target.checked }));
$('#set-python').addEventListener('change', event => applySettings({ pythonEnabled: event.target.checked }, 'Python downloader ' + (event.target.checked ? 'enabled' : 'disabled') + '.'));
$('#set-overwrite-rename').addEventListener('change', event => { if (event.target.checked) applySettings({ overwriteMode: 'rename' }, 'Existing files get a new name.'); });
$('#set-overwrite-replace').addEventListener('change', event => { if (event.target.checked) applySettings({ overwriteMode: 'replace' }, 'Existing files will be replaced. Take care.'); });
$('#set-global-limit').addEventListener('change', async event => {
  const kb = Number(event.target.value);
  if (!Number.isFinite(kb) || kb < 0) return settingsNote('Enter 0 or a positive KB/s limit.', 'error');
  try {
    await api('speed-limit', { method: 'POST', body: JSON.stringify({ limit: kb * 1024 }) });
    settings.speedLimit = kb * 1024;
    settingsNote(kb ? 'Speed limit applied.' : 'Speed limit removed.');
  } catch (error) { settingsNote(error.message, 'error'); }
});
$('#set-torrent-ratio')?.addEventListener('change', event => {
  const ratio = Number(event.target.value);
  if (!Number.isFinite(ratio) || ratio < 0 || ratio > 10) return settingsNote('Seed ratio must be between 0 and 10.', 'error');
  void applySettings({ torrentSeedRatio: ratio }, ratio === 0 ? 'Torrents stop seeding when finished.' : `Torrent seed ratio set to ${ratio}.`);
});
$('#set-torrent-upload-limit')?.addEventListener('change', event => {
  const kb = Number(event.target.value);
  if (!Number.isFinite(kb) || kb < 0) return settingsNote('Enter 0 or a positive KB/s upload limit.', 'error');
  void applySettings({ torrentUploadLimit: Math.round(kb * 1024) }, kb ? `Torrent upload limit set to ${kb} KB/s.` : 'Torrent upload limit removed.');
});
$('#set-main-max').addEventListener('change', async event => {
  const value = Number(event.target.value);
  try {
    await api('queues/main/limit', { method: 'POST', body: JSON.stringify({ maxDownloads: value }) });
    if (!settings.queues) settings.queues = {};
    settings.queues.main = { ...(settings.queues.main || {}), maxDownloads: value };
    settingsNote('Main queue updated.');
  } catch (error) { settingsNote(error.message, 'error'); }
});
$('#set-auto-shutdown').addEventListener('change', async event => {
  try {
    await api('auto-shutdown', { method: 'POST', body: JSON.stringify({ enabled: event.target.checked }) });
    settings.autoShutdown = event.target.checked;
    settingsNote(event.target.checked ? 'PIDM will close after downloads finish.' : 'Auto shutdown is off.');
  } catch (error) { settingsNote(error.message, 'error'); }
});
function applyPauseWindow() {
  const start = $('#set-window-start').value;
  const stop = $('#set-window-stop').value;
  if (!/^\d{2}:\d{2}$/.test(start) || !/^\d{2}:\d{2}$/.test(stop)) return settingsNote('Pick a start and stop time first.', 'error');
  const days = [...$$('#set-window-days input:checked')].map(input => Number(input.dataset.day));
  api('schedule/window', { method: 'POST', body: JSON.stringify({ enabled: $('#set-window-enabled').checked, start, stop, days }) })
    .then(() => { settings.autoPause = { enabled: $('#set-window-enabled').checked, start, stop, days }; settingsNote('Pause window saved.'); })
    .catch(error => settingsNote(error.message, 'error'));
}
$('#set-window-enabled').addEventListener('change', applyPauseWindow);
$('#set-window-start').addEventListener('change', applyPauseWindow);
$('#set-window-stop').addEventListener('change', applyPauseWindow);
$$('#set-window-days input').forEach(input => input.addEventListener('change', applyPauseWindow));
$('#set-compact').addEventListener('change', event => applySettings({ preferences: { ...(settings.preferences || {}), compact: event.target.checked } }));
$('#set-row-height').addEventListener('change', event => applySettings({ preferences: { ...(settings.preferences || {}), rowHeight: Number(event.target.value) } }));
$('#set-font-size').addEventListener('change', event => applySettings({ preferences: { ...(settings.preferences || {}), fontSize: Number(event.target.value) } }));
$('#set-toast-duration').addEventListener('change', event => applySettings({ preferences: { ...(settings.preferences || {}), toastDuration: Number(event.target.value) } }));
$('#set-toast-position').addEventListener('change', event => applySettings({ preferences: { ...(settings.preferences || {}), toastPosition: event.target.value } }));
$('#set-silent').addEventListener('change', event => applySettings({ preferences: { ...(settings.preferences || {}), silent: event.target.checked } }));
$('#browse-download-dir').addEventListener('click', () => void browseDownloadDir());
$('#open-diagnostics-again').addEventListener('click', () => openDiagnostics());
$('#reset-settings').addEventListener('click', () => {
  confirmAction('Restore every setting to its default? Downloads and history are kept.', 'Reset settings', {
    label: 'Reset',
    run: async () => {
      try {
        settings = await api('settings', { method: 'POST', body: JSON.stringify({ reset: true }) });
        populateSettings();
        applyPreferences();
        const theme = settings.theme === 'dark' ? 'dark' : settings.theme === 'light' ? 'light' : (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
        document.documentElement.dataset.theme = theme;
        settingsNote('Settings restored to defaults.');
      } catch (error) {
        settingsNote(error.message, 'error');
      }
    }
  });
});

function applyProxy() {
  const passwordInput = $('#set-proxy-pass');
  const proxyPatch = {
    enabled: $('#set-proxy-enabled').checked,
    type: $('#set-proxy-type').value,
    host: $('#set-proxy-host').value.trim(),
    port: Number($('#set-proxy-port').value) || 8080,
    auth: $('#set-proxy-auth').checked,
    username: $('#set-proxy-user')?.value.trim() || ''
  };
  if (passwordInput && passwordInput.value !== '') proxyPatch.password = passwordInput.value;
  return applySettings({ proxy: proxyPatch }, 'Proxy settings saved.');
}
$('#set-proxy-enabled').addEventListener('change', applyProxy);
$('#set-proxy-type').addEventListener('change', applyProxy);
$('#set-proxy-host').addEventListener('change', applyProxy);
$('#set-proxy-port').addEventListener('change', applyProxy);
$('#set-proxy-auth').addEventListener('change', event => {
  const authFields = $('#proxy-auth-fields');
  if (authFields) authFields.hidden = !event.target.checked;
  applyProxy();
});
$('#set-proxy-user')?.addEventListener('change', applyProxy);
$('#set-proxy-pass')?.addEventListener('change', applyProxy);

$('#apply-settings').addEventListener('click', async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    if (await applyProxy() && settingsDialog.open) {
      settingsDialog.close();
      toast('Settings applied.', { tone: 'success' });
    }
  } finally {
    button.disabled = false;
  }
});
$('#reset-settings-footer').addEventListener('click', () => {
  $('#reset-settings').click();
});

/* ---------- scheduler ---------- */
const schedulerDialog = $('#scheduler-dialog');
const taskActions = { start: 'Start queue', stop: 'Stop queue', pause: 'Pause downloads', resume: 'Resume downloads' };
function sameDay(a, b) { return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate(); }
function taskHitsDate(task, date) {
  if (task.repeat === 'once') return sameDay(new Date(task.at), date);
  if (task.repeat === 'daily') return true;
  if (task.repeat === 'weekly') return new Date(task.at).getDay() === date.getDay();
  return false;
}
function toInputDate(date) {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return date.getFullYear() + '-' + month + '-' + day;
}
function renderCalendar() {
  $('#sched-month').textContent = schedMonth.toLocaleDateString([], { month: 'long', year: 'numeric' });
  const grid = $('#sched-cal');
  grid.querySelectorAll('.cal-day').forEach(element => element.remove());
  const year = schedMonth.getFullYear();
  const month = schedMonth.getMonth();
  const first = new Date(year, month, 1).getDay();
  const days = new Date(year, month + 1, 0).getDate();
  for (let i = 0; i < first; i++) {
    const blank = document.createElement('button');
    blank.type = 'button';
    blank.className = 'cal-day outside';
    blank.disabled = true;
    grid.append(blank);
  }
  for (let day = 1; day <= days; day++) {
    const date = new Date(year, month, day);
    const cell = document.createElement('button');
    cell.type = 'button';
    cell.className = 'cal-day';
    cell.textContent = String(day);
    if (sameDay(date, schedSelected)) cell.classList.add('selected');
    if (schedulerTasks.some(task => task.enabled && taskHitsDate(task, date))) cell.classList.add('has-task');
    cell.addEventListener('click', () => {
      schedSelected = date;
      $('#task-date').value = toInputDate(date);
      renderCalendar();
    });
    grid.append(cell);
  }
}
function renderTasks() {
  const container = $('#sched-tasks');
  container.replaceChildren();
  const sorted = schedulerTasks.slice().sort((a, b) => a.at - b.at);
  for (const task of sorted) {
    const card = textElement('div', 'task-card ' + (task.enabled ? 'enabled' : 'disabled'));
    const info = textElement('div', 'task-info');
    const strong = textElement('strong', '');
    strong.textContent = (taskActions[task.action] || task.action) + ' · ' + (task.repeat === 'once' ? 'Once' : task.repeat === 'daily' ? 'Daily' : 'Weekly');
    const span = textElement('span', '');
    span.textContent = formatDate(task.at);
    info.append(strong, span);
    const actions = textElement('span', 'task-actions');
    const toggle = actionButton('toggle', task.enabled ? 'Disable task' : 'Enable task', task.enabled ? 'pause' : 'play');
    const edit = actionButton('edit', 'Edit task', 'edit');
    const remove = actionButton('remove', 'Delete task', 'trash', true);
    toggle.addEventListener('click', async () => {
      try {
        schedulerTasks = (await api('scheduler', { method: 'POST', body: JSON.stringify({ task: { ...task, enabled: !task.enabled } }) })).tasks;
        renderTasks();
        renderCalendar();
      } catch (error) { schedStatus(error.message, 'error'); }
    });
    edit.addEventListener('click', () => {
      editingTaskId = task.id;
      $('#task-date').value = toInputDate(new Date(task.at));
      $('#task-time').value = String(new Date(task.at).getHours()).padStart(2, '0') + ':' + String(new Date(task.at).getMinutes()).padStart(2, '0');
      $('#task-action').value = task.action;
      $('#task-repeat').value = task.repeat;
      $('#task-enabled').checked = task.enabled;
      schedSelected = new Date(task.at);
      renderCalendar();
    });
    remove.addEventListener('click', () => {
      confirmAction('Delete this scheduled task?', 'Delete task', {
        label: 'Delete',
        run: async () => {
          try {
            schedulerTasks = (await api('scheduler/' + task.id + '/delete', { method: 'POST' })).tasks;
            if (editingTaskId === task.id) clearTaskForm();
            renderTasks();
            renderCalendar();
          } catch (error) { schedStatus(error.message, 'error'); }
        }
      });
    });
    actions.append(toggle, edit, remove);
    card.append(info, actions);
    container.append(card);
  }
  if (!sorted.length) {
    const empty = textElement('p', 'meta-note');
    empty.textContent = 'No tasks yet. Pick a day, then set the time and action.';
    container.append(empty);
  }
}
function schedStatus(message, tone = '') {
  const status = $('#scheduler-status');
  status.textContent = message || '';
  status.dataset.tone = tone;
}
function clearTaskForm() {
  editingTaskId = null;
  $('#task-action').value = 'start';
  $('#task-repeat').value = 'once';
  $('#task-enabled').checked = true;
}
function openScheduler() {
  schedulerDialog.showModal();
  void (async () => {
    try {
      schedulerTasks = (await api('scheduler')).tasks;
    } catch (error) { schedStatus(error.message, 'error'); }
    renderCalendar();
    renderTasks();
  })();
}
$('#close-scheduler').addEventListener('click', () => schedulerDialog.close());
$('#sched-prev').addEventListener('click', () => { schedMonth = new Date(schedMonth.getFullYear(), schedMonth.getMonth() - 1, 1); renderCalendar(); });
$('#sched-next').addEventListener('click', () => { schedMonth = new Date(schedMonth.getFullYear(), schedMonth.getMonth() + 1, 1); renderCalendar(); });
$('#task-clear').addEventListener('click', () => {
  clearTaskForm();
  $('#task-date').value = toInputDate(new Date());
  $('#task-time').value = '22:00';
  schedStatus('');
});
$('#task-save').addEventListener('click', async () => {
  const date = $('#task-date').value;
  const time = $('#task-time').value;
  if (!date || !time) return schedStatus('Pick a date and time first.', 'error');
  const at = new Date(date + 'T' + time);
  if (!Number.isFinite(at.getTime())) return schedStatus('Pick a valid date and time.', 'error');
  try {
    const task = { at: at.getTime(), action: $('#task-action').value, repeat: $('#task-repeat').value, enabled: $('#task-enabled').checked };
    if (editingTaskId) task.id = editingTaskId;
    schedulerTasks = (await api('scheduler', { method: 'POST', body: JSON.stringify({ task }) })).tasks;
    clearTaskForm();
    schedStatus('Task saved.');
    renderTasks();
    renderCalendar();
  } catch (error) { schedStatus(error.message, 'error'); }
});

/* ---------- queue manager ---------- */
const queueManagerDialog = $('#queue-manager-dialog');
const builtinQueues = new Set(['main', 'video', 'music', 'night']);
function openQueueManager() {
  queueManagerDialog.showModal();
  void refreshQueueManager();
}
async function refreshQueueManager() {
  try {
    queuesState = await api('queues');
    renderQueueManager();
    renderQueues();
  } catch (error) { $('#qm-status').textContent = error.message; }
}
function renderQueueManager() {
  const list = $('#qm-list');
  list.replaceChildren();
  for (const [name, queue] of Object.entries(queuesState.queues || {})) {
    const button = document.createElement('button');
    button.type = 'button';
    button.append(document.createTextNode(name));
    const badge = textElement('b', '');
    const active = (queue.counts?.downloading || 0) + (queue.counts?.queued || 0);
    badge.textContent = queue.paused ? 'paused' : active ? active + ' active' : 'idle';
    button.append(badge);
    if (qmSelected === name) button.classList.add('selected');
    button.addEventListener('click', () => { qmSelected = name; renderQueueManager(); });
    list.append(button);
  }
  const queue = qmSelected && queuesState.queues ? queuesState.queues[qmSelected] : null;
  $('#qm-info').textContent = queue
    ? qmSelected + ' — up to ' + queue.maxDownloads + ' downloads at once' + (queue.paused ? ' · currently paused' : '') + (builtinQueues.has(qmSelected) ? ' · built-in queue' : ' · custom queue')
    : 'Select a queue to manage it.';
  $('#qm-max').value = String(queue?.maxDownloads || 1);
  $('#qm-max').disabled = !queue;
  $('#qm-connections').value = String(queue?.maxConnections || 8);
  $('#qm-connections').disabled = !queue;
  $('#qm-priority').value = String(queue?.priority !== undefined ? queue.priority : 0);
  $('#qm-priority').disabled = !queue;
  $('#qm-sequential').checked = queue?.sequential !== false;
  $('#qm-sequential').disabled = !queue;
  $('#qm-start').disabled = !queue || !queue.paused;
  $('#qm-pause').disabled = !queue || queue.paused;
  $('#qm-delete').hidden = !queue || builtinQueues.has(qmSelected);
}
$('#qm-start').addEventListener('click', async () => {
  if (!qmSelected) return;
  await api('queues/' + encodeURIComponent(qmSelected) + '/resume', { method: 'POST' }).catch(error => toast(error.message, { tone: 'error' }));
  await refreshQueueManager();
});
$('#qm-pause').addEventListener('click', async () => {
  if (!qmSelected) return;
  await api('queues/' + encodeURIComponent(qmSelected) + '/pause', { method: 'POST' }).catch(error => toast(error.message, { tone: 'error' }));
  await refreshQueueManager();
});
$('#qm-max').addEventListener('change', async event => {
  if (!qmSelected) return;
  try {
    await api('queues/' + encodeURIComponent(qmSelected) + '/limit', { method: 'POST', body: JSON.stringify({ maxDownloads: Number(event.target.value) }) });
    await refreshQueueManager();
  } catch (error) { toast(error.message, { tone: 'error' }); }
});
$('#qm-connections').addEventListener('change', async event => {
  if (!qmSelected) return;
  try {
    await api('queues/' + encodeURIComponent(qmSelected) + '/settings', { method: 'POST', body: JSON.stringify({ maxConnections: Number(event.target.value) }) });
    await refreshQueueManager();
  } catch (error) { toast(error.message, { tone: 'error' }); }
});
$('#qm-sequential').addEventListener('change', async event => {
  if (!qmSelected) return;
  try {
    await api('queues/' + encodeURIComponent(qmSelected) + '/settings', { method: 'POST', body: JSON.stringify({ sequential: event.target.checked }) });
    await refreshQueueManager();
  } catch (error) { toast(error.message, { tone: 'error' }); }
});
$('#qm-priority').addEventListener('change', async event => {
  if (!qmSelected) return;
  const priority = Number(event.target.value);
  try {
    await api('queues/' + encodeURIComponent(qmSelected) + '/settings', { method: 'POST', body: JSON.stringify({ priority }) });
    const ids = jobs.filter(job => (job.queue || 'main') === qmSelected).map(job => job.id);
    if (ids.length) {
      const results = await Promise.allSettled(ids.map(id => api('jobs/' + id + '/priority', { method: 'POST', body: JSON.stringify({ priority }) })));
      const failures = results.filter(result => result.status === 'rejected').length;
      toast(failures ? 'Priority applied to ' + (ids.length - failures) + ' of ' + ids.length + ' downloads.' : 'Priority applied to ' + ids.length + ' downloads.', { tone: failures ? 'warning' : 'success' });
      await refresh();
    }
    await refreshQueueManager();
  } catch (error) { toast(error.message, { tone: 'error' }); }
});
$('#qm-create').addEventListener('click', async () => {
  const name = $('#qm-new-name').value.trim();
  if (!name) return $('#qm-status').textContent = 'Enter a queue name first.';
  try {
    await api('queues/create', { method: 'POST', body: JSON.stringify({ name, maxDownloads: 2, paused: false }) });
    $('#qm-new-name').value = '';
    $('#qm-status').textContent = '';
    qmSelected = name;
    await refreshQueueManager();
  } catch (error) { $('#qm-status').textContent = error.message; }
});
$('#qm-delete').addEventListener('click', () => {
  if (!qmSelected) return;
  const queueName = qmSelected;
  confirmAction('Delete the queue "' + queueName + '"?', 'Delete queue', {
    label: 'Delete',
    run: async () => {
      try {
        await api('queues/' + encodeURIComponent(queueName) + '/delete', { method: 'POST' });
        qmSelected = null;
        await refreshQueueManager();
      } catch (error) { toast(error.message, { tone: 'error' }); }
    }
  });
});
$('#close-queue-manager').addEventListener('click', () => queueManagerDialog.close());

/* ---------- grabber ---------- */
const grabberDialog = $('#grabber-dialog');
function grabberStatus(message, tone = '') {
  const status = $('#grabber-status');
  status.textContent = message || '';
  status.dataset.tone = tone;
}
function renderGrabResults() {
  const container = $('#grab-results');
  container.replaceChildren();
  for (const item of grabResults) {
    const card = textElement('label', 'grab-item');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = true;
    const ico = textElement('span', 'grab-ico');
    ico.append(icon(grabIcons[item.type] || 'download'));
    const label = textElement('span', '');
    label.textContent = item.name;
    label.title = item.url;
    card.append(input, ico, label);
    card.addEventListener('change', updateGrabLabel);
    container.append(card);
  }
  container.hidden = false;
  $('#grab-download').hidden = false;
  $('#grab-select-all').hidden = false;
  updateGrabLabel();
}
function updateGrabLabel() {
  const count = $$('#grab-results input:checked').length;
  $('#grab-download-label').textContent = 'Download selected' + (count ? ' (' + count + ')' : '');
  $('#grab-download').disabled = count === 0;
}
$('#grab-start').addEventListener('click', async () => {
  const url = $('#grab-url').value.trim();
  if (!/^https?:\/\//i.test(url)) return grabberStatus('Enter a website URL first.', 'error');
  grabberStatus('Crawling — this can take a moment…');
  $('#grab-start').disabled = true;
  try {
    const types = $$('#grab-types input:checked').map(input => input.value);
    const result = await api('grabber', { method: 'POST', body: JSON.stringify({ url, depth: Number($('#grab-depth').value), types }) });
    grabResults = result.resources;
    renderGrabResults();
    grabberStatus(grabResults.length
      ? 'Found ' + grabResults.length + ' resources across ' + result.pages + (result.pages === 1 ? ' page.' : ' pages.')
      : 'No matching resources found. Check the URL and type filters.');
  } catch (error) {
    grabberStatus(error.message, 'error');
    $('#grab-results').hidden = true;
    $('#grab-download').hidden = true;
    $('#grab-select-all').hidden = true;
  } finally { $('#grab-start').disabled = false; }
});
$('#grab-select-all').addEventListener('click', () => {
  const boxes = $$('#grab-results input');
  const all = boxes.every(input => input.checked);
  boxes.forEach(input => { input.checked = !all; });
  updateGrabLabel();
});
$('#grab-download').addEventListener('click', async () => {
  const urls = [...$$('#grab-results input:checked')].map(input => input.closest('.grab-item').querySelector('span[title]').title);
  if (!urls.length) return;
  $('#grab-download').disabled = true;
  try {
    const result = await api('jobs/batch', { method: 'POST', body: JSON.stringify({ items: urls.map(url => ({ url })) }) });
    grabberDialog.close();
    toast('Added ' + result.ids.length + (result.ids.length === 1 ? ' resource' : ' resources') + ' to your library.', { tone: 'success', title: 'Grabber complete' });
    await refresh();
  } catch (error) { grabberStatus(error.message, 'error'); }
  finally { $('#grab-download').disabled = false; }
});
$('#close-grabber').addEventListener('click', () => grabberDialog.close());

/* ---------- speed limiter ---------- */
const speedDialog = $('#speed-dialog');
function openSpeedDialog() {
  $('#speed-input').value = Math.round((settings.speedLimit || 0) / 1024);
  $('#speed-status-note').textContent = 'Current limit: ' + (settings.speedLimit ? formatBytes(settings.speedLimit) + '/s' : 'Unlimited');
  speedDialog.showModal();
}
$('#speed-apply').addEventListener('click', async () => {
  const kb = Number($('#speed-input').value);
  if (!Number.isFinite(kb) || kb < 0) return;
  try {
    const result = await api('speed-limit', { method: 'POST', body: JSON.stringify({ limit: kb * 1024 }) });
    settings.speedLimit = result.limit;
    speedDialog.close();
    toast('Speed limit applied.', { tone: 'success' });
  } catch (error) { toast(error.message, { tone: 'error' }); }
});
$('#cancel-speed').addEventListener('click', () => speedDialog.close());
$('#close-speed').addEventListener('click', () => speedDialog.close());

/* ---------- about ---------- */
function openAbout() {
  $('#about-list').replaceChildren(...[
    ['Version', 'v' + appVersion],
    ['Interface', 'Electron desktop app with a local download engine'],
    ['Storage', 'Everything stays on this device — no cloud account'],
    ['Downloads folder', settings.downloadDir || 'Default Downloads folder']
  ].flatMap(([label, value]) => propertyRow(label, value)));
  $('#about-dialog').showModal();
}
$('#close-about').addEventListener('click', () => $('#about-dialog').close());
$('#close-docs').addEventListener('click', () => $('#docs-dialog').close());

/* ---------- integration ---------- */
$$('[data-open-integration]').forEach(button => button.addEventListener('click', () => integrationDialog.showModal()));
$('#close-integration').addEventListener('click', () => integrationDialog.close());
$('#open-extension').addEventListener('click', async () => {
  try { await api('browser/extension', { method: 'POST' }); }
  catch (error) { $('#integration-status').textContent = error.message; }
});

/* ---------- clipboard popup ---------- */
const clipboardPopup = $('#clipboard-popup');
const clipboardUrl = $('#clipboard-url');
let lastClipboardAt = 0;
function hideClipboardPopup() {
  const shown = clipboardPopup.hidden ? '' : clipboardUrl.textContent;
  clipboardPopup.hidden = true;
  void api('clipboard/clear', { method: 'POST', body: JSON.stringify({ url: shown }) }).catch(() => {}).then(pollClipboard);
}
function showClipboardPopup(url) {
  lastClipboardAt = Date.now();
  clipboardUrl.textContent = url;
  clipboardUrl.title = url;
  clipboardPopup.hidden = false;
}
async function pollClipboard() {
  if (settings.clipboardWatching === false || !clipboardPopup.hidden) return;
  try {
    const result = await api('clipboard');
    if (result.url && result.at > lastClipboardAt) showClipboardPopup(result.url);
  } catch { /* not fatal */ }
}
$('#clipboard-download').addEventListener('click', async () => {
  const url = clipboardUrl.textContent;
  hideClipboardPopup();
  try {
    await loadSettings().catch(() => {});
    await api('jobs', { method: 'POST', body: JSON.stringify({ url, mode: 'auto', segments: settings.defaultSegments || 4, quality: 'best', queue: settings.defaultQueue || 'main' }) });
    toast('Added the copied link to your library.', { tone: 'success', title: 'Download added' });
    await refresh();
  } catch (error) { toast(error.message, { tone: 'error', title: 'Could not add download' }); }
});
$('#clipboard-ignore').addEventListener('click', hideClipboardPopup);
$('#clipboard-close').addEventListener('click', hideClipboardPopup);
$('#clipboard-disable').addEventListener('click', () => {
  hideClipboardPopup();
  settings.clipboardWatching = false;
  void api('settings', { method: 'POST', body: JSON.stringify({ clipboardWatching: false }) }).catch(() => {});
  toast('Clipboard watching is off. Re-enable it in Settings.', { tone: 'info' });
});

/* ---------- queues bar ---------- */
const queuesBar = $('#queues-bar');
function renderQueues() {
  queuesBar.replaceChildren();
  const entries = Object.entries(queuesState.queues || {});
  if (!entries.length) {
    queuesBar.hidden = true;
    return;
  }
  queuesBar.hidden = false;
  for (const [name, queue] of entries) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'queue-chip' + (queue.paused ? ' paused' : '');
    chip.title = (queue.paused ? 'Resume' : 'Pause') + ' the ' + name + ' queue';
    chip.setAttribute('aria-pressed', String(Boolean(queue.paused)));
    const label = textElement('span', 'queue-name');
    label.textContent = name;
    const count = textElement('b', 'queue-count');
    const active = (queue.counts?.downloading || 0) + (queue.counts?.queued || 0);
    count.textContent = queue.paused ? 'paused' : active ? active + ' active' : 'idle';
    chip.append(label, count);
    chip.addEventListener('click', async () => {
      chip.disabled = true;
      try {
        await api('queues/' + encodeURIComponent(name) + '/' + (queue.paused ? 'resume' : 'pause'), { method: 'POST' });
        toast((queue.paused ? 'Resumed' : 'Paused') + ' the ' + name + ' queue.', { tone: 'info' });
        await refreshQueues();
        await refresh();
      } catch (error) { toast(error.message, { tone: 'error' }); }
      finally { chip.disabled = false; }
    });
    queuesBar.append(chip);
  }
}
async function refreshQueues() {
  try {
    queuesState = await api('queues');
    renderQueues();
    populateQueueSelects();
  } catch { /* shown by refresh() */ }
}

/* ---------- refresh loop ---------- */
async function refresh() {
  if (refreshing) { refreshRequested = true; return; }
  refreshing = true;
  try {
    jobs = await api('jobs');
    detectTransitions(jobs);
    const stats = await api('stats');
    render();
    updateStatusBar(stats);
    if (progressJobId) {
      const job = jobs.find(item => item.id === progressJobId);
      if (job) updateProgress(job);
      else { progressJobId = null; progressDialog.close(); }
    }
    if (++refresh.tick % 2 === 0) void pollClipboard();
    if (refresh.tick % 5 === 0) void refreshQueues();
  } catch (error) {
    $('#connection').classList.add('offline');
    $('#connection').lastElementChild.textContent = 'Disconnected';
    $('#sb-dot').classList.add('offline');
    $('#sb-status').textContent = 'Disconnected';
    const sbNet = $('#sb-network')?.lastElementChild;
    if (sbNet) sbNet.textContent = 'Network: Disconnected';
  } finally {
    refreshing = false;
    if (refreshRequested) {
      refreshRequested = false;
      void refresh();
    }
  }
}
refresh.tick = 0;

/* ---------- import / export ---------- */
function exportDownloads() {
  const data = {
    app: 'PIDM',
    exportedAt: new Date().toISOString(),
    jobs: jobs.map(job => ({
      url: job.url, name: job.name, status: job.status, mode: job.mode, quality: job.quality,
      category: job.category, queue: job.queue, priority: job.priority, createdAt: job.createdAt
    }))
  };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = 'pidm-downloads.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}
$('#import-file').addEventListener('change', async () => {
  const file = $('#import-file').files[0];
  $('#import-file').value = '';
  if (!file) return;
  try {
    const text = await file.text();
    let urls = [];
    if (file.name.toLowerCase().endsWith('.json')) {
      const data = JSON.parse(text);
      const array = Array.isArray(data) ? data : (Array.isArray(data?.jobs) ? data.jobs : []);
      urls = array.map(entry => typeof entry === 'string' ? entry : entry?.url).filter(url => typeof url === 'string' && SUPPORTED_URL_RE.test(url));
    } else {
      urls = text.split(/\r?\n/).map(line => line.trim()).filter(line => SUPPORTED_URL_RE.test(line));
    }
    const items = [...new Set(urls)].slice(0, 200);
    if (!items.length) return toast('No valid links found in the file.', { tone: 'warning' });
    const result = await api('jobs/batch', { method: 'POST', body: JSON.stringify({ items: items.map(url => ({ url })) }) });
    toast('Imported ' + result.ids.length + (result.ids.length === 1 ? ' download' : ' downloads') + '.', { tone: 'success', title: 'Import complete' });
    await refresh();
  } catch (error) { toast('Could not import: ' + error.message, { tone: 'error' }); }
});

/* ---------- updates ---------- */
async function checkForUpdates(manual = false) {
  try {
    const result = await api('updater/check');
    if (result.error) {
      if (manual) toast(result.error, { tone: 'error' });
      return;
    }
    updateAvailable = result.available;
    updateLatest = result.latest;
    if (updateAvailable && updateLatest) {
      toast('PIDM v' + updateLatest + ' is available.', {
        tone: 'info',
        title: 'Update available',
        actions: [{ label: 'Download', tone: 'primary', run: () => { try { const url = new URL(result.url); if (url.protocol === 'https:') location.assign(url.href); } catch { toast('The update URL was invalid.', { tone: 'error' }); } } }]
      });
    } else if (manual) {
      toast('PIDM is up to date (v' + appVersion + ').', { tone: 'success', title: 'No update available' });
    }
  } catch { if (manual) toast('Could not check for updates.', { tone: 'error' }); }
}

/* ---------- keyboard ---------- */
document.addEventListener('keydown', event => {
  if (event.defaultPrevented || event.isComposing || $('dialog[open]')) return;
  if (event.key === 'Escape') { closeMenus(); closeContextMenu(); return; }
  if (event.ctrlKey && event.key.toLowerCase() === 'n') { event.preventDefault(); openAddDialog(); return; }
  if (event.ctrlKey && event.key.toLowerCase() === 'b') { event.preventDefault(); $('#batch-dialog').showModal(); return; }
  if (event.target.closest('input, textarea, select, [contenteditable], button, a[href]') || event.repeat) return;
  if (event.ctrlKey && event.key.toLowerCase() === 'a') {
    event.preventDefault();
    lastVisible.forEach(job => selected.add(job.id));
    render();
    return;
  }
  if (event.key === 'Delete') { removeSelected(); return; }
  if (event.key === 'Enter') {
    const job = singleSelected();
    if (job) openProperties(job);
    return;
  }
  if (event.key === ' ') {
    event.preventDefault();
    const job = singleSelected();
    if (job) void toggleJob(job);
  }
});

/* ---------- window controls ---------- */
if (window.pidm) {
  $('#win-minimize').addEventListener('click', () => window.pidm.window('minimize'));
  $('#win-maximize').addEventListener('click', () => window.pidm.window('maximize-toggle'));
  $('#win-close').addEventListener('click', () => window.pidm.window('close'));
  window.pidm.onMaximized(maximized => {
    $('#win-maximize').title = maximized ? 'Restore' : 'Maximize';
    $('#win-maximize').querySelector('use').setAttribute('href', '/icons.svg#' + (maximized ? 'restore' : 'maximize'));
  });
  window.pidm.onOpenSettings(() => openSettings());
} else {
  $('#win-minimize').hidden = true;
  $('#win-maximize').hidden = true;
  $('#win-close').hidden = true;
}

/* ---------- drag & drop links ---------- */
['dragenter', 'dragover'].forEach(type => document.addEventListener(type, event => event.preventDefault()));
document.addEventListener('drop', event => {
  event.preventDefault();
  if (confirmation.open) return;
  const files = [...event.dataTransfer.files];
  if (files.length) {
    const torrent = files.find(f => f.name.toLowerCase().endsWith('.torrent'));
    if (torrent) { void openAddDialog('', torrent); return; }
    return toast('Only .torrent files can be dropped; paste a download link for other files.', { tone: 'warning' });
  }
  const text = event.dataTransfer.getData('text');
  if (text && SUPPORTED_URL_RE.test(text.trim())) void openAddDialog(text.trim());
});

/* ---------- backdrop close for every dialog ---------- */
$$('dialog').forEach(closeOnBackdrop);

/* ---------- startup ---------- */
restoreViewPrefs();
await refresh();
try {
  settings = await loadSettings();
} catch { /* prefill is non-fatal */ }
try {
  await loadCategories();
} catch { /* categories are non-fatal */ }
void refreshQueues();
await checkForUpdates();
setInterval(refresh, 1000);
