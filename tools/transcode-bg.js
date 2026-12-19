// One-off helper: shrink a big background video into a small looping webm for the pill.
// usage: npx electron tools/transcode-bg.js <input.mp4> <output.webm> [width=768] [height=416] [fps=24] [kbps=1400]
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const [inp, out, W = '768', H = '416', FPS = '24', KBPS = '1400'] = process.argv.slice(2);
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { nodeIntegration: true, contextIsolation: false, webSecurity: false, backgroundThrottling: false } });
  await win.loadURL('data:text/html,<body></body>');
  const bytes = await win.webContents.executeJavaScript(`new Promise(async (resolve, reject) => {
    try {
      const W = ${+W}, H = ${+H}, FPS = ${+FPS};
      const v = document.createElement('video'); v.muted = true; v.src = ${JSON.stringify('file:///' + inp.replace(/\\/g, '/'))};
      await new Promise((r, j) => { v.onloadedmetadata = r; v.onerror = () => j(new Error('cannot load video')); });
      const c = document.createElement('canvas'); c.width = W; c.height = H; const x = c.getContext('2d');
      const rec = new MediaRecorder(c.captureStream(FPS), { mimeType: 'video/webm;codecs=vp9', videoBitsPerSecond: ${+KBPS} * 1000 });
      const chunks = []; rec.ondataavailable = e => e.data.size && chunks.push(e.data);
      rec.onstop = async () => resolve(Array.from(new Uint8Array(await new Blob(chunks).arrayBuffer())));
      const sc = Math.max(W / v.videoWidth, H / v.videoHeight), dw = v.videoWidth * sc, dh = v.videoHeight * sc;
      const draw = () => { x.drawImage(v, (W - dw) / 2, (H - dh) / 2, dw, dh); if (!v.ended) setTimeout(draw, 1000 / FPS); };
      v.onended = () => setTimeout(() => rec.stop(), 300);
      rec.start(1000); await v.play(); draw();
    } catch (e) { reject(e); }
  })`);
  fs.writeFileSync(out, Buffer.from(bytes));
  console.log('wrote', out, (bytes.length / 1048576).toFixed(2) + ' MB');
  app.quit();
}).catch(e => { console.error(e); app.exit(1); });
