"""Application state machine with controlled transitions."""
import logging
from enum import Enum, auto

log = logging.getLogger("turbo.state")


class State(Enum):
    INITIALIZING = auto()
    CAMERA_READY = auto()
    HAND_DETECTED = auto()
    DRAWING = auto()
    DRAWING_COMPLETE = auto()
    RECOGNIZING = auto()
    VEHICLE_RECOGNIZED = auto()
    TRANSFORMING = auto()
    TRUCK_SPAWNED = auto()
    TRUCK_MOVING = auto()
    TRUCK_IDLE = auto()
    # problem states
    CAMERA_ERROR = auto()
    TRACKING_LOST = auto()
    CALIBRATION_REQUIRED = auto()
    RECOGNITION_FAILED = auto()


S = State
_DRAWING_FLOW = {S.CAMERA_READY, S.HAND_DETECTED, S.TRACKING_LOST, S.RECOGNITION_FAILED,
                 S.CALIBRATION_REQUIRED}

ALLOWED = {
    S.INITIALIZING: {S.CAMERA_READY, S.CAMERA_ERROR},
    S.CAMERA_READY: {S.HAND_DETECTED, S.DRAWING, S.CAMERA_ERROR, S.CALIBRATION_REQUIRED, S.TRUCK_SPAWNED},
    S.HAND_DETECTED: {S.CAMERA_READY, S.DRAWING, S.TRACKING_LOST, S.CAMERA_ERROR, S.TRUCK_SPAWNED},
    S.DRAWING: {S.DRAWING_COMPLETE, S.HAND_DETECTED, S.TRACKING_LOST, S.CAMERA_READY, S.CAMERA_ERROR},
    S.DRAWING_COMPLETE: {S.RECOGNIZING, S.DRAWING, S.CAMERA_READY, S.HAND_DETECTED},
    S.RECOGNIZING: {S.VEHICLE_RECOGNIZED, S.RECOGNITION_FAILED, S.CALIBRATION_REQUIRED},
    S.VEHICLE_RECOGNIZED: {S.TRANSFORMING},
    S.TRANSFORMING: {S.TRUCK_SPAWNED},
    S.TRUCK_SPAWNED: {S.TRUCK_MOVING, S.TRUCK_IDLE, S.CAMERA_READY},
    S.TRUCK_MOVING: {S.TRUCK_IDLE, S.CAMERA_READY},
    S.TRUCK_IDLE: {S.TRUCK_MOVING, S.CAMERA_READY},
    S.CAMERA_ERROR: {S.INITIALIZING, S.CAMERA_READY},
    S.TRACKING_LOST: {S.HAND_DETECTED, S.CAMERA_READY, S.DRAWING, S.CAMERA_ERROR},
    S.CALIBRATION_REQUIRED: {S.CAMERA_READY, S.HAND_DETECTED, S.DRAWING, S.CAMERA_ERROR},
    S.RECOGNITION_FAILED: {S.CAMERA_READY, S.HAND_DETECTED, S.DRAWING, S.CAMERA_ERROR},
}


class StateManager:
    def __init__(self):
        self.state = State.INITIALIZING
        self.listeners = []
        self.enter_time_frames = 0

    def can(self, new):
        return new in ALLOWED.get(self.state, set())

    def go(self, new) -> bool:
        """Request a transition. Returns False (and ignores the request) if not allowed."""
        if new == self.state:
            return True
        if not self.can(new):
            log.debug("Blocked transition %s -> %s", self.state.name, new.name)
            return False
        log.info("State %s -> %s", self.state.name, new.name)
        old, self.state = self.state, new
        for cb in self.listeners:
            cb(old, new)
        return True

    def force(self, new):
        """Reset path used by Reset Scene / errors (always allowed)."""
        old, self.state = self.state, new
        for cb in self.listeners:
            cb(old, new)

    @property
    def truck_active(self):
        return self.state in (State.TRANSFORMING, State.TRUCK_SPAWNED, State.TRUCK_MOVING, State.TRUCK_IDLE)

    @property
    def can_draw(self):
        return self.state in (State.CAMERA_READY, State.HAND_DETECTED, State.DRAWING, State.TRACKING_LOST,
                              State.RECOGNITION_FAILED, State.CALIBRATION_REQUIRED)
