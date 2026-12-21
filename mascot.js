(() => {
  const api = window.mascotApi;
  const actor = document.getElementById('actor'), hit = document.getElementById('hit');
  const COL = { O: '#d97757', D: '#b5583a', L: '#b5583a', K: '#17120f', H: '#2b2b30', W: '#f3efe8' };
  function rects(rows, y0) {
    let out = '';
    rows.forEach((row, ry) => {
      for (let i = 0; i < row.length;) {
        const ch = row[i]; if (ch === '.') { i++; continue; }
        let j = i; while (j < row.length && row[j] === ch) j++;
        const y = ry + y0, w = j - i;
        const attr = ch === 'A' ? ' class="acc"' : ch === 'K' ? ` fill="${COL.K}" class="eye${y}"` : ` fill="${COL[ch]}"`;
        out += `<rect x="${i}" y="${y}" width="${w}" height="1"${attr}/>`; i = j;
      }
    });
    return out;
  }
  const BODY = [
    '....HHHHHHHH....', '...H........H...', '..H..........H..',
    '.AHOOOOOOOOOOHA.', '.AHOOKOOOOKOOHA.', '.AHOOKOOOOKOOHA.', '.AHOOOOOOOOOOHA.',
    '...OOOOOOOOOO...', '...DDDDDDDDDD...'
  ];
  document.getElementById('sprite').innerHTML = `<g class="body">${rects(BODY, 0)}` +
    `<g class="sleepEyes"><rect x="5" y="4" width="1" height="2" fill="${COL.O}"/><rect x="10" y="4" width="1" height="2" fill="${COL.O}"/>` +
    `<rect x="4" y="5" width="2" height="0.8" fill="${COL.K}"/><rect x="10" y="5" width="2" height="0.8" fill="${COL.K}"/></g></g>` +
    `<g class="legA">${rects(['....L.L..L.L....', '....L.L..L.L....'], 9)}</g>` +
    `<g class="legB">${rects(['...L..L..L..L...', '....L.L..L.L....'], 9)}</g>` +
    `<g class="legRest">${rects(['...LL......LL...'], 9)}</g>`;
  document.getElementById('chute').innerHTML = '<g shape-rendering="crispEdges">' + rects([
    '......AWAWAWAW......', '....AWAWAWAWAWAW....', '..AWAWAWAWAWAWAWAW..',
    '.AWAWAWAWAWAWAWAWAW.', 'AWA.AWA.AWA.AWA.AWA.'
  ], 0) + '</g><g stroke="#d6d1c8" stroke-width=".35"><line x1="1" y1="5" x2="8" y2="9"/><line x1="5" y1="5" x2="9" y2="9"/><line x1="10" y1="5" x2="10" y2="9"/><line x1="15" y1="5" x2="11" y2="9"/><line x1="19" y1="5" x2="12" y2="9"/></g>';
  const booster = x => `<rect x="${x}" y="2" width="2" height="1" fill="#e5484d"/><rect x="${x}" y="3" width="2" height="6" fill="#c9cad1"/><rect x="${x}" y="9" width="2" height="1" fill="#6b6c73"/>`;
  document.getElementById('jet').innerHTML = booster(-2) + booster(16) +
    '<g class="f1"><rect x="-2" y="10" width="2" height="2" fill="#ffd34d"/><rect x="-2" y="12" width="1" height="1" fill="#ff8a3d"/><rect x="16" y="10" width="2" height="2" fill="#ffd34d"/><rect x="17" y="12" width="1" height="1" fill="#ff8a3d"/></g>' +
    '<g class="f2"><rect x="-2" y="10" width="2" height="3" fill="#ff8a3d"/><rect x="-1" y="13" width="1" height="1" fill="#ffd34d"/><rect x="16" y="10" width="2" height="3" fill="#ff8a3d"/><rect x="16" y="13" width="1" height="1" fill="#ffd34d"/></g>';


  const setCls = (c, on) => { if (actor.classList.contains(c) !== on) actor.classList.toggle(c, on); };
  const samurai = document.getElementById('samurai');
  const catEl = document.getElementById('cat');
  const itachiCanvas = document.getElementById('itachi-canvas');
  const itCtx = itachiCanvas ? itachiCanvas.getContext('2d') : null;
  let itachiAtlas = null;
  const itachiImg = new Image();
  let itachiProjs = [], itachiShakeUntil = 0, lastNoteHitSeq = 0, lastProjSeq = 0, lastShakeSeq = 0, lastItachiAnim = 'idle', itachiRaf = 0, itachiLastDraw = performance.now();
  if (api.onAtlas) {
    api.onAtlas(a => {
      itachiAtlas = a;
      itachiImg.onload = () => drawItachi();
      itachiImg.src = 'assets/' + a.image;
    });
  }
  let dragging = false, ignoring = true;
  let char = 'claude', stateInfo = {}, sTick = 0, slashStart = 0, wasSlash = false, furShakeStart = 0, wasFurShake = false, groomStart = 0, wasGroom = false;
  const REST_SEQ = [0, 1, 2, 0, 1, 2, 0, 1, 2, 3, 4, 5];
  const CAT_IDLE = [0, 0, 0, 1, 0, 0, 3, 3, 0, 5, 0];
  const CAT_GROOM = [2, 4, 2, 4, 2, 4, 5, 5];
  const CAT_SHAKE = [0, 1, 2, 3, 4, 3, 4, 5, 5];
  let restStart = 0, lastRestPhase = 'none';
  const setIgnore = v => { if (v !== ignoring) { ignoring = v; api.ignore(v); } };

  function setFrame(row, col) {
    samurai.style.backgroundPosition = `${-col * 43}px ${-row * 43}px`;
  }
  function setCatFrame(row, col) {
    catEl.style.backgroundPosition = `${-col * 56}px ${-row * 42}px`;
  }
  function drawItachi(nowTs) {
    if (!itachiCanvas || !itCtx) return;
    const isIt = char === 'itachi' && actor.classList.contains('on');
    itachiCanvas.classList.toggle('on', isIt);
    if (!isIt) {
      itCtx.clearRect(0, 0, itachiCanvas.width, itachiCanvas.height);
      return;
    }
    const snap = stateInfo.itachi;
    if (!snap || !itachiAtlas || !itachiImg.complete || !window.ItachiEngine) return;

    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const bw = Math.round(460 * dpr);
    const bh = Math.round(220 * dpr);
    if (itachiCanvas.width !== bw || itachiCanvas.height !== bh) {
      itachiCanvas.width = bw;
      itachiCanvas.height = bh;
    }

    const now = nowTs != null ? nowTs : performance.now();
    const dt = Math.min(80, Math.max(0, now - itachiLastDraw));
    itachiLastDraw = now;

    // Advance client-side detached fireball projectiles
    for (let i = itachiProjs.length - 1; i >= 0; i--) {
      const p = itachiProjs[i];
      p.x += p.vx * (dt / 1000);
      p.age += dt;
      if (p.age >= p.life) itachiProjs.splice(i, 1);
    }

    itCtx.clearRect(0, 0, bw, bh);
    const sc = Number(snap.displayScale != null ? snap.displayScale : stateInfo.scale) || 0.95;
    const renderScale = sc * dpr;
    // Feet anchor snapped cleanly to physical screen pixels (matching #actor center-bottom)
    const ax = Math.round((206 + 24 * sc) * dpr);
    const ay = Math.round((120 + 33 * sc) * dpr);

    let shakeX = 0, shakeY = 0;
    if (now < itachiShakeUntil) {
      shakeX = (Math.random() < 0.5 ? -1 : 1) * Math.max(1, Math.round(renderScale));
      shakeY = (Math.random() < 0.5 ? -1 : 1) * Math.max(1, Math.round(dpr));
    }

    window.ItachiEngine.drawItachiCanvas(itCtx, itachiAtlas, itachiImg, snap, ax, ay, renderScale, {
      exactScale: true,
      time: now,
      shakeX,
      shakeY,
      drawShadow: stateInfo.mode === 'ground',
      groundScreenY: ay,
    });

    for (let i = 0; i < itachiProjs.length; i++) {
      const p = itachiProjs[i];
      window.ItachiEngine.drawFireProjectile(itCtx, itachiAtlas, itachiImg, p, ax + p.x * renderScale, ay + p.y * renderScale, renderScale, { exactScale: true });
    }

    const charging = !!(itachiAtlas.lightningCharge && snap.anim === 'cast_lightning' && snap.frame === itachiAtlas.lightningCharge.frame);
    if (itachiProjs.length > 0 || now < itachiShakeUntil || charging) {
      if (!itachiRaf) {
        itachiRaf = requestAnimationFrame(ts => {
          itachiRaf = 0;
          drawItachi(ts);
        });
      }
    }
  }
  function drawCat() {
    if (char !== 'cat') return;
    let row = 1, col = 0;
    if (stateInfo.furShake) {
      row = 4;
      col = CAT_SHAKE[Math.min(CAT_SHAKE.length - 1, Math.floor((performance.now() - furShakeStart) / 125))];
    } else if (stateInfo.crouch) {
      row = 3; col = stateInfo.mode === 'rocket' ? 0 : 4;
    } else if (stateInfo.mode === 'rocket') {
      row = 3; col = stateInfo.jumpCol || 2;
    } else if (stateInfo.mode === 'drag') {
      row = 3; col = 2;
    } else if (stateInfo.mode === 'fall' || stateInfo.mode === 'chute') {
      row = 3; col = 3;
    } else if (stateInfo.restPhase === 'down1') {
      row = 1; col = 5;
    } else if (stateInfo.restPhase === 'up1') {
      row = 1; col = 0;
    } else if (stateInfo.restPhase === 'sit') {
      row = 2; col = Math.floor((performance.now() - restStart) / 480) % 4;
    } else if (stateInfo.groom) {
      row = 1; col = CAT_GROOM[Math.min(CAT_GROOM.length - 1, Math.floor((performance.now() - groomStart) / 475))];
    } else if (stateInfo.run) {
      row = 0; col = sTick % 6;
    } else if (stateInfo.walk) {
      row = 0; col = Math.floor((sTick * 2) / 3) % 6;
    } else {
      row = 1; col = CAT_IDLE[Math.floor(sTick / 8) % CAT_IDLE.length];
    }
    setCatFrame(row, col);
  }
  function drawSamurai() {
    if (char !== 'samurai') return;
    let row = 1, col = 0;
    if (stateInfo.slash) {
      row = 4;
      col = Math.min(7, Math.floor((performance.now() - slashStart) / 80));
    } else if (stateInfo.crouch) {
      row = 5; col = stateInfo.mode === 'rocket' ? 0 : 5;
    } else if (stateInfo.mode === 'rocket') {
      row = 5; col = stateInfo.jumpCol || 2;
    } else if (stateInfo.mode === 'drag' || stateInfo.mode === 'fall' || stateInfo.mode === 'chute') {
      row = 5; col = stateInfo.mode === 'chute' ? (3 + (Math.floor(sTick / 2) % 2)) : 2;
    } else if (stateInfo.restPhase === 'down1' || stateInfo.restPhase === 'up2') {
      row = 5; col = 0;
    } else if (stateInfo.restPhase === 'down2' || stateInfo.restPhase === 'up1') {
      row = 0; col = 5;
    } else if (stateInfo.restPhase === 'sit') {
      row = 0; col = REST_SEQ[Math.floor((performance.now() - restStart) / 560) % REST_SEQ.length];
    } else if (stateInfo.run) {
      row = 3; col = sTick % 8;
    } else if (stateInfo.walk) {
      row = 2; col = sTick % 8;
    } else {
      row = 1; col = Math.floor(sTick / 2) % 6;
    }
    setFrame(row, col);
  }

  let slashCutT = null;
  function ensureFrontNote(dir) {
    const front = (dir || 1) >= 0 ? ['.n2', '.n4', '.n5'] : ['.n1', '.n3', '.n5'];
    const hasFront = notes.some(n => n.classList.contains('go') && !n.classList.contains('cut') && !n.classList.contains('zap') && !n.classList.contains('burn') && front.some(sel => n.matches(sel)));
    if (!hasFront && actor.classList.contains('notes') && !actor.classList.contains('sleep')) {
      const cand = front.map(sel => notes.find(n => n.matches(sel))).find(n => n && !n.classList.contains('go'));
      if (cand) { lastSpawn = performance.now(); active++; cand.classList.add('go'); }
    }
    return front;
  }
  function triggerNoteCut(dir) {
    clearTimeout(slashCutT);
    const front = (dir || 1) >= 0 ? ['.n2', '.n4', '.n5'] : ['.n1', '.n3', '.n5'];
    const hasFront = notes.some(n => n.classList.contains('go') && !n.classList.contains('cut') && front.some(sel => n.matches(sel)));
    if (!hasFront && actor.classList.contains('notes') && !actor.classList.contains('sleep')) {
      const cand = front.map(sel => notes.find(n => n.matches(sel))).find(n => n && !n.classList.contains('go'));
      if (cand) { lastSpawn = performance.now(); active++; cand.classList.add('go'); }
    }
    slashCutT = setTimeout(() => {
      const targets = notes.filter(n => n.classList.contains('go') && !n.classList.contains('cut'));
      const frontNotes = targets.filter(n => front.some(sel => n.matches(sel)));
      (frontNotes.length ? frontNotes : targets).forEach(n => n.classList.add('cut'));
    }, 210);
  }
  function triggerNoteHitInstant(dir, cls) {
    const front = ensureFrontNote(dir);
    const targets = notes.filter(n => n.classList.contains('go') && !n.classList.contains('cut') && !n.classList.contains('zap') && !n.classList.contains('burn'));
    const frontNotes = targets.filter(n => front.some(sel => n.matches(sel)));
    (frontNotes.length ? frontNotes : targets).forEach(n => n.classList.add(cls));
  }

  // music notes: split each note SVG into two clipped halves + slash line so the samurai can slice them
  const notes = [...document.querySelectorAll('#notes .note')].map(svg => {
    const div = document.createElement('div');
    div.className = svg.getAttribute('class') || 'note';
    div.style.width = svg.getAttribute('width') + 'px';
    div.style.height = svg.getAttribute('height') + 'px';
    const top = svg.cloneNode(true); top.setAttribute('class', 'nh top');
    const bot = svg.cloneNode(true); bot.setAttribute('class', 'nh bot');
    const line = document.createElement('i'); line.className = 'cutline';
    div.append(top, bot, line);
    svg.replaceWith(div);
    return div;
  });
  let active = 0, lastSpawn = 0, lastIdx = -1;
  const done = n => { if (n.classList.contains('go')) { n.classList.remove('go', 'cut', 'zap', 'burn'); active = Math.max(0, active - 1); } };
  notes.forEach(n => {
    n.addEventListener('animationend', e => { if (e.target === n) done(n); });
    n.addEventListener('animationcancel', e => { if (e.target === n) done(n); });
  });

  api.onState(s => {
    char = s.char || 'claude';
    actor.dataset.char = char;
    actor.dataset.dir = String(s.dir || 1);
    actor.dataset.mode = s.mode;                       // exactly one of: dock | drag | fall | chute | ground | rocket
    setCls('on', s.on); setCls('walk', s.walk); setCls('air', s.air);
    setCls('shake', s.shake); setCls('drag', s.drag);
    setCls('notes', !!s.notes);
    const rp = s.restPhase || 'none';
    if (rp === 'sit' && lastRestPhase !== 'sit') restStart = performance.now();
    lastRestPhase = rp;
    setCls('sleep', rp === 'sit'); setCls('bop', s.playing && (s.docked || s.ground));
    actor.style.setProperty('--s', s.scale);
    if (s.accent) document.documentElement.style.setProperty('--accent', s.accent);
    if (!s.notes) { clearTimeout(slashCutT); notes.forEach(done); }
    if (s.slash && !wasSlash) { slashStart = performance.now(); triggerNoteCut(s.dir); }
    else if (!s.slash && wasSlash) clearTimeout(slashCutT);
    wasSlash = !!s.slash;
    if (s.furShake && !wasFurShake) furShakeStart = performance.now();
    wasFurShake = !!s.furShake;
    if (s.groom && !wasGroom) groomStart = performance.now();
    wasGroom = !!s.groom;
    if (s.itachi) {
      // Pre-spawn a visible note during startup so .zap / .burn / .cut hits are clearly visible
      if (s.itachi.anim !== lastItachiAnim && (s.itachi.anim === 'cast_lightning' || s.itachi.anim === 'fire_breath')) {
        ensureFrontNote(s.itachi.facing);
      }
      lastItachiAnim = s.itachi.anim;
      if (s.itachi.noteHitSeq > lastNoteHitSeq) {
        lastNoteHitSeq = s.itachi.noteHitSeq;
        triggerNoteHitInstant(s.itachi.facing, s.itachi.noteHitKind === 'fire' ? 'burn' : s.itachi.noteHitKind === 'slash' ? 'cut' : 'zap');
      }
      if (s.itachi.projSeq > lastProjSeq) {
        lastProjSeq = s.itachi.projSeq;
        const dir = s.itachi.facing === -1 ? -1 : 1;
        const po = (itachiAtlas && itachiAtlas.fireProjectileOffset) || { x: 38, y: -26 };
        itachiProjs.push({ x: dir * po.x, y: po.y, vx: dir * 185, facing: dir, age: 0, life: 420 });
      }
      if (s.itachi.shakeSeq > lastShakeSeq) {
        lastShakeSeq = s.itachi.shakeSeq;
        itachiShakeUntil = performance.now() + 160;
      }
    }
    stateInfo = s;
    drawSamurai();
    drawCat();
    drawItachi();
  });

  setInterval(() => {
    if ((char !== 'samurai' && char !== 'cat' && char !== 'itachi') || !actor.classList.contains('on')) return;
    sTick++;
    drawSamurai();
    drawCat();
    drawItachi();
  }, 80);
  setInterval(() => {
    const now = performance.now();
    if (!actor.classList.contains('notes') || actor.classList.contains('sleep') || active >= 2 || now - lastSpawn < 850) return;
    const free = notes.map((n, i) => i).filter(i => !notes[i].classList.contains('go') && i !== lastIdx);
    if (!free.length) return;
    const i = free[Math.floor(Math.random() * free.length)];
    lastIdx = i; lastSpawn = now; active++;
    notes[i].classList.add('go');
  }, 250);

  // random blink
  (function blink() { setCls('blink', true); setTimeout(() => setCls('blink', false), 140); setTimeout(blink, 2500 + Math.random() * 3500); })();

  // only the sprite itself catches the mouse; the rest of this tiny window is click-through
  document.addEventListener('mousemove', e => {
    if (dragging) return;
    const r = hit.getBoundingClientRect();
    setIgnore(!(e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom));
  });
  document.addEventListener('mouseleave', () => { if (!dragging) setIgnore(true); });
  let down = null, pingT = null, clickT = null;
  hit.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    e.preventDefault(); setIgnore(false); hit.setPointerCapture(e.pointerId);
    down = { x: e.clientX, y: e.clientY };
  });
  hit.addEventListener('pointermove', e => {
    if (!down || dragging) return;
    if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 3) {
      clearTimeout(clickT);
      dragging = true; api.grab();
      pingT = setInterval(() => api.ping(), 300);
    }
  });
  const end = e => {
    const wasTap = !!down && !dragging && e && e.type === 'pointerup';
    down = null;
    if (wasTap && char === 'itachi' && api.action) {
      clearTimeout(clickT);
      clickT = setTimeout(() => api.action('random'), 220);
      return;
    }
    if (!dragging) return;
    dragging = false; clearInterval(pingT); api.drop();
  };
  hit.addEventListener('dblclick', () => { clearTimeout(clickT); if (!dragging) api.recall(); });
  window.addEventListener('mouseup', end); window.addEventListener('blur', end);
  hit.addEventListener('pointerup', end);
  hit.addEventListener('pointercancel', end);
  hit.addEventListener('lostpointercapture', end);
})();
