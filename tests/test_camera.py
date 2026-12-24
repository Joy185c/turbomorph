"""Camera utility, settings, and synthetic camera tests."""
import numpy as np

from camera.camera_settings import CameraSettings
from camera.camera_utils import bgr_to_rgb, normalized_to_pixel, pixel_to_normalized, resize_keep_aspect
from camera.synthetic_camera import SyntheticCamera


def test_camera_settings_defaults():
    s = CameraSettings(width=1280, height=720)
    assert s.resolution == (1280, 720)
    assert abs(s.aspect_ratio - 16 / 9) < 1e-6


def test_normalized_pixel_roundtrip():
    px, py = normalized_to_pixel(0.25, 0.75, 1280, 720)
    assert (px, py) == (320.0, 540.0)
    nx, ny = pixel_to_normalized(px, py, 1280, 720)
    assert (nx, ny) == (0.25, 0.75)


def test_bgr_to_rgb_and_resize():
    frame = np.zeros((720, 1280, 3), dtype=np.uint8)
    frame[:, :, 0] = 255  # pure Blue in BGR
    rgb = bgr_to_rgb(frame)
    assert rgb[0, 0, 2] == 255 and rgb[0, 0, 0] == 0
    small = resize_keep_aspect(frame, 640, 640)
    assert small.shape[:2] == (360, 640)


def test_synthetic_camera_lifecycle():
    cam = SyntheticCamera(width=640, height=360)
    assert cam.start() and cam.running
    fid, frame = cam.read()
    assert fid == 1 and frame.shape == (360, 640, 3)
    cam.stop()
    assert not cam.running
