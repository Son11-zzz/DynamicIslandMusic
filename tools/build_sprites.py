#!/usr/bin/env python3
"""Itachi sprite-atlas pipeline (v2: unified sheets).

Reads the four green-screen AI sheets in assets/raw/:
  itachi_skills.png    row0 cast_lightning (7f) | row1 fire_breath (10f)
  itachi_walkrun.png   row0 walk (8f)           | row1 run (8f)
  itachi_dashjump.png  row0 dash (6f)           | row1 jump (6f)
  itachi_restfall.png  row0 rest (8f)           | row1 fall (8f)
and produces assets/atlas.png, assets/atlas.json, tools/atlas-data.js (+ assets/debug_atlas.png).

Every frame of every sheet uses ONE shared scale (SRC_STAND_H source px -> NATIVE_STAND_H native px)
so size/detail stay identical across sheets. Anchors: x = centroid of the body (effects excluded),
y = row-wide feet baseline (keeps the artist's vertical motion, physics supplies the rest).
"""

import json
import math
import os
from collections import deque

import numpy as np
from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW_DIR = os.path.join(ROOT, "assets", "raw")
ASSETS_DIR = os.path.join(ROOT, "assets")
TOOLS_DIR = os.path.join(ROOT, "tools")

NATIVE_STAND_H = 349   # = source standing height: 1:1 crop, full source detail
LOGICAL_STAND_H = 44  # world/physics logical standing height (speeds/hitboxes/slider scale)
MIN_COMP_AREA = 8     # ignore chroma-key dust below this many pixels
MAJOR_AREA = 5000     # a component this big is a character body (or a big detached effect)

def rgb_to_hsv(rgb):
    """Vectorized RGB [0..255] -> (hue [0..360), sat [0..1], val [0..1])."""
    arr = rgb.astype(np.float32) / 255.0
    r, g, b = arr[:, :, 0], arr[:, :, 1], arr[:, :, 2]
    mx = np.maximum(np.maximum(r, g), b)
    mn = np.minimum(np.minimum(r, g), b)
    d = mx - mn
    sat = np.where(mx > 1e-5, d / np.maximum(mx, 1e-5), 0.0)
    hue = np.zeros_like(mx)
    m = d > 1e-5
    mr = m & (mx == r)
    mg = m & (mx == g)
    mb = m & (mx == b)
    hue[mr] = 60.0 * (((g[mr] - b[mr]) / d[mr]) % 6.0)
    hue[mg] = 60.0 * (((b[mg] - r[mg]) / d[mg]) + 2.0)
    hue[mb] = 60.0 * (((r[mb] - g[mb]) / d[mb]) + 4.0)
    return hue, sat, mx


def dilate8(mask):
    h, w = mask.shape
    out = mask.copy()
    out[1:, :] |= mask[:-1, :]
    out[:-1, :] |= mask[1:, :]
    out[:, 1:] |= mask[:, :-1]
    out[:, :-1] |= mask[:, 1:]
    out[1:, 1:] |= mask[:-1, :-1]
    out[1:, :-1] |= mask[:-1, 1:]
    out[:-1, 1:] |= mask[1:, :-1]
    out[:-1, :-1] |= mask[1:, 1:]
    return out


def connected_components_8(mask):
    """Return list of dicts with bbox, area, centroid, and pixel coords (ys, xs)."""
    h, w = mask.shape
    visited = np.zeros((h, w), dtype=bool)
    comps = []
    ys_all, xs_all = np.where(mask)
    for sy, sx in zip(ys_all, xs_all):
        sy, sx = int(sy), int(sx)
        if visited[sy, sx]:
            continue
        q = deque([(sy, sx)])
        visited[sy, sx] = True
        pys = []
        pxs = []
        while q:
            cy, cx = q.popleft()
            pys.append(cy)
            pxs.append(cx)
            y_lo = max(0, cy - 1)
            y_hi = min(h, cy + 2)
            x_lo = max(0, cx - 1)
            x_hi = min(w, cx + 2)
            for ny in range(y_lo, y_hi):
                for nx in range(x_lo, x_hi):
                    if mask[ny, nx] and not visited[ny, nx]:
                        visited[ny, nx] = True
                        q.append((ny, nx))
        ys = np.array(pys, dtype=np.int32)
        xs = np.array(pxs, dtype=np.int32)
        comps.append({
            "x0": int(xs.min()),
            "y0": int(ys.min()),
            "x1": int(xs.max()),
            "y1": int(ys.max()),
            "area": len(pys),
            "cx": float(xs.mean()),
            "cy": float(ys.mean()),
            "ys": ys,
            "xs": xs,
        })
    return comps


def chroma_key_and_despill(rgb):
    """Remove green chroma background, despill green fringes, enforce hard alpha {0, 255}."""
    r = rgb[:, :, 0].astype(np.int16)
    g = rgb[:, :, 1].astype(np.int16)
    b = rgb[:, :, 2].astype(np.int16)
    hue, sat, val = rgb_to_hsv(rgb)

    # Protect cyan lightning & warm fire/smoke
    is_cyan = (b - r >= 20) & (b >= g - 18)
    is_warm = r > g

    # Primary green chroma key (HSV hue ~82..158 deg, high saturation, bright green bg)
    # Using val >= 0.60 preserves thin 1-2px dark crows/feathers/outlines darkened by JPEG green bleed
    bg = (hue >= 82.0) & (hue <= 158.0) & (sat >= 0.35) & (val >= 0.60) & (~is_cyan) & (~is_warm)

    # Catch medium-bright green JPEG fringe adjacent to background (2 passes)
    for _ in range(2):
        adj = dilate8(bg) & (~bg)
        fringe_bg = adj & (~is_cyan) & (~is_warm) & (
            ((g > r + 40) & (g > b + 40) & (g >= 150))
            | ((hue >= 80.0) & (hue <= 162.0) & (sat >= 0.32) & (val >= 0.55) & (g > np.maximum(r, b) + 28))
        )
        bg |= fringe_bg

    # Also drop medium-bright desaturated green haze (still clearly green screen, not dark crow)
    bg |= (~is_cyan) & (~is_warm) & (hue >= 85.0) & (hue <= 155.0) & (sat >= 0.45) & (val >= 0.52) & (g >= 132) & (g - np.maximum(r, b) >= 35)

    # Remove tiny 1-2px bright-greenish chroma noise specks
    fg = ~bg
    for comp in connected_components_8(fg):
        if comp["area"] <= 2:
            ys, xs = comp["ys"], comp["xs"]
            if np.all((g[ys, xs] > 110) & (g[ys, xs] >= np.maximum(r[ys, xs], b[ys, xs]) + 15)):
                fg[ys, xs] = False
                bg[ys, xs] = True

    # Despill edges (1-2px border touching removed chroma) and any green-tinted dark silhouette
    out_rgb = rgb.copy().astype(np.int16)
    edge1 = dilate8(bg) & fg
    edge2 = dilate8(edge1) & fg
    edge = edge1 | edge2

    rr = out_rgb[:, :, 0]
    gg = out_rgb[:, :, 1]
    bb = out_rgb[:, :, 2]
    max_rb = np.maximum(rr, bb)
    avg_rb = (rr + bb) // 2

    # Strong green cast anywhere on edges (including dark crows/feathers/outlines) -> pull down to avg(R, B)
    strong_spill = edge & (~is_cyan) & (gg > max_rb + 10)
    gg[strong_spill] = np.minimum(gg[strong_spill], avg_rb[strong_spill])

    # Mild green cast on edges -> clamp to max(R, B)
    mild_spill = edge & (~is_cyan) & (gg > max_rb + 3)
    gg[mild_spill] = max_rb[mild_spill]

    # Also eliminate any remaining interior green chroma pixel (HSV 88..152)
    rem_green = fg & (~is_cyan) & (hue >= 88.0) & (hue <= 152.0) & (sat >= 0.35) & (gg > max_rb + 12)
    gg[rem_green] = np.minimum(gg[rem_green], avg_rb[rem_green])

    # Extra dark/interior green despill pass for dense crow masses (e.g., teleport f7)
    rem_green2 = fg & (~is_cyan) & (hue >= 85.0) & (hue <= 158.0) & (gg > max_rb + 6)
    gg[rem_green2] = np.minimum(gg[rem_green2], avg_rb[rem_green2])

    # Subtle mint-cyan despill for bright cyan lightning edges where green slightly exceeds blue
    cyan_mint = fg & is_cyan & (gg > bb + 10) & (bb >= 140)
    gg[cyan_mint] = bb[cyan_mint]

    out_rgb[:, :, 1] = np.clip(gg, 0, 255)
    out = np.zeros((rgb.shape[0], rgb.shape[1], 4), dtype=np.uint8)
    out[:, :, :3] = out_rgb.astype(np.uint8)
    out[:, :, 3] = np.where(fg, 255, 0).astype(np.uint8)

    # Hard alpha assertion
    uniq = set(np.unique(out[:, :, 3]).tolist())
    assert uniq <= {0, 255}, f"Alpha not hard binary: {uniq}"
    return out



def build_effect_excluded_body_mask(rgba):
    """Isolate character body pixels, excluding cyan lightning, bright fire, and detached effects."""
    alpha = rgba[:, :, 3] > 127
    if not np.any(alpha):
        return np.zeros_like(alpha)
    r = rgba[:, :, 0].astype(np.int16)
    g = rgba[:, :, 1].astype(np.int16)
    b = rgba[:, :, 2].astype(np.int16)

    is_cyan = (b - r >= 22) & (b >= g - 16)
    is_bright_fire = (r >= 165) & (r - b >= 55) & (g >= 58)
    # Dark/mid-tone grey detached smoke tends to have low contrast and no dark outline nearby
    is_body_cand = alpha & (~is_cyan) & (~is_bright_fire)

    comps = connected_components_8(is_body_cand)
    if not comps:
        return np.zeros_like(alpha)
    # Keep the largest connected component (main character body)
    main = max(comps, key=lambda c: c["area"])
    mask = np.zeros_like(alpha)
    mask[main["ys"], main["xs"]] = True

    # Also include white/red Akatsuki cloud details & skin pixels right inside the body bbox
    # Wait: if the body has a tiny separated sandal or hand, include dark/skin components overlapping main bbox
    mx0, my0, mx1, my1 = main["x0"], main["y0"], main["x1"], main["y1"]
    for c in comps:
        if c is main:
            continue
        if c["area"] >= 18:
            # Close to lower body / inside horizontal body span (e.g., separated foot in jump/walk)
            if c["x1"] >= mx0 - 2 and c["x0"] <= mx1 + 2 and c["y1"] >= my0 and c["y0"] <= my1 + 6:
                # Exclude flying bats/birds in upper-right (idle_bat) and speed lines far left
                if c["y0"] >= my0 + int((my1 - my0) * 0.55):
                    mask[c["ys"], c["xs"]] = True
    return mask



def downsample_mode(patch, raw_ax, raw_ay, scale):
    """Anchor-locked majority/mode downsample to crisp native pixel art with hard alpha {0, 255}."""
    sh, sw, _ = patch.shape

    # Shift coordinates so (raw_ax, raw_ay) maps precisely to integer pixel boundary in native space
    # Specifically, place native pixel whose center corresponds to raw_ax at integer nx_anchor
    nx_min = int(math.floor((0.0 - raw_ax) / scale)) - 1
    nx_max = int(math.ceil((sw - raw_ax) / scale)) + 1
    ny_min = int(math.floor((0.0 - raw_ay) / scale)) - 1
    ny_max = int(math.ceil((sh - raw_ay) / scale)) + 1

    # Actually let bottom row of body (raw_ay) sit at exact bottom of native pixel ny = 0
    # So block y ranges: [raw_ay + (ny - 1)*scale + 1, raw_ay + ny*scale + 1)
    # Better: use center-aligned sampling grid where raw_ax sits at center of nx=0, raw_ay+0.5 at bottom of ny=0
    grid_x0 = raw_ax - 0.5 * scale
    grid_y0 = (raw_ay + 1.0) - scale

    nx_lo = int(math.floor((0.0 - grid_x0) / scale))
    nx_hi = int(math.ceil((sw - grid_x0) / scale))
    ny_lo = int(math.floor((0.0 - grid_y0) / scale))
    ny_hi = int(math.ceil((sh - grid_y0) / scale))

    out_w = max(1, nx_hi - nx_lo)
    out_h = max(1, ny_hi - ny_lo)
    out = np.zeros((out_h, out_w, 4), dtype=np.uint8)

    if scale < 1.35:
        # Near 1:1 sampling: anchor-locked nearest-neighbor preserves 1px Akatsuki cloud outlines,
        # bat wings/ears, thin cyan lightning arcs, fire details, and crow silhouettes cleanly.
        for iy, ny in enumerate(range(ny_lo, ny_hi)):
            sy = int(round(grid_y0 + (ny + 0.5) * scale))
            if not (0 <= sy < sh):
                continue
            for ix, nx in enumerate(range(nx_lo, nx_hi)):
                sx = int(round(grid_x0 + (nx + 0.5) * scale))
                if not (0 <= sx < sw):
                    continue
                if patch[sy, sx, 3] > 127:
                    out[iy, ix, :3] = patch[sy, sx, :3]
                    out[iy, ix, 3] = 255
    else:
        for iy, ny in enumerate(range(ny_lo, ny_hi)):
            sy0 = max(0, int(round(grid_y0 + ny * scale)))
            sy1 = min(sh, int(round(grid_y0 + (ny + 1) * scale)))
            if sy1 <= sy0:
                continue
            for ix, nx in enumerate(range(nx_lo, nx_hi)):
                sx0 = max(0, int(round(grid_x0 + nx * scale)))
                sx1 = min(sw, int(round(grid_x0 + (nx + 1) * scale)))
                if sx1 <= sx0:
                    continue
                block = patch[sy0:sy1, sx0:sx1]
                op = block[:, :, 3] > 127
                total = block.shape[0] * block.shape[1]
                n_op = int(op.sum())
                if n_op == 0:
                    continue
                pixels = block[op][:, :3]
                # Keep thin effect strokes (cyan lightning, fire sparks, smoke, speed lines) crisp with 0.22 threshold;
                # keep solid character body edges razor crisp with 0.40 threshold.
                pr = pixels[:, 0].astype(np.int16)
                pg = pixels[:, 1].astype(np.int16)
                pb = pixels[:, 2].astype(np.int16)
                has_fx = np.any((pb - pr >= 18) | ((pr >= 170) & (pr - pb >= 50)) | ((pr > 120) & (pg > 120) & (pb > 120) & (np.abs(pr - pb) < 20)))
                thresh = 0.22 if has_fx else 0.40
                if n_op / max(1, total) < thresh:
                    continue
                # Mode sampling with gentle quantization (step 8) to snap JPEG noise to true flat pixel color
                q = (pixels // 8) * 8
                keys = (q[:, 0].astype(np.int32) << 16) | (q[:, 1].astype(np.int32) << 8) | q[:, 2].astype(np.int32)
                uniq, counts = np.unique(keys, return_counts=True)
                best_key = uniq[np.argmax(counts)]
                match = pixels[keys == best_key]
                # Median of matching mode cluster avoids JPEG ringing
                med = np.median(match, axis=0).astype(np.uint8)
                out[iy, ix, :3] = med
                out[iy, ix, 3] = 255

    # Trim empty outer rows/cols while keeping track of native anchor coords
    native_ax = -nx_lo
    native_ay = -ny_lo

    ys, xs = np.where(out[:, :, 3] > 127)
    if len(xs) == 0:
        # Rare fallback for tiny frame (e.g. teleport f8 distant crows): pick nearest-neighbor with lower threshold
        for iy, ny in enumerate(range(ny_lo, ny_hi)):
            sy = int(round(grid_y0 + (ny + 0.5) * scale))
            if not (0 <= sy < sh):
                continue
            for ix, nx in enumerate(range(nx_lo, nx_hi)):
                sx = int(round(grid_x0 + (nx + 0.5) * scale))
                if not (0 <= sx < sw):
                    continue
                if patch[sy, sx, 3] > 127:
                    out[iy, ix, :3] = patch[sy, sx, :3]
                    out[iy, ix, 3] = 255
        ys, xs = np.where(out[:, :, 3] > 127)

    if len(xs) > 0:
        cx0, cy0, cx1, cy1 = int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())
        out = out[cy0:cy1 + 1, cx0:cx1 + 1]
        native_ax -= cx0
        native_ay -= cy0

    return out, native_ax, native_ay

SHEET_FILES = {
    "skills": "itachi_skills.png",
    "walkrun": "itachi_walkrun.png",
    "dashjump": "itachi_dashjump.png",
    "restfall": "itachi_restfall.png",
}
ROW_SPLIT_Y = 560  # sheets are 2000x1125 with two rows; row0 is above this line

# Order here = order of rows in the atlas. Frame indices in events/cancel/hold are 0-based.
ANIMS = [
    dict(name="idle", sheet="skills", row=0, pick=[0], loop=True, dur=[200]),
    dict(name="walk", sheet="walkrun", row=0, loop=True, dur=[100] * 8),
    dict(name="run", sheet="walkrun", row=1, loop=True, dur=[65] * 8),
    dict(name="dash", sheet="dashjump", row=0, committed=True, cancel=4,
         dur=[110, 70, 80, 80, 100, 120], events={"1": ["dashBurst"]}),
    dict(name="jump", sheet="dashjump", row=1, dur=[80] * 6),
    # fall: 0-1 step off + start, 2-5 flutter loop, 6-7 slow down / pre-landing (picked by mascot-main near the ground)
    dict(name="fall", sheet="restfall", row=1, loop=True,
         dur=[90, 90, 80, 80, 80, 80, 110, 110], sequence=[0, 1, 2, 3, 4, 5], loopFrom=2),
    # rest: stand -> lower -> crouch -> sit, then a slow breathing/blinking loop on the seated frames
    dict(name="rest", sheet="restfall", row=0, loop=True,
         dur=[170, 170, 200, 800, 650, 650, 650, 650],
         sequence=[0, 1, 2, 3, 4, 5, 6, 7, 6, 5, 4, 3], loopFrom=3),
    dict(name="cast_lightning", sheet="skills", row=0, committed=True, cancel=6,
         dur=[100, 130, 140, 320, 110, 130, 170],
         events={"4": ["spawnHitbox"], "5": ["endHitbox"]},
         hold={"frame": 2, "minMs": 1000, "maxMs": 2000}),
    dict(name="fire_breath", sheet="skills", row=1, merge=[[7, 8]], committed=True, cancel=9,
         dur=[90, 100, 130, 120, 110, 90, 140, 160, 160, 100],
         events={"6": ["spawnHitbox", "screenShakeSmall"], "7": ["endHitbox", "spawnFireProjectile"]}),
]


# The generator stamps a translucent white 4-point sparkle near the bottom-right corner of every sheet
# (its exact position shifts a little from sheet to sheet).
WM_REGION = (850, 1040, 1700, 1930)  # y0, y1, x0, x1


def load_raw_sheets():
    return {k: np.array(Image.open(os.path.join(RAW_DIR, f)).convert("RGB")) for k, f in SHEET_FILES.items()}


def observe_watermark(rgb):
    """Sparkle opacity measured where it sits on pure green (R = alpha * 255); NaN where the character hides it."""
    y0, y1, x0, x1 = WM_REGION
    box = rgb[y0:y1, x0:x1].astype(np.float32)
    r, g, b = box[:, :, 0], box[:, :, 1], box[:, :, 2]
    ok = (g >= 248) & (np.abs(r - b) <= 14)
    return np.where(ok, r / 255.0, np.nan)


def build_watermark_template(obs):
    """Symmetric full-star opacity map (mirror-filled where the character hid part of it)."""
    a = np.nan_to_num(obs, nan=0.0)
    a[a < 0.06] = 0.0
    ys, xs = np.where(a > 0.12)
    top, bot = ys.min(), ys.max()
    cy = (top + bot) / 2.0
    cx = (xs[ys <= top + 2].mean() + xs[ys >= bot - 2].mean()) / 2.0
    yy, xx = np.mgrid[0:a.shape[0], 0:a.shape[1]]
    my = np.clip(np.rint(2 * cy - yy).astype(int), 0, a.shape[0] - 1)
    mx = np.clip(np.rint(2 * cx - xx).astype(int), 0, a.shape[1] - 1)
    full = np.maximum(np.maximum(a, a[yy, mx]), np.maximum(a[my, xx], a[my, mx]))
    ry, rx = (bot - top) / 2.0 + 2.0, (xs.max() - xs.min()) / 2.0 + 2.0
    full[np.abs(yy - cy) / ry + np.abs(xx - cx) / max(rx, (xs.max() - cx) + 2.0) > 1.0] = 0.0
    return np.clip(full, 0.0, 0.85).astype(np.float32)


def shift2d(arr, dy, dx):
    out = np.zeros_like(arr)
    h, w = arr.shape
    out[max(0, dy):h + min(0, dy), max(0, dx):w + min(0, dx)] = arr[max(0, -dy):h - max(0, dy), max(0, -dx):w - max(0, dx)]
    return out


def _luma(rgb):
    return rgb[..., 0] * 0.3 + rgb[..., 1] * 0.59 + rgb[..., 2] * 0.11


def fit_watermark(rgb, template):
    """Position + opacity of this sheet's sparkle. Position/opacity vary a little per sheet.

    Plenty of sparkle visible on pure green -> least squares on those pixels.
    Hidden behind the character -> pick the placement whose un-blended result has the weakest edges along the star outline.
    """
    y0, y1, x0, x1 = WM_REGION
    shape = template / max(float(template.max()), 1e-6)
    obs = observe_watermark(rgb)
    ok = ~np.isnan(obs)
    o = np.nan_to_num(obs, nan=0.0)
    if int((o > 0.1).sum()) >= 300:
        best = None
        for dy in range(-12, 13):
            for dx in range(-12, 13):
                t = shift2d(shape, dy, dx)
                k = float((o * t * ok).sum() / max(float((t * t * ok).sum()), 1e-6))
                e = float((((o - k * t) ** 2) * ok).sum())
                if best is None or e < best[0]:
                    best = (e, dy, dx, k)
        _, dy, dx, k = best
        return np.clip(k * shift2d(shape, dy, dx), 0, 0.85).astype(np.float32), (dy, dx, round(k, 2), "green")

    box = rgb[y0:y1, x0:x1].astype(np.float32)
    ys, xs = np.where(shape > 0.5)
    cy, cx = int(ys.mean()), int(xs.mean())
    sy0, sy1, sx0, sx1 = max(0, cy - 75), cy + 75, max(0, cx - 75), cx + 75
    sub = box[sy0:sy1, sx0:sx1]
    gy, gx = np.gradient(shape)
    band_full = np.hypot(gy, gx) > 0.01

    def cost(dy, dx, k):
        t = shift2d(shape, dy, dx)[sy0:sy1, sx0:sx1]
        a = (k * t)[:, :, None]
        lum = _luma((sub - a * 255.0) / np.maximum(1.0 - a, 0.15))
        gyy, gxx = np.gradient(lum)
        band = shift2d(band_full.astype(np.float32), dy, dx)[sy0:sy1, sx0:sx1] > 0
        return float((gyy ** 2 + gxx ** 2)[band].sum())

    best = None
    # the sparkle sits at (almost) the same place on every sheet, so only search a small neighbourhood
    for dy in range(-6, 7):
        for dx in range(-6, 7):
            for k in np.arange(0.28, 0.42, 0.02):
                c = cost(dy, dx, float(k))
                if best is None or c < best[0]:
                    best = (c, dy, dx, float(k))
    _, dy, dx, k = best
    return np.clip(k * shift2d(shape, dy, dx), 0, 0.85).astype(np.float32), (dy, dx, round(k, 3), "edges")


def remove_watermark(rgb, alpha):
    """Undo p = (1-a)*c + a*255 inside the sparkle so no ghost is left on the character."""
    y0, y1, x0, x1 = WM_REGION
    out = rgb.copy()
    box = rgb[y0:y1, x0:x1].astype(np.float32)
    # On the character the overlay is weaker than on green: never un-blend below a dark-cloth floor
    c_min = 28.0
    is_bg = (box[:, :, 1] >= 235) & (box[:, :, 1] > box[:, :, 0] + 60)
    cap = np.clip((box.min(axis=2) - c_min) / (255.0 - c_min), 0.0, 1.0)
    a2 = np.where(is_bg, alpha, np.minimum(alpha, cap))[:, :, None]
    fixed = (box - a2 * 255.0) / np.maximum(1.0 - a2, 0.15)
    out[y0:y1, x0:x1] = np.clip(fixed, 0, 255).astype(np.uint8)
    return out


def load_sheet(name, raws, wm_template):
    alpha, fit = fit_watermark(raws[name], wm_template)
    print(f"  {name}: sparkle dy={fit[0]} dx={fit[1]} opacity={fit[2]} ({fit[3]})")
    return chroma_key_and_despill(remove_watermark(raws[name], alpha))


def sheet_components(rgba):
    comps = connected_components_8(rgba[:, :, 3] > 0)
    return [c for c in comps if c["area"] >= MIN_COMP_AREA]


def bbox_gap(a, b):
    dx = max(0, a["x0"] - b["x1"], b["x0"] - a["x1"])
    dy = max(0, a["y0"] - b["y1"], b["y0"] - a["y1"])
    return math.hypot(dx, dy)


def extract_row(rgba, comps, row, merge, name):
    """Return frames [{patch, x0, y0, body}] for one row, left to right."""
    in_row = [c for c in comps if (c["cy"] < ROW_SPLIT_Y) == (row == 0)]
    majors = sorted([c for c in in_row if c["area"] >= MAJOR_AREA], key=lambda c: c["x0"])
    minors = [c for c in in_row if c["area"] < MAJOR_AREA]
    merged = {i for g in (merge or []) for i in g}
    groups = [list(g) for g in (merge or [])] + [[i] for i in range(len(majors)) if i not in merged]
    groups.sort(key=lambda g: min(g))
    members = [[majors[i] for i in g] for g in groups]
    for m in minors:
        best = min(range(len(members)), key=lambda gi: min(bbox_gap(m, mj) for mj in members[gi]))
        members[best].append(m)
    frames = []
    for mem in members:
        x0 = min(c["x0"] for c in mem); y0 = min(c["y0"] for c in mem)
        x1 = max(c["x1"] for c in mem); y1 = max(c["y1"] for c in mem)
        patch = np.zeros((y1 - y0 + 1, x1 - x0 + 1, 4), dtype=np.uint8)
        for c in mem:
            patch[c["ys"] - y0, c["xs"] - x0] = rgba[c["ys"], c["xs"]]
        body = build_effect_excluded_body_mask(patch)
        if not body.any():
            raise RuntimeError(f"{name}: empty body mask")
        frames.append({"patch": patch, "x0": x0, "y0": y0, "body": body})
    return frames


def measure_stand_height(frame):
    ys = np.where(frame["body"].any(axis=1))[0]
    return int(ys.max() - ys.min() + 1)


def main():
    print("=== Building Itachi sprite atlas (4 unified sheets) ===")
    sheets = {}
    raws = load_raw_sheets()
    wm_template = build_watermark_template(observe_watermark(raws["skills"]))
    for key in SHEET_FILES:
        rgba = load_sheet(key, raws, wm_template)
        sheets[key] = (rgba, sheet_components(rgba))

    row_cache = {}

    def get_row(a):
        k = (a["sheet"], a["row"], tuple(map(tuple, a.get("merge", []))))
        if k not in row_cache:
            rgba, comps = sheets[a["sheet"]]
            row_cache[k] = extract_row(rgba, comps, a["row"], a.get("merge"), a["name"])
        return row_cache[k]

    # One shared scale for every sheet: the standing idle pose is NATIVE_STAND_H native px tall
    idle_src = get_row(ANIMS[0])[0]
    src_stand_h = measure_stand_height(idle_src)
    scale = src_stand_h / NATIVE_STAND_H
    print(f"Standing height {src_stand_h}px source -> {NATIVE_STAND_H}px native (scale {scale:.4f})")

    built = []
    for a in ANIMS:
        frames = get_row(a)
        if "pick" in a:
            frames = [frames[i] for i in a["pick"]]
        if len(frames) != len(a["dur"]):
            raise RuntimeError(f"{a['name']}: found {len(frames)} frames, expected {len(a['dur'])}")
        # row-wide feet baseline (absolute sheet y) keeps all frames of the row vertically consistent
        baseline = float(np.median([f["y0"] + np.where(f["body"].any(axis=1))[0].max() for f in frames]))
        nat = []
        for f in frames:
            ys, xs = np.where(f["body"])
            raw_ax = float(xs.mean())
            raw_ay = baseline - f["y0"]
            img, nax, nay = downsample_mode(f["patch"], raw_ax, raw_ay, scale)
            nat.append({"img": img, "ax": int(nax), "ay": int(nay) + 1})
        left = max(n["ax"] for n in nat)
        right = max(n["img"].shape[1] - n["ax"] for n in nat)
        up = max(n["ay"] for n in nat)
        down = max(0, max(n["img"].shape[0] - n["ay"] for n in nat))
        built.append({"a": a, "nat": nat, "cw": left + right, "ch": up + down, "ax": left, "ay": up})
        print(f"  {a['name']:15s} {len(nat)}f cell {left + right}x{up + down} anchor ({left},{up})")

    atlas_w = max(b["cw"] * len(b["nat"]) for b in built)
    atlas_h = sum(b["ch"] for b in built)
    atlas = np.zeros((atlas_h, atlas_w, 4), dtype=np.uint8)
    meta = {"image": "atlas.png", "size": {"w": atlas_w, "h": atlas_h},
            "nativeStandingHeight": NATIVE_STAND_H, "logicalStandingHeight": LOGICAL_STAND_H,
            "animations": {}}
    y = 0
    for b in built:
        a = b["a"]
        frs = []
        for i, n in enumerate(b["nat"]):
            ox = i * b["cw"] + (b["ax"] - n["ax"])
            oy = y + (b["ay"] - n["ay"])
            h, w = n["img"].shape[:2]
            region = atlas[oy:oy + h, ox:ox + w]
            m = n["img"][:, :, 3] > 127
            region[m] = n["img"][m]
            frs.append({"x": i * b["cw"], "y": y, "w": b["cw"], "h": b["ch"], "duration": a["dur"][i]})
        meta["animations"][a["name"]] = {
            "cellWidth": b["cw"], "cellHeight": b["ch"],
            "anchor": {"x": b["ax"], "y": b["ay"]},
            "loop": bool(a.get("loop", False)),
            "committed": bool(a.get("committed", False)),
            "cancelWindowFrame": a.get("cancel"),
            "invulnerableFrames": None,
            "holdSegment": None,
            "hold": a.get("hold"),
            "sequence": a.get("sequence"),
            "loopFrom": a.get("loopFrom"),
            "sourceScale": round(scale, 4),
            "events": a.get("events", {}),
            "frames": frs,
        }
        y += b["ch"]

    # getup = rest frames in reverse (crouch -> stand), no extra pixels needed
    rest = meta["animations"]["rest"]
    meta["animations"]["getup"] = dict(
        rest, loop=False, sequence=None, loopFrom=None, hold=None, events={},
        frames=[dict(rest["frames"][i], duration=140) for i in (2, 1, 0)])

    assert set(np.unique(atlas[:, :, 3]).tolist()) <= {0, 255}, "atlas alpha must be binary"

    # Detached fireball: biggest bright-orange blob in fire_breath frame 8 (index 7)
    fb = meta["animations"]["fire_breath"]
    f8 = fb["frames"][7]
    cell = atlas[f8["y"]:f8["y"] + f8["h"], f8["x"]:f8["x"] + f8["w"]]
    cr, cg, cb = (cell[:, :, i].astype(np.int16) for i in range(3))
    fire_px = (cell[:, :, 3] > 127) & (cr >= 165) & (cr - cb >= 55) & (cg >= 60)
    comps = connected_components_8(fire_px)
    if not comps:
        raise RuntimeError("fire_breath f8: detached fireball not found")
    big = max(comps, key=lambda c: c["area"])
    fx0 = max(0, big["x0"] - 1); fx1 = min(fb["cellWidth"], big["x1"] + 2)
    fy0 = max(0, big["y0"] - 1); fy1 = min(fb["cellHeight"], big["y1"] + 2)
    meta["fireProjectileCrop"] = {"x": fx0, "y": fy0, "w": fx1 - fx0, "h": fy1 - fy0}
    ratio = LOGICAL_STAND_H / NATIVE_STAND_H
    meta["fireProjectileOffset"] = {  # fireball centre relative to the feet anchor, in logical units (forward = +x, up = -y)
        "x": round(((fx0 + fx1) / 2 - fb["anchor"]["x"]) * ratio, 1),
        "y": round(((fy0 + fy1) / 2 - fb["anchor"]["y"]) * ratio, 1),
    }
    print("fireProjectileCrop", meta["fireProjectileCrop"], "offset", meta["fireProjectileOffset"])

    # Lightning charge pose: locate the glowing ball so the engine can animate crackling arcs around it
    cl = meta["animations"]["cast_lightning"]
    hf = cl["frames"][cl["hold"]["frame"]]
    cell = atlas[hf["y"]:hf["y"] + hf["h"], hf["x"]:hf["x"] + hf["w"]]
    cr, cg, cb = (cell[:, :, i].astype(np.int16) for i in range(3))
    glow = (cell[:, :, 3] > 127) & (cb >= 215) & (cg >= 190) & (cr >= 150)
    gy, gx = np.where(glow)
    if len(gx) < 4:
        raise RuntimeError("cast_lightning charge frame: glowing ball not found")
    meta["lightningCharge"] = {
        "frame": cl["hold"]["frame"],
        "x": int(round(gx.mean())) - cl["anchor"]["x"],   # ball centre relative to feet anchor (native px)
        "y": int(round(gy.mean())) - cl["anchor"]["y"],
        "r": int(max(3, round(math.sqrt(len(gx) / math.pi)))),
    }
    print("lightningCharge", meta["lightningCharge"])

    Image.fromarray(atlas).save(os.path.join(ASSETS_DIR, "atlas.png"), "PNG")
    with open(os.path.join(ASSETS_DIR, "atlas.json"), "w", encoding="utf-8") as f:
        json.dump(meta, f, indent=2)
    with open(os.path.join(TOOLS_DIR, "atlas-data.js"), "w", encoding="utf-8") as f:
        f.write("window.ATLAS_DATA = " + json.dumps(meta, indent=2) + ";\n")

    # Debug sheet: every animation row on dark background with cell grid + anchor crosshair
    pad, label_w = 6, 120
    dbg = Image.new("RGBA", (label_w + atlas_w + 10, atlas_h + pad * len(built) + 12), (24, 24, 27, 255))
    d = ImageDraw.Draw(dbg)
    atl = Image.fromarray(atlas)
    ry, y0 = 8, 0
    for b in built:
        d.text((8, ry + b["ch"] // 2 - 6), f"{b['a']['name']} {len(b['nat'])}f", fill=(240, 240, 245, 255))
        dbg.alpha_composite(atl.crop((0, y0, atlas_w, y0 + b["ch"])), (label_w, ry))
        for i in range(len(b["nat"])):
            cx = label_w + i * b["cw"]
            d.rectangle([(cx, ry), (cx + b["cw"] - 1, ry + b["ch"] - 1)], outline=(63, 63, 70, 255))
            px, py = cx + b["ax"], ry + b["ay"]
            d.line([(px - 5, py), (px + 5, py)], fill=(255, 45, 45, 255))
            d.line([(px, py - 5), (px, py + 5)], fill=(255, 45, 45, 255))
        ry += b["ch"] + pad
        y0 += b["ch"]
    dbg.convert("RGB").save(os.path.join(ASSETS_DIR, "debug_atlas.png"))
    print(f"Atlas {atlas_w}x{atlas_h} saved (alpha binary, 0 chroma).")


if __name__ == "__main__":
    main()
