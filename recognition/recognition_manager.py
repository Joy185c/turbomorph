"""Runs vehicle recognition on the current drawing."""
import logging

from recognition.vehicle_detector import VehicleResult, detect_vehicle

log = logging.getLogger("turbo.recognition")


class RecognitionManager:
    def __init__(self):
        self.last = VehicleResult(reason="Nothing recognized yet.")

    def recognize(self, drawing_engine, frame_shape_hw) -> VehicleResult:
        mask = drawing_engine.render_mask(frame_shape_hw)
        self.last = detect_vehicle(mask)
        log.info("Recognition: ok=%s conf=%.2f reason=%s", self.last.recognized,
                 self.last.confidence, self.last.reason)
        return self.last
