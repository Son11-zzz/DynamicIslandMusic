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
  document.getElementById('sprite').innerHTML = `<g>${rects(BODY, 0)}</g>` +
    `<g class="legA">${rects(['....L.L..L.L....', '....L.L..L.L....'], 9)}</g>` +
    `<g class="legB">${rects(['...L..L..L..L...', '....L.L..L.L....'], 9)}</g>`;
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
  let dragging = false, ignoring = true;
  let char = 'claude', stateInfo = {}, sTick = 0, slashStart = 0, wasSlash = false;
  const setIgnore = v => { if (v !== ignoring) { ignoring = v; api.ignore(v); } };

  function setFrame(row, col) {
    samurai.style.backgroundPosition = `${(-col * 42).toFixed(2)}px ${(-row * 47.25).toFixed(2)}px`;
  }
  function drawSamurai() {
    if (char !== 'samurai') return;
    let row = 0, col = 0;
    if (stateInfo.slash) {
      row = 3;
      col = Math.min(7, Math.floor((performance.now() - slashStart) / 80));
    } else if (stateInfo.crouch) {
      row = 2; col = 5;
    } else if (stateInfo.mode === 'rocket') {
      row = 2; col = stateInfo.jumpCol || 2;
    } else if (stateInfo.mode === 'drag' || stateInfo.mode === 'fall' || stateInfo.mode === 'chute') {
      row = 2; col = stateInfo.mode === 'chute' ? (3 + (sTick % 2)) : 2;
    } else if (stateInfo.walk) {
      row = 1; col = sTick % 8;
    } else {
      row = 0; col = stateInfo.playing ? (sTick % 5) : 0;
    }
    setFrame(row, col);
  }

  let slashCutT = null;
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

  api.onState(s => {
    char = s.char || 'claude';
    actor.dataset.char = char;
    actor.dataset.dir = String(s.dir || 1);
    actor.dataset.mode = s.mode;                       // exactly one of: dock | drag | fall | chute | ground | rocket
    setCls('on', s.on); setCls('walk', s.walk); setCls('air', s.air);
    setCls('shake', s.shake); setCls('drag', s.drag);
    setCls('notes', !!s.notes);
    setCls('sleep', !s.playing && s.docked); setCls('bop', s.playing && (s.docked || s.ground));
    actor.style.setProperty('--s', s.scale);
    if (s.accent) document.documentElement.style.setProperty('--accent', s.accent);
    if (s.slash && !wasSlash) { slashStart = performance.now(); triggerNoteCut(s.dir); }
    else if (!s.slash && wasSlash) clearTimeout(slashCutT);
    wasSlash = !!s.slash;
    stateInfo = s;
    drawSamurai();
  });

  setInterval(() => {
    if (char !== 'samurai' || !actor.classList.contains('on')) return;
    sTick++;
    drawSamurai();
  }, 80);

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
  const done = n => { if (n.classList.contains('go')) { n.classList.remove('go', 'cut'); active = Math.max(0, active - 1); } };
  notes.forEach(n => {
    n.addEventListener('animationend', e => { if (e.target === n) done(n); });
    n.addEventListener('animationcancel', e => { if (e.target === n) done(n); });
  });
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
  hit.addEventListener('mouseenter', () => api.hover(true));
  hit.addEventListener('mouseleave', () => api.hover(false));
  hit.addEventListener('pointerdown', e => {
    e.preventDefault(); dragging = true; setIgnore(false); hit.setPointerCapture(e.pointerId); api.grab();
    pingT = setInterval(() => api.ping(), 300);
  });
  let pingT = null;
  const end = () => { if (!dragging) return; dragging = false; clearInterval(pingT); api.drop(); };
  window.addEventListener('mouseup', end); window.addEventListener('blur', end);
  hit.addEventListener('pointerup', end);
  hit.addEventListener('pointercancel', end);
  hit.addEventListener('lostpointercapture', end);
})();
