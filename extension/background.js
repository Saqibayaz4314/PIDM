import { api } from './connection.js';

const DEFAULT_SETTINGS = {
  integrationEnabled: true,
  notifications: true,
  mediaHover: true,
  linkHover: true,
  interceptionEnabled: true,
  showConfirm: true,
  autoDownload: false,
  supportedTypes: '*',
  excludedTypes: 'crx, xpi, torrent',
  excludedSites: ''
};

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'personal-download-link', title: 'Download link with PIDM', contexts: ['link'] });
    chrome.contextMenus.create({ id: 'personal-download-image', title: 'Download image with PIDM', contexts: ['image'] });
    chrome.contextMenus.create({ id: 'personal-download-audio', title: 'Download audio with PIDM', contexts: ['audio'] });
    chrome.contextMenus.create({ id: 'personal-download-video', title: 'Download video with PIDM', contexts: ['video'] });
    chrome.contextMenus.create({ id: 'personal-download-page', title: 'Download page URL with PIDM', contexts: ['page'] });
    chrome.contextMenus.create({ id: 'personal-download-all', title: 'Download all links on page with PIDM', contexts: ['page'] });
    chrome.contextMenus.create({ id: 'personal-download-selection', title: 'Download selected link with PIDM', contexts: ['selection'] });
    chrome.contextMenus.create({ id: 'personal-open-manager', title: 'Open PIDM Download Manager', contexts: ['all'] });
  });
});

async function markBadge(ok) {
  try {
    await chrome.action.setBadgeBackgroundColor({ color: ok ? '#258451' : '#b84242' });
    await chrome.action.setBadgeText({ text: ok ? '✓' : '!' });
  } catch {}
}

const interceptedIds = new Set();
const recentlySent = new Map();

async function getSettings() {
  try {
    return await chrome.storage.local.get(DEFAULT_SETTINGS);
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

async function sendUrl(url, mode = 'auto', browserMedia = {}) {
  if (!/^https?:\/\//i.test(url || '')) return { ok: false, error: 'Only direct HTTP and HTTPS URLs are supported.' };

  // Avoid duplicate concurrent submission of the exact same URL within 3 seconds
  const now = Date.now();
  const lastTime = recentlySent.get(url);
  if (lastTime && (now - lastTime) < 3000) {
    return { ok: true, duplicateSuppressed: true };
  }
  recentlySent.set(url, now);
  if (recentlySent.size > 100) {
    const firstKey = recentlySent.keys().next().value;
    recentlySent.delete(firstKey);
  }

  try {
    if (mode === 'video') {
      const { id } = await api('jobs', {
        url, mode, segments: browserMedia.segments ?? 4, mediaUrl: browserMedia.mediaUrl, userAgent: browserMedia.userAgent,
        referer: browserMedia.referer, quality: browserMedia.quality ?? 'best', usePython: false,
      });
      await markBadge(true);
      return { ok: true, id };
    }
    const { id } = await api('jobs', {
      url, mode, segments: browserMedia.segments ?? 8, mediaUrl: browserMedia.mediaUrl, userAgent: browserMedia.userAgent,
      referer: browserMedia.referer, name: browserMedia.name, paused: browserMedia.paused, queue: browserMedia.queue
    });
    await markBadge(true);
    return { ok: true, id };
  } catch (error) {
    console.warn('PIDM:', error);
    await markBadge(false);
    return { ok: false, error: error.message };
  }
}

async function sendContentMessage(tabId, message) {
  try {
    await chrome.tabs.sendMessage(tabId, message);
  } catch {
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
      await chrome.tabs.sendMessage(tabId, message);
    } catch (error) {
      console.warn('PIDM: cannot inject into this page', error);
      await markBadge(false);
    }
  }
}

function shouldIntercept(downloadItem, settings) {
  if (!settings.interceptionEnabled) return false;
  const url = downloadItem.finalUrl || downloadItem.url || '';
  if (!/^https?:\/\//i.test(url)) return false;

  // Check excluded domains
  try {
    const host = new URL(url).hostname.toLowerCase();
    const excludedSites = (settings.excludedSites || '').split('\n').map(s => s.trim().toLowerCase()).filter(Boolean);
    if (excludedSites.some(site => host === site || host.endsWith('.' + site))) return false;
  } catch {
    return false;
  }

  // Check file extension
  const filename = (downloadItem.filename || url.split('/').pop() || '').split('?')[0].split('#')[0];
  const ext = (filename.split('.').pop() || '').toLowerCase();

  const excludedExts = (settings.excludedTypes || '').split(',').map(e => e.trim().replace(/^\./, '').toLowerCase()).filter(Boolean);
  if (excludedExts.includes(ext)) return false;

  const supported = (settings.supportedTypes || '*').trim();
  if (supported === '*') return true;

  const supportedExts = supported.split(',').map(e => e.trim().replace(/^\./, '').toLowerCase()).filter(Boolean);
  return supportedExts.includes(ext);
}

// Download interception via chrome.downloads API
if (chrome.downloads?.onDeterminingFilename) {
  chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
    void (async () => {
      try {
        if (interceptedIds.has(item.id)) {
          suggest();
          return;
        }

        const settings = await getSettings();
        if (!shouldIntercept(item, settings)) {
          suggest();
          return;
        }

        interceptedIds.add(item.id);
        if (interceptedIds.size > 200) {
          const first = interceptedIds.values().next().value;
          interceptedIds.delete(first);
        }

        // Cancel browser native download
        await chrome.downloads.cancel(item.id).catch(() => {});
        await chrome.downloads.erase({ id: item.id }).catch(() => {});

        const downloadUrl = item.finalUrl || item.url;
        const filename = item.filename ? item.filename.split(/[\\/]/).pop() : undefined;

        if (settings.autoDownload || !settings.showConfirm) {
          await sendUrl(downloadUrl, 'auto', { name: filename, referer: item.referrer });
        } else {
          // Send confirm request to active tab
          const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
          if (activeTab?.id) {
            await sendContentMessage(activeTab.id, {
              type: 'pidm-confirm-download',
              url: downloadUrl,
              name: filename,
              size: item.fileSize > 0 ? item.fileSize : null,
              referer: item.referrer || activeTab.url
            });
          } else {
            // No active tab available; send directly to PIDM
            await sendUrl(downloadUrl, 'auto', { name: filename, referer: item.referrer });
          }
        }
      } catch (err) {
        console.warn('PIDM interception error:', err);
        suggest();
      }
    })();
    return true; // Asynchronous suggestion
  });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message?.type) return;
  if (message.type === 'download-url') {
    void sendUrl(message.url, message.mode, message).then(sendResponse);
    return true;
  }
  if (message.type === 'download-batch') {
    if (!Array.isArray(message.items) || !message.items.length) {
      sendResponse({ ok: false, error: 'No items to download' });
      return;
    }
    void api('jobs/batch', { items: message.items.slice(0, 200) })
      .then(result => sendResponse({ ok: true, ...result }))
      .catch(error => sendResponse({ ok: false, error: error.message }));
    return true;
  }
  if (message.type === 'video-formats') {
    void api('media/formats', { url: message.url, mediaUrl: message.mediaUrl, userAgent: message.userAgent })
      .then(result => sendResponse({ ok: true, ...result }))
      .catch(error => sendResponse({ ok: false, error: error.message }));
    return true;
  }
  if (message.type === 'job-status') {
    void api('jobs')
      .then(jobs => sendResponse({ ok: true, job: jobs.find(job => job.id === message.id) || null }))
      .catch(error => sendResponse({ ok: false, error: error.message }));
    return true;
  }
  if (message.type === 'open-manager') {
    void api('browser/open-manager', {})
      .then(result => sendResponse({ ok: true, ...result }))
      .catch(error => sendResponse({ ok: false, error: error.message }));
    return true;
  }
  if (message.type === 'get-settings') {
    void getSettings().then(settings => sendResponse({ ok: true, settings }));
    return true;
  }
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'personal-download-link') {
    void sendUrl(info.linkUrl || '', 'auto', { referer: info.pageUrl });
  } else if ((info.menuItemId === 'personal-download-image' || info.menuItemId === 'personal-download-audio') && info.srcUrl) {
    void sendUrl(info.srcUrl, 'auto', { referer: info.pageUrl });
  } else if (info.menuItemId === 'personal-download-video' && info.pageUrl) {
    void sendContentMessage(tab?.id, { type: 'open-video-dialog', url: info.pageUrl });
  } else if (info.menuItemId === 'personal-download-page' && info.pageUrl) {
    void sendContentMessage(tab?.id, { type: 'pidm-open', url: info.pageUrl });
  } else if (info.menuItemId === 'personal-download-all' && tab?.id) {
    void sendContentMessage(tab.id, { type: 'pidm-grab-all', url: info.pageUrl });
  } else if (info.menuItemId === 'personal-download-selection') {
    const text = (info.selectionText || '').trim();
    if (/^https?:\/\//i.test(text)) {
      void sendUrl(text, 'auto', { referer: info.pageUrl });
    }
  } else if (info.menuItemId === 'personal-open-manager') {
    void api('browser/open-manager', {}).catch(() => {
      chrome.tabs.create({ url: 'http://127.0.0.1:17341/' });
    });
  }
});

chrome.action.onClicked?.addListener(tab => {
  if (tab?.id !== undefined && tab.url) void sendContentMessage(tab.id, { type: 'pidm-open', url: tab.url });
  else void chrome.runtime.openOptionsPage();
});
