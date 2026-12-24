/**
 * TURBOMORPH — 5-Vehicle 3D Garage Collection + 8 Max Metallic Colors
 *
 * Vehicles:
 *   1. monster_truck  — Articulated GLB Monster Truck (lugs, springs, roof bar, rollbar)
 *   2. gt_sports      — Low widebody GT Sports Car (inspired by reference: racing stripes, GT wing!)
 *   3. jeep_4x4       — Rugged Off-Road Jeep SUV (spare tire, bullbar, roof rack, fender flares)
 *   4. cyber_pickup   — Futuristic Angular Wedge Pickup (front LED DRL bar, covered bed)
 *   5. rally_buggy    — Desert Tubular Roll-Cage Buggy (exposed arms, wide rear tires, exhausts)
 *
 * All share a unified rig interface:
 *   { id, name, root, bodyGroup, paintMaterials, wheels, springs, glows, brakeGlows, headBeam, applyColor(hex) }
 */
import * as THREE from "three";

export const VEHICLE_COLORS = [
  { id: "yellow", name: "Turbo Yellow", hex: "#ffc41a" },
  { id: "green", name: "Emerald GT", hex: "#22c55e" },
  { id: "red", name: "Crimson Red", hex: "#e11d2e" },
  { id: "blue", name: "Electric Blue", hex: "#00a8ff" },
  { id: "orange", name: "Sunset Orange", hex: "#f97316" },
  { id: "white", name: "Pearl White", hex: "#eef2f6" },
  { id: "silver", name: "Titanium", hex: "#94a3b8" },
  { id: "obsidian", name: "Obsidian", hex: "#242933" },
];

export const VEHICLE_CATALOG = [
  { id: "monster_truck", name: "Monster", desc: "Lifted 4x4" },
  { id: "gt_sports", name: "GT Coupe", desc: "Street Racer" },
  { id: "jeep_4x4", name: "Jeep 4x4", desc: "Trail SUV" },
  { id: "cyber_pickup", name: "Cyber Truck", desc: "Aero Wedge" },
  { id: "rally_buggy", name: "Buggy", desc: "Desert Cage" },
];

// Tuned per-vehicle physics profiles (real driving feel difference per car!)
export const VEHICLE_PHYSICS = {
  monster_truck: {
    label: "Heavy · High Jump",
    maxSpeed: 10.6,
    accel: 14.5,
    brake: 17.5,
    wheelRadius: 0.95,
    wheelbase: 3.1,
    suspensionK: 42,     // Soft, bouncy off-road springs
    suspensionC: 5.2,
    jumpImpulse: 12.6,   // Biggest air!
    gravity: 26.0,
    steerMaxDeg: 32,
    driftSlip: 0.24,
    rollScale: 1.45,     // Tall body leans noticeably in corners
    trackWidth: 1.48,
    rearZ: 1.55,
  },
  gt_sports: {
    label: "Fast · Tight Grip",
    maxSpeed: 14.2,
    accel: 19.2,
    brake: 23.0,
    wheelRadius: 0.58,
    wheelbase: 2.84,
    suspensionK: 96,     // Stiff, planted track springs
    suspensionC: 9.8,
    jumpImpulse: 9.8,
    gravity: 30.0,
    steerMaxDeg: 35,
    driftSlip: 0.34,     // Smooth controllable street drift
    rollScale: 0.65,
    trackWidth: 1.16,
    rearZ: 1.42,
  },
  jeep_4x4: {
    label: "Balanced · Trail",
    maxSpeed: 11.4,
    accel: 15.2,
    brake: 18.5,
    wheelRadius: 0.76,
    wheelbase: 2.84,
    suspensionK: 58,
    suspensionC: 6.8,
    jumpImpulse: 11.0,
    gravity: 27.5,
    steerMaxDeg: 34,
    driftSlip: 0.22,
    rollScale: 1.25,
    trackWidth: 1.16,
    rearZ: 1.42,
  },
  cyber_pickup: {
    label: "EV Torque · Stable",
    maxSpeed: 13.0,
    accel: 22.0,         // Instant electric launch punch!
    brake: 21.5,
    wheelRadius: 0.72,
    wheelbase: 3.24,
    suspensionK: 82,
    suspensionC: 8.8,
    jumpImpulse: 10.6,
    gravity: 29.0,
    steerMaxDeg: 31,
    driftSlip: 0.20,
    rollScale: 0.72,
    trackWidth: 1.22,
    rearZ: 1.62,
  },
  rally_buggy: {
    label: "Agile · Drift King",
    maxSpeed: 12.8,
    accel: 18.4,
    brake: 20.0,
    wheelRadius: 0.71,
    wheelbase: 2.9,
    suspensionK: 52,
    suspensionC: 6.2,
    jumpImpulse: 12.0,
    gravity: 26.5,
    steerMaxDeg: 40,     // Razor-sharp rally turn-in!
    driftSlip: 0.42,     // Huge desert power-slides
    rollScale: 1.05,
    trackWidth: 1.30,
    rearZ: 1.45,
  },
};

// ---- Shared helper sprites & headlight beam ----
function makeGlowSprite(colorInner = "rgba(255,248,224,0.58)", colorMid = "rgba(255,225,160,0.2)", opacity = 0.65) {
  const c = document.createElement("canvas");
  c.width = 64;
  c.height = 64;
  const g = c.getContext("2d");
  const grad = g.createRadialGradient(32, 32, 1, 32, 32, 32);
  grad.addColorStop(0, colorInner);
  grad.addColorStop(0.38, colorMid);
  grad.addColorStop(1, "rgba(0,0,0,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  return new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: new THREE.CanvasTexture(c),
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      transparent: true,
      opacity,
    })
  );
}

function makeHeadlightBeamMesh() {
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 256;
  const g = c.getContext("2d");
  const grad = g.createLinearGradient(0, 256, 0, 0);
  grad.addColorStop(0, "rgba(255, 246, 210, 0.34)");
  grad.addColorStop(0.55, "rgba(255, 246, 210, 0.11)");
  grad.addColorStop(1, "rgba(255, 246, 210, 0.0)");
  g.fillStyle = grad;
  g.beginPath();
  g.moveTo(46, 256);
  g.lineTo(82, 256);
  g.lineTo(126, 0);
  g.lineTo(2, 0);
  g.closePath();
  g.fill();
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(4.4, 7.6),
    new THREE.MeshBasicMaterial({
      map: new THREE.CanvasTexture(c),
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      transparent: true,
      opacity: 0.85,
    })
  );
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.set(0, 0.05, -6.05);
  return mesh;
}

function makeMat(color, metalness = 0.25, roughness = 0.35, extra = {}) {
  return new THREE.MeshStandardMaterial({ color, metalness, roughness, ...extra });
}

function addBox(parent, w, h, d, x, y, z, mat, rx = 0, ry = 0, rz = 0) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  m.rotation.set(rx, ry, rz);
  m.castShadow = true;
  m.receiveShadow = true;
  parent.add(m);
  return m;
}

function makeWheelAssembly(radius, width, rimColor = 0x8a939e, accentColor = 0xe11d2e, isLeft = false) {
  const pivot = new THREE.Group();
  const spin = new THREE.Group();
  pivot.add(spin);

  const tireMat = makeMat(0x282b30, 0.06, 0.86);
  const rimMat = makeMat(rimColor, 0.72, 0.26);
  const hubMat = makeMat(accentColor, 0.45, 0.3);

  const tire = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, width, 24), tireMat);
  tire.rotation.z = Math.PI / 2;
  tire.castShadow = true;
  tire.receiveShadow = true;
  spin.add(tire);

  const rim = new THREE.Mesh(new THREE.CylinderGeometry(radius * 0.62, radius * 0.62, width + 0.03, 18), rimMat);
  rim.rotation.z = Math.PI / 2;
  spin.add(rim);

  const hub = new THREE.Mesh(new THREE.CylinderGeometry(radius * 0.2, radius * 0.2, width + 0.08, 12), hubMat);
  hub.rotation.z = Math.PI / 2;
  spin.add(hub);

  // 5 distinct visible spokes so wheel rotation reads clearly at 60/120 Hz!
  const spokeMat = makeMat(0xcfd5dd, 0.75, 0.25);
  const outerX = (isLeft ? -1 : 1) * (width * 0.5 + 0.025);
  for (let k = 0; k < 5; k++) {
    const a = (k / 5) * Math.PI * 2;
    const sp = new THREE.Mesh(new THREE.BoxGeometry(0.05, radius * 0.5, radius * 0.14), spokeMat);
    sp.position.set(outerX, Math.cos(a) * radius * 0.34, Math.sin(a) * radius * 0.34);
    sp.rotation.x = a;
    spin.add(sp);
  }
  return { pivot, spin };
}

function finalizeRig(id, name, root, bodyGroup, paintMats, wheels, glows, brakeGlows, springs = []) {
  const headBeam = makeHeadlightBeamMesh();
  root.add(headBeam);
  return {
    id,
    name,
    root,
    bodyGroup,
    paintMaterials: paintMats,
    wheels,      // [{ id, node, steerPivot }]
    springs,
    glows,
    brakeGlows,
    headBeam,
    applyColor(hex) {
      for (const m of paintMats) {
        m.color.set(hex);
        m.needsUpdate = true;
      }
    },
    setLights(on) {
      for (const g of glows) g.visible = on;
      headBeam.visible = on;
    },
  };
}

// =========================================================================
// 1. GT Sports Car (Sleek street racer inspired by user's reference photo!)
// =========================================================================
function buildGTSports() {
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);

  const paintMat = makeMat(0x22c55e, 0.52, 0.22);
  const darkMat = makeMat(0x181c22, 0.32, 0.42);
  const stripeMat = makeMat(0x1b2430, 0.45, 0.3);
  const glassMat = makeMat(0x1e3f58, 0.35, 0.08, { transparent: true, opacity: 0.88 });
  const headMat = makeMat(0xf4f8ff, 0, 0.1, { emissive: 0xdbeeff, emissiveIntensity: 0.9 });
  const tailMat = makeMat(0xd91f26, 0, 0.2, { emissive: 0xb91c1c, emissiveIntensity: 0.8 });

  // Low widebody chassis + hood + flared fenders
  addBox(body, 2.24, 0.54, 4.72, 0, 0.72, 0, paintMat);
  addBox(body, 2.02, 0.28, 1.85, 0, 1.00, -1.32, paintMat, 0.11, 0, 0);          // sloping hood
  addBox(body, 2.16, 0.16, 4.66, 0, 0.46, 0, darkMat);                             // front splitter & side skirts
  addBox(body, 2.38, 0.36, 1.38, 0, 0.78, 1.38, paintMat);                         // wide rear haunches
  addBox(body, 2.34, 0.34, 1.24, 0, 0.76, -1.32, paintMat);                        // wide front fenders

  // Twin racing stripes along hood & roof
  for (const sx of [-0.26, 0.26]) {
    addBox(body, 0.20, 0.04, 1.86, sx, 1.13, -1.32, stripeMat, 0.11, 0, 0);
    addBox(body, 0.20, 0.04, 1.68, sx, 1.66, 0.26, stripeMat);
    addBox(body, 0.20, 0.04, 0.92, sx, 1.03, 1.82, stripeMat);
  }

  // Fastback cabin & flush tinted glass
  addBox(body, 1.72, 0.56, 1.85, 0, 1.30, 0.26, glassMat);
  addBox(body, 1.68, 0.12, 1.66, 0, 1.60, 0.26, paintMat);                         // roof panel
  addBox(body, 1.74, 0.48, 0.85, 0, 1.22, 1.18, glassMat, 0.42, 0, 0);            // sloped rear window

  // Iconic GT rear wing spoiler
  for (const sx of [-0.68, 0.68]) addBox(body, 0.08, 0.48, 0.22, sx, 1.26, 2.12, darkMat);
  addBox(body, 2.28, 0.09, 0.44, 0, 1.50, 2.18, darkMat, -0.14, 0, 0);
  for (const sx of [-1.14, 1.14]) addBox(body, 0.06, 0.30, 0.52, sx, 1.48, 2.18, paintMat);

  // Lights & glowing sprites
  const glows = [];
  const brakeGlows = [];
  for (const sx of [-0.74, 0.74]) {
    addBox(body, 0.44, 0.18, 0.08, sx, 0.82, -2.35, headMat);
    const hg = makeGlowSprite("rgba(230,245,255,0.85)", "rgba(120,195,255,0.3)", 0.8);
    hg.position.set(sx, 0.82, -2.44);
    hg.scale.set(0.95, 0.95, 1);
    body.add(hg);
    glows.push(hg);

    addBox(body, 0.48, 0.16, 0.08, sx, 0.84, 2.35, tailMat);
    const bg = makeGlowSprite("rgba(255,60,60,0.95)", "rgba(220,20,20,0.4)", 0.14);
    bg.position.set(sx, 0.84, 2.44);
    bg.scale.set(0.85, 0.85, 1);
    body.add(bg);
    brakeGlows.push(bg);
  }

  // 4 Sport Wheels (low-profile, bronze/gold hubs like a street GT)
  const wheels = [];
  const specs = [
    ["FL", -1.14, 0.56, -1.42, true],
    ["FR", 1.14, 0.56, -1.42, false],
    ["RL", -1.18, 0.60, 1.42, true],
    ["RR", 1.18, 0.60, 1.42, false],
  ];
  for (const [id, wx, wy, wz, isLeft] of specs) {
    const { pivot, spin } = makeWheelAssembly(id.startsWith("R") ? 0.60 : 0.56, 0.44, 0xd4a64a, 0x22262c, isLeft);
    pivot.position.set(wx, wy, wz);
    root.add(pivot);
    wheels.push({ id, node: spin, steerPivot: id.startsWith("F") ? pivot : null });
  }

  return finalizeRig("gt_sports", "GT Coupe", root, body, [paintMat], wheels, glows, brakeGlows);
}

// =========================================================================
// 2. Rugged Off-Road Jeep 4x4 (Boxy SUV, bullbar, roof rack, spare tire!)
// =========================================================================
function buildJeep4x4() {
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);

  const paintMat = makeMat(0xf97316, 0.28, 0.34);
  const darkMat = makeMat(0x1b1e23, 0.24, 0.48);
  const glassMat = makeMat(0x1e3a4d, 0.28, 0.08, { transparent: true, opacity: 0.88 });
  const chromeMat = makeMat(0xd1d5db, 0.82, 0.16);
  const headMat = makeMat(0xfffbe8, 0, 0.1, { emissive: 0xffe8b0, emissiveIntensity: 0.85 });
  const tailMat = makeMat(0xdc2626, 0, 0.2, { emissive: 0xaa1515, emissiveIntensity: 0.7 });

  // High-clearance SUV chassis + fenders + boxy cabin
  addBox(body, 2.02, 0.82, 4.30, 0, 1.48, 0, paintMat);
  addBox(body, 2.08, 0.16, 4.42, 0, 1.06, 0, darkMat);                             // steel rocker frame
  addBox(body, 1.94, 0.86, 2.58, 0, 2.28, 0.62, paintMat);                         // boxy SUV cabin
  addBox(body, 2.00, 0.14, 2.68, 0, 2.74, 0.62, darkMat);                          // hardtop roof
  addBox(body, 1.88, 0.60, 0.12, 0, 2.28, -0.70, glassMat);                        // upright windshield
  addBox(body, 1.98, 0.52, 2.15, 0, 2.28, 0.66, glassMat);                         // side windows
  addBox(body, 1.72, 0.50, 0.10, 0, 2.28, 1.92, glassMat);                         // rear glass

  // Wheel-arch flares
  for (const sx of [-1, 1]) {
    for (const sz of [-1.42, 1.42]) {
      addBox(body, 0.24, 0.14, 1.28, sx * 1.08, 1.62, sz, darkMat);
    }
  }

  // Front grille + heavy bullbar + winch bumper
  addBox(body, 1.50, 0.56, 0.08, 0, 1.52, -2.16, darkMat);
  for (let i = -2; i <= 2; i++) addBox(body, 0.08, 0.44, 0.06, i * 0.26, 1.52, -2.21, chromeMat);
  addBox(body, 2.12, 0.28, 0.26, 0, 1.12, -2.26, darkMat);                         // front bumper
  addBox(body, 1.12, 0.48, 0.10, 0, 1.50, -2.32, darkMat);                         // bullbar hoop

  // Rear spare wheel on tailgate
  const spare = makeWheelAssembly(0.62, 0.40, 0x4b5563, 0xf97316, false);
  spare.pivot.position.set(0, 1.68, 2.34);
  spare.pivot.rotation.y = Math.PI / 2;
  body.add(spare.pivot);

  // Roof rack + 4 off-road lamps
  for (const sx of [-0.82, 0.82]) addBox(body, 0.06, 0.10, 2.2, sx, 2.86, 0.62, darkMat);
  addBox(body, 1.68, 0.08, 0.14, 0, 2.88, -0.42, darkMat);
  const glows = [];
  const brakeGlows = [];
  for (const sx of [-0.66, 0.66]) {
    addBox(body, 0.28, 0.28, 0.08, sx, 1.52, -2.18, headMat);
    const hg = makeGlowSprite("rgba(255,248,220,0.7)", "rgba(255,220,145,0.22)", 0.65);
    hg.position.set(sx, 1.52, -2.28);
    hg.scale.set(0.75, 0.75, 1);
    body.add(hg);
    glows.push(hg);

    addBox(body, 0.26, 0.22, 0.08, sx, 1.52, 2.16, tailMat);
    const bg = makeGlowSprite("rgba(255,60,60,0.95)", "rgba(220,20,20,0.4)", 0.14);
    bg.position.set(sx, 1.52, 2.26);
    bg.scale.set(0.75, 0.75, 1);
    body.add(bg);
    brakeGlows.push(bg);
  }
  for (let i = 0; i < 4; i++) {
    const lx = -0.54 + i * 0.36;
    addBox(body, 0.18, 0.16, 0.10, lx, 2.96, -0.48, headMat);
    const lg = makeGlowSprite("rgba(255,248,220,0.55)", "rgba(255,220,145,0.16)", 0.5);
    lg.position.set(lx, 2.96, -0.56);
    lg.scale.set(0.42, 0.42, 1);
    body.add(lg);
    glows.push(lg);
  }

  const wheels = [];
  const specs = [
    ["FL", -1.16, 0.76, -1.42, true],
    ["FR", 1.16, 0.76, -1.42, false],
    ["RL", -1.16, 0.76, 1.42, true],
    ["RR", 1.16, 0.76, 1.42, false],
  ];
  for (const [id, wx, wy, wz, isLeft] of specs) {
    const { pivot, spin } = makeWheelAssembly(0.76, 0.56, 0x3b424d, 0xf97316, isLeft);
    pivot.position.set(wx, wy, wz);
    root.add(pivot);
    wheels.push({ id, node: spin, steerPivot: id.startsWith("F") ? pivot : null });
  }

  return finalizeRig("jeep_4x4", "Jeep 4x4", root, body, [paintMat], wheels, glows, brakeGlows);
}

// =========================================================================
// 3. Futuristic Cyber Pickup (Sharp angular wedge + full LED lightbar!)
// =========================================================================
function buildCyberPickup() {
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);

  const paintMat = makeMat(0x94a3b8, 0.78, 0.24);
  const darkMat = makeMat(0x16191e, 0.35, 0.42);
  const glassMat = makeMat(0x101c26, 0.45, 0.05, { transparent: true, opacity: 0.92 });
  const ledMat = makeMat(0xf0fbff, 0, 0.1, { emissive: 0xc2f0ff, emissiveIntensity: 1.0 });
  const tailLedMat = makeMat(0xef4444, 0, 0.2, { emissive: 0xef4444, emissiveIntensity: 0.95 });

  // Lower stainless wedge tub
  addBox(body, 2.22, 0.86, 4.92, 0, 1.24, 0, paintMat);
  addBox(body, 2.28, 0.24, 5.02, 0, 0.82, 0, darkMat);                             // lower cladding

  // Signature sharp triangular roof ridge (front slope + rear tonneau slope)
  addBox(body, 2.06, 0.72, 2.38, 0, 1.92, -0.95, glassMat, 0.34, 0, 0);            // forward slope
  addBox(body, 2.08, 0.68, 2.75, 0, 1.94, 0.96, darkMat, -0.25, 0, 0);             // rear tonneau cover
  addBox(body, 2.02, 0.18, 0.56, 0, 2.36, -0.04, paintMat);                        // apex ridge

  // Full-width LED DRL lightbar front + continuous red lightbar rear
  addBox(body, 2.18, 0.11, 0.08, 0, 1.56, -2.47, ledMat);
  addBox(body, 2.18, 0.11, 0.08, 0, 1.54, 2.47, tailLedMat);

  const glows = [];
  for (const lx of [-0.75, 0, 0.75]) {
    const hg = makeGlowSprite("rgba(220,248,255,0.75)", "rgba(80,200,255,0.24)", 0.68);
    hg.position.set(lx, 1.56, -2.56);
    hg.scale.set(0.88, 0.55, 1);
    body.add(hg);
    glows.push(hg);
  }
  const brakeGlows = [];
  for (const bx of [-0.75, 0.75]) {
    const bg = makeGlowSprite("rgba(255,55,55,0.95)", "rgba(220,20,20,0.42)", 0.18);
    bg.position.set(bx, 1.54, 2.56);
    bg.scale.set(0.95, 0.55, 1);
    body.add(bg);
    brakeGlows.push(bg);
  }

  const wheels = [];
  const specs = [
    ["FL", -1.22, 0.72, -1.62, true],
    ["FR", 1.22, 0.72, -1.62, false],
    ["RL", -1.22, 0.72, 1.62, true],
    ["RR", 1.22, 0.72, 1.62, false],
  ];
  for (const [id, wx, wy, wz, isLeft] of specs) {
    const { pivot, spin } = makeWheelAssembly(0.72, 0.50, 0x22272f, 0x00a8ff, isLeft);
    pivot.position.set(wx, wy, wz);
    root.add(pivot);
    wheels.push({ id, node: spin, steerPivot: id.startsWith("F") ? pivot : null });
  }

  return finalizeRig("cyber_pickup", "Cyber Truck", root, body, [paintMat], wheels, glows, brakeGlows);
}

// =========================================================================
// 4. Desert Rally Buggy (Open tubular roll cage + wide staggered tires!)
// =========================================================================
function buildRallyBuggy() {
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);

  const paintMat = makeMat(0x00a8ff, 0.45, 0.25);
  const cageMat = makeMat(0x20252c, 0.55, 0.36);
  const alloyMat = makeMat(0xbec6d1, 0.85, 0.18);
  const headMat = makeMat(0xfffbe0, 0, 0.1, { emissive: 0xffe59c, emissiveIntensity: 0.9 });
  const tailMat = makeMat(0xdc2626, 0, 0.2, { emissive: 0xb91c1c, emissiveIntensity: 0.8 });

  // Tapered open-wheel desert chassis + nose cone
  addBox(body, 1.48, 0.46, 3.80, 0, 0.98, 0.1, paintMat);
  addBox(body, 1.10, 0.30, 1.45, 0, 1.06, -1.65, paintMat, 0.16, 0, 0);
  addBox(body, 1.38, 0.40, 0.95, 0, 1.18, 1.50, cageMat);                          // exposed engine bay

  // Tubular roll-cage bars
  for (const sx of [-0.62, 0.62]) {
    addBox(body, 0.09, 0.92, 0.09, sx, 1.58, -0.45, cageMat, 0.32, 0, 0);           // A-pillar
    addBox(body, 0.09, 0.96, 0.09, sx, 1.60, 0.86, cageMat, -0.22, 0, 0);           // B-pillar
    addBox(body, 0.09, 0.09, 1.32, sx, 2.02, 0.22, cageMat);                        // top rail
    // Exposed suspension A-arms
    addBox(body, 0.92, 0.09, 0.16, sx * 1.45, 0.72, -1.45, alloyMat);
    addBox(body, 0.92, 0.10, 0.20, sx * 1.45, 0.78, 1.45, alloyMat);
  }
  addBox(body, 1.32, 0.09, 0.09, 0, 2.02, -0.42, cageMat);                          // roof front crossbar
  addBox(body, 1.32, 0.09, 0.09, 0, 2.02, 0.84, cageMat);                           // roof rear crossbar

  // Twin chrome rear exhaust pipes
  for (const sx of [-0.36, 0.36]) {
    const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.10, 0.12, 0.95, 12), alloyMat);
    pipe.rotation.x = Math.PI / 2 - 0.22;
    pipe.position.set(sx, 1.38, 2.02);
    body.add(pipe);
  }

  // Rear wing & top rally lights
  addBox(body, 1.88, 0.09, 0.40, 0, 2.12, 1.18, paintMat, -0.18, 0, 0);
  const glows = [];
  const brakeGlows = [];
  for (const sx of [-0.38, 0.38]) {
    addBox(body, 0.24, 0.20, 0.08, sx, 2.10, -0.46, headMat);
    const hg = makeGlowSprite("rgba(255,248,215,0.72)", "rgba(255,215,130,0.22)", 0.65);
    hg.position.set(sx, 2.10, -0.56);
    hg.scale.set(0.62, 0.62, 1);
    body.add(hg);
    glows.push(hg);

    addBox(body, 0.28, 0.16, 0.08, sx, 1.24, 2.02, tailMat);
    const bg = makeGlowSprite("rgba(255,55,55,0.95)", "rgba(220,20,20,0.4)", 0.14);
    bg.position.set(sx, 1.24, 2.12);
    bg.scale.set(0.72, 0.72, 1);
    body.add(bg);
    brakeGlows.push(bg);
  }

  // Staggered Desert Wheels (larger wide rear tires!)
  const wheels = [];
  const specs = [
    ["FL", -1.24, 0.64, -1.45, 0.64, 0.44, true],
    ["FR", 1.24, 0.64, -1.45, 0.64, 0.44, false],
    ["RL", -1.32, 0.78, 1.45, 0.78, 0.68, true],
    ["RR", 1.32, 0.78, 1.45, 0.78, 0.68, false],
  ];
  for (const [id, wx, wy, wz, rad, wid, isLeft] of specs) {
    const { pivot, spin } = makeWheelAssembly(rad, wid, 0x3b424d, 0x00a8ff, isLeft);
    pivot.position.set(wx, wy, wz);
    root.add(pivot);
    wheels.push({ id, node: spin, steerPivot: id.startsWith("F") ? pivot : null });
  }

  return finalizeRig("rally_buggy", "Buggy", root, body, [paintMat], wheels, glows, brakeGlows);
}

// =========================================================================
// Wrap loaded Monster Truck GLB into the exact same rig interface
// =========================================================================
export function wrapMonsterTruckGLB(gltfScene) {
  const root = new THREE.Group();
  let bodyGroup = null;
  const paintMaterials = [];
  const wheels = [];
  const springs = [];
  const glows = [];
  const brakeGlows = [];

  gltfScene.traverse((obj) => {
    if (obj.isMesh) {
      obj.castShadow = true;
      obj.receiveShadow = true;
    }
    if (obj.name === "body_group") bodyGroup = obj;
    if (obj.name === "body_red" && obj.isMesh && obj.material) {
      // Remove tiled map so any of the 8 rich metallic colors looks razor-clean
      obj.material.map = null;
      obj.material.roughness = 0.26;
      obj.material.metalness = 0.30;
      paintMaterials.push(obj.material);
    }
  });

  for (const id of ["FL", "FR", "RL", "RR"]) {
    const w = gltfScene.getObjectByName("wheel_" + id);
    const sp = gltfScene.getObjectByName("spring_" + id);
    if (w) {
      let steerPivot = null;
      if (id.startsWith("F") && w.parent) {
        steerPivot = new THREE.Group();
        steerPivot.name = "steer_" + id;
        steerPivot.position.copy(w.position);
        w.parent.add(steerPivot);
        steerPivot.add(w);
        w.position.set(0, 0, 0);
      }
      wheels.push({ id, node: w, steerPivot });
    }
    if (sp) springs.push(sp);
  }

  if (bodyGroup) {
    const glowSpecs = [
      [-0.66, 2.13, -2.36, 0.62],
      [0.66, 2.13, -2.36, 0.62],
      [-0.48, 3.44, -0.36, 0.34],
      [-0.16, 3.44, -0.36, 0.34],
      [0.16, 3.44, -0.36, 0.34],
      [0.48, 3.44, -0.36, 0.34],
    ];
    for (const [gx, gy, gz, gs] of glowSpecs) {
      const sp = makeGlowSprite();
      sp.position.set(gx, gy, gz);
      sp.scale.set(gs, gs, 1);
      bodyGroup.add(sp);
      glows.push(sp);
    }
    for (const bx of [-0.74, 0.74]) {
      const bSp = makeGlowSprite("rgba(255,60,60,0.95)", "rgba(220,20,20,0.4)", 0.14);
      bSp.position.set(bx, 2.18, 2.24);
      bSp.scale.set(0.75, 0.75, 1);
      bodyGroup.add(bSp);
      brakeGlows.push(bSp);
    }
  }
  root.add(gltfScene);
  return finalizeRig("monster_truck", "Monster", root, bodyGroup, paintMaterials, wheels, glows, brakeGlows, springs);
}

export function buildProceduralVehicle(id) {
  switch (id) {
    case "gt_sports": return buildGTSports();
    case "jeep_4x4": return buildJeep4x4();
    case "cyber_pickup": return buildCyberPickup();
    case "rally_buggy": return buildRallyBuggy();
    default: return null;
  }
}
