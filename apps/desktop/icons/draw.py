"""Draws the icon of the app: a stone on its way up a slope. No tool beside Python is needed.

`python3 apps/desktop/icons/draw.py` writes `src-tauri/icons/icon.png` (the app) and `menu.png`
(the menu bar: black with clear parts, so that the system gives it the colour of the bar).
"""

from __future__ import annotations

import math
import struct
import zlib
from pathlib import Path

HERE = Path(__file__).resolve().parent
PLACE = HERE.parent / "src-tauri" / "icons"
Point = tuple[float, float]
Colour = tuple[int, int, int]
TOP: Colour = (38, 50, 66)
BOTTOM: Colour = (17, 24, 34)
SLOPE: Colour = (122, 140, 160)
STONE: Colour = (242, 178, 74)


def rounded(at: Point, half: float, radius: float) -> float:
    """The distance to the edge of a square with round corners, below zero inside it."""
    x, y = abs(at[0] - 0.5) - half + radius, abs(at[1] - 0.5) - half + radius
    return math.hypot(max(x, 0), max(y, 0)) + min(max(x, y), 0) - radius


def segment(at: Point, one: Point, other: Point, width: float) -> float:
    along = (other[0] - one[0], other[1] - one[1])
    to = (at[0] - one[0], at[1] - one[1])
    share = (to[0] * along[0] + to[1] * along[1]) / (along[0] ** 2 + along[1] ** 2)
    share = min(max(share, 0), 1)
    return math.hypot(to[0] - share * along[0], to[1] - share * along[1]) - width / 2


def cover(distance: float, size: int) -> float:
    """How much of the point lies inside, for a soft edge of one point."""
    return min(max(0.5 - distance * size, 0), 1)


def png(size: int, points: bytes) -> bytes:
    rows = b"".join(b"\0" + points[row * size * 4 : (row + 1) * size * 4] for row in range(size))
    head = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    parts = ((b"IHDR", head), (b"IDAT", zlib.compress(rows, 9)), (b"IEND", b""))
    return b"\x89PNG\r\n\x1a\n" + b"".join(
        struct.pack(">I", len(body)) + name + body + struct.pack(">I", zlib.crc32(name + body))
        for name, body in parts
    )


def mixed(under: Colour, over: Colour, share: float) -> Colour:
    red, green, blue = (round(a + (b - a) * share) for a, b in zip(under, over, strict=True))
    return red, green, blue


def app_icon(size: int) -> bytes:
    points = bytearray()
    for row in range(size):
        for column in range(size):
            at = ((column + 0.5) / size, (row + 0.5) / size)
            colour = mixed(TOP, BOTTOM, at[1])
            slope = segment(at, (0.24, 0.74), (0.77, 0.45), 0.052)
            colour = mixed(colour, SLOPE, cover(slope, size))
            stone = math.hypot(at[0] - 0.475, at[1] - 0.425) - 0.142
            colour = mixed(colour, STONE, cover(stone, size))
            alpha = cover(rounded(at, 0.4, 0.18), size)
            points += bytes((*colour, round(255 * alpha)))
    return png(size, bytes(points))


def menu_icon(size: int) -> bytes:
    points = bytearray()
    for row in range(size):
        for column in range(size):
            at = ((column + 0.5) / size, (row + 0.5) / size)
            slope = segment(at, (0.12, 0.88), (0.9, 0.5), 0.1)
            stone = math.hypot(at[0] - 0.42, at[1] - 0.38) - 0.23
            points += bytes((0, 0, 0, round(255 * cover(min(slope, stone), size))))
    return png(size, bytes(points))


if __name__ == "__main__":
    PLACE.mkdir(exist_ok=True)
    (PLACE / "icon.png").write_bytes(app_icon(1024))
    (PLACE / "menu.png").write_bytes(menu_icon(44))
