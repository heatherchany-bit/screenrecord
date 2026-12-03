const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  getConfig: () => ipcRenderer.invoke('get-config'),
  saveConfig: (config) => ipcRenderer.invoke('save-config', config),
  startSharing: (config) => ipcRenderer.invoke('start-sharing', config),
  onStatus: (callback) => ipcRenderer.on('status', (event, status) => callback(status)),
  onError: (callback) => ipcRenderer.on('error', (event, err) => callback(err))
});
