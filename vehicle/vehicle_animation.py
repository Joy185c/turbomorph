"""Transformation timing and spawn scale/alpha curves for the vehicle appearance sequence."""


def smoothstep(edge0: float, edge1: float, x: float) -> float:
    t = min(max((x - edge0) / max(edge1 - edge0, 1e-6), 0.0), 1.0)
    return t * t * (3.0 - 2.0 * t)


def transform_envelope(elapsed_s: float) -> tuple[float, float, float]:
    """Return (sketch_fade, truck_alpha, truck_scale_factor) over the 1.6s transform sequence."""
    sketch_fade = 1.0 - smoothstep(0.1, 1.2, elapsed_s)
    k = smoothstep(0.5, 1.5, elapsed_s)
    truck_alpha = k
    truck_scale = 0.55 + 0.45 * (1.0 - (1.0 - k) ** 3)
    return sketch_fade, truck_alpha, truck_scale
