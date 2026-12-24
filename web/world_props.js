/**
 * TURBOMORPH — World-Space Interactive Props & Persistent Tire Skid Marks
 *
 * Includes:
 *   1. SkidMarkPool      — Ring buffer of dark rubber drift/brake/landing tracks on Y=0.02
 *   2. 3D Jump Ramps     — Sloped wedge geometry with exact height/pitch query so vehicles
 *                          smoothly climb and launch airborne off the lip!
 *   3. 3D Boost Pads     — Animated cyan chevron strips giving instant turbo surge + sparks
 *   4. Physics Cones     — Knockable orange safety cones with tumble, gravity & bounce
 */
import * as THREE from "three";

// =========================================================================
// 1. Pooled Tire Skid Marks (Zero GC overhead, silky smooth 120 Hz!)
// =========================================================================
export class SkidMarkPool {
  constructor(scene, maxMarks = 220) {
    this.scene = scene;
    this.maxMarks = maxMarks;
    this.marks = [];
    this.cursor = 0;

    const geo = new THREE.PlaneGeometry(0.46, 0.92);
    geo.rotateX(-Math.PI / 2);

    for (let i = 0; i < maxMarks; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0x0d0f12,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.visible = false;
      scene.add(mesh);
      this.marks.push({ mesh, age: 0, life: 0, baseOpacity: 0.42 });
    }
  }

  stamp(wx, wz, heading, scale = 1, opacity = 0.42) {
    const slot = this.marks[this.cursor];
    this.cursor = (this.cursor + 1) % this.maxMarks;
    slot.mesh.position.set(wx, 0.022, wz);
    slot.mesh.rotation.set(0, heading, 0);
    slot.mesh.scale.set(scale * 0.95, 1, scale * 1.15);
    slot.baseOpacity = Math.max(0.12, Math.min(0.62, opacity));
    slot.mesh.material.opacity = slot.baseOpacity;
    slot.age = 0;
    slot.life = 9.0; // Fade gently over ~9 seconds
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

// =========================================================================
// Helper Textures for 3D Ramps & Boost Pads
// =========================================================================
function makeRampStripeTex() {
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 128;
  const g = c.getContext("2d");
  g.fillStyle = "#262d36";
  g.fillRect(0, 0, 128, 128);
  // Crisp amber/cyan launch chevrons
  g.strokeStyle = "#f4be2a";
  g.lineWidth = 10;
  for (let y = 26; y <= 116; y += 34) {
    g.beginPath();
    g.moveTo(18, y + 14);
    g.lineTo(64, y - 10);
    g.lineTo(110, y + 14);
    g.stroke();
  }
  g.fillStyle = "#5fd1f8";
  g.fillRect(0, 0, 10, 128);
  g.fillRect(118, 0, 10, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeBoostPadTex() {
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 256;
  const g = c.getContext("2d");
  g.fillStyle = "rgba(8, 22, 34, 0.72)";
  g.fillRect(0, 0, 128, 256);
  g.strokeStyle = "#00d4ff";
  g.lineWidth = 12;
  for (let y = 44; y <= 230; y += 54) {
    g.beginPath();
    g.moveTo(20, y + 22);
    g.lineTo(64, y - 16);
    g.lineTo(108, y + 22);
    g.stroke();
  }
  g.strokeStyle = "#fff3a1";
  g.lineWidth = 5;
  for (let y = 44; y <= 230; y += 54) {
    g.beginPath();
    g.moveTo(32, y + 18);
    g.lineTo(64, y - 9);
    g.lineTo(96, y + 18);
    g.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// Build a clean wedge ramp facing -Z (car approaches from +Z, climbs toward -Z lip)
function buildRampMesh(width, length, height, matTop, matSide) {
  const group = new THREE.Group();
  const shape = new THREE.Shape();
  shape.moveTo(0, 0);
  shape.lineTo(length, 0);
  shape.lineTo(length, height);
  shape.closePath();

  const extrude = new THREE.ExtrudeGeometry(shape, { depth: width, bevelEnabled: false });
  // Orient so local x = width (centered), local z runs +length/2 (low entry) -> -length/2 (high lip)
  extrude.translate(-length / 2, 0, -width / 2);
  extrude.rotateY(Math.PI / 2);
  const body = new THREE.Mesh(extrude, matSide);
  body.castShadow = true;
  body.receiveShadow = true;
  group.add(body);

  // Sloped top launch deck with chevron texture
  const slopeLen = Math.hypot(length, height);
  const slopeAng = Math.atan2(height, length);
  const deck = new THREE.Mesh(new THREE.PlaneGeometry(width, slopeLen), matTop);
  deck.rotation.x = -Math.PI / 2 + slopeAng;
  deck.position.set(0, height * 0.5 + 0.03, 0);
  group.add(deck);

  return group;
}

function buildConeMesh(matOrange, matWhite) {
  const g = new THREE.Group();
  const base = new THREE.Mesh(new THREE.BoxGeometry(0.72, 0.1, 0.72), matOrange);
  base.position.y = 0.05;
  base.castShadow = true;
  g.add(base);

  const body = new THREE.Mesh(new THREE.ConeGeometry(0.28, 0.92, 12), matOrange);
  body.position.y = 0.52;
  body.castShadow = true;
  g.add(body);

  const band = new THREE.Mesh(new THREE.CylinderGeometry(0.145, 0.19, 0.18, 12), matWhite);
  band.position.y = 0.56;
  g.add(band);

  return g;
}

// =========================================================================
// 2. Dynamic World Props Manager (Ramps, Boost Pads & Knockable Cones)
// =========================================================================
export class WorldPropsManager {
  constructor(scene) {
    this.scene = scene;
    this.group = new THREE.Group();
    this.scene.add(this.group);

    this.visible = true;
    this.ramps = [];
    this.pads = [];
    this.cones = [];
    this.nextSpawnDist = 14;
    this.lastAnchorX = 0;
    this.lastAnchorZ = 0;
    this.waveCount = 0;

    // Shared materials (fast GPU instancing / minimal draw state changes)
    this.rampTopMat = new THREE.MeshStandardMaterial({
      map: makeRampStripeTex(),
      roughness: 0.42,
      metalness: 0.25,
    });
    this.rampSideMat = new THREE.MeshStandardMaterial({
      color: 0x1e242c,
      roughness: 0.55,
      metalness: 0.45,
    });
    this.padGeo = new THREE.PlaneGeometry(3.3, 5.2);
    this.padGeo.rotateX(-Math.PI / 2);
    this.padMat = new THREE.MeshBasicMaterial({
      map: makeBoostPadTex(),
      transparent: true,
      depthWrite: false,
      opacity: 0.9,
    });
    this.coneOrangeMat = new THREE.MeshStandardMaterial({
      color: 0xf97316,
      roughness: 0.45,
      metalness: 0.08,
    });
    this.coneWhiteMat = new THREE.MeshStandardMaterial({
      color: 0xf2f5f8,
      emissive: 0x3a4048,
      roughness: 0.35,
    });
  }

  setVisible(on) {
    this.visible = on;
    this.group.visible = on;
  }

  clear() {
    for (const r of this.ramps) this.group.remove(r.mesh);
    for (const p of this.pads) this.group.remove(p.mesh);
    for (const c of this.cones) this.group.remove(c.mesh);
    this.ramps = [];
    this.pads = [];
    this.cones = [];
    this.waveCount = 0;
  }

  resetAt(x, z, heading) {
    this.clear();
    this.lastAnchorX = x;
    this.lastAnchorZ = z;
    this.nextSpawnDist = 14;
    // Place an inviting starter Boost Pad, Jump Ramp, and Cone pair downrange!
    const fx = -Math.sin(heading);
    const fz = -Math.cos(heading);
    const rx = Math.cos(heading);
    const rz = -Math.sin(heading);

    this.spawnPad(x + fx * 11, z + fz * 11, heading);
    this.spawnCone(x + fx * 15 - rx * 2.1, z + fz * 15 - rz * 2.1);
    this.spawnCone(x + fx * 15 + rx * 2.1, z + fz * 15 + rz * 2.1);
    this.spawnRamp(x + fx * 22, z + fz * 22, heading);
    this.spawnCone(x + fx * 28 - rx * 1.4, z + fz * 28 - rz * 1.4);
    this.spawnCone(x + fx * 28 + rx * 1.4, z + fz * 28 + rz * 1.4);
    this.lastAnchorX = x + fx * 22;
    this.lastAnchorZ = z + fz * 22;
  }

  spawnRamp(wx, wz, heading, width = 3.8, length = 5.4, height = 1.65) {
    const mesh = buildRampMesh(width, length, height, this.rampTopMat, this.rampSideMat);
    mesh.position.set(wx, 0, wz);
    mesh.rotation.y = heading;
    this.group.add(mesh);
    this.ramps.push({ mesh, x: wx, z: wz, heading, width, length, height, cooldown: 0 });
    if (this.ramps.length > 6) {
      this.group.remove(this.ramps.shift().mesh);
    }
  }

  spawnPad(wx, wz, heading) {
    const mesh = new THREE.Mesh(this.padGeo, this.padMat);
    mesh.position.set(wx, 0.025, wz);
    mesh.rotation.y = heading;
    this.group.add(mesh);
    this.pads.push({ mesh, x: wx, z: wz, heading, halfW: 1.85, halfL: 2.7, cooldown: 0 });
    if (this.pads.length > 6) {
      this.group.remove(this.pads.shift().mesh);
    }
  }

  spawnCone(wx, wz) {
    const mesh = buildConeMesh(this.coneOrangeMat, this.coneWhiteMat);
    mesh.position.set(wx, 0, wz);
    this.group.add(mesh);
    this.cones.push({
      mesh,
      x: wx,
      y: 0,
      z: wz,
      vx: 0,
      vy: 0,
      vz: 0,
      rxVel: 0,
      rzVel: 0,
      hit: false,
    });
    if (this.cones.length > 20) {
      this.group.remove(this.cones.shift().mesh);
    }
  }

  /**
   * Returns exact ground ramp height & launch trigger if vehicle is positioned on any ramp deck.
   */
  sampleRamp(wx, wz) {
    let bestH = 0;
    let bestPitch = 0;
    let onRamp = null;
    for (const r of this.ramps) {
      const dx = wx - r.x;
      const dz = wz - r.z;
      const cosH = Math.cos(r.heading);
      const sinH = Math.sin(r.heading);
      // Transform world offset into ramp local coordinates (local -Z = toward lip)
      const localRight = dx * cosH - dz * sinH;
      const localFwd = -dx * sinH - dz * cosH;
      if (Math.abs(localRight) <= r.width * 0.56 && Math.abs(localFwd) <= r.length * 0.52) {
        // t = 0 at entry (+length/2), t = 1 at high lip (-length/2)
        const t = Math.max(0, Math.min(1, (localFwd + r.length * 0.5) / r.length));
        const h = t * r.height;
        if (h >= bestH) {
          bestH = h;
          bestPitch = Math.atan2(r.height, r.length);
          onRamp = { ramp: r, t };
        }
      }
    }
    return { height: bestH, pitch: bestPitch, onRamp };
  }

  /**
   * Updates props ahead of the moving vehicle, checks boost pads & physics cone collisions.
   * Returns { launched, boosted, hitCone, conePos }.
   */
  update(dt, vehicle, onEvent) {
    if (!this.visible) return;

    // Recycle distant props so endless driving never grows memory
    const prune = (arr, maxD = 48) => {
      for (let i = arr.length - 1; i >= 0; i--) {
        if (Math.hypot(arr[i].x - vehicle.x, arr[i].z - vehicle.z) > maxD) {
          this.group.remove(arr[i].mesh);
          arr.splice(i, 1);
        }
      }
    };
    prune(this.ramps, 52);
    prune(this.pads, 52);
    prune(this.cones, 46);

    // Dynamically spawn alternating Jump Ramps, Boost Pads & Slalom Cones ahead of the car
    if (Math.hypot(vehicle.x - this.lastAnchorX, vehicle.z - this.lastAnchorZ) >= 16) {
      const fx = -Math.sin(vehicle.heading);
      const fz = -Math.cos(vehicle.heading);
      const rx = Math.cos(vehicle.heading);
      const rz = -Math.sin(vehicle.heading);
      const d = 26;
      const sx = vehicle.x + fx * d;
      const sz = vehicle.z + fz * d;
      this.waveCount++;

      if (this.waveCount % 2 === 1) {
        this.spawnPad(sx + rx * (Math.random() < 0.5 ? -1.4 : 1.4), sz + rz * (Math.random() < 0.5 ? -1.4 : 1.4), vehicle.heading);
        this.spawnCone(sx - rx * 2.5, sz - rz * 2.5);
        this.spawnCone(sx + rx * 2.5, sz + rz * 2.5);
      } else {
        this.spawnRamp(sx, sz, vehicle.heading);
        this.spawnCone(sx - fx * 6 - rx * 2.3, sz - fz * 6 - rz * 2.3);
        this.spawnCone(sx - fx * 6 + rx * 2.3, sz - fz * 6 + rz * 2.3);
      }
      this.lastAnchorX = vehicle.x;
      this.lastAnchorZ = vehicle.z;
    }

    // Pulse boost pad opacity subtly for visual pop
    const now = performance.now() / 1000;
    this.padMat.opacity = 0.72 + Math.sin(now * 6) * 0.22;

    // 1. Check Boost Pads
    for (const p of this.pads) {
      if (p.cooldown > 0) p.cooldown = Math.max(0, p.cooldown - dt);
      if (p.cooldown > 0 || vehicle.y > 0.8) continue;
      if (Math.hypot(vehicle.x - p.x, vehicle.z - p.z) < 2.25 * Math.max(0.8, vehicle.scale)) {
        p.cooldown = 1.4;
        if (onEvent) onEvent("boost", { x: p.x, z: p.z });
      }
    }

    // 2. Ramp cooldown ticks
    for (const r of this.ramps) {
      if (r.cooldown > 0) r.cooldown = Math.max(0, r.cooldown - dt);
    }

    // 3. Physics Traffic Cones (real impulse knockback, gravity, tumble & floor bounce!)
    const hitRadius = 1.85 * Math.max(0.78, vehicle.scale);
    for (const c of this.cones) {
      if (!c.hit && vehicle.y < 1.2) {
        const dx = c.x - vehicle.x;
        const dz = c.z - vehicle.z;
        const dist = Math.hypot(dx, dz);
        if (dist < hitRadius) {
          c.hit = true;
          const speedAbs = Math.max(4.5, Math.abs(vehicle.speed));
          const nx = dist > 0.05 ? dx / dist : -Math.sin(vehicle.heading);
          const nz = dist > 0.05 ? dz / dist : -Math.cos(vehicle.heading);
          const f = vehicle.forwardVec();
          c.vx = (f.x * Math.sign(vehicle.speed || 1) * 0.65 + nx * 0.55) * speedAbs * 1.18;
          c.vz = (f.z * Math.sign(vehicle.speed || 1) * 0.65 + nz * 0.55) * speedAbs * 1.18;
          c.vy = 4.6 + Math.min(5.0, speedAbs * 0.35);
          c.rxVel = (Math.random() - 0.5) * 18 + 8;
          c.rzVel = (Math.random() - 0.5) * 18;
          if (onEvent) onEvent("cone", { x: c.x, z: c.z, speed: speedAbs });
        }
      }

      if (c.hit) {
        // Ballistic motion + floor bounce + ground friction
        c.vy -= 24.0 * dt;
        c.x += c.vx * dt;
        c.y += c.vy * dt;
        c.z += c.vz * dt;
        c.mesh.rotation.x += c.rxVel * dt;
        c.mesh.rotation.z += c.rzVel * dt;
        if (c.y <= 0) {
          c.y = 0;
          if (Math.abs(c.vy) > 1.4) {
            c.vy = -c.vy * 0.38;
          } else {
            c.vy = 0;
          }
          c.vx *= Math.max(0, 1 - dt * 5.2);
          c.vz *= Math.max(0, 1 - dt * 5.2);
          c.rxVel *= Math.max(0, 1 - dt * 6.0);
          c.rzVel *= Math.max(0, 1 - dt * 6.0);
        }
        c.mesh.position.set(c.x, c.y, c.z);
      }
    }
  }
}
