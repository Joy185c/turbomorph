"""Procedural Monster Truck generator (pure Python + NumPy, no Blender needed).

Writes assets/models/monster_truck/monster_truck.glb with separate, named parts:
  wheel_FL / wheel_FR / wheel_RL / wheel_RR  (origin = wheel centre, axle along X)
  spring_FL ... spring_RR                    (origin = bottom of spring, 1 unit tall in Z)
  body_group  -> chassis, bodywork, glass, bumpers, grille, lights (bobs on suspension)
  axle_front, axle_rear (+ suspension arms)

Model space (before glTF export): X right, Y forward (truck nose = +Y), Z up, ground at Z=0.
Run:  python scripts/generate_truck_model.py
"""
import json
import math
import struct
from pathlib import Path

import numpy as np

# --------------------------------------------------------------------------- mesh helpers
class Mesh:
    """Triangle soup with positions, normals and uvs."""

    def __init__(self):
        self.p, self.n, self.uv, self.idx = [], [], [], []

    def _add(self, pos, nrm, uv, tris):
        base = sum(len(x) for x in [self.p]) if False else len(self.p)
        self.p.extend(pos); self.n.extend(nrm); self.uv.extend(uv)
        self.idx.extend([[base + a, base + b, base + c] for a, b, c in tris])

    def quad(self, a, b, c, d):
        """Flat-shaded quad (a,b,c,d counter-clockwise seen from outside)."""
        a, b, c, d = map(np.array, (a, b, c, d))
        nrm = np.cross(b - a, c - a)
        l = np.linalg.norm(nrm)
        nrm = nrm / l if l > 1e-12 else np.array([0, 0, 1.0])
        self._add([a, b, c, d], [nrm] * 4, [(0, 0), (1, 0), (1, 1), (0, 1)], [(0, 1, 2), (0, 2, 3)])

    def merge(self, other, transform=None):
        pos = np.array(other.p, float)
        nrm = np.array(other.n, float)
        if transform is not None:
            pos = pos @ transform[:3, :3].T + transform[:3, 3]
            nrm = nrm @ np.linalg.inv(transform[:3, :3])
            nl = np.linalg.norm(nrm, axis=1, keepdims=True); nl[nl == 0] = 1
            nrm = nrm / nl
        self._add(list(pos), list(nrm), other.uv, [tuple(t) for t in other.idx])

    def arrays(self):
        return (np.array(self.p, np.float32), np.array(self.n, np.float32),
                np.array(self.uv, np.float32), np.array(self.idx, np.uint32))


def hexa(c):
    """Hexahedron from 8 corners: bottom 0-3 (ccw from above) then top 4-7."""
    m = Mesh()
    m.quad(c[0], c[3], c[2], c[1])      # bottom
    m.quad(c[4], c[5], c[6], c[7])      # top
    m.quad(c[0], c[1], c[5], c[4])      # front-side faces (order depends on corner layout)
    m.quad(c[1], c[2], c[6], c[5])
    m.quad(c[2], c[3], c[7], c[6])
    m.quad(c[3], c[0], c[4], c[7])
    return m


def loft(y0, y1, s0, s1, cx=0.0):
    """Tapered box along Y. s = (half_width_bottom, half_width_top, z_bottom, z_top)."""
    def ring(y, s):
        hb, ht, zb, zt = s
        return [(cx - hb, y, zb), (cx + hb, y, zb), (cx + ht, y, zt), (cx - ht, y, zt)]
    a, b = ring(y0, s0), ring(y1, s1)
    m = Mesh()
    # cross-section is a quad (a0..a3) traversed: BL, BR, TR, TL ; extrude toward +Y.
    m.quad(a[0], a[3], a[2], a[1])       # back cap (faces -Y)
    m.quad(b[0], b[1], b[2], b[3])       # front cap (faces +Y)
    m.quad(a[0], a[1], b[1], b[0])       # bottom
    m.quad(a[1], a[2], b[2], b[1])       # right
    m.quad(a[2], a[3], b[3], b[2])       # top
    m.quad(a[3], a[0], b[0], b[3])       # left
    return m


def box(cx, cy, cz, sx, sy, sz):
    """Axis-aligned box from centre and full sizes."""
    return loft(cy - sy / 2, cy + sy / 2, (sx / 2, sx / 2, cz - sz / 2, cz + sz / 2),
                (sx / 2, sx / 2, cz - sz / 2, cz + sz / 2), cx)


def lathe(profile, segments=48, axis="x", smooth=True, uv_scale=(1, 1)):
    """Revolve a 2D profile [(radial, along_axis), ...] around an axis. Smooth normals."""
    m = Mesh()
    prof = np.array(profile, float)
    n = len(prof)
    # profile normals (2D, pointing outward from axis for a ccw outline)
    tang = np.gradient(prof, axis=0)
    pn = np.stack([tang[:, 1], -tang[:, 0]], axis=1)
    l = np.linalg.norm(pn, axis=1, keepdims=True); l[l == 0] = 1
    pn /= l
    pos, nrm, uv = [], [], []
    for s in range(segments + 1):
        a = 2 * math.pi * s / segments
        ca, sa = math.cos(a), math.sin(a)
        for i in range(n):
            r, h = prof[i]
            # axis = x: ring in YZ plane
            pos.append((h, r * ca, r * sa))
            nrm.append((pn[i, 1], pn[i, 0] * ca, pn[i, 0] * sa))
            uv.append((s / segments * uv_scale[0], i / (n - 1) * uv_scale[1]))
    tris = []
    for s in range(segments):
        for i in range(n - 1):
            a = s * n + i; b = (s + 1) * n + i; c = (s + 1) * n + i + 1; d = s * n + i + 1
            tris += [(a, b, c), (a, c, d)]
    m._add([np.array(p) for p in pos], [np.array(q) for q in nrm], uv, tris)
    return m


def tube(points, radius, sides=10):
    """Tube along a polyline (used for springs). Smooth normals."""
    pts = np.array(points, float)
    m = Mesh()
    pos, nrm, uv = [], [], []
    up = np.array([0, 0, 1.0])
    for i, p in enumerate(pts):
        t = pts[min(i + 1, len(pts) - 1)] - pts[max(i - 1, 0)]
        t /= np.linalg.norm(t)
        ref = up if abs(t @ up) < 0.9 else np.array([1.0, 0, 0])
        u = np.cross(t, ref); u /= np.linalg.norm(u)
        v = np.cross(t, u)
        for k in range(sides + 1):
            a = 2 * math.pi * k / sides
            d = math.cos(a) * u + math.sin(a) * v
            pos.append(p + radius * d); nrm.append(d); uv.append((k / sides, i / (len(pts) - 1)))
    tris = []
    for i in range(len(pts) - 1):
        for k in range(sides):
            a = i * (sides + 1) + k; b = a + 1; c = a + sides + 1; d = c + 1
            tris += [(a, c, b), (b, c, d)]
    m._add([np.array(p) for p in pos], [np.array(q) for q in nrm], uv, tris)
    return m


def cylinder(p0, p1, radius, sides=16):
    """Capped cylinder between two points."""
    p0, p1 = np.array(p0, float), np.array(p1, float)
    ax = p1 - p0
    L = np.linalg.norm(ax); ax /= L
    ref = np.array([0, 0, 1.0]) if abs(ax[2]) < 0.9 else np.array([1.0, 0, 0])
    u = np.cross(ax, ref); u /= np.linalg.norm(u)
    v = np.cross(ax, u)
    m = tube([p0, p1], radius, sides)
    for cap, sgn in ((p0, -1), (p1, 1)):
        ring = [cap + radius * (math.cos(2 * math.pi * k / sides) * u + math.sin(2 * math.pi * k / sides) * v)
                for k in range(sides)]
        for k in range(sides):
            a, b = ring[k], ring[(k + 1) % sides]
            if sgn > 0:
                m._add([cap, a, b], [sgn * ax] * 3, [(.5, .5), (0, 0), (1, 0)], [(0, 1, 2)])
            else:
                m._add([cap, b, a], [sgn * ax] * 3, [(.5, .5), (0, 0), (1, 0)], [(0, 1, 2)])
    return m


def translate(x, y, z):
    t = np.eye(4); t[:3, 3] = (x, y, z); return t


# --------------------------------------------------------------------------- truck parts
WHEEL_R = 0.95          # tire radius
WHEEL_W = 0.80          # tire width
TRACK_X = 1.55          # wheel centre distance from centre line
WHEEL_Y = 1.55          # wheel centre distance front/back from centre
HUB_Z = WHEEL_R         # axle height (wheels touch the ground at Z=0)
CHASSIS_Z = (1.62, 1.85)


def make_tire():
    """Tire with chunky tread: lathe profile, plus individual tread blocks on the shoulder."""
    R, W = WHEEL_R, WHEEL_W
    h = W / 2
    prof = [(0.60, -h), (0.80, -h), (R - 0.10, -h * 0.98), (R - 0.03, -h * 0.85), (R, -h * 0.6),
            (R, h * 0.6), (R - 0.03, h * 0.85), (R - 0.10, h * 0.98), (0.80, h), (0.60, h)]
    m = lathe(prof, 56, uv_scale=(8, 1))
    # Tread lugs: blocks around the circumference
    lugs = Mesh()
    n_lugs = 28
    for k in range(n_lugs):
        a = 2 * math.pi * k / n_lugs
        c, s = math.cos(a), math.sin(a)
        blk = box(0, 0, 0, W * 0.80, 0.18, 0.13)         # block local: x width, y tangential, z radial
        rot = np.eye(4)
        # local z -> radial direction (0, c, s); local y -> tangential (0, -s, c)
        rot[:3, 0] = (1, 0, 0); rot[:3, 1] = (0, -s, c); rot[:3, 2] = (0, c, s)
        rot[:3, 3] = (0, (R + 0.015) * c, (R + 0.015) * s)
        lugs.merge(blk, rot)
        # staggered shoulder lugs
        for sx in (-1, 1):
            b2 = box(0, 0, 0, 0.14, 0.17, 0.20)
            r2 = rot.copy()
            ang = a + (math.pi / n_lugs)
            c2, s2 = math.cos(ang), math.sin(ang)
            r2[:3, 1] = (0, -s2, c2); r2[:3, 2] = (0, c2, s2)
            r2[:3, 3] = (sx * (h - 0.05), (R - 0.04) * c2, (R - 0.04) * s2)
            lugs.merge(b2, r2)
    m.merge(lugs)
    return m


def make_rim():
    """Dark metallic rim: barrel + lip + 6 spokes."""
    h = WHEEL_W / 2
    barrel = lathe([(0.72, -h + 0.02), (0.74, -h + 0.02), (0.74, h - 0.02), (0.72, h - 0.02)], 40)
    lip_o = lathe([(0.60, h + 0.01), (0.74, h + 0.01), (0.74, h - 0.05), (0.62, h - 0.12)], 40)
    lip_i = lathe([(0.60, -h - 0.01), (0.62, -h + 0.12), (0.74, -h + 0.05), (0.74, -h - 0.01)], 40)
    face = lathe([(0.0, h - 0.08), (0.62, h - 0.08), (0.62, h - 0.14), (0.0, h - 0.14)], 40)
    m = Mesh()
    for part in (barrel, lip_o, lip_i, face):
        m.merge(part)
    for k in range(6):                                   # spokes
        a = 2 * math.pi * k / 6
        sp = box(0, 0, 0, 0.12, 0.62, 0.10)               # local y length radial
        rot = np.eye(4)
        c, s = math.cos(a), math.sin(a)
        rot[:3, 1] = (0, c, s); rot[:3, 2] = (0, -s, c)
        rot[:3, 3] = (h - 0.10, 0.36 * c, 0.36 * s)
        m.merge(sp, rot)
    return m


def make_hub():
    h = WHEEL_W / 2
    m = lathe([(0.0, h - 0.04), (0.18, h - 0.04), (0.20, h - 0.10), (0.20, h - 0.20), (0.0, h - 0.20)], 24)
    for k in range(6):                                    # lug nuts
        a = 2 * math.pi * k / 6
        nut = lathe([(0.0, 0.0), (0.035, 0.0), (0.035, 0.04), (0.0, 0.04)], 8)
        m.merge(nut, translate(h - 0.04, 0.11 * math.cos(a), 0.11 * math.sin(a)))
    return m


def make_spring(turns=7, r=0.16, wire=0.035):
    """Coil spring 1 unit tall along Z, base at origin."""
    pts = []
    n = turns * 16
    for i in range(n + 1):
        t = i / n
        a = 2 * math.pi * turns * t
        pts.append((r * math.cos(a), r * math.sin(a), t))
    return tube(pts, wire, 8)


def build_parts():
    P = {}
    # ---- bodywork (red/yellow metallic paint) ----
    red = Mesh()
    # Lower body tub (slightly rounded pickup silhouette)
    red.merge(loft(-2.12, 2.24, (0.94, 0.94, 1.86, 2.34), (0.90, 0.90, 1.86, 2.26)))
    # Sculpted hood
    red.merge(loft(0.55, 2.20, (0.90, 0.84, 2.34, 2.40), (0.82, 0.76, 2.26, 2.30)))
    # Cab shell (wider at beltline, cleanly tapered toward roof)
    red.merge(loft(-1.18, 0.58, (0.91, 0.78, 2.34, 3.24), (0.91, 0.78, 2.34, 3.16)))
    # Rear pickup bed side walls (leaving center recessed for black bed liner)
    for sx in (-1, 1):
        red.merge(box(sx * 0.82, -1.65, 2.45, 0.24, 0.95, 0.26))
    red.merge(box(0, -2.06, 2.45, 1.88, 0.14, 0.26))                                       # tailgate
    for sx in (-1, 1):                                                                      # wheel-arch flares
        for sy in (-1, 1):
            red.merge(box(sx * 1.00, sy * WHEEL_Y, 2.36, 0.18, 1.48, 0.14))
    P["body_red"] = red
    # ---- black trim ----
    blk = Mesh()
    blk.merge(loft(-1.14, 0.54, (0.81, 0.81, 3.18, 3.30), (0.81, 0.81, 3.12, 3.24)))        # roof cap flush on cab
    blk.merge(box(0, -1.60, 2.35, 1.44, 0.82, 0.06))                                        # dark bed liner
    blk.merge(box(0, 2.32, 1.97, 1.86, 0.18, 0.30))                                         # front bumper
    blk.merge(box(0, -2.22, 1.97, 1.86, 0.18, 0.30))                                        # rear bumper
    blk.merge(box(0, 2.25, 2.13, 1.24, 0.06, 0.38))                                         # grille back
    blk.merge(box(0, 1.28, 2.36, 0.52, 0.62, 0.07))                                         # hood scoop base
    blk.merge(box(0, 1.22, 2.43, 0.40, 0.44, 0.09))                                         # hood scoop
    # Roof light bar solidly mounted ON the cab roof (y = 0.26 sits cleanly inside y = -1.14..0.54)
    for sx in (-1, 1):
        blk.merge(box(sx * 0.56, 0.28, 3.32, 0.08, 0.09, 0.16))                             # light bar posts
        blk.merge(box(sx * 0.96, 0.05, 1.78, 0.07, 2.25, 0.10))                             # side rock-sliders
        blk.merge(box(sx * 0.955, 0.05, 2.04, 0.02, 4.10, 0.09))                            # crisp side racing stripe
        blk.merge(box(sx * 0.55, -1.05, 2.75, 0.07, 0.07, 0.92))                            # rollbar uprights
    blk.merge(box(0, 0.28, 3.44, 1.38, 0.12, 0.14))                                         # light bar housing
    blk.merge(box(0, -1.05, 3.20, 1.16, 0.07, 0.07))                                        # rollbar top crossbar
    P["body_black"] = blk
    # ---- chrome grille bars ----
    chrome = Mesh()
    for k in range(5):
        chrome.merge(box(0, 2.29, 2.00 + k * 0.07, 1.16, 0.03, 0.028))
    P["chrome"] = chrome
    # ---- glass (tapered flush inside cab pillars, never poking outside body) ----
    glass = Mesh()
    # Front windshield flush slightly proud of front cab slope
    glass.merge(loft(0.50, 0.595, (0.76, 0.67, 2.52, 3.08), (0.74, 0.65, 2.49, 3.04)))
    # Rear cab window
    glass.merge(loft(-1.195, -1.12, (0.74, 0.66, 2.56, 3.08), (0.74, 0.66, 2.56, 3.08)))
    # Side windows tapered cleanly inside the cab walls
    glass.merge(loft(-1.02, 0.36, (0.895, 0.79, 2.56, 3.08), (0.895, 0.79, 2.56, 3.04)))
    P["glass"] = glass
    # ---- chassis ----
    ch = Mesh()
    for sx in (-1, 1):
        ch.merge(box(sx * 0.55, 0, (CHASSIS_Z[0] + CHASSIS_Z[1]) / 2, 0.22, 4.5, CHASSIS_Z[1] - CHASSIS_Z[0]))
    for y in (-1.8, -0.6, 0.6, 1.8):
        ch.merge(box(0, y, 1.74, 1.3, 0.16, 0.14))                                           # crossmembers
    ch.merge(box(0, -0.2, 1.50, 0.9, 1.6, 0.28))                                             # transmission/underbody
    ch.merge(cylinder((-0.6, 2.0, 1.40), (0.6, 2.0, 1.40), 0.09))                            # underbody details
    ch.merge(cylinder((-0.6, -2.0, 1.40), (0.6, -2.0, 1.40), 0.09))
    ch.merge(lathe([(0.0, -0.3), (0.35, -0.3), (0.35, 0.3), (0.0, 0.3)], 16), translate(0, 1.7, 1.45))
    P["chassis"] = ch
    # ---- lights (emissive) ----
    head, tail, roof = Mesh(), Mesh(), Mesh()
    for sx in (-1, 1):
        head.merge(box(sx * 0.66, 2.27, 2.13, 0.30, 0.06, 0.22))
        tail.merge(box(sx * 0.74, -2.14, 2.18, 0.26, 0.05, 0.20))
    for k in range(4):
        roof.merge(lathe([(0.0, 0.0), (0.08, 0.0), (0.09, 0.05), (0.0, 0.05)], 16),
                   translate(-0.48 + k * 0.32, 0.34, 3.44) @ _rot_x_to_y())
    P["headlights"], P["taillights"], P["roof_lights"] = head, tail, roof
    # ---- axles / suspension arms ----
    for name, y in (("axle_front", WHEEL_Y), ("axle_rear", -WHEEL_Y)):
        ax = Mesh()
        ax.merge(cylinder((-TRACK_X + 0.35, y, HUB_Z), (TRACK_X - 0.35, y, HUB_Z), 0.10))
        ax.merge(lathe([(0.0, -0.22), (0.26, -0.22), (0.30, 0.0), (0.26, 0.22), (0.0, 0.22)], 20),
                 translate(0, y, HUB_Z) @ _rot_x_to_z())
        sgn = 1 if y > 0 else -1
        for sx in (-1, 1):
            ax.merge(cylinder((sx * 0.55, y - sgn * 1.0, 1.70), (sx * 0.85, y, HUB_Z + 0.10), 0.055))   # upper link
            ax.merge(cylinder((sx * 0.30, y - sgn * 0.9, 1.45), (sx * 0.45, y, HUB_Z - 0.05), 0.055))   # lower link
            ax.merge(box(sx * 0.82, y, HUB_Z + 0.22, 0.14, 0.2, 0.12))                       # spring seat
        P[name] = ax
    return P


def _rot_x_to_y():
    """Rotate a Z-axis lathe so it points along +Y (for lights)."""
    r = np.eye(4); r[:3, :3] = [[1, 0, 0], [0, 0, -1], [0, 1, 0]]; return r


def _rot_x_to_z():
    """Lathe axis is X; rotate so it points along Y (axle differential)."""
    r = np.eye(4); r[:3, :3] = [[0, 1, 0], [1, 0, 0], [0, 0, 1]]; return r


# --------------------------------------------------------------------------- textures
def make_tire_texture(path, size=512):
    import cv2
    img = np.full((size, size, 3), 96, np.uint8)
    rng = np.random.default_rng(3)
    noise = rng.normal(0, 8, (size, size, 1))
    img = np.clip(img + noise, 0, 255).astype(np.uint8)
    for x in range(0, size, 64):
        cv2.line(img, (x, 0), (x, size), (56, 58, 62), 3)
    img = cv2.GaussianBlur(img, (3, 3), 0)
    cv2.imwrite(str(path), img)


def _stamp_lightning(img, size):
    import cv2
    bolt = np.array([
        [int(size * 0.44), int(size * 0.60)],
        [int(size * 0.53), int(size * 0.46)],
        [int(size * 0.49), int(size * 0.46)],
        [int(size * 0.57), int(size * 0.34)],
        [int(size * 0.48), int(size * 0.48)],
        [int(size * 0.52), int(size * 0.48)],
    ], dtype=np.int32)
    cv2.fillPoly(img, [bolt], (245, 250, 255), cv2.LINE_AA)
    cv2.polylines(img, [bolt], True, (20, 22, 26), 3, cv2.LINE_AA)


def make_body_texture(path, size=512, variant="red"):
    """Clean, uniform metallic body paint (stripes are now real 3D trim so nothing smears onto the bed/hood)."""
    import cv2
    base = np.zeros((size, size, 3), np.uint8)
    if variant == "yellow":
        base[:] = (28, 200, 255)                           # BGR rich Turbo Gold-Yellow
    else:
        base[:] = (34, 24, 212)                            # BGR rich Crimson Red
    rng = np.random.default_rng(5)
    base = np.clip(base + rng.normal(0, 2.5, (size, size, 1)), 0, 255).astype(np.uint8)
    cv2.imwrite(str(path), base)


# --------------------------------------------------------------------------- glTF writer
class GLB:
    def __init__(self):
        self.bin = bytearray()
        self.views, self.accessors, self.meshes, self.materials = [], [], [], []
        self.nodes, self.images, self.textures, self.samplers = [], [], [], []
        self._mat_index = {}

    def _view(self, data, target=None):
        while len(self.bin) % 4:
            self.bin.append(0)
        off = len(self.bin)
        self.bin.extend(data)
        v = {"buffer": 0, "byteOffset": off, "byteLength": len(data)}
        if target:
            v["target"] = target
        self.views.append(v)
        return len(self.views) - 1

    def _acc(self, arr, ctype, atype, target=None, minmax=False):
        vi = self._view(arr.tobytes(), target)
        a = {"bufferView": vi, "componentType": ctype, "count": int(len(arr)), "type": atype}
        if minmax:
            a["min"] = arr.min(axis=0).tolist(); a["max"] = arr.max(axis=0).tolist()
        self.accessors.append(a)
        return len(self.accessors) - 1

    def texture(self, png_path):
        data = Path(png_path).read_bytes()
        vi = self._view(data)
        self.images.append({"bufferView": vi, "mimeType": "image/png"})
        if not self.samplers:
            self.samplers.append({"magFilter": 9729, "minFilter": 9987, "wrapS": 10497, "wrapT": 10497})
        self.textures.append({"sampler": 0, "source": len(self.images) - 1})
        return len(self.textures) - 1

    def material(self, name, color, metallic=0.0, rough=0.5, emissive=None, tex=None, alpha=None):
        pbr = {"baseColorFactor": list(color) + [1.0 if alpha is None else alpha],
               "metallicFactor": metallic, "roughnessFactor": rough}
        if tex is not None:
            pbr["baseColorTexture"] = {"index": tex}
        m = {"name": name, "pbrMetallicRoughness": pbr, "doubleSided": False}
        if emissive:
            m["emissiveFactor"] = list(emissive)
        if alpha is not None and alpha < 1:
            m["alphaMode"] = "BLEND"
        self.materials.append(m)
        return len(self.materials) - 1

    @staticmethod
    def _z_up_to_y_up(a):
        """Panda-style (x, y, z-up) -> glTF (x, z, -y). Index winding is preserved
        because this is a proper rotation."""
        return np.stack([a[:, 0], a[:, 2], -a[:, 1]], axis=1).astype(np.float32)

    def mesh(self, name, mesh, mat):
        p, n, uv, idx = mesh.arrays()
        p, n = self._z_up_to_y_up(p), self._z_up_to_y_up(n)
        attrs = {"POSITION": self._acc(p, 5126, "VEC3", 34962, True),
                 "NORMAL": self._acc(n, 5126, "VEC3", 34962),
                 "TEXCOORD_0": self._acc(uv, 5126, "VEC2", 34962)}
        ind = self._acc(idx.reshape(-1), 5125, "SCALAR", 34963)
        self.meshes.append({"name": name, "primitives": [{"attributes": attrs, "indices": ind, "material": mat}]})
        return len(self.meshes) - 1

    def node(self, name, mesh=None, children=None, translation=None):
        nd = {"name": name}
        if mesh is not None:
            nd["mesh"] = mesh
        if children:
            nd["children"] = children
        if translation is not None:
            t = self._z_up_to_y_up(np.array([translation], np.float32))[0]
            nd["translation"] = [float(v) for v in t]
        self.nodes.append(nd)
        return len(self.nodes) - 1

    def save(self, path, root_children):
        root = self.node("monster_truck", children=root_children)
        doc = {"asset": {"version": "2.0", "generator": "TURBO procedural truck generator"},
               "scene": 0, "scenes": [{"nodes": [root]}], "nodes": self.nodes, "meshes": self.meshes,
               "materials": self.materials, "accessors": self.accessors, "bufferViews": self.views,
               "buffers": [{"byteLength": len(self.bin)}]}
        if self.images:
            doc.update(images=self.images, textures=self.textures, samplers=self.samplers)
        js = json.dumps(doc, separators=(",", ":")).encode()
        js += b" " * (-len(js) % 4)
        binb = bytes(self.bin) + b"\0" * (-len(self.bin) % 4)
        total = 12 + 8 + len(js) + 8 + len(binb)
        with open(path, "wb") as f:
            f.write(struct.pack("<III", 0x46546C67, 2, total))
            f.write(struct.pack("<II", len(js), 0x4E4F534A)); f.write(js)
            f.write(struct.pack("<II", len(binb), 0x004E4942)); f.write(binb)


def generate(out_dir):
    out_dir = Path(out_dir)
    tex_dir = out_dir.parent.parent / "textures"
    out_dir.mkdir(parents=True, exist_ok=True); tex_dir.mkdir(parents=True, exist_ok=True)
    tire_tex, body_tex = tex_dir / "tire.png", tex_dir / "body_paint.png"
    yellow_tex = tex_dir / "body_paint_yellow.png"
    make_tire_texture(tire_tex)
    make_body_texture(body_tex, variant="red")
    make_body_texture(yellow_tex, variant="yellow")

    g = GLB()
    t_tire, t_body = g.texture(tire_tex), g.texture(body_tex)
    M = {
        "tire": g.material("tire_rubber", (0.28, 0.29, 0.31), 0.04, 0.86, tex=t_tire),
        "rim": g.material("rim_metal", (0.50, 0.52, 0.56), 0.62, 0.26),
        "rim_red": g.material("rim_red", (0.85, 0.12, 0.12), 0.40, 0.30),
        "red": g.material("body_red", (1.0, 1.0, 1.0), 0.22, 0.26, tex=t_body),
        "black": g.material("trim_black", (0.14, 0.15, 0.17), 0.22, 0.44),
        "chrome": g.material("chrome", (0.88, 0.90, 0.92), 0.78, 0.14),
        "glass": g.material("glass", (0.16, 0.34, 0.46), 0.22, 0.08, alpha=0.88),
        "chassis": g.material("chassis_steel", (0.26, 0.28, 0.31), 0.50, 0.44),
        "spring": g.material("spring_yellow", (0.96, 0.76, 0.10), 0.32, 0.32),
        "head": g.material("headlight", (1.0, 0.98, 0.90), 0.0, 0.1, emissive=(0.9, 0.85, 0.65)),
        "tail": g.material("taillight", (0.88, 0.08, 0.08), 0.0, 0.2, emissive=(0.75, 0.0, 0.0)),
        "roof": g.material("roof_light", (1.0, 0.94, 0.75), 0.0, 0.1, emissive=(0.8, 0.7, 0.45)),
    }
    parts = build_parts()

    # --- body group ---
    body_children = []
    for key, mat in (("body_red", "red"), ("body_black", "black"), ("chrome", "chrome"),
                     ("glass", "glass"), ("chassis", "chassis"), ("headlights", "head"),
                     ("taillights", "tail"), ("roof_lights", "roof")):
        mi = g.mesh(key, parts[key], M[mat])
        body_children.append(g.node(key, mesh=mi))
    body_group = g.node("body_group", children=body_children)

    root_children = [body_group]
    for nm in ("axle_front", "axle_rear"):
        root_children.append(g.node(nm, mesh=g.mesh(nm, parts[nm], M["chassis"])))

    spring = make_spring()
    spring_mesh = g.mesh("spring", spring, M["spring"])
    tire_mesh = g.mesh("tire", make_tire(), M["tire"])
    rim_mesh = g.mesh("rim", make_rim(), M["rim"])
    hub_mesh = g.mesh("hub", make_hub(), M["rim_red"])
    for fb, sy in (("F", 1), ("R", -1)):
        for lr, sx in (("L", -1), ("R", 1)):
            wheel_children = [g.node(f"tire_{fb}{lr}", mesh=tire_mesh),
                              g.node(f"rim_{fb}{lr}", mesh=rim_mesh),
                              g.node(f"hub_{fb}{lr}", mesh=hub_mesh)]
            wheel = g.node(f"wheel_{fb}{lr}", children=wheel_children,
                           translation=(sx * TRACK_X, sy * WHEEL_Y, HUB_Z))
            if sx < 0:      # mirror left wheels so the rim face points outward
                g.nodes[wheel]["rotation"] = [0, 1, 0, 0]       # 180 deg about glTF Y (= model Z)
            root_children.append(wheel)
            root_children.append(g.node(f"spring_{fb}{lr}", mesh=spring_mesh,
                                        translation=(sx * 0.82, sy * WHEEL_Y, HUB_Z + 0.28)))
    out = out_dir / "monster_truck.glb"
    g.save(out, root_children)
    return out


if __name__ == "__main__":
    here = Path(__file__).resolve().parent.parent
    print("Wrote", generate(here / "assets" / "models" / "monster_truck"))
