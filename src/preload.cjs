const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('pidm', {
  window(action) {
    return ipcRenderer.invoke('pidm:window', action);
  },
  pickDirectory() {
    return ipcRenderer.invoke('pidm:pick-directory');
  },
  openSettings() {
    return ipcRenderer.invoke('pidm:open-settings');
  },
  onOpenSettings(callback) {
    ipcRenderer.on('pidm:open-settings', () => callback());
  },
  onMaximized(callback) {
    ipcRenderer.on('pidm:maximized', (event, maximized) => callback(Boolean(maximized)));
  }
});
