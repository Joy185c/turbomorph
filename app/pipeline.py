"""Background worker: runs hand tracking + ArUco detection on the newest camera frame so the
render loop never waits for computer vision."""
import logging
import threading
import time

log = logging.getLogger("turbo.vision")


class VisionWorker:
    def __init__(self, webcam, tracker, aruco=None):
        self.webcam, self.tracker, self.aruco = webcam, tracker, aruco
        self.detect_marker = False
        self.hand_stride = 1         # 1 = every frame, 2 = every 2nd frame, 0 = pause hand tracking
        self._lock = threading.Lock()
        self._result = None          # (frame_id, TrackingResult, marker_corners, ms)
        self._running = False
        self._thread = None
        self.process_ms = 0.0
        self.error = ""

    def start(self):
        self._running = True
        self._thread = threading.Thread(target=self._loop, daemon=True)
        self._thread.start()

    def stop(self):
        self._running = False
        if self._thread:
            self._thread.join(timeout=1.5)

    def latest(self):
        with self._lock:
            return self._result

    def _loop(self):
        last_id = 0
        n = 0
        while self._running:
            fid, frame = self.webcam.read()
            if frame is None or fid == last_id:
                time.sleep(0.003)
                continue
            last_id = fid
            t0 = time.perf_counter()
            try:
                n += 1
                stride = self.hand_stride
                if self.tracker and stride > 0 and (n % stride == 0):
                    res = self.tracker.process(frame)
                elif stride == 0:
                    res = None
                else:
                    # Keep previous hand tracking result on skipped odd frames
                    res = self._result[1] if self._result else None
                corners = None
                if self.detect_marker and self.aruco is not None and n % 2 == 0:
                    corners = self.aruco.detect(frame)
                    marker_checked = True
                else:
                    marker_checked = False
            except Exception as e:           # never let the thread die silently
                self.error = f"Vision error: {e}"
                log.exception("Vision worker error")
                time.sleep(0.05)
                continue
            self.process_ms = (time.perf_counter() - t0) * 1000
            with self._lock:
                self._result = (fid, res, corners, marker_checked)
