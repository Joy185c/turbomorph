"""High-level coordinator wrapping DrawingEngine settings and gesture-driven input."""
import config
from drawing.drawing_engine import DrawingEngine


class DrawingManager:
    def __init__(self, engine: DrawingEngine | None = None):
        self.engine = engine or DrawingEngine()
        self.enabled = True

    def feed_tracking(self, is_drawing: bool, fingertip) -> None:
        if not self.enabled:
            if self.engine.drawing:
                self.engine.end()
            return
        if is_drawing and fingertip is not None:
            if not self.engine.drawing:
                self.engine.begin()
            self.engine.add_point(fingertip[0], fingertip[1])
        elif self.engine.drawing:
            self.engine.end()

    def set_sensitivity(self, norm_value: float) -> None:
        v = min(1.0, max(0.0, float(norm_value)))
        self.engine.min_distance = 8.0 - 7.0 * v

    def reset_default_color(self) -> None:
        self.engine.set_color(config.DRAW_COLOR_BGR)
