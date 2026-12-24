#!/usr/bin/env python3
"""Generate Daybook Next PWA icons (base icon + mint N badge bottom-right)."""
import os
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def font(sz):
    for p in [
        '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
        '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf',
    ]:
        if os.path.exists(p):
            return ImageFont.truetype(p, sz)
    return ImageFont.load_default()


JOBS = [
    ('public/icon-180.png', 'public/next-icon-180.png', 180),
    ('public/icon-192.png', 'public/next-icon-192.png', 192),
    ('public/icon-512.png', 'public/next-icon-512.png', 512),
    ('public/icon-maskable-512.png', 'public/next-icon-maskable-512.png', 512),
]

for src, dst, size in JOBS:
    im = Image.open(os.path.join(ROOT, src)).convert('RGBA')
    W, H = im.size
    d = ImageDraw.Draw(im)
    bw = int(W * 0.36)
    pad = int(W * 0.055)
    # N badge on the LEFT side (bottom-left) so it is distinct from the stable icon
    x0 = pad
    x1 = x0 + bw
    y1 = H - pad
    y0 = y1 - bw
    r = int(bw * 0.22)
    d.rounded_rectangle([x0, y0, x1, y1], radius=r, fill=(139, 233, 193, 255), outline=(11, 15, 14, 255), width=max(2, int(W * 0.012)))
    f = font(int(bw * 0.72))
    bbox = d.textbbox((0, 0), 'N', font=f)
    tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
    d.text(((x0 + x1) / 2 - tw / 2 - bbox[0], (y0 + y1) / 2 - th / 2 - bbox[1] - int(bw * 0.02)), 'N', font=f, fill=(11, 15, 14, 255))
    im.resize((size, size), Image.LANCZOS).save(os.path.join(ROOT, dst))
    print(dst)
