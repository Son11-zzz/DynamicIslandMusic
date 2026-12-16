const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('settingsApi', {
  get: () => ipcRenderer.invoke('settings-get'),
  set: (k, v) => ipcRenderer.send('settings-set', k, v),
  onData: cb => ipcRenderer.on('settings-data', (_e, d) => cb(d))
});
