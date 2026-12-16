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

if (!app.requestSingleInstanceLock()) app.quit();

// asar-safe path for files that must exist on disk (media.exe is unpacked by electron-builder)
const unpacked = p => path.join(__dirname.replace('app.asar', 'app.asar.unpacked'), p);
const ICON = path.join(__dirname, 'assets', 'xs.ico');

// ---------- geometry (CSS px at scale 1; everything is multiplied by settings.scale) ----------
const G = { W: 440, H: 230, TOP: 6, CMP_W: 232, CMP_H: 34, EXP_W: 384, EXP_H: 208 };
let win, tray, helper, quitting = false, mascot, settingsWin = null;
const island = { state: 'hidden', playing: false, accent: '#d97757' };
const toIsland = (ch, p) => { if (win && !win.isDestroyed()) win.webContents.send(ch, p); };
const createMascot = require('./mascot-main');
const lyrics = require('./lyrics');
let last = null, cachedArt = '', buf = '';

// ---------- settings ----------
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
const DEFAULTS = { alwaysShow: false, theme: 'dark', scale: 1, mascot: true, mascotType: 'samurai', mascotScale: 1, lyrics: true, display: 'primary', islandPos: undefined, favorites: [] };
let settings = { ...DEFAULTS };
function loadSettings() { try { settings = { ...settings, ...JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) }; } catch {} }
function saveSettings() { try { fs.writeFileSync(settingsFile(), JSON.stringify(settings)); } catch {} }
const S = () => Math.min(1.5, Math.max(0.7, +settings.scale || 1));
const W = () => Math.round(G.W * S()), H = () => Math.round(G.H * S());
const publicSettings = () => ({ alwaysShow: settings.alwaysShow, theme: settings.theme, scale: S(), lyrics: settings.lyrics });

// ---------- displays ----------
const displayById = id => screen.getAllDisplays().find(d => String(d.id) === String(id));
function targetDisplay() { return (settings.display !== 'primary' && displayById(settings.display)) || screen.getPrimaryDisplay(); }
function currentDisplay() {
  if (!win || win.isDestroyed()) return targetDisplay();
  const b = win.getBounds();
  return screen.getDisplayNearestPoint({ x: Math.round(b.x + b.width / 2), y: Math.round(b.y + G.TOP * S() + 10) });
}
function displayLabel(d, i) {
  const prim = d.id === screen.getPrimaryDisplay().id ? ' (chính)' : '';
  return `Màn hình ${i + 1}${prim} – ${d.size.width}×${d.size.height}`;
}

// ---------- island geometry ----------
const islandW = () => (island.state === 'expanded' ? G.EXP_W : G.CMP_W) * S();
function islandRect() {               // screen rect of the visible island (used by the mascot and auto-collapse)
  const wb = win.getBounds(), s = S(), ex = island.state === 'expanded';
  const w = (ex ? G.EXP_W : G.CMP_W) * s, h = (ex ? G.EXP_H : G.CMP_H) * s;
  const left = wb.x + (wb.width - w) / 2, top = wb.y + G.TOP * s;
  return { left, top, w, h, right: left + w, bottom: top + h };
}
function clampPos(x, y, d) {
  d = d || screen.getDisplayNearestPoint({ x: Math.round(x + W() / 2), y: Math.round(y + 10) });
  const b = d.bounds, side = (W() - islandW()) / 2;               // transparent margin around the island inside the window
  return {
    x: Math.round(Math.min(b.x + b.width - W() + side - 6, Math.max(b.x - side + 6, x))),
    y: Math.round(Math.min(b.y + b.height * 0.45, Math.max(b.y, y)))
  };
}
const centreTop = d => ({ x: Math.round(d.bounds.x + (d.bounds.width - W()) / 2), y: d.bounds.y });
function setPos(p) { win.setBounds({ x: p.x, y: p.y, width: W(), height: H() }); }
function place() {
  if (!win || win.isDestroyed()) return;
  const d = targetDisplay(), pos = settings.islandPos;
  const inside = pos && screen.getDisplayNearestPoint({ x: pos.x + Math.round(W() / 2), y: pos.y + 10 }).id === d.id;
  setPos(inside ? clampPos(pos.x, pos.y, d) : centreTop(d));
}
function moveToDisplay(id) { settings.display = id; settings.islandPos = undefined; saveSettings(); place(); if (mascot) mascot.recall(true); }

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
  const d = currentDisplay(), b = d.bounds, cur = win.getBounds(), ct = centreTop(d);
  let { x, y } = cur;
  if (y - b.y < 26 * S()) y = b.y;                                // snap to the very top edge
  if (Math.abs(x - ct.x) < 30) x = ct.x;                          // snap to the centre
  const p = clampPos(x, y, d);
  setPos(p);
  settings.display = d.id === screen.getPrimaryDisplay().id ? 'primary' : d.id;
  settings.islandPos = (p.x === ct.x && p.y === ct.y) ? undefined : { x: p.x, y: p.y };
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
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, spellcheck: false, backgroundThrottling: true, devTools: false }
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
function handleLine(line) {
  let m;
  try { m = JSON.parse(line.replace(/^\uFEFF/, '')); } catch { return; }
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
const send = cmd => { if (helper) helper.stdin.write(cmd + '\n'); };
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
    webPreferences: { preload: path.join(__dirname, 'settings-preload.js'), contextIsolation: true, spellcheck: false, devTools: false }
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
    case 'scale': settings.scale = Math.min(1.5, Math.max(0.7, +value || 1)); applyScale(); break;
    case 'mascot': settings.mascot = !!value; if (mascot) mascot.setEnabled(settings.mascot); break;
    case 'mascotType': if (['claude', 'samurai'].includes(value)) { settings.mascotType = value; if (mascot) mascot.refresh(); } break;
    case 'mascotScale': settings.mascotScale = Math.min(1.5, Math.max(0.5, +value || 1)); if (mascot) mascot.refresh(); break;
    case 'lyrics': settings.lyrics = !!value; if (settings.lyrics && last && !last.none) fetchLyrics(last); break;
    case 'alwaysShow': settings.alwaysShow = !!value; break;
    case 'display': moveToDisplay(value === 'primary' ? 'primary' : value); break;
    case 'autostart': app.setLoginItemSettings({ openAtLogin: !!value }); break;
    case 'resetPos': settings.islandPos = undefined; place(); break;
    case 'removeFav': settings.favorites = settings.favorites.filter(f => favKey(f) !== value); if (last) toIsland('media', { ...last, liked: isFav(last) }); break;
    case 'searchFav': if (typeof value === 'string') shell.openExternal('https://www.youtube.com/results?search_query=' + encodeURIComponent(value.replace('|', ' '))); break;
    default: return;
  }
  saveSettings();
  toIsland('settings', publicSettings());
  pushSettingsWin();
});
function applyScale() {
  if (!win || win.isDestroyed()) return;
  const b = win.getBounds(), cx = b.x + b.width / 2;
  const p = clampPos(Math.round(cx - W() / 2), b.y, currentDisplay());
  setPos(p);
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
        { label: 'Kiếm khách', type: 'radio', checked: settings.mascotType !== 'claude', click: () => { settings.mascotType = 'samurai'; saveSettings(); if (mascot) mascot.refresh(); pushSettingsWin(); } }
      ] },
      { label: 'Đặt lại vị trí đảo', click: () => { settings.islandPos = undefined; saveSettings(); place(); } },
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
  if (!['claude', 'samurai'].includes(settings.mascotType)) settings.mascotType = 'samurai';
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
