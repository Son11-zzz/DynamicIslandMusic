const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('workerApi', {
  onJob: cb => ipcRenderer.on('worker-job', (_e, job) => cb(job)),
  onCancel: cb => ipcRenderer.on('worker-cancel', (_e, jobId) => cb(jobId)),
  chunk: (jobId, u8) => ipcRenderer.invoke('worker-chunk', jobId, u8),
  thumb: (jobId, u8) => ipcRenderer.invoke('worker-thumb', jobId, u8),
  progress: (jobId, pct) => ipcRenderer.send('worker-progress', jobId, pct),
  done: (jobId, info) => ipcRenderer.send('worker-done', jobId, info),
  fail: (jobId, err) => ipcRenderer.send('worker-fail', jobId, err)
});
