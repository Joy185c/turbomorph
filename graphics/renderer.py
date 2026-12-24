"""Compositor: stacks the live camera image, the 3D scene, the hand-occlusion layer and the UI.

Panda3D display regions are drawn in order of their `sort` value:
    -10  background: live webcam texture
      0  3D scene (truck) - only clears depth, so the webcam stays visible behind it
      5  hand layer: the real hand cut out of the camera image, drawn OVER the truck
     10  UI overlay (full window)
"""
import logging

import numpy as np
from panda3d.core import (CardMaker, Camera, DisplayRegion, NodePath, OrthographicLens, SamplerState,
                          Texture, TransparencyAttrib)

log = logging.getLogger("turbo.renderer")


def _ortho_layer(win, name, sort, transparent=False):
    root = NodePath(name)
    lens = OrthographicLens(); lens.setFilmSize(2, 2); lens.setNearFar(-10, 10)
    cam = Camera(name + "_cam"); cam.setLens(lens)
    cam_np = root.attachNewNode(cam)
    dr = win.makeDisplayRegion()
    dr.setSort(sort)
    dr.setCamera(cam_np)
    dr.setClearColorActive(False)
    dr.setClearDepthActive(False)
    cm = CardMaker(name + "_card"); cm.setFrame(-1, 1, -1, 1)
    card = root.attachNewNode(cm.generate())
    root.setDepthTest(False); root.setDepthWrite(False)
    root.setLightOff(); root.setShaderOff()
    if transparent:
        card.setTransparency(TransparencyAttrib.MAlpha)
    return root, card, dr


class Compositor:
    def __init__(self, base):
        self.base = base
        self.win = base.win
        self.bg_tex = Texture("webcam")
        self.bg_tex.setMinfilter(SamplerState.FT_linear)
        self.bg_tex.setMagfilter(SamplerState.FT_linear)
        self.bg_root, self.bg_card, self.bg_dr = _ortho_layer(self.win, "bg", -10)
        self.bg_card.setTexture(self.bg_tex)
        self._bg_size = None

        # 3D scene region = the default display region created by ShowBase
        self.scene_dr = base.cam.node().getDisplayRegion(0)
        self.scene_dr.setSort(0)
        self.scene_dr.setClearColorActive(False)       # keep the webcam visible
        self.scene_dr.setClearDepthActive(True)
        base.cam2d.node().setActive(False)

        self.hand_tex = Texture("hand")
        self.hand_root, self.hand_card, self.hand_dr = _ortho_layer(self.win, "hand", 5, True)
        self.hand_card.setTexture(self.hand_tex)
        self.hand_dr.setActive(False)
        self._hand_size = None

        self.ui_tex = Texture("ui")
        self.ui_root, self.ui_card, self.ui_dr = _ortho_layer(self.win, "ui", 10, True)
        self.ui_card.setTexture(self.ui_tex)
        self._ui_size = None
        self.headless_ui = False
        self.viewport_px = (100, 100)
        self.set_layout((0, 0, 100, 100))

    def set_headless_ui(self, headless: bool):
        self.headless_ui = headless
        self.ui_dr.setActive(not headless)

    def set_aspect_viewport(self, cam_w: int, cam_h: int):
        """Render the AR camera + 3D scene into an exact-aspect sub-region (0..vw, 0..vh) at bottom-left."""
        W, H = self.win.getXSize(), self.win.getYSize()
        scale = min(W / max(cam_w, 1), H / max(cam_h, 1))
        vw = max(2, min(W, int(round(cam_w * scale))))
        vh = max(2, min(H, int(round(cam_h * scale))))
        self.viewport_px = (vw, vh)
        r, t = vw / W, vh / H
        for dr in (self.bg_dr, self.scene_dr, self.hand_dr):
            dr.setDimensions(0.0, r, 0.0, t)

    # ---- layout ----
    def set_layout(self, cam_rect_px):
        """cam_rect_px = (x, y, w, h) of the camera view, top-left origin, in window pixels."""
        if self.headless_ui:
            return
        W, H = self.win.getXSize(), self.win.getYSize()
        x, y, w, h = cam_rect_px
        self.viewport_px = (w, h)
        l, r = x / W, (x + w) / W
        t, b = 1 - y / H, 1 - (y + h) / H
        for dr in (self.bg_dr, self.scene_dr, self.hand_dr):
            dr.setDimensions(l, r, b, t)
        self.ui_dr.setDimensions(0, 1, 0, 1)

    # ---- uploads ----
    def set_background(self, frame_bgr):
        h, w = frame_bgr.shape[:2]
        if self._bg_size != (w, h):
            self.bg_tex.setup2dTexture(w, h, Texture.T_unsigned_byte, Texture.F_rgb8)
            self._bg_size = (w, h)
        # Panda expects the bottom row first, so flip vertically.
        self.bg_tex.setRamImageAs(np.ascontiguousarray(frame_bgr[::-1]).tobytes(), "BGR")

    def set_hand_layer(self, frame_bgr, alpha):
        """alpha: uint8 (h, w) mask of the hand; frame is the clean camera image."""
        h, w = frame_bgr.shape[:2]
        if self._hand_size != (w, h):
            self.hand_tex.setup2dTexture(w, h, Texture.T_unsigned_byte, Texture.F_rgba8)
            self._hand_size = (w, h)
        rgba = np.dstack([frame_bgr, alpha])
        self.hand_tex.setRamImageAs(np.ascontiguousarray(rgba[::-1]).tobytes(), "BGRA")
        self.hand_dr.setActive(True)

    def hide_hand_layer(self):
        self.hand_dr.setActive(False)

    def set_ui(self, rgba):
        h, w = rgba.shape[:2]
        if self._ui_size != (w, h):
            self.ui_tex.setup2dTexture(w, h, Texture.T_unsigned_byte, Texture.F_rgba8)
            self._ui_size = (w, h)
        self.ui_tex.setRamImageAs(np.ascontiguousarray(rgba[::-1]).tobytes(), "RGBA")
