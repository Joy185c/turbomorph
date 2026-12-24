"""Neon glow rendering with OpenCV: white-hot core + coloured body + soft outer glow.

The wide glow is computed at half resolution (blur is the expensive part) and scaled back up;
the sharp body and core stay at full resolution so the line edges remain crisp.
"""
import cv2
import numpy as np

_K3 = np.ones((3, 3), np.uint8)


def composite(frame, mask, color, fade=1.0):
    """Blend a glowing version of `mask` (uint8 0/255) onto BGR `frame`; returns a new image."""
    h, w = mask.shape
    small = cv2.resize(mask, (w // 2, h // 2), interpolation=cv2.INTER_AREA).astype(np.float32) / 255.0
    g = cv2.GaussianBlur(small, (0, 0), 4) * 1.3 + cv2.GaussianBlur(small, (0, 0), 9) * 1.0
    glow = cv2.resize(np.clip(g, 0, 1), (w, h), interpolation=cv2.INTER_LINEAR)
    body = cv2.GaussianBlur(mask, (0, 0), 1.1).astype(np.float32) / 255.0
    core = cv2.GaussianBlur(cv2.erode(mask, _K3), (0, 0), 0.8).astype(np.float32) / 255.0

    col = np.array(color, np.float32).reshape(1, 1, 3)
    white = np.array([255, 250, 235], np.float32).reshape(1, 1, 3)
    out = frame.astype(np.float32)
    out += (glow * 0.85 * fade)[..., None] * col                        # outer glow adds light
    b = (body * fade)[..., None]
    out = out * (1 - b) + col * b                                        # coloured line body
    c = (core * 0.85 * fade)[..., None]
    out = out * (1 - c) + white * c                                      # bright inner core
    return np.clip(out, 0, 255).astype(np.uint8)


def make_glow(mask, color, fade=1.0):
    """Return (BGR layer, alpha) for the drawing alone on black."""
    layer = composite(np.zeros((*mask.shape, 3), np.uint8), mask, color, fade)
    alpha = np.clip(layer.max(axis=2).astype(np.float32) / 255.0, 0, 1)
    return layer, alpha
