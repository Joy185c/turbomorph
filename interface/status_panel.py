"""Status panel formatting helpers for live telemetry rows."""
from typing import Optional, Tuple


def format_finger_coords(xy: Optional[Tuple[int, int]]) -> str:
    return f"X {xy[0]}    Y {xy[1]}" if xy is not None else "X -    Y -"


def format_fps_line(render_fps: float, cam_fps: float) -> str:
    return f"Render {render_fps:4.0f} fps    Camera {cam_fps:4.0f} fps"
