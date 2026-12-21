// Auto-update via GitHub Releases (electron-updater). Only active in the packaged app.
const { app, Notification } = require('electron');

let autoUpdater = null;
let manual = false;
let status = 'idle';   // idle | checking | available | downloading | ready | none | error
let version = '';
const listeners = new Set();
const notify = (title, body) => { try { new Notification({ title, body }).show(); } catch {} };
const emit = () => listeners.forEach(f => { try { f(); } catch {} });

function init() {
  if (!app.isPackaged || process.env.XS_NO_UPDATE) return false;
  try { ({ autoUpdater } = require('electron-updater')); } catch { return false; }
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('checking-for-update', () => { status = 'checking'; emit(); });
  autoUpdater.on('update-available', i => {
    status = 'downloading'; version = i.version; emit();
    if (manual) notify('Xs', `Đang tải bản cập nhật ${i.version}…`);
  });
  autoUpdater.on('update-not-available', () => {
    status = 'none'; emit();
    if (manual) notify('Xs', `Bạn đang dùng bản mới nhất (${app.getVersion()}).`);
    manual = false;
  });
  autoUpdater.on('update-downloaded', i => {
    status = 'ready'; version = i.version; emit();
    notify('Xs', `Bản ${i.version} đã sẵn sàng. Sẽ cài khi bạn thoát app (hoặc chọn "Khởi động lại để cập nhật" ở khay hệ thống).`);
    manual = false;
  });
  autoUpdater.on('error', e => {
    status = 'error'; emit();
    if (manual) notify('Xs', 'Không kiểm tra được cập nhật. Hãy thử lại sau.');
    manual = false;
    console.error('[updater]', e && e.message);
  });
  setTimeout(check, 15000);                       // after startup
  setInterval(check, 6 * 60 * 60 * 1000);         // then every 6 h
  return true;
}

function check(isManual) {
  if (!autoUpdater) { if (isManual === true) notify('Xs', 'Cập nhật chỉ hoạt động trong bản đã cài đặt.'); return; }
  if (status === 'downloading' || status === 'checking') return;
  manual = isManual === true;
  autoUpdater.checkForUpdates().catch(() => {});
}

function installNow() { if (autoUpdater && status === 'ready') autoUpdater.quitAndInstall(); }
function menuItems() {
  const items = [];
  if (status === 'ready') items.push({ label: `Khởi động lại để cập nhật (${version})`, click: installNow });
  else if (status === 'downloading') items.push({ label: `Đang tải bản ${version}…`, enabled: false });
  else items.push({ label: 'Kiểm tra cập nhật', click: () => check(true) });
  return items;
}
module.exports = { init, check, menuItems, onChange: f => listeners.add(f) };
