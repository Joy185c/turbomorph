"""Ground height profile and micro-irregularity bumps for realistic suspension motion."""
import math


def ground_height_cm(x_cm: float, y_cm: float) -> float:
    """Calibrated countertop sits at Z = 0 cm."""
    return 0.0


def ground_bump_signal(distance_cm: float, wheel_index: int) -> float:
    phase = distance_cm * 0.35 + wheel_index * 1.7
    return 0.9 * math.sin(phase * 2.3) + 0.5 * math.sin(phase * 5.1 + wheel_index)
