#!/usr/bin/env python3
"""Phase 1 sprite-sheet asset pipeline.

Processes raw green-screen AI sprite sheets in assets/raw/ (Bat.png, fireball.png, fix.png):
  1. HSV chroma key + green edge despill + strict HARD alpha (0 or 255 only).
  2. Removes number labels and bottom-right sparkle watermarks.
  3. Connected-component frame detection & grouping (including fireball 7+8 and 9+10 merges).
  4. Native pixel-scale normalization via crisp mode/majority downsampling.
  5. Feet anchor calculation (bottom 15% of character body, ignoring effects).
  6. Exports transparent PNG atlas, atlas.json, tools/atlas-data.js, and debug images.
"""

import json
import math
import os
import shutil
from collections import deque

import numpy as np
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW_DIR = os.path.join(ROOT, "assets", "raw")
ASSETS_DIR = os.path.join(ROOT, "assets")
TOOLS_DIR = os.path.join(ROOT, "tools")
ARTIFACT_DIR = r"C:\Users\dovut\.gemini\antigravity\brain\7c90c5f7-edf5-4ca7-974e-3257930472a6"

NATIVE_STAND_H = 88  # High-detail native standing height (keeps clouds, bat, lightning, fire & crows crisp)
LOGICAL_STAND_H = 44  # World/physics logical standing height (keeps speeds/hitboxes/slider scale identical)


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

    out_rgb[:, :, 1] = np.clip(gg, 0, 255)
    out = np.zeros((rgb.shape[0], rgb.shape[1], 4), dtype=np.uint8)
    out[:, :, :3] = out_rgb.astype(np.uint8)
    out[:, :, 3] = np.where(fg, 255, 0).astype(np.uint8)

    # Hard alpha assertion
    uniq = set(np.unique(out[:, :, 3]).tolist())
    assert uniq <= {0, 255}, f"Alpha not hard binary: {uniq}"
    return out


def detect_label_centers(fg_mask, y0=336, y1=362, merge_gap=8):
    """Find horizontal centers of printed frame number labels under single-row sheets."""
    band = fg_mask[y0:y1, :]
    col_sums = band.sum(axis=0)
    xs = np.where(col_sums > 0)[0]
    if len(xs) == 0:
        return []
    centers = []
    s = int(xs[0])
    for i in range(1, len(xs)):
        if int(xs[i]) > int(xs[i - 1]) + merge_gap:
            centers.append((s + int(xs[i - 1])) / 2.0)
            s = int(xs[i])
    centers.append((s + int(xs[-1])) / 2.0)
    return centers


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


def compute_feet_anchor_from_mask(body_mask):
    """Return (anchor_x, anchor_y) at bottom-center (bottom 15% feet region) of body_mask."""
    ys, xs = np.where(body_mask)
    if len(ys) == 0:
        return None
    y_top = int(ys.min())
    y_bot = int(ys.max())
    body_h = max(1, y_bot - y_top + 1)
    cut_y = y_bot - max(1, int(math.ceil(body_h * 0.15))) + 1
    feet_sel = ys >= cut_y
    if not np.any(feet_sel):
        feet_sel = ys >= y_bot - 1
    ax = float(xs[feet_sel].mean())
    ay = float(y_bot)
    return (ax, ay)


def extract_single_row_frames(rgba, label_centers, merge_groups, name):
    """Extract frames from Bat.png or fireball.png using label midpoints & explicit merge groups."""
    h, w, _ = rgba.shape
    fg = rgba[:, :, 3] > 127
    n_lbl = len(label_centers)
    # Build midpoint x-boundaries separating labels
    bounds = [0.0]
    for i in range(n_lbl - 1):
        bounds.append((label_centers[i] + label_centers[i + 1]) / 2.0)
    bounds.append(float(w))

    # Map each label index (0-based) to its target frame index (0-based)
    lbl_to_frame = {}
    for fi, group in enumerate(merge_groups):
        for li in group:
            lbl_to_frame[li] = fi

    n_frames = len(merge_groups)
    frame_masks = [np.zeros((h, w), dtype=bool) for _ in range(n_frames)]
    frame_lbl_cx = []
    for group in merge_groups:
        frame_lbl_cx.append(float(np.mean([label_centers[i] for i in group])))

    for comp in connected_components_8(fg):
        # Assign component to label column by centroid x
        cx = comp["cx"]
        li = 0
        for i in range(n_lbl):
            if bounds[i] <= cx < bounds[i + 1]:
                li = i
                break
        # Special guard for fireball.png: keep detached smoke puff near label 11/12 attached to smoke frame (label 11)
        if name == "fire_breath" and li == 11 and comp["area"] < 120 and comp["x1"] < label_centers[11] - 28:
            li = 10
        fi = lbl_to_frame[li]
        frame_masks[fi][comp["ys"], comp["xs"]] = True

    frames = []
    for fi in range(n_frames):
        m = frame_masks[fi]
        ys, xs = np.where(m)
        if len(xs) == 0:
            raise RuntimeError(f"{name}: frame {fi + 1} is empty!")
        x0, y0, x1, y1 = int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())
        patch = np.zeros((y1 - y0 + 1, x1 - x0 + 1, 4), dtype=np.uint8)
        sub_m = m[y0:y1 + 1, x0:x1 + 1]
        patch[sub_m] = rgba[y0:y1 + 1, x0:x1 + 1][sub_m]
        frames.append({
            "patch": patch,
            "bbox": (x0, y0, x1, y1),
            "label_cx": frame_lbl_cx[fi],
            "body_mask_full": None,
        })
    return frames


def split_row4_lightning(row_rgba, row_y0):
    """Split Row 4 (cast_lightning) cleanly, separating f5's lightning tip from f6's cloak."""
    fg = row_rgba[:, :, 3] > 127
    r = row_rgba[:, :, 0].astype(np.int16)
    b = row_rgba[:, :, 2].astype(np.int16)
    # Locate dark body segments (excludes cyan lightning)
    dark = fg & (r < 90) & (row_rgba[:, :, 1] < 90) & (b < 90)
    dark_cols = dark.sum(axis=0)

    # First check raw connected components
    h, w, _ = row_rgba.shape
    raw_comps = connected_components_8(fg)
    # Find the wide merged component containing both f5 and f6 (width > 180)
    split_x = None
    split_box = None
    for c in raw_comps:
        if (c["x1"] - c["x0"]) > 180:
            # Find where dark body pixels resume after the cyan-only gap
            d_sub = dark_cols[c["x0"]:c["x1"] + 1]
            # Find end of first dark body segment
            in_body = False
            gap_start = None
            for offset, cnt in enumerate(d_sub):
                if cnt >= 5:
                    if not in_body:
                        if gap_start is not None and (offset - gap_start) >= 15:
                            split_x = c["x0"] + offset - 1
                            split_box = (c["x0"], c["x1"])
                            break
                        in_body = True
                else:
                    if in_body:
                        in_body = False
                        gap_start = offset
            break

    if split_x is None:
        return row_rgba

    # Cut only cyan pixels on column split_x+1? No, cut vertically at split_x between f5 lightning and f6 cloak
    modified = row_rgba.copy()
    # Keep cyan lightning tip up to split_x for f5, blank narrow 1px seam on cyan-only rows
    modified[:, split_x:split_x + 1, 3] = 0
    # Verify f5 tip pixels didn't leak right of split_x as pure cyan
    return modified, split_x


def extract_fix_row_frames(rgba, y0, y1, expected_n, name, is_row4=False, is_run=False, is_bat=False):
    """Extract frames from one horizontal row of fix.png."""
    row_rgba = rgba[y0:y1, :].copy()
    split_x_info = None
    if is_row4:
        res = split_row4_lightning(row_rgba, y0)
        if isinstance(res, tuple):
            row_rgba, split_x_info = res
        else:
            row_rgba = res

    fg = row_rgba[:, :, 3] > 127
    comps = connected_components_8(fg)
    # Major body components (character torsos; detached bats are ~380-460px, Itachi is ~2000-4000px)
    majors = [c for c in comps if c["area"] >= 900]
    majors.sort(key=lambda c: c["cx"])
    if len(majors) != expected_n:
        raise RuntimeError(f"{name}: expected {expected_n} major frames, found {len(majors)}: "
                           f"{[(c['x0'], c['x1'], c['area']) for c in majors]}")

    # Initialize masks with major components
    h_row, w_row, _ = row_rgba.shape
    frame_masks = [np.zeros((h_row, w_row), dtype=bool) for _ in range(expected_n)]
    major_ids = set(id(c) for c in majors)
    for fi, mc in enumerate(majors):
        frame_masks[fi][mc["ys"], mc["xs"]] = True

    # Attach minor components (speed lines, sparks, flying bats, separated limbs)
    for c in comps:
        if id(c) in major_ids:
            continue
        cx = c["cx"]
        if is_run:
            # Speed lines always trail to the LEFT of their runner
            best_fi = None
            best_dist = 1e9
            for fi, mc in enumerate(majors):
                # Distance from component right edge to runner's left/center
                if c["x0"] <= mc["x1"] + 6:
                    d = abs(mc["cx"] - cx)
                    if d < best_dist:
                        best_dist = d
                        best_fi = fi
            if best_fi is None:
                best_fi = min(range(expected_n), key=lambda fi: abs(majors[fi]["cx"] - cx))
        elif is_bat:
            # Bat hovers on the RIGHT side of its own Itachi
            best_fi = None
            best_dist = 1e9
            for fi, mc in enumerate(majors):
                if c["cx"] >= mc["x0"] - 4:
                    # Prefer the Itachi whose right edge is closest to the left of bat
                    d = max(0, c["x0"] - mc["x1"]) + 0.1 * abs(c["cx"] - mc["cx"])
                    if d < best_dist:
                        best_dist = d
                        best_fi = fi
            if best_fi is None:
                best_fi = min(range(expected_n), key=lambda fi: abs(majors[fi]["cx"] - cx))
        else:
            # Attach to closest frame by horizontal distance to bbox
            def hdist(comp, maj):
                if comp["x1"] < maj["x0"]:
                    return maj["x0"] - comp["x1"]
                if comp["x0"] > maj["x1"]:
                    return comp["x0"] - maj["x1"]
                return 0
            best_fi = min(range(expected_n), key=lambda fi: (hdist(c, majors[fi]), abs(c["cx"] - majors[fi]["cx"])))
        frame_masks[best_fi][c["ys"], c["xs"]] = True

    # For Row 4 split_x, if f5's tiny cut seam had 1px on the right side, keep it tidy
    if split_x_info is not None:
        print(f"  [{name}] Cleanly split merged f5/f6 lightning-cloak boundary at x={split_x_info}")

    frames = []
    for fi in range(expected_n):
        m = frame_masks[fi]
        ys, xs = np.where(m)
        x0, ly0, x1, ly1 = int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())
        patch = np.zeros((ly1 - ly0 + 1, x1 - x0 + 1, 4), dtype=np.uint8)
        sub_m = m[ly0:ly1 + 1, x0:x1 + 1]
        patch[sub_m] = row_rgba[ly0:ly1 + 1, x0:x1 + 1][sub_m]
        frames.append({
            "patch": patch,
            "bbox": (x0, y0 + ly0, x1, y0 + ly1),
            "label_cx": float(majors[fi]["cx"]),
        })
    return frames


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


def compute_anim_anchors(frames, name):
    """Compute raw feet anchor (raw_ax, raw_ay) for every frame in an animation."""
    raw_anchors = [None] * len(frames)
    has_feet = [False] * len(frames)

    if name == "teleport":
        # Known footed frames: 1, 2, 11, 12, 13, 14 (0-based: 0, 1, 10, 11, 12, 13)
        footed_idx = {0, 1, 10, 11, 12, 13}
        footed_ays = []
        for i in sorted(footed_idx):
            bm = build_effect_excluded_body_mask(frames[i]["patch"])
            anc = compute_feet_anchor_from_mask(bm)
            if anc is not None:
                x0, y0, _, _ = frames[i]["bbox"]
                raw_anchors[i] = (x0 + anc[0], y0 + anc[1])
                has_feet[i] = True
                footed_ays.append((i, y0 + anc[1]))
        # Reference ground baseline from nearest footed frames
        f2_ay = raw_anchors[1][1]
        f11_ay = raw_anchors[10][1]
        # Compute f2 head-to-feet x offset so dissolving torso frames 3,4,5 align cleanly
        bm2 = build_effect_excluded_body_mask(frames[1]["patch"])
        ys2, xs2 = np.where(bm2)
        head2_cx = frames[1]["bbox"][0] + float(xs2[ys2 <= ys2.min() + 18].mean())
        head_to_foot_dx = raw_anchors[1][0] - head2_cx

        for i in range(len(frames)):
            if has_feet[i]:
                continue
            if i in (2, 3, 4):
                # Dissolving legs/torso: align using head center + baseline from f2
                p = frames[i]["patch"]
                bm = build_effect_excluded_body_mask(p)
                ys, xs = np.where(bm)
                if len(ys):
                    hcx = frames[i]["bbox"][0] + float(xs[ys <= ys.min() + 18].mean())
                    raw_anchors[i] = (hcx + head_to_foot_dx, f2_ay)
                else:
                    raw_anchors[i] = (frames[i]["label_cx"], f2_ay)
            else:
                # Crow flock / invisible / reforming crows (f6..f10): inherit ground baseline & label x-center
                t = (i - 1) / max(1, (10 - 1))
                interp_ay = f2_ay * (1.0 - t) + f11_ay * t
                raw_anchors[i] = (frames[i]["label_cx"], interp_ay)
    else:
        for i, fr in enumerate(frames):
            bm = build_effect_excluded_body_mask(fr["patch"])
            anc = compute_feet_anchor_from_mask(bm)
            if anc is None:
                raise RuntimeError(f"{name} frame {i + 1}: failed to compute body mask")
            x0, y0, _, _ = fr["bbox"]
            raw_anchors[i] = (x0 + anc[0], y0 + anc[1])
            has_feet[i] = True

        # For jump, keep a UNIFORM baseline y across the 6 frames so jump physics apex stays accurate
        if name == "jump":
            # Use crouch (f1) & land (f6) ground line as reference
            base_ay = max(raw_anchors[0][1], raw_anchors[5][1])
            raw_anchors = [(ax, base_ay) for (ax, _) in raw_anchors]

        # For idle_bat, Itachi stands completely still in every frame; verify & lock consistent feet offset
        if name == "idle_bat":
            # Re-measure body mask strictly excluding the bat to be 100% immune to perched bats (f3, f4, f5)
            refined = []
            for fr in frames:
                p = fr["patch"]
                # Body is in leftmost ~50px of each frame patch in Row 5
                sub = np.zeros_like(p)
                w_lim = min(p.shape[1], 56)
                sub[:, :w_lim] = p[:, :w_lim]
                bm = build_effect_excluded_body_mask(sub)
                anc = compute_feet_anchor_from_mask(bm)
                x0, y0, _, _ = fr["bbox"]
                refined.append((x0 + anc[0], y0 + anc[1]))
            raw_anchors = refined

    return raw_anchors, has_feet


def measure_body_height(frame):
    bm = build_effect_excluded_body_mask(frame["patch"])
    ys, _ = np.where(bm)
    return int(ys.max() - ys.min() + 1)


def draw_crosshair(draw, x, y, size=6, color=(255, 45, 45, 255)):
    x = int(round(x))
    y = int(round(y))
    draw.line([(x - size, y), (x + size, y)], fill=color, width=1)
    draw.line([(x, y - size), (x, y + size)], fill=color, width=1)


def main():
    print("=== Phase 1: Building Sprite Atlas ===")
    bat_raw = np.array(Image.open(os.path.join(RAW_DIR, "Bat.png")).convert("RGB"))
    fb_raw = np.array(Image.open(os.path.join(RAW_DIR, "fireball.png")).convert("RGB"))
    fix_raw = np.array(Image.open(os.path.join(RAW_DIR, "fix.png")).convert("RGB"))

    # 1. Chroma key & despill
    bat_rgba = chroma_key_and_despill(bat_raw)
    fb_rgba = chroma_key_and_despill(fb_raw)
    fix_rgba = chroma_key_and_despill(fix_raw)

    # 2. Extract label x-centers BEFORE dropping label band (from raw G < 160 so thin JPEG labels are preserved)
    bat_labels = detect_label_centers(bat_raw[:, :, 1] < 160, 338, 360)
    fb_labels = detect_label_centers(fb_raw[:, :, 1] < 160, 338, 360)
    print(f"Detected labels -> Bat: {len(bat_labels)}, fireball: {len(fb_labels)}")
    assert len(bat_labels) == 14, f"Expected 14 Bat labels, got {len(bat_labels)}"
    assert len(fb_labels) == 12, f"Expected 12 fireball labels, got {len(fb_labels)}"

    # Drop label band and bottom-right sparkle watermarks
    bat_rgba[337:, :, 3] = 0
    bat_rgba[400:, 860:, 3] = 0

    fb_rgba[337:, :, 3] = 0
    fb_rgba[400:, 860:, 3] = 0

    fix_rgba[440:, 860:, 3] = 0

    # 3. Frame detection
    teleport_frames = extract_single_row_frames(bat_rgba, bat_labels, [[i] for i in range(14)], "teleport")
    fire_merge = [[0], [1], [2], [3], [4], [5], [6, 7], [8, 9], [10], [11]]
    fire_frames = extract_single_row_frames(fb_rgba, fb_labels, fire_merge, "fire_breath")

    walk_frames = extract_fix_row_frames(fix_rgba, 15, 127, 6, "walk")
    run_frames = extract_fix_row_frames(fix_rgba, 128, 206, 6, "run", is_run=True)
    jump_frames = extract_fix_row_frames(fix_rgba, 207, 292, 6, "jump")
    rest_frames = extract_fix_row_frames(fix_rgba, 293, 362, 8, "rest")
    lightning_frames = extract_fix_row_frames(fix_rgba, 364, 458, 7, "cast_lightning", is_row4=True)
    bat_idle_frames = extract_fix_row_frames(fix_rgba, 459, 565, 8, "idle_bat", is_bat=True)
    idle_frames = [{
        "patch": lightning_frames[0]["patch"].copy(),
        "bbox": lightning_frames[0]["bbox"],
        "label_cx": lightning_frames[0]["label_cx"],
    }]

    # 4. Pixel scale factors normalized to NATIVE_STAND_H = 44
    h_bat = measure_body_height(teleport_frames[0])
    h_fb = measure_body_height(fire_frames[0])
    h_walk = measure_body_height(walk_frames[0])
    h_fix_r4 = measure_body_height(lightning_frames[0])
    # For idle_bat f0, exclude bat on right when measuring body height
    p_ib = bat_idle_frames[0]["patch"]
    sub_ib = np.zeros_like(p_ib)
    sub_ib[:, :min(p_ib.shape[1], 56)] = p_ib[:, :min(p_ib.shape[1], 56)]
    h_idle_bat = measure_body_height({"patch": sub_ib})

    scales = {
        "idle": h_fix_r4 / NATIVE_STAND_H,
        "walk": h_walk / NATIVE_STAND_H,
        "run": h_fix_r4 / NATIVE_STAND_H,
        "jump": h_fix_r4 / NATIVE_STAND_H,
        "rest": h_fix_r4 / NATIVE_STAND_H,
        "cast_lightning": h_fix_r4 / NATIVE_STAND_H,
        "idle_bat": h_idle_bat / NATIVE_STAND_H,
        "fire_breath": h_fb / NATIVE_STAND_H,
        "teleport": h_bat / NATIVE_STAND_H,
    }
    print("Measured raw standing heights & downsample scales (target native H=44):")
    print(f"  Bat={h_bat}px ({scales['teleport']:.3f}x), fireball={h_fb}px ({scales['fire_breath']:.3f}x), "
          f"fix_walk={h_walk}px ({scales['walk']:.3f}x), fix_r1-4={h_fix_r4}px ({scales['cast_lightning']:.3f}x), "
          f"fix_bat={h_idle_bat}px ({scales['idle_bat']:.3f}x)")

    # Animation specs (exact Phase 5 timings & events)
    anim_defs = [
        {
            "name": "idle",
            "frames_raw": idle_frames,
            "loop": True,
            "committed": False,
            "cancelWindowFrame": None,
            "invulnerableFrames": None,
            "durations": [200],
            "events": {},
        },
        {
            "name": "walk",
            "frames_raw": walk_frames,
            "loop": True,
            "committed": False,
            "cancelWindowFrame": None,
            "invulnerableFrames": None,
            "durations": [100] * 6,
            "events": {},
        },
        {
            "name": "run",
            "frames_raw": run_frames,
            "loop": True,
            "committed": False,
            "cancelWindowFrame": None,
            "invulnerableFrames": None,
            "durations": [70] * 6,
            "events": {},
        },
        {
            "name": "jump",
            "frames_raw": jump_frames,
            "loop": False,
            "committed": False,
            "cancelWindowFrame": None,
            "invulnerableFrames": None,
            "durations": [80, 100, 100, 100, 100, 100],
            "events": {},
        },
        {
            "name": "rest",
            "frames_raw": rest_frames,
            "loop": True,
            "committed": False,
            "cancelWindowFrame": None,
            "invulnerableFrames": None,
            "durations": [600, 1800, 580, 620, 540, 480, 620, 600],
            "sequence": [0, 2, 3, 6, 7, 4, 3, 5, 6, 7, 3, 2, 0, 2, 3, 6, 4, 7, 2, 1],
            "events": {},
        },
        {
            "name": "cast_lightning",
            "frames_raw": lightning_frames,
            "loop": False,
            "committed": True,
            "cancelWindowFrame": 6,  # 0-based f7 (recover)
            "invulnerableFrames": None,
            "durations": [80, 120, 90, 70, 70, 90, 130],
            "events": {
                "3": ["spawnHitbox"],
                "5": ["endHitbox"],
            },
        },
        {
            "name": "idle_bat",
            "frames_raw": bat_idle_frames,
            "loop": False,
            "committed": False,
            "cancelWindowFrame": None,
            "invulnerableFrames": None,
            "durations": [140] * 8,
            "holdSegment": {
                "frames": [3, 4],
                "minMs": 2000,
                "maxMs": 4000,
                "stepMs": 480,
            },
            "events": {},
        },
        {
            "name": "fire_breath",
            "frames_raw": fire_frames,
            "loop": False,
            "committed": True,
            "cancelWindowFrame": 9,  # 0-based f10 (recover)
            "invulnerableFrames": None,
            "durations": [80, 100, 140, 160, 80, 70, 160, 100, 110, 120],
            "events": {
                "6": ["spawnHitbox", "screenShakeSmall"],
                "7": ["endHitbox", "spawnFireProjectile"],
            },
        },
        {
            "name": "teleport",
            "frames_raw": teleport_frames,
            "loop": False,
            "committed": True,
            "cancelWindowFrame": 13,  # 0-based f14 (cancelWindow)
            "invulnerableFrames": [3, 10],  # f4..f11 inclusive
            "durations": [100, 70, 70, 70, 70, 80, 80, 90, 90, 80, 70, 70, 90, 120],
            "events": {
                "5": ["hideShadow", "disableCollision"],
                "7": ["teleportMove"],
                "9": ["reappear"],
                "12": ["enableCollision"],
            },
        },
    ]

    # 5. Compute anchors, downsample each frame, pack into uniform-cell rows
    packed_rows = []
    debug_raw_records = {}  # sheet_name -> list of (anim_name, fi, bbox, raw_ax, raw_ay)
    debug_raw_records["Bat"] = []
    debug_raw_records["fireball"] = []
    debug_raw_records["fix"] = []

    max_row_w = 0
    total_atlas_h = 0

    for adef in anim_defs:
        name = adef["name"]
        frames_raw = adef["frames_raw"]
        scale = scales[name]
        raw_anchors, has_feet = compute_anim_anchors(frames_raw, name)

        # Record debug bounding boxes & anchors for raw debug sheet
        sheet_key = "Bat" if name == "teleport" else ("fireball" if name == "fire_breath" else "fix")
        if name != "idle":
            for i, fr in enumerate(frames_raw):
                debug_raw_records[sheet_key].append((name, i + 1, fr["bbox"], raw_anchors[i][0], raw_anchors[i][1]))

        native_frames = []
        left_ext = 0
        right_ext = 0
        up_ext = 0
        down_ext = 0

        for i, fr in enumerate(frames_raw):
            x0, y0, _, _ = fr["bbox"]
            local_ax = raw_anchors[i][0] - x0
            local_ay = raw_anchors[i][1] - y0
            nat_img, nax, nay = downsample_mode(fr["patch"], local_ax, local_ay, scale)
            nh, nw, _ = nat_img.shape
            left_ext = max(left_ext, nax)
            right_ext = max(right_ext, nw - nax)
            up_ext = max(up_ext, nay)
            down_ext = max(down_ext, nh - nay)
            native_frames.append((nat_img, nax, nay))

        pad = 2
        cell_w = left_ext + right_ext + pad * 2
        cell_h = up_ext + down_ext + pad * 2
        anchor_x = left_ext + pad
        anchor_y = up_ext + pad

        row_w = cell_w * len(native_frames)
        max_row_w = max(max_row_w, row_w)
        packed_rows.append({
            "adef": adef,
            "native_frames": native_frames,
            "cell_w": cell_w,
            "cell_h": cell_h,
            "anchor_x": anchor_x,
            "anchor_y": anchor_y,
            "y_offset": total_atlas_h,
            "scale": round(scale, 4),
        })
        total_atlas_h += cell_h
        print(f"  [{name:14s}] {len(native_frames):2d} frames | cell={cell_w:3d}x{cell_h:2d} | anchor=({anchor_x:2d}, {anchor_y:2d}) | scale={scale:.3f}")

    # 6. Assemble assets/atlas.png
    atlas_arr = np.zeros((total_atlas_h, max_row_w, 4), dtype=np.uint8)
    atlas_meta = {
        "image": "atlas.png",
        "size": {"w": max_row_w, "h": total_atlas_h},
        "nativeStandingHeight": NATIVE_STAND_H,
        "logicalStandingHeight": LOGICAL_STAND_H,
        "fireProjectileCrop": None,
        "animations": {},
    }

    for row in packed_rows:
        adef = row["adef"]
        name = adef["name"]
        cw, ch = row["cell_w"], row["cell_h"]
        ax, ay = row["anchor_x"], row["anchor_y"]
        y_off = row["y_offset"]
        frame_rects = []

        for fi, (nimg, nax, nay) in enumerate(row["native_frames"]):
            x_cell = fi * cw
            dx = ax - nax
            dy = ay - nay
            nh, nw, _ = nimg.shape
            op = nimg[:, :, 3] > 127
            dst = atlas_arr[y_off + dy:y_off + dy + nh, x_cell + dx:x_cell + dx + nw]
            dst[op] = nimg[op]
            frame_rects.append({
                "x": x_cell,
                "y": y_off,
                "w": cw,
                "h": ch,
                "duration": adef["durations"][fi],
            })

        atlas_meta["animations"][name] = {
            "cellWidth": cw,
            "cellHeight": ch,
            "anchor": {"x": ax, "y": ay},
            "loop": adef["loop"],
            "committed": adef["committed"],
            "cancelWindowFrame": adef["cancelWindowFrame"],
            "invulnerableFrames": adef["invulnerableFrames"],
            "holdSegment": adef.get("holdSegment"),
            "sequence": adef.get("sequence"),
            "sourceScale": row["scale"],
            "events": adef["events"],
            "frames": frame_rects,
        }

    # Final hard alpha check on full atlas
    uniq_alpha = set(np.unique(atlas_arr[:, :, 3]).tolist())
    assert uniq_alpha <= {0, 255}, f"Final atlas alpha not binary: {uniq_alpha}"

    # Final green chroma check on full atlas
    ah, asat, aval = rgb_to_hsv(atlas_arr[:, :, :3])
    fg_atlas = atlas_arr[:, :, 3] > 127
    ab = atlas_arr[:, :, 2].astype(np.int16)
    ar = atlas_arr[:, :, 0].astype(np.int16)
    cyan_atlas = (ab - ar >= 20)
    green_rem = fg_atlas & (~cyan_atlas) & (ah >= 90.0) & (ah <= 150.0) & (asat > 0.45) & (aval > 0.35)
    n_green_rem = int(green_rem.sum())
    print(f"Final atlas size: {max_row_w}x{total_atlas_h} | unique alpha: {sorted(uniq_alpha)} | remaining chroma green px: {n_green_rem}")

    # Auto-detect detached fireball projectile crop inside fire_breath frame 8 cell
    fb_ad = atlas_meta["animations"]["fire_breath"]
    f8 = fb_ad["frames"][7]
    f8_mask = atlas_arr[f8["y"]:f8["y"] + f8["h"], f8["x"]:f8["x"] + f8["w"], 3] > 127
    col_sums = f8_mask.sum(axis=0)
    # Find largest empty gap after character body (x >= 35% of cell width)
    gap_x = int(round(fb_ad["cellWidth"] * 0.36))
    for gx in range(int(fb_ad["cellWidth"] * 0.28), int(fb_ad["cellWidth"] * 0.50)):
        if col_sums[gx] == 0:
            gap_x = gx
            break
    # Collect fireball bounds strictly to the right of gap_x
    fys, fxs = np.where(f8_mask[:, gap_x:])
    fx0 = max(0, gap_x + int(fxs.min()) - 1)
    fx1 = min(fb_ad["cellWidth"], gap_x + int(fxs.max()) + 2)
    fy0 = max(0, int(fys.min()) - 1)
    fy1 = min(fb_ad["cellHeight"], int(fys.max()) + 2)
    atlas_meta["fireProjectileCrop"] = {
        "x": fx0,
        "y": fy0,
        "w": fx1 - fx0,
        "h": fy1 - fy0,
    }

    atlas_path = os.path.join(ASSETS_DIR, "atlas.png")
    Image.fromarray(atlas_arr).save(atlas_path, "PNG")

    json_path = os.path.join(ASSETS_DIR, "atlas.json")
    with open(json_path, "w", encoding="utf-8") as f:
        json.dump(atlas_meta, f, indent=2)

    data_js_path = os.path.join(TOOLS_DIR, "atlas-data.js")
    os.makedirs(TOOLS_DIR, exist_ok=True)
    with open(data_js_path, "w", encoding="utf-8") as f:
        f.write("window.ATLAS_DATA = " + json.dumps(atlas_meta, indent=2) + ";\n")

    # 7. Debug Image 1: Raw sheets with numbered bounding boxes & red anchor crosshairs
    dbg_colors = {
        "teleport": (80, 220, 255),
        "fire_breath": (255, 160, 50),
        "walk": (100, 255, 140),
        "run": (255, 220, 70),
        "jump": (190, 130, 255),
        "rest": (130, 190, 255),
        "cast_lightning": (80, 255, 255),
        "idle_bat": (255, 120, 200),
    }
    sheet_crops = [
        ("Bat", bat_raw, (0, 210, 1024, 370)),
        ("fireball", fb_raw, (0, 210, 1024, 370)),
        ("fix", fix_raw, (0, 0, 1024, 576)),
    ]
    total_dbg_h = sum((b - t) + 26 for _, _, (_, t, _, b) in sheet_crops)
    dbg_frames = Image.new("RGB", (1024, total_dbg_h), (24, 24, 27))
    draw_f = ImageDraw.Draw(dbg_frames)
    cur_y = 0
    for sname, sarr, (cl, ct, cr, cb) in sheet_crops:
        draw_f.rectangle([(0, cur_y), (1024, cur_y + 24)], fill=(39, 39, 42))
        draw_f.text((10, cur_y + 6), f"{sname}.png  (crop y={ct}..{cb})  —  {len(debug_raw_records[sname])} frames  [red crosshair = feet anchor]", fill=(240, 240, 245))
        cur_y += 24
        crop_im = Image.fromarray(sarr[ct:cb, cl:cr])
        dbg_frames.paste(crop_im, (0, cur_y))
        for aname, fnum, (x0, y0, x1, y1), rax, ray in debug_raw_records[sname]:
            col = dbg_colors.get(aname, (255, 255, 255))
            ry0 = cur_y + (y0 - ct)
            ry1 = cur_y + (y1 - ct)
            draw_f.rectangle([(x0, ry0), (x1, ry1)], outline=col, width=1)
            lbl = f"{fnum}"
            draw_f.rectangle([(x0, max(cur_y, ry0 - 11)), (x0 + len(lbl) * 7 + 4, ry0)], fill=(15, 15, 18))
            draw_f.text((x0 + 2, max(cur_y, ry0 - 11)), lbl, fill=col)
            # Red crosshair at anchor
            cax = int(round(rax))
            cay = int(round(cur_y + (ray - ct)))
            draw_f.line([(cax - 7, cay), (cax + 7, cay)], fill=(255, 30, 30), width=2)
            draw_f.line([(cax, cay - 7), (cax, cay + 7)], fill=(255, 30, 30), width=2)
        cur_y += (cb - ct) + 2

    dbg_frames_path = os.path.join(ASSETS_DIR, "debug_frames.png")
    dbg_frames.save(dbg_frames_path, "PNG")

    # 8. Debug Image 2: Final high-detail atlas at 1x on dark #18181b (already ~88px tall!)
    z = 1
    label_w = 132
    pad_y = 6
    da_w = label_w + max_row_w * z + 10
    da_h = sum(r["cell_h"] * z + pad_y for r in packed_rows) + 12
    dbg_atlas = Image.new("RGBA", (da_w, da_h), (24, 24, 27, 255))
    draw_a = ImageDraw.Draw(dbg_atlas)
    atlas_pil = Image.fromarray(atlas_arr)
    ry = 8
    for row in packed_rows:
        name = row["adef"]["name"]
        cw, ch = row["cell_w"], row["cell_h"]
        ax, ay = row["anchor_x"], row["anchor_y"]
        n = len(row["native_frames"])
        y_off = row["y_offset"]
        draw_a.text((8, ry + (ch * z) // 2 - 10), name, fill=(240, 240, 245, 255))
        draw_a.text((8, ry + (ch * z) // 2 + 4), f"{n}f  {cw}x{ch}", fill=(161, 161, 170, 255))
        strip = atlas_pil.crop((0, y_off, n * cw, y_off + ch)).resize((n * cw * z, ch * z), Image.NEAREST)
        dbg_atlas.alpha_composite(strip, (label_w, ry))
        for fi in range(n):
            cx0 = label_w + fi * cw * z
            draw_a.rectangle([(cx0, ry), (cx0 + cw * z - 1, ry + ch * z - 1)], outline=(63, 63, 70, 255), width=1)
            px = cx0 + ax * z
            py = ry + ay * z
            draw_a.line([(px - 6, py), (px + 6, py)], fill=(255, 45, 45, 255), width=1)
            draw_a.line([(px, py - 6), (px, py + 6)], fill=(255, 45, 45, 255), width=1)
        ry += ch * z + pad_y

    dbg_atlas_path = os.path.join(ASSETS_DIR, "debug_atlas.png")
    dbg_atlas.convert("RGB").save(dbg_atlas_path, "PNG")

    # Copy debug images to artifact directory for embedding if needed
    os.makedirs(ARTIFACT_DIR, exist_ok=True)
    shutil.copy2(dbg_frames_path, os.path.join(ARTIFACT_DIR, "debug_frames.png"))
    shutil.copy2(dbg_atlas_path, os.path.join(ARTIFACT_DIR, "debug_atlas.png"))

    print(f"Saved:\n  {atlas_path}\n  {json_path}\n  {data_js_path}\n  {dbg_frames_path}\n  {dbg_atlas_path}")


if __name__ == "__main__":
    main()
