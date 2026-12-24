"""Coordinate mapper between camera pixels, tabletop plane (cm), and 3D world space."""
from calibration.homography import PlanePose


class CoordinateMapper:
    def __init__(self, pose: PlanePose):
        self.pose = pose

    def image_to_table(self, px: float, py: float) -> tuple[float, float]:
        return self.pose.pixel_to_table(px, py)

    def table_to_image(self, x_cm: float, y_cm: float, z_cm: float = 0.0) -> tuple[float, float]:
        return self.pose.table_to_pixel(x_cm, y_cm, z_cm)

    def image_to_world3d(self, px: float, py: float) -> tuple[float, float, float]:
        x, y = self.pose.pixel_to_table(px, py)
        return x, y, 0.0
