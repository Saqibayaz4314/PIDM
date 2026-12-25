if (!globalThis.__pidmInjected) {
globalThis.__pidmInjected = true;

const IDM_ARROW = `url("data:image/svg+xml;charset=utf-8,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Crect x='1' y='1' width='22' height='22' rx='4' fill='%233fa63f'/%3E%3Cpath d='M12 6v8m0 0l-4-4m4 4l4-4M6 17h12' stroke='white' stroke-width='2.2' fill='none' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E")`;

const style = document.createElement('style');
style.textContent = `
.pidm-root{all:initial;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;font-size:12px;color:#0f172a}
.pidm-float-btn{position:fixed;z-index:2147483647;display:none;align-items:center;gap:7px;padding:6px 12px;border:1px solid #cbd5e1;border-radius:8px;background:#ffffff;color:#0f172a;font:600 12px -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;box-shadow:0 4px 14px rgba(0,0,0,0.12),0 1px 3px rgba(0,0,0,0.06);cursor:pointer;white-space:nowrap;max-width:320px;transition:transform .12s ease,box-shadow .12s ease}
.pidm-float-btn:hover{background:#f8fafc;transform:translateY(-1px);box-shadow:0 6px 20px rgba(0,0,0,0.16)}
.pidm-float-btn:disabled{cursor:wait;opacity:.7}
.pidm-arrow{width:18px;height:18px;flex:none;background:${IDM_ARROW} center/contain no-repeat}
.pidm-bar{position:fixed;top:14px;right:18px;z-index:2147483646;display:none;align-items:center;gap:10px;padding:8px 14px;background:#ffffff;border:1px solid #e2e8f0;border-radius:10px;box-shadow:0 10px 28px -4px rgba(15,23,42,0.15),0 2px 6px rgba(15,23,42,0.06);font:12px -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:#0f172a;max-width:420px;animation:pidmFadeIn .15s ease-out}
@keyframes pidmFadeIn{from{opacity:0;transform:translateY(-4px)}to{opacity:1;transform:translateY(0)}}
.pidm-bar-text{display:flex;align-items:center;gap:8px;flex:1;min-width:0;font-weight:600;font-size:12px}
.pidm-bar-title{font-weight:500;color:#475569;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:170px}
.pidm-bar-size{font-weight:400;color:#64748b;font-size:11px;margin-left:auto}
.pidm-btn{min-width:76px;padding:6px 14px;border:1px solid #cbd5e1;border-radius:6px;background:#ffffff;font:600 12px -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:#334155;cursor:pointer;transition:all .12s ease}
.pidm-btn:hover{background:#f1f5f9;border-color:#94a3b8;color:#0f172a}
.pidm-btn:active{transform:translateY(1px)}
.pidm-btn:disabled{opacity:.55;cursor:wait}
.pidm-btn.primary{background:#087CE5;border-color:#087CE5;color:#ffffff;box-shadow:0 1px 3px rgba(8,124,229,0.3)}
.pidm-btn.primary:hover{background:#076bc5;border-color:#076bc5}
.pidm-link-btn{border:none;background:none;color:#087CE5;font:600 11.5px -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;cursor:pointer;padding:2px 4px}
.pidm-link-btn:hover{text-decoration:underline}
.pidm-overlay{position:fixed;inset:0;z-index:2147483647;display:none;align-items:center;justify-content:center;background:rgba(15,23,42,0.45);backdrop-filter:blur(2px)}
.pidm-window{width:410px;max-width:92vw;max-height:85vh;overflow:auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;box-shadow:0 20px 48px -8px rgba(15,23,42,0.24),0 4px 14px rgba(15,23,42,0.08);color:#0f172a}
.pidm-window.wide{width:520px}
.pidm-titlebar{display:flex;align-items:center;gap:8px;padding:10px 14px;background:#f8fafc;border-bottom:1px solid #edf2f7;color:#0f172a;font-weight:600;font-size:13px;border-top-left-radius:12px;border-top-right-radius:12px}
.pidm-titlebar .pidm-arrow{width:16px;height:16px}
.pidm-close{margin-left:auto;width:24px;height:24px;border:0;border-radius:6px;background:transparent;color:#64748b;font:700 15px/1 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;cursor:pointer;display:flex;align-items:center;justify-content:center;padding:0;transition:background .12s,color .12s}
.pidm-close:hover{background:#e2e8f0;color:#0f172a}
.pidm-body{padding:14px 16px}
.pidm-file-row{display:flex;gap:10px;align-items:center;padding:10px 12px;background:#f8fafc;border:1px solid #edf2f7;border-radius:8px;margin-bottom:12px}
.pidm-file-row .pidm-arrow{width:28px;height:28px}
.pidm-file-name{font-weight:600;font-size:13px;color:#0f172a;overflow-wrap:anywhere}
.pidm-file-src{color:#64748b;font-size:11px;overflow-wrap:anywhere;margin-top:2px}
.pidm-fields{display:grid;gap:8px}
.pidm-field{display:flex;align-items:center;gap:8px}
.pidm-field label{width:90px;color:#475569;font-weight:600;font-size:11.5px;flex:none}
.pidm-field select,.pidm-input{flex:1;padding:6px 9px;border:1px solid #cbd5e1;border-radius:6px;background:#ffffff;font:12px -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:#0f172a;min-width:0;max-width:100%;overflow:hidden;text-overflow:ellipsis;outline:none;transition:border-color .12s,box-shadow .12s}
.pidm-field select:focus,.pidm-input:focus{border-color:#087CE5;box-shadow:0 0 0 2px rgba(8,124,229,0.18)}
.pidm-note{font-size:11px;color:#64748b;margin-top:8px;line-height:1.4}
.pidm-status{margin-top:8px;font-size:11.5px;color:#16a34a;min-height:16px;line-height:1.4;overflow-wrap:anywhere}
.pidm-status.error{color:#dc2626}
.pidm-progress{width:100%;height:10px;border:0;border-radius:5px;background:#e2e8f0;overflow:hidden;margin-top:6px}
.pidm-progress>div{height:100%;background:#087CE5;border-radius:5px;transition:width .2s ease}
.pidm-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:14px}
.pidm-tabs{display:flex;flex-wrap:wrap;gap:4px;margin-bottom:10px}
.pidm-tab{padding:4px 10px;border:1px solid #cbd5e1;border-radius:6px;background:#ffffff;font:600 11.5px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#334155;cursor:pointer}
.pidm-tab.active{background:#087CE5;border-color:#087CE5;color:#fff}
.pidm-selectbar{display:flex;gap:10px;align-items:center;margin-bottom:6px}
.pidm-selectbar .pidm-count{margin-left:auto;color:#64748b;font-size:11px}
.pidm-list{max-height:270px;overflow:auto;background:#fff;border:1px solid #e2e8f0;border-radius:6px;padding:4px 0}
.pidm-item{display:flex;align-items:center;gap:8px;padding:5px 8px;cursor:pointer}
.pidm-item:hover{background:#f1f5f9}
.pidm-item input{flex:none;margin:0}
.pidm-item-label{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;color:#0f172a}
.pidm-item-type{flex:none;color:#64748b;font-size:10.5px;background:#f1f5f9;border:1px solid #e2e8f0;border-radius:4px;padding:1px 5px}
`;
document.documentElement.append(style);

const root = document.createElement('div');
root.className = 'pidm-root';
document.documentElement.append(root);

// IDM-style floating button for videos and images
const button = document.createElement('button');
button.type = 'button';
button.className = 'pidm-float-btn';
button.style.display = 'none';
button.setAttribute('aria-label', 'Download with PIDM');
const buttonLabel = document.createElement('span');
button.append(buttonLabel);
root.append(button);

// IDM-style grabber bar for direct file links
const bar = document.createElement('div');
bar.className = 'pidm-bar';
bar.style.display = 'none';
bar.innerHTML = `
  <div class="pidm-bar-text">
    <span class="pidm-arrow"></span>
    <span id="pidm-bar-label">Download file with PIDM</span>
    <span id="pidm-bar-title" style="font-weight:400;color:#333;overflow-wrap:break-word;min-width:0"></span>
    <span id="pidm-bar-size" class="pidm-bar-size"></span>
  </div>
  <button id="pidm-bar-download" type="button" class="pidm-btn primary">Download</button>
  <button id="pidm-bar-dismiss" type="button" class="pidm-btn">Dismiss</button>
`;
root.append(bar);

const barDownload = bar.querySelector('#pidm-bar-download');
const barDismiss = bar.querySelector('#pidm-bar-dismiss');
const barLabel = bar.querySelector('#pidm-bar-label');
const barTitle = bar.querySelector('#pidm-bar-title');
const barSize = bar.querySelector('#pidm-bar-size');

// IDM-style dialog (video qualities, downloads, site grabber)
const overlay = document.createElement('div');
overlay.className = 'pidm-overlay';
overlay.style.display = 'none';
overlay.innerHTML = `
  <div class="pidm-window" role="dialog" aria-modal="true">
    <div class="pidm-titlebar">
      <span class="pidm-arrow"></span>
      <span id="pidm-window-title">PIDM — Download</span>
      <button type="button" class="pidm-close" aria-label="Close">✕</button>
    </div>
    <div class="pidm-body"></div>
  </div>
`;
root.append(overlay);

const windowEl = overlay.querySelector('.pidm-window');
const titleEl = overlay.querySelector('#pidm-window-title');
const bodyEl = overlay.querySelector('.pidm-body');
const closeBtn = overlay.querySelector('.pidm-close');

let selectedElement = null;
let selectedUrl = null;
let selectedName = null;
let selectedKind = 'link';
let isMedia = false;
let feedbackTimer = null;
let barTimer = null;
let pendingUrl = null;
let pendingName = null;
let dialogToken = 0;
let pollTimer = null;
let activeJobId = null;
const contentSettings = { integrationEnabled: true, mediaHover: true, linkHover: true };
try {
  chrome.storage?.local?.get(contentSettings).then(stored => {
    if (stored && typeof stored === 'object') Object.assign(contentSettings, stored);
  }).catch(() => {});
  chrome.storage?.onChanged?.addListener((changes, area) => {
    if (area !== 'local') return;
    for (const key of ['integrationEnabled', 'mediaHover', 'linkHover']) {
      if (changes[key] && typeof changes[key].newValue === 'boolean') contentSettings[key] = changes[key].newValue;
    }
    if (contentSettings.integrationEnabled === false) {
      button.style.display = 'none';
      bar.style.display = 'none';
    }
  });
} catch {}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function candidateUrls(element) {
  const cands = [];
  if (element instanceof HTMLAnchorElement) cands.push(element.href);
  if (element instanceof HTMLMediaElement) {
    if (element.currentSrc) cands.push(element.currentSrc);
    if (element.src) cands.push(element.src);
  }
  cands.push(element.src || '');
  cands.push(element.href || '');
  const source = element.querySelector ? element.querySelector('source[src]') : null;
  if (source && source.src) cands.push(source.src);
  const poster = element.poster || (element.getAttribute ? element.getAttribute('poster') : null);
  if (poster) cands.push(poster);
  return cands;
}

// Site grabber & link detection: downloadable file types
const PAGE_EXTENSIONS = new Set(['html', 'htm', 'xhtml', 'php', 'asp', 'aspx', 'jsp', 'cgi', 'cfm', 'shtml', 'xml', 'rss', 'atom', 'json', 'js', 'css', 'map']);
const GRAB_TYPES = { image: 'Images', video: 'Videos', audio: 'Audio', documents: 'Documents', archives: 'Archives', installers: 'Installers' };
const GRAB_EXTENSIONS = {
  image: ['jpg', 'jpeg', 'png', 'gif', 'bmp', 'webp', 'svg', 'ico', 'avif', 'tif', 'tiff'],
  video: ['mp4', 'mkv', 'webm', 'mov', 'avi', 'flv', 'wmv', 'm4v', 'ts', 'm2ts', '3gp'],
  audio: ['mp3', 'wav', 'aac', 'flac', 'ogg', 'wma', 'm4a', 'opus', 'mid', 'midi'],
  documents: ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'rtf', 'odt', 'ods', 'odp', 'csv', 'epub', 'mobi'],
  archives: ['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz', 'iso', 'cab', 'torrent'],
  installers: ['exe', 'msi', 'dmg', 'pkg', 'apk', 'deb', 'rpm', 'appx', 'msix']
};
const GRAB_LIMIT = 500;
let grabberItemsCache = [];
let grabberFilter = 'all';

function extensionOf(url) {
  try {
    const name = new URL(url, document.baseURI).pathname.split('/').pop() || '';
    if (!name.includes('.')) return null;
    const ext = name.split('.').pop().toLowerCase();
    return /^[a-z0-9]{1,8}$/.test(ext) && !PAGE_EXTENSIONS.has(ext) ? ext : null;
  } catch { return null; }
}

function typeOfUrl(url) {
  const ext = extensionOf(url);
  if (!ext) return null;
  for (const [type, extensions] of Object.entries(GRAB_EXTENSIONS)) if (extensions.includes(ext)) return type;
  return null;
}

function isDownloadableLink(link) {
  if (!link) return false;
  const href = link.href || link.getAttribute?.('href') || '';
  if (!href || href.startsWith('#') || href.startsWith('javascript:')) return false;
  if (/^magnet:\?/i.test(href)) return true;
  try {
    const url = new URL(href, document.baseURI);
    if (!['http:', 'https:', 'ftp:', 'ftps:'].includes(url.protocol)) return false;
    if (link.hasAttribute && link.hasAttribute('download')) return true;
    if (typeOfUrl(url.href)) return true;
    const ext = extensionOf(url.href);
    if (ext && !PAGE_EXTENSIONS.has(ext)) return true;
  } catch {}
  return false;
}

function directUrl(element) {
  for (const candidate of candidateUrls(element)) {
    if (!candidate) continue;
    if (/^magnet:\?/i.test(candidate)) {
      let name = 'Torrent';
      try { name = new URL(candidate).searchParams.get('dn') || 'Torrent'; } catch {}
      return { url: candidate, name };
    }
    try {
      const url = new URL(candidate, document.baseURI);
      if (['http:', 'https:', 'ftp:', 'ftps:'].includes(url.protocol)) return { url: url.href, name: url.pathname.split('/').pop() || 'download' };
    } catch {}
  }
  return null;
}

function captureStreamFromResources() {
  try {
    const entries = globalThis.performance?.getEntriesByType?.('resource');
    if (!Array.isArray(entries) || !entries.length) return null;
    let fallbackVariant = null;
    let fallbackVideo = null;
    for (let i = entries.length - 1; i >= 0; i--) {
      const raw = entries[i]?.name;
      if (!raw || !/^https?:\/\//i.test(raw)) continue;
      let pathname = '';
      try { pathname = new URL(raw).pathname.toLowerCase(); } catch { continue; }
      if (/\.(?:ts|m4s|aac|vtt|srt)$/i.test(pathname)) continue;
      if (/(?:^|\/)(?:seg|chunk|frag)[_-]?\d+|_h264_\d+_|(?:^|[._-])\d{2,4}x\d{2,4}(?:[._-]|$)/i.test(pathname)) continue;
      if (/\.(m3u8|mpd)(?:$|[?;])/i.test(pathname) || /\.(m3u8|mpd)(?:$|[?#&])/i.test(raw)) {
        if (/(?:^|\/)(?:playlist|master|index|manifest)\.(?:m3u8|mpd)$/i.test(pathname)) return raw;
        if (!fallbackVariant) fallbackVariant = raw;
        continue;
      }
      if (!fallbackVideo && /\.(mp4|webm|m4v|mov)$/i.test(pathname)) {
        fallbackVideo = raw;
      }
    }
    return fallbackVariant || fallbackVideo;
  } catch {
    return null;
  }
}

function capturedMediaUrl(element) {
  return directUrl(element)?.url ?? captureStreamFromResources();
}

function directFileUrl(url) {
  try {
    const pathname = new URL(url).pathname;
    return /\.(mp4|webm|mov|m4v|mkv|avi|flv|wmv|ts|m2ts|3gp|mp3|m4a|wav|ogg|flac|aac|opus)(\?|$)/i.test(pathname);
  } catch { return false; }
}

function videoPageUrl(element) {
  const page = new URL(document.location.href);
  const youtube = page.hostname === 'youtube.com' || page.hostname.endsWith('.youtube.com');
  if (!youtube) return page.href;
  const container = element.closest('ytd-video-preview,ytd-rich-item-renderer,ytd-video-renderer,ytd-compact-video-renderer');
  const link = element.closest('a[href]') || container?.querySelector('a[href*="/watch?"],a[href*="/shorts/"]');
  for (const candidate of [link?.href, page.href]) {
    if (!candidate) continue;
    const url = new URL(candidate, page);
    if (url.hostname !== 'youtube.com' && !url.hostname.endsWith('.youtube.com')) continue;
    if ((url.pathname === '/watch' && url.searchParams.get('v')) || /^\/(shorts|embed|live)\/[^/]+/.test(url.pathname)) return url.href;
  }
  return null;
}

function positionButton() {
  if (!selectedElement?.isConnected) {
    button.style.display = 'none';
    return;
  }
  const bounds = selectedElement.getBoundingClientRect();
  if (bounds.bottom < 0 || bounds.top > innerHeight || bounds.right < 0 || bounds.left > innerWidth) {
    button.style.display = 'none';
    return;
  }
  const width = button.offsetWidth;
  const height = button.offsetHeight;
  button.style.left = `${Math.max(8, Math.min(innerWidth - width - 8, bounds.right - width - 8))}px`;
  button.style.top = `${Math.max(8, Math.min(innerHeight - height - 8, isMedia ? bounds.top + 8 : bounds.bottom + 5))}px`;
}

function showBar(url, name, size, label = 'Download file with PIDM') {
  pendingUrl = url;
  pendingName = name;
  barDownload.disabled = false;
  barDownload.textContent = 'Download';
  barDownload.className = 'pidm-btn primary';
  barDownload.style.background = '';
  barDownload.style.color = '';
  barLabel.textContent = label;
  barTitle.textContent = name || url;
  barSize.textContent = size ? `• ${formatBytes(size)}` : '';
  bar.style.display = 'flex';
  clearTimeout(barTimer);
  barTimer = setTimeout(() => { bar.style.display = 'none'; pendingUrl = null; pendingName = null; }, 12000);
}

function formatBytes(value) {
  if (!Number.isFinite(value) || value < 0) return '';
  if (value === 0) return '0 B';
  const unit = Math.min(4, Math.max(0, Math.floor(Math.log(value) / Math.log(1024))));
  return (value / Math.pow(1024, unit)).toFixed(unit ? 1 : 0) + ' ' + ['B', 'KB', 'MB', 'GB', 'TB'][unit];
}

function setTitle(text) {
  titleEl.textContent = text;
  windowEl.classList.toggle('wide', text.includes('this site'));
}

function showDialog() {
  clearTimeout(pollTimer);
  activeJobId = null;
  bodyEl.replaceChildren();
  overlay.style.display = 'flex';
}

function hideDialog() {
  dialogToken++;
  clearTimeout(pollTimer);
  overlay.style.display = 'none';
}

function setStatus(text, error = false) {
  const status = bodyEl.querySelector('.pidm-status');
  if (!status) return;
  status.textContent = text;
  status.classList.toggle('error', error);
}

function fileRow(name, source) {
  const row = el('div', 'pidm-file-row');
  const arrow = el('span', 'pidm-arrow');
  const info = el('div');
  info.style.cssText = 'min-width:0;flex:1';
  const title = el('div', 'pidm-file-name', name);
  const src = el('div', 'pidm-file-src', source);
  info.append(title, src);
  row.append(arrow, info);
  return row;
}

function actionRow() {
  const actions = el('div', 'pidm-actions');
  const cancel = el('button', 'pidm-btn', 'Cancel');
  cancel.type = 'button';
  cancel.addEventListener('click', hideDialog);
  actions.append(cancel);
  return { actions, cancel };
}

async function postJob(request) {
  return chrome.runtime.sendMessage({ type: 'download-url', ...request, userAgent: navigator.userAgent });
}

async function pollJob(id) {
  if (activeJobId !== id) return;
  let response;
  try {
    response = await chrome.runtime.sendMessage({ type: 'job-status', id });
  } catch (error) {
    setStatus(`Could not reach PIDM: ${error.message}`, true);
    return;
  }
  if (activeJobId !== id) return;
  const job = response?.job;
  if (!job) {
    setStatus('Added to PIDM. Open the desktop app to see progress.');
    return;
  }
  updateProgress(job);
  if (['downloading', 'queued'].includes(job.status)) {
    pollTimer = setTimeout(() => void pollJob(id), 1000);
  }
}

function updateProgress(job) {
  const barEl = bodyEl.querySelector('.pidm-progress > div');
  const percent = job.total ? Math.max(0, Math.min(100, Math.round((job.received / job.total) * 100))) : null;
  if (barEl) barEl.style.width = `${percent ?? 0}%`;
  const size = job.total ? `${formatBytes(job.received)} / ${formatBytes(job.total)}` : formatBytes(job.received) || 'starting';
  if (job.status === 'downloading') setStatus(`Downloading… ${percent === null ? '' : percent + '% • '}${size}`);
  else if (job.status === 'queued') setStatus('Queued. PIDM will start this download shortly.');
  else if (job.status === 'completed') setStatus(`Download complete. Saved as ${job.name}`);
  else if (job.status === 'failed') setStatus(`Failed: ${job.error || 'unknown error'}`, true);
  else setStatus(`Paused: ${job.name}`);
}

function openAppButton() {
  const open = el('button', 'pidm-btn', 'Open PIDM');
  open.type = 'button';
  open.addEventListener('click', () => {
    Promise.resolve(chrome.runtime?.sendMessage?.({ type: 'open-manager' }))
      .then(res => { if (!res?.ok) throw new Error('offline'); })
      .catch(() => { try { window.open('http://127.0.0.1:17341/', '_blank', 'noopener,noreferrer'); } catch {} });
  });
  return open;
}

async function startDownload(request) {
  const actions = el('div', 'pidm-actions');
  const close = el('button', 'pidm-btn', 'Close');
  close.type = 'button';
  close.addEventListener('click', hideDialog);
  actions.append(openAppButton(), close);
  const progressWrap = el('div', 'pidm-progress');
  const progressFill = el('div');
  progressWrap.append(progressFill);
  bodyEl.replaceChildren(
    fileRow(request.name || 'Download', request.url),
    progressWrap,
    el('div', 'pidm-status', 'Starting download…'),
    actions
  );
  const result = await postJob(request);
  if (result?.ok) {
    activeJobId = result.id;
    if (activeJobId) void pollJob(activeJobId);
    else setStatus('Added to PIDM. Open the desktop app to see progress.');
  } else {
    setStatus(result?.error || 'Could not add the download', true);
  }
}

function openConfirm({ name, url, size }) {
  dialogToken++;
  setTitle('Download this file?');
  showDialog();
  const nameInput = el('input', 'pidm-input');
  nameInput.type = 'text';
  nameInput.value = name || 'download';
  const fields = el('div', 'pidm-fields');
  const nameField = el('div', 'pidm-field');
  nameField.append(el('label', '', 'File name:'), nameInput);
  fields.append(nameField);
  const actions = actionRow();
  const start = el('button', 'pidm-btn primary', 'Download');
  start.type = 'button';
  start.addEventListener('click', () => {
    const chosen = nameInput.value.trim();
    if (!chosen) return;
    start.disabled = true;
    void startDownload({ url, name: chosen, mode: 'auto', referer: location.href });
  });
  const later = el('button', 'pidm-btn', 'Later');
  later.type = 'button';
  later.addEventListener('click', () => {
    const chosen = nameInput.value.trim();
    if (!chosen) return;
    start.disabled = true;
    later.disabled = true;
    void startDownload({ url, name: chosen, mode: 'auto', referer: location.href, paused: true });
  });
  actions.cancel.textContent = 'Cancel';
  actions.actions.replaceChildren(start, later, actions.cancel);
  bodyEl.replaceChildren(
    fileRow(name || 'Download', size ? `${formatBytes(size)} • ${url}` : url),
    fields,
    el('p', 'pidm-note', 'The file will be saved to the PIDM download folder on this computer.'),
    el('div', 'pidm-status', ''),
    actions.actions
  );
}

function collectEmbedIframes() {
  try {
    const frames = [...(document.querySelectorAll?.('iframe') || [])];
    const candidates = [];
    const seen = new Set();
    for (const frame of frames) {
      const raw = frame.src || frame.getAttribute?.('src') || frame.getAttribute?.('data-src') || '';
      if (!raw || /^(?:about:|javascript:|data:)/i.test(raw)) continue;
      let resolved;
      try { resolved = new URL(raw, document.baseURI); } catch { continue; }
      if (!['http:', 'https:'].includes(resolved.protocol)) continue;
      const lower = resolved.href.toLowerCase();
      if (/(?:doubleclick|googlesyndication|googletagmanager|googleadservices|recaptcha|hcaptcha|turnstile|facebook\.com\/plugins|platform\.twitter|analytics)/i.test(lower)) continue;
      if (seen.has(resolved.href)) continue;
      seen.add(resolved.href);
      let score = 0;
      if (/\/(?:e|embed|player|play|v)\//i.test(resolved.pathname) || /(?:player|embed|stream|voe|dood|lulu|sb|vid|filemoon|wish|jk)/i.test(resolved.hostname)) score += 3;
      const rect = frame.getBoundingClientRect?.();
      if (rect && rect.width >= 200 && rect.height >= 120) score += 2;
      candidates.push({ url: resolved.href, score });
    }
    return candidates.sort((a, b) => b.score - a.score).map(c => c.url);
  } catch {
    return [];
  }
}

function cleanVideoFilename(title, fallbackExt = 'mp4') {
  const base = String(title || 'video')
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120) || 'video';
  return /\.[a-z0-9]{2,5}$/i.test(base) ? base : `${base}.${fallbackExt}`;
}

function createStreamField(detectedStreams, activeMediaUrl, pageUrl) {
  const streamField = el('div', 'pidm-field');
  const streamSelect = createSelect(detectedStreams.map(s => ({
    value: s.url,
    label: `${s.label}${s.size ? ' (' + formatBytes(s.size) + ')' : ''}${s.host ? ' [' + s.host + ']' : ''} — ${decodeName(s.url)}`
  })), true);
  streamSelect.value = activeMediaUrl || detectedStreams[0].url;
  streamSelect.addEventListener('change', () => {
    const chosen = detectedStreams.find(s => s.url === streamSelect.value);
    void openDialog(
      pageUrl,
      chosen?.url || streamSelect.value,
      chosen?.referer || null,
      true,
      chosen?.origin || null,
      chosen?.kind || null,
      chosen?.ext || null
    );
  });
  streamField.append(el('label', '', 'Detected stream:'), streamSelect);
  return streamField;
}

async function openDialog(url, mediaUrl, streamReferer = null, explicitStream = false, streamOrigin = null, streamKind = null, streamExt = null) {
  const token = ++dialogToken;
  setTitle('PIDM — Download video');
  showDialog();
  bodyEl.replaceChildren(
    fileRow('Reading available qualities…', url),
    el('div', 'pidm-status', 'Finding available qualities…')
  );
  const loadingActions = el('div', 'pidm-actions');
  const cancel = el('button', 'pidm-btn', 'Cancel');
  cancel.type = 'button';
  cancel.addEventListener('click', hideDialog);
  loadingActions.append(cancel);
  bodyEl.append(loadingActions);

  let activeMediaUrl = mediaUrl || null;
  let activeReferer = streamReferer || null;
  let activeOrigin = streamOrigin || null;
  let activeKind = streamKind || null;
  let activeExt = streamExt || null;

  let result;
  try {
    result = await chrome.runtime.sendMessage({
      type: 'video-formats',
      url,
      mediaUrl: activeMediaUrl,
      referer: activeReferer || undefined,
      origin: activeOrigin || undefined,
      explicitStream: explicitStream || undefined,
      userAgent: navigator.userAgent
    });
  } catch (error) {
    if (token !== dialogToken) return;
    const actions = actionRow().actions;
    bodyEl.replaceChildren(
      fileRow('Could not reach PIDM', url),
      el('div', 'pidm-status', `Could not reach PIDM: ${error.message}. Open the desktop app and try again.`),
      actions
    );
    setStatus(`Could not reach PIDM: ${error.message}. Open the desktop app and try again.`, true);
    return;
  }
  if (token !== dialogToken) return;
  const detectedStreams = Array.isArray(result?.streams) ? result.streams : [];
  if (result?.resolvedMediaUrl) activeMediaUrl = result.resolvedMediaUrl;
  if (result?.resolvedReferer) activeReferer = result.resolvedReferer;
  if (result?.resolvedOrigin) activeOrigin = result.resolvedOrigin;
  const matchedStream = detectedStreams.find(s => s.url === activeMediaUrl) || (detectedStreams.length === 1 ? detectedStreams[0] : null);
  if (matchedStream) {
    activeKind = activeKind || matchedStream.kind || null;
    activeExt = activeExt || matchedStream.ext || null;
    activeOrigin = activeOrigin || matchedStream.origin || null;
    activeReferer = activeReferer || matchedStream.referer || null;
  }

  const isDirectVideoFile = Boolean(
    activeMediaUrl && (
      activeKind === 'video' ||
      /\.(?:mp4|webm|m4v|mov|mkv|flv)(?:$|[?#])/i.test(activeMediaUrl)
    )
  );

  if (!result?.ok) {
    const actions = actionRow().actions;
    const best = el('button', 'pidm-btn primary', isDirectVideoFile ? 'Download video file' : 'Download (Best available)');
    best.type = 'button';
    best.addEventListener('click', () => {
      best.disabled = true;
      void startDownload({
        url: isDirectVideoFile ? activeMediaUrl : url,
        mediaUrl: isDirectVideoFile ? undefined : activeMediaUrl,
        referer: activeReferer || url,
        origin: activeOrigin || undefined,
        name: isDirectVideoFile ? cleanVideoFilename(document.title, activeExt || 'mp4') : (document.title || 'video'),
        mode: isDirectVideoFile ? 'auto' : 'video',
        quality: 'best',
        segments: isDirectVideoFile ? 8 : 4
      });
    });
    const retry = el('button', 'pidm-btn', 'Retry');
    retry.type = 'button';
    retry.addEventListener('click', () => { void openDialog(url, activeMediaUrl, activeReferer, explicitStream, activeOrigin, activeKind, activeExt); });
    actions.prepend(best, retry);
    const extraFields = [];
    if (detectedStreams.length >= 1) {
      const wrap = el('div', 'pidm-fields');
      wrap.append(createStreamField(detectedStreams, activeMediaUrl, url));
      extraFields.push(wrap);
    }
    bodyEl.replaceChildren(
      fileRow('Could not read qualities', url),
      ...extraFields,
      el('div', 'pidm-status', `Could not read qualities: ${result?.error || 'unknown error'}.`),
      actions
    );
    setStatus(`Could not read qualities: ${result?.error || 'unknown error'}. You can retry or try Best available.`, true);
    return;
  }
  const qualities = Array.isArray(result.qualities) && result.qualities.length ? result.qualities : [{ value: 'best', label: 'Best available' }];
  const fields = el('div', 'pidm-fields');
  if (detectedStreams.length > 1) {
    fields.append(createStreamField(detectedStreams, activeMediaUrl, url));
  }
  const qualityField = el('div', 'pidm-field');
  const qualitySelect = createSelect(qualities, result.mergingAvailable);
  qualityField.append(el('label', '', 'Video quality:'), qualitySelect);
  const connections = el('div', 'pidm-field');
  const connectionSelect = createSelect(Array.from({ length: 8 }, (_, index) => ({ value: index + 1, label: String(index + 1) })), true);
  connectionSelect.value = result.directFile ? '8' : '4';
  connections.append(el('label', '', 'Connections:'), connectionSelect);
  fields.append(qualityField, connections);
  const note = el('p', 'pidm-note', result.directFile
    ? 'Direct video file detected. PIDM will download it at full multi-connection speed.'
    : (result.mergingAvailable
      ? 'Select a resolution. Audio is merged automatically when the source provides separate streams.'
      : 'Only combined streams are available until video components are installed in the desktop app.'));
  const actions = actionRow();
  const start = el('button', 'pidm-btn primary', 'Start Download');
  start.type = 'button';
  start.addEventListener('click', () => {
    start.disabled = true;
    const pickedBest = qualitySelect.value === 'best';
    const directMode = isDirectVideoFile && pickedBest;
    void startDownload({
      url: directMode ? activeMediaUrl : url,
      mediaUrl: directMode ? undefined : activeMediaUrl,
      referer: activeReferer || undefined,
      origin: activeOrigin || undefined,
      name: directMode ? cleanVideoFilename(result.title || document.title, activeExt || 'mp4') : result.title,
      mode: directMode ? 'auto' : 'video',
      quality: pickedBest ? 'best' : Number(qualitySelect.value),
      segments: Number(connectionSelect.value)
    });
  });
  actions.actions.prepend(start);
  bodyEl.replaceChildren(
    fileRow(result.title || 'Download', url),
    fields,
    note,
    el('div', 'pidm-status', 'Ready to download.'),
    actions.actions
  );
}

function createSelect(options, enabled) {
  const select = el('select');
  for (const choice of options) {
    const option = el('option', '', choice.label);
    option.value = String(choice.value);
    option.title = choice.note || '';
    option.disabled = choice.value !== 'best' && enabled === false;
    select.append(option);
  }
  select.value = String(options[0].value);
  return select;
}

// Site grabber: everything downloadable on the page, IDM-style
function isDirectHttp(url) {
  if (/^magnet:\?/i.test(url || '')) return true;
  try { const parsed = new URL(url, document.baseURI); return ['http:', 'https:', 'ftp:', 'ftps:'].includes(parsed.protocol); } catch { return false; }
}

function decodeName(url) {
  try {
    const name = new URL(url, document.baseURI).pathname.split('/').pop() || '';
    return decodeURIComponent(name) || name;
  } catch { return url; }
}

function grabberItems() {
  const seen = new Set();
  const items = [];
  const push = (url, type, label) => {
    if (!url || !isDirectHttp(url)) return;
    let absolute;
    try { absolute = new URL(url, document.baseURI).href; } catch { return; }
    if (seen.has(absolute)) return;
    seen.add(absolute);
    items.push({ url: absolute, type: type || typeOfUrl(absolute) || 'documents', label: (label || decodeName(absolute)).slice(0, 200) });
  };
  for (const image of document.querySelectorAll('img')) push(image.currentSrc || image.src, 'image', image.alt || decodeName(image.currentSrc || image.src));
  for (const media of document.querySelectorAll('video,audio')) push(media.currentSrc || media.src, media.tagName.toLowerCase(), decodeName(media.currentSrc || media.src));
  for (const link of document.querySelectorAll('a[href]')) {
    const href = link.href || '';
    if (/^magnet:\?/i.test(href)) {
      let dn = 'Torrent';
      try { dn = new URL(href).searchParams.get('dn') || 'Torrent'; } catch {}
      push(href, 'archives', (link.textContent || '').trim() || dn);
      continue;
    }
    if (!/^(?:https?|ftps?):/i.test(href)) continue;
    const type = typeOfUrl(href);
    if (type) push(href, type, (link.textContent || '').trim() || decodeName(href));
  }
  return items.slice(0, GRAB_LIMIT);
}

function renderGrabber() {
  if (overlay.style.display === 'none') return;
  const items = grabberItemsCache.filter(item => grabberFilter === 'all' || item.type === grabberFilter);
  const tabs = el('div', 'pidm-tabs');
  for (const [type, label] of [['all', 'All'], ...Object.entries(GRAB_TYPES)]) {
    const count = type === 'all' ? grabberItemsCache.length : grabberItemsCache.filter(item => item.type === type).length;
    const tab = el('button', 'pidm-tab', `${label} (${count})`);
    tab.type = 'button';
    tab.classList.toggle('active', grabberFilter === type);
    tab.addEventListener('click', () => { grabberFilter = type; renderGrabber(); });
    tabs.append(tab);
  }
  const selectBar = el('div', 'pidm-selectbar');
  const selectAll = el('button', 'pidm-link-btn', 'Select all');
  const selectNone = el('button', 'pidm-link-btn', 'Select none');
  const count = el('span', 'pidm-count', `${items.length} shown`);
  selectBar.append(selectAll, selectNone, count);
  const list = el('div', 'pidm-list');
  for (const item of items) {
    const row = el('label', 'pidm-item');
    const box = el('input');
    box.type = 'checkbox';
    box.checked = true;
    box.dataset.url = item.url;
    box.dataset.name = decodeName(item.url);
    row.append(box, el('span', 'pidm-item-label', item.label), el('span', 'pidm-item-type', GRAB_TYPES[item.type] || 'File'));
    list.append(row);
  }
  selectAll.addEventListener('click', () => list.querySelectorAll('input').forEach(box => { box.checked = true; }));
  selectNone.addEventListener('click', () => list.querySelectorAll('input').forEach(box => { box.checked = false; }));
  const note = el('p', 'pidm-note', items.length
    ? `Found ${grabberItemsCache.length} downloadable items${grabberItemsCache.length >= GRAB_LIMIT ? ' (showing the first ' + GRAB_LIMIT + ')' : ''}. Pick what to download.`
    : 'No direct file links found on this page. Hover a file link or image and use the PIDM button instead.');
  const actions = actionRow();
  const start = el('button', 'pidm-btn primary', 'Download selected');
  start.type = 'button';
  start.addEventListener('click', () => { void startGrab(start, list); });
  actions.actions.prepend(start);
  bodyEl.replaceChildren(
    tabs,
    selectBar,
    list,
    note,
    el('div', 'pidm-status', ''),
    actions.actions
  );
}

async function startGrab(button, list) {
  const selected = [...list.querySelectorAll('input:checked')].map(box => ({ url: box.dataset.url, name: box.dataset.name, referer: location.href }));
  if (!selected.length) {
    setStatus('Select at least one item first.', true);
    return;
  }
  button.disabled = true;
  button.textContent = 'Adding…';
  let result;
  try {
    result = await chrome.runtime.sendMessage({ type: 'download-batch', items: selected });
  } catch (error) {
    setStatus(`Could not reach PIDM: ${error.message}`, true);
    button.disabled = false;
    button.textContent = 'Download selected';
    return;
  }
  if (result?.ok) {
    setStatus(`Added ${result.ids?.length ?? selected.length} downloads to PIDM.`);
    button.textContent = '✓ Added';
  } else {
    setStatus(result?.error || 'Could not add the downloads', true);
    button.disabled = false;
    button.textContent = 'Download selected';
  }
}

function looksLikeVideoPage() {
  try {
    const page = new URL(location.href);
    const host = page.hostname;
    if (host === 'youtu.be' || host === 'youtube.com' || host.endsWith('.youtube.com')) return /^\/(watch|shorts|live|embed)(\/|$)/.test(page.pathname);
    if (host === 'noodlemagazine.com' || host.endsWith('.noodlemagazine.com')) return page.pathname.startsWith('/watch/');
  } catch {}
  const video = document.querySelector('video');
  if (video && video.currentSrc && !directFileUrl(video.currentSrc)) return true;
  return collectEmbedIframes().length > 0;
}

function showGrabber() {
  dialogToken++;
  setTitle('PIDM — Download from this site');
  showDialog();
  grabberItemsCache = grabberItems();
  grabberFilter = 'all';
  renderGrabber();
}

closeBtn.addEventListener('click', hideDialog);
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && overlay.style.display !== 'none') hideDialog();
});

async function handleRuntimeMessage(message) {
  if (window !== window.top) return;
  if (message?.type === 'open-video-dialog' && message.url) {
    await openDialog(
      message.url,
      message.mediaUrl || captureStreamFromResources(),
      message.referer || null,
      Boolean(message.explicitStream),
      message.origin || null
    );
    return;
  }
  if (message?.type === 'pidm-open') {
    let streams = [];
    try {
      const resp = await chrome.runtime.sendMessage({ type: 'get-tab-media' });
      if (Array.isArray(resp?.streams)) streams = resp.streams;
    } catch {}
    const topStream = streams[0] || null;
    if (topStream) {
      await openDialog(
        message.url || location.href,
        topStream.url,
        topStream.referer || null,
        false,
        topStream.origin || null,
        topStream.kind || null,
        topStream.ext || null
      );
      return;
    }
    const video = document.querySelector('video');
    const hasTopVideo = Boolean(video && video.currentSrc && !directFileUrl(video.currentSrc));
    const embedUrls = !hasTopVideo ? collectEmbedIframes() : [];
    if (looksLikeVideoPage()) {
      const targetUrl = embedUrls[0] || message.url || location.href;
      const ref = embedUrls[0] ? location.href : null;
      await openDialog(targetUrl, captureStreamFromResources(), ref, false, embedUrls[0] ? (location.origin || null) : null);
    } else {
      showGrabber();
    }
    return;
  }
  if (message?.type === 'pidm-confirm-download' && message.url) {
    openConfirm({ name: message.name || decodeName(message.url), url: message.url, size: message.size });
    return;
  }
  if (message?.type === 'pidm-grab-all') {
    showGrabber();
  }
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.type === 'pidm-confirm-download') {
    if (window !== window.top) return;
    handleRuntimeMessage(message).then(() => respond({ shown: true }), () => respond({ shown: false }));
    return true;
  }
  return handleRuntimeMessage(message);
});

barDismiss.addEventListener('click', () => {
  bar.style.display = 'none';
  pendingUrl = null;
  pendingName = null;
});
barDownload.addEventListener('click', () => {
  const url = pendingUrl;
  if (!url) return;
  const name = decodeName(pendingName || url);
  bar.style.display = 'none';
  pendingUrl = null;
  pendingName = null;
  openConfirm({ name, url });
});

document.addEventListener('pointerover', event => {
  if (contentSettings.integrationEnabled === false) {
    button.style.display = 'none';
    return;
  }
  if (button.contains(event.target) || bar.contains(event.target) || overlay.contains(event.target)) return;
  clearTimeout(feedbackTimer);
  const target = event.target instanceof Element ? event.target : null;
  const media = contentSettings.mediaHover !== false ? (target?.closest('video,audio') || [...document.querySelectorAll('video,audio')].find(candidate => {
    const bounds = candidate.getBoundingClientRect();
    return bounds.width > 0 && bounds.height > 0 && event.clientX >= bounds.left && event.clientX <= bounds.right && event.clientY >= bounds.top && event.clientY <= bounds.bottom;
  })) : null;
  const image = !media && contentSettings.mediaHover !== false ? (target instanceof HTMLImageElement ? target : target?.closest('img')) : null;
  const rawLink = !media && !image && contentSettings.linkHover !== false ? target?.closest('a[href]') : null;
  const link = isDownloadableLink(rawLink) ? rawLink : null;
  if (!media && !image && !link) {
    button.style.display = 'none';
    selectedElement = null;
    return;
  }
  selectedElement = media || image || link;
  if (media) {
    selectedKind = media.tagName.toLowerCase();
    const direct = directUrl(media);
    if (direct && (selectedKind === 'audio' || directFileUrl(direct.url))) {
      isMedia = false;
      button.style.display = 'none';
      showBar(direct.url, direct.name, null, selectedKind === 'audio' ? 'Download this audio' : 'Download this video file');
      return;
    }
    isMedia = true;
    selectedUrl = videoPageUrl(media);
    selectedName = direct ? direct.name : (media.currentSrc ? new URL(media.currentSrc, document.baseURI).pathname.split('/').pop() || 'video' : 'video');
  } else if (image) {
    selectedKind = 'image';
    isMedia = true;
    const src = image.currentSrc || image.src || '';
    const direct = isDirectHttp(src) ? { url: new URL(src, document.baseURI).href, name: decodeName(src) } : null;
    selectedUrl = direct ? direct.url : null;
    selectedName = direct ? direct.name : (image.alt || 'image');
  } else {
    selectedKind = 'link';
    isMedia = false;
    const direct = directUrl(link);
    selectedUrl = direct ? direct.url : null;
    selectedName = direct ? direct.name : null;
  }
  if (!selectedUrl) {
    button.style.display = 'none';
    selectedElement = null;
    return;
  }
  if (!isMedia && selectedUrl) {
    showBar(selectedUrl, selectedName, null);
    button.style.display = 'none';
  } else {
    buttonLabel.textContent = selectedKind === 'image' ? 'Download this image' : 'Download this video';
    button.style.background = '';
    button.style.color = '';
    button.style.display = 'flex';
    positionButton();
  }
}, true);

button.addEventListener('click', async event => {
  event.preventDefault();
  event.stopPropagation();
  if (selectedKind === 'image') {
    if (!selectedUrl) {
      buttonLabel.textContent = 'No downloadable image';
      return;
    }
    const name = decodeName(selectedName || selectedUrl);
    button.style.display = 'none';
    clearTimeout(feedbackTimer);
    feedbackTimer = setTimeout(() => { if (selectedElement?.isConnected) { buttonLabel.textContent = 'Download this image'; positionButton(); } }, 2500);
    openConfirm({ name, url: selectedUrl });
    return;
  }
  selectedUrl = videoPageUrl(selectedElement);
  if (!selectedUrl) {
    buttonLabel.textContent = 'Open this video first';
    return;
  }
  const mediaUrl = capturedMediaUrl(selectedElement);
  await openDialog(selectedUrl, mediaUrl);
});

document.addEventListener('scroll', positionButton, true);
window.addEventListener('resize', positionButton);
}
