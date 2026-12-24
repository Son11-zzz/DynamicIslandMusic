const { app, BrowserWindow, Tray, Menu, ipcMain, screen, nativeImage, globalShortcut, shell, dialog, protocol } = require('electron');
const { spawn } = require('child_process');
const { Readable } = require('stream');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

// ---- memory / CPU savers (must run before app is ready) ----
if (!process.env.ISLAND_GPU) app.disableHardwareAcceleration();               // no GPU process; plain 2D UI doesn't need it
app.commandLine.appendSwitch('js-flags', '--max-old-space-size=32 --lite-mode');
app.commandLine.appendSwitch('in-process-gpu');                               // GPU work runs inside the main process
app.commandLine.appendSwitch('enable-features', 'NetworkServiceInProcess2');  // no separate network utility process
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion,Translate,MediaRouter,AutofillServerCommunication,OptimizationHints');
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');
app.commandLine.appendSwitch('no-pings');
app.commandLine.appendSwitch('disable-sync');
app.commandLine.appendSwitch('disable-spell-checking');
app.commandLine.appendSwitch('renderer-process-limit', '1');
app.setAppUserModelId('com.son11zzz.xs');

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }   // second launch: hand over to the running instance and stop here

protocol.registerSchemesAsPrivileged([
  { scheme: 'xsbg', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } }
]);

// asar-safe path for files that must exist on disk (media.exe is unpacked by electron-builder)
const unpacked = p => path.join(__dirname.replace('app.asar', 'app.asar.unpacked'), p);
const ICON = path.join(__dirname, 'assets', 'xs.ico');

// ---------- geometry (CSS px at scale 1; everything is multiplied by settings.scale) ----------
const G = { W: 440, H: 230, TOP: 6, PAD_X: 12, CMP_W: 232, CMP_H: 34, PEEK_W: 356, PEEK_H: 68, EXP_W: 384, EXP_H: 208 };
const PRESETS = ['top-left', 'top-center', 'top-right', 'bottom-left', 'bottom-center', 'bottom-right'];
const PRESET_LABELS = { 'top-left': 'Góc trái trên', 'top-center': 'Giữa trên', 'top-right': 'Góc phải trên', 'bottom-left': 'Góc trái dưới', 'bottom-center': 'Giữa dưới', 'bottom-right': 'Góc phải dưới' };
let win, tray, helper, quitting = false, mascot, settingsWin = null;
const island = { state: 'hidden', playing: false, accent: '#d97757' };
let anchor = { x: 'center', y: 'top' };
const toIsland = (ch, p) => { if (win && !win.isDestroyed()) win.webContents.send(ch, p); };
const createMascot = require('./mascot-main');
const lyrics = require('./lyrics');
const updater = require('./updater');
let last = null, cachedArt = '', buf = '';

// ---------- settings ----------
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
const DEFAULTS = { alwaysShow: false, theme: 'dark', scale: 1, mascot: true, mascotType: 'samurai', mascotScale: 1, lyrics: true, display: 'primary', islandPreset: 'top-center', islandPos: undefined, favorites: [], bg: '', bgMode: 'default', bgPos: {}, bgConverted: {} };
let settings = { ...DEFAULTS };
function loadSettings() { try { settings = { ...settings, ...JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) }; } catch {} }
function saveSettings() {             // atomic: write a temp file then rename, so a crash can't corrupt settings/favourites
  const f = settingsFile(), tmp = f + '.tmp';
  try { fs.writeFileSync(tmp, JSON.stringify(settings)); fs.renameSync(tmp, f); } catch {}
}
const S = () => Math.min(1.5, Math.max(0.7, +settings.scale || 1));
const W = () => Math.round(G.W * S()), H = () => Math.round(G.H * S());
const BG_DIR = path.join(__dirname, 'assets', 'backgrounds');
const BG_EXT = /\.(svg|png|apng|jpe?g|webp|gif|avif|bmp|webm|mp4)$/i;
const BG_IMPORT_EXT = /\.(svg|png|apng|jpe?g|webp|gif|avif|bmp|webm|mp4|mov|m4v)$/i;
const BG_VIDEO_EXT = /\.(webm|mp4|mov|m4v)$/i;
const BG_MAX_IMG_BYTES = 50 * 1024 * 1024;
const BG_MAX_VID_BYTES = 200 * 1024 * 1024;
const BG_WEBM_DIRECT_MAX = 4 * 1024 * 1024;
const BG_MIME = { '.png': 'image/png', '.apng': 'image/apng', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.avif': 'image/avif', '.bmp': 'image/bmp', '.webm': 'video/webm', '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.m4v': 'video/mp4' };
const userBgDir = () => path.join(app.getPath('userData'), 'backgrounds');
const userThumbDir = () => path.join(userBgDir(), '.thumbs');
const userOriginalsDir = () => path.join(userBgDir(), 'Video gốc');   // sub-folder: never listed as a background
const listDirBgs = dir => { try { return fs.readdirSync(dir).filter(f => BG_EXT.test(f)).sort((a, b) => a.localeCompare(b)); } catch { return []; } };
const listBackgrounds = () => listDirBgs(BG_DIR);
const listUserBackgrounds = () => listDirBgs(userBgDir());
const bgFilePath = id => (!id || typeof id !== 'string') ? '' : (id.startsWith('user:') ? path.join(userBgDir(), id.slice(5)) : path.join(BG_DIR, id));
const isValidBg = id => {
  if (!id || typeof id !== 'string') return false;
  if (id.startsWith('user:')) return listUserBackgrounds().includes(id.slice(5));
  return listBackgrounds().includes(id);
};
const bgValue = () => isValidBg(settings.bg) ? settings.bg : '';
let bgJobRunning = false, lastFocusBgSig = '';
let workerWin = null, workerIdleTimer = null, workerSeq = 0, activeWorkerJob = null;
const workerSrcMap = new Map();
const thumbQueue = [];
let thumbQueueRunning = false;

const fmtMB = b => (b / 1048576).toFixed(b >= 10485760 ? 1 : 2) + ' MB';
function sendBgProgress(p) {
  if (settingsWin && !settingsWin.isDestroyed()) settingsWin.webContents.send('bg-progress', p);
}
function thumbNameFor(id, stat) {
  const hash = crypto.createHash('sha1').update(`${id}:${stat.size}:${Math.floor(stat.mtimeMs)}`).digest('hex').slice(0, 16);
  return hash + '.jpg';
}
function collectVideoThumbState() {
  const tdir = userThumbDir();
  const thumbs = {}, missing = [];
  const scan = (id, fp) => {
    if (!BG_VIDEO_EXT.test(id)) return;
    let stat;
    try { stat = fs.statSync(fp); } catch { return; }
    if (!stat.isFile() || stat.size <= 0) return;
    const tn = thumbNameFor(id, stat);
    const tp = path.join(tdir, tn);
    if (fs.existsSync(tp)) thumbs[id] = 'xsbg://thumb/' + tn;
    else missing.push({ id, fp, thumbPath: tp });
  };
  for (const f of listUserBackgrounds()) scan('user:' + f, path.join(userBgDir(), f));
  for (const f of listBackgrounds()) scan(f, path.join(BG_DIR, f));
  return { thumbs, missing };
}
// Our own WebM output can still be over the size limit; remember it (id -> size) so it is not offered for conversion again.
function markConverted(id, size) {
  if (!settings.bgConverted || typeof settings.bgConverted !== 'object' || Array.isArray(settings.bgConverted)) settings.bgConverted = {};
  settings.bgConverted[id] = size;
}
const isConverted = (id, size) => !!settings.bgConverted && settings.bgConverted[id] === size;
function listHeavyUserVideos() {
  const out = [];
  const dir = userBgDir();
  for (const f of listUserBackgrounds()) {
    const ext = path.extname(f).toLowerCase();
    if (!BG_VIDEO_EXT.test(f)) continue;
    let stat;
    try { stat = fs.statSync(path.join(dir, f)); } catch { continue; }
    if (ext !== '.webm' || (stat.size > BG_WEBM_DIRECT_MAX && !isConverted('user:' + f, stat.size))) {
      out.push({ id: 'user:' + f, name: f, size: stat.size });
    }
  }
  return out;
}
function clearWorkerIdle() { if (workerIdleTimer) { clearTimeout(workerIdleTimer); workerIdleTimer = null; } }
function scheduleWorkerClose() {
  clearWorkerIdle();
  workerIdleTimer = setTimeout(() => {
    if (!activeWorkerJob && !thumbQueueRunning && workerWin && !workerWin.isDestroyed()) {
      workerWin.destroy(); workerWin = null;
    }
  }, 5000);
}
function ensureWorker() {
  clearWorkerIdle();
  if (workerWin && !workerWin.isDestroyed()) {
    if (workerWin.webContents.isLoading()) {
      return new Promise(resolve => workerWin.webContents.once('did-finish-load', () => resolve(workerWin)));
    }
    return Promise.resolve(workerWin);
  }
  return new Promise((resolve, reject) => {
    workerWin = new BrowserWindow({
      show: false, width: 800, height: 600, skipTaskbar: true, focusable: false,
      webPreferences: { preload: path.join(__dirname, 'bg-worker-preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false, backgroundThrottling: false, devTools: false }
    });
    workerWin.webContents.once('did-finish-load', () => resolve(workerWin));
    workerWin.webContents.once('did-fail-load', (_e, _c, desc) => reject(new Error(desc || 'Worker load failed')));
    workerWin.on('closed', () => { workerWin = null; });
    workerWin.loadURL('xsbg://app/bg-worker.html');
  });
}
function cleanupActiveJob(job, deleteTmp) {
  if (!job) return;
  if (job.srcToken) workerSrcMap.delete(job.srcToken);
  if (job.writeStream) { try { job.writeStream.destroy(); } catch {} job.writeStream = null; }
  if (deleteTmp && job.tmpPath) { try { fs.unlinkSync(job.tmpPath); } catch {} }
}
function runWorkerJob({ type, srcPath, destPath, thumbPath, onProgress }) {
  return new Promise(async (resolve, reject) => {
    const id = ++workerSeq;
    const srcToken = crypto.randomBytes(8).toString('hex');
    workerSrcMap.set(srcToken, srcPath);
    const job = {
      id, type, srcToken, destPath, thumbPath,
      tmpPath: destPath ? destPath + '.tmp' : '',
      writeStream: null, onProgress, cancelled: false,
      resolve, reject
    };
    if (destPath) {
      try {
        fs.mkdirSync(path.dirname(destPath), { recursive: true });
        job.writeStream = fs.createWriteStream(job.tmpPath);
      } catch (e) {
        cleanupActiveJob(job, true);
        return reject(e);
      }
    }
    activeWorkerJob = job;
    try {
      const w = await ensureWorker();
      if (job.cancelled) {
        cleanupActiveJob(job, true);
        if (activeWorkerJob === job) activeWorkerJob = null;
        scheduleWorkerClose();
        return reject(new Error('CANCELLED'));
      }
      w.webContents.send('worker-job', { id, type, srcUrl: 'xsbg://app/src/' + srcToken });
    } catch (e) {
      cleanupActiveJob(job, true);
      if (activeWorkerJob === job) activeWorkerJob = null;
      scheduleWorkerClose();
      reject(e);
    }
  });
}
function cancelWorkerJob() {
  if (!activeWorkerJob) return;
  activeWorkerJob.cancelled = true;
  if (workerWin && !workerWin.isDestroyed()) workerWin.webContents.send('worker-cancel', activeWorkerJob.id);
}
ipcMain.handle('worker-chunk', async (_e, jobId, u8) => {
  const job = activeWorkerJob;
  if (!job || job.id !== jobId || job.cancelled || !job.writeStream) return false;
  try {
    const buf = Buffer.from(u8);
    if (!buf.length) return true;
    await new Promise((res, rej) => job.writeStream.write(buf, err => err ? rej(err) : res()));
    return true;
  } catch { return false; }
});
ipcMain.handle('worker-thumb', async (_e, jobId, u8) => {
  const job = activeWorkerJob;
  if (!job || job.id !== jobId || job.cancelled || !job.thumbPath) return false;
  try {
    const buf = Buffer.from(u8);
    if (!buf.length) return false;
    await fs.promises.mkdir(path.dirname(job.thumbPath), { recursive: true });
    await fs.promises.writeFile(job.thumbPath, buf);
    return true;
  } catch { return false; }
});
ipcMain.on('worker-progress', (_e, jobId, pct) => {
  const job = activeWorkerJob;
  if (job && job.id === jobId && typeof job.onProgress === 'function') job.onProgress(pct);
});
ipcMain.on('worker-done', async (_e, jobId, info) => {
  const job = activeWorkerJob;
  if (!job || job.id !== jobId) return;
  activeWorkerJob = null;
  if (job.srcToken) workerSrcMap.delete(job.srcToken);
  if (job.cancelled) {
    cleanupActiveJob(job, true);
    scheduleWorkerClose();
    job.reject(new Error('CANCELLED'));
    return;
  }
  try {
    if (job.writeStream) {
      const ws = job.writeStream; job.writeStream = null;
      await new Promise((res, rej) => ws.end(err => err ? rej(err) : res()));
      if (job.destPath && job.tmpPath) {
        const st = await fs.promises.stat(job.tmpPath);
        if (!st.size) throw new Error('File WebM xuất ra bị trống');
        await fs.promises.rename(job.tmpPath, job.destPath);
      }
    }
    scheduleWorkerClose();
    job.resolve(info || { ok: true });
  } catch (e) {
    cleanupActiveJob(job, true);
    scheduleWorkerClose();
    job.reject(e);
  }
});
ipcMain.on('worker-fail', (_e, jobId, err) => {
  const job = activeWorkerJob;
  if (!job || job.id !== jobId) return;
  activeWorkerJob = null;
  cleanupActiveJob(job, true);
  scheduleWorkerClose();
  job.reject(new Error(err || 'Lỗi xử lý video'));
});
function queueMissingThumbs(missing) {
  if (!missing || !missing.length) return;
  const seen = new Set(thumbQueue.map(x => x.thumbPath));
  for (const m of missing) {
    if (!seen.has(m.thumbPath)) { thumbQueue.push(m); seen.add(m.thumbPath); }
  }
  drainThumbQueue();
}
async function drainThumbQueue() {
  if (thumbQueueRunning || bgJobRunning || activeWorkerJob) return;
  thumbQueueRunning = true;
  let generated = false;
  while (thumbQueue.length > 0 && !bgJobRunning && !quitting) {
    const item = thumbQueue.shift();
    if (!item || fs.existsSync(item.thumbPath)) continue;
    try {
      await runWorkerJob({ type: 'thumb', srcPath: item.fp, thumbPath: item.thumbPath });
      if (fs.existsSync(item.thumbPath)) generated = true;
    } catch {}
  }
  thumbQueueRunning = false;
  if (generated && !quitting) pushSettingsWin();
  scheduleWorkerClose();
}
function sanitizeBgName(origName, dir, forceExt) {
  const n = path.basename(String(origName || ''));
  const rawExt = path.extname(n);
  const ext = forceExt || rawExt.toLowerCase();
  const base = path.basename(n, rawExt).replace(/[<>:"/\\|?*\x00-\x1f]/g, '').replace(/^[.\s]+|[.\s]+$/g, '') || 'background';
  let cand = base + ext, i = 2;
  while (fs.existsSync(path.join(dir, cand))) cand = `${base} (${i++})${ext}`;
  return cand;
}
async function retryWhileBusy(op) {      // the island may still be streaming the file
  for (let i = 0; ; i++) {
    try { await op(); return true; } catch (e) {
      if (!(e && (e.code === 'EBUSY' || e.code === 'EPERM')) || i >= 3) return false;
      await new Promise(r => setTimeout(r, 120));
    }
  }
}
const unlinkWithRetry = fp => retryWhileBusy(() => fs.promises.unlink(fp).catch(e => { if (e.code !== 'ENOENT') throw e; }));
// The WebM copy is smaller, silent and at most 30 s long, so the user's own file is moved aside, never deleted.
async function keepOriginal(fp) {
  const dir = userOriginalsDir();
  try { await fs.promises.mkdir(dir, { recursive: true }); } catch { return false; }
  return retryWhileBusy(() => fs.promises.rename(fp, path.join(dir, sanitizeBgName(path.basename(fp), dir))));
}
const CUT_NOTE = 'video dài, chỉ lấy 30 giây đầu';
async function waitThumbQueueIdle() {
  while (activeWorkerJob && thumbQueueRunning) await new Promise(r => setTimeout(r, 80));
}
async function importBackgrounds(paths) {
  const added = [], skipped = [], notes = [];
  if (!Array.isArray(paths) || !paths.length) return { added, skipped, notes };
  if (bgJobRunning) return { added, skipped: [{ name: 'Tác vụ khác', reason: 'Đang nén video, vui lòng đợi xong' }], notes };
  bgJobRunning = true;
  const dir = userBgDir(), tdir = userThumbDir();
  try { fs.mkdirSync(dir, { recursive: true }); fs.mkdirSync(tdir, { recursive: true }); } catch {}
  try {
    await waitThumbQueueIdle();
    const total = paths.length;
    for (let i = 0; i < total; i++) {
      const p = paths[i];
      if (typeof p !== 'string' || !p) continue;
      const name = path.basename(p);
      if (!BG_IMPORT_EXT.test(name)) { skipped.push({ name, reason: 'Định dạng không hỗ trợ' }); continue; }
      let stat;
      try { stat = fs.statSync(p); } catch { skipped.push({ name, reason: 'Không đọc được file' }); continue; }
      const isVid = BG_VIDEO_EXT.test(name);
      if (!stat.isFile() || stat.size <= 0) { skipped.push({ name, reason: 'File trống hoặc không hợp lệ' }); continue; }
      if (!isVid && stat.size > BG_MAX_IMG_BYTES) { skipped.push({ name, reason: 'Vượt quá 50 MB' }); continue; }
      if (isVid && stat.size > BG_MAX_VID_BYTES) { skipped.push({ name, reason: 'Vượt quá 200 MB' }); continue; }

      const ext = path.extname(name).toLowerCase();
      const shouldTranscode = isVid && (ext !== '.webm' || stat.size > BG_WEBM_DIRECT_MAX);
      if (shouldTranscode) {
        const destName = sanitizeBgName(name, dir, '.webm');
        const destPath = path.join(dir, destName);
        const tempThumb = path.join(tdir, `tmp_${Date.now()}_${i}.jpg`);
        sendBgProgress({ active: true, label: `Đang chuyển sang WebM: ${name}`, pct: 0, index: i + 1, total });
        try {
          const info = await runWorkerJob({
            type: 'transcode', srcPath: p, destPath, thumbPath: tempThumb,
            onProgress: pct => sendBgProgress({ active: true, label: `Đang chuyển sang WebM: ${name}`, pct, index: i + 1, total })
          });
          const newStat = fs.statSync(destPath);
          const finalThumb = path.join(tdir, thumbNameFor('user:' + destName, newStat));
          if (fs.existsSync(tempThumb)) { try { fs.renameSync(tempThumb, finalThumb); } catch {} }
          markConverted('user:' + destName, newStat.size);
          added.push(destName);
          notes.push(`${fmtMB(stat.size)} → ${fmtMB(newStat.size)}`);
          if (info.cut && !notes.includes(CUT_NOTE)) notes.push(CUT_NOTE);
        } catch (e) {
          try { fs.unlinkSync(tempThumb); } catch {}
          if (e && e.message === 'CANCELLED') {
            skipped.push({ name, reason: 'Đã hủy' });
            break;
          }
          skipped.push({ name, reason: e && e.message ? e.message : 'Lỗi chuyển đổi WebM' });
        }
      } else {
        try {
          const destName = sanitizeBgName(name, dir);
          const destPath = path.join(dir, destName);
          fs.copyFileSync(p, destPath);
          added.push(destName);
        } catch { skipped.push({ name, reason: 'Không thể sao chép file' }); }
      }
    }
  } finally {
    bgJobRunning = false;
    sendBgProgress({ active: false });
    if (added.length > 0) {
      settings.bg = 'user:' + added[0];
      saveSettings();
      toIsland('settings', publicSettings());
    }
    pushSettingsWin();
    drainThumbQueue();
  }
  return { added, skipped, notes };
}
async function optimizeHeavyVideos() {
  if (bgJobRunning) return { added: [], skipped: [{ name: 'Tác vụ khác', reason: 'Đang nén video, vui lòng đợi xong' }], notes: [] };
  const list = listHeavyUserVideos();
  if (!list.length) return { added: [], skipped: [], notes: [] };
  bgJobRunning = true;
  const dir = userBgDir(), tdir = userThumbDir();
  try { fs.mkdirSync(tdir, { recursive: true }); } catch {}
  const added = [], skipped = [], notes = [];
  let totalOld = 0, totalNew = 0, cut = false, kept = 0;
  try {
    await waitThumbQueueIdle();
    const total = list.length;
    for (let i = 0; i < total; i++) {
      const item = list[i];
      const oldPath = path.join(dir, item.name);
      const destName = sanitizeBgName(item.name, dir, '.webm');
      const destPath = path.join(dir, destName);
      const tempThumb = path.join(tdir, `opt_${Date.now()}_${i}.jpg`);
      sendBgProgress({ active: true, label: `Đang tối ưu WebM: ${item.name}`, pct: 0, index: i + 1, total });
      try {
        const info = await runWorkerJob({
          type: 'transcode', srcPath: oldPath, destPath, thumbPath: tempThumb,
          onProgress: pct => sendBgProgress({ active: true, label: `Đang tối ưu WebM: ${item.name}`, pct, index: i + 1, total })
        });
        const newStat = fs.statSync(destPath);
        const newId = 'user:' + destName;
        const finalThumb = path.join(tdir, thumbNameFor(newId, newStat));
        if (fs.existsSync(tempThumb)) { try { fs.renameSync(tempThumb, finalThumb); } catch {} }
        markConverted(newId, newStat.size);
        if (settings.bgPos && settings.bgPos[item.id]) {
          settings.bgPos[newId] = settings.bgPos[item.id];
          delete settings.bgPos[item.id];
        }
        if (settings.bg === item.id) {
          settings.bg = newId;
          saveSettings();
          toIsland('settings', publicSettings());
        } else {
          saveSettings();
        }
        if (await keepOriginal(oldPath)) kept++;
        if (info.cut) cut = true;
        totalOld += item.size;
        totalNew += newStat.size;
        added.push(destName);
      } catch (e) {
        try { fs.unlinkSync(tempThumb); } catch {}
        if (e && e.message === 'CANCELLED') {
          skipped.push({ name: item.name, reason: 'Đã hủy' });
          break;
        }
        skipped.push({ name: item.name, reason: e && e.message ? e.message : 'Lỗi tối ưu' });
      }
    }
    if (added.length > 0) {
      notes.push(`${fmtMB(totalOld)} → ${fmtMB(totalNew)}`);
      if (cut) notes.push(CUT_NOTE);
      notes.push(kept === added.length ? 'video gốc được giữ trong thư mục "Video gốc"' : 'có video gốc chưa chuyển được, vẫn nằm trong thư mục hình nền');
    }
  } finally {
    bgJobRunning = false;
    sendBgProgress({ active: false });
    pushSettingsWin();
    drainThumbQueue();
  }
  return { added, skipped, notes };
}
async function removeUserBackground(id) {
  if (typeof id !== 'string' || !id.startsWith('user:')) return { ok: false };
  const name = id.slice(5);
  if (!name || name !== path.basename(name) || !BG_EXT.test(name)) return { ok: false };
  if (settings.bg === id) {
    settings.bg = '';
    saveSettings();
    toIsland('settings', publicSettings());
  }
  if (settings.bgPos && typeof settings.bgPos === 'object' && id in settings.bgPos) {
    delete settings.bgPos[id];
    saveSettings();
  }
  if (settings.bgConverted && id in settings.bgConverted) { delete settings.bgConverted[id]; saveSettings(); }
  const fp = path.join(userBgDir(), name);
  const ok = await unlinkWithRetry(fp);
  pushSettingsWin();
  return { ok };
}
async function serveFileResponse(req, fp, mime, isVideo) {
  let stat;
  try { stat = await fs.promises.stat(fp); } catch { return new Response('Not found', { status: 404 }); }
  if (!stat.isFile() || stat.size <= 0) return new Response('Not found', { status: 404 });
  const baseHeaders = { 'Content-Type': mime, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache', 'Access-Control-Allow-Origin': '*' };
  const range = req.headers.get('range');
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (!m || (!m[1] && !m[2])) return new Response('Range Not Satisfiable', { status: 416, headers: { 'Content-Range': `bytes */${stat.size}` } });
    let start, end;
    if (!m[1]) {
      const len = Math.min(stat.size, parseInt(m[2], 10));
      start = stat.size - len; end = stat.size - 1;
    } else {
      start = parseInt(m[1], 10);
      end = m[2] ? Math.min(stat.size - 1, parseInt(m[2], 10)) : stat.size - 1;
    }
    if (isNaN(start) || isNaN(end) || start > end || start >= stat.size) {
      return new Response('Range Not Satisfiable', { status: 416, headers: { 'Content-Range': `bytes */${stat.size}` } });
    }
    const stream = Readable.toWeb(fs.createReadStream(fp, { start, end }));
    return new Response(stream, { status: 206, headers: { ...baseHeaders, 'Content-Range': `bytes ${start}-${end}/${stat.size}`, 'Content-Length': String(end - start + 1) } });
  }
  if (!isVideo && stat.size <= 10 * 1024 * 1024) {
    const buf = await fs.promises.readFile(fp);
    return new Response(buf, { status: 200, headers: { ...baseHeaders, 'Content-Length': String(stat.size) } });
  }
  return new Response(Readable.toWeb(fs.createReadStream(fp)), { status: 200, headers: { ...baseHeaders, 'Content-Length': String(stat.size) } });
}
function registerBgProtocol() {
  protocol.handle('xsbg', async req => {
    try {
      const u = new URL(req.url);
      const raw = decodeURIComponent(u.pathname.replace(/^\/+/, ''));
      if (u.hostname === 'app') {
        if (raw === 'bg-worker.html') {
          const buf = await fs.promises.readFile(path.join(__dirname, 'bg-worker.html'));
          return new Response(buf, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': String(buf.length), 'Cache-Control': 'no-cache' } });
        }
        if (raw === 'bg-worker.js') {
          const buf = await fs.promises.readFile(path.join(__dirname, 'bg-worker.js'));
          return new Response(buf, { status: 200, headers: { 'Content-Type': 'application/javascript; charset=utf-8', 'Content-Length': String(buf.length), 'Cache-Control': 'no-cache' } });
        }
        if (raw.startsWith('src/')) {
          const fp = workerSrcMap.get(raw.slice(4));
          if (!fp) return new Response('Not found', { status: 404 });
          const ext = path.extname(fp).toLowerCase();
          const mime = BG_MIME[ext] || 'application/octet-stream';
          return serveFileResponse(req, fp, mime, BG_VIDEO_EXT.test(fp));
        }
        return new Response('Not found', { status: 404 });
      }
      if (u.hostname === 'thumb') {
        const name = path.basename(raw);
        if (!name || name !== raw || !/^[a-f0-9]{16}\.jpg$/i.test(name)) return new Response('Forbidden', { status: 403 });
        const fp = path.join(userThumbDir(), name);
        try {
          const buf = await fs.promises.readFile(fp);
          return new Response(buf, { status: 200, headers: { 'Content-Type': 'image/jpeg', 'Content-Length': String(buf.length), 'Cache-Control': 'public, max-age=31536000, immutable', 'Access-Control-Allow-Origin': '*' } });
        } catch { return new Response('Not found', { status: 404 }); }
      }
      if (u.hostname === 'src') {
        const fp = workerSrcMap.get(raw);
        if (!fp) return new Response('Not found', { status: 404 });
        const ext = path.extname(fp).toLowerCase();
        const mime = BG_MIME[ext] || 'application/octet-stream';
        return serveFileResponse(req, fp, mime, BG_VIDEO_EXT.test(fp));
      }
      if (u.hostname !== 'user') return new Response('Not found', { status: 404 });
      const name = path.basename(raw);
      if (!name || name !== raw || !BG_EXT.test(name)) return new Response('Forbidden', { status: 403 });
      const fp = path.join(userBgDir(), name);
      const ext = path.extname(name).toLowerCase();
      const mime = BG_MIME[ext] || 'application/octet-stream';
      return serveFileResponse(req, fp, mime, ext === '.webm' || ext === '.mp4');
    } catch { return new Response('Bad request', { status: 400 }); }
  });
}
const BG_MODES = ['default', 'original', 'song'];
const bgModeValue = () => BG_MODES.includes(settings.bgMode) ? settings.bgMode : (settings.bgOriginal ? 'original' : 'default');
const clampPct = v => Math.min(100, Math.max(0, Math.round(Number.isFinite(+v) ? +v : 50)));
function bgPosFor(id = bgValue()) {
  const p = id && settings.bgPos && typeof settings.bgPos === 'object' ? settings.bgPos[id] : null;
  return p ? { x: clampPct(p.x), y: clampPct(p.y) } : { x: 50, y: 50 };
}
const publicSettings = () => ({ bg: bgValue(), bgMode: bgModeValue(), bgPos: bgPosFor(), alwaysShow: settings.alwaysShow, theme: settings.theme, scale: S(), lyrics: settings.lyrics, anchorX: anchor.x, anchorY: anchor.y });

// ---------- displays ----------
const displayById = id => screen.getAllDisplays().find(d => String(d.id) === String(id));
function targetDisplay() { return (settings.display !== 'primary' && displayById(settings.display)) || screen.getPrimaryDisplay(); }
function currentDisplay() {
  if (!win || win.isDestroyed()) return targetDisplay();
  const r = islandRect();
  return screen.getDisplayNearestPoint({ x: Math.round(r.left + r.w / 2), y: Math.round(r.top + r.h / 2) });
}
function displayLabel(d, i) {
  const prim = d.id === screen.getPrimaryDisplay().id ? ' (chính)' : '';
  return `Màn hình ${i + 1}${prim} – ${d.size.width}×${d.size.height}`;
}

// ---------- island geometry ----------
function islandSize(st = island.state) {
  const s = S();
  if (st === 'expanded') return { w: G.EXP_W * s, h: G.EXP_H * s };
  if (st === 'peek') return { w: G.PEEK_W * s, h: G.PEEK_H * s };
  return { w: G.CMP_W * s, h: G.CMP_H * s };
}
function islandOffset(st = island.state, ax = anchor.x, ay = anchor.y) {
  const s = S(), { w, h } = islandSize(st);
  const ox = ax === 'left' ? G.PAD_X * s : ax === 'right' ? W() - G.PAD_X * s - w : (W() - w) / 2;
  const oy = ay === 'bottom' ? H() - G.TOP * s - h : G.TOP * s;
  return { ox, oy, w, h };
}
function islandRect() {               // screen rect of the visible island (used by the mascot and auto-collapse)
  const wb = win.getBounds(), { ox, oy, w, h } = islandOffset();
  const left = wb.x + ox, top = wb.y + oy;
  return { left, top, w, h, right: left + w, bottom: top + h };
}
function clampPos(x, y, d, ax = anchor.x, ay = anchor.y) {
  d = d || screen.getDisplayNearestPoint({ x: Math.round(x + W() / 2), y: Math.round(y + H() / 2) });
  const b = d.bounds, { ox, oy, w, h } = islandOffset(island.state, ax, ay);
  return {
    x: Math.round(Math.min(b.x + b.width - 6 - ox - w, Math.max(b.x + 6 - ox, x))),
    y: Math.round(Math.min(b.y + b.height - oy - h, Math.max(b.y - oy, y)))
  };
}
function presetPos(preset, d) {
  const wa = d.workArea, [ay, ax] = preset.split('-');
  const x = ax === 'left' ? wa.x : ax === 'right' ? wa.x + wa.width - W() : Math.round(wa.x + (wa.width - W()) / 2);
  const y = ay === 'bottom' ? wa.y + wa.height - H() : wa.y;
  return { x, y, ax, ay };
}
function setPos(p) { win.setBounds({ x: p.x, y: p.y, width: W(), height: H() }); }
function place() {
  if (!win || win.isDestroyed()) return;
  const d = targetDisplay(), pos = settings.islandPos;
  if (settings.islandPreset && settings.islandPreset !== 'custom' && PRESETS.includes(settings.islandPreset)) {
    const p = presetPos(settings.islandPreset, d);
    anchor = { x: p.ax, y: p.ay };
    setPos(p);
    toIsland('settings', publicSettings());
    return;
  }
  const inside = pos && screen.getDisplayNearestPoint({ x: pos.x + Math.round(W() / 2), y: pos.y + Math.round(H() / 2) }).id === d.id;
  if (inside) {
    anchor = { x: pos.ax || 'center', y: pos.ay || 'top' };
    setPos(clampPos(pos.x, pos.y, d, anchor.x, anchor.y));
  } else {
    const p = presetPos('top-center', d);
    anchor = { x: p.ax, y: p.ay };
    setPos(p);
  }
  toIsland('settings', publicSettings());
}
function moveToDisplay(id) {
  if (!settings.islandPreset || settings.islandPreset === 'custom') settings.islandPreset = 'top-center';
  settings.display = id; settings.islandPos = undefined; saveSettings(); place(); if (mascot) mascot.recall(true);
}

let idrag = null;
function moveIsland() {
  if (!idrag || !win || win.isDestroyed()) return;
  if (Date.now() - idrag.ping > 1200) return endIslandDrag();     // watchdog: renderer stopped reporting -> release
  const c = screen.getCursorScreenPoint();
  setPos(clampPos(idrag.wx + c.x - idrag.cx, idrag.wy + c.y - idrag.cy, screen.getDisplayNearestPoint(c)));
}
function endIslandDrag() {
  if (!idrag) return;
  clearInterval(idrag.t); idrag = null;
  const d = currentDisplay(), wa = d.workArea, b = d.bounds, r = islandRect(), s = S();
  let left = r.left, top = r.top;
  const snap = 22 * s, padX = G.PAD_X * s, padY = G.TOP * s;
  if (Math.abs(left - (wa.x + padX)) < snap) left = wa.x + padX;
  else if (Math.abs((left + r.w) - (wa.x + wa.width - padX)) < snap) left = wa.x + wa.width - padX - r.w;
  else if (Math.abs((left + r.w / 2) - (wa.x + wa.width / 2)) < snap) left = wa.x + (wa.width - r.w) / 2;
  if (Math.abs(top - (wa.y + padY)) < snap) top = wa.y + padY;
  else if (Math.abs((top + r.h) - (wa.y + wa.height - padY)) < snap) top = wa.y + wa.height - padY - r.h;

  const cx = left + r.w / 2, halfExp = G.EXP_W * s / 2 + 12;
  const newAx = cx < b.x + halfExp ? 'left' : cx > b.x + b.width - halfExp ? 'right' : 'center';
  const newAy = (top + G.EXP_H * s + padY > b.y + b.height) ? 'bottom' : 'top';
  const off = islandOffset(island.state, newAx, newAy);
  const p = clampPos(left - off.ox, top - off.oy, d, newAx, newAy);
  anchor = { x: newAx, y: newAy };
  setPos(p);
  toIsland('settings', publicSettings());
  settings.display = d.id === screen.getPrimaryDisplay().id ? 'primary' : d.id;
  settings.islandPreset = 'custom';
  settings.islandPos = { x: p.x, y: p.y, ax: newAx, ay: newAy };
  saveSettings(); pushSettingsWin();
}
ipcMain.on('island-drag-start', () => {
  if (idrag || !win) return;
  const c = screen.getCursorScreenPoint(), b = win.getBounds();
  idrag = { cx: c.x, cy: c.y, wx: b.x, wy: b.y, ping: Date.now(), t: setInterval(moveIsland, 8) };
});
ipcMain.on('island-drag-end', endIslandDrag);
ipcMain.on('island-drag-ping', () => { if (idrag) idrag.ping = Date.now(); });
// Reliable auto-collapse: the island window is click-through, so the page itself may never get a "mouse left" event.
// The main process watches the real cursor and tells the island to shrink once it has been outside for ~0.7 s.
let lastInside = Date.now();
setInterval(() => {
  if (island.state !== 'expanded' || !win || win.isDestroyed() || idrag) { lastInside = Date.now(); return; }
  const c = screen.getCursorScreenPoint(), r = islandRect(), pad = 6;
  const inside = c.x >= r.left - pad && c.x <= r.right + pad && c.y >= r.top - pad && c.y <= r.bottom + pad;
  if (inside) lastInside = Date.now();
  else if (Date.now() - lastInside > 700) { lastInside = Date.now(); toIsland('collapse'); }
}, 150);

// keep the (wider) expanded island fully on screen
function keepOnScreen() {
  if (!win || win.isDestroyed() || idrag) return;
  const b = win.getBounds(), p = clampPos(b.x, b.y, currentDisplay());
  if (p.x !== b.x || p.y !== b.y) setPos(p);
}

function createWindow() {
  win = new BrowserWindow({
    width: W(), height: H(), frame: false, transparent: true, resizable: false, movable: false,
    skipTaskbar: true, alwaysOnTop: true, focusable: false, hasShadow: false, show: false,
    icon: ICON,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false, backgroundThrottling: true, devTools: false }
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true);
  win.setIgnoreMouseEvents(true, { forward: true });
  place();
  if (process.env.ISLAND_DEMO) win.loadFile('index.html', { query: process.env.ISLAND_DEMO === 'noactor' ? { demo: '1', noactor: '1' } : { demo: '1' } }); else win.loadFile('index.html');
  win.once('ready-to-show', () => win.showInactive());
  win.webContents.on('did-finish-load', () => {
    win.webContents.send('settings', publicSettings());
    if (last) win.webContents.send('media', { ...last, art: cachedArt, liked: isFav(last) });
    if (lyr.key) win.webContents.send('lyrics', lyr);
  });
  const re = () => { if (settings.display !== 'primary' && !displayById(settings.display)) settings.display = 'primary'; place(); pushSettingsWin(); };
  screen.on('display-metrics-changed', re);
  screen.on('display-added', re);
  screen.on('display-removed', re);
}

// ---------- favourites ("like") ----------
const favKey = m => (m.title || '') + '|' + (m.artist || '');
const isFav = m => !!m && settings.favorites.some(f => favKey(f) === favKey(m));
function toggleFav() {
  if (!last || last.none) return;
  const k = favKey(last);
  if (isFav(last)) settings.favorites = settings.favorites.filter(f => favKey(f) !== k);
  else settings.favorites = [{ title: last.title, artist: last.artist, album: last.album, app: last.app, at: Date.now() }, ...settings.favorites].slice(0, 500);
  saveSettings();
  toIsland('media', { ...last, liked: isFav(last) });
  pushSettingsWin();
}
ipcMain.on('like', toggleFav);

// ---------- lyrics ----------
let lyr = { key: '', synced: [], plain: '' };
let lyrToken = 0;
async function fetchLyrics(m) {
  const token = ++lyrToken;
  lyr = { key: m.key, synced: [], plain: '', loading: true };
  toIsland('lyrics', lyr);
  const isCurrent = () => token === lyrToken && settings.lyrics && !quitting;
  const r = await lyrics.getWithRetry(m, {
    isCurrent,
    onUnavailable: () => {                                        // offline: drop the "searching" line, retry quietly
      if (!isCurrent()) return;
      lyr = { key: m.key, synced: [], plain: '' };
      toIsland('lyrics', lyr);
    }
  });
  if (token !== lyrToken) return;                                 // song changed meanwhile
  lyr = { key: m.key, synced: r ? r.synced : [], plain: r ? r.plain : '', instrumental: r ? r.instrumental : false };
  toIsland('lyrics', lyr);
}

// ---------- media helper (media.exe: SMTC + Core Audio) ----------
let switchGraceUntil = 0, noneSince = 0;
function handleLine(line) {
  let m;
  try { m = JSON.parse(line.replace(/^\uFEFF/, '')); } catch { return; }
  const now = Date.now();
  if (m.none) {
    if (last && !last.none) {
      if (!noneSince) noneSince = now;
      if (now < switchGraceUntil || now - noneSince < 1200) return;
    } else noneSince = 0;
  } else {
    noneSince = 0;
    if (!m.title && !m.artist && last && !last.none && now < switchGraceUntil) return;
  }
  const changed = !last || last.key !== m.key;
  if (m.art) cachedArt = m.art;
  else if (changed) cachedArt = '';
  last = m;
  if (!m.none) m.liked = isFav(m);
  if (win && !win.isDestroyed()) win.webContents.send('media', m);
  if (changed && !m.none && settings.lyrics && m.title) fetchLyrics(m);
  else if (changed && m.none) { lyrToken++; lyr = { key: '', synced: [], plain: '' }; }
}

function startHelper() {
  const exe = unpacked('media.exe');
  if (!fs.existsSync(exe)) { console.error('media.exe missing – run build-media.ps1'); return; }
  helper = spawn(exe, [], { windowsHide: true });
  helper.stdout.setEncoding('utf8');
  helper.stdout.on('data', d => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) handleLine(line);
    }
  });
  helper.stderr.on('data', d => console.error('[media.exe]', d.toString().trim()));
  helper.on('exit', () => { helper = null; if (!quitting) setTimeout(startHelper, 2000); });
}

ipcMain.on('control', (_e, cmd) => {
  if (typeof cmd === 'string' && /^(toggle|next|prev|shuffle|repeat|seek:\d+|vol:\d{1,3})$/.test(cmd)) send(cmd);
});
const send = cmd => { if (cmd === 'next' || cmd === 'prev' || cmd === 'toggle') switchGraceUntil = Date.now() + 3500; if (helper) helper.stdin.write(cmd + '\n'); };
let hideTimer;
ipcMain.on('visible', (_e, v) => {            // fully hide the window when nothing is playing -> renderer sleeps
  if (!win || win.isDestroyed()) return;
  clearTimeout(hideTimer);
  if (v) { if (!win.isVisible()) win.showInactive(); }
  else hideTimer = setTimeout(() => win.hide(), 700);
});
ipcMain.on('island-state', (_e, s) => { if (s && typeof s === 'object') { const was = island.state; island.state = String(s.state); if (was !== island.state) setTimeout(keepOnScreen, 30); island.playing = !!s.playing; if (typeof s.accent === 'string') island.accent = s.accent.slice(0, 32); } });
ipcMain.on('ignore', (_e, v) => {
  if (!win || win.isDestroyed()) return;
  if (v) win.setIgnoreMouseEvents(true, { forward: true });
  else win.setIgnoreMouseEvents(false);
});
ipcMain.on('open-settings', () => openSettings());

// ---------- settings window ----------
function settingsPayload() {
  const { thumbs, missing } = collectVideoThumbState();
  if (missing.length) setTimeout(() => queueMissingThumbs(missing), 150);
  const userBgs = listUserBackgrounds();
  lastFocusBgSig = userBgs.join('|');
  return {
    ...settings,
    scale: S(),
    bg: bgValue(), bgMode: bgModeValue(), bgPos: bgPosFor(),
    bgPosMap: (settings.bgPos && typeof settings.bgPos === 'object' && !Array.isArray(settings.bgPos)) ? settings.bgPos : {},
    backgrounds: listBackgrounds(), userBackgrounds: userBgs,
    bgThumbs: thumbs, heavyVideos: listHeavyUserVideos(),
    autostart: app.getLoginItemSettings().openAtLogin,
    displays: screen.getAllDisplays().map((d, i) => ({ id: d.id === screen.getPrimaryDisplay().id ? 'primary' : d.id, label: displayLabel(d, i) })),
    version: app.getVersion()
  };
}
function pushSettingsWin() { if (settingsWin && !settingsWin.isDestroyed()) settingsWin.webContents.send('settings-data', settingsPayload()); }
function openSettings() {
  if (settingsWin && !settingsWin.isDestroyed()) { settingsWin.show(); settingsWin.focus(); return; }
  settingsWin = new BrowserWindow({
    width: 460, height: 640, minWidth: 400, minHeight: 480, title: 'Cài đặt Xs', icon: ICON, show: false,
    autoHideMenuBar: true, backgroundColor: '#1c1c1e',
    webPreferences: { preload: path.join(__dirname, 'settings-preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false, devTools: false }
  });
  settingsWin.setMenu(null);
  settingsWin.loadFile('settings.html');
  settingsWin.once('ready-to-show', () => settingsWin.show());
  settingsWin.on('focus', () => {
    const sig = listUserBackgrounds().join('|');
    if (sig !== lastFocusBgSig) pushSettingsWin();
  });
  settingsWin.on('closed', () => { settingsWin = null; });
}
ipcMain.handle('settings-get', () => settingsPayload());
ipcMain.handle('bg-pick', async () => {
  const r = await dialog.showOpenDialog(settingsWin || undefined, {
    title: 'Chọn ảnh tĩnh, ảnh động hoặc video nền',
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: 'Ảnh & Video nền', extensions: ['png', 'apng', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'avif', 'bmp', 'webm', 'mp4', 'mov', 'm4v'] },
      { name: 'Ảnh động & Video', extensions: ['gif', 'webp', 'apng', 'webm', 'mp4', 'mov', 'm4v'] },
      { name: 'Ảnh tĩnh', extensions: ['png', 'jpg', 'jpeg', 'webp', 'svg', 'avif', 'bmp'] }
    ]
  });
  return r.canceled ? { added: [], skipped: [], notes: [] } : importBackgrounds(r.filePaths);
});
ipcMain.handle('bg-add-files', (_e, paths) => importBackgrounds(Array.isArray(paths) ? paths : []));
ipcMain.handle('bg-remove', (_e, id) => removeUserBackground(id));
ipcMain.handle('bg-optimize-all', () => optimizeHeavyVideos());
ipcMain.on('bg-cancel-job', cancelWorkerJob);
ipcMain.on('bg-open-dir', () => { const d = userBgDir(); try { fs.mkdirSync(d, { recursive: true }); } catch {} shell.openPath(d); });
ipcMain.on('settings-set', (_e, key, value) => {
  switch (key) {
    case 'theme': if (['dark', 'light', 'accent'].includes(value)) settings.theme = value; break;
    case 'bg': if (value === '' || isValidBg(value)) settings.bg = value; break;
    case 'bgMode': if (BG_MODES.includes(value)) { settings.bgMode = value; delete settings.bgOriginal; } break;
    case 'bgPosLive': {
      const cur = settings.bg;
      if (!cur || !value || typeof value !== 'object') return;
      if (!settings.bgPos || typeof settings.bgPos !== 'object' || Array.isArray(settings.bgPos)) settings.bgPos = {};
      const pos = { x: clampPct(value.x), y: clampPct(value.y) };
      settings.bgPos[cur] = pos;
      toIsland('bg-pos', pos);
      return;
    }
    case 'bgPos': {
      const cur = bgValue();
      if (!cur || !value || typeof value !== 'object') return;
      if (!settings.bgPos || typeof settings.bgPos !== 'object' || Array.isArray(settings.bgPos)) settings.bgPos = {};
      const x = clampPct(value.x), y = clampPct(value.y);
      if (x === 50 && y === 50) delete settings.bgPos[cur];
      else settings.bgPos[cur] = { x, y };
      break;
    }
    case 'scale': settings.scale = Math.min(1.5, Math.max(0.7, +value || 1)); applyScale(); break;
    case 'mascot': settings.mascot = !!value; if (mascot) mascot.setEnabled(settings.mascot); break;
    case 'mascotType': if (['claude', 'samurai', 'cat', 'itachi'].includes(value)) { settings.mascotType = value; if (mascot) mascot.refresh(); } break;
    case 'mascotScale': settings.mascotScale = Math.min(1.5, Math.max(0.5, +value || 1)); if (mascot) mascot.refresh(); break;
    case 'lyrics': settings.lyrics = !!value; if (settings.lyrics && last && !last.none) fetchLyrics(last); break;
    case 'alwaysShow': settings.alwaysShow = !!value; break;
    case 'display': moveToDisplay(value === 'primary' ? 'primary' : value); break;
    case 'autostart': app.setLoginItemSettings({ openAtLogin: !!value }); break;
    case 'islandPreset': if (PRESETS.includes(value)) { settings.islandPreset = value; settings.islandPos = undefined; place(); if (mascot) mascot.recall(true); } break;
    case 'resetPos': settings.islandPreset = 'top-center'; settings.islandPos = undefined; place(); if (mascot) mascot.recall(true); break;
    case 'removeFav': if (typeof value !== 'string') return; settings.favorites = settings.favorites.filter(f => favKey(f) !== value); if (last) toIsland('media', { ...last, liked: isFav(last) }); break;
    case 'searchFav': if (typeof value === 'string' && value.length < 1000) shell.openExternal('https://www.youtube.com/results?search_query=' + encodeURIComponent(value.replace('|', ' '))); break;
    default: return;
  }
  saveSettings();
  toIsland('settings', publicSettings());
  pushSettingsWin();
});
function applyScale() {
  if (!win || win.isDestroyed()) return;
  if (settings.islandPreset && settings.islandPreset !== 'custom') place();
  else {
    const r = islandRect(), cx = r.left + r.w / 2, cy = r.top + r.h / 2, off = islandOffset();
    setPos(clampPos(Math.round(cx - off.w / 2 - off.ox), Math.round(cy - off.h / 2 - off.oy), currentDisplay()));
  }
  if (mascot) mascot.recall(true);
}

// ---------- tray ----------
function buildTray() {
  tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: 16, height: 16 }));
  tray.setToolTip('Xs');
  const menu = () => {
    const prim = screen.getPrimaryDisplay().id;
    const displays = screen.getAllDisplays().map((d, i) => {
      const id = d.id === prim ? 'primary' : d.id;
      return { label: displayLabel(d, i), type: 'radio', checked: String(settings.display) === String(id), click: () => { moveToDisplay(id); pushSettingsWin(); } };
    });
    return Menu.buildFromTemplate([
      { label: 'Phát / Tạm dừng\tCtrl+Alt+Space', click: () => send('toggle') },
      { label: 'Bài tiếp theo\tCtrl+Alt+→', click: () => send('next') },
      { label: 'Bài trước\tCtrl+Alt+←', click: () => send('prev') },
      { label: 'Thích bài này\tCtrl+Alt+L', type: 'checkbox', checked: isFav(last), enabled: !!(last && !last.none), click: toggleFav },
      { type: 'separator' },
      { label: 'Gọi nhân vật về đảo', enabled: settings.mascot, click: () => mascot && mascot.recall() },
      { label: 'Nhân vật', submenu: [
        { label: 'Claude', type: 'radio', checked: settings.mascotType === 'claude', click: () => { settings.mascotType = 'claude'; saveSettings(); if (mascot) mascot.refresh(); pushSettingsWin(); } },
        { label: 'Kiếm khách', type: 'radio', checked: settings.mascotType === 'samurai', click: () => { settings.mascotType = 'samurai'; saveSettings(); if (mascot) mascot.refresh(); pushSettingsWin(); } },
        { label: 'Mèo', type: 'radio', checked: settings.mascotType === 'cat', click: () => { settings.mascotType = 'cat'; saveSettings(); if (mascot) mascot.refresh(); pushSettingsWin(); } },
        { label: 'Itachi', type: 'radio', checked: settings.mascotType === 'itachi', click: () => { settings.mascotType = 'itachi'; saveSettings(); if (mascot) mascot.refresh(); pushSettingsWin(); } }
      ] },
      { label: 'Chiêu thức Itachi', visible: settings.mascot && settings.mascotType === 'itachi', submenu: [
        { label: 'Sấm sét (cast_lightning)', click: () => mascot && mascot.triggerAction('cast_lightning') },
        { label: 'Phun lửa (fire_breath)', click: () => mascot && mascot.triggerAction('fire_breath') },
        { label: 'Lướt (dash)', click: () => mascot && mascot.triggerAction('dash') },
        { label: 'Nhảy (jump)', click: () => mascot && mascot.triggerAction('jump') }
      ] },
      { label: 'Vị trí đảo', submenu: PRESETS.map(p => ({
        label: PRESET_LABELS[p], type: 'radio', checked: settings.islandPreset === p,
        click: () => { settings.islandPreset = p; settings.islandPos = undefined; saveSettings(); place(); if (mascot) mascot.recall(true); pushSettingsWin(); }
      })) },
      { label: 'Màn hình', submenu: displays, visible: displays.length > 1 },
      { type: 'separator' },
      { label: 'Cài đặt…', click: openSettings },
      ...updater.menuItems(),
      { label: 'Thoát', click: () => app.quit() }
    ]);
  };
  tray.on('click', () => send('toggle'));
  tray.on('right-click', () => tray.popUpContextMenu(menu()));
  tray.on('double-click', openSettings);
}

app.on('second-instance', openSettings);

app.whenReady().then(() => {
  registerBgProtocol();
  loadSettings();
  if (!['claude', 'samurai', 'cat', 'itachi'].includes(settings.mascotType)) settings.mascotType = 'samurai';
  if (!Array.isArray(settings.favorites)) settings.favorites = [];
  if (!settings.bgPos || typeof settings.bgPos !== 'object' || Array.isArray(settings.bgPos)) settings.bgPos = {};
  createWindow();
  mascot = createMascot({ island, toIsland, islandRect, display: currentDisplay, char: () => settings.mascotType || 'samurai', scale: () => Math.min(1.5, Math.max(0.5, +settings.mascotScale || 1)) });
  mascot.create();
  mascot.setEnabled(settings.mascot !== false && process.env.ISLAND_DEMO !== 'noactor');
  if (process.env.ISLAND_TEST_MOVE) {            // self-test: move the island window, check the mascot window follows
    const out = [];
    setTimeout(() => setPos(clampPos(100, 200)), 9000);
    setTimeout(() => {
      out.push('island window ' + JSON.stringify(win.getBounds()), 'mascot window ' + JSON.stringify(mascot.bounds()), 'state ' + island.state);
      fs.writeFileSync(process.env.ISLAND_TEST_MOVE, out.join('\n'));
    }, 14000);
  }
  buildTray();
  updater.init();
  if (!process.env.ISLAND_DEMO) startHelper();
  globalShortcut.register('Control+Alt+Space', () => send('toggle'));
  globalShortcut.register('Control+Alt+Right', () => send('next'));
  globalShortcut.register('Control+Alt+Left', () => send('prev'));
  globalShortcut.register('Control+Alt+L', toggleFav);
});
app.on('before-quit', () => { quitting = true; cancelWorkerJob(); clearWorkerIdle(); if (workerWin && !workerWin.isDestroyed()) { workerWin.destroy(); workerWin = null; } globalShortcut.unregisterAll(); if (helper) helper.kill(); });
app.on('window-all-closed', () => { if (quitting) app.quit(); });
