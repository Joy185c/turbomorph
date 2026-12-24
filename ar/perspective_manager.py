"""Computes Panda3D lens and camera matrix parameters from an OpenCV PlanePose."""
from calibration.homography import PlanePose


def configure_panda_lens(lens, K, image_size: tuple[int, int]) -> None:
    w, h = image_size
    lens.setFilmSize(w, h)
    lens.setFocalLength(float(K[1, 1]))
    lens.setFilmOffset(float(K[0, 2] - w / 2.0), float(-(K[1, 2] - h / 2.0)))


def panda_camera_basis(pose: PlanePose):
    """Return (position_xyz, right_vec, forward_vec, up_vec) in world cm."""
    return pose.camera_position(), *pose.camera_axes()
