"""Render the 3D specialty icons that are not part of the original set.

    python scripts/icons3d/render.py                    # every model
    python scripts/icons3d/render.py gastroenterology   # just the named ones

Each model is a signed distance field ray-marched with numpy into a 256px
transparent WebP in src/assets/icons3d/, in the style of the rest of the set:
one chunky object, glossy clay, a key light from the upper left and a soft
contact shadow. Needs numpy and Pillow.

To add a specialty: write a function that returns its parts, add it to MODELS,
run this script, and import the file in src/components/icons/categoryArt.ts.
"""
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

OUT = Path(__file__).resolve().parents[2] / 'src' / 'assets' / 'icons3d'
RES = 768  # rendered size; downsampled to SIZE for anti-aliasing
SIZE = 256


def rgb(h):
    return np.array([int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)], np.float32)


def norm(v):
    return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-9)


# ── distance fields (p is an (n, 3) array) ─────────────────────
def sphere(p, c, r):
    return np.linalg.norm(p - c, axis=1) - r


def capsule(p, a, b, ra, rb=None):
    """A rounded segment whose radius goes from ra to rb."""
    a, b = np.array(a, np.float32), np.array(b, np.float32)
    ab, ap = b - a, p - a
    t = np.clip(ap @ ab / (ab @ ab), 0, 1)
    return np.linalg.norm(ap - t[:, None] * ab, axis=1) - (ra + ((ra if rb is None else rb) - ra) * t)


def smin(a, b, k):
    h = np.clip(0.5 + 0.5 * (b - a) / k, 0, 1)
    return b + (a - b) * h - k * h * (1 - h)


def smax(a, b, k):
    return -smin(-a, -b, k)


def tube(p, points, k=0.08):
    """A smooth tube through (x, y, z, radius) points."""
    d = None
    for u, v in zip(points, points[1:]):
        s = capsule(p, u[:3], v[:3], u[3], v[3])
        d = s if d is None else smin(d, s, k)
    return d


def spline(points, steps=7):
    """Catmull-Rom through the control points, so a bend has no corners."""
    q = np.array([points[0], *points, points[-1]], np.float32)
    out = []
    for p0, p1, p2, p3 in zip(q, q[1:], q[2:], q[3:]):
        for t in np.linspace(0, 1, steps, endpoint=False):
            out.append(0.5 * (2 * p1 + (p2 - p0) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t ** 2
                              + (3 * p1 - p0 - 3 * p2 + p3) * t ** 3))
    out.append(q[-2])
    return out


def rbox(p, c, half, r):
    q = np.abs(p - c) - (np.array(half, np.float32) - r)
    return np.linalg.norm(np.maximum(q, 0), axis=1) + np.minimum(q.max(axis=1), 0) - r


def extrude(p, d2, half, r):
    """Give a 2D shape (distance d2 in the xy plane) thickness and soft edges."""
    qx, qz = d2 + r, np.abs(p[:, 2]) - (half - r)
    return np.hypot(np.maximum(qx, 0), np.maximum(qz, 0)) + np.minimum(np.maximum(qx, qz), 0) - r


def polygon2d(p, pts):
    x, y = p[:, 0], p[:, 1]
    d = np.full(len(p), 1e9, np.float32)
    sign = np.ones(len(p), np.float32)
    for (ax, ay), (bx, by) in zip(pts, pts[1:] + pts[:1]):
        ex, ey, wx, wy = bx - ax, by - ay, x - ax, y - ay
        t = np.clip((wx * ex + wy * ey) / (ex * ex + ey * ey), 0, 1)
        d = np.minimum(d, (wx - ex * t) ** 2 + (wy - ey * t) ** 2)
        cross = ((y >= ay) != (y >= by)) & (x < ax + ex * (y - ay) / (ey if ey else 1e-9))
        sign = np.where(cross, -sign, sign)
    return sign * np.sqrt(d)


def turn(p, rx=0.0, ry=0.0, rz=0.0, c=(0, 0, 0)):
    """Rotate the object (by moving the sample points the other way)."""
    q = p - np.array(c, np.float32)
    for ang, i, j in ((rz, 0, 1), (ry, 2, 0), (rx, 1, 2)):
        if ang:
            a = np.radians(ang)
            u, v = q[:, i].copy(), q[:, j].copy()
            q[:, i] = np.cos(a) * u + np.sin(a) * v
            q[:, j] = -np.sin(a) * u + np.cos(a) * v
    return q


# ── the models: each returns [(distance, colour, gloss), ...] ──
def gastroenterology(p):
    # A J-shaped stomach: fundus dome, body, the narrowing to the pylorus.
    body = tube(p, spline([
        (-0.16, 0.24, 0.0, 0.30), (-0.30, -0.02, 0.0, 0.40), (-0.14, -0.36, 0.0, 0.38),
        (0.20, -0.46, 0.0, 0.28), (0.47, -0.34, 0.0, 0.17),
    ]), 0.04)
    gullet = tube(p, spline([(0.10, 0.90, 0.0, 0.125), (0.08, 0.52, 0.0, 0.125), (-0.08, 0.26, 0.0, 0.17)]), 0.03)
    bowel = tube(p, spline([(0.47, -0.34, 0.0, 0.14), (0.62, -0.17, 0.0, 0.13), (0.80, -0.18, 0.0, 0.125), (0.86, -0.40, 0.0, 0.125)]), 0.03)
    body = smin(body, gullet, 0.14)
    return [(body, rgb('f4707c'), 0.55), (bowel, rgb('ffa07a'), 0.5)]


def thoracic_pulmonology(p):
    lungs = None
    for s in (-1, 1):
        q = p.copy()
        q[:, 2] *= 1.35  # lungs are flatter than they are wide
        d = capsule(q, (s * 0.31, 0.40, 0), (s * 0.50, -0.30, 0), 0.13, 0.40) / 1.2
        d = smax(d, -(s * p[:, 0] - 0.075), 0.14)  # flat inner face
        d = smax(d, -sphere(p, np.array((s * 0.36, -1.22, 0.0), np.float32), 0.60), 0.10)  # diaphragm
        lungs = d if lungs is None else np.minimum(lungs, d)
    pipe = capsule(p, (0, 0.90, 0.04), (0, 0.22, 0.10), 0.095)
    for y in (0.78, 0.62, 0.46):  # cartilage rings
        ring = np.hypot(np.hypot(p[:, 0], p[:, 2] - 0.07) - 0.095, p[:, 1] - y) - 0.032
        pipe = smin(pipe, ring, 0.02)
    for s in (-1, 1):
        pipe = smin(pipe, tube(p, spline([(0, 0.24, 0.10, 0.092), (s * 0.15, 0.06, 0.22, 0.078), (s * 0.34, -0.08, 0.29, 0.060)]), 0.03), 0.05)
        pipe = smin(pipe, capsule(p, (s * 0.22, 0.01, 0.25), (s * 0.27, -0.28, 0.33), 0.052, 0.036), 0.04)
    return [(lungs, rgb('45a9ee'), 0.55), (pipe, rgb('f7f5f2'), 0.6)]


def bariatric_surgery(p):
    # A bathroom scale, tipped so its top faces the camera.
    q = turn(p, rx=52, rz=0, c=(0, -0.05, 0))
    q = turn(q, ry=-16)
    body = rbox(q, np.array((0, 0, 0), np.float32), (0.78, 0.16, 0.76), 0.15)
    dial = np.maximum(np.hypot(q[:, 0], q[:, 2] + 0.30) - 0.34, np.abs(q[:, 1] - 0.17) - 0.035) - 0.015
    needle = smin(capsule(q, (0, 0.23, -0.20), (0.12, 0.23, -0.50), 0.040, 0.018),
                  sphere(q, np.array((0, 0.23, -0.20), np.float32), 0.065), 0.02)
    ticks = np.full(len(p), 1e9, np.float32)
    for a in (-66, -33, 0, 33, 66):
        sx, sz = np.sin(np.radians(a)), -np.cos(np.radians(a))
        ticks = np.minimum(ticks, capsule(q, (0.23 * sx, 0.21, -0.20 + 0.23 * sz), (0.29 * sx, 0.21, -0.20 + 0.29 * sz), 0.020))
    pads = np.minimum(*[capsule(q, (s * 0.36, 0.15, 0.20), (s * 0.34, 0.15, 0.50), 0.115, 0.095) for s in (-1, 1)])
    return [(body, rgb('22b8a4'), 0.55), (dial, rgb('fdfbf6'), 0.4), (needle, rgb('f0483e'), 0.6),
            (ticks, rgb('6d7b86'), 0.2), (pads, rgb('b7ece2'), 0.45)]


def general_surgery(p):
    # A scalpel on the diagonal with the set's little gold sparkle.
    q = turn(p, rz=42, c=(0.02, -0.02, 0))
    handle = capsule(q * np.array((1, 1, 1.7), np.float32), (-0.92, 0, 0), (0.0, 0, 0), 0.155, 0.165) / 1.35
    ridges = np.full(len(p), 1e9, np.float32)
    for x in (-0.46, -0.32, -0.18):
        ridges = np.minimum(ridges, capsule(q, (x, -0.085, 0.10), (x, 0.085, 0.10), 0.034))
    neck = rbox(q, np.array((0.14, 0.0, 0), np.float32), (0.17, 0.075, 0.055), 0.04)
    blade = extrude(q, polygon2d(q, [(0.22, 0.10), (0.56, 0.17), (0.82, 0.15), (1.04, 0.05),
                                     (0.93, -0.10), (0.74, -0.21), (0.52, -0.24), (0.34, -0.15),
                                     (0.22, -0.08)]), 0.055, 0.04)
    s = p - np.array((-0.30, 0.40, 0.0), np.float32)
    star2d = ((np.abs(s[:, 0]) / 0.34) ** 0.62 + (np.abs(s[:, 1]) / 0.34) ** 0.62 - 1) * 0.11
    star = extrude(s, star2d, 0.09, 0.04)
    return [(handle, rgb('2fae62'), 0.55), (ridges, rgb('1f8a4a'), 0.4), (np.minimum(neck, blade), rgb('c3d2e0'), 0.95),
            (star, rgb('ffc32b'), 0.6)]


MODELS = {f.__name__: f for f in (gastroenterology, thoracic_pulmonology, bariatric_surgery, general_surgery)}


# ── renderer ───────────────────────────────────────────────────
def render(model):
    scene = lambda p: np.min([d for d, _, _ in model(p)], axis=0)
    span = 1.08
    xs = np.linspace(-span, span, RES, dtype=np.float32)
    gx, gy = np.meshgrid(xs, -xs)
    pos = np.stack([gx.ravel(), gy.ravel(), np.full(RES * RES, 2.0, np.float32)], axis=1)
    hit = np.zeros(RES * RES, bool)
    live = np.arange(RES * RES)
    for _ in range(140):  # orthographic march down -z
        d = scene(pos[live])
        hit[live[d < 0.0012]] = True
        keep = (d >= 0.0012) & (pos[live, 2] > -2.0)
        live = live[keep]
        if not len(live):
            break
        pos[live, 2] -= d[keep] * 0.8

    p = pos[hit]
    e = 0.0016
    n = norm(np.stack([scene(p + np.eye(3, dtype=np.float32)[i] * e) - scene(p - np.eye(3, dtype=np.float32)[i] * e)
                       for i in range(3)], axis=1))
    parts = model(p)
    which = np.argmin([d for d, _, _ in parts], axis=0)
    base = np.array([c for _, c, _ in parts])[which]
    gloss = np.array([g for _, _, g in parts], np.float32)[which][:, None]

    key = norm(np.array((-0.55, 0.75, 0.65), np.float32))
    shadow, t = np.ones(len(p), np.float32), np.full(len(p), 0.03, np.float32)
    for _ in range(28):
        d = scene(p + n * 0.01 + key * t[:, None])
        shadow = np.minimum(shadow, np.clip(9 * d / t, 0, 1))
        t += np.clip(d, 0.02, 0.12)
    occ = np.zeros(len(p), np.float32)
    for i, h in enumerate((0.04, 0.09, 0.17)):
        occ += np.clip(h - scene(p + n * h), 0, None) / h / (i + 1)
    occ = np.clip(1 - 0.42 * occ, 0.35, 1)

    lam = n @ key
    wrap = np.clip((lam + 0.55) / 1.55, 0, 1)
    light = 0.46 + 0.62 * wrap * (0.62 + 0.38 * shadow) + 0.10 * np.clip(n[:, 1], 0, 1)
    col = base * (light * (0.55 + 0.45 * occ))[:, None]
    half = norm(key + np.array((0, 0, 1), np.float32))
    spec = np.clip(n @ half, 0, 1)
    rim = np.clip(1 - n[:, 2], 0, 1) ** 3
    col += gloss * (0.42 * spec ** 26 * (0.4 + 0.6 * shadow))[:, None] + (0.20 * rim)[:, None] * (base * 0.5 + 0.5)

    img = np.zeros((RES * RES, 4), np.float32)
    img[hit, :3] = np.clip(col, 0, 1)
    img[hit, 3] = 1
    obj = Image.fromarray((img.reshape(RES, RES, 4) * 255).astype(np.uint8), 'RGBA')

    # Fit the object into the upper part of the square, leaving room for the
    # contact shadow underneath, as the rest of the set does.
    obj = obj.crop(obj.getbbox())
    scale = min(RES * 0.97 / obj.width, RES * 0.93 / obj.height)
    obj = obj.resize((round(obj.width * scale), round(obj.height * scale)), Image.LANCZOS)
    top = max(int(RES * 0.01), (int(RES * 0.95) - obj.height) // 2)
    canvas = Image.new('RGBA', (RES, RES), (0, 0, 0, 0))
    floor = min(RES - int(RES * 0.045), top + obj.height + int(RES * 0.012))
    w, h = obj.width * 0.34, RES * 0.028
    mask = Image.new('L', (RES, RES), 0)
    ImageDraw.Draw(mask).ellipse((RES / 2 - w, floor - h, RES / 2 + w, floor + h), fill=70)
    ground = Image.new('RGBA', (RES, RES), (90, 90, 105, 0))
    ground.putalpha(mask.filter(ImageFilter.GaussianBlur(RES * 0.018)))
    canvas.alpha_composite(ground)
    canvas.alpha_composite(obj, ((RES - obj.width) // 2, top))
    return canvas.resize((SIZE, SIZE), Image.LANCZOS)


if __name__ == '__main__':
    for name in sys.argv[1:] or MODELS:
        out = OUT / f'{name.replace("_", "-")}.webp'
        render(MODELS[name]).save(out, 'WEBP', quality=92, method=6)
        print(out)
