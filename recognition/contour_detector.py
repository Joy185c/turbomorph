"""Contour utilities: turn the stroke mask into shapes we can reason about."""
import math

import cv2
import numpy as np


def clean_mask(mask, min_area=30):
    """Close tiny gaps between strokes and remove specks."""
    k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
    m = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, k)
    _, m = cv2.threshold(m, 127, 255, cv2.THRESH_BINARY)
    n, labels, stats, _ = cv2.connectedComponentsWithStats(m, connectivity=8)
    out = np.zeros_like(m)
    for i in range(1, n):
        if stats[i, cv2.CC_STAT_AREA] >= min_area:
            out[labels == i] = 255
    return out


def circularity(contour):
    area = cv2.contourArea(contour)
    per = cv2.arcLength(contour, True)
    return 0.0 if per == 0 else 4 * math.pi * area / (per * per)


def find_contours(mask):
    """Return (contours, hierarchy) with holes as children (RETR_CCOMP)."""
    res = cv2.findContours(mask, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_SIMPLE)
    contours, hier = res[-2], res[-1]
    return list(contours), (hier[0] if hier is not None else np.zeros((0, 4), int))


def drawing_bbox(mask):
    ys, xs = np.nonzero(mask)
    if len(xs) == 0:
        return None
    return int(xs.min()), int(ys.min()), int(xs.max() - xs.min() + 1), int(ys.max() - ys.min() + 1)
