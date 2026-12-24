"""Tabletop boundary collision checks and clamping."""


def clamp_to_bounds(x: float, y: float, bounds: tuple[float, float, float, float]) -> tuple[float, float, bool]:
    """Clamp (x, y) to (xmin, xmax, ymin, ymax). Returns (clamped_x, clamped_y, hit_edge)."""
    x0, x1, y0, y1 = bounds
    inside = (x0 <= x <= x1) and (y0 <= y <= y1)
    cx = min(max(x, x0), x1)
    cy = min(max(y, y0), y1)
    return cx, cy, not inside
