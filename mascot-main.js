// Mascot window + physics (runs in the main process at ~60 fps, moves a tiny transparent window around the whole screen).
// Modes: stand | walk   -> living inside the island
//        drag           -> held by the cursor
//        fall | chute   -> dropped: free fall, parachute when high enough
//        ground         -> wandering along the bottom of the screen (above the taskbar)
//        rocket         -> flying back to the island, smooth steering
const { BrowserWindow, screen, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const ItachiEngine = require('./itachi-engine');

const atlasData = JSON.parse(fs.readFileSync(path.join(__dirname, 'assets', 'atlas.json'), 'utf8'));

const DS = 0.95, OS = 1.35, SPW = 48, SPH = 33; // docked / outside scale, sprite size (unscaled)
const OX = 206, OY = 120, WW = 460, WH = 220;     // sprite offset inside the window, window size
const rnd = (a, b) => a + Math.random() * (b - a);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

module.exports = function createMascot(ctx) {
  // ctx: { island: {state, playing, accent}, toIsland(channel, payload) }
  let win, timer, last = Date.now();
  const M = {
    mode: 'stand', x: 0, y: 0, vx: 0, vy: 0, s: DS, until: 0, dir: 1, init: false, ph: 0, t0: 0, tx: 0, fellFrom: 0, since: 0,
    thr: { x: 0, y: 0, vx: 0, vy: 0 }, slashUntil: 0, landUntil: 0, slashAt: 0, groomAt: 0, groomUntil: 0, jx: 0, jy: 0, jdur: 750,
    restPhase: 'none', restUntil: 0, restSide: 'right', gAct: 'idle', actUntil: 0,
    teleRecall: false, teleMoved: false
  };
  let sentKey = '', shown = false, lastBounds = '', hideTimer = null, lastChar = '';

  // Dedicated Phase 2-5 Itachi animation/state-machine controller
  const itFx = { noteHitSeq: 0, noteHitKind: 'lightning', projSeq: 0, shakeSeq: 0 };
  const itAI = { moveDir: 0, run: false, until: 0, skillCooldown: 0, restUntil: 0, skillBag: [], lastSkill: '' };
  function shuffleArr(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp;
    }
    return arr;
  }
  function nextAutonomousSkill(span) {
    if (!itAI.skillBag.length) {
      itAI.skillBag = shuffleArr(['cast_lightning', 'fire_breath', 'teleport', 'jump', 'rest']);
      if (itAI.skillBag.length > 1 && itAI.skillBag[itAI.skillBag.length - 1] === itAI.lastSkill) {
        const tmp = itAI.skillBag[0];
        itAI.skillBag[0] = itAI.skillBag[itAI.skillBag.length - 1];
        itAI.skillBag[itAI.skillBag.length - 1] = tmp;
      }
    }
    let pick = itAI.skillBag.pop();
    if (pick === 'teleport' && span <= 20) pick = 'cast_lightning';
    itAI.lastSkill = pick;
    return pick;
  }
  function faceOpenSide(x, minX, maxX) {
    itachiCtrl.facing = (maxX - x) >= (x - minX) ? 1 : -1;
  }
  const itachiCtrl = new ItachiEngine.ItachiController(atlasData, {
    walkSpeed: 36,
    runSpeed: 105,
    accel: 320,
    decel: 420,
    teleportDistance: 95,
    onEvent(ev, info) {
      if (ev === 'spawnHitbox') {
        itFx.noteHitSeq++;
        itFx.noteHitKind = info.state === 'fire_breath' ? 'fire' : 'lightning';
      } else if (ev === 'spawnFireProjectile') {
        itFx.projSeq++;
      } else if (ev === 'screenShakeSmall') {
        itFx.shakeSeq++;
      }
    }
  });
  function resetItachiAI(now) {
    itAI.moveDir = 0;
    itAI.run = false;
    itAI.until = now + rnd(2600, 4400);
    itAI.skillCooldown = now + rnd(4200, 7200);
    itAI.restUntil = 0;
    itachiCtrl.vx = 0;
    itachiCtrl.vy = 0;
    itachiCtrl.buffer = null;
    itachiCtrl.activeHitbox = null;
    itachiCtrl.shadowVisible = true;
    itachiCtrl.collisionEnabled = true;
    itachiCtrl.projectiles = [];
    itachiCtrl.state = 'idle';
    itachiCtrl.frameIndex = 0;
    itachiCtrl.frameElapsed = 0;
  }
  function tickItachiController(now, dtMs, d, ground, minY, minGX, maxGX, playing, docked, chasing) {
    const span = docked ? (d.maxX - d.minX) : (maxGX - minGX);
    if (docked) {
      // Allow smooth chase pull when island moved away instead of instant snap
      if (chasing) itachiCtrl.setBounds(Math.min(M.x, d.minX), Math.max(M.x, d.maxX));
      else itachiCtrl.setBounds(d.minX, d.maxX);
      itachiCtrl.groundY = d.y;
      itachiCtrl.cfg.jumpVy = -185;
      itachiCtrl.cfg.teleportDistance = clamp(span * 0.65, 24, 95);
      if (itachiCtrl.state !== 'jump') {
        itachiCtrl.y = d.y;
        itachiCtrl.onGround = true;
      }
    } else {
      itachiCtrl.setBounds(minGX, maxGX);
      itachiCtrl.groundY = ground;
      itachiCtrl.cfg.jumpVy = -315;
      itachiCtrl.cfg.teleportDistance = 105;
      if (itachiCtrl.state !== 'jump') {
        itachiCtrl.y = ground;
        itachiCtrl.onGround = true;
      }
    }
    itachiCtrl.x = M.x;

    const committed = itachiCtrl.isCommitted();
    let moveDir = 0, run = false, rest = false;

    if (!playing) {
      // Never interrupt an active committed skill; rest only after it finishes
      itAI.moveDir = 0;
      itAI.run = false;
      itAI.restUntil = 0;
      rest = !committed && itachiCtrl.state !== 'jump';
    } else if (chasing) {
      // Island moved away: dash smoothly back into view without firing skills
      moveDir = M.x > d.maxX ? -1 : 1;
      run = true;
      itAI.moveDir = 0;
      itAI.run = false;
      itAI.restUntil = 0;
    } else if (now < itAI.restUntil) {
      // Autonomous seated rest break while playing
      itAI.moveDir = 0;
      itAI.run = false;
      rest = !committed && itachiCtrl.state !== 'jump';
    } else if (!committed && itachiCtrl.state !== 'idle_bat' && itachiCtrl.state !== 'jump') {
      if (now >= itAI.until) {
        if (itAI.moveDir !== 0) {
          // After walking/running, ALWAYS return to calm idle pause
          itAI.moveDir = 0;
          itAI.run = false;
          itAI.until = now + rnd(2800, 5000);
        } else {
          const r = Math.random();
          if (now >= itAI.skillCooldown && r < 0.56) {
            // Shuffle-bag guarantees ALL states (lightning, fire, teleport, jump, rest) appear naturally
            const skill = nextAutonomousSkill(span);
            if (skill === 'rest') {
              itAI.restUntil = now + rnd(3600, 6200);
              itAI.skillCooldown = itAI.restUntil + rnd(6500, 11500);
              itAI.until = itAI.restUntil + rnd(2600, 4400);
              rest = true;
            } else {
              if (skill === 'cast_lightning' || skill === 'fire_breath' || skill === 'teleport') {
                faceOpenSide(M.x, itachiCtrl.bounds.minX, itachiCtrl.bounds.maxX);
              }
              itachiCtrl.queueAction(skill);
              itAI.skillCooldown = now + rnd(6500, 11500);
              itAI.until = now + rnd(3400, 5800);
            }
          } else if (r < 0.84 && span > 18) {
            const leftSpace = M.x - itachiCtrl.bounds.minX;
            const rightSpace = itachiCtrl.bounds.maxX - M.x;
            itAI.moveDir = leftSpace < 16 ? 1 : rightSpace < 16 ? -1 : (Math.random() < 0.5 ? -1 : 1);
            itAI.run = docked ? (span > 55 && Math.random() < 0.30) : (Math.random() < 0.38);
            itAI.until = now + (itAI.run ? (docked ? rnd(650, 1050) : rnd(1000, 1700)) : rnd(2000, 3600));
          } else {
            itAI.moveDir = 0;
            itAI.run = false;
            itAI.until = now + rnd(2800, 5000);
          }
        }
      }
      if (!rest) {
        moveDir = itAI.moveDir;
        run = itAI.run;
        // Turn away from edges smoothly during patrol
        if (moveDir < 0 && M.x <= itachiCtrl.bounds.minX + 4) { moveDir = 1; itAI.moveDir = 1; }
        if (moveDir > 0 && M.x >= itachiCtrl.bounds.maxX - 4) { moveDir = -1; itAI.moveDir = -1; }
      }
    }

    itachiCtrl.update(dtMs, { moveDir, run, rest, disableAmbientBat: !playing || chasing || rest });
    M.x = clamp(itachiCtrl.x, itachiCtrl.bounds.minX, itachiCtrl.bounds.maxX);
    if (itachiCtrl.state === 'jump') {
      M.y = Math.max(minY, itachiCtrl.y);
    }
    M.vx = itachiCtrl.vx;
    M.dir = itachiCtrl.facing;
    M.mode = docked ? (Math.abs(itachiCtrl.vx) > 4 ? 'walk' : 'stand') : 'ground';
  }
  function triggerItachiAction(action) {
    if (!isItachi()) return false;
    if (M.mode !== 'stand' && M.mode !== 'walk' && M.mode !== 'ground') return false;
    let act = action || 'random';
    if (act === 'random') {
      const pool = ['cast_lightning', 'fire_breath', 'teleport', 'jump'];
      act = pool[Math.floor(Math.random() * pool.length)];
    }
    if (act === 'cast_lightning' || act === 'fire_breath' || act === 'teleport') {
      faceOpenSide(M.x, itachiCtrl.bounds.minX, itachiCtrl.bounds.maxX);
    }
    itAI.restUntil = 0;
    const ok = itachiCtrl.queueAction(act);
    itAI.moveDir = 0;
    itAI.run = false;
    itAI.until = Date.now() + rnd(3500, 6000);
    busy = true;
    tick();
    return ok;
  }

  const disp = () => ctx.display();                 // the screen the island is currently on (multi-monitor)
  const islandRect = () => ctx.islandRect();
  const charType = () => (ctx.char && ctx.char()) || 'claude';
  const isSamurai = () => charType() === 'samurai';
  const isCat = () => charType() === 'cat';
  const isItachi = () => charType() === 'itachi';
  const MS = () => (ctx.scale ? ctx.scale() : 1);
  let enabled = true;
  function dock() {
    const r = islandRect(), st = ctx.island.state, ms = MS(), sw = SPW * DS * ms, sh = SPH * DS * ms;
    if (st === 'expanded') { const mx = r.right - 16 - sw; return { show: true, r, minX: Math.min(r.left + r.w * .78, mx), maxX: mx, sitLeft: mx, sitRight: r.right - 12 - sw, y: r.bottom - sh - 8, expanded: true }; }   // free corner, clear of the buttons
    if (st === 'compact' || st === 'idle') return { show: true, r, minX: r.left + 34, maxX: r.right - 44 - sw, sitLeft: r.left + 28, sitRight: r.right - 38 - sw, y: r.top + (r.h - sh) / 2 + 1, expanded: false };
    return { show: false, r, minX: r.left + 34, maxX: r.right - 44 - sw, sitLeft: r.left + 28, sitRight: r.right - 38 - sw, y: r.top + 6, expanded: false };
  }

  // 60 fps while anything moves, 10 fps while he is just standing in the island (saves CPU)
  let busy = true;
  function loop() { if (!enabled) { timer = null; return; } tick(); timer = setTimeout(loop, busy ? 16 : 100); }

  function create() {
    win = new BrowserWindow({
      width: WW, height: WH, frame: false, transparent: true, resizable: false, movable: false, skipTaskbar: true,
      alwaysOnTop: true, focusable: false, hasShadow: false, show: false, fullscreenable: false,
      icon: path.join(__dirname, 'assets', 'xs.ico'),
      webPreferences: { preload: path.join(__dirname, 'mascot-preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false, devTools: false }
    });
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setIgnoreMouseEvents(true, { forward: true });
    win.loadFile('mascot.html');
    win.webContents.on('did-finish-load', () => {
      win.webContents.send('m-atlas', atlasData);
      sentKey = '';
      tick();
    });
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

  function startRest(now, onGround) {
    M.restPhase = 'stroll'; M.slashAt = 0; M.slashUntil = 0; M.groomAt = 0; M.groomUntil = 0;
    M.dir = Math.random() < .5 ? -1 : 1;
    M.restUntil = now + (onGround ? rnd(3500, 6500) : rnd(1800, 3200));
    if (onGround) { M.gAct = 'walk'; M.actUntil = now + rnd(1400, 2600); }
    else M.mode = 'walk';
  }
  function wakeUp(now) {
    if (isSamurai() && (M.restPhase === 'sit' || M.restPhase === 'down1' || M.restPhase === 'down2')) {
      M.restPhase = 'up1'; M.restUntil = now + 220;
    } else if (isCat() && (M.restPhase === 'sit' || M.restPhase === 'down1')) {
      M.restPhase = 'up1'; M.restUntil = now + 240;
    } else M.restPhase = 'none';
  }
  function pickGroundAction(now) {
    const r = Math.random(), sam = isSamurai(), cat = isCat();
    if (cat) {
      if (M.gAct !== 'idle') {
        M.gAct = 'idle'; M.actUntil = now + rnd(2400, 4800);
        const p = Math.random();
        if (p < .35) { M.groomAt = now + rnd(900, 1800); M.slashAt = 0; }
        else if (p < .60) { M.slashAt = now + rnd(900, 1800); M.groomAt = 0; }
        else { M.groomAt = 0; M.slashAt = 0; }
      } else if (r < 0.55) {
        M.gAct = 'walk'; M.dir = Math.random() < .5 ? -1 : 1; M.actUntil = now + rnd(1800, 4000);
        M.groomAt = 0; M.slashAt = 0;
      } else if (r < 0.75) {
        M.gAct = 'run'; M.dir = Math.random() < .5 ? -1 : 1; M.actUntil = now + rnd(1000, 2000);
        M.groomAt = 0; M.slashAt = 0;
      } else {
        M.gAct = 'idle'; M.actUntil = now + rnd(2400, 4800);
        const p = Math.random();
        if (p < .35) { M.groomAt = now + rnd(900, 1800); M.slashAt = 0; }
        else if (p < .60) { M.slashAt = now + rnd(900, 1800); M.groomAt = 0; }
        else { M.groomAt = 0; M.slashAt = 0; }
      }
      return;
    }
    if (r < 0.35) {
      M.gAct = 'idle'; M.actUntil = now + rnd(1500, 4200); M.groomAt = 0;
      M.slashAt = (sam && Math.random() < .45) ? now + rnd(400, 1200) : 0;
    } else if (r < 0.78) {
      M.gAct = 'walk'; M.dir = Math.random() < .5 ? -1 : 1; M.actUntil = now + rnd(1800, 4500); M.groomAt = 0;
      M.slashAt = (sam && Math.random() < .55) ? now + rnd(500, 1500) : 0;
    } else if (sam) {
      M.gAct = 'run'; M.dir = Math.random() < .5 ? -1 : 1; M.actUntil = now + rnd(1000, 2200); M.groomAt = 0;
      M.slashAt = Math.random() < .4 ? now + rnd(700, 1400) : 0;
    } else {
      M.gAct = 'walk'; M.dir = Math.random() < .5 ? -1 : 1; M.actUntil = now + rnd(1500, 3500); M.slashAt = 0; M.groomAt = 0;
    }
  }
  function tickDocked(now, dt, d, playing, sam, cat) {
    if (!playing) {
      M.slashAt = 0; M.slashUntil = 0; M.groomAt = 0; M.groomUntil = 0;
      if (M.restPhase === 'none' || M.restPhase === 'up1' || M.restPhase === 'up2') startRest(now, false);
      switch (M.restPhase) {
        case 'stroll':
          M.mode = 'walk';
          M.vx += (M.dir * 18 - M.vx) * Math.min(1, dt * 5);
          if (M.x < d.minX + 2) M.dir = 1; else if (M.x > d.maxX - 2) M.dir = -1;
          if (now >= M.restUntil) {
            M.restPhase = 'to_wall';
            M.restSide = d.expanded ? 'right' : ((M.x - d.minX) <= (d.maxX - M.x) ? 'left' : 'right');
          }
          break;
        case 'to_wall':
          if (sam) {
            const tx = d.expanded ? d.sitRight : (M.restSide === 'left' ? d.sitLeft : d.sitRight);
            M.dir = tx >= M.x ? 1 : -1;
            M.vx += (M.dir * 22 - M.vx) * Math.min(1, dt * 6);
            M.mode = 'walk';
            if (Math.abs(M.x - tx) <= 2) {
              M.x = tx; M.vx = 0; M.mode = 'stand';
              M.dir = (d.expanded || M.restSide === 'right') ? -1 : 1;
              M.restPhase = 'pause'; M.restUntil = now + 450;
            }
          } else {
            M.vx = 0; M.mode = 'stand'; M.restPhase = 'pause'; M.restUntil = now + 400;
          }
          break;
        case 'pause':
          M.vx = 0; M.mode = 'stand';
          if (now >= M.restUntil) {
            if (sam) { M.restPhase = 'down1'; M.restUntil = now + 220; }
            else if (cat) { M.restPhase = 'down1'; M.restUntil = now + 360; }
            else M.restPhase = 'sit';
          }
          break;
        case 'down1':
          M.vx = 0; M.mode = 'stand';
          if (now >= M.restUntil) {
            if (sam) { M.restPhase = 'down2'; M.restUntil = now + 260; }
            else M.restPhase = 'sit';
          }
          break;
        case 'down2':
          M.vx = 0; M.mode = 'stand';
          if (now >= M.restUntil) M.restPhase = 'sit';
          break;
        case 'sit':
          M.vx = 0; M.mode = 'stand';
          if (sam) {
            if (d.expanded) {
              M.restSide = 'right'; M.dir = -1;
              M.x += (d.sitRight - M.x) * Math.min(1, dt * 12);
            } else {
              const tx = M.restSide === 'left' ? d.sitLeft : d.sitRight;
              M.dir = M.restSide === 'left' ? 1 : -1;
              M.x += (tx - M.x) * Math.min(1, dt * 12);
            }
          }
          break;
      }
      return;
    }
    if (M.restPhase !== 'none') {
      M.vx = 0; M.mode = 'stand';
      if (M.restPhase === 'up1') {
        if (now >= M.restUntil) {
          if (sam) { M.restPhase = 'up2'; M.restUntil = now + 180; }
          else { M.restPhase = 'none'; M.until = now + rnd(1200, 3000); }
        }
      } else if (M.restPhase === 'up2') {
        if (now >= M.restUntil) { M.restPhase = 'none'; M.until = now + rnd(1200, 3000); }
      } else wakeUp(now);
      return;
    }
    if (cat && M.groomAt && now >= M.groomAt && M.mode === 'stand' && now >= M.slashUntil) {
      M.groomAt = 0; M.groomUntil = now + 3850; M.slashAt = 0; M.until = M.groomUntil + rnd(1800, 3500);
    }
    if (now < M.groomUntil) { M.vx = 0; M.mode = 'stand'; return; }
    if (M.slashAt && now >= M.slashAt) {
      if (cat) {
        M.mode = 'stand'; M.vx = 0; M.slashAt = 0; M.slashUntil = now + 1200; M.until = M.slashUntil + rnd(1800, 3500);
      } else {
        M.slashAt = 0; M.slashUntil = now + 640; M.until = Math.max(M.until, M.slashUntil + 350);
      }
    }
    if (now < M.slashUntil) { M.vx = 0; return; }
    if (M.mode === 'stand') {
      M.vx += (0 - M.vx) * Math.min(1, dt * 8);
      if (now > M.until) {
        if (Math.random() < .6) {
          M.mode = 'walk'; M.dir = Math.random() < .5 ? -1 : 1; M.until = now + rnd(1200, 3200); M.groomAt = 0;
          M.slashAt = (sam && Math.random() < .65) ? now + rnd(300, 800) : 0;
        } else if (cat) {
          M.until = now + rnd(3000, 6000);
          const p = Math.random();
          if (p < .35) { M.groomAt = now + rnd(900, 1800); M.slashAt = 0; }
          else if (p < .60) { M.slashAt = now + rnd(900, 1800); M.groomAt = 0; }
          else { M.groomAt = 0; M.slashAt = 0; }
        } else {
          M.until = now + rnd(2000, 5000); M.groomAt = 0;
          M.slashAt = (sam && Math.random() < .45) ? now + rnd(400, 1100) : 0;
        }
      }
    } else {
      M.vx += (M.dir * 20 - M.vx) * Math.min(1, dt * 5);
      if (M.x < d.minX + 2) M.dir = 1; else if (M.x > d.maxX - 2) M.dir = -1;
      if (now > M.until) {
        M.mode = 'stand'; M.slashAt = 0;
        if (cat) {
          M.until = now + rnd(3200, 6200);
          const p = Math.random();
          if (p < .35) M.groomAt = now + rnd(1000, 2000);
          else if (p < .60) M.slashAt = now + rnd(1000, 2000);
          else { M.groomAt = 0; M.slashAt = 0; }
        } else {
          M.until = now + rnd(2000, 5000); M.groomAt = 0;
        }
      }
    }
  }

  function land() {
    const now = Date.now();
    M.mode = 'ground'; M.s = OS; M.vx = M.vy = 0; M.ph = 0; M.since = now; M.restPhase = 'none'; M.slashAt = 0; M.groomAt = 0; M.groomUntil = 0;
    if (isSamurai()) {
      M.landUntil = now + 150;
      if (ctx.island.playing) { M.slashUntil = now + 150 + 640; M.gAct = 'idle'; M.actUntil = now + 150 + 640 + rnd(800, 2000); }
      else { M.slashUntil = 0; startRest(now, true); }
    } else if (isCat()) {
      M.landUntil = now + 220;
      if (ctx.island.playing) { M.slashUntil = now + 220 + 1200; M.gAct = 'idle'; M.actUntil = now + 220 + 1200 + rnd(1800, 3400); }
      else { M.slashUntil = 0; startRest(now, true); }
    } else if (isItachi()) {
      M.landUntil = now + 260; M.slashUntil = 0;
      if (ctx.island.playing) { M.gAct = 'idle'; M.actUntil = now + 260 + rnd(3500, 5800); M.groomAt = 0; M.slashAt = 0; }
      else startRest(now, true);
    } else {
      M.landUntil = 0; M.slashUntil = 0;
      if (ctx.island.playing) { M.gAct = 'idle'; M.actUntil = now + rnd(900, 2200); }
      else startRest(now, true);
    }
  }
  function toRocket() {
    const now = Date.now();
    M.mode = 'rocket'; M.s = OS; M.ph = 0; M.t0 = now; M.since = now;
    M.landUntil = 0; M.slashUntil = 0; M.slashAt = 0; M.groomAt = 0; M.groomUntil = 0; M.restPhase = 'none'; M.gAct = 'idle';
    M.teleRecall = isItachi() && Math.random() < 0.5;
    M.teleMoved = false;
    if (M.teleRecall) {
      itachiCtrl.vx = 0;
      itachiCtrl.vy = 0;
      itachiCtrl.buffer = null;
      itachiCtrl.activeHitbox = null;
      itachiCtrl.projectiles = [];
      itachiCtrl.state = 'teleport';
      itachiCtrl.frameIndex = 0;
      itachiCtrl.frameElapsed = 0;
      itachiCtrl.shadowVisible = true;
      itachiCtrl.collisionEnabled = true;
    }
    M.until = now + (isItachi() ? 240 : (isSamurai() || isCat()) ? 200 : 650);
  }
  function dockNow(d) {
    M.mode = 'stand'; M.s = DS; M.vx = M.vy = 0; M.until = Date.now() + (isItachi() ? rnd(3000, 5000) : 1200);
    M.x = clamp(M.x, d.minX, d.maxX);
    M.slashUntil = 0; M.landUntil = 0; M.slashAt = 0; M.groomAt = 0; M.groomUntil = 0; M.restPhase = 'none'; M.gAct = 'idle';
    M.teleRecall = false; M.teleMoved = false;
    if (isItachi()) resetItachiAI(Date.now());
  }

  function tick() {
    if (!win || win.isDestroyed()) return;
    const now = Date.now(), dt = Math.min(.05, (now - last) / 1000); last = now;
    const d = dock(), W = disp().workArea, playing = !!ctx.island.playing, ms = MS(), sam = isSamurai(), cat = isCat(), itachi = isItachi();
    const ground = W.y + W.height - Math.round(SPH * OS * ms) + Math.round(3 * OS * ms), minGX = W.x, maxGX = W.x + W.width - Math.round(SPW * OS * ms);
    const leftSitX = W.x - Math.round(7 * OS * ms), rightSitX = W.x + W.width - Math.round(41 * OS * ms);
    let docked = M.mode === 'stand' || M.mode === 'walk';

    if (!M.init) { M.init = true; M.x = (d.minX + d.maxX) / 2; M.y = d.y; if (itachi) resetItachiAI(now); }

    const samWallPre = sam && (M.restPhase === 'to_wall' || M.restPhase === 'pause' || M.restPhase === 'down1' || M.restPhase === 'down2' || M.restPhase === 'sit');
    const preLo = samWallPre ? Math.min(d.minX, d.sitLeft) : d.minX;
    const preHi = samWallPre ? Math.max(d.maxX, d.sitRight) : d.maxX;
    const chasingPre = docked && (M.x > preHi + 15 || M.x < preLo - 15);

    if (itachi && (docked || M.mode === 'ground')) {
      tickItachiController(now, dt * 1000, d, ground, W.y, minGX, maxGX, playing, docked, chasingPre);
      if (M.mode === 'ground') {
        if (itachiCtrl.state !== 'jump') {
          M.y += (ground - M.y) * Math.min(1, dt * 14);
          if (Math.abs(ground - M.y) < 0.5) M.y = ground;
        }
        M.s = OS;
      }
      if (now < M.landUntil) {
        itachiCtrl.state = 'jump';
        itachiCtrl.frameIndex = 5;
      }
    } else {
      switch (M.mode) {
        case 'stand':
        case 'walk':
          tickDocked(now, dt, d, playing, sam, cat);
          break;
      case 'drag': {
        if (now - M.ping > 1200) { M.ping = now; dropMascot(); break; }       // watchdog: release if the window stopped reporting
        const c = screen.getCursorScreenPoint();
        const nx = c.x - SPW / 2, ny = c.y - 12, k = Math.min(1, dt * 30);
        M.thr.vx += ((nx - M.x) / Math.max(dt, .001) - M.thr.vx) * .3; M.thr.vy += ((ny - M.y) / Math.max(dt, .001) - M.thr.vy) * .3;
        M.x += (nx - M.x) * k; M.y += (ny - M.y) * k; M.s = OS;
        break;
      }
      case 'fall':
        M.s = OS;
        M.vy += 1800 * dt; M.vx *= 1 - Math.min(1, .9 * dt);
        M.x += M.vx * dt; M.y += M.vy * dt;
        if (M.y < W.y) { M.y = W.y; M.vy = Math.max(0, M.vy); }
        if (now - M.t0 > 260 && ground - M.y > 30) M.mode = 'chute';              // always opens the parachute
        break;
      case 'chute':
        M.s = OS;
        M.vy += (150 - M.vy) * Math.min(1, dt * 4.5);
        M.vx += (Math.sin(now / 700) * 38 - M.vx) * Math.min(1, dt * 1.6);
        M.x += M.vx * dt; M.y += M.vy * dt;
        break;
      case 'ground': {
        M.s = OS;
        const sitting = M.restPhase === 'sit' || M.restPhase === 'down2' || M.restPhase === 'up1';
        const targetY = ground + (sam && sitting ? Math.round(6 * OS * ms) : 0);
        M.y += (targetY - M.y) * Math.min(1, dt * 14);
        if (Math.abs(targetY - M.y) < 0.5) M.y = targetY;
        if (now < M.landUntil || now < M.slashUntil || now < M.groomUntil) { M.vx = 0; break; }
        if (playing) {
          if (M.restPhase !== 'none') {
            M.vx = 0;
            if (M.restPhase === 'up1') {
              if (now >= M.restUntil) {
                if (sam) { M.restPhase = 'up2'; M.restUntil = now + 180; }
                else { M.restPhase = 'none'; pickGroundAction(now); }
              }
            } else if (M.restPhase === 'up2') {
              if (now >= M.restUntil) { M.restPhase = 'none'; pickGroundAction(now); }
            } else wakeUp(now);
            break;
          }
          if (cat && M.groomAt && now >= M.groomAt && M.gAct === 'idle') {
            M.groomAt = 0; M.groomUntil = now + 3850; M.slashAt = 0; M.actUntil = M.groomUntil + rnd(1800, 3400);
            M.vx = 0; break;
          }
          if (M.slashAt && now >= M.slashAt) {
            if (cat) {
              M.gAct = 'idle'; M.slashAt = 0; M.slashUntil = now + 1200; M.actUntil = M.slashUntil + rnd(1800, 3400);
            } else {
              M.slashAt = 0; M.slashUntil = now + 640; M.actUntil = Math.max(M.actUntil, M.slashUntil + rnd(600, 1500));
            }
            M.vx = 0; break;
          }
          if (now >= M.actUntil) pickGroundAction(now);
          if (M.gAct === 'idle') M.vx += (0 - M.vx) * Math.min(1, dt * 8);
          else if (M.gAct === 'walk') {
            M.vx += (M.dir * 38 - M.vx) * Math.min(1, dt * 5);
            if (M.x < minGX + 10) M.dir = 1; else if (M.x > maxGX - 10) M.dir = -1;
          } else {
            M.vx += (M.dir * 95 - M.vx) * Math.min(1, dt * 6);
            if (M.x < minGX + 16) M.dir = 1; else if (M.x > maxGX - 16) M.dir = -1;
          }
          M.x = clamp(M.x + M.vx * dt, minGX, maxGX);
        } else {
          M.slashAt = 0; M.slashUntil = 0; M.groomAt = 0; M.groomUntil = 0;
          if (M.restPhase === 'none' || M.restPhase === 'up1' || M.restPhase === 'up2') startRest(now, true);
          switch (M.restPhase) {
            case 'stroll':
              if (now >= M.actUntil) {
                if (M.gAct === 'walk') { M.gAct = 'idle'; M.actUntil = now + rnd(600, 1100); }
                else { M.gAct = 'walk'; M.dir = Math.random() < .5 ? -1 : 1; M.actUntil = now + rnd(1200, 2500); }
              }
              if (M.gAct === 'walk') {
                M.vx += (M.dir * 34 - M.vx) * Math.min(1, dt * 5);
                if (M.x < minGX + 12) M.dir = 1; else if (M.x > maxGX - 12) M.dir = -1;
              } else M.vx += (0 - M.vx) * Math.min(1, dt * 8);
              M.x = clamp(M.x + M.vx * dt, minGX, maxGX);
              if (now >= M.restUntil) {
                if (sam) { M.restPhase = 'to_wall'; M.restSide = (M.x - minGX) <= (maxGX - M.x) ? 'left' : 'right'; }
                else { M.vx = 0; M.restPhase = 'pause'; M.restUntil = now + 400; }
              }
              break;
            case 'to_wall': {
              const tx = M.restSide === 'left' ? leftSitX : rightSitX;
              M.dir = tx >= M.x ? 1 : -1;
              M.vx += (M.dir * 46 - M.vx) * Math.min(1, dt * 6);
              M.x += M.vx * dt;
              if (Math.abs(M.x - tx) <= 3) {
                M.x = tx; M.vx = 0; M.dir = M.restSide === 'left' ? 1 : -1;
                M.restPhase = 'pause'; M.restUntil = now + 450;
              }
              break;
            }
            case 'pause':
              M.vx = 0;
              if (now >= M.restUntil) {
                if (sam) { M.restPhase = 'down1'; M.restUntil = now + 220; }
                else if (cat) { M.restPhase = 'down1'; M.restUntil = now + 360; }
                else if (itachi) { M.restPhase = 'down1'; M.restUntil = now + 280; }
                else M.restPhase = 'sit';
              }
              break;
            case 'down1':
              M.vx = 0;
              if (now >= M.restUntil) {
                if (sam) { M.restPhase = 'down2'; M.restUntil = now + 260; }
                else M.restPhase = 'sit';
              }
              break;
            case 'down2':
              M.vx = 0;
              if (now >= M.restUntil) M.restPhase = 'sit';
              break;
            case 'sit':
              M.vx = 0;
              if (sam) {
                M.x = M.restSide === 'left' ? leftSitX : rightSitX;
                M.dir = M.restSide === 'left' ? 1 : -1;
              }
              break;
          }
        }
        break;
      }
      case 'rocket': {
        const tx = clamp(M.x, d.minX, d.maxX), ty = d.y;
        const cx = (d.r.left + d.r.right) / 2 - SPW / 2;
        const gx = clamp(cx, d.minX, d.maxX);
        if (itachi && M.teleRecall) {
          itachiCtrl.setBounds(M.x, M.x);
          itachiCtrl.x = M.x;
          itachiCtrl.groundY = M.y;
          itachiCtrl.y = M.y;
          itachiCtrl.onGround = true;
          itachiCtrl.update(dt * 1000, { moveDir: 0, run: false, rest: false, disableAmbientBat: true });
          if (!M.teleMoved && (itachiCtrl.frameIndex >= 7 || itachiCtrl.state !== 'teleport')) {
            M.teleMoved = true;
            M.x = gx;
            M.y = ty;
            M.s = DS;
          } else if (M.teleMoved) {
            M.x = gx;
            M.y = ty;
            M.s = DS;
          }
          if (itachiCtrl.state !== 'teleport' || now - M.since > 20000) {
            M.x = gx; M.y = ty; dockNow(d);
          }
          void tx;
          break;
        }
        if (isSamurai() || isCat() || isItachi()) {
          M.s = OS;
          if (M.ph === 0) {
            M.vx = 0; M.vy = 0;
            if (now > M.until) {
              M.jx = M.x; M.jy = M.y; M.ph = 1; M.t0 = now;
              M.jdur = isItachi()
                ? clamp(Math.hypot(gx - M.x, ty - M.y) * 1.25, 680, 960)
                : clamp(Math.hypot(gx - M.x, ty - M.y) * 1.1, 550, 900);
              if (Math.abs(gx - M.jx) > 4) M.dir = gx >= M.jx ? 1 : -1;
            }
            break;
          }
          const u = Math.min(1, (now - M.t0) / M.jdur);
          if (Math.abs(gx - M.jx) > 4) M.dir = gx >= M.jx ? 1 : -1;
          M.x = M.jx + (gx - M.jx) * u;
          M.y = M.jy + (ty - M.jy) * u - Math.sin(u * Math.PI) * (55 + Math.abs(ty - M.jy) * 0.15);
          if (u >= 1 || now - M.since > 20000) { M.x = gx; M.y = ty; dockNow(d); }
          void tx;
          break;
        }
        if (M.ph === 0) { M.s = OS; M.vx = 0; if (now > M.until) { M.ph = 1; M.t0 = now; } break; }   // ignition shake
        const dx = gx - M.x, dy = ty - M.y, dist = Math.hypot(dx, dy) || 1;
        let wx, wy;
        if (now - M.t0 < 450) { wx = 0; wy = -420; }                  // lift off straight up first
        else { const sp = Math.min(760, 70 + dist * 3.4); wx = dx / dist * sp; wy = dy / dist * sp; }
        const k = Math.min(1, dt * 3.4);
        M.vx += (wx - M.vx) * k; M.vy += (wy - M.vy) * k;
        M.x += M.vx * dt; M.y += M.vy * dt;
        M.s = dist < 40 ? DS : OS;
        if (dist < 5 && now - M.t0 > 450) dockNow(d);
        if (now - M.since > 20000) { M.x = gx; M.y = ty; dockNow(d); }   // watchdog: never get stuck away from home
        void tx;
        break;
      }
      }
    }

    // landing / screen edges
    if (M.mode === 'fall' || M.mode === 'chute') {
      if (M.x < minGX) { M.x = minGX; M.vx = Math.abs(M.vx) * .4; } else if (M.x > maxGX) { M.x = maxGX; M.vx = -Math.abs(M.vx) * .4; }
      if (M.y >= ground) { M.y = ground; land(); }
    }
    const samWall = sam && (M.restPhase === 'to_wall' || M.restPhase === 'pause' || M.restPhase === 'down1' || M.restPhase === 'down2' || M.restPhase === 'sit');
    if (M.mode === 'ground') M.x = clamp(M.x, samWall ? Math.min(minGX, leftSitX) : minGX, samWall ? Math.max(maxGX, rightSitX) : maxGX);

    let chasing = false;
    if (docked) {                                    // follow the island while it springs open / closed
      const lo = samWall ? Math.min(d.minX, d.sitLeft) : d.minX;
      const hi = samWall ? Math.max(d.maxX, d.sitRight) : d.maxX;
      const out = M.x > hi ? M.x - hi : M.x < lo ? M.x - lo : 0;     // follows quickly when the island is dragged away
      if (out) {
        if (Math.abs(out) > 15) chasing = true;
        M.x -= Math.sign(out) * Math.min(Math.abs(out), Math.max(260, Math.abs(out) * 12) * dt);
      }
      // ItachiController already integrated vx * dt; avoid double-moving him horizontally
      if (!itachi) M.x += M.vx * dt;
      M.x = clamp(M.x, Math.min(lo, M.x), Math.max(hi, M.x));
      if (!(itachi && itachiCtrl.state === 'jump')) {
        M.y += (d.y - M.y) * Math.min(1, dt * 14);
      }
      M.s = DS;
    }
    docked = M.mode === 'stand' || M.mode === 'walk';

    // visibility
    const visible = !docked || d.show;
    setVisible(visible);

    // window position (only when it actually changed)
    const bx = Math.round(M.x) - OX, by = Math.round(M.y) - OY, key = bx + ',' + by;
    if (key !== lastBounds && shown) { lastBounds = key; win.setBounds({ x: bx, y: by, width: WW, height: WH }); }

    busy = !docked || M.mode === 'walk' || (M.restPhase !== 'none' && M.restPhase !== 'sit') || now < M.slashUntil || now < M.groomUntil || now < M.landUntil || Math.abs(M.vx) > .5 || Math.abs(d.y - M.y) > .5 || M.x > (samWall ? Math.max(d.maxX, d.sitRight) : d.maxX) + .5 || M.x < (samWall ? Math.min(d.minX, d.sitLeft) : d.minX) - .5 || (itachi && (itachiCtrl.state !== 'idle' || !!itachiCtrl.pendingLoopState || !!itachiCtrl.buffer));

    // state for the sprite (only when something changed)
    const slash = sam && now < M.slashUntil && now >= M.landUntil;
    const furShake = cat && now < M.slashUntil && now >= M.landUntil;
    const groom = cat && now < M.groomUntil && now >= M.landUntil && !furShake;
    const lightning = itachi && itachiCtrl.state === 'cast_lightning';
    const bat = itachi && itachiCtrl.state === 'idle_bat';
    const crouch = (sam || cat || itachi) && ((M.mode === 'rocket' && M.ph === 0) || (M.mode === 'ground' && now < M.landUntil));
    const dash = itachi && docked && chasing;
    let jumpCol = 2;
    if ((sam || cat || itachi) && M.mode === 'rocket' && M.ph === 1) {
      const u = Math.min(1, (now - M.t0) / M.jdur);
      jumpCol = u < 0.2 ? 1 : u < 0.5 ? 2 : u < 0.8 ? 3 : 4;
    }
    let itachiSnap = null;
    if (itachi) {
      let anim = itachiCtrl.state;
      let frame = itachiCtrl.frameIndex;
      let facing = itachiCtrl.facing;
      let shadowVisible = itachiCtrl.shadowVisible;
      let invulnerable = itachiCtrl.isInvulnerable();
      if (M.mode === 'drag') { anim = 'jump'; frame = 3; facing = M.dir; shadowVisible = false; invulnerable = false; }
      else if (M.mode === 'fall' || M.mode === 'chute') { anim = 'jump'; frame = 4; facing = M.dir; shadowVisible = false; invulnerable = false; }
      else if (M.mode === 'rocket' && M.teleRecall) {
        anim = itachiCtrl.state;
        frame = itachiCtrl.frameIndex;
        facing = M.dir;
        shadowVisible = itachiCtrl.shadowVisible && !M.teleMoved;
        invulnerable = itachiCtrl.isInvulnerable();
      } else if (M.mode === 'rocket') {
        anim = 'jump';
        frame = M.ph === 0 ? 0 : jumpCol;
        facing = M.dir;
        shadowVisible = false;
        invulnerable = false;
      } else if (now < M.landUntil && M.mode === 'ground') {
        anim = 'jump'; frame = 5; facing = M.dir; shadowVisible = true; invulnerable = false;
      }
      itachiSnap = {
        anim,
        frame,
        facing,
        shadowVisible,
        invulnerable,
        noteHitSeq: itFx.noteHitSeq,
        noteHitKind: itFx.noteHitKind,
        projSeq: itFx.projSeq,
        shakeSeq: itFx.shakeSeq,
        displayScale: +(M.s * ms).toFixed(3),
      };
    }
    const running = !slash && !furShake && !groom && !lightning && !bat && ((docked && chasing) || (M.mode === 'ground' && playing && M.gAct === 'run' && Math.abs(M.vx) > 55));
    const walking = !slash && !furShake && !groom && !lightning && !bat && !running && Math.abs(M.vx) > 6 && (docked || M.mode === 'ground');
    const st = {
      char: charType(), dir: M.dir, slash, furShake, groom, lightning, bat, dash, crouch, jumpCol, restPhase: M.restPhase,
      itachi: itachiSnap,
      mode: docked ? 'dock' : M.mode, on: visible, walk: walking, run: running, air: M.mode === 'drag' || M.mode === 'fall' || M.mode === 'chute' || M.mode === 'rocket',
      chute: M.mode === 'chute', rocket: M.mode === 'rocket', shake: !sam && !cat && !itachi && M.mode === 'rocket' && M.ph === 0,
      drag: M.mode === 'drag', docked, ground: M.mode === 'ground', playing,
      notes: playing && (docked || M.mode === 'ground' || M.mode === 'drag' || M.mode === 'fall'),
      scale: +(M.s * ms).toFixed(3),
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
  let mascotHovered = false;
  function setMascotHover(v) {
    const on = !!v && (M.mode === 'stand' || M.mode === 'walk');
    if (on === mascotHovered) return;
    mascotHovered = on;
    ctx.toIsland('mascot-hover', on);
  }
  ipcMain.on('m-hover', (_e, v) => setMascotHover(v));
  ipcMain.on('m-ping', () => { M.ping = Date.now(); });
  ipcMain.on('m-grab', () => {
    if (M.mode === 'drag') return;
    M.ping = Date.now();
    setMascotHover(false);
    M.mode = 'drag'; M.thr.vx = M.thr.vy = 0; M.vx = M.vy = 0; M.restPhase = 'none'; M.gAct = 'idle';
    M.groomAt = 0; M.groomUntil = 0; M.slashAt = 0; M.slashUntil = 0; M.teleRecall = false; M.teleMoved = false;
    if (isItachi()) resetItachiAI(Date.now());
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
  ipcMain.on('m-recall', () => {
    if (M.mode === 'ground' || M.mode === 'fall' || M.mode === 'chute') {
      if (M.mode !== 'ground') land();
      toRocket();
    }
  });
  ipcMain.on('m-action', (_e, name) => triggerItachiAction(name || 'random'));

  return {
    create,
    setEnabled(v) {
      enabled = !!v;
      if (!win || win.isDestroyed()) return;
      if (!enabled) { setMascotHover(false); clearTimeout(timer); timer = null; shown = false; win.hide(); sentKey = ''; return; }
      M.mode = 'stand'; M.init = false; M.vx = M.vy = 0; M.groomAt = 0; M.groomUntil = 0; M.slashAt = 0; M.slashUntil = 0; M.teleRecall = false; M.teleMoved = false; resetItachiAI(Date.now()); last = Date.now(); lastBounds = '';
      if (!timer) loop();
    },
    refresh() {
      const c = charType();
      if (c !== lastChar) {
        lastChar = c;
        if (c === 'itachi') resetItachiAI(Date.now());
      }
      sentKey = '';
      if (enabled) tick();
    },
    triggerAction: triggerItachiAction,
    recall(force) {
      if (force && (M.mode === 'stand' || M.mode === 'walk')) { M.init = false; return; } if (M.mode === 'ground' || M.mode === 'fall' || M.mode === 'chute') { if (M.mode !== 'ground') land(); toRocket(); } },
    bounds() { return win && !win.isDestroyed() ? win.getBounds() : null; },
    destroy() { clearTimeout(timer); }
  };
};
