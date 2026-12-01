import { connect, api } from './connection.js';

const statusEl = document.querySelector('#status');
const retryBtn = document.querySelector('#reconnect');
const headerConnPill = document.querySelector('#header-conn-pill');
const headerConnText = document.querySelector('#header-conn-text');
const connStatusPill = document.querySelector('#conn-status-pill');
const connStatusLabel = document.querySelector('#conn-status-label');
const btnLaunchDesktop = document.querySelector('#btn-launch-desktop');

const setIntegration = document.querySelector('#set-integration-enabled');
const setNotifications = document.querySelector('#set-notifications');
const setMediaHover = document.querySelector('#set-media-hover');
const setLinkHover = document.querySelector('#set-link-hover');
const setInterception = document.querySelector('#set-interception-enabled');
const setShowConfirm = document.querySelector('#set-show-confirm');
const setAutoDownload = document.querySelector('#set-auto-download');
const setSupportedTypes = document.querySelector('#set-supported-types');
const setExcludedTypes = document.querySelector('#set-excluded-types');
const setExcludedSites = document.querySelector('#set-excluded-sites');

const btnSave = document.querySelector('#btn-save');
const btnReset = document.querySelector('#btn-reset');
const saveIndicator = document.querySelector('#save-indicator');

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

// Tab switching
document.querySelectorAll('.nav-tab').forEach(tab => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.nav-tab').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('.tab-pane').forEach(p => p.classList.remove('active'));
    tab.classList.add('active');
    const pane = document.querySelector(`#pane-${tab.dataset.tab}`);
    if (pane) pane.classList.add('active');
  });
});

async function checkConnection() {
  if (retryBtn) retryBtn.disabled = true;
  if (statusEl) statusEl.textContent = 'Connecting to PIDM…';
  if (connStatusLabel) connStatusLabel.textContent = 'Connecting…';
  if (headerConnText) headerConnText.textContent = 'Connecting…';

  try {
    await connect();
    if (statusEl) statusEl.textContent = 'Connected. Keep PIDM running to handle downloads.';
    if (retryBtn) retryBtn.textContent = 'Check Connection';
    if (headerConnPill) headerConnPill.className = 'status-pill online';
    if (headerConnText) headerConnText.textContent = 'Connected';
    if (connStatusPill) connStatusPill.className = 'status-pill large online';
    if (connStatusLabel) connStatusLabel.textContent = 'Connected to PIDM';
  } catch (error) {
    if (statusEl) statusEl.textContent = error.message;
    if (headerConnPill) headerConnPill.className = 'status-pill offline';
    if (headerConnText) headerConnText.textContent = 'Offline';
    if (connStatusPill) connStatusPill.className = 'status-pill large offline';
    if (connStatusLabel) connStatusLabel.textContent = 'Disconnected';
  } finally {
    if (retryBtn) retryBtn.disabled = false;
  }
}

async function loadSettings() {
  const stored = await chrome.storage.local.get(DEFAULT_SETTINGS);
  if (setIntegration) setIntegration.checked = stored.integrationEnabled ?? DEFAULT_SETTINGS.integrationEnabled;
  if (setNotifications) setNotifications.checked = stored.notifications ?? DEFAULT_SETTINGS.notifications;
  if (setMediaHover) setMediaHover.checked = stored.mediaHover ?? DEFAULT_SETTINGS.mediaHover;
  if (setLinkHover) setLinkHover.checked = stored.linkHover ?? DEFAULT_SETTINGS.linkHover;
  if (setInterception) setInterception.checked = stored.interceptionEnabled ?? DEFAULT_SETTINGS.interceptionEnabled;
  if (setShowConfirm) setShowConfirm.checked = stored.showConfirm ?? DEFAULT_SETTINGS.showConfirm;
  if (setAutoDownload) setAutoDownload.checked = stored.autoDownload ?? DEFAULT_SETTINGS.autoDownload;
  if (setSupportedTypes) setSupportedTypes.value = stored.supportedTypes ?? DEFAULT_SETTINGS.supportedTypes;
  if (setExcludedTypes) setExcludedTypes.value = stored.excludedTypes ?? DEFAULT_SETTINGS.excludedTypes;
  if (setExcludedSites) setExcludedSites.value = stored.excludedSites ?? DEFAULT_SETTINGS.excludedSites;
}

async function saveSettings() {
  const updated = {
    integrationEnabled: setIntegration ? setIntegration.checked : true,
    notifications: setNotifications ? setNotifications.checked : true,
    mediaHover: setMediaHover ? setMediaHover.checked : true,
    linkHover: setLinkHover ? setLinkHover.checked : true,
    interceptionEnabled: setInterception ? setInterception.checked : true,
    showConfirm: setShowConfirm ? setShowConfirm.checked : true,
    autoDownload: setAutoDownload ? setAutoDownload.checked : false,
    supportedTypes: setSupportedTypes ? setSupportedTypes.value.trim() : '*',
    excludedTypes: setExcludedTypes ? setExcludedTypes.value.trim() : '',
    excludedSites: setExcludedSites ? setExcludedSites.value.trim() : ''
  };
  await chrome.storage.local.set(updated);
  if (saveIndicator) {
    saveIndicator.hidden = false;
    setTimeout(() => { saveIndicator.hidden = true; }, 2500);
  }
}

async function resetSettings() {
  await chrome.storage.local.set(DEFAULT_SETTINGS);
  await loadSettings();
  if (saveIndicator) {
    saveIndicator.textContent = 'Defaults restored ✓';
    saveIndicator.hidden = false;
    setTimeout(() => {
      saveIndicator.hidden = true;
      saveIndicator.textContent = 'Settings saved ✓';
    }, 2500);
  }
}

if (retryBtn) retryBtn.addEventListener('click', () => { void checkConnection(); });
if (btnSave) btnSave.addEventListener('click', () => { void saveSettings(); });
if (btnReset) btnReset.addEventListener('click', () => { void resetSettings(); });
if (btnLaunchDesktop) btnLaunchDesktop.addEventListener('click', async () => {
  try {
    await api('browser/open-manager', {});
  } catch {
    chrome.tabs.create({ url: 'http://127.0.0.1:17341/' });
  }
});

await loadSettings();
await checkConnection();
