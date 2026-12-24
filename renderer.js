(() => {
  const $ = id => document.getElementById(id);
  const island = $('island'), artEl = $('art'), artImg = $('artImg'), badge = $('badge');
  const titleEl = $('title'), artistEl = $('artist'), titleWrap = $('titleWrap'), artistWrap = $('artistWrap');
  const fill = $('fill'), tCur = $('tCur'), tRem = $('tRem'), progress = $('progress'), trackHit = $('trackHit'), track = $('track');

  const demo = new URLSearchParams(location.search).has('demo');
  const api = window.musicApi || {
    onMedia: () => {}, onSettings: () => {}, onBgPos: () => {}, onLyrics: () => {}, like: () => {}, openSettings: () => {}, setVisible: () => {}, islandState: () => {}, islandDragStart: () => {}, islandDragEnd: () => {}, islandDragPing: () => {}, onCollapse: () => {}, control: c => console.log('control', c), setIgnore: () => {}
  };
  const bLike = $('bLike'), bShuffle = $('bShuffle'), bRepeat = $('bRepeat'), volume = $('volume'), volHit = $('volHit'), volFill = $('volFill');
  const lyricEl = $('lyric'), lyricText = $('lyricText');
  if (demo) document.body.classList.add('demo');

  const PEEK_MS = 4200, PAUSE_COMPACT_MS = 8000, PAUSE_HIDE_MS = 25000;
  let media = null, alwaysShow = false;
  let userExpanded = false, peekUntil = 0, pausedSince = 0, optimisticUntil = 0;
  let state = 'hidden', leaveTimer = null, dragging = false, dragFrac = 0;

  const SPOTIFY = '<svg viewBox="0 0 24 24"><rect width="24" height="24" rx="6" fill="#1DB954"/><g fill="none" stroke="#000" stroke-linecap="round"><path d="M5.5 9.2c4.200-1.200 8.600-.9 12.500 1.200" stroke-width="2"/><path d="M6.300 12.700c3.500-.9 7-.6 10 1" stroke-width="1.800"/><path d="M7 15.900c2.800-.7 5.500-.4 7.800.9" stroke-width="1.500"/></g></svg>';
  const YOUTUBE = '<svg viewBox="0 0 24 24"><rect width="24" height="24" rx="6" fill="#FF0033"/><path d="M9.500 7.800v8.400l7-4.200z" fill="#fff"/></svg>';
  const GENERIC = '<svg viewBox="0 0 24 24"><rect width="24" height="24" rx="6" fill="#3a3a3c"/><path d="M9.500 17v-8l6-1.200v7.200" fill="none" stroke="#fff" stroke-width="1.600"/><circle cx="8.300" cy="17" r="1.700" fill="#fff"/><circle cx="14.800" cy="15.800" r="1.700" fill="#fff"/></svg>';

  const tile = (bg, inner) => `<svg viewBox="0 0 24 24"><rect width="24" height="24" rx="6" fill="${bg}"/>${inner}</svg>`;
  const NOTE = '<path d="M10 16.5V7.8l6.5-1.4v7.7" fill="none" stroke="#fff" stroke-width="1.7"/><circle cx="8.6" cy="16.6" r="1.8" fill="#fff"/><circle cx="15.1" cy="14.4" r="1.8" fill="#fff"/>';
  const BADGES = {
    spotify: SPOTIFY, youtube: YOUTUBE, generic: GENERIC,
    ytmusic: tile('#FF0033', '<circle cx="12" cy="12" r="6.4" fill="none" stroke="#fff" stroke-width="1.5"/><path d="M10.4 9.3v5.4l4.4-2.7z" fill="#fff"/>'),
    soundcloud: tile('#FF5500', '<path d="M9 16.5V10m2 6.5V8.8m2 7.7V8c2.300 0 4 1.700 4.200 3.700A2.400 2.400 0 0 1 17.600 16.500H13M7 16.500V11.500M5 16.500v-3" fill="none" stroke="#fff" stroke-width="1.4" stroke-linecap="round"/>'),
    apple: tile('#FA2D48', NOTE),
    deezer: tile('#A238FF', '<g fill="#fff"><rect x="5" y="15" width="3" height="2"/><rect x="9" y="12" width="3" height="5"/><rect x="13" y="9" width="3" height="8"/><rect x="17" y="6" width="2.5" height="11"/></g>'),
    tidal: tile('#000', '<path d="m12 6 3 3-3 3-3-3zm-4 4 3 3-3 3-3-3zm8 0 3 3-3 3-3-3zm-4 4 3 3-3 3-3-3z" fill="#fff"/>'),
    amazon: tile('#00A8E1', NOTE),
    vlc: tile('#FF8800', '<path d="M9 7h6l3.200 10H5.800z" fill="#fff"/><rect x="5" y="16.500" width="14" height="2" rx="1" fill="#fff"/>'),
    mediaplayer: tile('#E3008C', '<path d="M10 8.300v7.400l6-3.700z" fill="#fff"/>'),
    browser: tile('#3a3a3c', '<circle cx="12" cy="12" r="6.500" fill="none" stroke="#fff" stroke-width="1.5"/><path d="M5.500 12h13M12 5.500c2.200 2.400 2.200 10.600 0 13M12 5.500c-2.200 2.400-2.200 10.600 0 13" fill="none" stroke="#fff" stroke-width="1.2"/>')
  };
  // SMTC only tells us the app id; browsers don't say which site -> use title/artist hints
  function sourceOf(app, m = {}) {
    const a = (app || '').toLowerCase(), meta = ((m.title || '') + ' ' + (m.artist || '') + ' ' + (m.album || '')).toLowerCase();
    if (a.includes('spotify')) return 'spotify';
    if (a.includes('applemusic') || a.includes('appleinc') || a.includes('itunes')) return 'apple';
    if (a.includes('soundcloud')) return 'soundcloud';
    if (a.includes('deezer')) return 'deezer';
    if (a.includes('tidal')) return 'tidal';
    if (a.includes('amazon')) return 'amazon';
    if (a.includes('vlc')) return 'vlc';
    if (a.includes('zunemusic') || a.includes('mediaplayer') || a.includes('wmplayer')) return 'mediaplayer';
    if (a.includes('youtube music') || a.includes('ytmusic') || a.includes('music.youtube')) return 'ytmusic';
    if (/chrome|msedge|edge|firefox|brave|opera|vivaldi|arc|browser/.test(a)) {
      if (/soundcloud/.test(meta)) return 'soundcloud';
      if (/ - topic$/.test((m.artist || '').toLowerCase()) || (m.album && !/youtube/.test(meta))) return 'ytmusic';   // YT Music reports album, YouTube doesn't
      if (/apple music/.test(meta)) return 'apple';
      return 'youtube';
    }
    return 'generic';
  }
  const fmt = ms => {
    ms = Math.max(0, Math.floor(ms / 1000));
    return Math.floor(ms / 60) + ':' + String(ms % 60).padStart(2, '0');
  };

  // ---------- data in ----------
  let showLyrics = true;
  api.onSettings(s => {
    alwaysShow = !!s.alwaysShow;
    showLyrics = s.lyrics !== false;
    setBg(s.bg);
    island.classList.toggle('hasbg', !!s.bg);
    const bgMode = s.bgMode || (s.bgOriginal ? 'original' : 'default');
    island.classList.toggle('bg-original', bgMode === 'original');
    island.classList.toggle('bg-song', bgMode === 'song');
    const pos = s.bgPos || { x: 50, y: 50 };
    document.documentElement.style.setProperty('--bg-x', (pos.x ?? 50) + '%');
    document.documentElement.style.setProperty('--bg-y', (pos.y ?? 50) + '%');
    document.body.classList.remove('theme-dark', 'theme-light', 'theme-accent');
    document.body.classList.add('theme-' + (s.theme || 'dark'));
    document.body.classList.toggle('anchor-left', s.anchorX === 'left');
    document.body.classList.toggle('anchor-right', s.anchorX === 'right');
    document.body.classList.toggle('anchor-bottom', s.anchorY === 'bottom');
    document.documentElement.style.setProperty('--S', s.scale || 1);
    refresh();
  });
  api.onBgPos(p => {
    if (!p) return;
    document.documentElement.style.setProperty('--bg-x', (p.x ?? 50) + '%');
    document.documentElement.style.setProperty('--bg-y', (p.y ?? 50) + '%');
  });
  api.onMedia(onMedia);
  api.onLyrics(l => { lyr = l || { key: '', synced: [] }; lyrIdx = -2; });

  function onMedia(m) {
    const now = performance.now();
    if (m.none) {
      media = null;
      setTexts(); setArt(''); badge.innerHTML = '';
      extras({ liked: false, shuf: -1, rep: -1, vol: -1 });
      lyricEl.classList.remove('on'); lyr = { key: '', synced: [] }; lyrIdx = -2;
      refresh();
      return;
    }
    if (!media || media.key !== m.key) {
      const wasPlaying = media ? media.playing : false;
      media = { ...m, art: '', t: now };
      pausedSince = m.playing ? 0 : now;
      setTexts(); setArt('');
      if (m.playing || wasPlaying) peekUntil = now + PEEK_MS;
      badge.innerHTML = BADGES[sourceOf(m.app, m)] || GENERIC;
    } else {
      const prevPlaying = media.playing;
      const keepPlaying = now < optimisticUntil;
      const art = media.art;
      Object.assign(media, m, { t: now, art });
      if (keepPlaying) media.playing = prevPlaying;
      if (media.playing !== prevPlaying) {
        pausedSince = media.playing ? 0 : now;
        if (media.playing && state !== 'expanded') peekUntil = 0;
      }
    }
    if (m.art) { media.art = m.art; setArt(m.art); }
    extras(m);
    refresh();
  }

  // ---------- like / shuffle / repeat / volume ----------
  let volDragging = false, volUntil = 0, lastVol = 60;
  function extras(m) {
    if (typeof m.liked === 'boolean') bLike.classList.toggle('on', m.liked);
    const sh = m.shuf ?? -1, rp = m.rep ?? -1;
    bShuffle.classList.toggle('na', sh < 0); bShuffle.classList.toggle('on', sh === 1);
    bRepeat.classList.toggle('na', rp < 0); bRepeat.classList.toggle('on', rp > 0); bRepeat.classList.toggle('one', rp === 1);
    bShuffle.title = sh < 0 ? 'Ứng dụng này không hỗ trợ xáo trộn' : 'Xáo trộn';
    bRepeat.title = rp < 0 ? 'Ứng dụng này không hỗ trợ lặp lại' : ['Lặp lại: tắt', 'Lặp lại: 1 bài', 'Lặp lại: tất cả'][rp];
    const v = m.vol ?? -1;
    volume.classList.toggle('na', v < 0);
    if (v >= 0 && !volDragging && performance.now() > volUntil) showVol(v);
  }
  function showVol(v) {
    volFill.style.width = v + '%';
    volume.classList.toggle('mute', v === 0); volume.classList.toggle('low', v > 0 && v < 45);
    if (v > 0) lastVol = v;
    volume.dataset.v = v;
  }

  function setTexts() {
    titleEl.textContent = media ? (media.title || 'Không rõ tên bài') : 'Không có nhạc đang phát';
    artistEl.textContent = media ? (media.artist || media.album || '') : 'Mở trình phát nhạc để bắt đầu';
    scheduleMarquee();
  }
  function setArt(src) {
    if (!src) { artEl.classList.remove('has'); artImg.removeAttribute('src'); document.documentElement.style.setProperty('--accent', '#d97757'); palette = [[139, 157, 255], [255, 139, 208], [255, 208, 139]]; palette.forEach((c, i) => document.documentElement.style.setProperty('--c' + (i + 1), `rgb(${c})`)); return; }
    artImg.onload = () => { artEl.classList.add('has'); accentFrom(artImg); };
    artImg.src = src;
  }
  let palette = [[139, 157, 255], [255, 139, 208], [255, 208, 139]];
  function accentFrom(img) {
    try {
      const c = document.createElement('canvas'); c.width = c.height = 24;
      const x = c.getContext('2d', { willReadFrequently: true });
      x.drawImage(img, 0, 0, 24, 24);
      const d = x.getImageData(0, 0, 24, 24).data;
      const bins = Array.from({ length: 8 }, () => ({ w: 0, r: 0, g: 0, b: 0 }));
      let tr = 0, tg = 0, tb = 0, tn = 0;
      for (let i = 0; i < d.length; i += 4) {
        const R = d[i], G = d[i + 1], B = d[i + 2], mx = Math.max(R, G, B), mn = Math.min(R, G, B);
        const sat = mx ? (mx - mn) / mx : 0, w = 0.05 + sat * sat * 4 + (mx > 70 ? .3 : 0);
        tr += R * w; tg += G * w; tb += B * w; tn += w;
        if (sat > .18 && mx > 60) {                       // hue bucket
          let h; const dl = mx - mn;
          if (mx === R) h = ((G - B) / dl + 6) % 6; else if (mx === G) h = (B - R) / dl + 2; else h = (R - G) / dl + 4;
          const bn = bins[Math.floor(h / 6 * 8) % 8], ww = sat * mx / 255;
          bn.w += ww; bn.r += R * ww; bn.g += G * ww; bn.b += B * ww;
        }
      }
      const boost = (r, g, b) => { const k = 235 / Math.max(r, g, b, 1); return [r, g, b].map(v => Math.min(255, Math.round(v * k))); };
      const main = boost(tr / tn, tg / tn, tb / tn);
      document.documentElement.style.setProperty('--accent', `rgb(${main})`);
      const top = bins.filter(b => b.w > 0).sort((a, b) => b.w - a.w).slice(0, 3).map(b => boost(b.r / b.w, b.g / b.w, b.b / b.w));
      const rot = (rgb, deg) => {                          // cheap hue rotation for missing colours
        const a = deg * Math.PI / 180, cs = Math.cos(a), sn = Math.sin(a), [r, g, b] = rgb;
        return [
          r * (.213 + cs * .787 - sn * .213) + g * (.715 - cs * .715 - sn * .715) + b * (.072 - cs * .072 + sn * .928),
          r * (.213 - cs * .213 + sn * .143) + g * (.715 + cs * .285 + sn * .140) + b * (.072 - cs * .072 - sn * .283),
          r * (.213 - cs * .213 - sn * .787) + g * (.715 - cs * .715 + sn * .715) + b * (.072 + cs * .928 + sn * .072)
        ].map(v => Math.max(0, Math.min(255, Math.round(v))));
      };
      const base = top[0] || main;
      palette = [base, top[1] || rot(base, 40), top[2] || rot(base, -40)];
      palette.forEach((c, i) => document.documentElement.style.setProperty('--c' + (i + 1), `rgb(${c})`));
    } catch {}
  }

  // ---------- marquee for long titles ----------
  let mTimer;
  function scheduleMarquee() { clearTimeout(mTimer); mTimer = setTimeout(measureMarquee, 750); measureMarquee(); }
  function measureMarquee() {
    for (const [wrap, span] of [[titleWrap, titleEl], [artistWrap, artistEl]]) {
      wrap.classList.remove('scroll');
      const over = span.scrollWidth - wrap.clientWidth;
      if (over > 2) { wrap.style.setProperty('--dist', `-${over + 36}px`); wrap.classList.add('scroll'); }
    }
  }

  // ---------- state machine ----------
  function desiredState(now) {
    if (!media) return alwaysShow ? (userExpanded ? 'expanded' : 'idle') : 'hidden';
    if (userExpanded) return 'expanded';
    if (now < peekUntil) return 'peek';
    if (media.playing) return 'compact';
    const p = now - pausedSince;
    if (p < PAUSE_COMPACT_MS) return 'compact';
    if (p < PAUSE_HIDE_MS || alwaysShow) return 'idle';
    return 'hidden';
  }

  // ---------- picture / video background ----------
  const bgImg = $('bgImg'), bgVid = $('bgVid');
  let bgName = null, bgIsVideo = false;
  function bgUrl(id) {
    if (!id) return '';
    if (id.startsWith('user:')) return 'xsbg://user/' + encodeURIComponent(id.slice(5));
    return 'assets/backgrounds/' + encodeURIComponent(id);
  }
  function setBg(name) {
    name = name || '';
    if (name === bgName) return;
    bgName = name; bgIsVideo = /\.(webm|mp4)$/i.test(name);
    const url = bgUrl(name);
    bgImg.style.backgroundImage = name && !bgIsVideo ? `url("${url}")` : 'none';
    if (bgIsVideo) { bgVid.src = url; bgVid.hidden = false; } else { bgVid.pause(); bgVid.removeAttribute('src'); bgVid.load(); bgVid.hidden = true; }
    syncBgVideo();
  }
  function syncBgVideo() {                 // video only moves while the pill is visible and music plays (saves CPU)
    if (!bgIsVideo) return;
    const run = state !== 'hidden' && media && media.playing;
    if (run) bgVid.play().catch(() => {}); else bgVid.pause();
  }
  bgVid.addEventListener('ended', () => { bgVid.currentTime = 0; syncBgVideo(); });
  function refresh() {
    const now = performance.now();
    const s = desiredState(now);
    if (s !== state) {
      const was = state;
      state = s;
      if (s === 'hidden') { island.dataset.state = s; api.setVisible(false); }
      else if (was === 'hidden') {            // wake the window first, then animate in
        api.setVisible(true);
        setTimeout(() => { if (state !== 'hidden') island.dataset.state = state; }, 60);
      } else island.dataset.state = s;
      if (s === 'expanded') startFrames();
      setTimeout(measureMarquee, 700);
    }
    island.classList.toggle('nomedia', !media);
    island.classList.toggle('paused', !media || !media.playing);
    syncBgVideo();
    pushIsland();
  }
  let lastPush = '';
  function pushIsland() {
    const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
    const k = state + '|' + !!(media && media.playing) + '|' + accent;
    if (k !== lastPush) { lastPush = k; api.islandState({ state, playing: !!(media && media.playing), accent }); }
  }
  setTexts();
  api.setVisible(false);
  setInterval(refresh, 250);

  // ---------- progress ----------
  function curPos(now) {
    if (!media) return 0;
    let p = media.pos + (media.playing ? now - media.t : 0);
    if (media.dur > 0) p = Math.min(p, media.dur);
    return Math.max(0, p);
  }
  let framing = false;
  function frame(now) {
    if (state !== 'expanded') { framing = false; return; }
    if (!media) {
      progress.classList.add('nodur');
      fill.style.width = '0%';
      tCur.textContent = '0:00';
      tRem.textContent = '--:--';
      lyricEl.classList.remove('on');
      framing = false;
      return;
    }
    const hasDur = media.dur > 0;
    progress.classList.toggle('nodur', !hasDur);
    const p = dragging && hasDur ? dragFrac * media.dur : curPos(now);
    const frac = hasDur ? Math.min(1, p / media.dur) : 0;
    fill.style.width = (frac * 100).toFixed(2) + '%';
    tCur.textContent = fmt(p);
    tRem.textContent = hasDur ? '-' + fmt(media.dur - p) : '--:--';
    updateLyric(p);
    requestAnimationFrame(frame);
  }
  function startFrames() { if (!framing) { framing = true; requestAnimationFrame(frame); } }

  // ---------- lyrics (current synced line, expanded state only) ----------
  let lyr = { key: '', synced: [] }, lyrIdx = -2;
  function setLyric(txt) {
    lyricEl.classList.add('swap');
    setTimeout(() => {
      lyricText.textContent = txt;
      lyricEl.classList.remove('swap', 'scroll');
      const over = lyricText.scrollWidth - lyricEl.clientWidth;
      if (over > 2) { lyricEl.style.setProperty('--dist', `-${over + 30}px`); lyricEl.classList.add('scroll'); }
    }, 160);
  }
  function updateLyric(p) {
    const ok = showLyrics && media && lyr.key === media.key;
    let idx = -1, txt = '';
    if (!ok) idx = -3;
    else if (lyr.loading) { idx = -4; txt = 'Đang tìm lời bài hát…'; }
    else if (lyr.instrumental) { idx = -5; txt = '♪ Nhạc không lời'; }
    else if (lyr.synced && lyr.synced.length) {
      const t = p + 250;                                       // tiny lead so the line appears on the beat
      let lo = 0, hi = lyr.synced.length - 1;
      while (lo <= hi) { const mid = (lo + hi) >> 1; if (lyr.synced[mid].t <= t) { idx = mid; lo = mid + 1; } else hi = mid - 1; }
      txt = idx >= 0 ? (lyr.synced[idx].s || '♪') : '♪';
    } else idx = -3;
    if (idx === lyrIdx) return;
    lyrIdx = idx;
    lyricEl.classList.toggle('on', idx !== -3);
    if (idx !== -3) setLyric(txt);
  }

  // seek by dragging
  const fracFrom = e => { const r = track.getBoundingClientRect(); return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)); };
  trackHit.addEventListener('pointerdown', e => {
    if (!media || !(media.dur > 0)) return;
    dragging = true; trackHit.classList.add('drag'); trackHit.setPointerCapture(e.pointerId); dragFrac = fracFrom(e);
  });
  trackHit.addEventListener('pointermove', e => { if (dragging) dragFrac = fracFrom(e); });
  trackHit.addEventListener('pointerup', e => {
    if (!dragging) return;
    dragging = false; trackHit.classList.remove('drag');
    const ms = Math.round(fracFrom(e) * media.dur);
    media.pos = ms; media.t = performance.now();
    api.control('seek:' + ms);
  });

  // ---------- controls ----------
  $('bPlay').addEventListener('click', () => {
    if (!media) { api.control('toggle'); return; }
    media.playing = !media.playing; optimisticUntil = performance.now() + 900;
    media.pos = curPos(performance.now()); media.t = performance.now();
    pausedSince = media.playing ? 0 : performance.now();
    api.control('toggle'); refresh();
  });
  $('bNext').addEventListener('click', () => { if (state === 'expanded') userExpanded = true; api.control('next'); });
  $('bPrev').addEventListener('click', () => { if (state === 'expanded') userExpanded = true; api.control('prev'); });
  bShuffle.addEventListener('click', () => { if (!bShuffle.classList.contains('na')) { bShuffle.classList.toggle('on'); api.control('shuffle'); } });
  bRepeat.addEventListener('click', () => { if (!bRepeat.classList.contains('na')) api.control('repeat'); });
  bLike.addEventListener('click', () => { if (!media) return; bLike.classList.toggle('on'); bLike.classList.remove('pop'); void bLike.offsetWidth; bLike.classList.add('pop'); api.like(); });
  $('bSettings').addEventListener('click', () => api.openSettings());

  // volume: drag the bar, wheel anywhere on the island, click the speaker to mute / restore
  const sendVol = (() => { let t = 0, pend = null; return v => { pend = v; volUntil = performance.now() + 2500; if (!t) { api.control('vol:' + pend); t = setTimeout(() => { t = 0; if (pend !== null) api.control('vol:' + pend); pend = null; }, 120); } else { /* throttled */ } }; })();
  const volFrom = e => { const r = $('volTrack').getBoundingClientRect(); return Math.round(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * 100); };
  volHit.addEventListener('pointerdown', e => { volDragging = true; volHit.classList.add('drag'); volHit.setPointerCapture(e.pointerId); const v = volFrom(e); showVol(v); sendVol(v); });
  volHit.addEventListener('pointermove', e => { if (!volDragging) return; const v = volFrom(e); showVol(v); sendVol(v); });
  const volEnd = () => { if (!volDragging) return; volDragging = false; volHit.classList.remove('drag'); };
  volHit.addEventListener('pointerup', volEnd); volHit.addEventListener('lostpointercapture', volEnd);
  $('bVol').addEventListener('click', () => { const cur = +volume.dataset.v || 0; const v = cur > 0 ? 0 : (lastVol || 60); showVol(v); sendVol(v); });
  island.addEventListener('wheel', e => {
    if (state !== 'expanded' || volume.classList.contains('na')) return;
    const v = Math.max(0, Math.min(100, (+volume.dataset.v || 0) + (e.deltaY < 0 ? 5 : -5)));
    showVol(v); sendVol(v);
  }, { passive: true });

  // ---------- expand / collapse ----------
  let hoverTimer = null;
  island.addEventListener('click', () => { if (justDragged) return; if (state !== 'hidden' && !userExpanded) { userExpanded = true; refresh(); } });
  // drag the whole island around the top of the screen (pointer must move a few px so plain clicks still work)
  let idrag = null, justDragged = false;
  island.addEventListener('pointerdown', e => {
    if (e.button !== 0 || e.target.closest('#controls, #progress, #volume, button')) return;
    idrag = { x: e.clientX, y: e.clientY, on: false };
    island.setPointerCapture(e.pointerId);
  });
  island.addEventListener('pointermove', e => {
    if (!idrag || idrag.on) return;
    if (Math.hypot(e.clientX - idrag.x, e.clientY - idrag.y) > 5) {
      idrag.on = true; clearTimeout(leaveTimer); clearTimeout(hoverTimer);
      island.classList.add('moving'); setIgnore(false); api.islandDragStart();
      idrag.ping = setInterval(() => api.islandDragPing(), 300);
    }
  });
  const endIslandDrag = () => {
    if (!idrag) return;
    if (idrag.on) { clearInterval(idrag.ping); api.islandDragEnd(); island.classList.remove('moving'); justDragged = true; setTimeout(() => { justDragged = false; }, 80); }
    idrag = null;
  };
  island.addEventListener('pointerup', endIslandDrag);
  island.addEventListener('pointercancel', endIslandDrag);
  island.addEventListener('lostpointercapture', endIslandDrag);
  window.addEventListener('pointerup', endIslandDrag);
  window.addEventListener('mouseup', endIslandDrag);
  window.addEventListener('blur', endIslandDrag);
  island.addEventListener('contextmenu', e => { e.preventDefault(); $('bPlay').click(); });
  island.addEventListener('auxclick', e => { if (e.button === 1) api.control('next'); });
  api.onCollapse(() => { userExpanded = false; peekUntil = 0; refresh(); });
  // hover: only triggered when the pointer is over the island itself
  let hoverPending = false;
  function hoverIn() {
    clearTimeout(leaveTimer);
    if (userExpanded || hoverPending || (idrag && idrag.on)) return;
    hoverPending = true; clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => { hoverPending = false; if (state !== 'hidden' && !userExpanded) { userExpanded = true; refresh(); } }, 110);
  }
  function hoverOut() {
    hoverPending = false; clearTimeout(hoverTimer); clearTimeout(leaveTimer);
    leaveTimer = setTimeout(() => { if (!dragging && !(idrag && idrag.on)) { userExpanded = false; refresh(); } }, 650);
  }
  island.addEventListener('mouseenter', hoverIn);
  island.addEventListener('mouseleave', hoverOut);
  island.addEventListener('mousemove', () => { if (userExpanded) clearTimeout(leaveTimer); else hoverIn(); });   // robust if a mouseenter was missed
  document.addEventListener('keydown', e => { if (e.key === 'Escape') { userExpanded = false; refresh(); } });

  // ---------- click-through everywhere except the island ----------
  let ignoring = true;
  const setIgnore = v => { if (v !== ignoring) { ignoring = v; api.setIgnore(v); } };
  document.addEventListener('mousemove', e => {
    if (idrag && idrag.on) return;                       // never go click-through mid-drag, or the mouse-up would be lost
    if (state === 'hidden') return setIgnore(true);
    const r = island.getBoundingClientRect(), m = 2;
    setIgnore(!(e.clientX >= r.left - m && e.clientX <= r.right + m && e.clientY >= r.top - m && e.clientY <= r.bottom + m));
  });
  document.addEventListener('mouseleave', () => setIgnore(true));

  // ---------- demo mode (open index.html?demo in a browser) ----------
  if (demo) {
    const svg = c => 'data:image/svg+xml;utf8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c[0]}"/><stop offset="1" stop-color="${c[1]}"/></linearGradient></defs><rect width="100" height="100" fill="url(#g)"/><circle cx="50" cy="50" r="22" fill="rgba(0,0,0,.25)"/></svg>`);
    const tracks = [
      { key: 'a', title: 'Blinding Lights', artist: 'The Weeknd', app: 'Spotify.exe', dur: 200000, c: ['#ff3d6e', '#5b0a2e'] },
      { key: 'b', title: 'Sơn Tùng M-TP | Chúng Ta Của Hiện Tại | Official Music Video', artist: 'Sơn Tùng M-TP Official', app: 'chrome.exe', dur: 301000, c: ['#2de2c3', '#0b3a66'] }
    ];
    let i = 0, pos = 62000;
    const push = (first) => {
      const t = tracks[i % tracks.length];
      onMedia({ none: false, key: t.key, title: t.title, artist: t.artist, album: '', app: t.app, playing: true, pos, dur: t.dur, shuf: 0, rep: 2, vol: 70, liked: i % 2 === 0, art: first ? svg(t.c) : undefined });
    };
    push(true);
    const demoLyr = () => { lyr = { key: tracks[i % tracks.length].key, synced: Array.from({ length: 80 }, (_, k) => ({ t: k * 4000, s: 'Dòng lời bài hát demo số ' + (k + 1) + (k % 3 ? '' : ' – một câu thật dài để thử chạy chữ trên đảo') })) }; lyrIdx = -2; };
    demoLyr();
    window.demo = {
      next() { i++; pos = 0; push(true); demoLyr(); },
      expand() { userExpanded = true; refresh(); },
      collapse() { userExpanded = false; peekUntil = 0; refresh(); },
      pause() { media.playing = false; pausedSince = performance.now(); refresh(); }
    };
    setInterval(() => { const t = tracks[i % tracks.length]; if (media && media.playing) pos += 350; if (media) onMedia({ none: false, key: t.key, title: t.title, artist: t.artist, album: '', app: t.app, playing: media.playing, pos, dur: t.dur, shuf: 0, rep: 2 }); }, 350);
  }
})();
