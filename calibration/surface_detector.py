"""Tabletop surface boundary definition and containment checks."""
import numpy as np

import config
from calibration.homography import PlanePose


class SurfaceDetector:
    def __init__(self, width_cm: float = config.TABLE_WIDTH_CM, depth_cm: float = config.TABLE_DEPTH_CM):
        self.width_cm = width_cm
        self.depth_cm = depth_cm

    def bounds(self) -> tuple[float, float, float, float]:
        return (-self.width_cm / 2, self.width_cm / 2, -self.depth_cm / 2, self.depth_cm / 2)

    def world_corners(self) -> np.ndarray:
        x0, x1, y0, y1 = self.bounds()
        return np.array([[x0, y0, 0.0], [x1, y0, 0.0], [x1, y1, 0.0], [x0, y1, 0.0]], dtype=np.float64)

    def project_boundary(self, pose: PlanePose) -> np.ndarray:
        return np.array([pose.table_to_pixel(x, y, 0.0) for x, y, _ in self.world_corners()], dtype=np.float64)
