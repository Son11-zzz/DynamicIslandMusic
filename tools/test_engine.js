#!/usr/bin/env node
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { ItachiController } = require('../itachi-engine');

const atlas = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'assets', 'atlas.json'), 'utf8'));

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log('PASS -', name);
}

// 1. Spamming skill keys never cuts committed action before cancelWindowFrame
test('Committed skill ignores spam before cancelWindowFrame', () => {
  const c = new ItachiController(atlas, { x: 100, bounds: { minX: 20, maxX: 400 } });
  c.queueAction('fire_breath');
  assert.strictEqual(c.state, 'fire_breath');
  // Spam cast_lightning & teleport every 20ms during startup/active
  for (let t = 0; t < 700; t += 20) {
    c.queueAction(t % 40 === 0 ? 'cast_lightning' : 'teleport');
    c.update(20, { moveDir: -1 }); // also try flipping direction mid-skill
    assert.strictEqual(c.facing, 1, 'Must NOT flip during committed action');
    if (c.frameIndex < 9) {
      assert.strictEqual(c.state, 'fire_breath', `Prematurely cut at f${c.frameIndex}`);
    }
  }
});

// 2. Buffered input pressed <=150ms before cancelWindow fires right at cancelWindow
test('150ms input buffer executes immediately at cancelWindow', () => {
  const c = new ItachiController(atlas, { x: 100, bounds: { minX: 20, maxX: 400 } });
  c.queueAction('cast_lightning'); // durations: 80+120+90+70+70+90 = 520ms until cancelWindowFrame=6
  c.update(440, {}); // 80ms before cancelWindow
  assert.strictEqual(c.state, 'cast_lightning');
  assert.strictEqual(c.inCancelWindow(), false);
  c.queueAction('fire_breath'); // buffered with 80ms remaining (< 150ms)
  assert.ok(c.buffer && c.buffer.action === 'fire_breath');
  c.update(90, {}); // crosses 520ms -> enters cancelWindow -> immediately launches fire_breath
  assert.strictEqual(c.state, 'fire_breath');
  assert.strictEqual(c.buffer, null);
});

// 3. Stale buffered input >150ms expires and does NOT run
test('Input buffer expires after 150ms', () => {
  const c = new ItachiController(atlas, { x: 100, bounds: { minX: 20, maxX: 400 } });
  c.queueAction('fire_breath');
  c.update(100, {});
  c.queueAction('teleport');
  c.update(160, {}); // > 150ms elapsed while still in startup/active
  assert.strictEqual(c.buffer, null);
});

// 4. Lag spike fires all skipped frame events in exact order, each exactly once
test('Lag spike fires skipped events in exact order exactly once', () => {
  const log = [];
  const c = new ItachiController(atlas, {
    x: 100,
    bounds: { minX: 20, maxX: 400 },
    onEvent: (ev, info) => log.push(`${info.frame}:${ev}`),
  });
  c.queueAction('fire_breath');
  // Big lag spike skipping f1..f9 (sum of f1..f8 = 890ms)
  c.update(920, {});
  assert.deepStrictEqual(log, [
    '6:spawnHitbox',
    '6:screenShakeSmall',
    '7:endHitbox',
    '7:spawnFireProjectile',
  ]);
  assert.strictEqual(c.projectiles.length, 1);
  // Advance further -> no duplicate events
  c.update(200, {});
  assert.strictEqual(log.length, 4);
});

// 5. Loop state switching waits for end of frame; walk <-> run preserves step phase
test('Loops switch only at frame end and walk<->run keeps step phase', () => {
  const c = new ItachiController(atlas, { x: 100, bounds: { minX: 20, maxX: 600 } });
  c.update(16, { moveDir: 1, run: false });
  // Still inside idle frame (200ms) -> must NOT snap mid-frame
  assert.strictEqual(c.state, 'idle');
  assert.strictEqual(c.pendingLoopState, 'walk');
  // Finish idle frame
  c.update(210, { moveDir: 1, run: false });
  assert.strictEqual(c.state, 'walk');
  // Advance into walk frame 2
  c.update(110, { moveDir: 1, run: false });
  c.update(110, { moveDir: 1, run: false });
  const prevFrame = c.frameIndex;
  // Request run mid-frame
  c.update(10, { moveDir: 1, run: true });
  assert.strictEqual(c.state, 'walk'); // waits for frame end
  c.update(120, { moveDir: 1, run: true });
  assert.strictEqual(c.state, 'run');
  const expected = Math.floor((((prevFrame + 1) % 6) / 6) * 6) % 6;
  assert.strictEqual(c.frameIndex, expected);
});

// 6. Acceleration/deceleration & playbackRate clamped 0.6..1.4
test('Smooth accel/decel and playbackRate clamped to 0.6..1.4', () => {
  const c = new ItachiController(atlas, { x: 100, bounds: { minX: 20, maxX: 600 } });
  c.update(16, { moveDir: 1, run: false });
  assert.ok(Math.abs(c.vx) > 0 && Math.abs(c.vx) < 85, 'Should accelerate smoothly, not snap to max');
  // Advance in 16ms steps until idle frame finishes and walk begins
  for (let i = 0; i < 14; i++) c.update(16, { moveDir: 1, run: false });
  assert.strictEqual(c.state, 'walk');
  assert.ok(c.playbackRate >= 0.6 && c.playbackRate <= 1.4);
  for (let i = 0; i < 40; i++) c.update(16, { moveDir: 1, run: false });
  assert.strictEqual(c.vx, 85);
  assert.strictEqual(c.playbackRate, 1.0);
  // Decel smoothly when released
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

// 8. Teleport events, invulnerability window, and wall clamping
test('Teleport events, invulnerability f4..f11, and wall clamp', () => {
  const events = [];
  const c = new ItachiController(atlas, {
    x: 220,
    bounds: { minX: 20, maxX: 260 },
    teleportDistance: 110,
    onEvent: (ev, info) => events.push(`${info.frame}:${ev}`),
  });
  c.queueAction('teleport');
  let sawInvuln = false;
  let invulnFrames = [];
  for (let i = 0; i < 160; i++) {
    if (c.state === 'teleport' && c.isInvulnerable()) {
      sawInvuln = true;
      if (!invulnFrames.includes(c.frameIndex)) invulnFrames.push(c.frameIndex);
    }
    c.update(10, {});
    if (c.state === 'idle') break;
  }
  assert.ok(sawInvuln);
  assert.deepStrictEqual(invulnFrames, [3, 4, 5, 6, 7, 8, 9, 10]); // f4..f11 inclusive
  assert.deepStrictEqual(events, [
    '5:hideShadow',
    '5:disableCollision',
    '7:teleportMove',
    '9:reappear',
    '12:enableCollision',
  ]);
  assert.strictEqual(c.x, 260, 'Teleport must clamp to maxX wall');
  assert.strictEqual(c.shadowVisible, true);
  assert.strictEqual(c.collisionEnabled, true);
});

// 9. Ambient idle_bat triggers between 6-10s, perches randomly 2-4s on shoulder, then flies away
test('Ambient idle_bat fires within 6-10s, perches 2-4s, and returns cleanly to idle', () => {
  const c = new ItachiController(atlas, {
    x: 100,
    bounds: { minX: 20, maxX: 400 },
    rng: () => 0.5, // 8000ms idle delay, 3000ms perch hold
  });
  c.update(7900, {});
  assert.strictEqual(c.state, 'idle');
  c.update(150, {});
  assert.strictEqual(c.state, 'idle_bat');

  const perchFrames = new Set();
  const takeoffFrames = new Set();
  let holdTicks = 0;
  let totalBatMs = 0;
  for (let i = 0; i < 120; i++) {
    c.update(50, {});
    if (c.state === 'idle_bat') {
      totalBatMs += 50;
      if (c.holdActive) {
        holdTicks++;
        perchFrames.add(c.frameIndex);
      } else if (c.frameIndex >= 5) {
        takeoffFrames.add(c.frameIndex);
      }
    } else if (i > 20) {
      break;
    }
  }
  assert.strictEqual(c.state, 'idle');
  assert.ok(holdTicks >= 55 && holdTicks <= 62, `Expected ~3000ms hold (~60 ticks), got ${holdTicks * 50}ms`);
  assert.deepStrictEqual([...perchFrames].sort(), [3, 4], 'Bat should gently alternate frames 3 and 4 while perched');
  assert.deepStrictEqual([...takeoffFrames].sort(), [5, 6, 7], 'Bat should play full takeoff frames 5, 6, 7 after perch');
  assert.ok(totalBatMs >= 3600, `Expected full bat sequence >= 3600ms, got ${totalBatMs}ms`);

  // Verify random bounds: rng=0 -> ~2000ms, rng=1 -> ~4000ms
  const cMin = new ItachiController(atlas, { x: 100, rng: () => 0 });
  cMin.queueAction('idle_bat');
  assert.strictEqual(Math.round(cMin.holdRemainingMs), 2000);
  const cMax = new ItachiController(atlas, { x: 100, rng: () => 1 });
  cMax.queueAction('idle_bat');
  assert.strictEqual(Math.round(cMax.holdRemainingMs), 4000);
});

console.log(`\nALL ${passed} TESTS PASSED.`);
