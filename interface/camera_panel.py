"""Camera viewport layout calculation within the main application window."""


def compute_camera_viewport(area_w: int, area_h: int, cam_aspect: float) -> tuple[int, int, int, int]:
    """Fit a camera image of `cam_aspect` inside `(area_w, area_h)` with centered letterboxing."""
    if area_w / max(area_h, 1) > cam_aspect:
        ch = area_h
        cw = int(ch * cam_aspect)
    else:
        cw = area_w
        ch = int(cw / max(cam_aspect, 1e-6))
    cx = (area_w - cw) // 2
    cy = (area_h - ch) // 2
    return cx, cy, cw, ch
