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
  excludedTypes: 'crx, xpi',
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
const tabMedia = new Map();
const requestMeta = new Map();

function safeOrigin(raw) {
  if (!raw) return undefined;
  try {
    const parsed = new URL(raw);
    return ['http:', 'https:'].includes(parsed.protocol) ? parsed.origin : undefined;
  } catch {
    return undefined;
  }
}

function parseTotalSize(headers, statusCode) {
  const rangeRaw = headers.find(h => h.name.toLowerCase() === 'content-range')?.value || '';
  const rangeMatch = /^bytes\s+(?:\d+-\d+|\*)\/(\d+)\b/i.exec(rangeRaw.trim());
  if (rangeMatch) return Number(rangeMatch[1]);
  // A 206 Partial Content response without a valid total in Content-Range has unknown full size; do not mistake its chunk length for the full file.
  if (statusCode === 206) return null;
  const lenRaw = headers.find(h => h.name.toLowerCase() === 'content-length')?.value;
  return lenRaw && /^\d+$/.test(lenRaw.trim()) ? Number(lenRaw.trim()) : null;
}

function classifyMediaStream(url, contentType = '', size = null, resourceType = '') {
  const ct = String(contentType || '').split(';')[0].trim().toLowerCase();
  if (!/^https?:\/\//i.test(url || '') || url.startsWith('http://127.0.0.1:17341')) return null;
  let pathname = '';
  try { pathname = new URL(url).pathname.toLowerCase(); } catch { return null; }
  // Ignore HLS/DASH segment chunks (.ts, .m4s, init segments, subtitles) and small ad previews.
  if (/\.(?:ts|m4s|aac|vtt|srt|ttml|key)$/i.test(pathname)) return null;
  if (/(?:^|\/)(?:seg|chunk|frag)[_-]?\d+|(?:^|\/)init(?:[_-]?\d+)?\.(?:mp4|m4s)$|_h264_\d+_|(?:^|[._-])\d{2,4}x\d{2,4}(?:[._-]|$)/i.test(pathname)) return null;
  if (/mpegurl/i.test(ct) || /\.(?:m3u8)(?:$|[?#])/i.test(url)) {
    const isMaster = /(?:^|\/)(?:playlist|master|index|manifest|_tpl_)[^/]*\.m3u8$/i.test(pathname) || /\/multi=/i.test(pathname) || (size !== null && size > 0 && size < 4096);
    const isLowVariant = !isMaster && /(?:^|\/)(?:\d{2,3}x(?:144|240|360)|144p|240p|360p)[^/]*\.m3u8$/i.test(pathname);
    return { kind: 'hls', priority: isMaster ? 4 : (isLowVariant ? 2 : 3), label: isMaster ? 'HLS master (.m3u8)' : 'HLS stream (.m3u8)', ext: 'mp4' };
  }
  if (ct === 'application/dash+xml' || /\.(?:mpd)(?:$|[?#])/i.test(url)) return { kind: 'dash', priority: 4, label: 'DASH stream (.mpd)', ext: 'mp4' };
  const isVideoMime = /^video\//i.test(ct) || (resourceType === 'media' && ct === 'application/octet-stream');
  const fileMatch = /\.(mp4|webm|m4v|mov|mkv|flv)(?:$|[?#])/i.exec(pathname);
  if (isVideoMime || fileMatch) {
    if (size !== null && size > 0 && size < 500 * 1024) return null;
    const extLower = (fileMatch?.[1] || (ct.startsWith('video/') ? ct.split('/')[1].replace(/^x-/, '').replace('quicktime', 'mov').replace('matroska', 'mkv') : 'mp4')).toLowerCase();
    const extLabel = extLower.toUpperCase() || 'VIDEO';
    return { kind: 'video', priority: 2, label: `${extLabel} video`, ext: extLower || 'mp4' };
  }
  return null;
}

function recordTabMedia(tabId, entry) {
  if (!Number.isInteger(tabId) || tabId < 0) return;
  const list = tabMedia.get(tabId) || [];
  const existing = list.findIndex(item => item.url === entry.url);
  if (existing !== -1) {
    list[existing] = {
      ...list[existing],
      ...entry,
      size: entry.size ?? list[existing].size ?? null,
      referer: entry.referer || list[existing].referer,
      origin: entry.origin || list[existing].origin
    };
  } else {
    list.push(entry);
    if (list.length > 30) list.shift();
  }
  tabMedia.set(tabId, list);
}

function getTabMedia(tabId) {
  const list = tabMedia.get(tabId) || [];
  return [...list].sort((a, b) => (b.priority - a.priority) || ((b.size || 0) - (a.size || 0)) || (b.at - a.at));
}

if (chrome.webRequest?.onBeforeSendHeaders) {
  const onBeforeSend = details => {
    const referer = details.requestHeaders?.find(h => h.name.toLowerCase() === 'referer')?.value;
    const origin = details.requestHeaders?.find(h => h.name.toLowerCase() === 'origin')?.value;
    if (referer || origin) {
      requestMeta.set(details.requestId, { referer, origin });
      if (requestMeta.size > 500) requestMeta.delete(requestMeta.keys().next().value);
    }
  };
  try {
    chrome.webRequest.onBeforeSendHeaders.addListener(
      onBeforeSend,
      { urls: ['http://*/*', 'https://*/*'] },
      ['requestHeaders', 'extraHeaders']
    );
  } catch {
    chrome.webRequest.onBeforeSendHeaders.addListener(
      onBeforeSend,
      { urls: ['http://*/*', 'https://*/*'] },
      ['requestHeaders']
    );
  }
}

if (chrome.webRequest?.onHeadersReceived) {
  chrome.webRequest.onHeadersReceived.addListener(
    details => {
      if (details.tabId < 0 || details.statusCode < 200 || details.statusCode >= 400) return;
      const headers = details.responseHeaders || [];
      const ct = headers.find(h => h.name.toLowerCase() === 'content-type')?.value || '';
      const size = parseTotalSize(headers, details.statusCode);
      const kind = classifyMediaStream(details.url, ct, size, details.type);
      if (!kind) return;
      const meta = requestMeta.get(details.requestId);
      requestMeta.delete(details.requestId);
      const referer = meta?.referer || details.documentUrl || details.initiator || undefined;
      const origin = safeOrigin(meta?.origin || details.initiator || details.documentUrl || referer);
      let host = '';
      try { host = new URL(details.url).hostname; } catch {}
      recordTabMedia(details.tabId, {
        url: details.url,
        kind: kind.kind,
        ext: kind.ext,
        priority: kind.priority,
        label: kind.label,
        host,
        size,
        referer,
        origin,
        frameId: details.frameId,
        at: Date.now()
      });
    },
    { urls: ['http://*/*', 'https://*/*'] },
    ['responseHeaders']
  );
}

if (chrome.webRequest?.onBeforeRequest) {
  chrome.webRequest.onBeforeRequest.addListener(
    details => {
      if (details.tabId >= 0 && details.type === 'main_frame' && details.frameId === 0) {
        tabMedia.delete(details.tabId);
      }
    },
    { urls: ['http://*/*', 'https://*/*'], types: ['main_frame'] }
  );
}
if (chrome.tabs?.onUpdated) {
  chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo.status === 'loading' && changeInfo.url) tabMedia.delete(tabId);
  });
}
if (chrome.tabs?.onRemoved) {
  chrome.tabs.onRemoved.addListener(tabId => { tabMedia.delete(tabId); });
}

async function getSettings() {
  try {
    return await chrome.storage.local.get(DEFAULT_SETTINGS);
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

async function sendUrl(url, mode = 'auto', browserMedia = {}) {
  const cleanUrl = String(url || '').trim();
  const isMagnet = /^magnet:\?/i.test(cleanUrl);
  if (!/^(?:https?:\/\/|ftps?:\/\/)/i.test(cleanUrl) && !isMagnet) {
    return { ok: false, error: 'Only HTTP, HTTPS, FTP, FTPS, and magnet links are supported.' };
  }
  const effectiveMode = isMagnet ? 'torrent' : mode;

  // Avoid duplicate concurrent submission of the exact same URL within 3 seconds
  const now = Date.now();
  const lastTime = recentlySent.get(cleanUrl);
  if (lastTime && (now - lastTime) < 3000) {
    return { ok: true, duplicateSuppressed: true };
  }
  recentlySent.set(cleanUrl, now);
  if (recentlySent.size > 100) {
    const firstKey = recentlySent.keys().next().value;
    recentlySent.delete(firstKey);
  }

  try {
    if (effectiveMode === 'video') {
      const { id } = await api('jobs', {
        url: cleanUrl, mode: effectiveMode, hls: browserMedia.hls === true, segments: browserMedia.segments ?? 4, mediaUrl: browserMedia.mediaUrl, userAgent: browserMedia.userAgent,
        referer: browserMedia.referer, origin: browserMedia.origin, name: browserMedia.name, quality: browserMedia.quality ?? 'best', usePython: false,
      });
      await markBadge(true);
      return { ok: true, id };
    }
    const { id } = await api('jobs', {
      url: cleanUrl, mode: effectiveMode, segments: browserMedia.segments ?? 8, mediaUrl: browserMedia.mediaUrl, userAgent: browserMedia.userAgent,
      referer: browserMedia.referer, origin: browserMedia.origin, name: browserMedia.name, paused: browserMedia.paused, queue: browserMedia.queue
    });
    await markBadge(true);
    return { ok: true, id };
  } catch (error) {
    if (recentlySent.get(cleanUrl) === now) recentlySent.delete(cleanUrl);
    console.warn('PIDM:', error);
    await markBadge(false);
    return { ok: false, error: error.message };
  }
}

async function sendContentMessage(tabId, message) {
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch {
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
      return await chrome.tabs.sendMessage(tabId, message);
    } catch (error) {
      console.warn('PIDM: cannot inject into this page', error);
      await markBadge(false);
    }
  }
}

function shouldIntercept(downloadItem, settings) {
  if (settings.integrationEnabled === false || !settings.interceptionEnabled) return false;
  const url = downloadItem.finalUrl || downloadItem.url || '';
  if (!/^(?:https?:\/\/|ftps?:\/\/)/i.test(url)) return false;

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

        let accepted = false;
        const downloadUrl = item.finalUrl || item.url;
        const filename = item.filename ? item.filename.split(/[\\/]/).pop() : undefined;

        if (settings.autoDownload || !settings.showConfirm) {
          accepted = Boolean((await sendUrl(downloadUrl, 'auto', { name: filename, referer: item.referrer })).id);
        } else {
          // Send confirm request to active tab
          const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
          if (activeTab?.id) {
            const reply = await sendContentMessage(activeTab.id, {
              type: 'pidm-confirm-download',
              url: downloadUrl,
              name: filename,
              size: item.fileSize > 0 ? item.fileSize : null,
              referer: item.referrer || activeTab.url
            });
            accepted = reply?.shown === true;
          } else {
            // No active tab available; send directly to PIDM
            accepted = Boolean((await sendUrl(downloadUrl, 'auto', { name: filename, referer: item.referrer })).id);
          }
        }
        // Release the native download if PIDM or the prompt was unavailable.
        if (accepted) {
          await chrome.downloads.cancel(item.id);
          await chrome.downloads.erase({ id: item.id }).catch(() => {});
        }
        suggest();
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
    const hls = message.hls === true || getTabMedia(sender.tab?.id).some(s => s.kind === 'hls' && s.url === message.mediaUrl);
    void sendUrl(message.url, message.mode, { ...message, hls }).then(sendResponse);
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
  if (message.type === 'get-tab-media') {
    const targetTabId = Number.isInteger(message.tabId) ? message.tabId : sender.tab?.id;
    sendResponse({ ok: true, streams: getTabMedia(targetTabId) });
    return;
  }
  if (message.type === 'open-tab-video') {
    const targetTabId = Number.isInteger(message.tabId) ? message.tabId : sender.tab?.id;
    if (!Number.isInteger(targetTabId)) {
      sendResponse({ ok: false, error: 'No active tab' });
      return;
    }
    void sendContentMessage(targetTabId, {
      type: 'open-video-dialog',
      url: message.url,
      mediaUrl: message.mediaUrl,
      referer: message.referer,
      origin: message.origin,
      explicitStream: message.explicitStream
    }).then(() => sendResponse({ ok: true })).catch(error => sendResponse({ ok: false, error: error.message }));
    return true;
  }
  if (message.type === 'trigger-tab-open') {
    const targetTabId = Number.isInteger(message.tabId) ? message.tabId : sender.tab?.id;
    if (!Number.isInteger(targetTabId)) {
      sendResponse({ ok: false, error: 'No active tab' });
      return;
    }
    void sendContentMessage(targetTabId, { type: 'pidm-open', url: message.url })
      .then(() => sendResponse({ ok: true }))
      .catch(error => sendResponse({ ok: false, error: error.message }));
    return true;
  }
  if (message.type === 'video-formats') {
    const streams = getTabMedia(sender.tab?.id);
    const passedMatch = message.mediaUrl ? streams.find(s => s.url === message.mediaUrl) : null;
    const topMaster = !message.explicitStream && streams[0] && (!passedMatch || streams[0].priority > passedMatch.priority) ? streams[0] : null;
    const chosen = topMaster || passedMatch || streams[0] || null;
    const mediaUrl = topMaster ? topMaster.url : (message.mediaUrl || chosen?.url);
    const referer = message.referer || chosen?.referer;
    const origin = message.origin || chosen?.origin;
    void api('media/formats', { url: message.url, mediaUrl, userAgent: message.userAgent, referer, origin })
      .then(result => sendResponse({
        ok: true,
        ...result,
        streams,
        resolvedMediaUrl: result.resolvedMediaUrl || mediaUrl,
        resolvedReferer: result.resolvedReferer || referer,
        resolvedOrigin: result.resolvedOrigin || origin
      }))
      .catch(error => sendResponse({
        ok: false,
        error: error.message,
        streams,
        resolvedMediaUrl: mediaUrl,
        resolvedReferer: referer,
        resolvedOrigin: origin
      }));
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
    if (/^(?:https?:\/\/|ftps?:\/\/|magnet:\?)/i.test(text)) {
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
