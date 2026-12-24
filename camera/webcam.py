"""Threaded webcam capture. A background thread always grabs the newest frame so the
rest of the app never waits for the camera (keeps latency low)."""
import logging
import threading
import time

import cv2

import config

log = logging.getLogger("turbo.camera")


class Webcam:
    def __init__(self, index=config.CAMERA_INDEX, width=config.CAMERA_WIDTH,
                 height=config.CAMERA_HEIGHT, fps=config.CAMERA_FPS, mirror=config.MIRROR_VIEW):
        self.index, self.width, self.height, self.fps, self.mirror = index, width, height, fps, mirror
        self._cap = None
        self._thread = None
        self._lock = threading.Lock()
        self._frame = None
        self._frame_id = 0
        self._running = False
        self.error = ""          # human-readable error message, empty if OK
        self.measured_fps = 0.0

    # ---- lifecycle ----
    def start(self) -> bool:
        if self._running:
            return True
        self.error = ""
        cap = cv2.VideoCapture(self.index, cv2.CAP_DSHOW)   # DirectShow is fastest on Windows
        if not cap.isOpened():
            cap.release()
            cap = cv2.VideoCapture(self.index)
        if not cap.isOpened():
            self.error = ("Cannot open the webcam. Close other apps using it and check Windows "
                          "Settings > Privacy > Camera permission.")
            log.error(self.error)
            return False
        cap.set(cv2.CAP_PROP_FOURCC, cv2.VideoWriter_fourcc(*"MJPG"))
        cap.set(cv2.CAP_PROP_FRAME_WIDTH, self.width)
        cap.set(cv2.CAP_PROP_FRAME_HEIGHT, self.height)
        cap.set(cv2.CAP_PROP_FPS, self.fps)
        ok, frame = cap.read()
        if not ok:
            cap.release()
            self.error = "Webcam opened but returned no image (permission denied or busy)."
            log.error(self.error)
            return False
        self.width, self.height = frame.shape[1], frame.shape[0]
        log.info("Camera opened at %dx%d", self.width, self.height)
        self._cap = cap
        self._running = True
        self._thread = threading.Thread(target=self._loop, daemon=True)
        self._thread.start()
        return True

    def _loop(self):
        t0, n = time.time(), 0
        fails = 0
        while self._running:
            ok, frame = self._cap.read()
            if not ok:
                fails += 1
                if fails > 30:
                    self.error = "Camera disconnected."
                    log.error(self.error)
                    self._running = False
                time.sleep(0.01)
                continue
            fails = 0
            if self.mirror:
                frame = cv2.flip(frame, 1)
            with self._lock:
                self._frame = frame
                self._frame_id += 1
            n += 1
            if time.time() - t0 >= 1.0:
                self.measured_fps = n / (time.time() - t0)
                t0, n = time.time(), 0

    def read(self):
        """Return (frame_id, frame) of the newest image, or (0, None)."""
        with self._lock:
            return self._frame_id, self._frame

    @property
    def running(self):
        return self._running

    def stop(self):
        self._running = False
        if self._thread:
            self._thread.join(timeout=1.0)
        if self._cap:
            self._cap.release()
        self._cap, self._thread, self._frame = None, None, None
