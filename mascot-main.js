// Mascot window + physics (runs in the main process at ~60 fps, moves a tiny transparent window around the whole screen).
// Modes: stand | walk   -> living inside the island
//        drag           -> held by the cursor
//        fall | chute   -> dropped: free fall, parachute when high enough
//        ground         -> wandering along the bottom of the screen (above the taskbar)
//        rocket         -> flying back to the island, smooth steering
const { BrowserWindow, screen, ipcMain } = require('electron');
const path = require('path');

const DS = 0.95, OS = 1.35, SPW = 48, SPH = 33; // docked / outside scale, sprite size (unscaled)
const OX = 36, OY = 48, WW = 140, WH = 130;       // sprite offset inside the window, window size
const rnd = (a, b) => a + Math.random() * (b - a);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

module.exports = function createMascot(ctx) {
  // ctx: { island: {state, playing, accent}, toIsland(channel, payload) }
  let win, timer, last = Date.now();
  const M = { mode: 'stand', x: 0, y: 0, vx: 0, vy: 0, s: DS, until: 0, dir: 1, init: false, ph: 0, t0: 0, tx: 0, fellFrom: 0, since: 0, thr: { x: 0, y: 0, vx: 0, vy: 0 }, slashUntil: 0, landUntil: 0, slashAt: 0, jx: 0, jy: 0, jdur: 750 };
  let sentKey = '', shown = false, lastBounds = '', hideTimer = null;

  const disp = () => ctx.display();                 // the screen the island is currently on (multi-monitor)
  const islandRect = () => ctx.islandRect();
  const isSamurai = () => ctx.char && ctx.char() === 'samurai';
  const MS = () => (ctx.scale ? ctx.scale() : 1);
  let enabled = true;
  function dock() {
    const r = islandRect(), st = ctx.island.state, ms = MS(), sw = SPW * DS * ms, sh = SPH * DS * ms;
    if (st === 'expanded') { const mx = r.right - 16 - sw; return { show: true, r, minX: Math.min(r.left + r.w * .78, mx), maxX: mx, y: r.bottom - sh - 8 }; }   // free corner, clear of the buttons
    if (st === 'compact') return { show: true, r, minX: r.left + 40, maxX: r.right - 50 - sw, y: r.top + (r.h - sh) / 2 + 1 };
    return { show: false, r, minX: r.left + 40, maxX: r.right - 50 - sw, y: r.top + 6 };
  }

  // 60 fps while anything moves, 10 fps while he is just standing in the island (saves CPU)
  let busy = true;
  function loop() { if (!enabled) { timer = null; return; } tick(); timer = setTimeout(loop, busy ? 16 : 100); }

  function create() {
    win = new BrowserWindow({
      width: WW, height: WH, frame: false, transparent: true, resizable: false, movable: false, skipTaskbar: true,
      alwaysOnTop: true, focusable: false, hasShadow: false, show: false, fullscreenable: false,
      icon: path.join(__dirname, 'assets', 'icon.ico'),
      webPreferences: { preload: path.join(__dirname, 'mascot-preload.js'), contextIsolation: true, spellcheck: false, devTools: false }
    });
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setIgnoreMouseEvents(true, { forward: true });
    win.loadFile('mascot.html');
    win.webContents.on('did-finish-load', () => { sentKey = ''; tick(); });
    last = Date.now();
    loop();
    if (process.env.ISLAND_TEST) {                       // self-test: drop him from the top of the screen, log the trip
      const log = []; let lm = '';
      setTimeout(() => { const W = disp().workArea; M.mode = 'fall'; M.s = 1; M.x = W.x + W.width * .3; M.y = 60; M.vx = 120; M.vy = 0; M.t0 = Date.now(); }, 6000);
      setInterval(() => {
        if (M.mode !== lm) { lm = M.mode; log.push(Math.round((Date.now() - last) ) + ' ' + M.mode + ' x=' + Math.round(M.x) + ' y=' + Math.round(M.y)); require('fs').writeFileSync(process.env.ISLAND_TEST, new Date().toISOString() + '\n' + log.join('\n')); }
      }, 50);
    }
  }

  function setVisible(v) {
    if (v === shown) return;
    shown = v;
    clearTimeout(hideTimer);
    if (v) { if (!win.isVisible()) win.showInactive(); win.moveTop(); }
    else hideTimer = setTimeout(() => { if (!shown && win && !win.isDestroyed()) win.hide(); }, 260);
  }

  function land() {
    const now = Date.now();
    M.mode = 'ground'; M.vx = M.vy = 0; M.ph = 0; M.since = now;
    if (isSamurai()) { M.landUntil = now + 150; M.slashUntil = now + 150 + 640; M.until = now + 2400; }
    else M.until = now + 1700;
  }
  function toRocket() {
    const now = Date.now();
    M.mode = 'rocket'; M.ph = 0; M.t0 = now; M.since = now;
    M.landUntil = 0; M.slashUntil = 0; M.slashAt = 0;
    M.until = now + (isSamurai() ? 200 : 650);
  }
  function dockNow(d) {
    M.mode = 'stand'; M.s = DS; M.vx = M.vy = 0; M.until = Date.now() + 1200;
    M.x = clamp(M.x, d.minX, d.maxX);
    M.slashUntil = 0; M.landUntil = 0; M.slashAt = 0;
  }

  function tick() {
    if (!win || win.isDestroyed()) return;
    const now = Date.now(), dt = Math.min(.05, (now - last) / 1000); last = now;
    const d = dock(), W = disp().workArea, playing = !!ctx.island.playing, ms = MS();
    const ground = W.y + W.height - Math.round(SPH * OS * ms), minGX = W.x, maxGX = W.x + W.width - Math.round(SPW * OS * ms);
    const docked = M.mode === 'stand' || M.mode === 'walk';

    if (!M.init) { M.init = true; M.x = (d.minX + d.maxX) / 2; M.y = d.y; }

    switch (M.mode) {
      case 'stand':
        if (M.slashAt && now >= M.slashAt) {
          M.slashAt = 0; M.slashUntil = now + 640; M.until = Math.max(M.until, M.slashUntil + 350);
        }
        if (now < M.slashUntil) {
          M.vx = 0;
        } else {
          M.vx += (0 - M.vx) * Math.min(1, dt * 8);
          if (playing && now > M.until) {
            if (Math.random() < .6) {
              M.mode = 'walk'; M.dir = Math.random() < .5 ? -1 : 1; M.until = now + rnd(1200, 3200);
              M.slashAt = (isSamurai() && Math.random() < .65) ? now + rnd(300, 800) : 0;
            } else {
              M.until = now + rnd(2000, 5000);
              M.slashAt = (isSamurai() && Math.random() < .45) ? now + rnd(400, 1100) : 0;
            }
          }
        }
        break;
      case 'walk':
        if (M.slashAt && now >= M.slashAt) {
          M.slashAt = 0; M.slashUntil = now + 640; M.until = Math.max(M.until, M.slashUntil + 350);
        }
        if (now < M.slashUntil) {
          M.vx = 0;
        } else {
          M.vx += (M.dir * 20 - M.vx) * Math.min(1, dt * 5);
          if (M.x < d.minX + 2) M.dir = 1; else if (M.x > d.maxX - 2) M.dir = -1;
          if (!playing || now > M.until) { M.mode = 'stand'; M.slashAt = 0; M.until = now + rnd(2000, 5000); }
        }
        break;
      case 'drag': {
        if (now - M.ping > 1200) { M.ping = now; dropMascot(); break; }       // watchdog: release if the window stopped reporting
        const c = screen.getCursorScreenPoint();
        const nx = c.x - SPW / 2, ny = c.y - 12, k = Math.min(1, dt * 30);
        M.thr.vx += ((nx - M.x) / Math.max(dt, .001) - M.thr.vx) * .3; M.thr.vy += ((ny - M.y) / Math.max(dt, .001) - M.thr.vy) * .3;
        M.x += (nx - M.x) * k; M.y += (ny - M.y) * k; M.s = 1;
        break;
      }
      case 'fall':
        M.vy += 1800 * dt; M.vx *= 1 - Math.min(1, .9 * dt);
        M.x += M.vx * dt; M.y += M.vy * dt;
        if (M.y < W.y) { M.y = W.y; M.vy = Math.max(0, M.vy); }
        if (now - M.t0 > 260 && ground - M.y > 30) M.mode = 'chute';              // always opens the parachute
        break;
      case 'chute':
        M.vy += (150 - M.vy) * Math.min(1, dt * 4.5);
        M.vx += (Math.sin(now / 700) * 38 - M.vx) * Math.min(1, dt * 1.6);
        M.x += M.vx * dt; M.y += M.vy * dt;
        break;
      case 'ground':
        M.y = ground; M.vx += (0 - M.vx) * Math.min(1, dt * 8); M.x += M.vx * dt;
        if (now > M.until) toRocket();
        break;
      case 'rocket': {
        const tx = clamp(M.x, d.minX, d.maxX), ty = d.y;
        const cx = (d.r.left + d.r.right) / 2 - SPW / 2;
        const gx = clamp(cx, d.minX, d.maxX);
        if (isSamurai()) {
          if (M.ph === 0) {
            M.vx = 0; M.vy = 0;
            if (now > M.until) {
              M.jx = M.x; M.jy = M.y; M.ph = 1; M.t0 = now;
              M.jdur = clamp(Math.hypot(gx - M.x, ty - M.y) * 1.1, 550, 900);
              if (Math.abs(gx - M.jx) > 4) M.dir = gx >= M.jx ? 1 : -1;
            }
            break;
          }
          const u = Math.min(1, (now - M.t0) / M.jdur);
          if (Math.abs(gx - M.jx) > 4) M.dir = gx >= M.jx ? 1 : -1;
          M.x = M.jx + (gx - M.jx) * u;
          M.y = M.jy + (ty - M.jy) * u - Math.sin(u * Math.PI) * (55 + Math.abs(ty - M.jy) * 0.15);
          M.s = u > 0.72 ? DS : OS;
          if (u >= 1 || now - M.since > 20000) { M.x = gx; M.y = ty; dockNow(d); }
          void tx;
          break;
        }
        if (M.ph === 0) { M.vx = 0; if (now > M.until) { M.ph = 1; M.t0 = now; } break; }   // ignition shake
        const dx = gx - M.x, dy = ty - M.y, dist = Math.hypot(dx, dy) || 1;
        let wx, wy;
        if (now - M.t0 < 450) { wx = 0; wy = -420; }                  // lift off straight up first
        else { const sp = Math.min(760, 70 + dist * 3.4); wx = dx / dist * sp; wy = dy / dist * sp; }
        const k = Math.min(1, dt * 3.4);
        M.vx += (wx - M.vx) * k; M.vy += (wy - M.vy) * k;
        M.x += M.vx * dt; M.y += M.vy * dt;
        M.s = dist < 150 ? DS : OS;
        if (dist < 5 && now - M.t0 > 450) dockNow(d);
        if (now - M.since > 20000) { M.x = gx; M.y = ty; dockNow(d); }   // watchdog: never get stuck away from home
        void tx;
        break;
      }
    }

    // landing / screen edges
    if (M.mode === 'fall' || M.mode === 'chute') {
      if (M.x < minGX) { M.x = minGX; M.vx = Math.abs(M.vx) * .4; } else if (M.x > maxGX) { M.x = maxGX; M.vx = -Math.abs(M.vx) * .4; }
      if (M.y >= ground) { M.y = ground; land(); }
    }
    if (M.mode === 'ground') M.x = clamp(M.x, minGX, maxGX);

    if (docked) {                                    // follow the island while it springs open / closed
      const out = M.x > d.maxX ? M.x - d.maxX : M.x < d.minX ? M.x - d.minX : 0;     // follows quickly when the island is dragged away
      if (out) M.x -= Math.sign(out) * Math.min(Math.abs(out), Math.max(260, Math.abs(out) * 12) * dt);
      M.x += M.vx * dt; M.x = clamp(M.x, Math.min(d.minX, M.x), Math.max(d.maxX, M.x));
      M.y += (d.y - M.y) * Math.min(1, dt * 14); M.s = DS;
    }

    // visibility
    const visible = !docked || d.show;
    setVisible(visible);

    // window position (only when it actually changed)
    const bx = Math.round(M.x) - OX, by = Math.round(M.y) - OY, key = bx + ',' + by;
    if (key !== lastBounds && shown) { lastBounds = key; win.setBounds({ x: bx, y: by, width: WW, height: WH }); }

    const sam = isSamurai();
    busy = !docked || M.mode === 'walk' || now < M.slashUntil || now < M.landUntil || Math.abs(M.vx) > .5 || Math.abs(d.y - M.y) > .5 || M.x > d.maxX + .5 || M.x < d.minX - .5;

    // state for the sprite (only when something changed)
    const slash = sam && now < M.slashUntil && now >= M.landUntil;
    const crouch = sam && ((M.mode === 'rocket' && M.ph === 0) || (M.mode === 'ground' && now < M.landUntil));
    let jumpCol = 2;
    if (sam && M.mode === 'rocket' && M.ph === 1) {
      const u = Math.min(1, (now - M.t0) / M.jdur);
      jumpCol = u < 0.18 ? 1 : u < 0.65 ? 2 : u < 0.88 ? 3 : 4;
    }
    const walking = !slash && Math.abs(M.vx) > 6 && (docked || M.mode === 'ground');
    const st = {
      char: sam ? 'samurai' : 'claude', dir: M.dir, slash, crouch, jumpCol,
      mode: docked ? 'dock' : M.mode, on: visible, walk: walking, air: M.mode === 'drag' || M.mode === 'fall' || M.mode === 'chute' || M.mode === 'rocket',
      chute: M.mode === 'chute', rocket: M.mode === 'rocket', shake: !sam && M.mode === 'rocket' && M.ph === 0,
      drag: M.mode === 'drag', docked, ground: M.mode === 'ground', playing,
      notes: playing && (docked || M.mode === 'ground' || M.mode === 'drag' || M.mode === 'fall'),
      scale: +((M.mode === 'drag' || M.mode === 'fall' || M.mode === 'chute' || M.mode === 'ground' ? OS : (M.mode === 'rocket' ? M.s : DS)) * ms).toFixed(3),
      accent: ctx.island.accent || '#d97757'
    };
    const k2 = JSON.stringify(st);
    if (k2 !== sentKey) { sentKey = k2; win.webContents.send('m-state', st); }
  }

  // ----- ipc from the mascot window -----
  ipcMain.on('m-ignore', (_e, v) => {
    if (!win || win.isDestroyed()) return;
    if (v) win.setIgnoreMouseEvents(true, { forward: true }); else win.setIgnoreMouseEvents(false);
  });
  ipcMain.on('m-hover', (_e, v) => ctx.toIsland('mascot-hover', !!v));
  ipcMain.on('m-ping', () => { M.ping = Date.now(); });
  ipcMain.on('m-grab', () => {
    if (M.mode === 'drag') return;
    M.ping = Date.now();
    M.mode = 'drag'; M.thr.vx = M.thr.vy = 0; M.vx = M.vy = 0;
    ctx.toIsland('collapse');
  });
  function dropMascot() {
    if (M.mode !== 'drag') return;
    const c = screen.getCursorScreenPoint(), r = islandRect(), pad = 14;
    const onIsland = c.x >= r.left - pad && c.x <= r.right + pad && c.y >= r.top - pad && c.y <= r.bottom + pad;
    if (onIsland) { M.mode = 'stand'; M.s = DS; M.until = Date.now() + 1200; return; }
    M.mode = 'fall'; M.t0 = Date.now();
    M.vx = clamp(M.thr.vx, -700, 700); M.vy = clamp(M.thr.vy, -700, 500);
  }
  ipcMain.on('m-drop', dropMascot);

  return {
    create,
    setEnabled(v) {
      enabled = !!v;
      if (!win || win.isDestroyed()) return;
      if (!enabled) { clearTimeout(timer); timer = null; shown = false; win.hide(); sentKey = ''; return; }
      M.mode = 'stand'; M.init = false; M.vx = M.vy = 0; last = Date.now(); lastBounds = '';
      if (!timer) loop();
    },
    refresh() { sentKey = ''; if (enabled) tick(); },
    recall(force) {
      if (force && (M.mode === 'stand' || M.mode === 'walk')) { M.init = false; return; } if (M.mode === 'ground' || M.mode === 'fall' || M.mode === 'chute') { if (M.mode !== 'ground') land(); toRocket(); } },
    bounds() { return win && !win.isDestroyed() ? win.getBounds() : null; },
    destroy() { clearTimeout(timer); }
  };
};
