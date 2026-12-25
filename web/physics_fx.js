/**
 * ROOM RACER / TURBO AR — Pooled Physics Visual Effects
 *
 * Lightweight zero-GC ring buffer for real tire skid marks on Y = 0.014,
 * driven strictly by actual tire slip speed, hard braking, and rollover scrape.
 */
import * as THREE from "three";

export class SkidMarkPool {
  constructor(scene, maxMarks = 160) {
    this.scene = scene;
    this.maxMarks = maxMarks;
    this.marks = [];
    this.cursor = 0;

    const geo = new THREE.PlaneGeometry(0.46, 0.88);
    geo.rotateX(-Math.PI / 2);

    for (let i = 0; i < maxMarks; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0x0e1014,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.visible = false;
      scene.add(mesh);
      this.marks.push({ mesh, age: 0, life: 0, baseOpacity: 0.4 });
    }
  }

  stamp(wx, wz, heading, scale = 1, opacity = 0.4) {
    const slot = this.marks[this.cursor];
    this.cursor = (this.cursor + 1) % this.maxMarks;
    slot.mesh.position.set(wx, 0.014, wz);
    slot.mesh.rotation.set(0, heading, 0);
    slot.mesh.scale.set(scale * 0.92, 1, scale * 1.15);
    slot.baseOpacity = Math.max(0.1, Math.min(0.6, opacity));
    slot.mesh.material.opacity = slot.baseOpacity;
    slot.age = 0;
    slot.life = 8.5;
    slot.mesh.visible = true;
  }

  clear() {
    for (const m of this.marks) {
      m.life = 0;
      m.mesh.visible = false;
    }
  }

  update(dt) {
    for (const m of this.marks) {
      if (m.life <= 0) continue;
      m.age += dt;
      if (m.age >= m.life) {
        m.life = 0;
        m.mesh.visible = false;
        continue;
      }
      const f = 1 - m.age / m.life;
      m.mesh.material.opacity = m.baseOpacity * (f * f);
    }
  }
}
