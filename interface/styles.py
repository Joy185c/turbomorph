"""Visual style constants for the TURBO interface (dark graphite, one blue accent)."""
from pathlib import Path

from PIL import ImageFont

# Colours (RGB). Chrome is neutral graphite; the blue accent is only used for the primary action
# and active state, so the camera content is the most colourful thing on screen.
BG = (14, 16, 19)
PANEL = (20, 23, 27)
SURFACE = (28, 32, 37)
SURFACE_HOVER = (38, 43, 49)
HAIRLINE = (42, 47, 54)
TEXT = (232, 234, 237)
TEXT_2 = (154, 160, 166)
TEXT_MUTED = (107, 113, 120)
ACCENT = (0, 168, 255)
ACCENT_TEXT = (6, 14, 20)
OK = (92, 200, 140)
WARN = (232, 178, 76)
ERR = (236, 100, 96)

FONT_DIR = Path("C:/Windows/Fonts")
_cache = {}


def font(size, bold=False):
    key = (size, bold)
    if key not in _cache:
        for name in (("segoeuib.ttf" if bold else "segoeui.ttf"), "arialbd.ttf" if bold else "arial.ttf"):
            try:
                _cache[key] = ImageFont.truetype(str(FONT_DIR / name), size)
                break
            except OSError:
                continue
        else:
            _cache[key] = ImageFont.load_default()
    return _cache[key]


SWATCHES = {
    "Electric blue": (0, 168, 255),
    "Amber": (255, 200, 40),
    "Green": (90, 230, 120),
    "Magenta": (220, 90, 255),
    "White": (255, 255, 255),
}
# note: values above are RGB for the UI; drawing colour is converted to BGR by the app.
