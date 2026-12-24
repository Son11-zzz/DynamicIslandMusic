(() => {
  const api = window.settingsApi, $ = id => document.getElementById(id);
  const favKey = f => (f.title || '') + '|' + (f.artist || '');
  const isVideo = f => /\.(webm|mp4|mov|m4v)$/i.test(f);
  const tagOf = f => {
    const m = /\.(gif|apng|webm|mp4|mov|m4v)$/i.exec(f);
    return m ? m[1].toUpperCase() : '';
  };
  const bgPreviewUrl = id => id.startsWith('user:')
    ? 'xsbg://user/' + encodeURIComponent(id.slice(5))
    : 'assets/backgrounds/' + encodeURIComponent(id);
  const fmtMB = b => (b / 1048576).toFixed(b >= 10485760 ? 1 : 2) + ' MB';

  let lastBgListKey = '', lastDisplayKey = '', lastFavKey = '', msgTimer = 0;
  let curBg = '', lastPrevSrc = null, posX = 50, posY = 50, posDragging = false;
  let posRaf = 0, pendingPos = null, bgThumbs = {};
  const clampPct = v => Math.min(100, Math.max(0, Math.round(Number.isFinite(+v) ? +v : 50)));

  function queueLivePos(x, y) {
    pendingPos = { x, y };
    if (!posRaf) {
      posRaf = requestAnimationFrame(() => {
        posRaf = 0;
        if (pendingPos) { const p = pendingPos; pendingPos = null; api.set('bgPosLive', p); }
      });
    }
  }
  function applyPreviewPos(x, y) {
    posX = clampPct(x); posY = clampPct(y);
    $('bgPosX').value = posX; $('bgPosXVal').textContent = posX + '%';
    $('bgPosY').value = posY; $('bgPosYVal').textContent = posY + '%';
    const op = `${posX}% ${posY}%`;
    $('bgPrevImg').style.objectPosition = op;
    if (curBg) {
      const grid = $('bgGrid');
      for (const c of grid.children) {
        if (c.dataset.v === curBg) {
          const m = c.querySelector('img');
          if (m) m.style.objectPosition = op;
          break;
        }
      }
    }
  }
  function previewSrcFor(id) {
    if (!id) return '';
    if (isVideo(id)) return bgThumbs[id] || '';
    return bgPreviewUrl(id);
  }
  function renderBgPos(d) {
    const box = $('bgPosBox'), id = d.bg || '';
    box.hidden = !id;
    const img = $('bgPrevImg'), ph = $('bgPrevPh');
    if (!id) {
      if (lastPrevSrc !== '') { img.removeAttribute('src'); img.hidden = true; ph.hidden = true; lastPrevSrc = ''; }
      return;
    }
    const src = previewSrcFor(id);
    if (src !== lastPrevSrc) {
      lastPrevSrc = src;
      if (src) {
        img.src = src; img.hidden = false; ph.hidden = true;
      } else {
        img.removeAttribute('src'); img.hidden = true; ph.hidden = false;
      }
    }
    if (!posDragging) {
      const p = d.bgPos || { x: 50, y: 50 };
      applyPreviewPos(p.x ?? 50, p.y ?? 50);
    }
  }

  function showBgMsg(txt) {
    const el = $('bgMsg');
    clearTimeout(msgTimer);
    if (!txt) { el.hidden = true; el.textContent = ''; return; }
    el.textContent = txt; el.hidden = false;
    msgTimer = setTimeout(() => { el.hidden = true; }, 7000);
  }
  function handleImportResult(res) {
    if (!res) return;
    const noteStr = res.notes && res.notes.length ? ` (${res.notes.join(', ')})` : '';
    if (res.skipped && res.skipped.length) {
      const s = res.skipped.slice(0, 3).map(x => `${x.name} (${x.reason})`).join(', ');
      const extra = res.skipped.length > 3 ? ` và ${res.skipped.length - 3} file khác` : '';
      const head = res.added && res.added.length ? `Đã thêm ${res.added.length}${noteStr}. ` : '';
      showBgMsg(`${head}Đã bỏ qua: ${s}${extra}`);
    } else if (res.added && res.added.length) {
      showBgMsg(`Đã tối ưu / thêm ${res.added.length} hình nền${noteStr}.`);
    }
  }
  function applyCardMedia(card, id, posMap) {
    const existingImg = card.querySelector('img');
    const existingPh = card.querySelector('.bg-placeholder');
    const src = previewSrcFor(id);
    const p = posMap && posMap[id];
    const op = p ? `${clampPct(p.x)}% ${clampPct(p.y)}%` : '50% 50%';
    if (src) {
      if (existingPh) existingPh.remove();
      if (existingImg) {
        if (existingImg.getAttribute('src') !== src) existingImg.src = src;
        existingImg.style.objectPosition = op;
      } else {
        const img = document.createElement('img');
        img.src = src; img.alt = ''; img.loading = 'lazy'; img.decoding = 'async'; img.draggable = false;
        img.style.objectPosition = op;
        card.prepend(img);
      }
    } else if (!existingPh) {
      if (existingImg) existingImg.remove();
      const ph = document.createElement('div');
      ph.className = 'bg-placeholder';
      ph.textContent = 'Đang tạo ảnh…';
      card.prepend(ph);
    }
  }
  function makeBgCard({ id, label, user }, posMap) {
    const card = document.createElement('div');
    card.className = 'bg-card';
    card.dataset.v = id;
    card.title = label;
    if (!id) {
      const sw = document.createElement('div');
      sw.className = 'bg-none';
      card.appendChild(sw);
    } else {
      applyCardMedia(card, id, posMap);
    }
    const tag = id ? tagOf(id) : '';
    if (tag) {
      const t = document.createElement('span');
      t.className = 'bg-tag'; t.textContent = tag;
      card.appendChild(t);
    }
    const cap = document.createElement('span');
    cap.className = 'bg-cap'; cap.textContent = label;
    card.appendChild(cap);
    if (user) {
      const del = document.createElement('button');
      del.type = 'button'; del.className = 'bg-del'; del.textContent = '×'; del.title = 'Xóa hình nền này';
      del.addEventListener('click', e => {
        e.stopPropagation();
        if (id === curBg) lastPrevSrc = null;
        api.removeBg(id);
      });
      card.appendChild(del);
    }
    card.addEventListener('click', () => api.set('bg', id));
    return card;
  }
  function renderBgGrid(d) {
    const builtIn = d.backgrounds || [];
    const custom = d.userBackgrounds || [];
    const posMap = d.bgPosMap || {};
    bgThumbs = d.bgThumbs || {};
    const key = JSON.stringify([builtIn, custom]);
    const grid = $('bgGrid');
    if (key !== lastBgListKey) {
      lastBgListKey = key;
      grid.innerHTML = '';
      grid.appendChild(makeBgCard({ id: '', label: 'Không có (Aurora)', user: false }, posMap));
      for (const f of custom) grid.appendChild(makeBgCard({ id: 'user:' + f, label: f.replace(/\.[^.]+$/, ''), user: true }, posMap));
      for (const f of builtIn) grid.appendChild(makeBgCard({ id: f, label: f.replace(/\.[^.]+$/, ''), user: false }, posMap));
    }
    const cur = d.bg || '';
    curBg = cur;
    for (const c of grid.children) {
      const id = c.dataset.v;
      c.classList.toggle('on', id === cur);
      if (id) applyCardMedia(c, id, posMap);
    }
    const heavy = d.heavyVideos || [];
    const optBar = $('bgOptBar');
    optBar.hidden = !heavy.length;
    if (heavy.length) {
      const totalBytes = heavy.reduce((s, x) => s + (x.size || 0), 0);
      $('bgOptText').textContent = `Có ${heavy.length} video nặng (${fmtMB(totalBytes)}). Nén sang WebM để mượt hơn (tối đa 30 giây đầu, video gốc được giữ lại).`;
    }
  }
  function setJobBusy(busy) {
    $('bgAdd').disabled = busy;
    $('bgOptBtn').disabled = busy;
    $('bgProgress').hidden = !busy;
  }

  function render(d) {
    $('ver').textContent = 'Phiên bản ' + d.version;
    document.querySelectorAll('#theme button').forEach(b => b.classList.toggle('on', b.dataset.v === d.theme));
    renderBgGrid(d);
    renderBgPos(d);
    $('mascotType').value = d.mascotType || 'samurai';
    document.querySelectorAll('#posGrid button').forEach(b => b.classList.toggle('on', b.dataset.v === (d.islandPreset || 'top-center')));
    $('scale').value = d.scale; $('scaleVal').textContent = Math.round(d.scale * 100) + '%';
    const ms = d.mascotScale || 1; $('mascotScale').value = ms; $('mascotScaleVal').textContent = Math.round(ms * 100) + '%';
    document.querySelectorAll('#bgMode button').forEach(b => b.classList.toggle('on', b.dataset.v === (d.bgMode || 'default')));
    for (const k of ['mascot', 'lyrics', 'alwaysShow', 'autostart']) $(k).checked = !!d[k];

    const dispKey = JSON.stringify(d.displays || []);
    const sel = $('display');
    if (dispKey !== lastDisplayKey) {
      lastDisplayKey = dispKey;
      sel.innerHTML = '';
      for (const x of d.displays || []) { const o = document.createElement('option'); o.value = x.id; o.textContent = x.label; sel.appendChild(o); }
    }
    sel.value = String(d.display);
    if (sel.selectedIndex < 0) sel.value = 'primary';
    sel.disabled = (d.displays || []).length < 2;

    const favs = d.favorites || [];
    const fKey = JSON.stringify(favs);
    if (fKey !== lastFavKey) {
      lastFavKey = fKey;
      const ul = $('favs'); ul.innerHTML = '';
      $('favCount').textContent = favs.length ? `(${favs.length})` : '';
      $('favEmpty').hidden = favs.length > 0;
      for (const f of favs) {
        const li = document.createElement('li'), t = document.createElement('div'), b = document.createElement('b'), s = document.createElement('span');
        t.className = 't'; b.textContent = f.title || '—'; s.textContent = f.artist || f.album || ''; t.append(b, s);
        const find = document.createElement('button'); find.textContent = 'Tìm'; find.title = 'Tìm trên YouTube';
        find.onclick = () => api.set('searchFav', favKey(f));
        const del = document.createElement('button'); del.textContent = 'Xóa';
        del.onclick = () => api.set('removeFav', favKey(f));
        li.append(t, find, del); ul.appendChild(li);
      }
    }
  }

  document.querySelectorAll('#theme button').forEach(b => b.addEventListener('click', () => api.set('theme', b.dataset.v)));
  $('bgAdd').addEventListener('click', async () => handleImportResult(await api.pickBg()));
  $('bgOptBtn').addEventListener('click', async () => handleImportResult(await api.optimizeBgs()));
  $('bgCancel').addEventListener('click', () => api.cancelBgJob());
  $('bgOpenDir').addEventListener('click', () => api.openBgDir());
  api.onBgProgress(p => {
    if (!p || !p.active) { setJobBusy(false); return; }
    setJobBusy(true);
    const suffix = p.total > 1 ? ` (${p.index}/${p.total})` : '';
    $('bgProgLabel').textContent = (p.label || 'Đang xử lý…') + suffix;
    const pct = Math.min(100, Math.max(0, Math.round(p.pct || 0)));
    $('bgProgPct').textContent = pct + '%';
    $('bgProgFill').style.width = pct + '%';
  });

  const bgDrop = $('bgDrop');
  let dragDepth = 0;
  bgDrop.addEventListener('dragenter', e => { e.preventDefault(); dragDepth++; bgDrop.classList.add('drag'); });
  bgDrop.addEventListener('dragover', e => { e.preventDefault(); });
  bgDrop.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) bgDrop.classList.remove('drag'); });
  bgDrop.addEventListener('drop', async e => {
    e.preventDefault(); dragDepth = 0; bgDrop.classList.remove('drag');
    const files = e.dataTransfer && e.dataTransfer.files;
    if (files && files.length) handleImportResult(await api.addBgFiles(Array.from(files)));   // a FileList arrives empty through contextBridge
  });
  window.addEventListener('dragover', e => e.preventDefault());
  window.addEventListener('drop', e => e.preventDefault());
  document.querySelectorAll('#bgPrevShape button').forEach(b => b.addEventListener('click', () => {
    document.querySelectorAll('#bgPrevShape button').forEach(x => x.classList.toggle('on', x === b));
    $('bgPreview').classList.toggle('compact', b.dataset.v === 'compact');
  }));
  $('bgPosReset').addEventListener('click', () => {
    applyPreviewPos(50, 50);
    api.set('bgPos', { x: 50, y: 50 });
  });
  $('bgPosX').addEventListener('input', e => {
    applyPreviewPos(+e.target.value, posY);
    queueLivePos(posX, posY);
  });
  $('bgPosX').addEventListener('change', () => api.set('bgPos', { x: posX, y: posY }));
  $('bgPosY').addEventListener('input', e => {
    applyPreviewPos(posX, +e.target.value);
    queueLivePos(posX, posY);
  });
  $('bgPosY').addEventListener('change', () => api.set('bgPos', { x: posX, y: posY }));
  const bgPreview = $('bgPreview');
  let dragStart = null;
  bgPreview.addEventListener('pointerdown', e => {
    if (e.button !== 0 || !curBg) return;
    posDragging = true;
    bgPreview.classList.add('grabbing');
    bgPreview.setPointerCapture(e.pointerId);
    const rect = bgPreview.getBoundingClientRect();
    dragStart = { cx: e.clientX, cy: e.clientY, sx: posX, sy: posY, w: Math.max(1, rect.width), h: Math.max(1, rect.height) };
  });
  bgPreview.addEventListener('pointermove', e => {
    if (!dragStart) return;
    const dx = e.clientX - dragStart.cx, dy = e.clientY - dragStart.cy;
    const nx = clampPct(dragStart.sx - (dx / dragStart.w) * 100);
    const ny = clampPct(dragStart.sy - (dy / dragStart.h) * 100);
    applyPreviewPos(nx, ny);
    queueLivePos(nx, ny);
  });
  const endBgPan = () => {
    if (!dragStart) return;
    dragStart = null; posDragging = false;
    bgPreview.classList.remove('grabbing');
    api.set('bgPos', { x: posX, y: posY });
  };
  bgPreview.addEventListener('pointerup', endBgPan);
  bgPreview.addEventListener('pointercancel', endBgPan);
  bgPreview.addEventListener('lostpointercapture', endBgPan);
  $('mascotType').addEventListener('change', e => api.set('mascotType', e.target.value));
  $('scale').addEventListener('input', e => { $('scaleVal').textContent = Math.round(e.target.value * 100) + '%'; });
  $('scale').addEventListener('change', e => api.set('scale', +e.target.value));
  $('mascotScale').addEventListener('input', e => { $('mascotScaleVal').textContent = Math.round(e.target.value * 100) + '%'; api.set('mascotScale', +e.target.value); });
  $('mascotScale').addEventListener('change', e => api.set('mascotScale', +e.target.value));
  document.querySelectorAll('#bgMode button').forEach(b => b.addEventListener('click', () => api.set('bgMode', b.dataset.v)));
  for (const k of ['mascot', 'lyrics', 'alwaysShow', 'autostart']) $(k).addEventListener('change', e => api.set(k, e.target.checked));
  $('display').addEventListener('change', e => api.set('display', e.target.value));
  document.querySelectorAll('#posGrid button').forEach(b => b.addEventListener('click', () => api.set('islandPreset', b.dataset.v)));

  api.onData(render);
  api.get().then(render);
})();
