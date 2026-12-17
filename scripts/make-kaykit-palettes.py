"""Create unified Japanese-inspired palette variants for the CC0 KayKit adventurer textures.
Original: CC0 KayKit Character Pack: Adventurers (Kay Lousberg). Only their base color textures are remapped.
"""
import os, colorsys
import numpy as np
from PIL import Image

SRC = '.tmp/kaytex'
OUT = 'public/models/kaykit/palette'
os.makedirs(OUT, exist_ok=True)

def rgb_to_hsv(a):
    mx = a.max(axis=-1); mn = a.min(axis=-1); d = mx - mn
    r, g, b = a[..., 0], a[..., 1], a[..., 2]
    h = np.zeros_like(mx)
    mask = d > 1e-6
    rc = np.where(mask, (mx - r) / np.where(mask, d, 1), 0)
    gc = np.where(mask, (mx - g) / np.where(mask, d, 1), 0)
    bc = np.where(mask, (mx - b) / np.where(mask, d, 1), 0)
    h = np.where(mx == r, bc - gc, np.where(mx == g, 2.0 + rc - bc, 4.0 + gc - rc))
    h = (h / 6.0) % 1.0
    s = np.where(mx > 1e-6, d / np.where(mx > 1e-6, mx, 1), 0)
    return h, s, mx

def hsv_to_rgb(h, s, v):
    i = np.floor(h * 6.0).astype(int) % 6
    f = h * 6.0 - np.floor(h * 6.0)
    p = v * (1 - s); q = v * (1 - s * f); t = v * (1 - s * (1 - f))
    r = np.choose(i, [v, q, p, p, t, v]); g = np.choose(i, [t, v, v, q, p, p]); b = np.choose(i, [p, p, t, v, v, q])
    return np.stack([r, g, b], axis=-1)

def gradient(v, stops, colors):
    """v in 0..1 -> piecewise linear RGB gradient; stops sorted 0..1, colors hex strings"""
    cs = [np.array([int(c[i:i+2], 16) for i in (1, 3, 5)], dtype=float) / 255.0 for c in colors]
    out = np.zeros(v.shape + (3,))
    for ch in range(3):
        out[..., ch] = np.interp(v, stops, [c[ch] for c in cs])
    return out

def recolor(model, data, variant='a'):
    a = data[..., :3].astype(float) / 255.0
    h, s, v = rgb_to_hsv(a)
    hd = h * 360.0
    out = a.copy()
    # helper: map mask to gradient target based on source value (keeps form shading)
    def paint(mask, stops, colors):
        target = gradient(np.clip(v, 0, 1), stops, colors)
        out[mask] = target[mask]

    if model == 'Knight':
        # steel / silver armor -> lacquered indigo-steel with warm steel highlights
        gray = (s < 0.16)
        if variant == 'a':
            paint(gray, [0.05, 0.25, 0.5, 0.7, 0.95], ['#0d1020', '#1f2940', '#3d4d70', '#7f91b8', '#e7edff'])
        else:
            paint(gray, [0.05, 0.25, 0.5, 0.7, 0.95], ['#120d16', '#2a1b2e', '#4b2c3a', '#8a6a6a', '#f5e4d0'])
        # red cloth / trims -> crimson lacquer (a) or gold (b)
        red = (hd > 335) | (hd < 22)
        red &= (s > 0.45)
        if variant == 'a':
            paint(red, [0.1, 0.4, 0.65, 0.9], ['#4a0b17', '#7c1424', '#c52335', '#ff6a6a'])
        else:
            paint(red, [0.1, 0.4, 0.65, 0.9], ['#3a2808', '#7c5a14', '#c9972d', '#ffe08a'])
        # leather brown -> dark burgundy
        leather = (hd > 8) & (hd < 42) & (s > 0.3) & (v < 0.82)
        p_leather = gradient(np.clip(v, 0, 1), [0.05, 0.3, 0.6, 0.9], ['#1b0c12', '#3c1722', '#6a2530', '#a8504f'])
        out[leather] = p_leather[leather]
    elif model == 'Rogue':
        # green tunic -> red-and-white shrine-maiden silk
        green = (hd > 70) & (hd < 176) & (s > 0.22)
        if variant == 'a':
            paint(green, [0.05, 0.3, 0.46, 0.58, 0.72, 1.0], ['#5c1024', '#8a1a33', '#b72a44', '#e98597', '#fff1ec', '#ffffff'])
        else:
            paint(green, [0.05, 0.3, 0.46, 0.58, 0.72, 1.0], ['#400a16', '#6b1024', '#96203a', '#c94a60', '#f7dfe2', '#ffffff'])
        # teal accents -> antique gold
        teal = (hd >= 176) & (hd < 200) & (s > 0.4)
        paint(teal, [0.2, 0.5, 0.8], ['#4a3510', '#a0792c', '#f6da8a'])
        # silver-grey metal -> warm ivory / soft steel
        gray = (s < 0.14)
        if variant == 'a':
            paint(gray, [0.1, 0.35, 0.6, 0.9], ['#2a1c24', '#54424a', '#a68e90', '#fff1e4'])
        else:
            paint(gray, [0.1, 0.35, 0.6, 0.9], ['#1f1a2e', '#433a5e', '#9386b2', '#f7f0ff'])
    elif model == 'Rogue_Hooded':
        green = (hd > 70) & (hd < 176) & (s > 0.22)
        if variant == 'a':
            paint(green, [0.05, 0.28, 0.5, 0.72, 0.94], ['#07151c', '#0c2a34', '#164a57', '#2e7f8d', '#9fe4e4'])
        else:
            paint(green, [0.05, 0.28, 0.5, 0.72, 0.94], ['#140b1c', '#291735', '#472a5c', '#7a4f98', '#d6b4f2'])
        teal = (hd >= 176) & (hd < 200) & (s > 0.4)
        paint(teal, [0.2, 0.5, 0.8], ['#3a2a10', '#8e6c26', '#f0d484'])
        # browns -> dark leather
        leather = (hd > 5) & (hd < 42) & (s > 0.3)
        # keep skin out: skin is bright & lowish saturation
        skin = (v > 0.78) & (s < 0.5)
        leather &= ~skin
        p_leather = gradient(np.clip(v, 0, 1), [0.05, 0.3, 0.6, 0.9], ['#0d0d12', '#211e28', '#3d3742', '#70646a'])
        out[leather] = p_leather[leather]
    elif model == 'Mage':
        # purple robe & hat -> deep indigo silk
        if variant == 'a':
            paint((hd > 222) & (hd < 315) & (s > 0.10) & (v < 0.82), [0.05, 0.25, 0.5, 0.7, 0.94], ['#0a0f2a', '#151f4f', '#253d86', '#5072c4', '#c4dcff'])
        else:
            paint((hd > 222) & (hd < 315) & (s > 0.10) & (v < 0.82), [0.05, 0.25, 0.5, 0.7, 0.94], ['#160a26', '#2b164a', '#4b2982', '#8a5ec7', '#e6d0ff'])
        magenta = (hd > 315) | (hd < 5)  # deep magenta binding -> shadow accents
        magenta &= (s > 0.45)
        if variant == 'a':
            paint(magenta, [0.1, 0.4, 0.7, 0.95], ['#3d0a18', '#7a142c', '#c0314c', '#ffb0b0'])
        else:
            paint(magenta, [0.1, 0.4, 0.7, 0.95], ['#6b4a10', '#a07822', '#e3be56', '#fff0b0'])
        # teal / green (orb & trims) -> spirit cyan
        paint(((hd > 60) & (hd < 205) & (s > 0.35)), [0.15, 0.45, 0.72, 0.95], ['#0a2b35', '#155f70', '#33a8bd', '#b0f5ff'])
        # warm orange/yellow trims -> gold
        paint((((hd > 18) & (hd < 60)) & (s > 0.55) & (v > 0.5)), [0.4, 0.65, 0.9, 1.0], ['#5a3d12', '#a67a27', '#e8c05c', '#fff0b5'])
        # dark gray metal -> silver-white; light gray -> ivory
        if variant == 'a':
            paint((s < 0.10) & (v < 0.5), [0.05, 0.3, 0.6, 0.9], ['#14121e', '#332d44', '#706a88', '#e8e4f5'])
        else:
            paint((s < 0.10) & (v < 0.5), [0.05, 0.3, 0.6, 0.9], ['#1b130d', '#43321f', '#92764c', '#f5e6c2'])
    elif model == 'Barbarian':
        # blue tunic -> oxblood lacquer
        if variant == 'a':
            paint((hd > 185) & (hd < 235) & (s > 0.15), [0.1, 0.35, 0.6, 0.85], ['#250a10', '#521320', '#8d1f2e', '#e2635c'])
        else:
            paint((hd > 185) & (hd < 235) & (s > 0.15), [0.1, 0.35, 0.6, 0.85], ['#1c1408', '#46320f', '#7d5a1d', '#d9ae54'])
        # skin -> crimson oni skin
        skin = (hd > 5) & (hd < 42) & (s > 0.12) & (s < 0.52) & (v > 0.74)
        if variant == 'a':
            paint(skin, [0.55, 0.75, 0.88, 0.97], ['#5a1420', '#8e1f2a', '#b52e33', '#dc5748'])
        else:
            paint(skin, [0.55, 0.75, 0.88, 0.97], ['#3f0f16', '#6e1a22', '#a1292e', '#d8503f'])
        # fur & leather browns -> charcoal / obsidian
        fur = (hd > 5) & (hd < 45) & (s > 0.18) & (~skin) & (v < 0.9)
        p_fur = gradient(np.clip(v, 0, 1), [0.05, 0.3, 0.55, 0.75, 0.95], ['#0f0d12', '#211d24', '#3a333c', '#5c5158', '#9a8a8a'])
        out[fur] = p_fur[fur]
        # silver hair/beard? keep grays warm-silver
        gray = (s < 0.14)
        paint(gray, [0.05, 0.3, 0.55, 0.75, 0.95], ['#17141a', '#38404c', '#6b7686', '#b6c0cd', '#f4f7ff'])
    return np.clip(out * 255.0, 0, 255).astype(np.uint8)

models = {'Knight': 'Knight', 'Rogue': 'Rogue', 'Rogue_Hooded': 'Rogue_Hooded', 'Mage': 'Mage', 'Barbarian': 'Barbarian'}
for model in models:
    img = Image.open(os.path.join(SRC, model + '_0.png')).convert('RGB')
    data = np.array(img)
    for variant in ['a', 'b']:
        out = recolor(model, data, variant)
        im = Image.fromarray(out, 'RGB')
        name = f'{model}_{variant}.png'
        im.save(os.path.join(OUT, name))
        print('wrote', name, im.size)
