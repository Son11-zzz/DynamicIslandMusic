#!/usr/bin/env node
'use strict';
// lyrics.js against a fake fetch: a network failure must never be remembered as "this song has no lyrics".
const assert = require('assert');

const LRC = { syncedLyrics: '[00:01.50]Line one\n[00:03.00]Line two', plainLyrics: 'Line one\nLine two', duration: 200 };
const json = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const offline = () => { throw new TypeError('fetch failed'); };

let calls = 0, handler = offline;
global.fetch = async url => { calls++; return handler(String(url)); };
const respond = fn => { handler = fn; calls = 0; };

const lyrics = require('../lyrics');
let n = 0;
const song = (extra = {}) => ({ title: 'Song ' + (++n), artist: 'Artist', dur: 200000, ...extra });   // new title = empty cache

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log('PASS -', name);
}

(async () => {
  await test('Found lyrics are parsed and cached', async () => {
    const m = song();
    respond(() => json(LRC));
    const r = await lyrics.get(m);
    assert.deepStrictEqual(r.synced, [{ t: 1500, s: 'Line one' }, { t: 3000, s: 'Line two' }]);
    calls = 0;
    assert.strictEqual(await lyrics.get(m), r);
    assert.strictEqual(calls, 0, 'second lookup must come from the cache');
  });

  await test('Offline lookup rejects, then works once the network is back', async () => {
    const m = song();
    respond(offline);
    await assert.rejects(lyrics.get(m));
    respond(() => json(LRC));
    assert.strictEqual((await lyrics.get(m)).synced.length, 2);
  });

  await test('Server errors and non-JSON pages count as failures, not as "no lyrics"', async () => {
    const pages = [() => json({}, 503), () => json({}, 429), () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('<html>'); } })];
    for (const page of pages) {
      const m = song();
      respond(page);
      await assert.rejects(lyrics.get(m));
      respond(() => json(LRC));
      assert.ok(await lyrics.get(m));
    }
  });

  await test('A song LRCLIB really does not have is cached as null', async () => {
    const m = song();
    respond(url => url.includes('/get?') ? json({ code: 404 }, 404) : json([]));
    assert.strictEqual(await lyrics.get(m), null);
    calls = 0;
    assert.strictEqual(await lyrics.get(m), null);
    assert.strictEqual(calls, 0);
  });

  await test('Search still rescues a lookup whose exact match failed', async () => {
    respond(url => url.includes('/get?') ? offline() : json([LRC]));
    assert.strictEqual((await lyrics.get(song())).synced.length, 2);
  });

  await test('Retry keeps going until the network returns', async () => {
    const waits = []; let failures = 0;
    respond(offline);
    const r = await lyrics.getWithRetry(song(), {
      isCurrent: () => true,
      onUnavailable: () => { failures++; },
      sleep: async ms => { waits.push(ms); if (waits.length === 3) respond(() => json(LRC)); }
    });
    assert.strictEqual(r.synced.length, 2);
    assert.strictEqual(waits.length, 3);
    assert.ok(waits[0] < waits[1] && waits[1] < waits[2], 'delays must back off');
    assert.strictEqual(failures, 1, 'the UI is told once, not on every retry');
  });

  await test('Retry stops when the song changes', async () => {
    let current = true, afterChange = 0;
    respond(offline);
    const r = await lyrics.getWithRetry(song(), { isCurrent: () => current, sleep: async () => { current = false; calls = 0; } });
    afterChange = calls;
    assert.strictEqual(r, null);
    assert.strictEqual(afterChange, 0, 'no request may be sent for a song that is no longer playing');
  });

  await test('Retry gives up eventually', async () => {
    let waits = 0;
    respond(offline);
    assert.strictEqual(await lyrics.getWithRetry(song(), { isCurrent: () => true, sleep: async () => { waits++; } }), null);
    assert.ok(waits > 0 && waits <= 10);
  });

  console.log(`\nALL ${passed} TESTS PASSED.`);
})().catch(e => { console.error('FAIL -', e); process.exit(1); });
