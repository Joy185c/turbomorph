"""2D planar vehicle kinematics with smooth acceleration, braking, and bicycle-model steering."""
import math


def step_speed(speed: float, target_speed: float, accel: float, brake: float, dt: float) -> float:
    if speed < target_speed:
        return min(target_speed, speed + accel * dt)
    if speed > target_speed:
        return max(target_speed, speed - brake * dt)
    return speed


def step_bicycle(x: float, y: float, heading_deg: float, speed: float, steer_norm: float,
                 wheelbase_cm: float, dt: float, max_steer_deg: float = 25.0):
    steer_rad = math.radians(max_steer_deg) * max(-1.0, min(1.0, steer_norm))
    if abs(speed) > 1e-6 and wheelbase_cm > 1e-6:
        heading_deg += math.degrees((speed / wheelbase_cm) * math.tan(steer_rad)) * dt
    rad = math.radians(heading_deg)
    step_d = speed * dt
    nx = x - math.sin(rad) * step_d
    ny = y + math.cos(rad) * step_d
    return nx, ny, heading_deg
