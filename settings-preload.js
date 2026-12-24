const { contextBridge, ipcRenderer, webUtils } = require('electron');
contextBridge.exposeInMainWorld('settingsApi', {
  get: () => ipcRenderer.invoke('settings-get'),
  set: (k, v) => ipcRenderer.send('settings-set', k, v),
  onData: cb => ipcRenderer.on('settings-data', (_e, d) => cb(d)),
  pickBg: () => ipcRenderer.invoke('bg-pick'),
  addBgFiles: files => ipcRenderer.invoke('bg-add-files', Array.from(files || []).map(f => {
    try { return webUtils.getPathForFile(f); } catch { return ''; }
  }).filter(Boolean)),
  removeBg: id => ipcRenderer.invoke('bg-remove', id),
  optimizeBgs: () => ipcRenderer.invoke('bg-optimize-all'),
  cancelBgJob: () => ipcRenderer.send('bg-cancel-job'),
  onBgProgress: cb => ipcRenderer.on('bg-progress', (_e, p) => cb(p)),
  openBgDir: () => ipcRenderer.send('bg-open-dir')
});
