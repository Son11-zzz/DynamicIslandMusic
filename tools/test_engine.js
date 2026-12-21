#!/usr/bin/env node
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { ItachiController } = require('../itachi-engine');

const atlas = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'assets', 'atlas.json'), 'utf8'));
const mk = (opts = {}) => new ItachiController(atlas, Object.assign({ x: 100, bounds: { minX: 20, maxX: 400 } }, opts));

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log('PASS -', name);
}

// 0. Atlas content: the unified Itachi sheets
test('Atlas has the new unified animation set (same scale for every sheet)', () => {
  const frames = { idle: 1, walk: 8, run: 8, dash: 6, jump: 6, fall: 8, rest: 8, getup: 3, cast_lightning: 7, fire_breath: 10 };
  for (const [name, n] of Object.entries(frames)) {
    assert.ok(atlas.animations[name], `Missing animation ${name}`);
    assert.strictEqual(atlas.animations[name].frames.length, n, `${name} frame count`);
  }
  for (const gone of ['teleport', 'idle_bat', 'throw_shuriken']) {
    assert.strictEqual(atlas.animations[gone], undefined, `${gone} must be removed`);
  }
  const scales = new Set(Object.values(atlas.animations).map(a => a.sourceScale));
  assert.strictEqual(scales.size, 1, 'All sheets must share one source scale');
  assert.ok(atlas.fireProjectileCrop && atlas.fireProjectileOffset);
  assert.deepStrictEqual(atlas.animations.fall.sequence, [0, 1, 2, 3, 4, 5]);
  assert.strictEqual(atlas.animations.fall.loopFrom, 2);
  assert.deepStrictEqual(atlas.animations.cast_lightning.hold, { frame: 2, minMs: 1000, maxMs: 2000 });
});

// 1. Spamming skill keys never cuts committed action before cancelWindowFrame
test('Committed skill ignores spam before cancelWindowFrame', () => {
  const c = mk();
  c.queueAction('fire_breath');
  assert.strictEqual(c.state, 'fire_breath');
  for (let t = 0; t < 700; t += 20) {
    c.queueAction(t % 40 === 0 ? 'cast_lightning' : 'dash');
    c.update(20, { moveDir: -1 }); // also try flipping direction mid-skill
    assert.strictEqual(c.facing, 1, 'Must NOT flip during committed action');
    if (c.frameIndex < 9) {
      assert.strictEqual(c.state, 'fire_breath', `Prematurely cut at f${c.frameIndex}`);
    }
  }
});

// 2. Buffered input pressed <=150ms before cancelWindow fires right at cancelWindow
test('150ms input buffer executes immediately at cancelWindow', () => {
  const c = mk({ rng: () => 0 }); // lightning charge hold = 1000ms
  c.queueAction('cast_lightning'); // 100+130 + 1000 hold + 320+110+130 = 1790ms until cancelWindowFrame=6
  c.update(1700, {});
  assert.strictEqual(c.state, 'cast_lightning');
  assert.strictEqual(c.inCancelWindow(), false);
  c.queueAction('fire_breath'); // buffered with 90ms remaining (< 150ms)
  assert.ok(c.buffer && c.buffer.action === 'fire_breath');
  c.update(120, {});
  assert.strictEqual(c.state, 'fire_breath');
  assert.strictEqual(c.buffer, null);
});

// 3. Stale buffered input >150ms expires and does NOT run
test('Input buffer expires after 150ms', () => {
  const c = mk();
  c.queueAction('fire_breath');
  c.update(100, {});
  c.queueAction('dash');
  c.update(160, {});
  assert.strictEqual(c.buffer, null);
});

// 4. Lag spike fires all skipped frame events in exact order, each exactly once
test('Lag spike fires skipped events in exact order exactly once', () => {
  const log = [];
  const c = mk({ onEvent: (ev, info) => log.push(`${info.frame}:${ev}`) });
  c.queueAction('fire_breath');
  c.update(920, {}); // skips f1..f8
  assert.deepStrictEqual(log, ['6:spawnHitbox', '6:screenShakeSmall', '7:endHitbox', '7:spawnFireProjectile']);
  assert.strictEqual(c.projectiles.length, 1);
  c.update(100, {});
  assert.strictEqual(log.length, 4);
});

// 5. Loop state switching waits for end of frame; walk <-> run preserves step phase
test('Loops switch only at frame end and walk<->run keeps step phase', () => {
  const c = new ItachiController(atlas, { x: 100, bounds: { minX: 20, maxX: 600 } });
  c.update(16, { moveDir: 1, run: false });
  assert.strictEqual(c.state, 'idle'); // idle frame (200ms) not finished -> no snap
  assert.strictEqual(c.pendingLoopState, 'walk');
  c.update(210, { moveDir: 1, run: false });
  assert.strictEqual(c.state, 'walk');
  c.update(110, { moveDir: 1, run: false });
  c.update(10, { moveDir: 1, run: true });
  assert.strictEqual(c.state, 'walk'); // waits for frame end
  let prev = c.frameIndex;
  for (let i = 0; i < 100 && c.state === 'walk'; i++) {
    prev = c.frameIndex;
    c.update(10, { moveDir: 1, run: true });
  }
  assert.strictEqual(c.state, 'run');
  const len = atlas.animations.walk.frames.length;
  assert.strictEqual(c.frameIndex, Math.floor((((prev + 1) % len) / len) * atlas.animations.run.frames.length) % atlas.animations.run.frames.length);
});

// 6. Acceleration/deceleration & playbackRate clamped 0.6..1.4
test('Smooth accel/decel and playbackRate clamped to 0.6..1.4', () => {
  const c = new ItachiController(atlas, { x: 100, bounds: { minX: 20, maxX: 600 } });
  c.update(16, { moveDir: 1, run: false });
  assert.ok(Math.abs(c.vx) > 0 && Math.abs(c.vx) < 85, 'Should accelerate smoothly, not snap to max');
  for (let i = 0; i < 14; i++) c.update(16, { moveDir: 1, run: false });
  assert.strictEqual(c.state, 'walk');
  assert.ok(c.playbackRate >= 0.6 && c.playbackRate <= 1.4);
  for (let i = 0; i < 40; i++) c.update(16, { moveDir: 1, run: false });
  assert.strictEqual(c.vx, 85);
  assert.strictEqual(c.playbackRate, 1.0);
  c.update(16, { moveDir: 0 });
  assert.ok(c.vx > 0 && c.vx < 85);
});

// 7. Physics-driven jump phases: crouch -> takeoff -> rise -> apex -> fall -> land -> idle
test('Physics jump follows crouch->takeoff->rise->apex->fall->land->idle', () => {
  const c = new ItachiController(atlas, { x: 100, groundY: 100, y: 100, bounds: { minX: 20, maxX: 600 } });
  const phases = new Set();
  c.queueAction('jump');
  for (let i = 0; i < 120; i++) {
    c.update(16, { moveDir: 0 });
    phases.add(c.jumpPhase || c.state);
    if (c.state === 'idle' && i > 10) break;
  }
  for (const p of ['crouch', 'takeoff', 'rise', 'apex', 'fall', 'land', 'idle']) {
    assert.ok(phases.has(p), `Missing jump phase: ${p} (seen: ${[...phases]})`);
  }
  assert.strictEqual(c.y, 100);
  assert.strictEqual(c.onGround, true);
});

// 8. Lightning: holds frame 3 (index 2) for 1-2 s, then the ball grows (index 3) and the bolt is thrown
test('cast_lightning holds the charge pose 1-2s, then ball grows and hitbox spawns', () => {
  for (const [rng, expectMs] of [[() => 0, 1000], [() => 0.5, 1500], [() => 1, 2000]]) {
    const events = [];
    const c = mk({ rng, onEvent: (ev, info) => events.push({ ev, frame: info.frame, t: c.nowMs }) });
    c.queueAction('cast_lightning');
    let heldMs = 0;
    let hitboxDuringHold = false;
    let sawBall = false;
    for (let i = 0; i < 400 && c.state === 'cast_lightning'; i++) {
      c.update(20, {});
      if (c.frameIndex === 2) {
        heldMs += 20;
        assert.strictEqual(c.getRenderSnapshot().holding, true);
        if (c.activeHitbox) hitboxDuringHold = true;
      }
      if (c.frameIndex === 3) sawBall = true;
    }
    assert.ok(Math.abs(heldMs - expectMs) <= 150, `held ${heldMs}ms, expected ~${expectMs}ms`);
    assert.strictEqual(hitboxDuringHold, false, 'No hitbox while charging');
    assert.ok(sawBall, 'Ball-grow frame (index 3) must play after the hold');
    assert.deepStrictEqual(events.map(e => `${e.frame}:${e.ev}`), ['4:spawnHitbox', '5:endHitbox']);
    assert.ok(events[0].t - expectMs > 0, 'Hitbox must come after the hold');
    assert.strictEqual(c.state, 'idle');
  }
  // fire_breath has no hold
  assert.ok(!atlas.animations.fire_breath.hold);
});

// 9. Dash: burst of speed at frame 2, decays, clamped by walls, returns to idle
test('dash fires dashBurst, travels forward, decays, clamps to wall', () => {
  const events = [];
  const c = mk({ x: 100, onEvent: (ev, info) => events.push(`${info.frame}:${ev}`) });
  c.queueAction('dash');
  assert.strictEqual(c.state, 'dash');
  let peak = 0;
  for (let i = 0; i < 100 && c.state === 'dash'; i++) {
    c.update(16, {});
    peak = Math.max(peak, Math.abs(c.vx));
  }
  assert.deepStrictEqual(events, ['1:dashBurst']);
  assert.ok(peak > c.cfg.dashSpeed * 0.8, `peak ${peak}`);
  assert.ok(c.x > 100 + 20, `Dash should travel forward, x=${c.x}`);
  assert.strictEqual(c.state, 'idle');

  const w = mk({ x: 380, bounds: { minX: 20, maxX: 400 } });
  w.queueAction('dash');
  for (let i = 0; i < 100 && w.state === 'dash'; i++) w.update(16, {});
  assert.ok(w.x <= 400, 'Dash must clamp to the wall');
});

// 10. Rest: sit down once, loop the seated frames, stand up again when rest is no longer wanted
test('rest sits down, loops seated frames only, then getup -> idle', () => {
  const c = mk();
  const seen = [];
  for (let i = 0; i < 60; i++) c.update(16, { rest: true });
  assert.strictEqual(c.state, 'rest');
  // after the intro, only the seated loop frames (index >= 3) must appear
  for (let i = 0; i < 400; i++) {
    c.update(16, { rest: true });
    seen.push(c.frameIndex);
  }
  assert.strictEqual(c.state, 'rest');
  assert.ok(seen.every(f => f >= 3), `Seated loop must not replay the sit-down intro: ${[...new Set(seen)]}`);
  assert.ok(new Set(seen).size >= 4, 'Seated loop should breathe/blink through several frames');
  // music starts -> rest no longer wanted -> stand up immediately
  c.update(16, { rest: false });
  assert.strictEqual(c.state, 'getup');
  assert.strictEqual(c.isCommitted(), true);
  for (let i = 0; i < 60 && c.state === 'getup'; i++) c.update(16, { rest: false });
  assert.strictEqual(c.state, 'idle');
});

console.log(`\nALL ${passed} TESTS PASSED.`);
