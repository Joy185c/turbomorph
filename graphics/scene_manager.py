"""3D scene: lights, shadow catcher, the Monster Truck, dust and light glow."""
import logging
import math
import random

import numpy as np
from panda3d.core import (AmbientLight, BillboardEffect, Camera, ColorBlendAttrib, DirectionalLight,
                          Material, NodePath, PerspectiveLens, TransparencyAttrib, CardMaker,
                          LColor, Vec3, Vec4, ColorAttrib, DepthWriteAttrib, AntialiasAttrib)

import config
from graphics.materials import radial_blob, shadow_blob, texture_from_rgba

log = logging.getLogger("turbo.scene")

MODEL_LENGTH_UNITS = 4.7      # truck length in model units (see vehicle/truck_model.py)


class Dust:
    """A small pool of soft billboard puffs that rise, grow and fade."""

    def __init__(self, parent, n=48):
        tex = texture_from_rgba(radial_blob(64, 1.5, (196, 184, 166)), "dust")
        cm = CardMaker("puff"); cm.setFrame(-0.5, 0.5, -0.5, 0.5)
        self.items = []
        self.root = parent.attachNewNode("dust")
        self.root.setTransparency(TransparencyAttrib.MAlpha)
        self.root.setDepthWrite(False)
        self.root.setLightOff(); self.root.setShaderOff()
        for _ in range(n):
            np_ = self.root.attachNewNode(cm.generate())
            np_.setTexture(tex); np_.setBillboardPointEye(); np_.hide()
            self.items.append({"np": np_, "life": 0.0, "age": 0.0, "v": Vec3(0), "s0": 1.0})
        self._cursor = 0

    def emit(self, pos, size_cm, vel):
        it = self.items[self._cursor]; self._cursor = (self._cursor + 1) % len(self.items)
        it.update(life=random.uniform(0.6, 1.1), age=0.0, s0=size_cm * random.uniform(0.5, 0.9),
                  v=Vec3(vel[0] + random.uniform(-.8, .8), vel[1] + random.uniform(-.8, .8),
                         random.uniform(.6, 1.8)))
        it["np"].setPos(pos); it["np"].show()

    def update(self, dt):
        for it in self.items:
            if it["life"] <= 0:
                continue
            it["age"] += dt
            if it["age"] >= it["life"]:
                it["life"] = 0; it["np"].hide(); continue
            f = it["age"] / it["life"]
            it["np"].setPos(it["np"].getPos() + it["v"] * dt)
            it["np"].setScale(it["s0"] * (1 + 2.2 * f))
            it["np"].setColorScale(1, 1, 1, 0.38 * (1 - f))

    def clear(self):
        for it in self.items:
            it["life"] = 0; it["np"].hide()


class SceneManager:
    def __init__(self, base, parent=None):
        self.base = base
        self.scene = (parent or base.render).attachNewNode("ar_scene")
        self.scene.setAntialias(AntialiasAttrib.MAuto)
        self.truck = None            # root NodePath of the truck model
        self.parts = {}
        self.truck_scale = 2.5
        self.lights_on = True
        self._setup_lights()
        self._setup_shadow_catcher()
        self.dust = Dust(self.scene)
        self._glow_nodes = []
        self._setup_camera_node()

    # ------------------------------------------------------------------ camera
    def _setup_camera_node(self):
        self.lens = PerspectiveLens()
        self.lens.setNearFar(1.0, 5000.0)
        base_cam = self.base.cam
        base_cam.node().setLens(self.lens)
        self.cam_np = self.base.camera

    def set_camera(self, pose, image_size):
        """Place the virtual camera so the 3D scene lines up with the real camera image."""
        w, h = image_size
        K = pose.K
        self.lens.setFilmSize(w, h)
        self.lens.setFocalLength(float(K[1, 1]))
        self.lens.setFilmOffset(float(K[0, 2] - w / 2), float(-(K[1, 2] - h / 2)))
        right, fwd, up = pose.camera_axes()
        pos = pose.camera_position()
        from panda3d.core import LMatrix4f
        m = LMatrix4f(right[0], right[1], right[2], 0,
                      fwd[0], fwd[1], fwd[2], 0,
                      up[0], up[1], up[2], 0,
                      pos[0], pos[1], pos[2], 1)
        self.cam_np.setMat(m)
        # keep the key light's shadow frustum centred on the table
        self.update_shadow_focus()

    # ------------------------------------------------------------------ lights
    def _setup_lights(self):
        amb = AmbientLight("ambient"); amb.setColor(Vec4(0.58, 0.58, 0.62, 1))
        self.ambient = self.scene.attachNewNode(amb)
        key = DirectionalLight("key"); key.setColor(Vec4(0.96, 0.92, 0.86, 1))
        key.setShadowCaster(True, 2048, 2048)
        key.getLens().setFilmSize(60, 60); key.getLens().setNearFar(20, 200)
        self.key = self.scene.attachNewNode(key)
        self.key.setPos(-40, -55, 90); self.key.lookAt(0, 0, 0)
        fill = DirectionalLight("fill"); fill.setColor(Vec4(0.40, 0.44, 0.52, 1))
        self.fill = self.scene.attachNewNode(fill)
        self.fill.setHpr(140, -25, 0)
        for l in (self.ambient, self.key, self.fill):
            self.scene.setLight(l)
        self.scene.setShaderAuto()

    def update_shadow_focus(self, center=(0, 0, 0), size=None):
        size = size or max(40.0, self.truck_scale * 12)
        self.key.node().getLens().setFilmSize(size, size)
        self.key.setPos(center[0] - 0.5 * 90, center[1] - 0.65 * 90, 90 + center[2])
        self.key.lookAt(*center)

    # ------------------------------------------------------------------ shadow catcher
    def _setup_shadow_catcher(self):
        """A transparent ground plane that only darkens the video where shadows fall.
        Uses multiplicative blending: lit areas stay white (no change), shadowed areas darken."""
        cm = CardMaker("catcher"); cm.setFrame(-150, 150, -150, 150)
        self.catcher = self.scene.attachNewNode(cm.generate())
        self.catcher.setP(-90); self.catcher.setZ(0.03)
        mat = Material(); mat.setAmbient((1, 1, 1, 1)); mat.setDiffuse((1, 1, 1, 1))
        mat.setSpecular((0, 0, 0, 1)); mat.setShininess(1)
        self.catcher.setMaterial(mat, 1)
        self.catcher.setAttrib(ColorBlendAttrib.make(ColorBlendAttrib.MAdd, ColorBlendAttrib.OFbufferColor,
                                                      ColorBlendAttrib.OZero))
        self.catcher.setDepthWrite(False)
        self.catcher.setBin("fixed", 10)
        self.catcher.setTwoSided(True)
        self.catcher.hide()
        # soft contact shadow (ambient occlusion look) under the vehicle
        cm2 = CardMaker("blob"); cm2.setFrame(-0.5, 0.5, -0.5, 0.5)
        self.blob = self.scene.attachNewNode(cm2.generate())
        self.blob.setP(-90); self.blob.setZ(0.05)
        self.blob.setTexture(texture_from_rgba(shadow_blob(128), "blob"))
        self.blob.setShaderOff(); self.blob.setLightOff()
        self.blob.setAttrib(ColorBlendAttrib.make(ColorBlendAttrib.MAdd, ColorBlendAttrib.OFbufferColor,
                                                   ColorBlendAttrib.OZero))
        self.blob.setDepthWrite(False)
        self.blob.setTwoSided(True)
        self.blob.setBin("background", 15)
        self.blob.hide()

    # ------------------------------------------------------------------ truck
    def load_truck(self):
        path = config.MODEL_GLB
        if not path.exists():
            raise FileNotFoundError(f"Truck model missing: {path}. Run scripts/generate_truck_model.py")
        from panda3d.core import Filename
        model = self.base.loader.loadModel(Filename.fromOsSpecific(str(path)))
        if model is None or model.isEmpty():
            raise RuntimeError("Panda3D could not load the truck model (is panda3d-gltf installed?)")
        self.truck = self.scene.attachNewNode("truck_root")
        model.reparentTo(self.truck)
        self.model = model
        self.parts = {}
        for name in ("body_group", "axle_front", "axle_rear"):
            self.parts[name] = model.find(f"**/{name}")
        for fb in "FR":
            for lr in "LR":
                w = model.find(f"**/wheel_{fb}{lr}")
                spin = w.attachNewNode(f"spin_{fb}{lr}")
                for ch in list(w.getChildren()):
                    if ch != spin:
                        ch.wrtReparentTo(spin)
                self.parts[f"wheel_{fb}{lr}"] = w
                self.parts[f"spin_{fb}{lr}"] = spin
                self.parts[f"spring_{fb}{lr}"] = model.find(f"**/spring_{fb}{lr}")
        missing = [k for k, v in self.parts.items() if v.isEmpty()]
        if missing:
            raise RuntimeError(f"Truck model is missing parts: {missing}")
        self.paint_name = "yellow"
        self._make_light_glows()
        self.truck.hide()
        self.truck.setTwoSided(False)
        self.set_paint("yellow")
        log.info("Truck model loaded with %d parts", len(self.parts))

    def set_paint(self, variant: str = "yellow"):
        """Hot-swap between 'yellow' (Turbo Yellow) and 'red' (Crimson Red) body paint."""
        if self.truck is None:
            return
        self.paint_name = "yellow" if variant == "yellow" else "red"
        fname = "body_paint_yellow.png" if self.paint_name == "yellow" else "body_paint.png"
        tex_path = config.ASSETS / "textures" / fname
        if tex_path.exists():
            from panda3d.core import Filename
            tex = self.base.loader.loadTexture(Filename.fromOsSpecific(str(tex_path)))
            body_red = self.model.find("**/body_red")
            if not body_red.isEmpty() and tex is not None:
                body_red.setTexture(tex, 1)

    def _make_light_glows(self):
        """Soft additive glow sprites at the headlights and roof lights."""
        tex = texture_from_rgba(radial_blob(128, 2.0, (255, 240, 200)), "glow")
        cm = CardMaker("glow"); cm.setFrame(-0.5, 0.5, -0.5, 0.5)
        body = self.parts["body_group"]
        specs = [((-0.66, 2.34, 2.13), 0.72), ((0.66, 2.34, 2.13), 0.72)] + \
                [((-0.48 + k * 0.32, 0.38, 3.44), 0.40) for k in range(4)]
        self._glow_nodes = []
        for pos, s in specs:
            g = body.attachNewNode(cm.generate())
            g.setTexture(tex); g.setPos(*pos); g.setScale(s * 1.3)
            g.setBillboardPointEye(); g.setLightOff(); g.setShaderOff()
            g.setTransparency(TransparencyAttrib.MAlpha)
            g.setAttrib(ColorBlendAttrib.make(ColorBlendAttrib.MAdd, ColorBlendAttrib.OIncomingAlpha,
                                               ColorBlendAttrib.OOne))
            g.setDepthWrite(False); g.setBin("fixed", 20)
            self._glow_nodes.append(g)

    def set_lights_on(self, on):
        self.lights_on = on
        for g in self._glow_nodes:
            g.show() if on else g.hide()

    def show_truck(self, visible=True):
        if self.truck is None:
            return
        for n in (self.truck, self.blob, self.catcher):
            n.show() if visible else n.hide()
        if not visible:
            self.dust.clear()

    def place_truck(self, ctrl, extra_scale=1.0, alpha=1.0):
        """Apply a TruckController state to the 3D model."""
        if self.truck is None:
            return
        s = ctrl.scale * extra_scale
        self.truck_scale = s
        self.truck.setPos(ctrl.x, ctrl.y, 0)
        self.truck.setH(ctrl.heading)
        self.truck.setScale(s)
        if alpha < 0.999:
            self.truck.setTransparency(TransparencyAttrib.MAlpha)
            self.truck.setColorScale(1, 1, 1, alpha)
        else:
            self.truck.clearTransparency()
            self.truck.setColorScale(1, 1, 1, 1)
        # body on suspension
        bg = self.parts["body_group"]
        bg.setZ(ctrl.body_bob)
        bg.setP(ctrl.body_pitch_deg)
        bg.setR(ctrl.body_roll_deg)
        # wheels (left wheels are mirrored in the model, so their spin is reversed)
        order = ["FL", "FR", "RL", "RR"]
        for i, n in enumerate(order):
            ang = math.degrees(ctrl.wheel_angle[i])
            self.parts[f"spin_{n}"].setP(ang if n[1] == "L" else -ang)
        for i, n in enumerate(order):
            self.parts[f"spring_{n}"].setSz(ctrl.spring_lengths()[i])
        # soft contact shadow follows the truck footprint (CardMaker quad is X-Z before -90 pitch)
        self.blob.setPos(ctrl.x, ctrl.y, 0.05)
        self.blob.setH(ctrl.heading)
        self.blob.setScale(s * 4.4, 1, s * 6.0)
        self.blob.setColorScale(1, 1, 1, alpha)
        self.update_shadow_focus((ctrl.x, ctrl.y, 0), size=max(40.0, s * 14))
        # dust behind the rear wheels when moving
        if abs(ctrl.speed) > 1.5 and random.random() < min(1.0, abs(ctrl.speed) / 8):
            rad = math.radians(ctrl.heading)
            fx, fy = -math.sin(rad), math.cos(rad)
            for sx in (-1, 1):
                px = ctrl.x - fx * 1.55 * s + (-fy) * sx * 1.55 * s * -1
                py = ctrl.y - fy * 1.55 * s + (fx) * sx * 1.55 * s * -1
                self.dust.emit((px, py, 0.4), s * 0.45, (-fx * ctrl.speed * 0.15, -fy * ctrl.speed * 0.15))

    def update(self, dt):
        self.dust.update(dt)
