"""TURBO application: ties camera, tracking, drawing, recognition, AR and rendering together."""
import logging
import logging.handlers
import math
import sys
import time

import cv2
import numpy as np

import config

LOG = logging.getLogger("turbo.app")


def setup_logging():
    config.LOG_DIR.mkdir(exist_ok=True)
    h = logging.handlers.RotatingFileHandler(config.LOG_DIR / "turbo.log", maxBytes=1_000_000,
                                             backupCount=3, encoding="utf-8")
    h.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s"))
    root = logging.getLogger()
    root.setLevel(logging.INFO)
    root.addHandler(h)
    root.addHandler(logging.StreamHandler(sys.stdout))


def smoothstep(a, b, x):
    t = min(max((x - a) / (b - a), 0.0), 1.0)
    return t * t * (3 - 2 * t)


def build_app(test_mode=False, offscreen=False, size=(1400, 820), headless_ui=False):
    """Create the Panda3D app. Imports are local so tests can import this module without a GPU."""
    from panda3d.core import loadPrcFileData
    loadPrcFileData("", f"win-size {size[0]} {size[1]}")
    loadPrcFileData("", "window-title TURBO - Finger Drawing to 3D AR")
    loadPrcFileData("", "framebuffer-multisample 1\nmultisamples 4")
    loadPrcFileData("", "sync-video 1\ntextures-power-2 none\nnotify-level warning")
    loadPrcFileData("", "audio-library-name null")
    if offscreen:
        loadPrcFileData("", "window-type offscreen")
    return TurboApp(test_mode=test_mode, headless_ui=headless_ui)


from direct.showbase.ShowBase import ShowBase                       # noqa: E402


class TurboApp(ShowBase):
    def __init__(self, test_mode=False, headless_ui=False):
        super().__init__()
        from app.state_manager import State, StateManager
        from ar.ar_manager import ARManager
        from drawing.auto_sketch import AutoSketchSession
        from drawing.drawing_engine import DrawingEngine
        from graphics.renderer import Compositor
        from graphics.scene_manager import SceneManager
        from interface.main_window import MainWindowUI
        from physics.obstacle_detector import ObstacleDetector
        from recognition.recognition_manager import RecognitionManager
        from tracking.gesture_detector import GestureRCController
        from vehicle.truck_controller import TruckController
        self.S = State
        self.TruckController = TruckController
        self.test_mode = test_mode
        self.headless_ui = headless_ui
        self.disableMouse()

        self.sm = StateManager()
        self.engine = DrawingEngine()
        self.auto_sketch = AutoSketchSession()
        self.recognizer = RecognitionManager()
        self.obstacle_detector = ObstacleDetector()
        self.gesture_rc = GestureRCController()
        self.gesture_rc_on = True
        self.road_overlay_on = True
        self.cruise_on = False
        self._evade_timer = 0.0
        self._evade_side = "right"
        self._obs_tick = 0
        self.rc_status_label = "Idle"
        self._gesture_driving = False
        self._button_driving = False
        self._touch_drawing = False
        self.touch_cursor = None
        self.cruise_on = False
        self._evade_timer = 0.0
        self.ar = None
        self.webcam = None
        self.worker = None
        self.tracker = None
        self.tracker_error = ""
        self.ctrl = None
        self.truck_label = "None"

        # -- 3D + compositing --
        self.compositor = Compositor(self)
        self.compositor.set_headless_ui(headless_ui)
        self.scene3d = SceneManager(self)
        try:
            self.scene3d.load_truck()
        except Exception as e:
            LOG.exception("Truck model load failed")
            self.model_error = str(e)
        else:
            self.model_error = ""

        # -- UI --
        self.ui = MainWindowUI(self.on_action)
        self.cam_size = (1280, 720)
        self._relayout()
        self.accept("window-event", self._on_window_event)
        self.accept("mouse1", self._on_mouse_click)
        for key, act in (("escape", "quit"), ("c", "clear"), ("z", "undo"), ("space", "spawn"),
                         ("r", "reset"), ("d", "draw")):
            self.accept(key, self.on_action, [act, None])
        self.keys = {
            "arrow_up": False, "arrow_down": False, "arrow_left": False, "arrow_right": False,
            "boost": False, "brake": False, "reverse": False,
        }
        for k in self.keys:
            self.accept(k, self._set_key, [k, True]); self.accept(k + "-up", self._set_key, [k, False])

        # -- runtime state --
        self.last_fid = 0
        self.last_vision_id = 0
        self.raw_frame = None
        self.latest_track = None
        self.last_stroke_end = 0.0
        self.last_recog_strokes = -1
        self.recog_result = None
        self.placement = None
        self.transform_t = 0.0
        self.sketch_snapshot = None
        self.sparks = []
        self.spawn_pause = 0.0
        self.drive_start = None
        self.anim_on = True
        self.msg_until = 0.0
        self.cal_points = []
        self.fps_smooth = 60.0
        self._ui_last = 0.0
        self._ui_key = None
        self.mouse_xy = (0, 0)
        self._err_count = 0
        self.frame_hand_visible = False
        self.vision_ms = 0.0

        self._init_tracker()
        self.set_placeholder("Starting camera...")
        self.taskMgr.add(self._update, "turbo_update")
        if not test_mode:
            self.start_camera()

    # ================================================================== setup helpers
    def _init_tracker(self):
        try:
            from tracking.hand_tracker import HandTracker
            self.tracker = HandTracker()
        except Exception as e:
            LOG.exception("Hand tracker init failed")
            self.tracker_error = f"Hand tracking unavailable: {e}"
            self.tracker = None

    def _relayout(self):
        if self.headless_ui:
            self.compositor.set_aspect_viewport(*self.cam_size)
            return
        W, H = self.win.getXSize(), self.win.getYSize()
        aspect = self.cam_size[0] / self.cam_size[1]
        rect = self.ui.layout(W, H, aspect)
        self.compositor.set_layout(rect)
        self._ui_key = None

    def _on_window_event(self, win):
        self.windowEvent(win)
        if win is self.win:
            self._relayout()

    def set_placeholder(self, text):
        w, h = self.cam_size
        img = np.full((h, w, 3), 19, np.uint8)
        (tw, th), _ = cv2.getTextSize(text, cv2.FONT_HERSHEY_SIMPLEX, 1.0, 2)
        cv2.putText(img, text, ((w - tw) // 2, h // 2), cv2.FONT_HERSHEY_SIMPLEX, 1.0, (150, 150, 150), 2,
                    cv2.LINE_AA)
        self.compositor.set_background(img)
        self.compositor.hide_hand_layer()

    def toast(self, text, kind="info", seconds=4.0):
        self.ui.model.message, self.ui.model.message_kind = text, kind
        self.msg_until = time.time() + seconds
        LOG.info("UI message (%s): %s", kind, text)

    # ================================================================== camera control
    def start_camera(self, source=None):
        from calibration.aruco_tracker import ArucoTracker
        from app.pipeline import VisionWorker
        from ar.ar_manager import ARManager
        if self.webcam is not None and getattr(self.webcam, "running", False):
            return True
        if source is None:
            from camera.webcam import Webcam
            source = Webcam()
        if not source.start():
            self.webcam = None
            self.sm.force(self.S.CAMERA_ERROR)
            self.toast(source.error or "Camera error", "error", 8)
            self.set_placeholder("Camera unavailable")
            return False
        self.webcam = source
        self.cam_size = (source.width, source.height)
        self.ar = ARManager(*self.cam_size)
        self.scene3d.set_camera(self.ar.pose, self.cam_size)
        self.worker = VisionWorker(source, self.tracker, ArucoTracker())
        self.worker.start()
        self._relayout()
        self.last_fid = 0
        self.sm.force(self.S.CAMERA_READY)
        if self.tracker is None and self.tracker_error:
            self.toast(self.tracker_error, "error", 10)
        elif self.model_error:
            self.toast(self.model_error, "error", 10)
        else:
            self.toast("Camera ready. Point with your index finger to draw a side-view truck.", "info", 6)
        return True

    def stop_camera(self):
        if self.worker:
            self.worker.stop(); self.worker = None
        if self.webcam:
            self.webcam.stop(); self.webcam = None
        self.engine.end()
        self.set_placeholder("Camera stopped")
        self.sm.force(self.S.INITIALIZING)

    # ================================================================== UI actions
    def on_action(self, action, value=None):
        m = self.ui.model
        S = self.S
        if action == "quit":
            self.cleanup(); sys.exit(0)
        elif action == "camera":
            self.stop_camera() if self.webcam else self.start_camera()
        elif action == "calib_marker" and self.ar:
            self.ar.start_marker_mode()
            if self.worker:
                self.worker.detect_marker = True
            self.toast("Show the ArUco marker (assets/aruco_marker_0.png) to the camera.", "info", 6)
        elif action == "calib_points" and self.ar:
            self.cal_points = []
            m.calibrating_points = 0
        elif action == "camera_click":
            self._calibration_click(value)
        elif action == "draw":
            m.drawing_enabled = not m.drawing_enabled
            if not m.drawing_enabled:
                self._end_stroke()
        elif action == "clear":
            self.engine.clear()
            self.auto_sketch.clear()
            self.last_recog_strokes = -1
            if not self.sm.truck_active:
                self.sm.force(S.CAMERA_READY)
            m.recognition, m.recognition_ok = "Waiting for drawing", None
        elif action == "undo":
            self.auto_sketch.undo(self.engine)
        elif action == "reset":
            self.reset_scene()
        elif action == "spawn":
            self.spawn_test_truck()
        elif action == "anim":
            self.anim_on = not self.anim_on; m.animation_on = self.anim_on
        elif action == "settings":
            m.settings_open = not m.settings_open
        elif action == "sensitivity":
            m.sensitivity = value
            self.engine.min_distance = 8 - 7 * value           # precise = small distance
        elif action == "color":
            m.color_name = value
            from interface.styles import SWATCHES
            r, g, b = SWATCHES[value]
            self.engine.set_color((b, g, r))
        elif action == "occlusion":
            m.occlusion_on = not m.occlusion_on
        elif action == "lights":
            m.lights_on = not m.lights_on
            self.scene3d.set_lights_on(m.lights_on)
        elif action == "gesture_rc":
            self.gesture_rc_on = not self.gesture_rc_on
            self.gesture_rc.reset()
            if not self.gesture_rc_on and self._gesture_driving and self.ctrl:
                self.ctrl.stop()
                self._gesture_driving = False
        elif action == "obstacle_toggle":
            self.obstacle_detector.enabled = not self.obstacle_detector.enabled
            if not self.obstacle_detector.enabled:
                self.obstacle_detector.reset()
        elif action == "paint":
            variant = "red" if value == "red" else ("yellow" if value == "yellow" else (
                "red" if self.scene3d.paint_name == "yellow" else "yellow"
            ))
            self.scene3d.set_paint(variant)
        elif action == "speed_up":
            if self.ctrl:
                lvl = self.ctrl.adjust_speed_level(+1)
                if self.cruise_on:
                    self.ctrl.drive()
                self.toast(f"Speed Gear {lvl}/4", "info", 2)
        elif action == "speed_down":
            if self.ctrl:
                lvl = self.ctrl.adjust_speed_level(-1)
                if self.cruise_on:
                    self.ctrl.drive()
                self.toast(f"Speed Gear {lvl}/4", "info", 2)
        elif action == "cruise_toggle":
            self.cruise_on = not self.cruise_on
            if self.ctrl:
                if self.cruise_on and not self.obstacle_detector.status.blocked:
                    self.drive_start = None
                    self.ctrl.drive()
                    self.sm.go(S.TRUCK_MOVING)
                elif not self.cruise_on:
                    self.ctrl.stop()
        elif action == "road_toggle":
            self.road_overlay_on = not self.road_overlay_on
        elif action == "smart_evade":
            if self.ctrl and self.sm.truck_active:
                self._evade_side = self.obstacle_detector.status.suggest_side or "right"
                self._evade_timer = 1.65
                self.drive_start = None
                self.cruise_on = False
                self.sm.go(S.TRUCK_MOVING)
        elif action == "touch_start":
            self._on_touch_draw("start", value)
        elif action == "touch_move":
            self._on_touch_draw("move", value)
        elif action == "touch_end":
            self._on_touch_draw("end", value)

    def _calibration_click(self, frac):
        m = self.ui.model
        if m.calibrating_points < 0 or self.ar is None:
            return
        px = (frac[0] * self.cam_size[0], frac[1] * self.cam_size[1])
        self.cal_points.append(px)
        m.calibrating_points = len(self.cal_points)
        if len(self.cal_points) == 4:
            from calibration.homography import CalibrationError
            try:
                self.ar.calibrate_points(self.cal_points)
                self.scene3d.set_camera(self.ar.pose, self.cam_size)
                self.toast("Calibration successful.", "info", 3)
            except CalibrationError as e:
                self.toast(str(e), "error", 8)
            m.calibrating_points = -1
            self.cal_points = []

    def reset_scene(self):
        self.scene3d.show_truck(False)
        self.ctrl = None
        self.placement = None
        self.obstacle_detector.reset()
        self.gesture_rc.reset()
        self._gesture_driving = False
        self._button_driving = False
        self._touch_drawing = False
        self.touch_cursor = None
        self.cruise_on = False
        self._evade_timer = 0.0
        self.rc_status_label = "Idle"
        self.engine.clear()
        self.auto_sketch.clear()
        self.sketch_snapshot = None
        self.sparks.clear()
        self.last_recog_strokes = -1
        self.truck_label = "None"
        self.ui.model.recognition, self.ui.model.recognition_ok = "Waiting for drawing", None
        self.sm.force(self.S.CAMERA_READY if self.webcam else self.S.INITIALIZING)

    def spawn_test_truck(self):
        """Debug control: place a truck on the table without drawing (clearly labelled)."""
        if self.model_error:
            self.toast(self.model_error, "error", 8); return
        if self.ar is None:
            from ar.ar_manager import ARManager
            self.ar = ARManager(*self.cam_size)
            self.scene3d.set_camera(self.ar.pose, self.cam_size)
        from ar.ar_manager import Placement
        self.engine.clear()
        self._spawn(Placement(-8.0, -2.0, -90.0, 2.6), label="Test truck")

    # ================================================================== frame loop
    def _set_key(self, k, v):
        self.keys[k] = v

    def _on_mouse_click(self):
        if self.mouseWatcherNode and self.mouseWatcherNode.hasMouse():
            self.ui.mouse_click(*self.mouse_xy)

    def _update(self, task):
        try:
            raw_dt = globalClock.getDt()
            self.fps_smooth = 0.9 * self.fps_smooth + 0.1 * (1.0 / max(raw_dt, 1e-3))
            dt = min(raw_dt, 0.05)
            if self.mouseWatcherNode and self.mouseWatcherNode.hasMouse():
                mp = self.mouseWatcherNode.getMouse()
                W, H = self.win.getXSize(), self.win.getYSize()
                self.mouse_xy = (int((mp.x + 1) / 2 * W), int((1 - mp.y) / 2 * H))
                self.ui.mouse_move(*self.mouse_xy)
            self._poll_camera(dt)
            self._update_truck(dt)
            self.scene3d.update(dt)
            self._update_ui()
        except Exception:
            self._err_count += 1
            LOG.exception("Error in frame update")
            if self._err_count < 3:
                self.toast("An internal error occurred. See logs/turbo.log", "error", 6)
        return task.cont

    # ------------------------------------------------------------------ camera + tracking
    def _poll_camera(self, dt):
        m = self.ui.model
        if self.webcam is None:
            return
        if not self.webcam.running:
            self.sm.force(self.S.CAMERA_ERROR)
            self.toast(self.webcam.error or "Camera disconnected.", "error", 10)
            self.stop_camera(); self.sm.force(self.S.CAMERA_ERROR)
            return
        fid, frame = self.webcam.read()
        if frame is None or fid == self.last_fid:
            return
        self.last_fid = fid
        self.raw_frame = frame

        latest = self.worker.latest() if self.worker else None
        if latest and latest[0] != self.last_vision_id:
            self.last_vision_id = latest[0]
            _, res, corners, checked = latest
            if checked and self.ar:
                self.ar.update_marker(corners)
                if self.ar.pose_version != getattr(self, "_pose_ver", -1):
                    self._pose_ver = self.ar.pose_version
                    self.scene3d.set_camera(self.ar.pose, self.cam_size)
            self.latest_track = res
            if res is not None:
                self._handle_tracking(res)
        if self.worker:
            self.worker.detect_marker = bool(self.ar and self.ar.track_marker)
            if self.sm.truck_active:
                need_hand = self.gesture_rc_on or m.occlusion_on
                self.worker.hand_stride = 2 if need_hand else 0
            else:
                self.worker.hand_stride = 1

        self._auto_recognize()

        # ---- obstacle detection ahead of the truck on the raw camera frame (~10 Hz) ----
        res = self.latest_track
        if self.ctrl is not None and self.sm.state in (self.S.TRUCK_MOVING, self.S.TRUCK_IDLE):
            self._obs_tick += 1
            if self._obs_tick % 3 == 0:
                hand_px = res.landmarks_px if (res is not None and res.hand_found) else None
                self.obstacle_detector.update(
                    frame, self.ar, self.ctrl,
                    hand_landmarks_px=hand_px,
                    ignore_hand=bool(self.gesture_rc_on and hand_px is not None),
                )

        # ---- compose the camera image seen by the user ----
        comp = frame.copy()
        fade = 1.0
        if self.sm.state == self.S.TRANSFORMING:
            fade = 1 - smoothstep(0.15, 1.15, self.transform_t)

        # Project automatic 3D AR driving road & obstacle bypass lane onto the real tabletop
        if self.ctrl is not None and self.sm.state in (self.S.TRUCK_SPAWNED, self.S.TRUCK_MOVING, self.S.TRUCK_IDLE):
            from graphics.road_overlay import draw_ar_road
            draw_ar_road(comp, self.ar, self.ctrl, self.obstacle_detector.status, show_road=self.road_overlay_on)

        has_auto = bool(self.auto_sketch.wheels or self.auto_sketch.snapped_preview is not None or self.headless_ui)
        if has_auto and fade > 0 and (not self.engine.is_empty or self.auto_sketch.wheels or self.auto_sketch.snapped_preview):
            self.auto_sketch.render_overlay(comp, self.engine, fade)
        elif not self.engine.is_empty and fade > 0:
            comp = self.engine.draw_on(comp, fade)

        if self.ctrl is not None and self.obstacle_detector.status.blocked:
            from physics.obstacle_detector import draw_obstacle_indicator
            draw_obstacle_indicator(comp, self.obstacle_detector.status)
        self._draw_sparks(comp, dt)

        # Golden spark fingertip indicator (clean real-hand AR look)
        if self.touch_cursor is not None and self._touch_drawing:
            from drawing.auto_sketch import draw_fingertip_spark
            draw_fingertip_spark(comp, self.touch_cursor, drawing=True)
        elif res is not None and res.hand_found and res.fingertip is not None:
            if self.headless_ui:
                if not self.sm.truck_active:
                    from drawing.auto_sketch import draw_fingertip_spark
                    draw_fingertip_spark(comp, res.fingertip, drawing=bool(res.drawing))
            else:
                from tracking.hand_tracker import draw_hand
                draw_hand(comp, res)
        self.compositor.set_background(comp)

        # ---- hand occlusion layer (hand drawn over the truck) ----
        if (m.occlusion_on and self.ctrl is not None and res is not None and res.hand_found
                and self.sm.truck_active):
            hull = cv2.convexHull(res.landmarks_px.astype(np.int32))
            mask = np.zeros(frame.shape[:2], np.uint8)
            cv2.fillConvexPoly(mask, hull, 255)
            mask = cv2.dilate(mask, np.ones((9, 9), np.uint8))
            mask = cv2.GaussianBlur(mask, (0, 0), 3)
            self.compositor.set_hand_layer(frame, mask)
        else:
            self.compositor.hide_hand_layer()

    def _on_touch_draw(self, phase: str, frac):
        """Direct touchscreen finger drawing on the live camera feed."""
        if not self.ui.model.drawing_enabled or not self.sm.can_draw or self.sm.truck_active:
            return
        if phase in ("start", "move") and frac is not None:
            px = float(frac[0]) * self.cam_size[0]
            py = float(frac[1]) * self.cam_size[1]
            self.touch_cursor = (px, py)
            if phase == "start":
                if self.engine.drawing:
                    self._end_stroke()
                self._touch_drawing = True
                self.engine.begin()
                self.sm.go(self.S.DRAWING)
            if self._touch_drawing:
                self.engine.add_point(px, py)
        elif phase == "end":
            if self._touch_drawing:
                self._touch_drawing = False
                self.touch_cursor = None
                self._end_stroke()

    def _emit_ring_sparks(self, cx: float, cy: float, r: float, count: int = 28):
        rng = np.random.default_rng()
        for k in range(count):
            ang = 2.0 * math.pi * k / count + rng.uniform(-0.1, 0.1)
            px, py = cx + r * math.cos(ang), cy + r * math.sin(ang)
            sp = rng.uniform(35, 130)
            self.sparks.append([px, py, math.cos(ang) * sp, math.sin(ang) * sp - 25, rng.uniform(0.35, 0.7), 0.0])

    def _handle_tracking(self, res):
        S, sm, m = self.S, self.sm, self.ui.model
        now = time.time()
        if self._touch_drawing:
            return
        if not self.ui.model.drawing_enabled or not sm.can_draw:
            if self.engine.drawing:
                self._end_stroke()
            if res.hand_found and sm.state in (S.CAMERA_READY, S.TRACKING_LOST):
                sm.go(S.HAND_DETECTED)
            return
        if not res.hand_found:
            if self.engine.drawing:
                self._end_stroke()
            if sm.state in (S.HAND_DETECTED, S.DRAWING_COMPLETE, S.DRAWING):
                sm.go(S.TRACKING_LOST)
            return
        if res.clear_requested:
            self.on_action("clear")
            self.toast("Drawing cleared", "info", 2)
            return
        if sm.state == S.TRACKING_LOST:
            sm.go(S.HAND_DETECTED)
        if sm.state == S.CAMERA_READY:
            sm.go(S.HAND_DETECTED)
        if now < self.auto_sketch.cooldown_until:
            return
        if res.drawing and res.fingertip is not None:
            if not self.engine.drawing:
                self.engine.begin()
                sm.go(S.DRAWING)
            self.engine.add_point(*res.fingertip)
            # Live circle loop-closure or brief pause auto-snaps without needing to curl finger!
            if self.auto_sketch.check_live_stroke_autosnap(self.engine.current, now=now):
                self._end_stroke()
        elif self.engine.drawing:
            self._end_stroke()

    def _end_stroke(self):
        was = self.engine.drawing
        self.engine.end()
        if not was:
            return
        now = time.time()
        self.last_stroke_end = now
        kind, obj = self.auto_sketch.on_stroke_finished(self.engine, now=now)
        if kind == "wheel_snapped":
            self._emit_ring_sparks(obj.cx, obj.cy, obj.r, 28)
            n = len(self.auto_sketch.wheels)
            if n == 1:
                self.toast("Wheel 1 created! Draw a 2nd circle beside it.", "info", 4)
            else:
                self.toast("2 Wheels ready! Draw the car body over them.", "info", 5)
            self.sm.force(self.S.HAND_DETECTED)
            return
        if kind == "vehicle_ready":
            if self.ar is not None:
                place = self.ar.placement_from_recognition(obj)
                if place is not None:
                    self.recog_result = obj
                    self.ui.model.recognition = "Vehicle Created!"
                    self.ui.model.recognition_ok = True
                    self.sm.force(self.S.DRAWING_COMPLETE)
                    self.sm.go(self.S.RECOGNIZING)
                    self.sm.go(self.S.VEHICLE_RECOGNIZED)
                    self._begin_transform(place)
                    return
        if self.sm.state == self.S.DRAWING:
            self.sm.go(self.S.DRAWING_COMPLETE if not self.engine.is_empty else self.S.HAND_DETECTED)

    def _auto_recognize(self):
        """When the finger has been idle for ~1.8 s, analyse full sketches if auto-wheels aren't mid-build."""
        S = self.S
        if self.engine.drawing or self.engine.is_empty or self.sm.truck_active or self._touch_drawing:
            return
        if len(self.auto_sketch.wheels) == 1:
            return
        if len(self.auto_sketch.wheels) >= 2:
            from drawing.auto_sketch import validate_body_over_wheels
            veh = validate_body_over_wheels(self.auto_sketch.wheels, self.engine.strokes)
            if veh is not None and self.ar is not None:
                place = self.ar.placement_from_recognition(veh)
                if place is not None:
                    self.auto_sketch.snapped_preview = veh
                    self.recog_result = veh
                    self.ui.model.recognition = "Vehicle Created!"
                    self.ui.model.recognition_ok = True
                    self.sm.force(S.DRAWING_COMPLETE)
                    self.sm.go(S.RECOGNIZING)
                    self.sm.go(S.VEHICLE_RECOGNIZED)
                    self._begin_transform(place)
            return
        n = len(self.engine.strokes)
        if n == self.last_recog_strokes:
            return
        if time.time() - self.last_stroke_end < 1.8:
            return
        self.recognize_now()

    def recognize_now(self):
        S, m = self.S, self.ui.model
        if self.ar is None:
            return
        self.last_recog_strokes = len(self.engine.strokes)
        if self.sm.state in (S.CAMERA_READY, S.HAND_DETECTED, S.TRACKING_LOST):
            self.sm.force(S.DRAWING_COMPLETE)
        self.sm.go(S.RECOGNIZING)
        rec = self.recognizer.recognize(self.engine, (self.cam_size[1], self.cam_size[0]))
        self.recog_result = rec
        if rec.recognized:
            place = self.ar.placement_from_recognition(rec)
            if place is None:
                self.sm.go(S.RECOGNITION_FAILED)
                m.recognition, m.recognition_ok = "Could not place on table", False
                return
            m.recognition, m.recognition_ok = f"Vehicle detected ({rec.confidence:.0%})", True
            self.sm.go(S.VEHICLE_RECOGNIZED)
            self._begin_transform(place)
        else:
            self.sm.go(S.RECOGNITION_FAILED)
            m.recognition, m.recognition_ok = "Not a vehicle", False
            self.toast(rec.reason, "warn", 6)

    # ------------------------------------------------------------------ truck lifecycle
    def _begin_transform(self, place):
        if self.sm.truck_active or self.model_error:
            return
        self.placement = place
        self.sm.go(self.S.TRANSFORMING)
        self.transform_t = 0.0
        self._make_ctrl(place)
        self.truck_label = "Spawning"
        # sparks along the sketch & snapped wheels for the transformation effect
        spark_sources = list(self.engine.strokes)
        for w in self.auto_sketch.wheels:
            spark_sources.append([(w.cx + w.r * math.cos(a), w.cy + w.r * math.sin(a)) for a in np.linspace(0, 6.28, 18)])
        pts = np.vstack([np.array(s) for s in spark_sources if len(s)]) if spark_sources else np.zeros((0, 2))
        rng = np.random.default_rng()
        for p in pts[rng.integers(0, max(len(pts), 1), min(120, max(len(pts), 1)))] if len(pts) else []:
            a = rng.uniform(0, 2 * math.pi); sp = rng.uniform(40, 220)
            self.sparks.append([p[0], p[1], math.cos(a) * sp, math.sin(a) * sp - 40, rng.uniform(0.5, 1.1), 0.0])

    def _make_ctrl(self, place):
        self.ctrl = self.TruckController(place.x, place.y, place.heading_deg, place.scale_cm_per_unit,
                                         max_speed=place.scale_cm_per_unit * 4.0,
                                         accel=place.scale_cm_per_unit * 2.5,
                                         brake=place.scale_cm_per_unit * 4.5,
                                         bounds=self.ar.table_bounds())
        self.obstacle_detector.reset()
        if self.raw_frame is not None and self.ar is not None:
            self.obstacle_detector.calibrate_from_frame(self.raw_frame, self.ar, self.ctrl)
        self.gesture_rc.reset()
        self._gesture_driving = False
        self._button_driving = False
        self.scene3d.show_truck(False)

    def _spawn(self, place, label="Truck"):
        """Immediate spawn (used by the test-truck control)."""
        self.placement = place
        self._make_ctrl(place)
        self.transform_t = 99.0
        self.sm.force(self.S.TRUCK_SPAWNED)
        self.truck_label = label
        self.spawn_pause = 0.6
        self.drive_start = None
        self.scene3d.show_truck(True)
        self.scene3d.set_lights_on(self.ui.model.lights_on)

    def _update_truck(self, dt):
        S = self.S
        if self.ctrl is None:
            return
        sm = self.sm
        extra, alpha = 1.0, 1.0
        if sm.state == S.TRANSFORMING:
            self.transform_t += dt
            t = self.transform_t
            if t > 0.5 and not self.scene3d.truck.isHidden() is False:
                pass
            if t > 0.5:
                self.scene3d.show_truck(True)
                self.scene3d.set_lights_on(self.ui.model.lights_on)
            k = smoothstep(0.5, 1.5, t)
            alpha, extra = k, 0.55 + 0.45 * (1 - (1 - k) ** 3)
            if t >= 1.45:
                self.engine.clear()
                self.auto_sketch.clear()
                self.last_recog_strokes = -1
                sm.go(S.TRUCK_SPAWNED)
                self.truck_label = "Spawned"
                self.spawn_pause = 0.25
                extra, alpha = 1.0, 1.0
        elif sm.state == S.TRUCK_SPAWNED and self.anim_on:
            self.spawn_pause -= dt
            if self.spawn_pause <= 0:
                self.ctrl.drive()
                self.drive_start = (self.ctrl.x, self.ctrl.y)
                sm.go(S.TRUCK_MOVING)
        elif sm.state in (S.TRUCK_MOVING, S.TRUCK_IDLE) and self.anim_on:
            self._manual_drive(dt)
            self._auto_stop()

        if self.anim_on or sm.state == S.TRANSFORMING:
            self.ctrl.update(dt)
        if sm.state == S.TRUCK_MOVING and abs(self.ctrl.speed) < 0.05 and self.ctrl.target_speed == 0:
            sm.go(S.TRUCK_IDLE)
            self.truck_label = "Obstacle Stopped" if self.obstacle_detector.status.blocked else "Stopped"
        if sm.state == S.TRUCK_MOVING:
            if self.obstacle_detector.status.blocked and self.ctrl.target_speed == 0:
                self.truck_label = "Obstacle Ahead — Braking"
            elif self.ctrl.speed < -0.1:
                self.truck_label = f"Reversing {abs(self.ctrl.speed):4.1f} cm/s"
            else:
                self.truck_label = f"Driving {self.ctrl.speed:4.1f} cm/s"
        self.scene3d.place_truck(self.ctrl, extra, alpha)

    def _manual_drive(self, dt: float = 0.016):
        c, k, S = self.ctrl, self.keys, self.S
        obs_blocked = self.obstacle_detector.enabled and self.obstacle_detector.status.blocked

        # 0. Dedicated BRAKE button overrides everything immediately
        if k.get("brake", False):
            self._evade_timer = 0.0
            self.cruise_on = False
            self.drive_start = None
            self._button_driving = True
            c.stop()
            c.steer = 0.0
            self.rc_status_label = "BRAKE"
            return

        # 1. Automated Smart Evade maneuver (backs up slightly, then steers onto open green detour road)
        if self._evade_timer > 0.0:
            self._evade_timer = max(0.0, self._evade_timer - dt)
            rem = self._evade_timer
            sgn = 1.0 if self._evade_side == "right" else -1.0
            if rem > 1.0:
                # Reverse while swinging nose toward the clearer side
                c.steer = 0.65 * sgn
                c.reverse()
                self.sm.go(S.TRUCK_MOVING)
                self.rc_status_label = f"Auto-Evade: Reversing"
            elif rem > 0.25:
                # Drive forward along the open side bypass lane
                c.steer = -0.55 * sgn
                c.drive()
                self.sm.go(S.TRUCK_MOVING)
                self.rc_status_label = f"Auto-Evade: Passing {self._evade_side.title()}"
            elif rem > 0.0:
                c.steer = 0.25 * sgn
                c.drive()
            else:
                c.steer = 0.0
                c.stop()
                self.rc_status_label = "Bypass Complete"
            return

        # 2. Physical / On-screen RC Buttons take priority whenever pressed
        rev_pressed = k.get("reverse", False) or k["arrow_down"]
        fwd_pressed = k["arrow_up"] or k.get("boost", False)
        steer_val = (1.0 if k["arrow_left"] else 0.0) - (1.0 if k["arrow_right"] else 0.0)
        any_btn = fwd_pressed or rev_pressed or k["arrow_left"] or k["arrow_right"]

        if any_btn:
            self._button_driving = True
            self.drive_start = None
            c.steer = steer_val
            if fwd_pressed:
                if obs_blocked:
                    c.stop()
                    self.cruise_on = False
                    self.rc_status_label = "Blocked by obstacle"
                else:
                    is_boost = bool(k.get("boost", False))
                    c.drive(boost=is_boost)
                    self.sm.go(S.TRUCK_MOVING)
                    self.rc_status_label = "TURBO BOOST!" if is_boost else f"Drive (Gear {c.speed_level})"
            elif rev_pressed:
                self.cruise_on = False
                c.reverse()
                self.sm.go(S.TRUCK_MOVING)
                self.rc_status_label = "Reversing"
            else:
                # Steering while cruise is on keeps moving; otherwise turns if coasting
                if self.cruise_on and not obs_blocked:
                    c.drive()
                    self.sm.go(S.TRUCK_MOVING)
                    self.rc_status_label = f"Cruise + Steer (Gear {c.speed_level})"
                else:
                    if abs(c.speed) < 0.2:
                        c.stop()
                    self.rc_status_label = "Steering"
            return

        if self._button_driving:
            if not self.cruise_on:
                c.stop()
            c.steer = 0.0
            self._button_driving = False
            self.rc_status_label = f"Cruise (Gear {c.speed_level})" if self.cruise_on else "Idle"

        # 3. Hands-Free Cruise mode
        if self.cruise_on:
            if obs_blocked:
                c.stop()
                self.cruise_on = False
                self.rc_status_label = "Obstacle Auto-Brake"
            else:
                c.steer = 0.0
                c.drive()
                self.sm.go(S.TRUCK_MOVING)
                self.rc_status_label = f"Cruise (Gear {c.speed_level})"
            return

        # 4. Hand Gesture Remote Control ("হাতের ইশারায় কন্ট্রোল")
        if self.gesture_rc_on:
            res = self.latest_track
            lm_norm = res.landmarks_norm if (res is not None and res.hand_found) else None
            cmd = self.gesture_rc.update(lm_norm)
            self.rc_status_label = cmd["label"]
            if cmd["mode"] == "stop":
                self.drive_start = None
                self._gesture_driving = False
                c.stop()
                c.steer = 0.0
                return
            if cmd["mode"] == "drive" and (self.drive_start is None or self.sm.state == S.TRUCK_IDLE):
                self.drive_start = None
                if obs_blocked:
                    c.stop()
                    self.rc_status_label = "Blocked by obstacle"
                else:
                    self._gesture_driving = True
                    c.steer = cmd["steer"]
                    c.drive()
                    self.sm.go(S.TRUCK_MOVING)
                return
            if cmd["mode"] == "reverse":
                self.drive_start = None
                self._gesture_driving = True
                c.steer = cmd["steer"]
                c.reverse()
                self.sm.go(S.TRUCK_MOVING)
                return
            if self._gesture_driving and cmd["mode"] in ("none", "neutral"):
                c.stop()
                c.steer = 0.0
                self._gesture_driving = False

    def _auto_stop(self):
        """Stop smoothly on obstacle detection, after ~28 cm of initial auto-drive, or near frame edge."""
        c = self.ctrl
        if self.obstacle_detector.enabled and self.obstacle_detector.status.blocked and c.target_speed > 0:
            c.stop()
            return
        if c.target_speed == 0:
            return
        direction = 1.0 if c.target_speed > 0 else -1.0
        rad = math.radians(c.heading)
        ahead = (3.5 * c.scale + abs(c.speed) * 0.45) * direction
        px, py = self.ar.table_to_pixel(c.x - math.sin(rad) * ahead, c.y + math.cos(rad) * ahead)
        w, h = self.cam_size
        offscreen = not (0.04 * w < px < 0.96 * w and 0.04 * h < py < 0.96 * h)
        far = self.drive_start is not None and math.hypot(c.x - self.drive_start[0],
                                                           c.y - self.drive_start[1]) > 28.0
        if offscreen or far or c.hit_edge:
            c.stop()
            if far:
                self.drive_start = None

    def _draw_sparks(self, img, dt):
        if not self.sparks:
            return
        alive = []
        for s in self.sparks:
            s[5] += dt
            if s[5] >= s[4]:
                continue
            s[0] += s[2] * dt; s[1] += s[3] * dt; s[3] += 120 * dt
            f = 1 - s[5] / s[4]
            col = (int(255 * f + 60), int(220 * f + 30), int(60 * f))
            cv2.circle(img, (int(s[0]), int(s[1])), max(1, int(3 * f + 1)), col, -1, cv2.LINE_AA)
            alive.append(s)
        self.sparks = alive

    # ------------------------------------------------------------------ UI model
    def _update_ui(self):
        m, S = self.ui.model, self.S
        now = time.time()
        cam_ok = self.webcam is not None and getattr(self.webcam, "running", False)
        m.camera_running = cam_ok
        m.camera_ok = cam_ok
        m.camera_status = "Connected" if cam_ok else ("Error" if self.sm.state == S.CAMERA_ERROR else "Stopped")
        m.camera_res = f"{self.cam_size[0]}x{self.cam_size[1]}" if cam_ok else ""
        res = self.latest_track
        if self.tracker is None:
            m.tracking_status, m.tracking_ok = "Unavailable", False
        elif not cam_ok:
            m.tracking_status, m.tracking_ok = "Idle", False
        elif res is not None and res.hand_found:
            extra = " (2 hands, using 1)" if res.num_hands > 1 else ""
            m.tracking_status, m.tracking_ok = "Active" + extra, True
        else:
            m.tracking_status, m.tracking_ok = "No hand detected", False
        m.finger_xy = (int(res.fingertip[0]), int(res.fingertip[1])) if (res and res.hand_found and res.fingertip) else None
        m.gesture = res.gesture.value.replace("_", " ") if (res and res.hand_found) else "-"
        m.ar_status = self.ar.status_text() if self.ar else "Not calibrated"
        m.ar_ok = bool(self.ar and self.ar.calibrated)
        m.state = self.sm.state.name
        m.truck = self.truck_label
        m.fps, m.cam_fps = self.fps_smooth, (self.webcam.measured_fps if cam_ok else 0.0)
        m.animation_on = self.anim_on
        if m.message and now > self.msg_until:
            m.message = ""
        if self.ar and self.ar.last_error and self.ar.track_marker and not self.ar.calibrated:
            pass
        if not self.headless_ui and now - self._ui_last > 0.08:
            self._ui_last = now
            self.ui._layout_buttons(self.ui.size[0] - self.ui.sbw, self.ui.size[1] - self.ui.bar_h)
            self.compositor.set_ui(self.ui.render())

    def get_telemetry(self) -> dict:
        m = self.ui.model
        return {
            "state": self.sm.state.name,
            "truck_active": self.sm.truck_active,
            "truck": self.truck_label,
            "speed": round(self.ctrl.speed, 1) if self.ctrl else 0.0,
            "camera_ok": m.camera_ok,
            "camera_res": m.camera_res,
            "tracking_ok": m.tracking_ok,
            "tracking_status": m.tracking_status,
            "finger_xy": m.finger_xy,
            "gesture": m.gesture,
            "rc_label": self.rc_status_label,
            "gesture_rc_on": self.gesture_rc_on,
            "obstacle_enabled": self.obstacle_detector.enabled,
            "obstacle_blocked": self.obstacle_detector.status.blocked,
            "obstacle_score": self.obstacle_detector.status.score,
            "suggest_side": self.obstacle_detector.status.suggest_side,
            "suggestion_text": self.obstacle_detector.status.suggestion_text,
            "speed_level": self.ctrl.speed_level if self.ctrl else 2,
            "cruise_on": self.cruise_on,
            "road_on": self.road_overlay_on,
            "ar_status": m.ar_status,
            "ar_ok": m.ar_ok,
            "recognition": m.recognition,
            "message": m.message,
            "message_kind": m.message_kind,
            "calibrating_points": m.calibrating_points,
            "drawing_enabled": m.drawing_enabled,
            "animation_on": m.animation_on,
            "occlusion_on": m.occlusion_on,
            "lights_on": m.lights_on,
            "color_name": m.color_name,
            "sensitivity": round(m.sensitivity, 2),
            "paint": self.scene3d.paint_name,
            "wheels_count": len(self.auto_sketch.wheels),
            "step_hint": self.auto_sketch.step_hint,
            "fps": round(self.fps_smooth, 0),
            "cam_fps": round(m.cam_fps, 0),
        }

    def cleanup(self):
        try:
            if getattr(self, "worker", None):
                self.worker.stop()
            if getattr(self, "webcam", None):
                self.webcam.stop()
            if getattr(self, "tracker", None):
                self.tracker.close()
        finally:
            LOG.info("TURBO shut down")
