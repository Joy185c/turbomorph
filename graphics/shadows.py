"""Shadow catcher and contact shadow helpers for AR ground contact."""
from panda3d.core import CardMaker, ColorBlendAttrib, Material

from graphics.materials import shadow_blob, texture_from_rgba


def create_contact_shadow(parent_np):
    cm = CardMaker("contact_shadow")
    cm.setFrame(-0.5, 0.5, -0.5, 0.5)
    blob = parent_np.attachNewNode(cm.generate())
    blob.setP(-90)
    blob.setZ(0.05)
    blob.setTexture(texture_from_rgba(shadow_blob(128), "contact_blob"))
    blob.setShaderOff()
    blob.setLightOff()
    blob.setAttrib(ColorBlendAttrib.make(ColorBlendAttrib.MAdd, ColorBlendAttrib.OFbufferColor, ColorBlendAttrib.OZero))
    blob.setDepthWrite(False)
    blob.setBin("fixed", 11)
    return blob


def create_shadow_catcher_material() -> Material:
    mat = Material()
    mat.setAmbient((1, 1, 1, 1))
    mat.setDiffuse((1, 1, 1, 1))
    mat.setSpecular((0, 0, 0, 1))
    mat.setShininess(1)
    return mat
