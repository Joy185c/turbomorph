"""Panda3D lighting rig configuration helpers."""
from panda3d.core import AmbientLight, DirectionalLight, Vec4


def create_studio_rig(scene_np):
    amb = AmbientLight("ambient")
    amb.setColor(Vec4(0.50, 0.50, 0.52, 1.0))
    ambient_np = scene_np.attachNewNode(amb)

    key = DirectionalLight("key")
    key.setColor(Vec4(0.66, 0.64, 0.60, 1.0))
    key.setShadowCaster(True, 2048, 2048)
    key.getLens().setFilmSize(60, 60)
    key.getLens().setNearFar(20, 200)
    key_np = scene_np.attachNewNode(key)
    key_np.setPos(-40, -55, 90)
    key_np.lookAt(0, 0, 0)

    fill = DirectionalLight("fill")
    fill.setColor(Vec4(0.16, 0.18, 0.22, 1.0))
    fill_np = scene_np.attachNewNode(fill)
    fill_np.setHpr(140, -25, 0)

    for l_np in (ambient_np, key_np, fill_np):
        scene_np.setLight(l_np)
    return ambient_np, key_np, fill_np
