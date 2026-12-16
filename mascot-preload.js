const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('mascotApi', {
  onState: cb => ipcRenderer.on('m-state', (_e, s) => cb(s)),
  grab: () => ipcRenderer.send('m-grab'),
  ping: () => ipcRenderer.send('m-ping'),
  drop: () => ipcRenderer.send('m-drop'),
  hover: v => ipcRenderer.send('m-hover', v),
  ignore: v => ipcRenderer.send('m-ignore', v)
});
