// UMD module: works in Node/Electron main (require) and browser/renderer (<script>).
// Implements:
//  - Phase 2: Nearest-neighbor, strict integer-scaled Canvas renderer with anchor snapping.
//  - Phase 3: Committed action state machine (startup -> active -> recovery), cancelWindow,
//             150 ms input buffer, exact-once lag-spike-safe events, frame-boundary loop switches.
//  - Phase 4: Velocity accel/decel, playbackRate matched to velocity (0.6-1.4),
//             physics-driven jump (crouch -> takeoff -> rise -> apex -> fall -> land).
//  - Phase 5: Hitboxes, screen shake, detached fire projectile, dash, rest/getup.
//  - Skills may declare atlas "hold": { frame, minMs, maxMs } (e.g. cast_lightning charges on frame 2 for 1-2 s).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.ItachiEngine = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DEFAULTS = {
    inputBufferMs: 150,
    walkSpeed: 85,
    runSpeed: 165,
    accel: 720,
    decel: 880,
    airAccel: 460,
    gravity: 940,
    jumpVy: -315,
    crouchWindupMs: 80,
    takeoffMinMs: 65,
    landRecoveryMs: 100,
    apexVy: 55,
    dashSpeed: 230,
    dashDecel: 520,
    fireProjSpeed: 185,
    fireProjLifeMs: 420,
    fireProjOffsetX: 38,
    fireProjOffsetY: 26,
    screenShakeMs: 160,
  };

  // Cropped region inside fire_breath frame 8 (index 7) cell isolating the detached fireball
  const FIRE_PROJECTILE_CROP = { x: 40, y: 12, w: 48, h: 32 };

  // First active frame index for committed skills (startup -> active -> recovery)
  const ACTIVE_START_FRAME = {
    cast_lightning: 4, // f5 spawnHitbox
    fire_breath: 6,    // f7 spawnHitbox
    dash: 1,           // f2 dashBurst
  };

  const LOOP_STATES = new Set(['idle', 'walk', 'run', 'rest', 'fall']);
  const FLIPPABLE_STATES = new Set(['idle', 'walk', 'run', 'rest', 'fall']);
  const SKILL_STATES = new Set(['cast_lightning', 'fire_breath', 'dash']);
  const VALID_ACTIONS = new Set(['cast_lightning', 'fire_breath', 'dash', 'jump', 'rest']);

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const approach = (cur, target, maxDelta) => {
    if (cur < target) return Math.min(target, cur + maxDelta);
    if (cur > target) return Math.max(target, cur - maxDelta);
    return target;
  };

  class ItachiController {
    constructor(atlas, opts = {}) {
      this.atlas = atlas;
      this.cfg = Object.assign({}, DEFAULTS, opts);
      this.rng = opts.rng || Math.random;
      this.onEvent = typeof opts.onEvent === 'function' ? opts.onEvent : null;

      this.state = 'idle';
      this.frameIndex = 0;
      this.frameElapsed = 0;
      this.facing = opts.facing === -1 ? -1 : 1;

      this.x = opts.x != null ? opts.x : 120;
      this.groundY = opts.groundY != null ? opts.groundY : 0;
      this.y = opts.y != null ? opts.y : this.groundY;
      this.vx = 0;
      this.vy = 0;
      this.onGround = this.y >= this.groundY;
      this.bounds = opts.bounds ? { minX: opts.bounds.minX, maxX: opts.bounds.maxX } : { minX: 20, maxX: 680 };

      this.playbackRate = 1.0;
      this.shadowVisible = true;
      this.collisionEnabled = true;
      this.activeHitbox = null;
      this.shakeMs = 0;
      this.projectiles = [];

      this.buffer = null; // { action, time }
      this.pendingLoopState = null;
      this.jumpPhase = null; // null | 'crouch' | 'takeoff' | 'rise' | 'apex' | 'fall' | 'land'
      this.jumpPhaseTimer = 0;
      this.holdActive = false;
      this.holdRemainingMs = 0;
      this.seqIndex = 0;

      this.nowMs = 0;
    }

    getAnim(name = this.state) {
      return this.atlas.animations[name];
    }

    getPhase() {
      const ad = this.getAnim();
      if (!ad || !ad.committed) return 'loop';
      if (ad.cancelWindowFrame !== null && this.frameIndex >= ad.cancelWindowFrame) return 'recovery';
      const activeStart = ACTIVE_START_FRAME[this.state] != null ? ACTIVE_START_FRAME[this.state] : 0;
      if (this.frameIndex >= activeStart) return 'active';
      return 'startup';
    }

    isCommitted() {
      const ad = this.getAnim();
      if (ad && ad.committed) return true;
      if (this.state === 'jump' && (this.jumpPhase === 'crouch' || this.jumpPhase === 'land')) return true;
      if (this.state === 'getup') return true;
      return false;
    }

    inCancelWindow() {
      const ad = this.getAnim();
      return !!(ad && ad.committed && ad.cancelWindowFrame !== null && this.frameIndex >= ad.cancelWindowFrame);
    }

    isInvulnerable() {
      const ad = this.getAnim();
      if (!ad || !ad.invulnerableFrames) return false;
      return this.frameIndex >= ad.invulnerableFrames[0] && this.frameIndex <= ad.invulnerableFrames[1];
    }

    getBufferRemainingMs() {
      if (!this.buffer) return 0;
      const rem = this.cfg.inputBufferMs - (this.nowMs - this.buffer.time);
      return rem > 0 ? rem : 0;
    }

    setBounds(minX, maxX) {
      this.bounds.minX = minX;
      this.bounds.maxX = Math.max(minX, maxX);
    }

    queueAction(action) {
      if (!VALID_ACTIONS.has(action)) return false;
      // Record in 150ms input buffer
      this.buffer = { action, time: this.nowMs };
      // If not committed OR already inside cancelWindow, try to execute immediately
      if (!this.isCommitted() || this.inCancelWindow()) {
        if (this._canStartAction(action)) {
          this.buffer = null;
          this._startAction(action, []);
          return true;
        }
      }
      return false;
    }

    _canStartAction(action) {
      if (action === 'jump') return this.onGround && this.state !== 'jump';
      if (SKILL_STATES.has(action)) return this.onGround;
      if (action === 'rest') return this.onGround && !this.isCommitted();
      return true;
    }

    _setState(next, startFrame = 0, eventsOut = null) {
      this.state = next;
      this.frameIndex = startFrame;
      this.frameElapsed = 0;
      this.pendingLoopState = null;
      this.playbackRate = 1.0;
      this.holdActive = false;
      this.holdRemainingMs = 0;
      const nextAd = this.atlas.animations[next];
      if (nextAd && Array.isArray(nextAd.sequence) && nextAd.sequence.length) {
        this.seqIndex = startFrame % nextAd.sequence.length;
        this.frameIndex = nextAd.sequence[this.seqIndex];
      } else {
        this.seqIndex = 0;
        this.frameIndex = startFrame;
      }

      if (next !== 'jump') {
        this.jumpPhase = null;
        this.jumpPhaseTimer = 0;
      }
      if (!SKILL_STATES.has(next)) {
        this.activeHitbox = null;
        this.shadowVisible = true;
        this.collisionEnabled = true;
      }
      if (eventsOut) {
        this._enterFrame(this.frameIndex, eventsOut);
      }
    }

    _startAction(action, eventsOut) {
      // Clean up any leftover state from a cancelled skill recovery
      this.activeHitbox = null;
      this.shadowVisible = true;
      this.collisionEnabled = true;

      if (action === 'jump') {
        this.state = 'jump';
        this.frameIndex = 0;
        this.frameElapsed = 0;
        this.pendingLoopState = null;
        this.jumpPhase = 'crouch';
        this.jumpPhaseTimer = this.cfg.crouchWindupMs;
        this.playbackRate = 1.0;
        return;
      }
      this._setState(action, 0, eventsOut);
    }

    _consumeBufferIfReady(eventsOut) {
      if (!this.buffer) return false;
      if (this.nowMs - this.buffer.time > this.cfg.inputBufferMs) {
        this.buffer = null;
        return false;
      }
      const action = this.buffer.action;
      if (this._canStartAction(action)) {
        this.buffer = null;
        this._startAction(action, eventsOut);
        return true;
      }
      return false;
    }

    _enterFrame(fi, eventsOut) {
      const ad = this.getAnim();
      if (ad && ad.hold && fi === ad.hold.frame) {
        // Charge pose: freeze on this frame for a random min..max time before the skill continues
        this.holdActive = true;
        this.holdRemainingMs = ad.hold.minMs + this.rng() * (ad.hold.maxMs - ad.hold.minMs);
      }
      if (!ad || !ad.events) return;
      const list = ad.events[String(fi)];
      if (!list || !list.length) return;
      for (let i = 0; i < list.length; i++) {
        const ev = list[i];
        this._handleEvent(ev, fi);
        if (eventsOut) eventsOut.push({ state: this.state, frame: fi, event: ev });
        if (this.onEvent) this.onEvent(ev, { state: this.state, frame: fi, controller: this });
      }
    }

    _handleEvent(ev) {
      switch (ev) {
        case 'spawnHitbox': {
          const isFire = this.state === 'fire_breath';
          const w = isFire ? 64 : 58;
          const h = isFire ? 34 : 28;
          const hx = this.facing >= 0 ? this.x + 8 : this.x - 8 - w;
          this.activeHitbox = { x: hx, y: this.y - h - 6, w, h, kind: isFire ? 'fire' : 'lightning' };
          break;
        }
        case 'endHitbox':
          this.activeHitbox = null;
          break;
        case 'screenShakeSmall':
          this.shakeMs = this.cfg.screenShakeMs;
          break;
        case 'spawnFireProjectile': {
          const off = this.atlas.fireProjectileOffset;
          const ox = off ? off.x : this.cfg.fireProjOffsetX;
          const oy = off ? -off.y : this.cfg.fireProjOffsetY;
          this.projectiles.push({
            x: this.x + this.facing * ox,
            y: this.y - oy,
            vx: this.facing * this.cfg.fireProjSpeed,
            facing: this.facing,
            age: 0,
            life: this.cfg.fireProjLifeMs,
          });
          break;
        }
        case 'dashBurst':
          this.vx = this.facing * this.cfg.dashSpeed;
          break;
        default:
          break;
      }
    }

    _exitToLocomotion(input, eventsOut) {
      const moveDir = input.moveDir || 0;
      if (moveDir !== 0 && FLIPPABLE_STATES.has('idle')) {
        this.facing = moveDir > 0 ? 1 : -1;
      }
      if (input.rest && moveDir === 0) {
        this._setState('rest', 0, eventsOut);
      } else if (moveDir !== 0 && input.run) {
        this._setState('run', 0, eventsOut);
      } else if (moveDir !== 0) {
        this._setState('walk', 0, eventsOut);
      } else {
        this._setState('idle', 0, eventsOut);
      }
    }

    update(dtMs, input = {}) {
      const dt = Math.max(0, Number(dtMs) || 0);
      const dtSec = dt / 1000;
      const moveDir = input.moveDir ? (input.moveDir > 0 ? 1 : -1) : 0;
      const eventsOut = [];

      this.nowMs += dt;

      // Expire stale input buffer
      if (this.buffer && this.nowMs - this.buffer.time > this.cfg.inputBufferMs) {
        this.buffer = null;
      }

      // Decay screen shake
      if (this.shakeMs > 0) this.shakeMs = Math.max(0, this.shakeMs - dt);

      // Update detached projectiles
      for (let i = this.projectiles.length - 1; i >= 0; i--) {
        const p = this.projectiles[i];
        p.x += p.vx * dtSec;
        p.age += dt;
        if (p.age >= p.life) this.projectiles.splice(i, 1);
      }

      // Horizontal flip only allowed on idle/walk/run/rest
      if (moveDir !== 0 && FLIPPABLE_STATES.has(this.state)) {
        this.facing = moveDir;
      }

      // 1) Committed skills: startup -> active -> recovery (cancelWindow)
      if (SKILL_STATES.has(this.state)) {
        this.vx = approach(this.vx, 0, (this.state === 'dash' ? this.cfg.dashDecel : this.cfg.decel) * dtSec);
        this.x = clamp(this.x + this.vx * dtSec, this.bounds.minX, this.bounds.maxX);

        // If already in cancelWindow, consume buffer immediately
        if (this.inCancelWindow() && this._consumeBufferIfReady(eventsOut)) {
          return eventsOut;
        }

        const ad = this.getAnim();
        if (this.holdActive) {
          this.holdRemainingMs -= dt;
          if (this.holdRemainingMs > 0) return eventsOut; // still charging
          // release: leftover time carries into the next frame
          this.frameElapsed = ad.frames[this.frameIndex].duration - this.holdRemainingMs;
          this.holdActive = false;
          this.holdRemainingMs = 0;
        } else {
          this.frameElapsed += dt;
        }
        let safety = 0;
        while (safety++ < 64) {
          const curDur = ad.frames[this.frameIndex].duration;
          if (this.frameElapsed < curDur) break;
          this.frameElapsed -= curDur;

          if (this.frameIndex + 1 < ad.frames.length) {
            this.frameIndex++;
            this._enterFrame(this.frameIndex, eventsOut);
            if (this.holdActive) {
              // Entered the charge pose: spend the leftover time of this tick on the hold itself
              this.holdRemainingMs -= this.frameElapsed;
              if (this.holdRemainingMs > 0) { this.frameElapsed = 0; break; }
              this.frameElapsed = ad.frames[this.frameIndex].duration - this.holdRemainingMs;
              this.holdActive = false;
              this.holdRemainingMs = 0;
            }
            // If entering cancelWindow opens up a valid buffered action, fire it right away
            if (this.inCancelWindow() && this._consumeBufferIfReady(eventsOut)) {
              return eventsOut;
            }
          } else {
            // Action finished completely
            this.activeHitbox = null;
            this.shadowVisible = true;
            this.collisionEnabled = true;
            if (!this._consumeBufferIfReady(eventsOut)) {
              this._exitToLocomotion(input, eventsOut);
            }
            break;
          }
        }
        return eventsOut;
      }

      // 2) Physics-driven jump
      if (this.state === 'jump') {
        const targetAirVx = moveDir * (input.run ? this.cfg.runSpeed : this.cfg.walkSpeed);
        if (this.jumpPhase === 'crouch') {
          this.vx = approach(this.vx, 0, this.cfg.decel * dtSec);
          this.frameIndex = 0;
          this.jumpPhaseTimer -= dt;
          if (this.jumpPhaseTimer <= 0) {
            this.vy = this.cfg.jumpVy;
            this.onGround = false;
            this.jumpPhase = 'takeoff';
            this.frameIndex = 1;
            this.jumpPhaseTimer = this.cfg.takeoffMinMs;
          }
          return eventsOut;
        }
        if (this.jumpPhase === 'land') {
          this.vx = approach(this.vx, 0, this.cfg.decel * dtSec);
          this.frameIndex = 5;
          this.jumpPhaseTimer -= dt;
          if (this.jumpPhaseTimer <= 0) {
            if (!this._consumeBufferIfReady(eventsOut)) {
              this._exitToLocomotion(input, eventsOut);
            }
          }
          return eventsOut;
        }
        // Airborne physics: takeoff -> rise -> apex -> fall
        if (moveDir !== 0) {
          this.vx = approach(this.vx, targetAirVx, this.cfg.airAccel * dtSec);
        }
        this.vy += this.cfg.gravity * dtSec;
        this.x = clamp(this.x + this.vx * dtSec, this.bounds.minX, this.bounds.maxX);
        this.y += this.vy * dtSec;

        if (this.jumpPhase === 'takeoff') {
          this.jumpPhaseTimer -= dt;
          this.frameIndex = 1;
          if (this.jumpPhaseTimer <= 0 && this.vy < 0) {
            this.jumpPhase = 'rise';
          } else if (this.vy >= 0) {
            this.jumpPhase = 'apex';
          }
        }
        if (this.jumpPhase !== 'takeoff') {
          if (this.vy < -this.cfg.apexVy) {
            this.jumpPhase = 'rise';
            this.frameIndex = 2;
          } else if (Math.abs(this.vy) <= this.cfg.apexVy) {
            this.jumpPhase = 'apex';
            this.frameIndex = 3;
          } else {
            this.jumpPhase = 'fall';
            this.frameIndex = 4;
          }
        }

        if (this.y >= this.groundY) {
          this.y = this.groundY;
          this.vy = 0;
          this.onGround = true;
          this.jumpPhase = 'land';
          this.frameIndex = 5;
          this.jumpPhaseTimer = this.cfg.landRecoveryMs;
        }
        return eventsOut;
      }

      // 3) Grounded idle / walk / run / rest / getup
      if (this._consumeBufferIfReady(eventsOut)) {
        return eventsOut;
      }

      const staysPut = input.rest || moveDir === 0 || this.state === 'getup' || this.state === 'rest';
      const targetSpeed = staysPut
        ? 0
        : moveDir * (input.run ? this.cfg.runSpeed : this.cfg.walkSpeed);
      const rate = Math.abs(targetSpeed) > Math.abs(this.vx) ? this.cfg.accel : this.cfg.decel;
      this.vx = approach(this.vx, targetSpeed, rate * dtSec);
      this.x = clamp(this.x + this.vx * dtSec, this.bounds.minX, this.bounds.maxX);

      // Desired grounded loop state
      let desired = 'idle';
      if (input.rest && moveDir === 0 && Math.abs(this.vx) < 8) {
        desired = 'rest';
      } else if (moveDir !== 0 && input.run) {
        desired = 'run';
      } else if (Math.abs(this.vx) > this.cfg.walkSpeed * 1.15) {
        desired = 'run';
      } else if (moveDir !== 0 || Math.abs(this.vx) > 6) {
        desired = 'walk';
      }

      // Scale walk/run playbackRate to actual velocity (prevents foot sliding)
      if (this.state === 'walk') {
        this.playbackRate = clamp(Math.abs(this.vx) / Math.max(1, this.cfg.walkSpeed), 0.6, 1.4);
      } else if (this.state === 'run') {
        this.playbackRate = clamp(Math.abs(this.vx) / Math.max(1, this.cfg.runSpeed), 0.6, 1.4);
      } else {
        this.playbackRate = 1.0;
      }

      // Stand up from the seated pose as soon as rest is no longer wanted (e.g. music starts)
      if (this.state === 'rest' && desired !== 'rest') {
        this.pendingLoopState = null;
        this._setState('getup', 0, eventsOut);
        return eventsOut;
      }

      // Schedule loop state transition strictly at frame boundary
      if (desired !== this.state && this.state !== 'getup') {
        this.pendingLoopState = desired;
      } else if (desired === this.state) {
        this.pendingLoopState = null;
      }

      const ad = this.getAnim();
      this.frameElapsed += dt * this.playbackRate;
      let safety = 0;
      while (safety++ < 64) {
        const curDur = ad.frames[this.frameIndex].duration;
        if (this.frameElapsed < curDur) break;
        this.frameElapsed -= curDur;

        if (this.state === 'getup') {
          if (this.frameIndex + 1 < ad.frames.length) {
            this.frameIndex++;
            this._enterFrame(this.frameIndex, eventsOut);
          } else {
            this._setState(desired, 0, eventsOut);
            break;
          }
        } else if (this.pendingLoopState && this.pendingLoopState !== this.state) {
          const oldState = this.state;
          const oldLen = ad.frames.length;
          const nextState = this.pendingLoopState;
          const nextAd = this.getAnim(nextState);
          const nextLen = nextAd.frames.length;
          let mappedFrame = 0;
          if ((oldState === 'walk' && nextState === 'run') || (oldState === 'run' && nextState === 'walk')) {
            // Preserve step phase proportionally on walk <-> run transition
            mappedFrame = Math.floor((((this.frameIndex + 1) % oldLen) / oldLen) * nextLen) % nextLen;
          }
          this._setState(nextState, mappedFrame, eventsOut);
          break;
        } else {
          if (Array.isArray(ad.sequence) && ad.sequence.length) {
            this.seqIndex++;
            if (this.seqIndex >= ad.sequence.length) this.seqIndex = ad.loopFrom || 0;
            this.frameIndex = ad.sequence[this.seqIndex];
          } else {
            this.frameIndex = (this.frameIndex + 1) % ad.frames.length;
          }
          this._enterFrame(this.frameIndex, eventsOut);
        }
      }

      return eventsOut;
    }

    getRenderSnapshot() {
      return {
        anim: this.state,
        frame: this.frameIndex,
        facing: this.facing,
        x: this.x,
        y: this.y,
        vx: this.vx,
        vy: this.vy,
        phase: this.getPhase(),
        playbackRate: +this.playbackRate.toFixed(2),
        shadowVisible: this.shadowVisible,
        collisionEnabled: this.collisionEnabled,
        invulnerable: this.isInvulnerable(),
        inCancelWindow: this.inCancelWindow(),
        holding: this.holdActive,
      };
    }
  }

  /**
   * Pixel-perfect nearest-neighbor Canvas renderer.
   * Supports resolution-independent high-detail atlases via logicalStandingHeight/nativeStandingHeight.
   * When opts.exactScale is true (Electron HiDPI canvas), scales smoothly without abrupt 2x jumps.
   * Otherwise uses strict integer scaling relative to logical world units.
   */
  function drawItachiCanvas(ctx, atlas, atlasImg, state, screenX, screenY, scale, opts = {}) {
    if (!ctx || !atlas || !atlasImg || !atlasImg.complete) return;
    const ad = atlas.animations[state.anim];
    if (!ad) return;
    const fi = clamp(state.frame || 0, 0, ad.frames.length - 1);
    const fr = ad.frames[fi];
    const detailRatio = (atlas.logicalStandingHeight || 44) / (atlas.nativeStandingHeight || 44);
    const logicalScale = opts.exactScale ? Math.max(0.25, Number(scale) || 1) : Math.max(1, Math.round(scale || 1));
    const effScale = logicalScale * detailRatio;
    const ax = Math.round(screenX + (opts.shakeX || 0));
    const ay = Math.round(screenY + (opts.shakeY || 0));
    const facing = state.facing === -1 ? -1 : 1;

    const dx = Math.round(-ad.anchor.x * effScale);
    const dy = Math.round(-ad.anchor.y * effScale);
    const dw = Math.max(1, Math.round(fr.w * effScale));
    const dh = Math.max(1, Math.round(fr.h * effScale));

    ctx.save();
    ctx.imageSmoothingEnabled = false;

    // Optional ground shadow (sized in logical units)
    if (opts.drawShadow && state.shadowVisible !== false) {
      const shW = 20 * logicalScale;
      const shH = Math.max(2, Math.round(3 * logicalScale));
      const airOffset = opts.groundScreenY != null ? Math.max(0, opts.groundScreenY - ay) : 0;
      const shrink = clamp(1 - airOffset / (90 * logicalScale), 0.45, 1);
      const w = Math.round(shW * shrink);
      const sy = Math.round(opts.groundScreenY != null ? opts.groundScreenY : ay);
      ctx.fillStyle = 'rgba(0,0,0,0.34)';
      ctx.fillRect(Math.round(ax - w / 2), Math.round(sy - shH / 2), w, shH);
    }

    // Optional onion skin (previous 1 frame)
    if (opts.onionSkin && fi > 0) {
      const pfr = ad.frames[fi - 1];
      ctx.save();
      ctx.globalAlpha = 0.25;
      if (facing === -1) {
        ctx.translate(ax, ay);
        ctx.scale(-1, 1);
        ctx.drawImage(atlasImg, pfr.x, pfr.y, pfr.w, pfr.h, dx, dy, Math.max(1, Math.round(pfr.w * effScale)), Math.max(1, Math.round(pfr.h * effScale)));
      } else {
        ctx.drawImage(atlasImg, pfr.x, pfr.y, pfr.w, pfr.h, ax + dx, ay + dy, Math.max(1, Math.round(pfr.w * effScale)), Math.max(1, Math.round(pfr.h * effScale)));
      }
      ctx.restore();
    }

    // Current frame — crisp nearest-neighbor, NO blending/crossfade
    if (facing === -1) {
      ctx.translate(ax, ay);
      ctx.scale(-1, 1);
      ctx.drawImage(atlasImg, fr.x, fr.y, fr.w, fr.h, dx, dy, dw, dh);
    } else {
      ctx.drawImage(atlasImg, fr.x, fr.y, fr.w, fr.h, ax + dx, ay + dy, dw, dh);
    }

    ctx.restore();

    // Charge pose: the artwork is a single still, so crackle it with animated pixel arcs + a pulsing core
    const lc = atlas.lightningCharge;
    if (lc && state.anim === 'cast_lightning' && state.frame === lc.frame) {
      drawLightningCharge(ctx, lc, ax, ay, effScale, facing, opts.time != null ? opts.time : Date.now(), (atlas.nativeStandingHeight || 88) / 88);
    }
  }

  // Deterministic PRNG so arcs only re-roll ~16 times per second (pixel-art flicker, not noise)
  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function drawLightningCharge(ctx, lc, ax, ay, effScale, facing, timeMs, detail) {
    const unit = effScale * (detail || 1);                   // size of a 88px-era pixel, independent of atlas resolution
    const px = Math.max(1, Math.round(unit));
    const cx = Math.round(ax + lc.x * effScale * facing);
    const cy = Math.round(ay + lc.y * effScale);
    const tick = Math.floor(timeMs / 60);
    const rnd = mulberry32(tick * 7919 + 13);
    const pulse = 0.5 + 0.5 * Math.sin(timeMs / 110);
    const rect = (x, y, w, h, c) => { ctx.fillStyle = c; ctx.fillRect(x, y, w, h); };
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    // pulsing glow rings (square pixels)
    const r = Math.round(lc.r * effScale + (2 + pulse * 3) * unit);
    ctx.globalAlpha = 0.28;
    rect(cx - r, cy - r, r * 2, r * 2, '#5fd3ff');
    ctx.globalAlpha = 0.5;
    const r2 = Math.round(r * 0.62);
    rect(cx - r2, cy - r2, r2 * 2, r2 * 2, '#bff6ff');
    ctx.globalAlpha = 1;
    // jagged arcs radiating from the ball; they re-roll every tick
    const arcs = 7;
    for (let a = 0; a < arcs; a++) {
      let ang = (a / arcs) * Math.PI * 2 + rnd() * 0.9;
      let x = cx, y = cy;
      const steps = 3 + Math.floor(rnd() * 5);
      for (let i = 0; i < steps; i++) {
        ang += (rnd() - 0.5) * 1.5;
        const len = (2 + rnd() * 3) * unit;
        x += Math.cos(ang) * len;
        y += Math.sin(ang) * len * 0.9;
        const col = i % 3 === 0 ? '#ffffff' : (i % 3 === 1 ? '#bff6ff' : '#5fd3ff');
        rect(Math.round(x), Math.round(y), px, px, col);
        if (i > 0 && rnd() < 0.22) {
          rect(Math.round(x + (rnd() - 0.5) * 6 * unit), Math.round(y + (rnd() - 0.5) * 6 * unit), px, px, '#ffffff');
        }
      }
    }
    // bright core, flickering size
    const k = Math.round((1 + pulse * 2) * unit);
    rect(cx - k, cy - k, k * 2, k * 2, '#ffffff');
    ctx.restore();
  }

  /**
   * Draw detached fireball projectile cropped from fire_breath f8 cell.
   */
  function drawFireProjectile(ctx, atlas, atlasImg, proj, screenX, screenY, scale, opts = {}) {
    if (!ctx || !atlas || !atlasImg || !atlasImg.complete) return;
    const ad = atlas.animations.fire_breath;
    if (!ad || !ad.frames[7]) return;
    const f8 = ad.frames[7];
    const crop = atlas.fireProjectileCrop || FIRE_PROJECTILE_CROP;
    const detailRatio = (atlas.logicalStandingHeight || 44) / (atlas.nativeStandingHeight || 44);
    const logicalScale = opts.exactScale ? Math.max(0.25, Number(scale) || 1) : Math.max(1, Math.round(scale || 1));
    const effScale = logicalScale * detailRatio;
    const sx = f8.x + crop.x;
    const sy = f8.y + crop.y;
    const sw = crop.w;
    const sh = crop.h;
    const dw = Math.max(1, Math.round(sw * effScale));
    const dh = Math.max(1, Math.round(sh * effScale));
    const px = Math.round(screenX);
    const py = Math.round(screenY);
    const t = clamp(proj.age / Math.max(1, proj.life), 0, 1);
    const alpha = t < 0.6 ? 1 : clamp(1 - (t - 0.6) / 0.4, 0, 1);

    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.globalAlpha = alpha;
    if (proj.facing === -1) {
      ctx.translate(px, py);
      ctx.scale(-1, 1);
      ctx.drawImage(atlasImg, sx, sy, sw, sh, -Math.round(dw / 2), -Math.round(dh / 2), dw, dh);
    } else {
      ctx.drawImage(atlasImg, sx, sy, sw, sh, px - Math.round(dw / 2), py - Math.round(dh / 2), dw, dh);
    }
    ctx.restore();
  }

  return {
    DEFAULTS,
    FIRE_PROJECTILE_CROP,
    LOOP_STATES,
    FLIPPABLE_STATES,
    SKILL_STATES,
    ItachiController,
    drawItachiCanvas,
    drawFireProjectile,
  };
});
