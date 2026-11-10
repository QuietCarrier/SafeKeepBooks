#!/usr/bin/env python3
"""Draw the SafeKeepBooks mark: a navy ledger with a copper spine. No wordmark."""

from __future__ import annotations

import struct
import zlib
from pathlib import Path


def chunk(tag: bytes, data: bytes) -> bytes:
    return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)


def write_png(path: Path, size: int) -> None:
    ink = (28, 36, 43, 255)
    copper = (184, 97, 46, 255)
    cream = (244, 240, 230, 255)
    rows = []
    margin = int(size * 0.08)
    spine = int(size * 0.22)
    for y in range(size):
        row = bytearray([0])  # filter
        for x in range(size):
            if x < margin or y < margin or x >= size - margin or y >= size - margin:
                pixel = (0, 0, 0, 0)
            elif x < margin + spine:
                pixel = copper
            else:
                pixel = ink
                bar_left = margin + spine + int(size * 0.08)
                bar_right = size - margin - int(size * 0.08)
                thickness = max(size // 28, 4)
                gap = int(size * 0.11)
                first = int(size * 0.30)
                for index in range(3):
                    top = first + index * gap
                    if bar_left <= x < bar_right and top <= y < top + thickness:
                        pixel = cream
                        break
            row.extend(pixel)
        rows.append(bytes(row))
    raw = b"".join(rows)
    png = b"\x89PNG\r\n\x1a\n"
    png += chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0))
    png += chunk(b"IDAT", zlib.compress(raw, 9))
    png += chunk(b"IEND", b"")
    path.write_bytes(png)


def main() -> None:
    out = Path(__file__).resolve().parents[1] / "desktop" / "assets"
    out.mkdir(parents=True, exist_ok=True)
    write_png(out / "icon.png", 512)


if __name__ == "__main__":
    main()
