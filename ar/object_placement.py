"""Maps recognized 2D vehicle drawings to 3D tabletop placements."""
import math
from typing import Optional

from ar.ar_manager import MODEL_WHEELBASE_UNITS, Placement
from calibration.homography import PlanePose
from recognition.vehicle_detector import VehicleResult


def compute_object_placement(pose: PlanePose, rec: VehicleResult) -> Optional[Placement]:
    if not rec.recognized or len(rec.wheels) < 2:
        return None
    a, b = rec.wheels[0], rec.wheels[1]
    ax, ay = pose.pixel_to_table(a.cx, a.cy + a.r)
    bx, by = pose.pixel_to_table(b.cx, b.cy + b.r)
    mx, my = (ax + bx) / 2.0, (ay + by) / 2.0
    dx, dy = bx - ax, by - ay
    dist = math.hypot(dx, dy)
    if dist < 1e-6:
        return None
    fx, fy = rec.facing * dx / dist, rec.facing * dy / dist
    heading = math.degrees(math.atan2(-fx, fy))
    scale = float(min(max(dist / MODEL_WHEELBASE_UNITS, 1.2), 5.0))
    return Placement(mx, my, heading, scale)
