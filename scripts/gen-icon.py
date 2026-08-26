#!/usr/bin/env python3
"""Generate the Flock icon source image (1024x1024 RGBA PNG, no external deps).

Design: deep-blue vertical gradient rounded square, with three white dots in a
triangle arrangement — a minimal "flock / group of members" glyph.
Output: assets/icon-source.png (fed to `tauri icon`).
"""
import os
import struct
import sys
import zlib

W = H = 1024
RADIUS = 200          # corner radius of the rounded square
TOP = (77, 107, 254)  # #4D6BFE
BOTTOM = (43, 58, 143)  # #2B3A8F

# (cx, cy, radius) of the three white "member" dots
DOTS = [
    (512, 400, 118),  # top-center (larger)
    (368, 566, 84),   # bottom-left
    (656, 566, 84),   # bottom-right
]


def in_rounded_rect(x: float, y: float) -> bool:
    cx = min(max(x, RADIUS), W - 1 - RADIUS)
    cy = min(max(y, RADIUS), H - 1 - RADIUS)
    dx, dy = x - cx, y - cy
    return dx * dx + dy * dy <= RADIUS * RADIUS


def sample(x: float, y: float):
    """Return (r, g, b, a) at subpixel position, 0/255 scale."""
    if not in_rounded_rect(x, y):
        return (0, 0, 0, 0)
    t = y / (H - 1)
    r = TOP[0] + (BOTTOM[0] - TOP[0]) * t
    g = TOP[1] + (BOTTOM[1] - TOP[1]) * t
    b = TOP[2] + (BOTTOM[2] - TOP[2]) * t
    for dx, dy, dr in DOTS:
        if (x - dx) ** 2 + (y - dy) ** 2 <= dr * dr:
            r, g, b = 255.0, 255.0, 255.0
            break
    return (r, g, b, 255)


def main() -> int:
    out = os.path.join(os.path.dirname(__file__), "..", "assets", "icon-source.png")
    os.makedirs(os.path.dirname(out), exist_ok=True)

    raw = bytearray()
    for y in range(H):
        raw.append(0)  # filter: None
        for x in range(W):
            # 2x2 supersampling for anti-aliased edges
            rs = gs = bs = asum = 0
            n = 0
            for sy in (0.25, 0.75):
                for sx in (0.25, 0.75):
                    r, g, b, a = sample(x + sx, y + sy)
                    rs += r
                    gs += g
                    bs += b
                    asum += a
                    n += 1
            raw.append(int(rs / n + 0.5))
            raw.append(int(gs / n + 0.5))
            raw.append(int(bs / n + 0.5))
            raw.append(int(asum / n + 0.5))

    def chunk(typ: bytes, data: bytes) -> bytes:
        c = struct.pack(">I", len(data)) + typ + data
        return c + struct.pack(">I", zlib.crc32(typ + data) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", W, H, 8, 6, 0, 0, 0)
    png = (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", zlib.compress(bytes(raw), 9))
        + chunk(b"IEND", b"")
    )
    with open(out, "wb") as f:
        f.write(png)
    print(f"wrote {out} ({os.path.getsize(out)} bytes)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
