"""Four-corner spring-damper suspension model."""
import math

from vehicle.truck_controller import SpringState


class SuspensionSystem:
    def __init__(self, wheelbase_units: float = 3.1):
        self.wheelbase_units = wheelbase_units
        self.corners = [SpringState() for _ in range(4)]  # FL, FR, RL, RR

    def step(self, dt: float, forces: list[float]) -> None:
        for s, f in zip(self.corners, forces):
            s.step(dt, f)

    @property
    def body_bob(self) -> float:
        return sum(s.pos for s in self.corners) / 4.0

    @property
    def pitch_deg(self) -> float:
        front = (self.corners[0].pos + self.corners[1].pos) / 2.0
        rear = (self.corners[2].pos + self.corners[3].pos) / 2.0
        return math.degrees(math.atan2(front - rear, self.wheelbase_units))

    @property
    def roll_deg(self) -> float:
        left = (self.corners[0].pos + self.corners[2].pos) / 2.0
        right = (self.corners[1].pos + self.corners[3].pos) / 2.0
        return math.degrees(math.atan2(right - left, self.wheelbase_units))
