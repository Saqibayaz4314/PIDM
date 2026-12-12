import { connect, api } from './connection.js';

const connPill = document.querySelector('#conn-pill');
const connText = document.querySelector('#conn-text');
const statSpeed = document.querySelector('#stat-speed');
const statActive = document.querySelector('#stat-active');
const statQueued = document.querySelector('#stat-queued');
const totalCount = document.querySelector('#total-count');
const jobsContainer = document.querySelector('#popup-jobs');
const emptyState = document.querySelector('#popup-empty');
const mediaSection = document.querySelector('#page-media-section');
const mediaCount = document.querySelector('#media-count');
const mediaContainer = document.querySelector('#popup-media');
const btnScanPage = document.querySelector('#btn-scan-page');
const btnOpenManager = document.querySelector('#btn-open-manager');
const btnReconnect = document.querySelector('#btn-reconnect');
const btnOpenSettings = document.querySelector('#btn-open-settings');

let lastMediaKey = '';

function cleanTitle(raw, fallbackExt = 'mp4') {
  const base = String(raw || 'video')
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120) || 'video';
  return /\.[a-z0-9]{2,5}$/i.test(base) ? base : `${base}.${fallbackExt}`;
}

function renderTabMedia(streams, activeTab) {
  if (!Array.isArray(streams) || !streams.length || !activeTab) {
    mediaSection.hidden = true;
    mediaContainer.replaceChildren();
    lastMediaKey = '';
    return;
  }
  const key = `${activeTab.id}|${streams.map(s => `${s.url}:${s.size || ''}`).join('|')}`;
  if (key === lastMediaKey) return;
  lastMediaKey = key;

  mediaSection.hidden = false;
  mediaCount.textContent = `${streams.length} ${streams.length === 1 ? 'stream' : 'streams'}`;
  const cards = streams.slice(0, 5).map(stream => {
    const card = document.createElement('div');
    card.className = 'popup-job';

    const top = document.createElement('div');
    top.className = 'popup-job-top';

    const icon = document.createElement('div');
    icon.className = 'popup-job-icon';
    icon.innerHTML = '<svg class="icon"><use href="icons.svg#film"/></svg>';

    const info = document.createElement('div');
    info.className = 'popup-job-info';

    const name = document.createElement('div');
    name.className = 'popup-job-name';
    name.textContent = stream.label + (stream.host ? ` · ${stream.host}` : '');
    name.title = stream.url;

    const sub = document.createElement('div');
    sub.className = 'popup-job-sub';
    let pathLabel = '';
    try { pathLabel = new URL(stream.url).pathname.split('/').pop() || ''; } catch {}
    sub.textContent = [stream.size ? formatBytes(stream.size) : null, pathLabel || stream.url].filter(Boolean).join(' · ');

    info.append(name, sub);

    const actions = document.createElement('div');
    actions.className = 'popup-job-actions';

    const qualBtn = document.createElement('button');
    qualBtn.type = 'button';
    qualBtn.className = 'popup-job-btn';
    qualBtn.title = 'Open quality dialog in page';
    qualBtn.innerHTML = '<svg class="icon"><use href="icons.svg#gear"/></svg>';
    qualBtn.addEventListener('click', async () => {
      qualBtn.disabled = true;
      try {
        await chrome.runtime.sendMessage({
          type: 'open-tab-video',
          tabId: activeTab.id,
          url: activeTab.url,
          mediaUrl: stream.url,
          referer: stream.referer,
          origin: stream.origin,
          explicitStream: true
        });
        window.close();
      } catch {
        qualBtn.disabled = false;
      }
    });

    const dlBtn = document.createElement('button');
    dlBtn.type = 'button';
    dlBtn.className = 'popup-job-btn popup-media-dl';
    dlBtn.title = 'Download stream with PIDM';
    dlBtn.innerHTML = '<svg class="icon"><use href="icons.svg#download"/></svg><span>Get</span>';
    dlBtn.addEventListener('click', async () => {
      dlBtn.disabled = true;
      const isDirectVideo = stream.kind === 'video' || /\.(?:mp4|webm|m4v|mov|mkv|flv)(?:$|[?#])/i.test(stream.url);
      try {
        const resp = await chrome.runtime.sendMessage({
          type: 'download-url',
          url: isDirectVideo ? stream.url : (activeTab.url || stream.url),
          mediaUrl: isDirectVideo ? undefined : stream.url,
          referer: stream.referer || activeTab.url,
          origin: stream.origin,
          userAgent: navigator.userAgent,
          name: isDirectVideo ? cleanTitle(activeTab.title, stream.ext || 'mp4') : (activeTab.title || 'video'),
          mode: isDirectVideo ? 'auto' : 'video',
          quality: 'best',
          segments: isDirectVideo ? 8 : 4
        });
        dlBtn.textContent = resp?.ok ? '✓' : '!';
        await refresh();
      } catch {
        dlBtn.disabled = false;
      }
    });

    actions.append(qualBtn, dlBtn);
    top.append(icon, info, actions);
    card.append(top);
    return card;
  });
  mediaContainer.replaceChildren(...cards);
}

function formatBytes(value) {
  if (!Number.isFinite(value) || value <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let size = value;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit++;
  }
  return `${size >= 100 ? Math.round(size) : size.toFixed(1)} ${units[unit]}`;
}

const CATEGORY_ICONS = {
  videos: 'film',
  music: 'music',
  images: 'image',
  archives: 'archive',
  documents: 'file',
  programs: 'package',
  other: 'file'
};

function getCategoryIcon(job) {
  const cat = job.category || '';
  if (CATEGORY_ICONS[cat]) return CATEGORY_ICONS[cat];
  const ext = (job.name || '').split('.').pop().toLowerCase();
  if (['mp4', 'mkv', 'mov', 'webm', 'avi', 'flv'].includes(ext)) return 'film';
  if (['mp3', 'wav', 'aac', 'flac', 'ogg', 'm4a'].includes(ext)) return 'music';
  if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg'].includes(ext)) return 'image';
  if (['zip', 'rar', '7z', 'tar', 'gz', 'bz2'].includes(ext)) return 'archive';
  if (['pdf', 'doc', 'docx', 'txt', 'xls', 'xlsx'].includes(ext)) return 'file';
  if (['exe', 'msi', 'dmg', 'pkg', 'apk'].includes(ext)) return 'package';
  return 'file';
}

function renderJobs(jobs) {
  if (!Array.isArray(jobs) || !jobs.length) {
    emptyState.hidden = false;
    jobsContainer.replaceChildren(emptyState);
    return;
  }
  emptyState.hidden = true;

  // Show up to 6 most recent or active jobs
  const recent = jobs.slice(0, 6);
  const elements = recent.map(job => {
    const card = document.createElement('div');
    card.className = 'popup-job';
    card.dataset.status = job.status || 'queued';

    const top = document.createElement('div');
    top.className = 'popup-job-top';

    const icon = document.createElement('div');
    icon.className = 'popup-job-icon';
    icon.innerHTML = `<svg class="icon"><use href="icons.svg#${getCategoryIcon(job)}"/></svg>`;

    const info = document.createElement('div');
    info.className = 'popup-job-info';

    const name = document.createElement('div');
    name.className = 'popup-job-name';
    name.textContent = job.name || 'Untitled';
    name.title = job.name || '';

    const sub = document.createElement('div');
    sub.className = 'popup-job-sub';

    const percent = job.total > 0 ? Math.round(((job.received || 0) / job.total) * 100) : (job.status === 'completed' ? 100 : 0);
    let statusText = '';
    if (job.status === 'downloading') {
      const spd = job.speed > 0 ? ` · ${formatBytes(job.speed)}/s` : '';
      statusText = `${percent}%${spd}`;
    } else if (job.status === 'completed') {
      statusText = `Done · ${formatBytes(job.total || job.received)}`;
    } else if (job.status === 'paused') {
      statusText = `Paused · ${percent}%`;
    } else if (job.status === 'queued') {
      statusText = 'Queued';
    } else if (job.status === 'failed') {
      statusText = `Failed · ${job.error || 'Error'}`;
    }

    sub.textContent = statusText;
    info.append(name, sub);

    const actions = document.createElement('div');
    actions.className = 'popup-job-actions';

    if (job.status === 'downloading' || job.status === 'queued') {
      const pauseBtn = document.createElement('button');
      pauseBtn.type = 'button';
      pauseBtn.className = 'popup-job-btn';
      pauseBtn.title = 'Pause';
      pauseBtn.innerHTML = '<svg class="icon"><use href="icons.svg#pause"/></svg>';
      pauseBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        pauseBtn.disabled = true;
        try { await api(`jobs/${job.id}/pause`, {}); await refresh(); } catch {}
      });
      actions.append(pauseBtn);
    } else if (job.status === 'paused' || job.status === 'failed') {
      const resumeBtn = document.createElement('button');
      resumeBtn.type = 'button';
      resumeBtn.className = 'popup-job-btn';
      resumeBtn.title = 'Resume';
      resumeBtn.innerHTML = '<svg class="icon"><use href="icons.svg#play"/></svg>';
      resumeBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        resumeBtn.disabled = true;
        try { await api(`jobs/${job.id}/resume`, {}); await refresh(); } catch {}
      });
      actions.append(resumeBtn);
    }

    top.append(icon, info, actions);

    const bar = document.createElement('div');
    bar.className = 'popup-job-bar';
    const fill = document.createElement('div');
    fill.className = 'popup-job-fill';
    fill.style.width = `${Math.min(100, Math.max(0, percent))}%`;
    bar.append(fill);

    card.append(top, bar);
    return card;
  });

  jobsContainer.replaceChildren(...elements);
}

let isRefreshing = false;
async function refresh() {
  if (isRefreshing) return;
  isRefreshing = true;
  try {
    try {
      const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
      if (activeTab?.id !== undefined) {
        const mediaResp = await chrome.runtime.sendMessage({ type: 'get-tab-media', tabId: activeTab.id }).catch(() => null);
        renderTabMedia(mediaResp?.streams, activeTab);
      }
    } catch {}

    const stats = await api('stats');
    const jobs = await api('jobs');

    connPill.className = 'popup-status-pill online';
    connText.textContent = 'Connected';
    btnReconnect.hidden = true;

    statSpeed.textContent = formatBytes(stats.speed) + '/s';
    statActive.textContent = String(stats.totals.downloading || 0);
    statQueued.textContent = String(stats.totals.queued || 0);
    totalCount.textContent = `${jobs.length} files`;

    renderJobs(jobs);
  } catch (err) {
    connPill.className = 'popup-status-pill offline';
    connText.textContent = 'Disconnected';
    btnReconnect.hidden = false;
    statSpeed.textContent = '0 B/s';
    statActive.textContent = '0';
    statQueued.textContent = '0';
  } finally {
    isRefreshing = false;
  }
}

btnScanPage.addEventListener('click', async () => {
  btnScanPage.disabled = true;
  try {
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
    if (activeTab?.id !== undefined && activeTab.url) {
      await chrome.runtime.sendMessage({ type: 'trigger-tab-open', tabId: activeTab.id, url: activeTab.url });
      window.close();
      return;
    }
  } catch {}
  btnScanPage.disabled = false;
});

btnReconnect.addEventListener('click', async () => {
  btnReconnect.disabled = true;
  connText.textContent = 'Connecting…';
  try {
    await connect();
    await refresh();
  } catch (error) {
    connText.textContent = 'Failed';
  } finally {
    btnReconnect.disabled = false;
  }
});

btnOpenManager.addEventListener('click', async () => {
  try {
    await api('browser/open-manager', {});
  } catch {
    // If local API is unreachable, try opening the web manager directly
    chrome.tabs.create({ url: 'http://127.0.0.1:17341/' });
  }
});

btnOpenSettings.addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
});

void refresh();
const timer = setInterval(refresh, 1000);
window.addEventListener('unload', () => clearInterval(timer));
