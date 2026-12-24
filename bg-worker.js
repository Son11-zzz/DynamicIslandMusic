(() => {
  const api = window.workerApi;
  const MAX_W = 768, MAX_H = 768, THUMB_MAX = 480, FPS = 24, BPS = 1200000, MAX_DURATION_SEC = 30;
  let cancelledJobId = null;

  function pickMime() {
    const candidates = ['video/webm;codecs=vp8', 'video/webm;codecs=vp9', 'video/webm'];
    for (const m of candidates) {
      try { if (MediaRecorder.isTypeSupported(m)) return m; } catch {}
    }
    return '';
  }

  function releaseVideo(v) {
    try { v.pause(); } catch {}
    try { v.removeAttribute('src'); v.load(); } catch {}
    try { v.remove(); } catch {}
  }

  function loadVideo(srcUrl, isCancelled) {
    return new Promise((resolve, reject) => {
      const v = document.createElement('video');
      v.muted = true;
      v.playsInline = true;
      v.preload = 'auto';
      v.disablePictureInPicture = true;
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) { settled = true; releaseVideo(v); reject(new Error('Hết thời gian đọc video')); }
      }, 20000);
      const clean = () => {
        clearTimeout(timer);
        v.removeEventListener('loadeddata', onReady);
        v.removeEventListener('error', onErr);
      };
      const onReady = () => {
        if (settled) return;
        settled = true; clean();
        if (isCancelled()) { releaseVideo(v); reject(new Error('CANCELLED')); return; }
        if (!v.videoWidth || !v.videoHeight) { releaseVideo(v); reject(new Error('Video không có khung hình hợp lệ')); return; }
        resolve(v);
      };
      const onErr = () => {
        if (settled) return;
        settled = true; clean(); releaseVideo(v);
        reject(new Error('Không thể giải mã video'));
      };
      v.addEventListener('loadeddata', onReady, { once: true });
      v.addEventListener('error', onErr, { once: true });
      v.crossOrigin = 'anonymous';
      v.src = srcUrl;
    });
  }

  function seekSafe(v, t) {
    return new Promise(resolve => {
      let done = false;
      const fin = () => { if (!done) { done = true; clearTimeout(tm); v.removeEventListener('seeked', fin); resolve(); } };
      const tm = setTimeout(fin, 1500);
      v.addEventListener('seeked', fin, { once: true });
      try { v.currentTime = t; } catch { fin(); }
    });
  }

  async function captureThumbBytes(v) {
    const sw = v.videoWidth || 1, sh = v.videoHeight || 1;
    const sc = Math.min(1, THUMB_MAX / Math.max(sw, sh));
    const tw = Math.max(2, Math.round(sw * sc));
    const th = Math.max(2, Math.round(sh * sc));
    const c = document.createElement('canvas');
    c.width = tw; c.height = th;
    const ctx = c.getContext('2d');
    ctx.drawImage(v, 0, 0, tw, th);
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.82));
    if (!blob) return null;
    return new Uint8Array(await blob.arrayBuffer());
  }

  function fitEven(w, h, maxW, maxH) {
    const sc = Math.min(1, maxW / w, maxH / h);
    return [
      Math.max(2, Math.round((w * sc) / 2) * 2),
      Math.max(2, Math.round((h * sc) / 2) * 2)
    ];
  }

  async function runThumb(job) {
    const isCancelled = () => cancelledJobId === job.id;
    let v = null;
    try {
      v = await loadVideo(job.srcUrl, isCancelled);
      const dur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 0;
      if (dur > 0.2) await seekSafe(v, Math.min(0.4, dur * 0.1));
      if (isCancelled()) throw new Error('CANCELLED');
      const u8 = await captureThumbBytes(v);
      if (u8 && u8.byteLength > 0) await api.thumb(job.id, u8);
      releaseVideo(v); v = null;
      api.done(job.id, { ok: true });
    } catch (e) {
      if (v) releaseVideo(v);
      api.fail(job.id, e && e.message ? e.message : String(e));
    }
  }

  async function runTranscode(job) {
    const isCancelled = () => cancelledJobId === job.id;
    let v = null, rec = null, stream = null, drawTimer = 0;
    try {
      const mimeType = pickMime();
      if (!mimeType) throw new Error('Trình phát không hỗ trợ xuất WebM');
      v = await loadVideo(job.srcUrl, isCancelled);
      const [tw, th] = fitEven(v.videoWidth, v.videoHeight, MAX_W, MAX_H);
      const rawDur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : MAX_DURATION_SEC;
      const targetDur = Math.min(rawDur, MAX_DURATION_SEC);

      const c = document.createElement('canvas');
      c.width = tw; c.height = th;
      const ctx = c.getContext('2d');
      ctx.drawImage(v, 0, 0, tw, th);

      try {
        const poster = await captureThumbBytes(v);
        if (poster && poster.byteLength > 0) await api.thumb(job.id, poster);
      } catch {}

      if (isCancelled()) throw new Error('CANCELLED');

      stream = c.captureStream(FPS);
      rec = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: BPS });

      let chunkChain = Promise.resolve();
      let chunkErr = null;
      let stopped = false;

      rec.ondataavailable = e => {
        if (!e.data || !e.data.size || chunkErr || isCancelled()) return;
        const blob = e.data;
        chunkChain = chunkChain.then(async () => {
          if (chunkErr || isCancelled()) return;
          const u8 = new Uint8Array(await blob.arrayBuffer());
          const ok = await api.chunk(job.id, u8);
          if (ok === false) chunkErr = new Error('Lỗi ghi file WebM');
        }).catch(err => { chunkErr = err || new Error('Lỗi xử lý chunk'); });
      };

      const stopPromise = new Promise(resolve => {
        rec.addEventListener('stop', () => { stopped = true; resolve(); }, { once: true });
      });

      const intervalMs = Math.max(16, Math.round(1000 / FPS));
      let lastPct = -1;
      const stopAll = () => {
        clearTimeout(drawTimer);
        drawTimer = 0;
        if (rec && rec.state !== 'inactive') {
          try { rec.stop(); } catch {}
        }
        try { v.pause(); } catch {}
      };

      const draw = () => {
        if (stopped || isCancelled() || chunkErr) { stopAll(); return; }
        ctx.drawImage(v, 0, 0, tw, th);
        const cur = v.currentTime || 0;
        const pct = Math.min(99, Math.max(0, Math.round((cur / Math.max(0.1, targetDur)) * 100)));
        if (pct !== lastPct) { lastPct = pct; api.progress(job.id, pct); }
        if (v.ended || cur >= targetDur - 0.05) { stopAll(); return; }
        drawTimer = setTimeout(draw, intervalMs);
      };

      v.addEventListener('ended', stopAll, { once: true });
      rec.start(1000);
      await v.play();
      draw();

      await stopPromise;
      await chunkChain;

      const cut = !v.ended && v.duration > MAX_DURATION_SEC + 0.5;       // Infinity when the file has no duration
      if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; }
      releaseVideo(v); v = null;

      if (isCancelled()) throw new Error('CANCELLED');
      if (chunkErr) throw chunkErr;
      api.progress(job.id, 100);
      api.done(job.id, { ok: true, width: tw, height: th, duration: targetDur, cut });
    } catch (e) {
      clearTimeout(drawTimer);
      if (rec && rec.state !== 'inactive') { try { rec.stop(); } catch {} }
      if (stream) { try { stream.getTracks().forEach(t => t.stop()); } catch {} }
      if (v) releaseVideo(v);
      api.fail(job.id, e && e.message ? e.message : String(e));
    }
  }

  api.onCancel(jobId => { cancelledJobId = jobId; });
  api.onJob(job => {
    if (cancelledJobId === job.id) { api.fail(job.id, 'CANCELLED'); return; }
    cancelledJobId = null;
    if (job.type === 'thumb') runThumb(job);
    else if (job.type === 'transcode') runTranscode(job);
    else api.fail(job.id, 'Loại tác vụ không hợp lệ');
  });
})();
