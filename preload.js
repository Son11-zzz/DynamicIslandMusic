const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('musicApi', {
  onMedia: cb => ipcRenderer.on('media', (_e, m) => cb(m)),
  onSettings: cb => ipcRenderer.on('settings', (_e, s) => cb(s)),
  onLyrics: cb => ipcRenderer.on('lyrics', (_e, l) => cb(l)),
  control: cmd => ipcRenderer.send('control', cmd),
  like: () => ipcRenderer.send('like'),
  openSettings: () => ipcRenderer.send('open-settings'),
  islandDragStart: () => ipcRenderer.send('island-drag-start'),
  islandDragPing: () => ipcRenderer.send('island-drag-ping'),
  islandDragEnd: () => ipcRenderer.send('island-drag-end'),
  islandState: s => ipcRenderer.send('island-state', s),
  onCollapse: cb => ipcRenderer.on('collapse', () => cb()),
  onMascotHover: cb => ipcRenderer.on('mascot-hover', (_e, v) => cb(v)),
  setVisible: v => ipcRenderer.send('visible', v),
  setIgnore: v => ipcRenderer.send('ignore', v)
});
