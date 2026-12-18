import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

test('pairing script loads as a module for top-level await', async () => {
  const html = await readFile(new URL('../extension/options.html', import.meta.url), 'utf8');
  assert.match(html, /<script type="module" src="options\.js"><\/script>/);
});

test('video downloads inspect formats and post a job without opening a new tab', async () => {
  const script = await readFile(new URL('../extension/background.js', import.meta.url), 'utf8');
  let listener;
  let menuListener;
  let installed;
  const menus = [];
  let opened = false;
  const calls = [];
  const context = {
    console: { warn() {} },
    chrome: {
      runtime: { onInstalled: { addListener(callback) { installed = callback; } }, onMessage: { addListener(callback) { listener = callback; } } },
      storage: { local: { async get() { return { token: 'paired' }; } } },
      tabs: { async create() { opened = true; }, async sendMessage() {} },
      scripting: { async executeScript() {} },
      contextMenus: {
        removeAll(callback) { callback?.(); },
        create(item) { menus.push(item); },
        onClicked: { addListener(callback) { menuListener = callback; } }
      },
      action: { onClicked: { addListener() {} }, async setBadgeBackgroundColor() {}, async setBadgeText() {} }
    },
    api: async (path, body) => {
      calls.push([path, body]);
      if (path === 'media/formats') return { title: 'Sample', qualities: [{ value: 'best', label: 'Best available' }], mergingAvailable: true };
      if (path === 'jobs/batch') return { ids: ['a', 'b'] };
      if (path === 'jobs') {
        if (!body) return [];
        if (body.url.includes('fail')) throw new Error('App offline');
        return { id: 'job-1' };
      }
      return [];
    }
  };
  runInNewContext(script.replace("import { api } from './connection.js';", ''), context);
  installed();

  assert.deepEqual(menus.map(menu => menu.id).sort(), ['personal-download-all', 'personal-download-audio', 'personal-download-image', 'personal-download-link', 'personal-download-page', 'personal-download-selection', 'personal-download-video', 'personal-open-manager'].sort());
  const imageMenu = menus.find(menu => menu.id === 'personal-download-image');
  assert.equal(imageMenu.contexts.length, 1);
  assert.equal(imageMenu.contexts[0], 'image');
  const videoMenu = menus.find(menu => menu.id === 'personal-download-video');
  assert.equal(videoMenu.contexts.length, 1);
  assert.equal(videoMenu.contexts[0], 'video');

  const reply = await new Promise(resolve => listener({ type: 'download-url', url: 'https://example.test/watch', mode: 'video', quality: 1080, segments: 4, userAgent: 'Fixture', referer: 'https://example.test/' }, {}, resolve));
  assert.equal(reply.ok, true);
  assert.equal(reply.id, 'job-1');
  assert.equal(opened, false, 'Video downloads must not open a new tab');
  const [path, body] = calls[0];
  assert.equal(path, 'jobs');
  assert.equal(body.url, 'https://example.test/watch');
  assert.equal(body.mode, 'video');
  assert.equal(body.segments, 4);
  assert.equal(body.quality, 1080);
  assert.equal(body.userAgent, 'Fixture');
  assert.equal(body.usePython, false);
  assert.equal(body.referer, 'https://example.test/');
  assert.equal(body.mediaUrl, undefined);

  const formats = await new Promise(resolve => listener({ type: 'video-formats', url: 'https://example.test/watch', mediaUrl: undefined, userAgent: 'Fixture' }, {}, resolve));
  assert.equal(formats.ok, true);
  assert.equal(formats.title, 'Sample');
  const [formatPath, formatBody] = calls[1];
  assert.equal(formatPath, 'media/formats');
  assert.equal(formatBody.url, 'https://example.test/watch');
  assert.equal(formatBody.userAgent, 'Fixture');

  const status = await new Promise(resolve => listener({ type: 'job-status', id: 'job-1' }, {}, resolve));
  assert.equal(status.ok, true);
  assert.equal(status.job, null);

  const batch = await new Promise(resolve => listener({ type: 'download-batch', items: [{ url: 'https://example.test/a.png' }, { url: 'https://example.test/b.zip' }] }, {}, resolve));
  assert.equal(batch.ok, true);
  assert.equal(batch.ids.length, 2);
  const [batchPath, batchBody] = calls.find(call => call[0] === 'jobs/batch');
  assert.equal(batchPath, 'jobs/batch');
  assert.equal(batchBody.items.length, 2);

  await menuListener({ menuItemId: 'personal-download-image', srcUrl: 'https://cdn.example.test/pic.png', pageUrl: 'https://example.test/' }, { id: 1 });
  await flush();
  const menuCall = calls.find(call => call[0] === 'jobs' && call[1]?.url === 'https://cdn.example.test/pic.png');
  assert.ok(menuCall, 'The image context menu must send the image URL');
  assert.equal(menuCall[1].mode, 'auto');
  assert.equal(menuCall[1].referer, 'https://example.test/');

  const failed = await new Promise(resolve => listener({ type: 'download-url', url: 'https://example.test/fail', mode: 'video', segments: 4, userAgent: 'Fixture' }, {}, resolve));
  assert.equal(failed.ok, false, 'A failing job post must be reported to the page');
  assert.equal(failed.error, 'App offline');
});

test('manifest injects the hover button into web pages', async () => {
  const manifest = JSON.parse(await readFile(new URL('../extension/manifest.json', import.meta.url), 'utf8'));
  assert.equal(manifest.content_scripts[0].js[0], 'content.js');
  assert.deepEqual(manifest.content_scripts[0].matches, ['http://*/*', 'https://*/*']);
  assert.equal(manifest.content_scripts[0].all_frames, true);
  assert.ok(manifest.permissions.includes('scripting'));
});

function makeEl(tagName) {
  let html = '';
  const node = {
    tagName: tagName.toUpperCase(), style: {}, children: [], listeners: {}, textContent: '', className: '', disabled: false, value: '', title: '', type: '', id: '',
    dataset: {}, checked: false, isConnected: true, offsetWidth: 150, offsetHeight: 35,
    setAttribute(name, value) { node[name] = value; },
    append(...kids) { node.children.push(...kids); },
    appendChild(kid) { node.children.push(kid); },
    prepend(...kids) { node.children.unshift(...kids); },
    replaceChildren(...kids) { node.children = kids; },
    addEventListener(name, callback) { (node.listeners[name] ||= []).push(callback); },
    contains() { return false; },
    remove() {},
    classList: { toggle() {}, add() {}, remove() {} },
    getBoundingClientRect() { return { top: 40, bottom: 60, left: 20, right: 240, width: 220, height: 20 }; },
    closest() { return null; },
    querySelectorAll(selector) {
      const found = [];
      const walk = element => {
        for (const child of element.children || []) {
          if (child.tagName === 'INPUT' && (!selector.includes(':checked') || child.checked)) found.push(child);
          walk(child);
        }
      };
      walk(node);
      return found;
    }
  };
  Object.defineProperty(node, 'innerHTML', {
    configurable: true,
    get() { return html; },
    set(value) { html = value; }
  });
  node.querySelector = selector => findFirst(node, selector);
  return node;
}

function findFirst(root, selector) {
  const idMatch = /^#([\w-]+)$/.exec(selector);
  if (idMatch) {
    for (const child of root.children) {
      if (child.id === idMatch[1]) return child;
      const found = findFirst(child, selector);
      if (found) return found;
    }
    return null;
  }
  if (selector === '.pidm-progress > div') {
    const wrap = findFirst(root, '.pidm-progress');
    return wrap ? wrap.children.find(child => child.tagName === 'DIV') || null : null;
  }
  const classMatch = /^\.([\w-]+)$/.exec(selector);
  if (classMatch) {
    for (const child of root.children) {
      if (child.className === classMatch[1]) return child;
      const found = findFirst(child, selector);
      if (found) return found;
    }
    return null;
  }
  for (const child of root.children) {
    if (child.tagName === selector.toUpperCase()) return child;
    const found = findFirst(child, selector);
    if (found) return found;
  }
  return null;
}

function contentContext(sendMessage, documentElement, page = {}) {
  const created = [];
  const listeners = new Map();
  const windowMock = { addEventListener() {} };
  windowMock.open = () => {};
  windowMock.top = windowMock;
  let runtimeListener;
  class Element { closest() { return null; } }
  class HTMLAnchorElement extends Element {
    constructor(href) { super(); this.href = href; this.tagName = 'A'; this.textContent = ''; }
    closest(selector) { return selector.includes('a[') ? this : null; }
  }
  class HTMLMediaElement extends Element {
    constructor(currentSrc = 'https://cdn.example.test/stream.m3u8') { super(); this.currentSrc = currentSrc; this.tagName = 'VIDEO'; this.isConnected = true; }
    querySelector() { return null; }
    closest(selector) { return selector === 'video,audio' ? this : null; }
    getBoundingClientRect() { return { top: 40, bottom: 60, left: 20, right: 240, width: 220, height: 20 }; }
  }
  class HTMLAudioElement extends HTMLMediaElement {
    constructor(src) { super(src); this.tagName = 'AUDIO'; }
  }
  class HTMLImageElement extends Element {
    constructor(src) { super(); this.src = src; this.currentSrc = src; this.tagName = 'IMG'; this.alt = ''; this.isConnected = true; }
    closest(selector) { return selector === 'img' ? this : null; }
    getBoundingClientRect() { return { top: 40, bottom: 60, left: 20, right: 240, width: 220, height: 20 }; }
  }
  const barDownload = makeEl('button');
  const barDismiss = makeEl('button');
  const barLabel = makeEl('span');
  const barTitle = makeEl('span');
  const barSize = makeEl('span');
  const windowEl = makeEl('div');
  const bodyEl = makeEl('div');
  const closeBtn = makeEl('button');
  const titleEl = makeEl('span');
  const document = {
    baseURI: 'https://example.test/',
    location: { href: 'https://example.test/watch' },
    documentElement: { append(...nodes) { documentElement.push(...nodes); } },
    querySelector: () => null,
    createElement: tag => {
      const node = makeEl(tag);
      created.push(node);
      if (tag === 'div') {
        Object.defineProperty(node, 'innerHTML', {
          get() { return node._html || ''; },
          set(value) {
            node._html = value;
            if (value.includes('pidm-bar-download')) {
              node.querySelector = selector => {
                if (selector === '#pidm-bar-download') return barDownload;
                if (selector === '#pidm-bar-dismiss') return barDismiss;
                if (selector === '#pidm-bar-label') return barLabel;
                if (selector === '#pidm-bar-title') return barTitle;
                if (selector === '#pidm-bar-size') return barSize;
                return findFirst(node, selector);
              };
            }
            if (value.includes('pidm-window')) {
              node.querySelector = selector => {
                if (selector === '.pidm-window') return windowEl;
                if (selector === '.pidm-body') return bodyEl;
                if (selector === '.pidm-close') return closeBtn;
                if (selector === '#pidm-window-title') return titleEl;
                return findFirst(node, selector);
              };
            }
          }
        });
      }
      return node;
    },
    querySelectorAll: selector => {
      if (selector === 'img') return page.images || [];
      if (selector === 'video,audio') return [...(page.videos || []), ...(page.audios || [])];
      if (selector === 'a[href]') return page.links || [];
      return [];
    },
    addEventListener: (name, callback) => listeners.set(`document:${name}`, callback)
  };
  const context = {
    document,
    location: document.location,
    window: windowMock,
    chrome: {
      runtime: {
        async sendMessage(message) { return sendMessage(message); },
        onMessage: { addListener(callback) { runtimeListener = callback; } }
      }
    },
    navigator: { userAgent: 'Fixture browser' },
    Element, HTMLAnchorElement, HTMLMediaElement, HTMLAudioElement, HTMLImageElement,
    URL,
    innerWidth: 800, innerHeight: 600,
    setTimeout: () => 1, clearTimeout() {}
  };
  return { context, created, listeners, titleEl, get runtimeListener() { return runtimeListener; } };
}

const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

test('hovering a direct link offers an IDM-style bar that asks to confirm before sending its URL', async () => {
  const script = await readFile(new URL('../extension/content.js', import.meta.url), 'utf8');
  const sent = [];
  const { context, created, listeners } = contentContext(async message => { sent.push(message); return { ok: true }; }, []);
  runInNewContext(script, context);
  const bar = created[4];
  const overlay = created[5];
  const link = new context.HTMLAnchorElement('https://example.test/file.zip');
  listeners.get('document:pointerover')({ target: link });
  assert.equal(bar.style.display, 'flex');
  assert.match(bar.querySelector('#pidm-bar-title').textContent, /file\.zip/);
  const barDownload = bar.querySelector('#pidm-bar-download');
  await barDownload.listeners.click[0]();
  assert.equal(overlay.style.display, 'flex', 'The confirm dialog must open on the same page');
  assert.equal(sent.length, 0, 'Nothing is downloaded before the user confirms');
  const bodyEl = overlay.querySelector('.pidm-body');
  assert.match(bodyEl.children[0].querySelector('.pidm-file-name').textContent, /file\.zip/);
  const nameInput = findFirst(bodyEl, 'input');
  assert.equal(nameInput.value, 'file.zip');
  nameInput.value = 'renamed.zip';
  await bodyEl.children[4].children[0].listeners.click[0]();
  await flush();
  assert.equal(sent[0].type, 'download-url');
  assert.equal(sent[0].url, 'https://example.test/file.zip');
  assert.equal(sent[0].mode, 'auto');
  assert.equal(sent[0].name, 'renamed.zip');
  assert.equal(sent[0].referer, 'https://example.test/watch');
});

test('video button opens an IDM-style dialog, selects quality, and starts the download in place', async () => {
  const script = await readFile(new URL('../extension/content.js', import.meta.url), 'utf8');
  const sent = [];
  const { context, created, listeners } = contentContext(async message => {
    sent.push(message);
    if (message.type === 'video-formats') return { ok: true, title: 'Sample Video', qualities: [{ value: 'best', label: 'Best available' }, { value: 1080, label: '1080p' }], mergingAvailable: true };
    if (message.type === 'download-url') return { ok: true, id: 'job-1' };
    if (message.type === 'job-status') return { ok: true, job: { id: 'job-1', status: 'downloading', received: 5, total: 10, name: 'Sample Video' } };
    return { ok: true };
  }, []);
  runInNewContext(script, context);
  const button = created[2];
  const overlay = created[5];
  const media = new context.HTMLMediaElement();
  listeners.get('document:pointerover')({ target: media });
  assert.equal(button.style.display, 'flex');
  assert.match(button.children[0].textContent, /Download this video/);

  await button.listeners.click[0]({ preventDefault() {}, stopPropagation() {} });
  assert.equal(overlay.style.display, 'flex', 'Dialog must open on the same page');
  assert.equal(sent[0].type, 'video-formats');
  assert.equal(sent[0].url, 'https://example.test/watch');
  assert.equal(sent[0].mediaUrl, 'https://cdn.example.test/stream.m3u8');
  assert.equal(sent[0].userAgent, 'Fixture browser');

  const bodyEl = overlay.querySelector('.pidm-body');
  const qualitySelect = findFirst(bodyEl, 'select');
  const connectionSelect = findFirst(bodyEl.children[1].children[1], 'select');
  assert.equal(qualitySelect.children.length, 2);
  assert.equal(connectionSelect.children.length, 8);
  assert.equal(connectionSelect.value, '4');

  qualitySelect.value = '1080';
  connectionSelect.value = '6';
  const actions = bodyEl.children[4];
  const start = actions.children[0];
  await start.listeners.click[0]();
  await flush();
  const job = sent.find(message => message.type === 'download-url');
  assert.equal(job.url, 'https://example.test/watch');
  assert.equal(job.mode, 'video');
  assert.equal(job.quality, 1080);
  assert.equal(job.segments, 6);
  assert.match(findFirst(bodyEl, '.pidm-status').textContent, /Downloading… 50%/);
});

test('a single quality still shows the dialog and the toolbar message opens it', async () => {
  const script = await readFile(new URL('../extension/content.js', import.meta.url), 'utf8');
  const sent = [];
  const sandbox = contentContext(async message => {
    sent.push(message);
    if (message.type === 'video-formats') return { ok: true, title: 'Sample Video', qualities: [{ value: 'best', label: 'Best available' }], mergingAvailable: true };
    if (message.type === 'download-url') return { ok: true, id: 'job-2' };
    if (message.type === 'job-status') return { ok: true, job: { id: 'job-2', status: 'queued', received: 0, total: null, name: 'Sample Video' } };
    return { ok: true };
  }, []);
  runInNewContext(script, sandbox.context);
  const button = sandbox.created[2];
  const overlay = sandbox.created[5];
  const media = new sandbox.context.HTMLMediaElement();
  sandbox.listeners.get('document:pointerover')({ target: media });
  await button.listeners.click[0]({ preventDefault() {}, stopPropagation() {} });
  assert.equal(overlay.style.display, 'flex', 'The dialog must open even for a single quality');
  const bodyEl = overlay.querySelector('.pidm-body');
  const qualitySelect = findFirst(bodyEl, 'select');
  assert.equal(qualitySelect.children.length, 1, 'The single quality is listed');
  assert.equal(sent.find(message => message.type === 'download-url'), undefined, 'Nothing starts without the user pressing Start Download');
  await bodyEl.children[4].children[0].listeners.click[0]();
  await flush();
  const job = sent.find(message => message.type === 'download-url');
  assert.ok(job, 'Start Download must send the job');
  assert.equal(job.quality, 'best');
  assert.equal(job.segments, 4);
  assert.equal(job.mode, 'video');

  await sandbox.runtimeListener({ type: 'open-video-dialog', url: 'https://example.test/page' });
  await flush();
  assert.equal(overlay.style.display, 'flex');
  const formats = sent.find(message => message.type === 'video-formats' && message.url === 'https://example.test/page');
  assert.ok(formats, 'The toolbar message must inspect the page URL');
  assert.equal(formats.mediaUrl, null);
});

test('hovering a video file offers the direct bar while a streamed video keeps the dialog', async () => {
  const script = await readFile(new URL('../extension/content.js', import.meta.url), 'utf8');
  const sent = [];
  const { context, created, listeners } = contentContext(async message => { sent.push(message); return { ok: true }; }, []);
  runInNewContext(script, context);
  const button = created[2];
  const bar = created[4];
  const overlay = created[5];
  const fileVideo = new context.HTMLMediaElement('https://cdn.example.test/movie.mp4');
  listeners.get('document:pointerover')({ target: fileVideo });
  assert.equal(bar.style.display, 'flex', 'A direct video file uses the bar');
  assert.match(bar.querySelector('#pidm-bar-label').textContent, /Download this video file/);
  assert.match(bar.querySelector('#pidm-bar-title').textContent, /movie\.mp4/);
  assert.equal(button.style.display, 'none');
  await bar.querySelector('#pidm-bar-download').listeners.click[0]();
  assert.equal(overlay.style.display, 'flex', 'The confirm dialog must open');
  await overlay.querySelector('.pidm-body').children[4].children[0].listeners.click[0]();
  await flush();
  assert.equal(sent[0].type, 'download-url');
  assert.equal(sent[0].url, 'https://cdn.example.test/movie.mp4');
  assert.equal(sent[0].mode, 'auto');
  assert.equal(sent[0].referer, 'https://example.test/watch');

  const streamed = new context.HTMLMediaElement('https://cdn.example.test/stream.m3u8');
  listeners.get('document:pointerover')({ target: streamed });
  assert.equal(button.style.display, 'flex', 'A streamed video still uses the quality dialog');
  assert.match(button.children[0].textContent, /Download this video/);
});

test('hovering audio offers the direct bar and hovering an image downloads it on click', async () => {
  const script = await readFile(new URL('../extension/content.js', import.meta.url), 'utf8');
  const sent = [];
  const { context, created, listeners } = contentContext(async message => { sent.push(message); return { ok: true, id: 'job-9' }; }, []);
  runInNewContext(script, context);
  const button = created[2];
  const bar = created[4];
  const audio = new context.HTMLAudioElement('https://cdn.example.test/song.mp3');
  listeners.get('document:pointerover')({ target: audio });
  assert.equal(bar.style.display, 'flex');
  assert.match(bar.querySelector('#pidm-bar-label').textContent, /Download this audio/);
  assert.match(bar.querySelector('#pidm-bar-title').textContent, /song\.mp3/);
  assert.equal(button.style.display, 'none');

  const image = new context.HTMLImageElement('https://cdn.example.test/pic.png');
  listeners.get('document:pointerover')({ target: image });
  assert.equal(button.style.display, 'flex');
  assert.match(button.children[0].textContent, /Download this image/);
  await button.listeners.click[0]({ preventDefault() {}, stopPropagation() {} });
  const overlay = created[5];
  assert.equal(overlay.style.display, 'flex', 'Clicking the image button must open the confirm dialog');
  const bodyEl = overlay.querySelector('.pidm-body');
  await bodyEl.children[4].children[0].listeners.click[0]();
  await flush();
  const job = sent.find(message => message.type === 'download-url' && message.url === 'https://cdn.example.test/pic.png');
  assert.ok(job, 'Confirming must send the image URL');
  assert.equal(job.mode, 'auto');
  assert.equal(job.name, 'pic.png');
  assert.equal(job.referer, 'https://example.test/watch');
  assert.match(findFirst(bodyEl, '.pidm-status').textContent, /Added to PIDM/);
});

test('the toolbar opens a site grabber that batch-downloads selected items with type filters', async () => {
  const script = await readFile(new URL('../extension/content.js', import.meta.url), 'utf8');
  const sent = [];
  const sandbox = contentContext(async message => {
    sent.push(message);
    if (message.type === 'download-batch') return { ok: true, ids: message.items.map((_, index) => 'id-' + index) };
    return { ok: true };
  }, [], {
    images: [new (function Image(src, alt) { this.src = src; this.currentSrc = src; this.alt = alt || ''; })('https://cdn.example.test/a.png')],
    videos: [],
    audios: [],
    links: [
      { href: 'https://example.test/files/report.pdf', textContent: ' Report ' },
      { href: 'https://example.test/files/pack.zip', textContent: '' },
      { href: 'https://example.test/page2.html', textContent: 'Another page' }
    ]
  });
  runInNewContext(script, sandbox.context);
  const overlay = sandbox.created[5];
  await sandbox.runtimeListener({ type: 'pidm-open', url: 'https://example.test/articles' });
  await flush();
  assert.equal(overlay.style.display, 'flex', 'The toolbar must open the grabber on a non-video page');
  const bodyEl = overlay.querySelector('.pidm-body');
  assert.match(sandbox.titleEl.textContent, /this site/);
  const list = findFirst(bodyEl, '.pidm-list');
  assert.ok(list, 'The grabber must list found items');
  const urls = list.children.map(row => row.children[0].dataset.url);
  assert.deepEqual(urls, ['https://cdn.example.test/a.png', 'https://example.test/files/report.pdf', 'https://example.test/files/pack.zip']);
  assert.equal(list.children.length, 3, 'HTML pages and unknown links are excluded');

  const tabs = findFirst(bodyEl, '.pidm-tabs');
  const documentsTab = tabs.children.find(tab => tab.textContent.startsWith('Documents'));
  await documentsTab.listeners.click[0]();
  const filtered = findFirst(bodyEl, '.pidm-list');
  assert.equal(filtered.children.length, 1, 'Type filters narrow the list');
  assert.equal(filtered.children[0].children[0].dataset.url, 'https://example.test/files/report.pdf');

  const actions = bodyEl.children[5];
  const start = actions.children[0];
  await start.listeners.click[0]();
  const batch = sent.find(message => message.type === 'download-batch');
  assert.ok(batch, 'Download selected must send a batch');
  assert.equal(batch.items.length, 1);
  assert.equal(batch.items[0].url, 'https://example.test/files/report.pdf');
  assert.equal(batch.items[0].name, 'report.pdf');
  assert.equal(batch.items[0].referer, 'https://example.test/watch');
  await flush();
  assert.match(findFirst(bodyEl, '.pidm-status').textContent, /Added 1 downloads/);
});

test('ordinary non-downloadable links do not trigger the download bar or button', async () => {
  const script = await readFile(new URL('../extension/content.js', import.meta.url), 'utf8');
  const { context, created, listeners } = contentContext(async () => ({ ok: true }), []);
  runInNewContext(script, context);
  const button = created[2];
  const bar = created[4];

  // Ordinary navigation links
  const regularLink = new context.HTMLAnchorElement('https://example.test/about');
  listeners.get('document:pointerover')({ target: regularLink });
  assert.equal(bar.style.display, 'none');
  assert.equal(button.style.display, 'none');

  const htmlLink = new context.HTMLAnchorElement('https://example.test/articles/page.html');
  listeners.get('document:pointerover')({ target: htmlLink });
  assert.equal(bar.style.display, 'none');
  assert.equal(button.style.display, 'none');

  const phpLink = new context.HTMLAnchorElement('https://example.test/login.php');
  listeners.get('document:pointerover')({ target: phpLink });
  assert.equal(bar.style.display, 'none');
  assert.equal(button.style.display, 'none');

  // But a downloadable file link DOES trigger the bar
  const zipLink = new context.HTMLAnchorElement('https://example.test/files/archive.zip');
  listeners.get('document:pointerover')({ target: zipLink });
  assert.equal(bar.style.display, 'flex');
  assert.match(bar.querySelector('#pidm-bar-title').textContent, /archive\.zip/);
});

test('blob video captures resource m3u8 stream and failed quality inspection still offers Best available download', async () => {
  const script = await readFile(new URL('../extension/content.js', import.meta.url), 'utf8');
  const sent = [];
  const sandbox = contentContext(async message => {
    sent.push(message);
    if (message.type === 'video-formats') return { ok: false, error: 'Unsupported URL' };
    if (message.type === 'download-url') return { ok: true, id: 'job-fallback' };
    if (message.type === 'job-status') return { ok: true, job: { id: 'job-fallback', status: 'queued', received: 0, total: null, name: 'Player' } };
    return { ok: true };
  }, []);
  sandbox.context.performance = {
    getEntriesByType: () => [
      { name: 'https://cdn.example.test/seg-001.ts' },
      { name: 'https://cdn.example.test/master.m3u8?token=abc' }
    ]
  };
  runInNewContext(script, sandbox.context);
  const button = sandbox.created[2];
  const overlay = sandbox.created[5];
  const blobVideo = new sandbox.context.HTMLMediaElement('blob:https://player.example.test/1234');
  sandbox.listeners.get('document:pointerover')({ target: blobVideo });
  await button.listeners.click[0]({ preventDefault() {}, stopPropagation() {} });
  await flush();

  const formats = sent.find(m => m.type === 'video-formats');
  assert.ok(formats);
  assert.equal(formats.mediaUrl, 'https://cdn.example.test/master.m3u8?token=abc');

  const bodyEl = overlay.querySelector('.pidm-body');
  const actions = bodyEl.children[2];
  const bestBtn = actions.children.find(c => c.textContent === 'Download (Best available)');
  assert.ok(bestBtn, 'Fallback Best available button must be rendered when quality inspection fails');
  await bestBtn.listeners.click[0]();
  await flush();

  const dl = sent.find(m => m.type === 'download-url');
  assert.ok(dl);
  assert.equal(dl.mediaUrl, 'https://cdn.example.test/master.m3u8?token=abc');
  assert.equal(dl.quality, 'best');
});

test('background webRequest sniffer captures extensionless HLS/video streams per tab and feeds video-formats', async () => {
  const calls = [];
  let messageListener;
  let beforeSendListener;
  let headersListener;
  const script = (await readFile(new URL('../extension/background.js', import.meta.url), 'utf8'))
    .replace("import { api } from './connection.js';", '');
  const context = {
    URL,
    Date,
    Set,
    Map,
    console,
    api: async (path, body) => {
      calls.push([path, body]);
      if (path === 'media/formats') return { title: 'Sniffed Stream', qualities: [{ value: 'best', label: 'Best' }, { value: 720, label: '720p' }], mergingAvailable: true };
      return { ok: true };
    },
    chrome: {
      runtime: {
        onInstalled: { addListener() {} },
        onMessage: { addListener(fn) { messageListener = fn; } },
        openOptionsPage() {}
      },
      contextMenus: { create() {}, removeAll(cb) { cb?.(); }, onClicked: { addListener() {} } },
      action: { setBadgeBackgroundColor: async () => {}, setBadgeText: async () => {}, onClicked: { addListener() {} } },
      storage: { local: { get: async d => d } },
      tabs: { create: async () => {}, onRemoved: { addListener() {} } },
      webRequest: {
        onBeforeSendHeaders: { addListener(fn) { beforeSendListener = fn; } },
        onHeadersReceived: { addListener(fn) { headersListener = fn; } }
      }
    }
  };
  runInNewContext(script, context);

  beforeSendListener({
    requestId: 'req-1',
    tabId: 42,
    requestHeaders: [{ name: 'Referer', value: 'https://play.playkrx18.site/play/abc' }]
  });
  headersListener({
    requestId: 'req-1',
    tabId: 42,
    statusCode: 200,
    url: 'https://edge.cdn.test/stream?id=999',
    responseHeaders: [{ name: 'Content-Type', value: 'application/vnd.apple.mpegurl' }]
  });
  // Master playlist (small) should outrank larger variant playlist, and small fMP4/ad chunks are filtered out.
  headersListener({
    requestId: 'req-2',
    tabId: 42,
    statusCode: 200,
    url: 'https://surrit.com/abc/video.m3u8',
    responseHeaders: [{ name: 'Content-Type', value: 'application/vnd.apple.mpegurl' }, { name: 'Content-Length', value: '73000' }]
  });
  headersListener({
    requestId: 'req-3',
    tabId: 42,
    statusCode: 200,
    url: 'https://surrit.com/abc/playlist.m3u8',
    responseHeaders: [{ name: 'Content-Type', value: 'application/vnd.apple.mpegurl' }, { name: 'Content-Length', value: '569' }]
  });
  headersListener({
    requestId: 'req-4',
    tabId: 42,
    statusCode: 200,
    url: 'https://surrit.com/abc/217882034_240p_h264_654_seg.mp4',
    responseHeaders: [{ name: 'Content-Type', value: 'video/mp4' }, { name: 'Content-Length', value: '144600' }]
  });
  headersListener({
    requestId: 'req-5',
    tabId: 42,
    statusCode: 200,
    url: 'https://ads.example.test/9552-0-300x250.medium.mp4',
    responseHeaders: [{ name: 'Content-Type', value: 'video/mp4' }, { name: 'Content-Length', value: '387600' }]
  });

  const tabMedia = await new Promise(resolve => messageListener({ type: 'get-tab-media' }, { tab: { id: 42 } }, resolve));
  assert.equal(tabMedia.ok, true);
  assert.equal(tabMedia.streams.length, 3);
  assert.equal(tabMedia.streams[0].url, 'https://surrit.com/abc/playlist.m3u8');

  const formats = await new Promise(resolve => messageListener({
    type: 'video-formats',
    url: 'https://play.playkrx18.site/play/abc',
    mediaUrl: 'https://surrit.com/abc/video.m3u8',
    userAgent: 'FixtureUA'
  }, { tab: { id: 42 } }, resolve));
  assert.equal(formats.ok, true);
  assert.equal(calls[0][0], 'media/formats');
  assert.equal(calls[0][1].mediaUrl, 'https://surrit.com/abc/playlist.m3u8');
  assert.equal(calls[0][1].referer, undefined);
});

test('webRequest sniffer catches 206 partial-range extensionless MP4s with Origin/Referer and ignores init segments', async () => {
  const calls = [];
  let messageListener;
  let beforeSendListener;
  let headersListener;
  const script = (await readFile(new URL('../extension/background.js', import.meta.url), 'utf8'))
    .replace("import { api } from './connection.js';", '');
  const context = {
    URL, Date, Set, Map, console,
    api: async (path, body) => { calls.push([path, body]); return { ok: true, id: 'job-cdn' }; },
    chrome: {
      runtime: { onInstalled: { addListener() {} }, onMessage: { addListener(fn) { messageListener = fn; } }, openOptionsPage() {} },
      contextMenus: { create() {}, removeAll(cb) { cb?.(); }, onClicked: { addListener() {} } },
      action: { setBadgeBackgroundColor: async () => {}, setBadgeText: async () => {}, onClicked: { addListener() {} } },
      storage: { local: { get: async d => d } },
      tabs: { create: async () => {}, onRemoved: { addListener() {} } },
      webRequest: {
        onBeforeSendHeaders: { addListener(fn) { beforeSendListener = fn; } },
        onHeadersReceived: { addListener(fn) { headersListener = fn; } }
      }
    }
  };
  runInNewContext(script, context);

  beforeSendListener({
    requestId: 'dood-1',
    tabId: 77,
    requestHeaders: [
      { name: 'Referer', value: 'https://dood.example.test/e/abc123' },
      { name: 'Origin', value: 'https://dood.example.test' }
    ]
  });
  // Range probe where Content-Length is small (64 KB) while Content-Range total is 500 MB
  headersListener({
    requestId: 'dood-1',
    tabId: 77,
    type: 'media',
    statusCode: 206,
    url: 'https://cdn99.example.test/u5kj89hash?token=xyz',
    responseHeaders: [
      { name: 'Content-Type', value: 'application/octet-stream' },
      { name: 'Content-Length', value: '65536' },
      { name: 'Content-Range', value: 'bytes 0-65535/524288000' }
    ]
  });
  // DASH init segment must be ignored
  headersListener({
    requestId: 'init-1',
    tabId: 77,
    statusCode: 206,
    url: 'https://cdn99.example.test/init-v1.mp4',
    responseHeaders: [
      { name: 'Content-Type', value: 'video/mp4' },
      { name: 'Content-Range', value: 'bytes 0-1200/1200' }
    ]
  });

  const media = await new Promise(resolve => messageListener({ type: 'get-tab-media', tabId: 77 }, {}, resolve));
  assert.equal(media.streams.length, 1);
  assert.equal(media.streams[0].kind, 'video');
  assert.equal(media.streams[0].size, 524288000);
  assert.equal(media.streams[0].referer, 'https://dood.example.test/e/abc123');
  assert.equal(media.streams[0].origin, 'https://dood.example.test');
});

test('toolbar pidm-open uses cross-frame sniffed streams and downloads extensionless MP4 directly with Origin/Referer', async () => {
  const script = await readFile(new URL('../extension/content.js', import.meta.url), 'utf8');
  const sent = [];
  const sandbox = contentContext(async message => {
    sent.push(message);
    if (message.type === 'get-tab-media') {
      return {
        ok: true,
        streams: [{
          url: 'https://cdn99.example.test/hash999?token=ok',
          kind: 'video',
          ext: 'mp4',
          label: 'MP4 video',
          host: 'cdn99.example.test',
          size: 400000000,
          referer: 'https://lulu.example.test/e/99',
          origin: 'https://lulu.example.test'
        }]
      };
    }
    if (message.type === 'video-formats') return { ok: false, error: 'Unsupported URL', streams: sent.find(m => m.type === 'get-tab-media') ? [{ url: 'https://cdn99.example.test/hash999?token=ok', kind: 'video', ext: 'mp4', label: 'MP4 video', host: 'cdn99.example.test', size: 400000000, referer: 'https://lulu.example.test/e/99', origin: 'https://lulu.example.test' }] : [] };
    if (message.type === 'download-url') return { ok: true, id: 'job-direct-vid' };
    return { ok: true };
  }, []);
  sandbox.context.document.title = 'Anime Ep 12 — Watch';
  runInNewContext(script, sandbox.context);

  const overlay = sandbox.created[5];
  await sandbox.runtimeListener({ type: 'pidm-open', url: 'https://watch.example.test/ep-12' });
  await flush();
  assert.equal(overlay.style.display, 'flex', 'Toolbar click must open Video Dialog when iframe stream was sniffed');
  const bodyEl = overlay.querySelector('.pidm-body');
  const actions = findFirst(bodyEl, '.pidm-actions');
  const dlBtn = actions.children.find(c => c.textContent === 'Download video file');
  assert.ok(dlBtn, 'Extensionless video/mp4 stream must offer direct multi-segment Download video file');
  await dlBtn.listeners.click[0]();
  await flush();
  const dl = sent.find(m => m.type === 'download-url');
  assert.equal(dl.url, 'https://cdn99.example.test/hash999?token=ok');
  assert.equal(dl.mode, 'auto');
  assert.equal(dl.referer, 'https://lulu.example.test/e/99');
  assert.equal(dl.origin, 'https://lulu.example.test');
  assert.equal(dl.name, 'Anime Ep 12 — Watch.mp4');
});

test('extension popup displays detected page media streams and triggers 1-click downloads with headers', async () => {
  const html = await readFile(new URL('../extension/popup.html', import.meta.url), 'utf8');
  assert.match(html, /id="page-media-section"/);
  assert.match(html, /id="popup-media"/);
  assert.match(html, /id="btn-scan-page"/);

  const script = (await readFile(new URL('../extension/popup.js', import.meta.url), 'utf8'))
    .replace("import { connect, api } from './connection.js';", '');
  const sent = [];
  const selectors = new Map();
  const makeNode = (id = '') => {
    const node = {
      id, textContent: '', title: '', className: '', hidden: false, disabled: false, children: [], listeners: {},
      style: {}, innerHTML: '',
      append(...kids) { node.children.push(...kids); },
      replaceChildren(...kids) { node.children = kids; },
      addEventListener(evt, fn) { (node.listeners[evt] ||= []).push(fn); }
    };
    return node;
  };
  for (const id of [
    'conn-pill', 'conn-text', 'stat-speed', 'stat-active', 'stat-queued', 'total-count',
    'popup-jobs', 'popup-empty', 'page-media-section', 'media-count', 'popup-media',
    'btn-scan-page', 'btn-open-manager', 'btn-reconnect', 'btn-open-settings'
  ]) {
    selectors.set(`#${id}`, makeNode(id));
  }
  const ctx = {
    URL,
    setInterval: () => 1,
    clearInterval: () => {},
    navigator: { userAgent: 'PopupUA' },
    window: { addEventListener() {}, close() {} },
    document: {
      querySelector: sel => selectors.get(sel) || null,
      createElement: () => makeNode()
    },
    api: async path => path === 'stats' ? { speed: 0, totals: { downloading: 0, queued: 0 } } : [],
    connect: async () => {},
    chrome: {
      tabs: { query: async () => [{ id: 12, url: 'https://watch.example.test/show', title: 'Show Ep 3' }] },
      runtime: {
        openOptionsPage() {},
        sendMessage: async msg => {
          sent.push(msg);
          if (msg.type === 'get-tab-media') {
            return {
              ok: true,
              streams: [{
                url: 'https://voe.cdn.test/hls/master.m3u8',
                kind: 'hls',
                ext: 'mp4',
                label: 'HLS master (.m3u8)',
                host: 'voe.cdn.test',
                size: null,
                referer: 'https://voe.sx/e/123',
                origin: 'https://voe.sx'
              }]
            };
          }
          if (msg.type === 'download-url') return { ok: true, id: 'popup-dl-1' };
          return { ok: true };
        }
      }
    }
  };
  runInNewContext(script, ctx);
  await flush();

  const mediaSection = selectors.get('#page-media-section');
  const mediaList = selectors.get('#popup-media');
  assert.equal(mediaSection.hidden, false);
  assert.equal(selectors.get('#media-count').textContent, '1 stream');
  assert.equal(mediaList.children.length, 1);

  const card = mediaList.children[0];
  const dlBtn = card.children[0].children[2].children[1];
  await dlBtn.listeners.click[0]();
  const dl = sent.find(m => m.type === 'download-url');
  assert.ok(dl);
  assert.equal(dl.mediaUrl, 'https://voe.cdn.test/hls/master.m3u8');
  assert.equal(dl.referer, 'https://voe.sx/e/123');
  assert.equal(dl.origin, 'https://voe.sx');
  assert.equal(dl.userAgent, 'PopupUA');
  assert.equal(dl.mode, 'video');
});

test('webRequest sniffer ranks multi-res/_TPL_ masters and higher-res streams above 440x240 low variants', async () => {
  let messageListener;
  let headersListener;
  const script = (await readFile(new URL('../extension/background.js', import.meta.url), 'utf8'))
    .replace("import { api } from './connection.js';", '');
  const context = {
    URL, Date, Set, Map, console,
    api: async () => ({}),
    chrome: {
      runtime: { onInstalled: { addListener() {} }, onMessage: { addListener(fn) { messageListener = fn; } }, openOptionsPage() {} },
      contextMenus: { create() {}, removeAll(cb) { cb?.(); }, onClicked: { addListener() {} } },
      action: { setBadgeBackgroundColor: async () => {}, setBadgeText: async () => {}, onClicked: { addListener() {} } },
      storage: { local: { get: async d => d } },
      tabs: { create: async () => {}, onRemoved: { addListener() {} } },
      webRequest: {
        onBeforeSendHeaders: { addListener() {} },
        onHeadersReceived: { addListener(fn) { headersListener = fn; } }
      }
    }
  };
  runInNewContext(script, context);

  headersListener({
    requestId: 'r-240',
    tabId: 88,
    statusCode: 200,
    url: 'https://xvacdn77.example.test/hls/440x240.mp4.m3u8',
    responseHeaders: [{ name: 'Content-Type', value: 'application/vnd.apple.mpegurl' }, { name: 'Content-Length', value: '8000' }]
  });
  headersListener({
    requestId: 'r-720',
    tabId: 88,
    statusCode: 200,
    url: 'https://xvacdn77.example.test/hls/1280x720.mp4.m3u8',
    responseHeaders: [{ name: 'Content-Type', value: 'application/vnd.apple.mpegurl' }, { name: 'Content-Length', value: '8000' }]
  });
  headersListener({
    requestId: 'r-tpl',
    tabId: 88,
    statusCode: 200,
    url: 'https://xvacdn77.example.test/hls/multi=440x240:240p:,1280x720:720p:/_TPL_.mp4.m3u8',
    responseHeaders: [{ name: 'Content-Type', value: 'application/vnd.apple.mpegurl' }, { name: 'Content-Length', value: '12000' }]
  });

  const media = await new Promise(resolve => messageListener({ type: 'get-tab-media', tabId: 88 }, {}, resolve));
  assert.equal(media.streams.length, 3);
  assert.match(media.streams[0].url, /_TPL_\.mp4\.m3u8/);
  assert.match(media.streams[1].url, /1280x720\.mp4\.m3u8/);
  assert.match(media.streams[2].url, /440x240\.mp4\.m3u8/);
});

test('main_frame navigation clears stale tabMedia so expired 410 stream URLs are evicted on reload', async () => {
  let messageListener;
  let beforeRequestListener;
  let headersListener;
  const script = (await readFile(new URL('../extension/background.js', import.meta.url), 'utf8'))
    .replace("import { api } from './connection.js';", '');
  const context = {
    URL, Date, Set, Map, console,
    api: async () => ({}),
    chrome: {
      runtime: { onInstalled: { addListener() {} }, onMessage: { addListener(fn) { messageListener = fn; } }, openOptionsPage() {} },
      contextMenus: { create() {}, removeAll(cb) { cb?.(); }, onClicked: { addListener() {} } },
      action: { setBadgeBackgroundColor: async () => {}, setBadgeText: async () => {}, onClicked: { addListener() {} } },
      storage: { local: { get: async d => d } },
      tabs: { create: async () => {}, onRemoved: { addListener() {} } },
      webRequest: {
        onBeforeRequest: { addListener(fn) { beforeRequestListener = fn; } },
        onBeforeSendHeaders: { addListener() {} },
        onHeadersReceived: { addListener(fn) { headersListener = fn; } }
      }
    }
  };
  runInNewContext(script, context);

  headersListener({
    requestId: 'old-1',
    tabId: 55,
    statusCode: 200,
    url: 'https://cdn.example.test/old/master.m3u8',
    responseHeaders: [{ name: 'Content-Type', value: 'application/vnd.apple.mpegurl' }]
  });
  let media = await new Promise(resolve => messageListener({ type: 'get-tab-media', tabId: 55 }, {}, resolve));
  assert.equal(media.streams.length, 1);

  beforeRequestListener({ tabId: 55, type: 'main_frame', frameId: 0, url: 'https://example.test/new-video' });
  media = await new Promise(resolve => messageListener({ type: 'get-tab-media', tabId: 55 }, {}, resolve));
  assert.equal(media.streams.length, 0);
});
