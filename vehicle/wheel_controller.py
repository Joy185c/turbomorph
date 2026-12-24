"""Wheel rotation math for four independently addressable truck wheels."""
import math


class WheelController:
    ORDER = ("FL", "FR", "RL", "RR")

    def __init__(self, wheel_radius_units: float = 0.95):
        self.wheel_radius_units = wheel_radius_units
        self.angles_rad = [0.0, 0.0, 0.0, 0.0]

    def step(self, speed_cm_s: float, dt: float, scale_cm_per_unit: float) -> list[float]:
        radius_cm = max(self.wheel_radius_units * scale_cm_per_unit, 1e-4)
        delta = (speed_cm_s * dt) / radius_cm
        for i in range(4):
            self.angles_rad[i] += delta
        return self.angles_rad

    def pitch_degrees(self, wheel_index: int) -> float:
        name = self.ORDER[wheel_index]
        deg = math.degrees(self.angles_rad[wheel_index])
        return deg if name[1] == "L" else -deg
