"""Vehicle physics + animation state. Pure Python (no Panda3D) so it can be unit-tested.

Units: cm on the tabletop, seconds, radians for wheel angles, degrees for body angles.
The Panda3D scene reads `TruckController` outputs every frame and applies them to the model.
"""
import math
from dataclasses import dataclass, field


@dataclass
class SpringState:
    """One damped spring (a single suspension corner)."""
    pos: float = 0.0      # vertical offset of the body at this corner (model units)
    vel: float = 0.0
    k: float = 60.0       # stiffness
    c: float = 7.0        # damping

    def step(self, dt, push):
        acc = -self.k * self.pos - self.c * self.vel + push
        self.vel += acc * dt
        self.pos += self.vel * dt


class TruckController:
    WHEEL_RADIUS_UNITS = 0.95

    def __init__(self, x=0.0, y=0.0, heading_deg=0.0, scale_cm_per_unit=2.5,
                 max_speed=10.0, accel=6.0, brake=8.0, bounds=None):
        self.x, self.y = x, y
        self.heading = heading_deg               # 0 = +Y axis of the table, positive = turn left
        self.scale = scale_cm_per_unit           # tabletop cm per model unit
        self.speed = 0.0                         # cm/s
        self.target_speed = 0.0
        self.max_speed = max_speed
        self.accel, self.brake = accel, brake
        self.steer = 0.0                         # -1 .. 1 target steer
        self._steer_smooth = 0.0                 # progressive smoothed steer for silky turns
        self.speed_level = 2                     # 1..4 speed gear (0.6x, 1.0x, 1.45x, 2.0x)
        self.bounds = bounds                     # (xmin, xmax, ymin, ymax) of the tabletop
        self.wheel_angle = [0.0] * 4             # FL, FR, RL, RR (radians)
        self.springs = [SpringState() for _ in range(4)]
        self.t = 0.0
        self.hit_edge = False
        self.distance = 0.0

    GEAR_MULTIPLIERS = {1: 0.60, 2: 1.00, 3: 1.45, 4: 2.00}

    @property
    def gear_multiplier(self) -> float:
        return self.GEAR_MULTIPLIERS.get(self.speed_level, 1.0)

    def adjust_speed_level(self, delta: int) -> int:
        self.speed_level = max(1, min(4, self.speed_level + delta))
        return self.speed_level

    # ---- commands ----
    def drive(self, speed=None, boost: bool = False):
        mult = self.gear_multiplier * (1.35 if boost else 1.0)
        top = self.max_speed * mult
        if speed is None:
            self.target_speed = top
        else:
            self.target_speed = max(-self.max_speed * 0.85, min(speed, top))

    def reverse(self, speed=None):
        mult = max(0.75, min(1.35, self.gear_multiplier * 0.85))
        rev = self.max_speed * 0.65 * mult if speed is None else abs(speed)
        self.target_speed = -min(rev, self.max_speed * 1.1)

    def stop(self):
        self.target_speed = 0.0

    def teleport(self, x, y, heading_deg=None):
        self.x, self.y = x, y
        if heading_deg is not None:
            self.heading = heading_deg

    # ---- simulation ----
    def update(self, dt):
        dt = min(max(dt, 0.0), 0.05)             # clamp so a lag spike cannot explode the sim
        self.t += dt
        # Smooth acceleration / braking (works for both forward and reverse)
        braking = (self.target_speed == 0.0) or (self.speed * self.target_speed < 0.0)
        up_rate = self.brake if braking else self.accel
        down_rate = self.brake if (braking or self.target_speed >= 0.0) else self.accel
        if self.speed < self.target_speed:
            self.speed = min(self.target_speed, self.speed + up_rate * dt)
        elif self.speed > self.target_speed:
            self.speed = max(self.target_speed, self.speed - down_rate * dt)

        # Progressive smooth steering interpolation + bicycle kinematics
        steer_rate = 7.5 if abs(self.steer) > abs(self._steer_smooth) else 9.0
        diff = self.steer - self._steer_smooth
        max_step = steer_rate * dt
        if abs(diff) <= max_step:
            self._steer_smooth = self.steer
        else:
            self._steer_smooth += math.copysign(max_step, diff)

        wheelbase = 3.1 * self.scale
        steer_angle = math.radians(26) * self._steer_smooth
        if abs(self.speed) > 1e-6:
            self.heading += math.degrees(self.speed / wheelbase * math.tan(steer_angle)) * dt
        rad = math.radians(self.heading)
        step = self.speed * dt
        nx = self.x - math.sin(rad) * step
        ny = self.y + math.cos(rad) * step
        self.hit_edge = False
        if self.bounds:                          # basic collision: stop at the table edge
            x0, x1, y0, y1 = self.bounds
            if not (x0 <= nx <= x1 and y0 <= ny <= y1):
                self.hit_edge = True
                self.speed = 0.0
                self.target_speed = 0.0
                nx, ny = min(max(nx, x0), x1), min(max(ny, y0), y1)
        self.distance += math.hypot(nx - self.x, ny - self.y)
        self.x, self.y = nx, ny

        # Wheels: angle = distance / radius (so the tread keeps up with the ground)
        radius_cm = self.WHEEL_RADIUS_UNITS * self.scale
        dang = self.speed * dt / radius_cm
        for i in range(4):
            self.wheel_angle[i] += dang

        # Suspension: small bumps under each wheel travel with speed, scaled by speed
        for i, s in enumerate(self.springs):
            bump = self._ground_bump(i)
            s.step(dt, 6.0 * bump * (abs(self.speed) / max(self.max_speed, 1)))
        # Acceleration squat / brake dive handled as extra push on front/rear
        accel_now = (self.target_speed - self.speed)
        squat = max(-1.0, min(1.0, accel_now / 10.0)) * 0.02
        self.springs[0].pos += -squat * dt * 5     # front lifts when accelerating
        self.springs[1].pos += -squat * dt * 5
        self.springs[2].pos += squat * dt * 5
        self.springs[3].pos += squat * dt * 5

    def _ground_bump(self, wheel):
        """Deterministic gentle ground irregularity (sum of sines) at each wheel."""
        phase = self.distance * 0.35 + wheel * 1.7
        return 0.9 * math.sin(phase * 2.3) + 0.5 * math.sin(phase * 5.1 + wheel)

    # ---- outputs for the renderer ----
    @property
    def body_bob(self):
        return sum(s.pos for s in self.springs) / 4

    @property
    def body_pitch_deg(self):
        front = (self.springs[0].pos + self.springs[1].pos) / 2
        rear = (self.springs[2].pos + self.springs[3].pos) / 2
        return math.degrees(math.atan2(front - rear, 3.1)) * 1.0

    @property
    def body_roll_deg(self):
        left = (self.springs[0].pos + self.springs[2].pos) / 2
        right = (self.springs[1].pos + self.springs[3].pos) / 2
        return math.degrees(math.atan2(right - left, 3.1))

    def spring_lengths(self):
        """Relative length of each spring (1.0 = rest). Body going up lengthens the spring."""
        return [1.0 + s.pos * 1.2 for s in self.springs]
