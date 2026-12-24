"""Small helpers for creating Panda3D textures from NumPy arrays."""
import numpy as np
from panda3d.core import SamplerState, Texture


def texture_from_rgba(arr, name="tex"):
    """arr: (h, w, 4) uint8 RGBA, row 0 = top of the image."""
    h, w = arr.shape[:2]
    tex = Texture(name)
    tex.setup2dTexture(w, h, Texture.T_unsigned_byte, Texture.F_rgba8)
    tex.setRamImageAs(np.ascontiguousarray(arr[::-1]).tobytes(), "RGBA")
    tex.setMinfilter(SamplerState.FT_linear)
    tex.setMagfilter(SamplerState.FT_linear)
    tex.setWrapU(SamplerState.WM_clamp)
    tex.setWrapV(SamplerState.WM_clamp)
    return tex


def radial_blob(size=128, power=2.0, color=(255, 255, 255)):
    """Soft round blob: alpha 1 in the centre fading to 0 at the edge."""
    y, x = np.mgrid[0:size, 0:size].astype(np.float32)
    r = np.hypot(x - size / 2 + 0.5, y - size / 2 + 0.5) / (size / 2)
    a = np.clip(1 - r, 0, 1) ** power
    out = np.zeros((size, size, 4), np.uint8)
    out[..., :3] = color
    out[..., 3] = (a * 255).astype(np.uint8)
    return out


def shadow_blob(size=128):
    """Multiply-blend contact shadow: white at the edge, dark in the centre (RGBA, alpha 255)."""
    y, x = np.mgrid[0:size, 0:size].astype(np.float32)
    r = np.hypot(x - size / 2 + 0.5, y - size / 2 + 0.5) / (size / 2)
    dark = np.clip(1 - r, 0, 1) ** 1.6                  # 1 in the centre
    v = (255 * (1 - 0.62 * dark)).astype(np.uint8)
    out = np.full((size, size, 4), 255, np.uint8)
    out[..., :3] = v[..., None]
    return out
