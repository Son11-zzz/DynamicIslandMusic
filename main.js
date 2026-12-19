const { app, BrowserWindow, Tray, Menu, ipcMain, screen, nativeImage, globalShortcut, shell } = require('electron');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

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
app.setAppUserModelId('com.local.xs');

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }   // second launch: hand over to the running instance and stop here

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
let last = null, cachedArt = '', buf = '';

// ---------- settings ----------
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
const DEFAULTS = { alwaysShow: false, theme: 'dark', scale: 1, mascot: true, mascotType: 'samurai', mascotScale: 1, lyrics: true, display: 'primary', islandPreset: 'top-center', islandPos: undefined, favorites: [], bg: '' };
let settings = { ...DEFAULTS };
function loadSettings() { try { settings = { ...settings, ...JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) }; } catch {} }
function saveSettings() {             // atomic: write a temp file then rename, so a crash can't corrupt settings/favourites
  const f = settingsFile(), tmp = f + '.tmp';
  try { fs.writeFileSync(tmp, JSON.stringify(settings)); fs.renameSync(tmp, f); } catch {}
}
const S = () => Math.min(1.5, Math.max(0.7, +settings.scale || 1));
const W = () => Math.round(G.W * S()), H = () => Math.round(G.H * S());
const BG_DIR = path.join(__dirname, 'assets', 'backgrounds');
const listBackgrounds = () => { try { return fs.readdirSync(BG_DIR).filter(f => /\.(svg|png|jpe?g|webp|gif|webm|mp4)$/i.test(f)).sort((a, b) => a.localeCompare(b)); } catch { return []; } };
const bgValue = () => (settings.bg && listBackgrounds().includes(settings.bg)) ? settings.bg : '';
const publicSettings = () => ({ bg: bgValue(), alwaysShow: settings.alwaysShow, theme: settings.theme, scale: S(), lyrics: settings.lyrics, anchorX: anchor.x, anchorY: anchor.y });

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
  const r = await lyrics.get(m).catch(() => null);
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
  return {
    ...settings,
    scale: S(),
    bg: bgValue(), backgrounds: listBackgrounds(),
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
  settingsWin.on('closed', () => { settingsWin = null; });
}
ipcMain.handle('settings-get', () => settingsPayload());
ipcMain.on('settings-set', (_e, key, value) => {
  switch (key) {
    case 'theme': if (['dark', 'light', 'accent'].includes(value)) settings.theme = value; break;
    case 'bg': if (value === '' || listBackgrounds().includes(value)) settings.bg = value; break;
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
        { label: 'Dịch chuyển (teleport)', click: () => mascot && mascot.triggerAction('teleport') },
        { label: 'Nhảy (jump)', click: () => mascot && mascot.triggerAction('jump') },
        { label: 'Dơi đậu vai (idle_bat)', click: () => mascot && mascot.triggerAction('idle_bat') }
      ] },
      { label: 'Vị trí đảo', submenu: PRESETS.map(p => ({
        label: PRESET_LABELS[p], type: 'radio', checked: settings.islandPreset === p,
        click: () => { settings.islandPreset = p; settings.islandPos = undefined; saveSettings(); place(); if (mascot) mascot.recall(true); pushSettingsWin(); }
      })) },
      { label: 'Màn hình', submenu: displays, visible: displays.length > 1 },
      { type: 'separator' },
      { label: 'Cài đặt…', click: openSettings },
      { label: 'Thoát', click: () => app.quit() }
    ]);
  };
  tray.on('click', () => send('toggle'));
  tray.on('right-click', () => tray.popUpContextMenu(menu()));
  tray.on('double-click', openSettings);
}

app.on('second-instance', openSettings);

app.whenReady().then(() => {
  loadSettings();
  if (!['claude', 'samurai', 'cat', 'itachi'].includes(settings.mascotType)) settings.mascotType = 'samurai';
  if (!Array.isArray(settings.favorites)) settings.favorites = [];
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
  if (!process.env.ISLAND_DEMO) startHelper();
  globalShortcut.register('Control+Alt+Space', () => send('toggle'));
  globalShortcut.register('Control+Alt+Right', () => send('next'));
  globalShortcut.register('Control+Alt+Left', () => send('prev'));
  globalShortcut.register('Control+Alt+L', toggleFav);
});
app.on('before-quit', () => { quitting = true; globalShortcut.unregisterAll(); if (helper) helper.kill(); });
app.on('window-all-closed', () => { if (quitting) app.quit(); });
