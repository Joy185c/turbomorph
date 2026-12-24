"""2D raster canvas helper for strokes and binary masks."""
import cv2
import numpy as np

from drawing.drawing_engine import chaikin


class DrawingCanvas:
    def __init__(self, width: int, height: int):
        self.width = width
        self.height = height

    def rasterize(self, strokes, thickness: int = 5) -> np.ndarray:
        mask = np.zeros((self.height, self.width), dtype=np.uint8)
        for s in strokes:
            if len(s) >= 2:
                pts = chaikin(s).astype(np.int32).reshape(-1, 1, 2)
                cv2.polylines(mask, [pts], False, 255, max(thickness, 1), cv2.LINE_AA)
        return mask
