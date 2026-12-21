# Itachi 2D Pixel-Art Animation System

This project implements a complete, non-truncated 2D pixel-art animation pipeline and state machine for Itachi across the Electron Dynamic Island app and standalone browser tools.

## Directory Layout
- `assets/raw/` — green-screen AI sprite sheets in use: `itachi_skills.png` (lightning 7f / fire 10f), `itachi_walkrun.png`, `itachi_dashjump.png`, `itachi_restfall.png` (older `Bat.png`, `fireball.png`, `fix.png`, `skills.png` are no longer used)
- `assets/atlas.png` — final high-detail transparent sprite atlas (`nativeStandingHeight: 349`, `logicalStandingHeight: 44`, one shared scale for all sheets, strict binary alpha `[0, 255]`, `0` green chroma pixels)
- `assets/atlas.json` — animation rectangles, anchor points, per-frame durations, cancel windows, invulnerable frames, and events
- `assets/debug_atlas.png` — every animation row with cell grid and red anchor crosshair
- `tools/build_sprites.py` — automated Python asset pipeline (Pillow + NumPy)
- `tools/preview.html` — Phase 1 frame-by-frame inspector (onion skin, red anchor crosshair, integer zoom, event log)
- `tools/sandbox.html` — playable Phases 2–5 test stage (full keyboard controls, hitboxes, 16px ruler, 150ms buffer bar)
- `tools/test_engine.js` — automated unit tests verifying all state-machine, physics, and event invariants
- `itachi-engine.js` — shared UMD module (`ItachiController`, `drawItachiCanvas`, `drawFireProjectile`) used by Electron (`mascot-main.js` / `mascot.js`) and `tools/sandbox.html`

## Rebuilding the Atlas
Requires Python 3 with `pillow` and `numpy`:
```bash
python tools/build_sprites.py
```
This regenerates:
- `assets/atlas.png`
- `assets/atlas.json`
- `tools/atlas-data.js` (so `preview.html` and `sandbox.html` work over `file://`)
- `assets/debug_frames.png` and `assets/debug_atlas.png`

## Tuning Durations, Cancel Windows & Events in `assets/atlas.json`
Each entry under `animations` defines:
```json
"fire_breath": {
  "cellWidth": 90,
  "cellHeight": 55,
  "anchor": { "x": 17, "y": 52 },
  "loop": false,
  "committed": true,
  "cancelWindowFrame": 9,
  "invulnerableFrames": null,
  "events": {
    "6": ["spawnHitbox", "screenShakeSmall"],
    "7": ["endHitbox", "spawnFireProjectile"]
  },
  "frames": [
    { "x": 0, "y": 320, "w": 90, "h": 55, "duration": 80 }
  ]
}
```
- **Per-frame timing**: edit `frames[i].duration` (in milliseconds). Frame indices in `events`, `cancelWindowFrame`, and `invulnerableFrames` are **0-based** (`f1` = `0`).
- **Cancel window**: `cancelWindowFrame` sets the first recovery frame where buffered inputs may cancel remaining recovery.
- **Hold (charge pose)**: `hold: { frame, minMs, maxMs }` freezes a committed skill on that frame for a random time (`cast_lightning`: frame index 2, 1000–2000 ms).
- **Sequences**: `sequence` + `loopFrom` play an intro once, then loop from that sequence index (`rest`, `fall`). `getup` is `rest` reversed.
- **Invulnerability**: `invulnerableFrames: [start, end]` is inclusive (e.g., `[3, 10]` = `f4..f11`).
- **Supported events**:
  - `spawnHitbox`, `endHitbox`
  - `screenShakeSmall`
  - `spawnFireProjectile` (crops the detached fireball from `fire_breath` frame 8 and travels forward from `fireProjectileOffset`)
  - `dashBurst` (sets forward velocity for `dash`)

## Running Verification
```bash
node tools/test_engine.js
```
Open `tools/preview.html` or `tools/sandbox.html` directly in any browser to inspect anchors, pixel crispness, ground-ruler foot stability, input buffering, and physics jump phases.

## Sandbox Controls
- `A/D` or `←/→`: Walk · `Shift` + Move: Run · `S/↓`: Rest
- `Space/W/↑`: Physics jump (`crouch → takeoff → rise → apex → fall → land`)
- `J`: `cast_lightning` (charges 1–2 s on frame 3) · `K`: `fire_breath` · `L`: `dash`
