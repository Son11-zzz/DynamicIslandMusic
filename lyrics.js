// Lyrics lookup via LRCLIB (https://lrclib.net, free, no key). Runs in the main process.
// get({title, artist, album, dur}) -> { synced: [{t, s}], plain: string } | null when LRCLIB has no lyrics for the song.
// get() rejects when LRCLIB could not be reached, so callers can tell "no lyrics" from "no network" and try again.
const cache = new Map();
const RETRY_MS = [10000, 20000, 40000, 80000, 160000];
const wait = ms => new Promise(r => setTimeout(r, ms));

function clean(title, artist) {
  let t = String(title || ''), a = String(artist || '');
  a = a.replace(/\s*-\s*Topic$/i, '').replace(/\s*(Official|VEVO|Music|Entertainment|Channel)\s*$/i, '').trim();
  t = t.replace(/[\(\[【][^\)\]】]*(official|mv|m\/v|lyric|lyrics|audio|video|visuali[sz]er|4k|hd|live|prod|ft\.?|feat\.?)[^\)\]】]*[\)\]】]/gi, '')
       .replace(/\|.*$/, '')                 // "Song | Album" -> "Song"
       .replace(/#\S+/g, '')
       .replace(/\s+(official\s+)?(music\s+)?(video|mv|m\/v|audio|lyrics?)\s*$/i, '')
       .trim();
  // "Artist - Song" style titles (YouTube): split them
  const m = t.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  let alt = null;
  if (m) alt = { artist: m[1].trim(), title: m[2].replace(/\s*[-–—].*$/, '').trim() };
  return { title: t, artist: a, alt };
}

function parseLrc(lrc) {
  const out = [];
  for (const line of String(lrc || '').split(/\r?\n/)) {
    const tags = [...line.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
    if (!tags.length) continue;
    const s = line.replace(/\[[^\]]*\]/g, '').trim();
    for (const g of tags) out.push({ t: Math.round((+g[1] * 60 + +g[2]) * 1000), s });
  }
  return out.sort((a, b) => a.t - b.t);
}

// JSON body, or null when LRCLIB answers 404 (unknown song). Anything else that goes wrong throws.
async function req(url) {
  const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), 8000);
  try {
    const r = await fetch(url, { signal: ctl.signal, headers: { 'User-Agent': 'Xs Dynamic Island (https://github.com/Son11-zzz/DynamicIslandMusic)' } });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error('LRCLIB HTTP ' + r.status);
    return await r.json();
  } finally { clearTimeout(to); }
}

const pick = (j) => j && (j.syncedLyrics || j.plainLyrics) ? { synced: parseLrc(j.syncedLyrics), plain: j.plainLyrics || '', instrumental: !!j.instrumental } : null;

async function lookup(title, artist, dur) {
  const base = 'https://lrclib.net/api/';
  let failed = null;
  if (title && artist) {
    const q = new URLSearchParams({ track_name: title, artist_name: artist });
    if (dur > 0) q.set('duration', String(Math.round(dur / 1000)));
    try {
      const r = pick(await req(base + 'get?' + q));
      if (r) return r;
    } catch (e) { failed = e; }            // the search below may still find it
  }
  const list = await req(base + 'search?' + new URLSearchParams({ q: [artist, title].filter(Boolean).join(' ') }));
  if (!Array.isArray(list) || !list.length) { if (failed) throw failed; return null; }
  const d = dur > 0 ? dur / 1000 : 0;
  const best = list.filter(x => x.syncedLyrics).sort((a, b) => Math.abs((a.duration || 0) - d) - Math.abs((b.duration || 0) - d))[0] || list[0];
  if (d && best.duration && Math.abs(best.duration - d) > 12) { if (failed) throw failed; return null; }   // likely a different song
  return pick(best);
}

async function get(m) {
  const key = (m.title || '') + '|' + (m.artist || '');
  if (cache.has(key)) return cache.get(key);
  const c = clean(m.title, m.artist);
  let r = null, failed = null;
  for (const v of [c, c.alt]) {
    if (r || !v) continue;
    try { r = await lookup(v.title, v.artist, m.dur); } catch (e) { failed = e; }
  }
  if (!r && failed) throw failed;                                            // unknown, not "no lyrics": never cache it
  if (cache.size > 60) cache.delete(cache.keys().next().value);
  cache.set(key, r);
  return r;
}

// get(), but keeps trying while the network is down and isCurrent() says the song is still playing.
async function getWithRetry(m, { isCurrent, onUnavailable = () => {}, sleep = wait }) {
  for (let i = 0; ; i++) {
    try { return await get(m); } catch {
      if (i === 0) onUnavailable();
      if (i >= RETRY_MS.length) return null;
      await sleep(RETRY_MS[i]);
      if (!isCurrent()) return null;
    }
  }
}

module.exports = { get, getWithRetry, _clean: clean, _parse: parseLrc };
