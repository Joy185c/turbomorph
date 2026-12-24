"""The TURBO user interface, rendered with Pillow into an RGBA image that Panda3D shows as an
overlay. We do our own hit-testing so every button is a real, clickable control.

Layout (adapts to window size):
    +-----------------------------+----------+
    |        camera view          |  status  |
    |                             |  panel   |
    +-----------------------------+          |
    |        control bar          |          |
    +-----------------------------+----------+
"""
from dataclasses import dataclass, field
from typing import Callable, Dict, List, Optional, Tuple

import numpy as np
from PIL import Image, ImageDraw

from interface import styles as S


@dataclass
class UIModel:
    """Everything the UI shows. Filled each frame by the application with REAL values."""
    camera_status: str = "Not started"
    camera_ok: bool = False
    camera_res: str = ""
    tracking_status: str = "Idle"
    tracking_ok: bool = False
    finger_xy: Optional[Tuple[int, int]] = None
    gesture: str = "-"
    recognition: str = "Waiting for drawing"
    recognition_ok: Optional[bool] = None
    ar_status: str = "Not calibrated"
    ar_ok: bool = False
    state: str = "INITIALIZING"
    fps: float = 0.0
    cam_fps: float = 0.0
    truck: str = "None"
    camera_running: bool = False
    drawing_enabled: bool = True
    animation_on: bool = True
    message: str = ""
    message_kind: str = "info"        # info / warn / error
    calibrating_points: int = -1      # -1 not calibrating, else number of points clicked so far
    settings_open: bool = False
    sensitivity: float = 0.5          # 0..1
    color_name: str = "Electric blue"
    occlusion_on: bool = True
    lights_on: bool = True


@dataclass
class Button:
    id: str
    label: str
    icon: str
    rect: Tuple[int, int, int, int]
    primary: bool = False
    active: bool = False
    enabled: bool = True


def _icon(d: ImageDraw.ImageDraw, name, cx, cy, col, s=7):
    w = 2
    if name == "play":
        d.polygon([(cx - s * .6, cy - s), (cx - s * .6, cy + s), (cx + s, cy)], fill=col)
    elif name == "stop":
        d.rectangle([cx - s * .8, cy - s * .8, cx + s * .8, cy + s * .8], fill=col)
    elif name == "target":
        d.ellipse([cx - s, cy - s, cx + s, cy + s], outline=col, width=w)
        d.ellipse([cx - 2, cy - 2, cx + 2, cy + 2], fill=col)
    elif name == "grid":
        d.rectangle([cx - s, cy - s, cx + s, cy + s], outline=col, width=w)
        d.line([cx - s, cy, cx + s, cy], fill=col, width=1)
        d.line([cx, cy - s, cx, cy + s], fill=col, width=1)
    elif name == "pen":
        d.line([cx - s, cy + s, cx + s * .6, cy - s * .6], fill=col, width=w + 1)
        d.line([cx - s, cy + s, cx - s * .5, cy + s], fill=col, width=w)
    elif name == "trash":
        d.rectangle([cx - s * .7, cy - s * .4, cx + s * .7, cy + s], outline=col, width=w)
        d.line([cx - s, cy - s * .6, cx + s, cy - s * .6], fill=col, width=w)
        d.line([cx - s * .3, cy - s, cx + s * .3, cy - s], fill=col, width=w)
    elif name == "undo":
        d.arc([cx - s, cy - s * .7, cx + s, cy + s * 1.1], 180, 360, fill=col, width=w)
        d.polygon([(cx - s - 3, cy + 1), (cx - s + 5, cy + 1), (cx - s + 1, cy + 7)], fill=col)
    elif name == "reset":
        d.arc([cx - s, cy - s, cx + s, cy + s], 40, 330, fill=col, width=w)
        d.polygon([(cx + s - 6, cy - s - 1), (cx + s + 3, cy - s + 3), (cx + s - 2, cy - s + 8)], fill=col)
    elif name == "truck":
        d.rectangle([cx - s, cy - s * .5, cx + s * .5, cy + s * .4], outline=col, width=w)
        d.rectangle([cx + s * .5, cy - s * .1, cx + s, cy + s * .4], outline=col, width=w)
        for x in (cx - s * .5, cx + s * .5):
            d.ellipse([x - 2.5, cy + s * .3, x + 2.5, cy + s * .3 + 5], fill=col)
    elif name == "pause":
        d.rectangle([cx - s * .7, cy - s, cx - s * .2, cy + s], fill=col)
        d.rectangle([cx + s * .2, cy - s, cx + s * .7, cy + s], fill=col)
    elif name == "gear":
        d.ellipse([cx - s * .5, cy - s * .5, cx + s * .5, cy + s * .5], outline=col, width=w)
        for a in range(0, 360, 45):
            import math
            x, y = math.cos(math.radians(a)), math.sin(math.radians(a))
            d.line([cx + x * s * .7, cy + y * s * .7, cx + x * s, cy + y * s], fill=col, width=w + 1)


class MainWindowUI:
    SIDEBAR_W = 320
    BAR_H = 128

    def __init__(self, on_action: Callable[[str, object], None]):
        self.on_action = on_action
        self.size = (1280, 760)
        self.buttons: List[Button] = []
        self.hover: Optional[str] = None
        self.model = UIModel()
        self._settings_hits: List[Tuple[str, Tuple[int, int, int, int], object]] = []
        self.cam_rect = (0, 0, 960, 540)       # where the camera image is shown (px, top-left origin)

    # ---------------------------------------------------------------- layout
    def layout(self, width, height, cam_aspect):
        self.size = (width, height)
        sbw = self.SIDEBAR_W if width >= 1100 else 260
        bar_h = self.BAR_H
        self.sbw, self.bar_h = sbw, bar_h
        area_w, area_h = width - sbw, height - bar_h
        if area_w / area_h > cam_aspect:
            ch = area_h; cw = int(ch * cam_aspect)
        else:
            cw = area_w; ch = int(cw / cam_aspect)
        cx = (area_w - cw) // 2
        cy = (area_h - ch) // 2
        self.cam_rect = (cx, cy, cw, ch)
        self._layout_buttons(area_w, height - bar_h)
        return self.cam_rect

    def _layout_buttons(self, area_w, top):
        m = self.model
        specs = [
            ("camera", "Stop Camera" if m.camera_running else "Start Camera",
             "stop" if m.camera_running else "play", True, m.camera_running),
            ("calib_marker", "Calibrate Marker", "target", False, False),
            ("calib_points", "Calibrate 4 Points", "grid", False, m.calibrating_points >= 0),
            ("draw", "Stop Drawing" if m.drawing_enabled else "Start Drawing",
             "pause" if m.drawing_enabled else "pen", False, m.drawing_enabled),
            ("settings", "Settings", "gear", False, m.settings_open),
            ("clear", "Clear Drawing", "trash", False, False),
            ("undo", "Undo", "undo", False, False),
            ("reset", "Reset Scene", "reset", False, False),
            ("spawn", "Spawn Test Truck", "truck", False, False),
            ("anim", "Animation On" if m.animation_on else "Animation Off",
             "play" if m.animation_on else "pause", False, m.animation_on),
        ]
        pad, gap = 16, 12
        cols = 5
        bw = (area_w - 2 * pad - gap * (cols - 1)) // cols
        bh = 44
        self.buttons = []
        for i, (bid, label, icon, primary, active) in enumerate(specs):
            r, c = divmod(i, cols)
            x = pad + c * (bw + gap)
            y = top + 20 + r * (bh + gap)
            enabled = True
            if bid in ("calib_marker", "calib_points", "spawn") and not (m.camera_running or bid == "spawn"):
                enabled = bid == "spawn"
            self.buttons.append(Button(bid, label, icon, (x, y, bw, bh), primary, active, enabled))

    # ---------------------------------------------------------------- input
    def mouse_move(self, x, y):
        self.hover = None
        for b in self.buttons:
            if b.enabled and self._inside(b.rect, x, y):
                self.hover = b.id

    @staticmethod
    def _inside(r, x, y):
        return r[0] <= x < r[0] + r[2] and r[1] <= y < r[1] + r[3]

    def mouse_click(self, x, y) -> bool:
        """Returns True if the UI consumed the click."""
        if self.model.settings_open:
            for kind, rect, val in self._settings_hits:
                if self._inside(rect, x, y):
                    if kind == "slider":
                        self.on_action("sensitivity", min(1, max(0, (x - rect[0]) / rect[2])))
                    else:
                        self.on_action(kind, val)
                    return True
        for b in self.buttons:
            if b.enabled and self._inside(b.rect, x, y):
                self.on_action(b.id, None)
                return True
        cx, cy, cw, ch = self.cam_rect
        if self._inside((cx, cy, cw, ch), x, y):
            # click inside the camera view -> report image-space fraction for calibration clicks
            self.on_action("camera_click", ((x - cx) / cw, (y - cy) / ch))
            return True
        return x >= self.size[0] - self.sbw or y >= self.size[1] - self.bar_h

    # ---------------------------------------------------------------- render
    def render(self) -> np.ndarray:
        W, H = self.size
        img = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        d = ImageDraw.Draw(img)
        sbw, bh = self.sbw, self.bar_h
        # backgrounds
        d.rectangle([0, H - bh, W - sbw, H], fill=PANEL_RGBA)
        d.line([0, H - bh, W - sbw, H - bh], fill=S.HAIRLINE, width=1)
        d.rectangle([W - sbw, 0, W, H], fill=PANEL_RGBA)
        d.line([W - sbw, 0, W - sbw, H], fill=S.HAIRLINE, width=1)
        # letterbox margins around the camera view
        cx, cy, cw, ch = self.cam_rect
        aw, ah = W - sbw, H - bh
        for r in ([0, 0, aw, cy], [0, cy + ch, aw, ah], [0, cy, cx, cy + ch], [cx + cw, cy, aw, cy + ch]):
            if r[2] > r[0] and r[3] > r[1]:
                d.rectangle(r, fill=S.BG + (255,))
        self._draw_sidebar(d, W - sbw, H)
        self._draw_buttons(d)
        self._draw_overlays(d)
        if self.model.settings_open:
            self._draw_settings(d)
        return np.asarray(img)

    def _draw_sidebar(self, d, x0, H):
        m = self.model
        px = x0 + 24
        y = 24
        d.text((px, y), "TURBO", font=S.font(26, True), fill=S.TEXT)
        d.text((px, y + 34), "Finger drawing to 3D augmented reality", font=S.font(12), fill=S.TEXT_MUTED)
        y += 76
        w = self.size[0] - px - 24

        def row(title, value, ok=None):
            nonlocal y
            d.text((px, y), title, font=S.font(12), fill=S.TEXT_MUTED)
            col = S.TEXT if ok is None else (S.OK if ok else S.WARN)
            d.text((px, y + 18), value, font=S.font(16, True), fill=col)
            y += 56
            d.line([px, y - 10, px + w, y - 10], fill=S.HAIRLINE)

        row("Camera feed", m.camera_status + (f"  {m.camera_res}" if m.camera_ok else ""), m.camera_ok)
        row("Tracking", m.tracking_status, m.tracking_ok)
        fx = f"X {m.finger_xy[0]}    Y {m.finger_xy[1]}" if m.finger_xy else "X -    Y -"
        row("Finger", fx)
        row("Gesture", m.gesture)
        rec_ok = m.recognition_ok
        row("Recognition", m.recognition, rec_ok if rec_ok is not None else None)
        row("AR", m.ar_status, m.ar_ok)
        row("Truck", m.truck)
        d.text((px, y), "State", font=S.font(12), fill=S.TEXT_MUTED)
        d.text((px, y + 18), m.state.replace("_", " ").title(), font=S.font(14), fill=S.TEXT_2)
        y += 48
        d.text((px, y), f"Render {m.fps:4.0f} fps    Camera {m.cam_fps:4.0f} fps", font=S.font(12),
               fill=S.TEXT_MUTED)
        # technology labels (8px grid bottom padding so wrapped row stays clear of window border)
        tx, ty = px, H - 64
        d.text((tx, ty - 20), "Built with", font=S.font(11), fill=S.TEXT_MUTED)
        for name in ("Python", "OpenCV", "NumPy", "MediaPipe", "Panda3D"):
            tw = d.textlength(name, font=S.font(11))
            if tx + tw + 12 > self.size[0] - 24:
                tx, ty = px, ty + 24
            d.rounded_rectangle([tx, ty, tx + tw + 12, ty + 20], radius=4, outline=S.HAIRLINE, fill=S.SURFACE)
            d.text((tx + 6, ty + 3), name, font=S.font(11), fill=S.TEXT_2)
            tx += tw + 18

    def _draw_buttons(self, d):
        for b in self.buttons:
            x, y, w, h = b.rect
            if b.primary and b.enabled and not b.active:
                fill, fg, border = S.ACCENT, S.ACCENT_TEXT, S.ACCENT
            elif not b.enabled:
                fill, fg, border = S.PANEL, S.TEXT_MUTED, S.HAIRLINE
            else:
                fill = S.SURFACE_HOVER if self.hover == b.id else S.SURFACE
                fg = S.TEXT
                border = S.ACCENT if b.active and not b.primary else S.HAIRLINE
            d.rounded_rectangle([x, y, x + w, y + h], radius=8, fill=fill, outline=border, width=1)
            _icon(d, b.icon, x + 22, y + h / 2, fg)
            d.text((x + 42, y + h / 2 - 9), b.label, font=S.font(14), fill=fg)

    def _draw_overlays(self, d):
        """Messages and calibration instructions inside the camera view."""
        m = self.model
        cx, cy, cw, ch = self.cam_rect
        lines = []
        if m.calibrating_points >= 0:
            names = ["near-left", "near-right", "far-right", "far-left"]
            n = m.calibrating_points
            if n < 4:
                lines.append((f"Click corner {n + 1} of 4: {names[n]} corner of the calibration sheet", S.ACCENT))
        if m.message:
            col = {"info": S.TEXT, "warn": S.WARN, "error": S.ERR}[m.message_kind]
            lines.append((m.message, col))
        y = cy + 16
        for text, col in lines:
            tw = d.textlength(text, font=S.font(15))
            x = cx + (cw - tw) // 2
            d.rounded_rectangle([x - 14, y - 8, x + tw + 14, y + 28], radius=8, fill=(14, 16, 19, 215),
                                outline=S.HAIRLINE)
            d.text((x, y), text, font=S.font(15), fill=col)
            y += 44

    def _draw_settings(self, d):
        m = self.model
        cx, cy, cw, ch = self.cam_rect
        pw, ph = min(420, cw - 40), 330
        x0, y0 = cx + cw - pw - 20, cy + 20
        d.rounded_rectangle([x0, y0, x0 + pw, y0 + ph], radius=12, fill=(20, 23, 27, 240), outline=S.HAIRLINE)
        d.text((x0 + 20, y0 + 16), "Settings", font=S.font(18, True), fill=S.TEXT)
        self._settings_hits = []
        y = y0 + 58
        d.text((x0 + 20, y), "Drawing sensitivity", font=S.font(13), fill=S.TEXT_2)
        sx, sw = x0 + 20, pw - 40
        d.rounded_rectangle([sx, y + 30, sx + sw, y + 34], radius=2, fill=S.SURFACE_HOVER)
        d.rounded_rectangle([sx, y + 30, sx + int(sw * m.sensitivity), y + 34], radius=2, fill=S.ACCENT)
        kx = sx + int(sw * m.sensitivity)
        d.ellipse([kx - 8, y + 24, kx + 8, y + 40], fill=S.TEXT)
        self._settings_hits.append(("slider", (sx, y + 14, sw, 40), None))
        d.text((sx, y + 48), "Smooth", font=S.font(11), fill=S.TEXT_MUTED)
        d.text((sx + sw - 38, y + 48), "Precise", font=S.font(11), fill=S.TEXT_MUTED)
        y += 84
        d.text((x0 + 20, y), "Line colour", font=S.font(13), fill=S.TEXT_2)
        sxp = x0 + 20
        for name, rgb in S.SWATCHES.items():
            r = (sxp, y + 26, 36, 36)
            d.rounded_rectangle([r[0], r[1], r[0] + 36, r[1] + 36], radius=8, fill=rgb,
                                outline=S.TEXT if name == m.color_name else S.HAIRLINE,
                                width=2 if name == m.color_name else 1)
            self._settings_hits.append(("color", r, name))
            sxp += 48
        y += 84
        for label, key, val in (("Hand occludes truck", "occlusion", m.occlusion_on),
                                ("Truck lights", "lights", m.lights_on)):
            d.text((x0 + 20, y + 4), label, font=S.font(14), fill=S.TEXT)
            tx = x0 + pw - 70
            d.rounded_rectangle([tx, y, tx + 46, y + 24], radius=12, fill=S.ACCENT if val else S.SURFACE_HOVER)
            kx = tx + 34 if val else tx + 12
            d.ellipse([kx - 9, y + 3, kx + 9, y + 21], fill=S.TEXT if val else S.TEXT_2)
            self._settings_hits.append((key, (tx, y, 46, 24), None))
            y += 38


PANEL_RGBA = S.PANEL + (255,)
