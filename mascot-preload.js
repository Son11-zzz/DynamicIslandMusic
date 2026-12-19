const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('mascotApi', {
  onState: cb => ipcRenderer.on('m-state', (_e, s) => cb(s)),
  onAtlas: cb => ipcRenderer.on('m-atlas', (_e, a) => cb(a)),
  grab: () => ipcRenderer.send('m-grab'),
  ping: () => ipcRenderer.send('m-ping'),
  drop: () => ipcRenderer.send('m-drop'),
  recall: () => ipcRenderer.send('m-recall'),
  hover: v => ipcRenderer.send('m-hover', v),
  ignore: v => ipcRenderer.send('m-ignore', v),
  action: name => ipcRenderer.send('m-action', name)
});
