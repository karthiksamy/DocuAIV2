"""
Clean up scanned pages before OCR: straighten, even out yellowed or stained
paper, darken faded ink and remove specks. Pages that are already good are left
alone. Uses only Pillow and numpy, which every worker image already has.
"""
from typing import List, Optional, Tuple

import numpy as np
from PIL import Image, ImageFilter, ImageOps

MAX_SKEW = 6.0        # degrees searched either way
_MIN_SKEW = 0.3       # smaller tilts do not affect OCR
_INK = 160            # darker than this counts as ink once the paper is white


def _paper(gray: Image.Image) -> Image.Image:
    """Brightness of the paper behind the writing."""
    small = gray.resize((max(1, gray.width // 8), max(1, gray.height // 8)), Image.BOX)
    small = small.filter(ImageFilter.MaxFilter(9)).filter(ImageFilter.GaussianBlur(5))
    return small.resize(gray.size, Image.BILINEAR)


def _skew(gray: Image.Image) -> float:
    """Rotation in degrees that makes the text lines horizontal."""
    scale = min(1.0, 1000 / max(gray.size))
    small = gray.resize((max(1, int(gray.width * scale)), max(1, int(gray.height * scale))), Image.BOX)
    ink = Image.fromarray(((np.asarray(small) < 200) * 255).astype(np.uint8))

    def sharpness(angle: float) -> float:
        rows = np.asarray(ink.rotate(angle, Image.BILINEAR), dtype=np.float32).sum(axis=1)
        return float((np.diff(rows) ** 2).sum())

    level = sharpness(0)
    if not level:
        return 0.0
    best = max(np.arange(-MAX_SKEW, MAX_SKEW + 0.01, 0.5), key=sharpness)
    best = max(np.arange(best - 0.4, best + 0.41, 0.1), key=sharpness)
    # A best angle at the limit, or a weak one, is a drawing or photo rather than tilted text
    if abs(best) >= MAX_SKEW or sharpness(best) < level * 1.1:
        return 0.0
    return float(best)


def _dots(arr: np.ndarray) -> np.ndarray:
    """Dark pixels in specks of at most 3x3 with only paper around them, never part of a letter."""
    ink = arr < _INK
    total = np.pad(ink, 3).astype(np.int32).cumsum(0).cumsum(1)
    height, width = arr.shape

    def count(reach: int) -> np.ndarray:    # ink in the square around each pixel
        lo, hi = 2 - reach, 3 + reach
        return (total[hi:hi + height, hi:hi + width] - total[lo:lo + height, hi:hi + width]
                - total[hi:hi + height, lo:lo + width] + total[lo:lo + height, lo:lo + width])

    return ink & (count(1) == count(2))


def clean_scan(img: Image.Image) -> Tuple[Optional[Image.Image], List[str]]:
    """(cleaned greyscale page, what was done), or (None, []) if nothing was needed."""
    gray = img.convert("L")
    paper = _paper(gray)
    paper_arr = np.asarray(paper, dtype=np.float32)
    done: List[str] = []

    if paper_arr.mean() < 225 or paper_arr.std() > 12:
        flat = np.asarray(gray, dtype=np.float32) / np.maximum(paper_arr, 60) * 255
        gray = Image.fromarray(np.clip(flat, 0, 255).astype(np.uint8))
        done.append("background")

    smooth = gray.filter(ImageFilter.MedianFilter(3))
    darkest = float(np.percentile(np.asarray(smooth), 0.5))
    if 90 < darkest < 215:      # above that the page is blank: nothing to darken
        def darken(page: Image.Image) -> Image.Image:
            arr = (np.asarray(page, dtype=np.float32) - darkest) / (240 - darkest) * 255
            return Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8))
        gray, smooth = darken(gray), darken(smooth)
        done.append("faded")

    arr = np.array(gray)
    dots = _dots(arr)
    if dots.mean() > 0.0005:
        arr[dots] = 255
        arr[_dots(arr)] = 255   # dots that had another dot next to them
        gray = Image.fromarray(arr)
        done.append("specks")

    angle = _skew(gray)
    if abs(angle) >= _MIN_SKEW:
        gray = gray.rotate(angle, Image.BICUBIC, expand=True, fillcolor=255)
        done.append(f"tilt {angle:+.1f}")

    return (gray, done) if done else (None, [])


def has_ink(img: Image.Image) -> bool:
    """False for a blank page."""
    gray = ImageOps.autocontrast(img.convert("L").filter(ImageFilter.MedianFilter(3)))
    return float((np.asarray(gray) < 100).mean()) > 0.003 and np.asarray(img.convert("L")).std() > 5
