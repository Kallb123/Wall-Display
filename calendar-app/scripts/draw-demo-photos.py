"""Draws the landscapes in test/demo/photos, the stand-ins for family photos in
the README's pictures (test/demo/demo.spec.ts).

They are drawn, not photographed, so the repository holds nobody's pictures and
needs no licence for them. The seeds are fixed, so a rerun gives the same
scenes. Needs numpy and Pillow. Run it from calendar-app:

    python3 scripts/draw-demo-photos.py
"""
import os
import sys

import numpy as np
from PIL import Image, ImageFilter

OUT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'test', 'demo', 'photos')


def rgb(code):
    return np.array([int(code[i:i + 2], 16) for i in (1, 3, 5)], dtype=np.float32)


def noise(rng, length, scale, octaves, rough=0.5):
    """Fractal noise along a line, about -1 to 1: bumps `scale` px wide, with finer ones on top."""
    total, x = np.zeros(length, np.float32), np.arange(length)
    for octave in range(octaves):
        step = max(scale / 2 ** octave, 2)
        points = rng.uniform(-1, 1, int(length / step) + 3)
        at = x / step
        i = at.astype(int)
        t = at - i
        t = t * t * (3 - 2 * t) if octave < 2 else t
        total += (points[i] * (1 - t) + points[i + 1] * t) * rough ** octave
    return total


def clouds(rng, w, h, stretch):
    """Soft streaks of cloud, 0 to 1."""
    total = np.zeros((h, w), np.float32)
    for octave in range(5):
        cells = 3 * 2 ** octave
        grid = Image.fromarray(rng.uniform(0, 255, (cells * 2 + 1, max(2, cells * w // (h * stretch)) + 1)).astype(np.uint8))
        total += np.asarray(grid.resize((w, h), Image.BICUBIC), np.float32) / 255 * 0.55 ** octave
    total = (total - total.min()) / (total.max() - total.min())
    return np.clip((total - 0.48) * 2.6, 0, 1)


def draw(name, w, h, seed, sky, sun, glow, haze, near, water=None, stars=False, ridges=6, first=0.42, peak=0.17):
    """Ridges fading into the haze under a sky, and with `water` (the height it starts at) their reflection."""
    rng = np.random.default_rng(seed)
    y, x = np.mgrid[0:h, 0:w].astype(np.float32)
    level = y[:, 0] / h
    stops = np.linspace(0, 0.62, len(sky))
    column = np.stack([np.interp(level, stops, [rgb(code)[c] for code in sky]) for c in range(3)], 1)
    image = np.repeat(column[:, None, :], w, 1)

    if stars:
        for _ in range(900):
            sx, sy = rng.integers(0, w), int(rng.uniform(0, 0.45) ** 1.2 * h)
            image[sy:sy + (2 if rng.random() > 0.8 else 1), sx:sx + 1] += rng.uniform(60, 190) * (1 - sy / (0.5 * h))
    distance = np.hypot(x - sun[0] * w, (y - sun[1] * h) * 1.25) / h
    cover = clouds(rng, w, h, 3) * np.clip(1.15 - level / 0.5, 0, 1)[:, None]
    lit = np.exp(-distance * 2.2)[..., None]
    cloud = rgb(haze) * (1 - lit) + rgb(glow) * lit
    image += (cloud - image) * (cover * 0.6)[..., None]
    image += (rgb(glow) - image) * np.clip(np.exp(-distance * 3.4) * 0.95, 0, 1)[..., None]
    image += (rgb('#fffbe8') - image) * np.clip((0.036 - distance) * 160, 0, 1)[..., None]

    bottom = water or 1.0
    for ridge in range(ridges):
        depth = ridge / (ridges - 1)
        base = first + (bottom - first - 0.015) * depth ** 1.15
        shape = noise(rng, w, w * (0.30 - 0.1 * depth), 9, 0.47)
        top = (base - peak * (1 - 0.72 * depth) * (0.35 + shape * 0.62)) * h
        colour = rgb(haze) * (1 - depth) ** 1.1 + rgb(near) * (1 - (1 - depth) ** 1.1)
        if depth > 0.55:  # near enough for the trees to show
            spacing = int(7 + 15 * depth)
            for tree in range(0, w, spacing):
                at = tree + rng.integers(-spacing // 2, spacing // 2 + 1)
                tall = rng.uniform(0.35, 1) * h * 0.05 * depth
                half = int(tall * 0.24) + 1
                lo, hi = max(at - half, 0), min(at + half, w)
                if lo >= hi:
                    continue
                reach = 1 - np.abs(np.arange(lo, hi) - at) / half
                jag = rng.uniform(0.82, 1, hi - lo)
                top[lo:hi] = np.minimum(top[lo:hi], top[min(max(at, 0), w - 1)] + tall * 0.25 - tall * reach * jag)
        below = y - top[None, :]
        mask = np.clip(below + 0.5, 0, 1)[..., None]
        mist = np.clip(below / (h * 0.16), 0, 1)[..., None] * (0.62 * (1 - depth) + 0.08)
        body = colour + (rgb(haze) * 0.55 + rgb(glow) * 0.45 - colour) * mist
        body = body + (rgb(glow) - body) * (np.exp(-distance * 3) * 0.42 * (1 - 0.75 * depth))[..., None]
        image += (body - image) * mask

    if water:
        line = int(water * h)
        rows = np.arange(line, h)
        away = (rows - line) / (h - line)
        source = np.clip(line - (rows - line) * 1.05, 0, line - 1).astype(int)
        flipped = image[source].copy()
        for i, row in enumerate(rows):  # the ripples, wider the nearer they are
            flipped[i] = np.roll(flipped[i], int(np.sin(row * 0.9 / (1 + away[i] * 3)) * (1 + 16 * away[i]) + rng.normal(0, 1 + 3 * away[i])), axis=0)
        soft = np.asarray(Image.fromarray(np.clip(flipped, 0, 255).astype(np.uint8)).filter(ImageFilter.BoxBlur(3)), np.float32)
        image[line:] = soft * (0.9 - 0.42 * away)[:, None, None] + rgb(near) * (0.06 + 0.2 * away)[:, None, None]
        image[line - 2:line + 2] += 14

    image *= (1 - 0.32 * np.clip(np.hypot((x / w - 0.5) * 1.25, y / h - 0.5) - 0.32, 0, 1))[..., None]
    image += rng.normal(0, 2.2, (h, w, 1))
    os.makedirs(OUT, exist_ok=True)
    Image.fromarray(np.clip(image, 0, 255).astype(np.uint8)).save(os.path.join(OUT, name), quality=86)


draw('lake.jpg', 2560, 1440, 11, ['#3f6f9f', '#86a9c0', '#f0c999', '#f7b778'], (0.64, 0.34), '#ffd9a0', '#b9b4bd', '#16262b', water=0.66)
draw('forest.jpg', 1600, 2000, 5, ['#6fa3b8', '#a9c8c9', '#e9e2c4', '#f4e3b5'], (0.3, 0.2), '#fff0c4', '#a9c0bd', '#17322b', ridges=7, first=0.36)
draw('dusk.jpg', 2560, 1440, 23, ['#141a3c', '#3a2f63', '#a4517a', '#f0906a'], (0.27, 0.5), '#ffb37e', '#8a5a86', '#100f24', stars=True, first=0.5, peak=0.2)
