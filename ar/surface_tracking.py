"""Exponential smoothing of marker-derived camera poses."""
from calibration.homography import PlanePose


class SurfaceTracker:
    def __init__(self, alpha: float = 0.35):
        self.alpha = alpha
        self.pose: PlanePose | None = None

    def update(self, new_pose: PlanePose) -> PlanePose:
        if self.pose is None:
            self.pose = new_pose
            return new_pose
        a = self.alpha
        rvec = (1.0 - a) * self.pose.rvec + a * new_pose.rvec
        tvec = (1.0 - a) * self.pose.tvec + a * new_pose.tvec
        self.pose = PlanePose(new_pose.K, new_pose.dist, rvec, tvec)
        return self.pose
