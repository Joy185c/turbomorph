import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { SkidMarkPool } from "./physics_fx.js";

// =========================================================================
// DOM References
// =========================================================================
const videoEl = document.getElementById("camVideo");
const fallbackCanvas = document.getElementById("fallbackTable");
const roadCanvas = document.getElementById("roadCanvas");
const glCanvas = document.getElementById("glCanvas");
const drawCanvas = document.getElementById("drawCanvas");
const rctx = roadCanvas.getContext("2d");
const dctx = drawCanvas.getContext("2d");

const startGate = document.getElementById("startGate");
const statusDot = document.getElementById("statusDot");
const speedBox = document.getElementById("speedBox");
const hzBox = document.getElementById("hzBox");
const coachBar = document.getElementById("coachBar");
const coachText = document.getElementById("coachText");
const btnSmartEvade = document.getElementById("btnSmartEvade");
const drawDock = document.getElementById("drawDock");
const rcHud = document.getElementById("rcHud");
const gearLabel = document.getElementById("gearLabel");
const sheet = document.getElementById("sheet");
const sheetBackdrop = document.getElementById("sheetBackdrop");

// Offscreen analysis canvas for ultra-fast tabletop obstacle detection (~10 Hz)
const obsCanvas = document.createElement("canvas");
obsCanvas.width = 320;
obsCanvas.height = 180;
const obsCtx = obsCanvas.getContext("2d", { willReadFrequently: true });

// =========================================================================
// App State
// =========================================================================
const state = {
  camActive: false,
  camFacing: "environment",
  camStream: null,
  camLabel: "Demo table",
  mode: "draw",          // "draw" | "transform" | "truck"
  paint: "yellow",       // "yellow" | "red"
  roadOn: true,
  obsOn: false,
  voiceOn: false,
  handOn: false,
  handStatus: "Off",
  cruiseOn: false,
  speedLevel: 2,         // 1..4
  sizeMul: 1.0,          // user fine-tune multiplier (0.55..1.65)
  anchorOn: true,        // track floor spot so truck stays grounded when moving phone
  spotPickMode: false,   // tap camera floor to relocate & pin truck
  isLandscape: false,    // auto-detected phone orientation
  coachAutoHideAt: 0,    // timestamp (ms) when idle coach pill fades out
  obsToastUntil: 0,      // brief obstacle toast timer (auto-dismisses after 2.2s)
  obsCooldownUntil: 0,   // prevent repeated nagging obstacle popups
  soundOn: true,         // Web Audio synthesized engine, horn, coins, crash
  lightsOn: true,        // headlights + roof bar + floor light beam
  score: 0,              // +10 per collected 3D coin
  bestScore: Number(localStorage.getItem("turbo_best_score") || 0),
  shakeAmt: 0,           // subtle camera shake on crash/impact
  lastCrashAt: 0,
  lastSkidDist: 0,
  trackStatus: "demo",   // "locked" | "degraded" | "lost" | "demo"
  trackConfidence: 0,
  roomOffset: { x: 0, z: 0 }, // Persistent room-to-room world frame offset
  fpsSmooth: 60,
  lastFrameTime: performance.now(),
  obsTickTime: 0,
  evadeTimer: 0,
  evadeSide: "right",
  wasBlocked: false,
  lastSpokenAt: 0,
  transformT: 0,
  spawnPause: 0,
  autoDriveOrigin: null,
  driveKeys: {
    left: false,
    right: false,
    drive: false,
    reverse: false,
    brake: false,
    boost: false,
  },
};

const GEAR_MULT = { 1: 0.60, 2: 1.00, 3: 1.45, 4: 2.00 };
const WHEEL_RADIUS_UNITS = 0.95;
const WHEELBASE_UNITS = 3.1;

// Register PWA Service Worker (auto-checks for new deploys & refreshes stale caches)
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").then((reg) => {
      reg.update().catch(() => {});
    }).catch(() => {});
  });
}

// =========================================================================
// One-Euro Filter (smooth air-drawing fingertip with minimal lag)
// =========================================================================
class OneEuro {
  constructor(minCutoff = 1.6, beta = 0.025, dCutoff = 1.0) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
    this.x = null;
    this.dx = 0;
    this.tPrev = null;
  }
  alpha(cutoff, dt) {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }
  reset() {
    this.x = null;
    this.dx = 0;
    this.tPrev = null;
  }
  filter(val, tSec) {
    if (this.tPrev === null) {
      this.tPrev = tSec;
      this.x = val;
      return val;
    }
    const dt = Math.max(tSec - this.tPrev, 1e-4);
    const rawDx = (val - this.x) / dt;
    this.dx += this.alpha(this.dCutoff, dt) * (rawDx - this.dx);
    const cutoff = this.minCutoff + this.beta * Math.abs(this.dx);
    this.x += this.alpha(cutoff, dt) * (val - this.x);
    this.tPrev = tSec;
    return this.x;
  }
}

// =========================================================================
// Three.js Scene, Lighting, Shadows & Procedural Monster Truck Loader
// =========================================================================
const renderer = new THREE.WebGLRenderer({
  canvas: glCanvas,
  alpha: true,
  antialias: true,
  powerPreference: "high-performance",
});
const isMobileGPU = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isMobileGPU ? 1.5 : 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = isMobileGPU ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.08;

const scene = new THREE.Scene();

// Virtual camera matched to a real smartphone rear camera lens (~58 deg horizontal FOV in portrait,
// ~46 deg vertical FOV in landscape) looking naturally down onto the floor / countertop (Y = 0).
const camera = new THREE.PerspectiveCamera(46, window.innerWidth / Math.max(window.innerHeight, 1), 0.5, 220);

// Base camera offset (shifted slightly by floor spot-anchor optical tracker as phone pans)
const camBasePos = new THREE.Vector3(0, 12.0, 18.5);
const camBaseTarget = new THREE.Vector3(0, 0, -1.5);
const camAnchorOffset = new THREE.Vector3(0, 0, 0);
const camAnchorSmooth = new THREE.Vector3(0, 0, 0);

function updateCameraProjection() {
  const w = window.innerWidth;
  const h = Math.max(window.innerHeight, 1);
  const aspect = w / h;
  const land = window.matchMedia
    ? window.matchMedia("(orientation: landscape)").matches || aspect > 1.08
    : aspect > 1.08;
  state.isLandscape = land;
  document.body.classList.toggle("is-landscape", land);

  camera.aspect = aspect;
  if (!land) {
    // Portrait phone: lock ~58 deg horizontal FOV so truck feels true-to-room-scale
    const hfovRad = (58 * Math.PI) / 180;
    const vfovDeg = (2 * Math.atan(Math.tan(hfovRad / 2) / Math.max(aspect, 0.35)) * 180) / Math.PI;
    camera.fov = Math.max(48, Math.min(82, vfovDeg));
    camBasePos.set(0, 12.2, 20.5);
    camBaseTarget.set(0, 0, -1.5);
  } else {
    // Landscape racing mode: wider view with clear floor track left/right/ahead
    camera.fov = aspect > 1.85 ? 42 : 46;
    camBasePos.set(0, 11.4, 18.2);
    camBaseTarget.set(0, 0, -1.2);
  }
  applyCameraTransform();
  camera.updateProjectionMatrix();
}

function applyCameraTransform() {
  camAnchorSmooth.lerp(camAnchorOffset, 0.28);
  const sx = state.shakeAmt > 0.01 ? (Math.random() - 0.5) * state.shakeAmt : 0;
  const sy = state.shakeAmt > 0.01 ? (Math.random() - 0.5) * state.shakeAmt * 0.7 : 0;
  camera.position.set(
    camBasePos.x + camAnchorSmooth.x + sx,
    camBasePos.y + sy,
    camBasePos.z + camAnchorSmooth.z
  );
  camera.lookAt(
    camBaseTarget.x + camAnchorSmooth.x + sx * 0.5,
    camBaseTarget.y,
    camBaseTarget.z + camAnchorSmooth.z
  );
}
updateCameraProjection();

function getVisibleFloorSpan(zTarget = -2.0) {
  const left = screenToTable(0, window.innerHeight * 0.58);
  const right = screenToTable(window.innerWidth, window.innerHeight * 0.58);
  const span = Math.abs(right.x - left.x);
  return Math.max(8, span || 16);
}

function getIdealTruckScale() {
  const aspect = window.innerWidth / Math.max(window.innerHeight, 1);
  const span = getVisibleFloorSpan(-2.0);
  // Real-world RC Monster Truck length (~4.7 model units) should fill ~36% of portrait phone width
  // or ~24% of wide desktop width so floor tiles & surroundings feel natural and spacious.
  const targetFrac = aspect < 1.0 ? 0.36 : 0.24;
  const base = Math.max(0.55, Math.min(1.18, (span * targetFrac) / 4.7));
  return Math.max(0.45, Math.min(1.65, base * state.sizeMul));
}

// Studio lighting matching indoor kitchen countertop daylight
const hemi = new THREE.HemisphereLight(0xf6f8fb, 0x5c5b58, 1.05);
scene.add(hemi);

const keyLight = new THREE.DirectionalLight(0xfff4e4, 2.2);
keyLight.position.set(-12, 24, 14);
keyLight.castShadow = true;
const shSize = isMobileGPU ? 512 : 1024;
keyLight.shadow.mapSize.set(shSize, shSize);
keyLight.shadow.camera.near = 2;
keyLight.shadow.camera.far = 70;
const sd = 20;
keyLight.shadow.camera.left = -sd;
keyLight.shadow.camera.right = sd;
keyLight.shadow.camera.top = sd;
keyLight.shadow.camera.bottom = -sd;
keyLight.shadow.bias = -0.0005;
scene.add(keyLight);

const fillLight = new THREE.DirectionalLight(0xbad4f5, 0.75);
fillLight.position.set(14, 10, -10);
scene.add(fillLight);

// Invisible shadow-receiving countertop plane (Y = 0)
const shadowPlane = new THREE.Mesh(
  new THREE.PlaneGeometry(160, 160),
  new THREE.ShadowMaterial({ opacity: 0.34 })
);
shadowPlane.rotation.x = -Math.PI / 2;
shadowPlane.position.y = 0.0;
shadowPlane.receiveShadow = true;
shadowPlane.visible = false;
scene.add(shadowPlane);
scene.add(keyLight.target);
const skidMarks = new SkidMarkPool(scene, 160);

// Soft ambient-occlusion contact shadow blob under truck chassis
function makeContactShadowTexture() {
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 128;
  const g = c.getContext("2d");
  const grad = g.createRadialGradient(64, 64, 6, 64, 64, 62);
  grad.addColorStop(0, "rgba(0, 0, 0, 0.56)");
  grad.addColorStop(0.55, "rgba(0, 0, 0, 0.24)");
  grad.addColorStop(1, "rgba(0, 0, 0, 0.0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}

const contactBlob = new THREE.Mesh(
  new THREE.PlaneGeometry(4.4, 5.8),
  new THREE.MeshBasicMaterial({ map: makeContactShadowTexture(), transparent: true, depthWrite: false, opacity: 0.85 })
);
contactBlob.rotation.x = -Math.PI / 2;
contactBlob.position.y = 0.015;
contactBlob.visible = false;
scene.add(contactBlob);

// Dust particle pool behind rear wheels
const DUST_COUNT = 36;
const dustGeo = new THREE.SphereGeometry(0.18, 6, 6);
const dustPool = [];
for (let i = 0; i < DUST_COUNT; i++) {
  const mat = new THREE.MeshBasicMaterial({ color: 0xcfc4b2, transparent: true, opacity: 0 });
  const mesh = new THREE.Mesh(dustGeo, mat);
  mesh.visible = false;
  scene.add(mesh);
  dustPool.push({ mesh, life: 0, age: 0, vx: 0, vy: 0, vz: 0, s0: 1 });
}
let dustCursor = 0;
function emitDust(x, z, vx, vz, scale) {
  const d = dustPool[dustCursor];
  dustCursor = (dustCursor + 1) % DUST_COUNT;
  d.life = 0.55 + Math.random() * 0.45;
  d.age = 0;
  d.s0 = scale * (0.6 + Math.random() * 0.55);
  d.vx = vx + (Math.random() - 0.5) * 1.1;
  d.vy = 0.6 + Math.random() * 0.9;
  d.vz = vz + (Math.random() - 0.5) * 1.1;
  d.mesh.position.set(x, 0.25 * scale, z);
  d.mesh.scale.setScalar(d.s0);
  d.mesh.visible = true;
}
function updateDust(dt) {
  for (const d of dustPool) {
    if (d.life <= 0) continue;
    d.age += dt;
    if (d.age >= d.life) {
      d.life = 0;
      d.mesh.visible = false;
      continue;
    }
    const f = d.age / d.life;
    d.mesh.position.x += d.vx * dt;
    d.mesh.position.y += d.vy * dt;
    d.mesh.position.z += d.vz * dt;
    d.mesh.scale.setScalar(d.s0 * (1 + 2.0 * f));
    d.mesh.material.opacity = 0.36 * (1 - f);
  }
}

// Truck model parts
let truckRoot = null;
const truckParts = {
  bodyGroup: null,
  bodyMesh: null,
  wheels: [],
  springs: [],
  glows: [],
  brakeGlows: [],
  headBeam: null,
};
const texLoader = new THREE.TextureLoader();
const paintTextures = {
  yellow: texLoader.load("./assets/body_paint_yellow.png"),
  red: texLoader.load("./assets/body_paint.png"),
};
paintTextures.yellow.colorSpace = THREE.SRGBColorSpace;
paintTextures.yellow.flipY = false;
paintTextures.red.colorSpace = THREE.SRGBColorSpace;
paintTextures.red.flipY = false;

function makeGlowSprite() {
  const c = document.createElement("canvas");
  c.width = 64;
  c.height = 64;
  const g = c.getContext("2d");
  const grad = g.createRadialGradient(32, 32, 1, 32, 32, 32);
  grad.addColorStop(0, "rgba(255, 248, 224, 0.52)");
  grad.addColorStop(0.35, "rgba(255, 225, 160, 0.18)");
  grad.addColorStop(1, "rgba(255, 210, 120, 0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  const mat = new THREE.SpriteMaterial({
    map: new THREE.CanvasTexture(c),
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    transparent: true,
    opacity: 0.65,
  });
  return new THREE.Sprite(mat);
}

function makeBrakeGlowSprite() {
  const c = document.createElement("canvas");
  c.width = 64;
  c.height = 64;
  const g = c.getContext("2d");
  const grad = g.createRadialGradient(32, 32, 1, 32, 32, 30);
  grad.addColorStop(0, "rgba(255, 65, 60, 0.95)");
  grad.addColorStop(0.45, "rgba(235, 35, 30, 0.42)");
  grad.addColorStop(1, "rgba(220, 20, 20, 0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  return new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: new THREE.CanvasTexture(c),
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      transparent: true,
      opacity: 0.0,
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
  grad.addColorStop(0.55, "rgba(255, 246, 210, 0.12)");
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

function setLightsEnabled(on) {
  state.lightsOn = on;
  for (const sp of truckParts.glows) sp.visible = on;
  if (truckParts.headBeam) truckParts.headBeam.visible = on;
  const btn = document.getElementById("btnLights");
  if (btn) btn.classList.toggle("toggled", on);
}

// =========================================================================
// Procedural Real-Car Web Audio Sound Engine (Zero downloads, instant start)
// =========================================================================
const soundEngine = {
  ctx: null,
  engOsc1: null,
  engOsc2: null,
  engGain: null,
  engFilter: null,
  hornOsc1: null,
  hornOsc2: null,
  hornGain: null,
  driftGain: null,
  noiseBuf: null,

  unlock() {
    if (this.ctx) {
      if (this.ctx.state === "suspended") this.ctx.resume().catch(() => {});
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    this.ctx = ctx;

    // Shared white noise buffer for tire screech + crash crunch
    const sr = ctx.sampleRate;
    const buf = ctx.createBuffer(1, sr * 1.2, sr);
    const data = buf.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    this.noiseBuf = buf;

    // Continuous dual-oscillator Engine RPM synth
    const flt = ctx.createBiquadFilter();
    flt.type = "lowpass";
    flt.frequency.value = 180;
    const eg = ctx.createGain();
    eg.gain.value = 0.0;
    const o1 = ctx.createOscillator();
    o1.type = "sawtooth";
    o1.frequency.value = 52;
    const o2 = ctx.createOscillator();
    o2.type = "triangle";
    o2.frequency.value = 104;
    o1.connect(flt);
    o2.connect(flt);
    flt.connect(eg);
    eg.connect(ctx.destination);
    o1.start();
    o2.start();
    this.engOsc1 = o1;
    this.engOsc2 = o2;
    this.engFilter = flt;
    this.engGain = eg;

    // Dual-tone real automotive horn (410 Hz + 515 Hz)
    const hg = ctx.createGain();
    hg.gain.value = 0.0;
    const hFlt = ctx.createBiquadFilter();
    hFlt.type = "lowpass";
    hFlt.frequency.value = 1700;
    const ho1 = ctx.createOscillator();
    ho1.type = "sawtooth";
    ho1.frequency.value = 410;
    const ho2 = ctx.createOscillator();
    ho2.type = "sawtooth";
    ho2.frequency.value = 515;
    ho1.connect(hFlt);
    ho2.connect(hFlt);
    hFlt.connect(hg);
    hg.connect(ctx.destination);
    ho1.start();
    ho2.start();
    this.hornGain = hg;

    // Filtered tire-screech loop for hard drifting
    const ns = ctx.createBufferSource();
    ns.buffer = buf;
    ns.loop = true;
    const bf = ctx.createBiquadFilter();
    bf.type = "bandpass";
    bf.frequency.value = 1450;
    bf.Q.value = 3.2;
    const dg = ctx.createGain();
    dg.gain.value = 0.0;
    ns.connect(bf);
    bf.connect(dg);
    dg.connect(ctx.destination);
    ns.start();
    this.driftGain = dg;
  },

  updateEngine(speed, slipIntensity, boosting, active) {
    if (!this.ctx || !this.engGain) return;
    const t = this.ctx.currentTime;
    if (!state.soundOn || !active) {
      this.engGain.gain.setTargetAtTime(0, t, 0.08);
      this.driftGain.gain.setTargetAtTime(0, t, 0.05);
      return;
    }
    const spd = Math.abs(speed);
    const rpmNorm = Math.min(1.8, spd / 12.0 + (boosting ? 0.38 : 0));
    const baseHz = 46 + rpmNorm * 88 + (state.speedLevel - 1) * 8;
    this.engOsc1.frequency.setTargetAtTime(baseHz, t, 0.04);
    this.engOsc2.frequency.setTargetAtTime(baseHz * 2.02, t, 0.04);
    this.engFilter.frequency.setTargetAtTime(175 + rpmNorm * 400, t, 0.05);
    const vol = Math.min(0.095, 0.02 + Math.min(1, spd / 10) * 0.055 + (boosting ? 0.02 : 0));
    this.engGain.gain.setTargetAtTime(vol, t, 0.06);
    const slip = Math.max(0, Math.min(1, typeof slipIntensity === "number" ? slipIntensity : (slipIntensity ? 1 : 0)));
    this.driftGain.gain.setTargetAtTime(slip * 0.058, t, 0.04);
  },

  setHorn(on) {
    this.unlock();
    if (!this.ctx || !this.hornGain) return;
    const t = this.ctx.currentTime;
    this.hornGain.gain.setTargetAtTime(on && state.soundOn ? 0.085 : 0, t, 0.015);
  },

  playCoin() {
    this.unlock();
    if (!this.ctx || !state.soundOn) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const playTone = (freq, start, dur, vol) => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, start);
      g.gain.setValueAtTime(vol, start);
      g.gain.exponentialRampToValueAtTime(0.001, start + dur);
      osc.connect(g);
      g.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + dur);
    };
    playTone(987.77, t, 0.14, 0.12);         // B5
    playTone(1318.51, t + 0.065, 0.24, 0.12); // E6 sparkle
  },

  playCrash() {
    this.unlock();
    if (!this.ctx || !state.soundOn) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    // Heavy sub-bass thump
    const osc = ctx.createOscillator();
    const og = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(145, t);
    osc.frequency.exponentialRampToValueAtTime(34, t + 0.28);
    og.gain.setValueAtTime(0.32, t);
    og.gain.exponentialRampToValueAtTime(0.001, t + 0.30);
    osc.connect(og);
    og.connect(ctx.destination);
    osc.start(t);
    osc.stop(t + 0.32);

    // Metallic crunch noise burst
    if (this.noiseBuf) {
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuf;
      const flt = ctx.createBiquadFilter();
      flt.type = "bandpass";
      flt.frequency.setValueAtTime(750, t);
      flt.Q.value = 1.2;
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.24, t);
      ng.gain.exponentialRampToValueAtTime(0.001, t + 0.25);
      src.connect(flt);
      flt.connect(ng);
      ng.connect(ctx.destination);
      src.start(t);
      src.stop(t + 0.27);
    }
  },

  playRollover() {
    this.unlock();
    if (!this.ctx || !state.soundOn) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const og = ctx.createGain();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(110, t);
    osc.frequency.exponentialRampToValueAtTime(28, t + 0.42);
    og.gain.setValueAtTime(0.22, t);
    og.gain.exponentialRampToValueAtTime(0.001, t + 0.45);
    osc.connect(og);
    og.connect(ctx.destination);
    osc.start(t);
    osc.stop(t + 0.46);
    if (this.noiseBuf) {
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuf;
      const flt = ctx.createBiquadFilter();
      flt.type = "bandpass";
      flt.frequency.setValueAtTime(980, t);
      flt.frequency.exponentialRampToValueAtTime(420, t + 0.55);
      flt.Q.value = 2.0;
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.22, t);
      ng.gain.exponentialRampToValueAtTime(0.001, t + 0.58);
      src.connect(flt);
      flt.connect(ng);
      ng.connect(ctx.destination);
      src.start(t);
      src.stop(t + 0.6);
    }
  },

  playRecover() {
    this.unlock();
    if (!this.ctx || !state.soundOn) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(140, t);
    osc.frequency.exponentialRampToValueAtTime(340, t + 0.16);
    g.gain.setValueAtTime(0.16, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.2);
    osc.connect(g);
    g.connect(ctx.destination);
    osc.start(t);
    osc.stop(t + 0.22);
  },
};

function triggerCrash(label = "Impact!") {
  const nowMs = performance.now();
  if (nowMs - state.lastCrashAt < 900) return;
  state.lastCrashAt = nowMs;
  state.shakeAmt = 0.95;
  soundEngine.playCrash();
  if (navigator.vibrate) try { navigator.vibrate([35, 30, 50]); } catch (_e) {}
  const flash = document.getElementById("crashFlash");
  if (flash) {
    flash.classList.add("active");
    setTimeout(() => flash.classList.remove("active"), 180);
  }
  state.coachAutoHideAt = nowMs + 1400;
  coachText.textContent = label;
  coachBar.className = "warn";
}

// =========================================================================
// 3D Floating Spinning Golden Coins (+10 Points Each!)
// =========================================================================
const coins = {
  items: [],      // { group, mesh, shadow, x, z, phase }
  popups: [],     // { x, y, text, age, life }
  geoDisc: new THREE.CylinderGeometry(0.68, 0.68, 0.14, 24),
  geoRim: new THREE.TorusGeometry(0.66, 0.08, 8, 24),
  matGold: new THREE.MeshStandardMaterial({
    color: 0xffc824,
    emissive: 0x6b4500,
    emissiveIntensity: 0.45,
    metalness: 0.88,
    roughness: 0.18,
  }),
  matShadow: new THREE.MeshBasicMaterial({
    color: 0x000000,
    transparent: true,
    opacity: 0.28,
    depthWrite: false,
  }),
  geoShadow: new THREE.CircleGeometry(0.55, 16),

  makeCoin(wx, wz) {
    const group = new THREE.Group();
    const disc = new THREE.Mesh(this.geoDisc, this.matGold);
    disc.rotation.z = Math.PI / 2;
    const rim = new THREE.Mesh(this.geoRim, this.matGold);
    rim.rotation.y = Math.PI / 2;
    group.add(disc);
    group.add(rim);
    group.position.set(wx, 1.15, wz);
    scene.add(group);

    const sh = new THREE.Mesh(this.geoShadow, this.matShadow);
    sh.rotation.x = -Math.PI / 2;
    sh.position.set(wx, 0.02, wz);
    scene.add(sh);

    this.items.push({ group, shadow: sh, x: wx, z: wz, phase: Math.random() * Math.PI * 2 });
  },

  clear() {
    for (const c of this.items) {
      scene.remove(c.group);
      scene.remove(c.shadow);
    }
    this.items = [];
    this.popups = [];
  },

  spawnWave(count = 6) {
    const f = truck.forwardVec();
    const r = truck.rightVec();
    const padX = state.isLandscape ? 14 : 9.5;
    for (let i = 0; i < count; i++) {
      let wx, wz;
      if (i < 3) {
        // Place inviting starter line of coins curving ahead of the truck!
        const dist = 5.5 + i * 3.8;
        const lat = (i - 1) * 2.2;
        wx = truck.x + f.x * dist + r.x * lat;
        wz = truck.z + f.z * dist + r.z * lat;
      } else {
        // Scatter coins around the truck's current room position (follows you room-to-room!)
        const ang = Math.random() * Math.PI * 2;
        const rad = 5.0 + Math.random() * 11.0;
        wx = truck.x + Math.cos(ang) * rad;
        wz = truck.z + Math.sin(ang) * rad;
      }
      if (Math.hypot(wx - truck.x, wz - truck.z) < 3.2) continue;
      if (this.items.some((o) => Math.hypot(o.x - wx, o.z - wz) < 2.6)) continue;
      this.makeCoin(wx, wz);
    }
  },

  update(dt, nowSec) {
    if (state.mode !== "truck") return;
    if (this.items.length < 4) this.spawnWave(5);

    const pickupR = Math.max(2.0, 2.35 * truck.scale);
    for (let i = this.items.length - 1; i >= 0; i--) {
      const c = this.items[i];
      c.group.rotation.y += dt * 3.4;
      const bob = 1.05 + Math.sin(nowSec * 3.8 + c.phase) * 0.22;
      c.group.position.y = bob * Math.max(0.75, truck.scale * 0.9);
      const sScale = 0.85 + Math.sin(nowSec * 3.8 + c.phase) * 0.1;
      c.shadow.scale.setScalar(sScale * Math.max(0.75, truck.scale * 0.85));

      const dist = Math.hypot(truck.x - c.x, truck.z - c.z);
      if (dist <= pickupR) {
        // Collected! +10 points!
        state.score += 10;
        if (state.score > state.bestScore) {
          state.bestScore = state.score;
          try { localStorage.setItem("turbo_best_score", String(state.bestScore)); } catch (_e) {}
        }
        soundEngine.playCoin();
        if (navigator.vibrate) try { navigator.vibrate(14); } catch (_e) {}
        const sp = tableToScreen(c.x, c.z, c.group.position.y + 0.5);
        sketch.emitRingSparks(sp.x, sp.y, 18, 20);
        this.popups.push({ x: sp.x, y: sp.y, text: "+10", age: 0, life: 0.85 });

        scene.remove(c.group);
        scene.remove(c.shadow);
        this.items.splice(i, 1);
        const sb = document.getElementById("scoreBox");
        if (sb) sb.textContent = String(state.score);
      }
    }

    // Update rising "+10" floating popups
    for (let i = this.popups.length - 1; i >= 0; i--) {
      const p = this.popups[i];
      p.age += dt;
      p.y -= dt * 52;
      if (p.age >= p.life) this.popups.splice(i, 1);
    }
  },
};

function applyTruckPaint(variant) {
  state.paint = variant === "red" ? "red" : "yellow";
  const pText = document.getElementById("paintText");
  const pDot = document.getElementById("paintDot");
  if (pText) pText.textContent = state.paint === "red" ? "Red" : "Yellow";
  if (pDot) pDot.classList.toggle("red", state.paint === "red");
  if (!truckParts.bodyMesh) return;
  const mat = truckParts.bodyMesh.material;
  if (mat && paintTextures[state.paint]) {
    mat.map = paintTextures[state.paint];
    mat.color.setHex(0xffffff);
    mat.roughness = 0.28;
    mat.metalness = 0.20;
    mat.needsUpdate = true;
  }
}

new GLTFLoader().load(
  "./assets/monster_truck.glb",
  (gltf) => {
    truckRoot = new THREE.Group();
    const model = gltf.scene;
    model.traverse((obj) => {
      if (obj.isMesh) {
        obj.castShadow = true;
        obj.receiveShadow = true;
      }
      if (obj.name === "body_group") truckParts.bodyGroup = obj;
      if (obj.name === "body_red" && obj.isMesh) truckParts.bodyMesh = obj;
    });
    const order = ["FL", "FR", "RL", "RR"];
    for (const id of order) {
      const w = model.getObjectByName("wheel_" + id);
      const sp = model.getObjectByName("spring_" + id);
      if (w) {
        // Wrap front wheels inside a steerPivot so tires visually steer left/right like a real car
        let steerPivot = null;
        if (id.startsWith("F") && w.parent) {
          steerPivot = new THREE.Group();
          steerPivot.name = "steer_" + id;
          steerPivot.position.copy(w.position);
          w.parent.add(steerPivot);
          steerPivot.add(w);
          w.position.set(0, 0, 0);
        }
        truckParts.wheels.push({ id, node: w, steerPivot });
      }
      if (sp) truckParts.springs.push(sp);
    }
    if (truckParts.bodyGroup) {
      // Subtle headlight & fixed roof-bar glow sprites (aligned to repaired roof bar y=3.44, z=-0.34)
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
        truckParts.bodyGroup.add(sp);
        truckParts.glows.push(sp);
      }
      // Real crimson brake-light glow sprites on the rear bumper
      for (const bx of [-0.74, 0.74]) {
        const bSp = makeBrakeGlowSprite();
        bSp.position.set(bx, 2.18, 2.24);
        bSp.scale.set(0.75, 0.75, 1);
        truckParts.bodyGroup.add(bSp);
        truckParts.brakeGlows.push(bSp);
      }
      // Soft floor headlight beam cone ahead of the truck
      truckParts.headBeam = makeHeadlightBeamMesh();
      truckRoot.add(truckParts.headBeam);
      setLightsEnabled(state.lightsOn);
    }
    truckRoot.add(model);
    truckRoot.visible = false;
    scene.add(truckRoot);
    applyTruckPaint(state.paint);
  },
  undefined,
  (err) => {
    console.error("Failed to load monster_truck.glb", err);
    coachText.textContent = "Could not load 3D model. Check connection and refresh.";
  }
);

// =========================================================================
// Coordinate Projection Helpers (Screen <-> Y=0 Tabletop Plane)
// =========================================================================
const raycaster = new THREE.Raycaster();
const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const tmpVec2 = new THREE.Vector2();
const tmpVec3 = new THREE.Vector3();

function screenToTable(px, py) {
  const w = window.innerWidth;
  const h = window.innerHeight;
  tmpVec2.set((px / Math.max(w, 1)) * 2 - 1, -(py / Math.max(h, 1)) * 2 + 1);
  raycaster.setFromCamera(tmpVec2, camera);
  const hit = new THREE.Vector3();
  const ok = raycaster.ray.intersectPlane(groundPlane, hit);
  if (!ok) return { x: 0, z: 0 };
  hit.x = Math.max(-20, Math.min(20, hit.x));
  hit.z = Math.max(-22, Math.min(10, hit.z));
  return { x: hit.x, z: hit.z };
}

function tableToScreen(wx, wz, wy = 0) {
  tmpVec3.set(wx, wy, wz).project(camera);
  return {
    x: (tmpVec3.x * 0.5 + 0.5) * window.innerWidth,
    y: (-tmpVec3.y * 0.5 + 0.5) * window.innerHeight,
    z: tmpVec3.z,
  };
}

// =========================================================================
// Truck Physics + 4-Corner Spring-Damper Suspension
// =========================================================================
class SpringCorner {
  constructor() {
    this.pos = 0;
    this.vel = 0;
    this.k = 62;
    this.c = 7.2;
  }
  step(dt, push) {
    const acc = -this.k * this.pos - this.c * this.vel + push;
    this.vel += acc * dt;
    this.pos += this.vel * dt;
  }
}

const truck = {
  x: 0,
  z: -2,
  vx: 0,
  vz: 0,
  yawRate: 0,
  heading: -Math.PI / 2,    // radians: 0 = -Z (away from camera), +PI/2 = -X (left), -PI/2 = +X (right)
  scale: 1.45,
  speed: 0,
  targetSpeed: 0,
  maxSpeed: 13.8,
  accel: 21.0,
  brake: 23.0,
  steerTarget: 0,
  steerSmooth: 0,
  accelNow: 0,
  driftFactor: 0,
  isDrifting: false,
  slipIntensity: 0,
  rollAngle: 0,
  rollVel: 0,
  isRolledOver: false,
  rollCooldown: 0,
  distance: 0,
  wheelAngles: [0, 0, 0, 0],
  springs: [new SpringCorner(), new SpringCorner(), new SpringCorner(), new SpringCorner()],

  reset(x, z, heading, scale) {
    this.x = x;
    this.z = z;
    this.vx = 0;
    this.vz = 0;
    this.yawRate = 0;
    this.heading = heading;
    this.scale = scale;
    this.speed = 0;
    this.targetSpeed = 0;
    this.steerTarget = 0;
    this.steerSmooth = 0;
    this.accelNow = 0;
    this.driftFactor = 0;
    this.isDrifting = false;
    this.slipIntensity = 0;
    // CoM weight transfer & physics-driven rollover state
    this.rollAngle = 0;       // radians (0 = upright, +/- ~1.57 = on side, +/- PI = roof)
    this.rollVel = 0;
    this.isRolledOver = false;
    this.rollCooldown = 0;
    this.distance = 0;
    this.wheelAngles = [0, 0, 0, 0];
    this.springs.forEach((s) => { s.pos = 0; s.vel = 0; });
    state.lastSkidDist = 0;
  },

  recover() {
    if (!this.isRolledOver && Math.abs(this.rollAngle) < 0.25) return;
    this.isRolledOver = false;
    this.rollAngle = 0;
    this.rollVel = 0;
    this.rollCooldown = 1.2;
    this.vx *= 0.25;
    this.vz *= 0.25;
    this.speed *= 0.25;
    this.yawRate = 0;
    for (const s of this.springs) s.vel = -2.4;
    soundEngine.playRecover();
    if (navigator.vibrate) try { navigator.vibrate(20); } catch (_e) {}
    state.coachAutoHideAt = performance.now() + 1200;
    coachText.textContent = "Back upright!";
    coachBar.className = "";
  },

  forwardVec() {
    return { x: -Math.sin(this.heading), z: -Math.cos(this.heading) };
  },
  rightVec() {
    return { x: Math.cos(this.heading), z: -Math.sin(this.heading) };
  },
  drive(boost = false) {
    const mult = (GEAR_MULT[state.speedLevel] || 1) * (boost ? 1.4 : 1.0);
    this.targetSpeed = this.maxSpeed * mult;
  },
  reverse() {
    const mult = Math.max(0.75, Math.min(1.3, (GEAR_MULT[state.speedLevel] || 1) * 0.85));
    this.targetSpeed = -this.maxSpeed * 0.65 * mult;
  },
  stop() {
    this.targetSpeed = 0;
  },
  step(dt, coasting = false, handbrake = false) {
    if (this.rollCooldown > 0) this.rollCooldown = Math.max(0, this.rollCooldown - dt);

    // Pause runaway motion gracefully if camera optical tracking is temporarily lost
    const trackingDamp = (state.anchorOn && state.camActive && state.trackStatus === "lost") ? 0.35 : 1.0;

    // 1. Longitudinal drive force / torque curve / braking
    const f0 = this.forwardVec();
    const r0 = this.rightVec();
    let vFwd = this.vx * f0.x + this.vz * f0.z;
    let vLat = this.vx * r0.x + this.vz * r0.z;
    const prevSpeed = vFwd;

    if (this.isRolledOver) {
      // Physically slide & scrape on roof/side until friction brings vehicle to rest
      const slideDrag = 6.2;
      const mag = Math.hypot(this.vx, this.vz);
      if (mag > slideDrag * dt) {
        this.vx -= (this.vx / mag) * slideDrag * dt;
        this.vz -= (this.vz / mag) * slideDrag * dt;
      } else {
        this.vx = 0; this.vz = 0;
      }
      this.yawRate *= Math.max(0, 1 - dt * 4.5);
      this.rollVel += (Math.sign(this.rollAngle || 1) * Math.PI * 0.52 - this.rollAngle) * dt * 10;
      this.rollVel *= Math.max(0, 1 - dt * 5.2);
      this.rollAngle += this.rollVel * dt;
      this.x += this.vx * dt;
      this.z += this.vz * dt;
      this.speed = this.vx * f0.x + this.vz * f0.z;
      this.slipIntensity = Math.min(1, mag / 10);
      if (mag > 1.2 && Math.random() < 0.7) {
        const sp = tableToScreen(this.x, this.z, 0.5 * this.scale);
        sketch.emitSparks([{ x: sp.x, y: sp.y }], 3);
        emitDust(this.x, this.z, -this.vx * 0.12, -this.vz * 0.12, this.scale * 1.15);
      }
      return;
    }

    if (coasting && !handbrake) {
      const drag = 3.0 + Math.abs(vFwd) * 0.36;
      if (Math.abs(vFwd) <= drag * dt) vFwd = 0;
      else vFwd -= Math.sign(vFwd) * drag * dt;
    } else {
      const desired = this.targetSpeed * trackingDamp;
      const braking = handbrake || desired === 0 || vFwd * desired < 0;
      const topRef = Math.max(this.maxSpeed * (GEAR_MULT[state.speedLevel] || 1), 1);
      const speedFrac = Math.min(1, Math.abs(vFwd) / topRef);
      const torque = braking ? 1.0 : (1.30 - 0.50 * speedFrac);
      const rate = (braking ? this.brake : this.accel) * torque;
      if (vFwd < desired) vFwd = Math.min(desired, vFwd + rate * dt);
      else if (vFwd > desired) vFwd = Math.max(desired, vFwd - rate * dt);
    }
    this.accelNow = (vFwd - prevSpeed) / Math.max(dt, 1e-4);

    // 2. Steering ramp & real slip-angle tire grip curve
    const sRate = Math.abs(this.steerTarget) > Math.abs(this.steerSmooth) ? 13.0 : 15.0;
    const diff = this.steerTarget - this.steerSmooth;
    const stepS = sRate * dt;
    this.steerSmooth = Math.abs(diff) <= stepS ? this.steerTarget : this.steerSmooth + Math.sign(diff) * stepS;

    const speedNorm = Math.min(1, Math.abs(vFwd) / 16);
    const drifting = handbrake && Math.abs(vFwd) > 2.0 && Math.abs(this.steerSmooth) > 0.2;
    this.isDrifting = drifting;
    this.driftFactor += ((drifting ? 1 : 0) - this.driftFactor) * Math.min(1, dt * 8);

    const maxSteerDeg = (drifting ? 46 : 40) * (1 - 0.12 * speedNorm);
    const wheelbase = Math.max(2.0, WHEELBASE_UNITS * this.scale * 0.80);
    const steerAng = (maxSteerDeg * Math.PI / 180) * this.steerSmooth;

    let targetYaw = 0;
    if (Math.abs(vFwd) > 0.12) {
      const turnMult = drifting ? 1.88 : 1.38;
      targetYaw = (vFwd / wheelbase) * Math.tan(steerAng) * turnMult;
    } else if (Math.abs(this.steerSmooth) > 0.18) {
      targetYaw = this.steerSmooth * 2.85;
    }
    this.yawRate += (targetYaw - this.yawRate) * Math.min(1, dt * (drifting ? 6.5 : 10.5));
    this.heading += this.yawRate * dt;

    // Real tire lateral grip: handbrake or excessive speed breaks lateral traction -> oversteer slide!
    const peakLatGrip = drifting ? 2.4 : (Math.abs(vFwd) > 15.0 ? 6.2 : 9.4);
    const desiredVLat = -this.steerSmooth * Math.abs(vFwd) * (drifting ? 0.36 : 0.08);
    const latCorrection = Math.max(-peakLatGrip * dt, Math.min(peakLatGrip * dt, desiredVLat - vLat));
    vLat += latCorrection;
    if (!drifting) vLat *= Math.max(0, 1 - dt * 5.0);

    // Real-time tire slip intensity drives skid marks, smoke & tire squeal SFX
    const hardBrakeSlip = (handbrake && Math.abs(vFwd) > 2.6) ? Math.min(1, Math.abs(vFwd) / 11) : 0;
    const latSlip = Math.max(0, (Math.abs(vLat) - 1.1) / 4.2);
    this.slipIntensity = Math.min(1, Math.max(hardBrakeSlip, drifting ? 0.85 : 0, latSlip));

    // Recompose world-space velocity
    const f = this.forwardVec();
    const r = this.rightVec();
    this.vx = f.x * vFwd + r.x * vLat;
    this.vz = f.z * vFwd + r.z * vLat;
    this.speed = vFwd;

    // 3. Physics-driven CoM weight transfer & Rollover tipping torque!
    // Tire-saturated lateral acceleration: G1/G2 rock-solid with body lean; G3/G4 quick swerve lifts
    // inside tires (~43°); sustained excessive-speed full-lock turns physically tip past 60°!
    const maxTireLat = drifting ? 45 : 75;
    const aLat = Math.max(-maxTireLat, Math.min(maxTireLat, vFwd * this.yawRate));
    const ssf = 52.0;
    const speedFactor = Math.max(0, Math.min(1.5, (Math.abs(vFwd) - 13.5) / 6.0));
    const tipTorque = Math.sign(aLat) * Math.max(0, Math.abs(aLat) - ssf) * 0.42 * speedFactor;
    const restoring = -14.5 * Math.sin(this.rollAngle) - 4.0 * this.rollVel;
    this.rollVel += (restoring + (this.rollCooldown <= 0 ? tipTorque : 0) + aLat * 0.055) * dt;
    this.rollAngle += this.rollVel * dt;

    if (this.rollCooldown <= 0 && Math.abs(this.rollAngle) >= 1.05 && Math.abs(vFwd) > 14.0) {
      // Genuine physics rollover triggered by speed + turning lateral acceleration!
      this.isRolledOver = true;
      soundEngine.playRollover();
      state.shakeAmt = 1.15;
      if (navigator.vibrate) try { navigator.vibrate([50, 30, 80]); } catch (_e) {}
      const flash = document.getElementById("crashFlash");
      if (flash) {
        flash.classList.add("active");
        setTimeout(() => flash.classList.remove("active"), 260);
      }
      const sp = tableToScreen(this.x, this.z, 1.0 * this.scale);
      sketch.emitSparks([{ x: sp.x, y: sp.y }], 36);
      state.coachAutoHideAt = performance.now() + 8000;
      coachText.textContent = "Rollover! Tap Flip Car";
      coachBar.className = "warn";
      updateHUD();
      return;
    }

    // 4. Room-to-Room smooth continuous coordinates (gentle camera follow near viewport edges)
    const nx = this.x + this.vx * dt;
    const nz = this.z + this.vz * dt;
    this.distance += Math.hypot(nx - this.x, nz - this.z);
    this.x = nx;
    this.z = nz;

    // Comfort region: smoothly glide virtual camera offset if driving toward edges (no harsh teleport box!)
    const proj = tableToScreen(this.x, this.z, 0);
    const marginX = window.innerWidth * 0.16;
    const marginY = window.innerHeight * 0.16;
    if (proj.x < marginX || proj.x > window.innerWidth - marginX || proj.y < marginY || proj.y > window.innerHeight - marginY) {
      const followRate = Math.min(1, dt * 3.4);
      camAnchorOffset.x += (this.x - camAnchorOffset.x) * followRate;
      camAnchorOffset.z += (this.z + 2.0 - camAnchorOffset.z) * followRate;
      state.roomOffset.x = Math.round(camAnchorOffset.x * 10) / 10;
      state.roomOffset.z = Math.round(camAnchorOffset.z * 10) / 10;
    }

    // 5. Distance-locked 4-wheel spin
    const radiusWorld = WHEEL_RADIUS_UNITS * this.scale;
    const dAng = (this.speed * dt) / Math.max(radiusWorld, 0.1);
    for (let i = 0; i < 4; i++) this.wheelAngles[i] += dAng;

    // 6. Active 4-corner spring-damper suspension (bumps + squat/dive + CoM roll)
    const speedRatio = Math.abs(this.speed) / Math.max(this.maxSpeed, 1);
    for (let i = 0; i < 4; i++) {
      const ph = this.distance * 0.9 + i * 1.7;
      const bump = 0.85 * Math.sin(ph * 2.3) + 0.45 * Math.sin(ph * 5.1 + i);
      this.springs[i].step(dt, 4.8 * bump * speedRatio);
    }
    const pitchPush = Math.max(-1, Math.min(1, this.accelNow / 14)) * 0.032;
    const rollPush = Math.max(-1, Math.min(1, aLat / 14)) * 0.044;
    this.springs[0].pos += (pitchPush - rollPush) * dt * 5;
    this.springs[1].pos += (pitchPush + rollPush) * dt * 5;
    this.springs[2].pos += (-pitchPush - rollPush) * dt * 5;
    this.springs[3].pos += (-pitchPush + rollPush) * dt * 5;

    // 7. Persistent tire skid marks driven by real slipIntensity!
    if (this.slipIntensity > 0.32 && this.distance - state.lastSkidDist >= 0.42) {
      state.lastSkidDist = this.distance;
      const s = this.scale;
      for (const sx of [-1, 1]) {
        skidMarks.stamp(
          this.x - f.x * 1.55 * s + r.x * sx * 1.48 * s,
          this.z - f.z * 1.55 * s + r.z * sx * 1.48 * s,
          this.heading,
          s,
          0.22 + this.slipIntensity * 0.34
        );
      }
    }

    // 8. Rear tire smoke proportional to real slipIntensity
    const smokeProb = this.slipIntensity > 0.25 ? 0.9 : Math.min(0.55, speedRatio * dt * 24);
    if (Math.abs(this.speed) > 1.4 && Math.random() < smokeProb) {
      const s = this.scale;
      for (const sx of [-1, 1]) {
        emitDust(
          this.x - f.x * 1.6 * s + r.x * sx * 1.55 * s,
          this.z - f.z * 1.6 * s + r.z * sx * 1.55 * s,
          -f.x * this.speed * 0.16 - r.x * vLat * 0.25,
          -f.z * this.speed * 0.16 - r.z * vLat * 0.25,
          this.slipIntensity > 0.4 ? s * 1.25 : s
        );
      }
    }
  },
};

function syncTruckMesh(alpha = 1, extraScale = 1) {
  if (!truckRoot) return;
  const s = truck.scale * extraScale;
  // Lift slightly when rolled onto its side so roof/wheels stay cleanly above floor Y=0
  const rollLift = Math.abs(Math.sin(truck.rollAngle || 0)) * 0.92 * s;
  truckRoot.position.set(truck.x, rollLift, truck.z);
  truckRoot.rotation.set(0, truck.heading, truck.rollAngle || 0);
  truckRoot.scale.setScalar(s);

  if (truckParts.bodyGroup) {
    const sp = truck.springs;
    const bob = (sp[0].pos + sp[1].pos + sp[2].pos + sp[3].pos) / 4;
    const front = (sp[0].pos + sp[1].pos) / 2;
    const rear = (sp[2].pos + sp[3].pos) / 2;
    const left = (sp[0].pos + sp[2].pos) / 2;
    const right = (sp[1].pos + sp[3].pos) / 2;
    truckParts.bodyGroup.position.y = bob;
    truckParts.bodyGroup.rotation.x = Math.atan2(front - rear, WHEELBASE_UNITS);
    truckParts.bodyGroup.rotation.z = Math.atan2(left - right, WHEELBASE_UNITS);
  }
  for (let i = 0; i < truckParts.wheels.length; i++) {
    const w = truckParts.wheels[i];
    if (w.steerPivot) {
      w.steerPivot.rotation.y = (28 * Math.PI / 180) * truck.steerSmooth;
    }
    // Left wheels are mirrored 180 deg around Y, so spin around local X reverses
    const sign = w.id[1] === "L" ? 1 : -1;
    w.node.rotation.x = sign * truck.wheelAngles[i];
  }
  for (let i = 0; i < truckParts.springs.length; i++) {
    truckParts.springs[i].scale.y = Math.max(0.55, Math.min(1.5, 1 + truck.springs[i].pos * 1.2));
  }

  // Reactive crimson brake lights glow brightly when holding BRAKE or reversing
  const brakingNow = state.driveKeys.brake || state.driveKeys.reverse || truck.speed < -0.2;
  for (const bg of truckParts.brakeGlows) {
    bg.material.opacity = brakingNow ? 0.95 : 0.14;
  }

  contactBlob.position.set(truck.x, 0.015, truck.z);
  contactBlob.rotation.set(-Math.PI / 2, 0, truck.heading);
  contactBlob.scale.set(s, s, 1);

  // Follow real floor shadows & directional sunlight continuously across rooms!
  shadowPlane.position.set(truck.x, 0, truck.z);
  keyLight.position.set(truck.x - 12, 24, truck.z + 14);
  keyLight.target.position.set(truck.x, 0, truck.z);
}

// =========================================================================
// Progressive Auto-Sketch Engine (Circle -> Wheel, 2 Wheels + Body -> 3D Truck)
// =========================================================================
const sketch = {
  wheels: [],         // { cx, cy, r, createdAt }
  bodyStrokes: [],    // arrays of { x, y }
  current: [],
  history: [],        // "wheel" | "stroke"
  drawing: false,
  cursor: null,
  cursorActive: false,
  snappedFacing: 1,
  sparks: [],         // { x, y, vx, vy, age, life }
  stillAnchor: null,
  stillSince: 0,
  cooldownUntil: 0,

  clear() {
    this.wheels = [];
    this.bodyStrokes = [];
    this.current = [];
    this.history = [];
    this.drawing = false;
    this.stillAnchor = null;
  },
  undo() {
    if (this.history.length === 0) return;
    const last = this.history.pop();
    if (last === "wheel") this.wheels.pop();
    else this.bodyStrokes.pop();
  },
  emitSparks(points, count = 32) {
    for (let i = 0; i < count; i++) {
      const p = points[Math.floor(Math.random() * points.length)];
      const ang = Math.random() * Math.PI * 2;
      const spd = 45 + Math.random() * 190;
      this.sparks.push({
        x: p.x,
        y: p.y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 45,
        age: 0,
        life: 0.42 + Math.random() * 0.48,
      });
    }
  },
  emitRingSparks(cx, cy, r, count = 28) {
    const ring = [];
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2;
      ring.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
    }
    this.emitSparks(ring, count);
  },
};

function detectCircleStroke(pts, tight = false) {
  if (pts.length < 8) return null;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  let pathLen = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
    if (i > 0) pathLen += Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y);
  }
  const w = maxX - minX;
  const h = maxY - minY;
  const minDim = Math.min(window.innerWidth, window.innerHeight);
  const minR = Math.max(18, minDim * 0.032);
  const maxR = minDim * 0.34;
  if (w < minR * 1.6 || h < minR * 1.6) return null;
  const aspect = w / Math.max(h, 1);
  if (aspect < 0.48 || aspect > 2.05) return null;
  const rBox = (w + h) / 4;
  if (rBox < minR || rBox > maxR) return null;
  if (pathLen < 4.0 * rBox || pathLen > 12.5 * rBox) return null;

  const gap = Math.hypot(pts[pts.length - 1].x - pts[0].x, pts[pts.length - 1].y - pts[0].y);
  if (gap > (tight ? 0.52 : 1.42) * rBox) return null;

  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  let sweep = 0;
  let prevAng = Math.atan2(pts[0].y - cy, pts[0].x - cx);
  let sumR = 0;
  const rs = [];
  for (let i = 0; i < pts.length; i++) {
    const ang = Math.atan2(pts[i].y - cy, pts[i].x - cx);
    let dAng = ang - prevAng;
    while (dAng > Math.PI) dAng -= Math.PI * 2;
    while (dAng < -Math.PI) dAng += Math.PI * 2;
    sweep += dAng;
    prevAng = ang;
    const ri = Math.hypot(pts[i].x - cx, pts[i].y - cy);
    rs.push(ri);
    sumR += ri;
  }
  const sweepDeg = Math.abs((sweep * 180) / Math.PI);
  if (sweepDeg < (tight ? 315 : 230) || sweepDeg > 540) return null;

  const meanR = sumR / rs.length;
  let variance = 0;
  for (const ri of rs) variance += (ri - meanR) ** 2;
  const cv = Math.sqrt(variance / rs.length) / Math.max(meanR, 1);
  if (cv > 0.35) return null;
  return { cx, cy, r: meanR, createdAt: performance.now() / 1000 };
}

function wheelNonOverlapping(cand) {
  for (const o of sketch.wheels) {
    if (Math.hypot(cand.cx - o.cx, cand.cy - o.cy) < 1.15 * Math.max(cand.r, o.r)) return false;
    if (Math.min(cand.r, o.r) / Math.max(cand.r, o.r) < 0.42) return false;
  }
  return true;
}

function validateBodyOverWheels() {
  if (sketch.wheels.length < 2 || sketch.bodyStrokes.length === 0) return null;
  const [w1, w2] = [...sketch.wheels].sort((a, b) => a.cx - b.cx);
  const sep = Math.hypot(w2.cx - w1.cx, w2.cy - w1.cy);
  const avgR = (w1.r + w2.r) / 2;
  if (sep < 1.25 * avgR) return null;

  let bx0 = Infinity, bx1 = -Infinity, by0 = Infinity, by1 = -Infinity;
  const allPts = [];
  for (const s of sketch.bodyStrokes) {
    for (const p of s) {
      allPts.push(p);
      if (p.x < bx0) bx0 = p.x;
      if (p.x > bx1) bx1 = p.x;
      if (p.y < by0) by0 = p.y;
      if (p.y > by1) by1 = p.y;
    }
  }
  if (allPts.length < 6) return null;
  const bw = bx1 - bx0;
  const bh = by1 - by0;
  const wheelMidY = Math.min(w1.cy, w2.cy);
  if (bw < 0.58 * sep || bx0 > w1.cx + 0.55 * w1.r || bx1 < w2.cx - 0.55 * w2.r) return null;
  if (wheelMidY - by0 < 0.62 * avgR) return null;

  const midX = (w1.cx + w2.cx) / 2;
  const topCut = by0 + 0.35 * Math.max(bh, 1);
  let sumX = 0, cnt = 0;
  for (const p of allPts) {
    if (p.y <= topCut) { sumX += p.x; cnt++; }
  }
  const facing = cnt > 0 && sumX / cnt - midX > 0.12 * sep ? -1 : 1;
  return { w1, w2, facing };
}

function finishStroke() {
  const pts = sketch.current;
  sketch.current = [];
  sketch.drawing = false;
  sketch.stillAnchor = null;
  if (pts.length < 4) return;

  const nowSec = performance.now() / 1000;
  if (sketch.wheels.length < 2) {
    const cand = detectCircleStroke(pts, false);
    if (cand && wheelNonOverlapping(cand)) {
      sketch.wheels.push(cand);
      sketch.history.push("wheel");
      sketch.cooldownUntil = nowSec + 0.35;
      sketch.emitRingSparks(cand.cx, cand.cy, cand.r, 28);
      updateHUD();
      return;
    }
  }

  sketch.bodyStrokes.push(pts);
  sketch.history.push("stroke");
  const assembled = validateBodyOverWheels();
  if (assembled) {
    triggerTruckTransform(assembled.w1, assembled.w2, assembled.facing);
  }
  updateHUD();
}

function triggerTruckTransform(w1, w2, facing) {
  sketch.snappedFacing = facing;
  // Map ground contact points under the 2 drawn wheels onto the real Y = 0 tabletop plane!
  const pA = screenToTable(w1.cx, w1.cy + w1.r * 0.9);
  const pB = screenToTable(w2.cx, w2.cy + w2.r * 0.9);
  const midX = (pA.x + pB.x) / 2;
  const midZ = (pA.z + pB.z) / 2;
  const dx = pB.x - pA.x;
  const dz = pB.z - pA.z;
  const dist = Math.hypot(dx, dz);
  const dirX = dist > 0.2 ? (facing * dx) / dist : facing;
  const dirZ = dist > 0.2 ? (facing * dz) / dist : 0;
  const heading = Math.atan2(-dirX, -dirZ);
  // Keep drawn truck realistically proportioned to the visible room/floor tiles
  const ideal = getIdealTruckScale();
  const rawScale = dist > 0.4 ? dist / WHEELBASE_UNITS : ideal;
  const scale = Math.max(ideal * 0.72, Math.min(ideal * 1.18, rawScale));

  // Spark burst from drawn wheels + body
  const burstPts = [];
  for (const s of sketch.bodyStrokes) burstPts.push(...s);
  for (const w of sketch.wheels) {
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      burstPts.push({ x: w.cx + w.r * Math.cos(a), y: w.cy + w.r * Math.sin(a) });
    }
  }
  if (burstPts.length > 0) sketch.emitSparks(burstPts, 96);

  truck.reset(midX, midZ, heading, scale);
  obstacle.reset();
  if (state.camActive) obstacle.calibrate();
  state.mode = "transform";
  state.transformT = 0;
  state.spawnPause = 0.2;
  state.coachAutoHideAt = performance.now() + 3400;
  state.autoDriveOrigin = { x: midX, z: midZ };
  document.body.classList.add("truck-mode");
  if (truckRoot) truckRoot.visible = true;
  shadowPlane.visible = true;
  contactBlob.visible = true;
  state.score = 0;
  coins.clear();
  coins.spawnWave(6);
  updateHUD();
}

function spawnInstantTruck() {
  const s = getIdealTruckScale();
  const startX = window.innerWidth < window.innerHeight ? -1.4 : -2.5;
  truck.reset(startX, -2.2, -Math.PI / 2, s);
  sketch.clear();
  obstacle.reset();
  if (state.camActive) obstacle.calibrate();
  state.mode = "truck";
  state.spawnPause = 0.15;
  state.coachAutoHideAt = performance.now() + 2600;
  state.autoDriveOrigin = { x: truck.x, z: truck.z };
  document.body.classList.add("truck-mode");
  if (truckRoot) truckRoot.visible = true;
  shadowPlane.visible = true;
  contactBlob.visible = true;
  syncTruckMesh(1, 1);
  const sp = tableToScreen(truck.x, truck.z, 0);
  spotAnchor.pinAt(sp.x, sp.y);
  state.score = 0;
  coins.clear();
  coins.spawnWave(6);
  truck.drive();
  updateHUD();
}

function resetToDrawMode() {
  state.mode = "draw";
  state.cruiseOn = false;
  state.evadeTimer = 0;
  state.wasBlocked = false;
  state.autoDriveOrigin = null;
  state.spotPickMode = false;
  document.body.classList.remove("spot-pick-mode");
  spotAnchor.reset();
  skidMarks.clear();
  coins.clear();
  soundEngine.setHorn(false);
  soundEngine.updateEngine(0, false, false, false);
  Object.keys(state.driveKeys).forEach((k) => { state.driveKeys[k] = false; });
  document.querySelectorAll(".held").forEach((el) => el.classList.remove("held"));
  sketch.clear();
  obstacle.reset();
  if (truckRoot) truckRoot.visible = false;
  shadowPlane.visible = false;
  contactBlob.visible = false;
  document.body.classList.remove("truck-mode");
  rctx.clearRect(0, 0, roadCanvas.width, roadCanvas.height);
  updateHUD();
}

// =========================================================================
// Sketch & Spark Canvas Rendering
// =========================================================================
function drawMarkerPoly(pts, closed = false, width = 5) {
  if (pts.length < 2) return;
  dctx.lineCap = "round";
  dctx.lineJoin = "round";
  dctx.beginPath();
  dctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) dctx.lineTo(pts[i].x, pts[i].y);
  if (closed) dctx.closePath();
  dctx.strokeStyle = "rgba(245, 248, 252, 0.78)";
  dctx.lineWidth = width + 4;
  dctx.stroke();
  dctx.strokeStyle = "#181a1e";
  dctx.lineWidth = width;
  dctx.stroke();
}

function drawSnappedWheel(w, nowSec, fade = 1) {
  const age = Math.max(0, nowSec - w.createdAt);
  const bounce = age < 0.35 ? 1 + 0.24 * Math.exp(-13 * age) * Math.cos(24 * age) : 1;
  const r = Math.max(12, w.r * bounce);
  const lw = Math.max(2.5, Math.min(6, r * 0.095));
  const lwThin = Math.max(2, lw - 1);

  dctx.save();
  dctx.globalAlpha = fade;
  // Outer halo + dark tire ring
  dctx.beginPath();
  dctx.arc(w.cx, w.cy, r, 0, Math.PI * 2);
  dctx.strokeStyle = "rgba(245, 248, 252, 0.78)";
  dctx.lineWidth = lw + 4;
  dctx.stroke();
  dctx.strokeStyle = "#181a1e";
  dctx.lineWidth = lw;
  dctx.stroke();

  // Inner rim & hub
  const rRim = r * 0.62;
  const rHub = r * 0.17;
  dctx.beginPath();
  dctx.arc(w.cx, w.cy, rRim, 0, Math.PI * 2);
  dctx.lineWidth = lwThin;
  dctx.stroke();

  dctx.beginPath();
  dctx.arc(w.cx, w.cy, rHub, 0, Math.PI * 2);
  dctx.stroke();

  // 10 tire tread ticks
  for (let k = 0; k < 10; k++) {
    const a = (k / 10) * Math.PI * 2 + 0.15;
    dctx.beginPath();
    dctx.moveTo(w.cx + r * 0.96 * Math.cos(a), w.cy + r * 0.96 * Math.sin(a));
    dctx.lineTo(w.cx + r * 0.80 * Math.cos(a), w.cy + r * 0.80 * Math.sin(a));
    dctx.stroke();
  }

  // 5 wheel spokes
  const rot0 = -Math.PI / 2 + (age < 0.35 ? 0.35 * Math.exp(-10 * age) : 0);
  for (let k = 0; k < 5; k++) {
    const a = rot0 + (k / 5) * Math.PI * 2;
    dctx.beginPath();
    dctx.moveTo(w.cx + rHub * Math.cos(a), w.cy + rHub * Math.sin(a));
    dctx.lineTo(w.cx + rRim * Math.cos(a), w.cy + rRim * Math.sin(a));
    dctx.stroke();
  }
  dctx.restore();
}

function drawSnappedTruckOutline(wheels, facing, fade) {
  if (wheels.length < 2) return;
  const [w1, w2] = [...wheels].sort((a, b) => a.cx - b.cx);
  const sep = Math.max(40, Math.hypot(w2.cx - w1.cx, w2.cy - w1.cy));
  const avgR = (w1.r + w2.r) / 2;
  const midX = (w1.cx + w2.cx) / 2;
  const baseY = (w1.cy + w2.cy) / 2 - 0.82 * avgR;
  const pt = (nx, ny) => ({ x: midX + nx * facing * sep, y: baseY - ny * sep });

  dctx.save();
  dctx.globalAlpha = fade;
  const body = [
    pt(-0.68, -0.05), pt(-0.68, 0.24), pt(-0.36, 0.26), pt(-0.32, 0.68),
    pt(0.12, 0.68), pt(0.28, 0.30), pt(0.66, 0.26), pt(0.68, 0.06), pt(0.66, -0.04),
  ];
  drawMarkerPoly(body, true, Math.max(3, Math.min(6, avgR * 0.095)));
  const win = [pt(-0.25, 0.32), pt(-0.23, 0.60), pt(0.08, 0.60), pt(0.20, 0.33)];
  drawMarkerPoly(win, true, 3);
  drawMarkerPoly([pt(-0.08, 0.325), pt(-0.08, 0.60)], false, 3);
  drawMarkerPoly([pt(-0.10, 0.07), pt(0.04, 0.20), pt(-0.01, 0.20), pt(0.08, 0.27)], false, 3);
  dctx.restore();
}

function drawGoldenTip(x, y, bright) {
  const r = bright ? 20 : 13;
  const grad = dctx.createRadialGradient(x, y, 2, x, y, r);
  grad.addColorStop(0, "rgba(255, 250, 224, 1)");
  grad.addColorStop(0.45, bright ? "rgba(255, 195, 58, 0.88)" : "rgba(255, 195, 58, 0.55)");
  grad.addColorStop(1, "rgba(255, 180, 40, 0)");
  dctx.fillStyle = grad;
  dctx.beginPath();
  dctx.arc(x, y, r, 0, Math.PI * 2);
  dctx.fill();
  dctx.fillStyle = "#fff8e8";
  dctx.beginPath();
  dctx.arc(x, y, bright ? 4 : 3, 0, Math.PI * 2);
  dctx.fill();
}

function renderSketchOverlay(dt, nowSec) {
  dctx.clearRect(0, 0, drawCanvas.width, drawCanvas.height);

  let fade = 1;
  if (state.mode === "transform") {
    const t = Math.min(1, Math.max(0, (state.transformT - 0.12) / 0.85));
    fade = 1 - t * t * (3 - 2 * t);
    if (fade > 0.02) {
      drawSnappedTruckOutline(sketch.wheels, sketch.snappedFacing, fade);
      for (const w of sketch.wheels) drawSnappedWheel(w, nowSec, fade);
    }
  } else if (state.mode === "draw") {
    for (const s of sketch.bodyStrokes) drawMarkerPoly(s, false, 5);
    if (sketch.current.length >= 2) drawMarkerPoly(sketch.current, false, 5);
    for (const w of sketch.wheels) drawSnappedWheel(w, nowSec, 1);
    if (sketch.cursor && (sketch.drawing || state.handOn)) {
      drawGoldenTip(sketch.cursor.x, sketch.cursor.y, sketch.cursorActive);
    }
  }

  // Subtle floor spot pin pulse confirming anchor lock
  if (spotAnchor.pinScreen && performance.now() - spotAnchor.pulseAt < 850) {
    const f = (performance.now() - spotAnchor.pulseAt) / 850;
    dctx.save();
    dctx.strokeStyle = `rgba(0, 168, 255, ${(1 - f).toFixed(2)})`;
    dctx.lineWidth = 2.5;
    dctx.beginPath();
    dctx.arc(spotAnchor.pinScreen.x, spotAnchor.pinScreen.y, 12 + f * 38, 0, Math.PI * 2);
    dctx.stroke();
    dctx.restore();
  }

  // Update & render transformation sparks
  for (let i = sketch.sparks.length - 1; i >= 0; i--) {
    const sp = sketch.sparks[i];
    sp.age += dt;
    if (sp.age >= sp.life) {
      sketch.sparks.splice(i, 1);
      continue;
    }
    sp.x += sp.vx * dt;
    sp.y += sp.vy * dt;
    sp.vy += 170 * dt;
    const f = 1 - sp.age / sp.life;
    dctx.fillStyle = `rgba(255, ${Math.round(160 + 85 * f)}, ${Math.round(60 + 180 * f)}, ${f.toFixed(2)})`;
    dctx.beginPath();
    dctx.arc(sp.x, sp.y, 1.5 + 2.8 * f, 0, Math.PI * 2);
    dctx.fill();
  }

  // Rising golden "+10" popups for collected coins
  if (coins.popups.length > 0) {
    dctx.save();
    dctx.font = "700 20px Inter, 'Segoe UI', system-ui, sans-serif";
    dctx.textAlign = "center";
    for (const p of coins.popups) {
      const f = 1 - p.age / p.life;
      dctx.globalAlpha = Math.max(0, f);
      dctx.strokeStyle = "rgba(14, 16, 19, 0.85)";
      dctx.lineWidth = 4;
      dctx.strokeText(p.text, p.x, p.y);
      dctx.fillStyle = "#ffe066";
      dctx.fillText(p.text, p.x, p.y);
    }
    dctx.restore();
  }
}

// =========================================================================
// Real-Time Tabletop Obstacle Detector & Detour Advisor
// =========================================================================
const obstacle = {
  refRGB: null,
  refVar: 12,
  blocked: false,
  side: "right",
  advice: "",
  roiScreen: null,
  hitStreak: 0,
  clearStreak: 0,

  reset() {
    this.refRGB = null;
    this.refVar = 12;
    this.blocked = false;
    this.advice = "";
    this.roiScreen = null;
    this.hitStreak = 0;
    this.clearStreak = 0;
  },

  samplePatch(px0, py0, px1, py1) {
    const ow = obsCanvas.width;
    const oh = obsCanvas.height;
    const sx = ow / Math.max(window.innerWidth, 1);
    const sy = oh / Math.max(window.innerHeight, 1);
    const x0 = Math.max(0, Math.floor(px0 * sx));
    const y0 = Math.max(0, Math.floor(py0 * sy));
    const x1 = Math.min(ow, Math.ceil(px1 * sx));
    const y1 = Math.min(oh, Math.ceil(py1 * sy));
    if (x1 - x0 < 5 || y1 - y0 < 5) return null;

    const data = obsCtx.getImageData(x0, y0, x1 - x0, y1 - y0).data;
    const n = data.length / 4;
    let r = 0, g = 0, b = 0, lumSum = 0, lumSq = 0;
    for (let i = 0; i < data.length; i += 4) {
      const dr = data[i], dg = data[i + 1], db = data[i + 2];
      r += dr; g += dg; b += db;
      const lum = 0.299 * dr + 0.587 * dg + 0.114 * db;
      lumSum += lum;
      lumSq += lum * lum;
    }
    const meanLum = lumSum / n;
    const stdLum = Math.sqrt(Math.max(0, lumSq / n - meanLum * meanLum));
    return { r: r / n, g: g / n, b: b / n, std: stdLum };
  },

  zoneScreenRect(distA, distB, latA, latB) {
    const f = truck.forwardVec();
    const r = truck.rightVec();
    const s = truck.scale;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const d of [distA, distB]) {
      for (const l of [latA, latB]) {
        const pt = tableToScreen(truck.x + f.x * d * s + r.x * l * s, truck.z + f.z * d * s + r.z * l * s, 0.3 * s);
        if (pt.x < minX) minX = pt.x;
        if (pt.x > maxX) maxX = pt.x;
        if (pt.y < minY) minY = pt.y;
        if (pt.y > maxY) maxY = pt.y;
      }
    }
    return { x0: minX, y0: minY, x1: maxX, y1: maxY };
  },

  drawVideoToAnalysis() {
    if (!state.camActive || videoEl.videoWidth === 0) return false;
    obsCtx.save();
    if (state.camFacing === "user") {
      obsCtx.translate(obsCanvas.width, 0);
      obsCtx.scale(-1, 1);
    }
    obsCtx.drawImage(videoEl, 0, 0, obsCanvas.width, obsCanvas.height);
    obsCtx.restore();
    return true;
  },

  calibrate() {
    if (!this.drawVideoToAnalysis()) return;
    const samples = [];
    for (let a = 0; a < 360; a += 45) {
      const rad = (a * Math.PI) / 180;
      const pt = tableToScreen(truck.x + Math.cos(rad) * 3.8 * truck.scale, truck.z + Math.sin(rad) * 3.8 * truck.scale, 0);
      const p = this.samplePatch(pt.x - 24, pt.y - 24, pt.x + 24, pt.y + 24);
      if (p && p.std < 45) samples.push(p);
    }
    if (samples.length >= 2) {
      this.refRGB = {
        r: samples.reduce((s, p) => s + p.r, 0) / samples.length,
        g: samples.reduce((s, p) => s + p.g, 0) / samples.length,
        b: samples.reduce((s, p) => s + p.b, 0) / samples.length,
      };
      this.refVar = samples.reduce((s, p) => s + p.std, 0) / samples.length;
    }
  },

  scorePatch(p) {
    if (!p || !this.refRGB) return 0;
    const colorDist = Math.hypot(p.r - this.refRGB.r, p.g - this.refRGB.g, p.b - this.refRGB.b);
    const varExcess = Math.max(0, p.std - this.refVar);
    return 0.72 * (colorDist / 36) + 0.28 * (varExcess / 26);
  },

  update() {
    if (!state.obsOn || !state.camActive || state.mode !== "truck") {
      this.blocked = false;
      this.roiScreen = null;
      return;
    }
    if (!this.drawVideoToAnalysis()) return;
    if (!this.refRGB) this.calibrate();

    const roi = this.zoneScreenRect(2.55, 4.75, -1.15, 1.15);
    this.roiScreen = roi;
    const sc = this.scorePatch(this.samplePatch(roi.x0, roi.y0, roi.x1, roi.y1));

    if (sc >= 1.28) {
      this.hitStreak++;
      this.clearStreak = 0;
    } else if (sc < 0.85) {
      this.clearStreak++;
      this.hitStreak = 0;
    }

    if (!this.blocked && this.hitStreak >= 4) this.blocked = true;
    else if (this.blocked && this.clearStreak >= 3) this.blocked = false;

    if (this.blocked) {
      const lRect = this.zoneScreenRect(2.0, 4.8, -3.2, -1.2);
      const rRect = this.zoneScreenRect(2.0, 4.8, 1.2, 3.2);
      const lScore = this.scorePatch(this.samplePatch(lRect.x0, lRect.y0, lRect.x1, lRect.y1));
      const rScore = this.scorePatch(this.samplePatch(rRect.x0, rRect.y0, rRect.x1, rRect.y1));
      this.side = lScore + 0.08 < rScore ? "left" : "right";
      this.advice = this.side === "left" ? "Obstacle — try Left" : "Obstacle — try Right";
      const nowMs = performance.now();
      if (!state.wasBlocked && nowMs > state.obsCooldownUntil) {
        state.obsToastUntil = nowMs + 2200;
        state.obsCooldownUntil = nowMs + 6000;
        speakAdvice(this.side);
        // Directional speed-dependent impact recoil when slamming a detected obstacle head-on
        if (truck.speed > 5.0) {
          const recoil = Math.min(0.45, truck.speed / 26);
          const f = truck.forwardVec();
          truck.vx -= f.x * truck.speed * (1 + recoil);
          truck.vz -= f.z * truck.speed * (1 + recoil);
          truck.speed *= -recoil;
          for (const s of truck.springs) s.vel -= 2.2;
          const sp = tableToScreen(truck.x + f.x * 2.2 * truck.scale, truck.z + f.z * 2.2 * truck.scale, 0.5 * truck.scale);
          sketch.emitSparks([{ x: sp.x, y: sp.y }], 18);
          triggerCrash("Obstacle impact!");
        }
      }
      state.wasBlocked = true;
    } else {
      state.wasBlocked = false;
      this.advice = "";
    }
  },
};

function speakAdvice(side) {
  if (!state.voiceOn || !("speechSynthesis" in window)) return;
  const now = Date.now();
  if (now - state.lastSpokenAt < 5000) return;
  state.lastSpokenAt = now;
  try {
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(`Obstacle ahead! Reverse slightly and take the green road on the ${side}.`);
    u.rate = 1.05;
    window.speechSynthesis.speak(u);
  } catch (_e) {}
}

// =========================================================================
// Live 3D Projected AR Driving Road & Green Bypass Detour Lane
// =========================================================================
function sampleCurveWorld(x0, z0, headingRad, steerNorm, nSteps, stepU, startU, lateralShiftU = 0) {
  const s = truck.scale;
  const wheelbase = WHEELBASE_UNITS * s;
  const steerAng = (24 * Math.PI / 180) * Math.max(-1, Math.min(1, steerNorm));
  let h = headingRad;
  let wx = x0 - Math.sin(h) * startU * s;
  let wz = z0 - Math.cos(h) * startU * s;
  const out = [];
  for (let i = 0; i <= nSteps; i++) {
    const t = i / Math.max(nSteps, 1);
    const shift = lateralShiftU * s * (t * t * (3 - 2 * t));
    const rx = Math.cos(h);
    const rz = -Math.sin(h);
    out.push({ x: wx + rx * shift, z: wz + rz * shift, h });
    h += ((stepU * s) / wheelbase) * Math.tan(steerAng);
    wx -= Math.sin(h) * stepU * s;
    wz -= Math.cos(h) * stepU * s;
  }
  return out;
}

function drawRoadRibbon(pts, halfWidth, edgeColor, fillColor, phase) {
  const left = [];
  const right = [];
  for (const p of pts) {
    const rx = Math.cos(p.h);
    const rz = -Math.sin(p.h);
    left.push(tableToScreen(p.x - rx * halfWidth, p.z - rz * halfWidth, 0.02));
    right.push(tableToScreen(p.x + rx * halfWidth, p.z + rz * halfWidth, 0.02));
  }
  if (left.length < 3) return;

  rctx.beginPath();
  rctx.moveTo(left[0].x, left[0].y);
  for (let i = 1; i < left.length; i++) rctx.lineTo(left[i].x, left[i].y);
  for (let i = right.length - 1; i >= 0; i--) rctx.lineTo(right[i].x, right[i].y);
  rctx.closePath();
  rctx.fillStyle = fillColor;
  rctx.fill();

  rctx.strokeStyle = edgeColor;
  rctx.lineWidth = 2.5;
  rctx.lineCap = "round";
  rctx.lineJoin = "round";
  rctx.beginPath();
  left.forEach((p, i) => (i === 0 ? rctx.moveTo(p.x, p.y) : rctx.lineTo(p.x, p.y)));
  rctx.stroke();

  rctx.beginPath();
  right.forEach((p, i) => (i === 0 ? rctx.moveTo(p.x, p.y) : rctx.lineTo(p.x, p.y)));
  rctx.stroke();

  // Animated directional chevrons along the lane
  const hw = halfWidth * 0.44;
  for (let i = 1; i < pts.length - 1; i += 2) {
    const p = pts[i];
    const fx = -Math.sin(p.h), fz = -Math.cos(p.h);
    const rx = Math.cos(p.h), rz = -Math.sin(p.h);
    const slide = ((phase % 1) - 0.5) * 0.5 * halfWidth;
    const bx = p.x + fx * slide;
    const bz = p.z + fz * slide;
    const tip = tableToScreen(bx + fx * hw * 0.8, bz + fz * hw * 0.8, 0.03);
    const wl = tableToScreen(bx - rx * hw - fx * hw * 0.3, bz - rz * hw - fz * hw * 0.3, 0.03);
    const wr = tableToScreen(bx + rx * hw - fx * hw * 0.3, bz + rz * hw - fz * hw * 0.3, 0.03);
    rctx.beginPath();
    rctx.moveTo(wl.x, wl.y);
    rctx.lineTo(tip.x, tip.y);
    rctx.lineTo(wr.x, wr.y);
    rctx.stroke();
  }
}

function renderRoadOverlay(nowSec) {
  rctx.clearRect(0, 0, roadCanvas.width, roadCanvas.height);
  if (!state.roadOn || state.mode !== "truck") return;

  const s = truck.scale;
  const hw = 1.45 * s;
  const phase = nowSec * (Math.abs(truck.speed) > 0.3 ? 1.9 : 0.75);

  if (obstacle.blocked) {
    // Stop bar directly ahead of bumper
    const f = truck.forwardVec();
    const r = truck.rightVec();
    const sx = truck.x + f.x * 2.45 * s;
    const sz = truck.z + f.z * 2.45 * s;
    const a = tableToScreen(sx - r.x * hw * 1.15, sz - r.z * hw * 1.15, 0.03);
    const b = tableToScreen(sx + r.x * hw * 1.15, sz + r.z * hw * 1.15, 0.03);
    rctx.strokeStyle = "#ec6460";
    rctx.lineWidth = 4;
    rctx.beginPath();
    rctx.moveTo(a.x, a.y);
    rctx.lineTo(b.x, b.y);
    rctx.stroke();

    // Amber corner bracket around detected obstacle ROI
    if (obstacle.roiScreen) {
      const { x0, y0, x1, y1 } = obstacle.roiScreen;
      const arm = Math.max(10, Math.min(22, (x1 - x0) / 4));
      rctx.strokeStyle = "#e8b24c";
      rctx.lineWidth = 2.5;
      for (const [cx, cy, dx, dy] of [[x0, y0, 1, 1], [x1, y0, -1, 1], [x0, y1, 1, -1], [x1, y1, -1, -1]]) {
        rctx.beginPath();
        rctx.moveTo(cx + dx * arm, cy);
        rctx.lineTo(cx, cy);
        rctx.lineTo(cx, cy + dy * arm);
        rctx.stroke();
      }
    }

    // Green safe bypass detour road curving around the clearer side
    const shift = obstacle.side === "right" ? 3.2 : -3.2;
    const steerHint = obstacle.side === "right" ? -0.35 : 0.35;
    const detour = sampleCurveWorld(truck.x, truck.z, truck.heading, steerHint, 10, 0.9, 1.3, shift);
    drawRoadRibbon(detour, hw * 0.9, "#5cc88c", "rgba(92, 200, 140, 0.24)", nowSec * 1.6);

    // Reverse guide behind rear bumper
    const rev = sampleCurveWorld(truck.x, truck.z, truck.heading + Math.PI, 0, 4, 0.8, 2.2, 0);
    drawRoadRibbon(rev, hw * 0.78, "#e8b24c", "rgba(232, 178, 76, 0.16)", nowSec * 1.2);
    return;
  }

  const reversing = truck.speed < -0.25 || truck.targetSpeed < -0.1;
  if (reversing) {
    const rev = sampleCurveWorld(truck.x, truck.z, truck.heading + Math.PI, -truck.steerSmooth, 8, 0.85, 2.2);
    drawRoadRibbon(rev, hw * 0.88, "#e8b24c", "rgba(232, 178, 76, 0.18)", phase);
  } else {
    const fwd = sampleCurveWorld(truck.x, truck.z, truck.heading, truck.steerSmooth, 10, 0.9, 2.2);
    drawRoadRibbon(fwd, hw, "#00a8ff", "rgba(0, 168, 255, 0.18)", phase);
  }
}

// =========================================================================
// Fallback Tabletop Background (for PCs without a webcam)
// =========================================================================
function drawFallbackTable() {
  const w = fallbackCanvas.width;
  const h = fallbackCanvas.height;
  const g = fallbackCanvas.getContext("2d");
  const grad = g.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, "#1c2128");
  grad.addColorStop(0.28, "#2a2f36");
  grad.addColorStop(1, "#373c42");
  g.fillStyle = grad;
  g.fillRect(0, 0, w, h);

  // Subtle countertop perspective grid lines
  g.strokeStyle = "rgba(255, 255, 255, 0.05)";
  g.lineWidth = 1;
  for (let gx = -16; gx <= 16; gx += 4) {
    const p0 = tableToScreen(gx, -18, 0);
    const p1 = tableToScreen(gx, 6, 0);
    g.beginPath();
    g.moveTo(p0.x, p0.y);
    g.lineTo(p1.x, p1.y);
    g.stroke();
  }
  for (let gz = -18; gz <= 6; gz += 4) {
    const p0 = tableToScreen(-16, gz, 0);
    const p1 = tableToScreen(16, gz, 0);
    g.beginPath();
    g.moveTo(p0.x, p0.y);
    g.lineTo(p1.x, p1.y);
    g.stroke();
  }
}

// =========================================================================
// Optional On-Device MediaPipe JS Hand Tracking (Air Draw + Hand RC)
// =========================================================================
let handLandmarker = null;
let handLoading = false;
let lastHandVideoTime = -1;
const fxFilter = new OneEuro(1.6, 0.025);
const fyFilter = new OneEuro(1.6, 0.025);
let handState = { found: false, mode: "none", steer: 0, label: "No hand" };

async function toggleHandTracking(forceVal) {
  const next = typeof forceVal === "boolean" ? forceVal : !state.handOn;
  state.handOn = next;
  syncToggleButtons();
  if (!next) {
    state.handStatus = "Off";
    handState.found = false;
    return;
  }
  if (!state.camActive) {
    state.handOn = false;
    state.handStatus = "Needs camera";
    syncToggleButtons();
    return;
  }
  if (handLandmarker || handLoading) return;
  handLoading = true;
  state.handStatus = "Loading AI...";
  try {
    const vision = await import("https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18");
    const fileset = await vision.FilesetResolver.forVisionTasks(
      "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/wasm"
    );
    handLandmarker = await vision.HandLandmarker.createFromOptions(fileset, {
      baseOptions: {
        modelAssetPath:
          "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
        delegate: "GPU",
      },
      runningMode: "VIDEO",
      numHands: 1,
      minHandDetectionConfidence: 0.5,
      minTrackingConfidence: 0.5,
    });
    state.handStatus = "Active";
  } catch (err) {
    console.warn("HandLandmarker load failed:", err);
    state.handOn = false;
    state.handStatus = "Unavailable";
  } finally {
    handLoading = false;
    syncToggleButtons();
  }
}

function isFingerUp(lm, mcp, pip, tip) {
  const w = lm[0];
  const dTip = Math.hypot(lm[tip].x - w.x, lm[tip].y - w.y);
  const dPip = Math.hypot(lm[pip].x - w.x, lm[pip].y - w.y);
  const seg =
    Math.hypot(lm[mcp].x - lm[pip].x, lm[mcp].y - lm[pip].y) +
    Math.hypot(lm[pip].x - lm[tip].x, lm[pip].y - lm[tip].y);
  const span = Math.hypot(lm[mcp].x - lm[tip].x, lm[mcp].y - lm[tip].y);
  return dTip > dPip * 1.05 && span > 0.78 * seg;
}

let lastHandRunMs = 0;
function processHandTracking(nowMs) {
  if (!state.handOn || !handLandmarker || !state.camActive || videoEl.readyState < 2) return;
  if (nowMs - lastHandRunMs < 30 || videoEl.currentTime === lastHandVideoTime) return;
  lastHandRunMs = nowMs;
  lastHandVideoTime = videoEl.currentTime;

  const out = handLandmarker.detectForVideo(videoEl, nowMs);
  if (!out.landmarks || out.landmarks.length === 0) {
    handState = { found: false, mode: "none", steer: 0, label: "No hand" };
    if (sketch.drawing && state.mode === "draw") finishStroke();
    return;
  }

  const lm = out.landmarks[0];
  const mirror = state.camFacing === "user";
  const tipXNorm = mirror ? 1 - lm[8].x : lm[8].x;
  const tipYNorm = lm[8].y;
  const tSec = nowMs / 1000;
  const sx = fxFilter.filter(tipXNorm * window.innerWidth, tSec);
  const sy = fyFilter.filter(tipYNorm * window.innerHeight, tSec);

  const idx = isFingerUp(lm, 5, 6, 8);
  const mid = isFingerUp(lm, 9, 10, 12);
  const rng = isFingerUp(lm, 13, 14, 16);
  const pnk = isFingerUp(lm, 17, 18, 20);
  const nUp = [idx, mid, rng, pnk].filter(Boolean).length;

  // Air Drawing mode: index finger extended draws!
  if (state.mode === "draw") {
    sketch.cursor = { x: sx, y: sy };
    const pointing = idx && !mid && !rng && !pnk;
    sketch.cursorActive = pointing;
    if (tSec < sketch.cooldownUntil) return;
    if (pointing) {
      if (!sketch.drawing) {
        sketch.drawing = true;
        sketch.current = [{ x: sx, y: sy }];
      } else {
        const last = sketch.current[sketch.current.length - 1];
        if (Math.hypot(sx - last.x, sy - last.y) >= 3) {
          sketch.current.push({ x: sx, y: sy });
        }
        // Auto-snap circle loop closure or brief 0.42s pause
        if (sketch.wheels.length < 2 && sketch.current.length >= 12) {
          const tight = detectCircleStroke(sketch.current, true);
          if (tight && wheelNonOverlapping(tight)) {
            finishStroke();
            return;
          }
          if (!sketch.stillAnchor || Math.hypot(sx - sketch.stillAnchor.x, sy - sketch.stillAnchor.y) > 10) {
            sketch.stillAnchor = { x: sx, y: sy };
            sketch.stillSince = tSec;
          } else if (tSec - sketch.stillSince >= 0.42) {
            finishStroke();
          }
        }
      }
    } else if (sketch.drawing) {
      finishStroke();
    }
    return;
  }

  // Hand Gesture Remote Control while driving
  const palmX = (lm[0].x + lm[5].x + lm[9].x + lm[13].x + lm[17].x) / 5;
  const pxDisplay = mirror ? 1 - palmX : palmX;
  const dxTilt = (mirror ? -1 : 1) * (lm[9].x - lm[0].x);
  const dyTilt = Math.max(0.05, lm[0].y - lm[9].y);
  const steer = Math.max(-1, Math.min(1, 0.6 * (-dxTilt / (dyTilt * 0.55)) + 0.4 * ((0.5 - pxDisplay) / 0.28)));

  if (nUp === 0) handState = { found: true, mode: "stop", steer: 0, label: "Fist: Brake" };
  else if (idx && mid && !rng && !pnk) handState = { found: true, mode: "reverse", steer, label: "2-Finger: Reverse" };
  else if (nUp >= 3) handState = { found: true, mode: "drive", steer: Math.abs(steer) < 0.16 ? 0 : steer, label: "Palm: Drive & Steer" };
  else handState = { found: true, mode: "neutral", steer: 0, label: "Hand idle" };
}

// =========================================================================
// Floor Spot Anchor Tracker (Pins the 3D truck to the chosen real-world spot
// so subtle phone panning shifts the camera opposite to the floor motion!)
// =========================================================================
const anchorCanvas = document.createElement("canvas");
anchorCanvas.width = 160;
anchorCanvas.height = 90;
const anchorCtx = anchorCanvas.getContext("2d", { willReadFrequently: true });

const spotAnchor = {
  template: null,
  patchSize: 18,
  tx: 80,
  ty: 45,
  grayBuf: new Uint8Array(160 * 90),
  pinScreen: null,
  pulseAt: 0,

  captureGray() {
    if (!state.camActive || videoEl.videoWidth === 0) return false;
    anchorCtx.save();
    if (state.camFacing === "user") {
      anchorCtx.translate(160, 0);
      anchorCtx.scale(-1, 1);
    }
    anchorCtx.drawImage(videoEl, 0, 0, 160, 90);
    anchorCtx.restore();
    const d = anchorCtx.getImageData(0, 0, 160, 90).data;
    const g = this.grayBuf;
    for (let i = 0, p = 0; i < d.length; i += 4, p++) {
      g[p] = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
    }
    return true;
  },

  pinAt(screenX, screenY) {
    camAnchorOffset.set(0, 0, 0);
    camAnchorSmooth.set(0, 0, 0);
    this.pinScreen = { x: screenX, y: screenY };
    this.pulseAt = performance.now();
    if (!state.anchorOn || !this.captureGray()) {
      this.template = null;
      return;
    }
    const cx = Math.max(12, Math.min(148, Math.round((screenX / Math.max(window.innerWidth, 1)) * 160)));
    const cy = Math.max(12, Math.min(78, Math.round((screenY / Math.max(window.innerHeight, 1)) * 90)));
    this.tx = cx;
    this.ty = cy;
    const half = this.patchSize >> 1;
    const tmpl = new Uint8Array(this.patchSize * this.patchSize);
    let idx = 0;
    for (let y = -half; y < half; y++) {
      for (let x = -half; x < half; x++) {
        tmpl[idx++] = this.grayBuf[(cy + y) * 160 + (cx + x)];
      }
    }
    this.template = tmpl;
  },

  reset() {
    this.template = null;
    this.pinScreen = null;
    camAnchorOffset.set(0, 0, 0);
    camAnchorSmooth.set(0, 0, 0);
  },

  update() {
    if (!state.anchorOn || !state.camActive || state.mode !== "truck" || !this.template) return;
    if (!this.captureGray()) return;
    const half = this.patchSize >> 1;
    const search = 10;
    let bestErr = Infinity;
    let bestX = this.tx;
    let bestY = this.ty;
    const g = this.grayBuf;
    const tmpl = this.template;

    for (let dy = -search; dy <= search; dy += 2) {
      const cy = this.ty + dy;
      if (cy - half < 0 || cy + half >= 90) continue;
      for (let dx = -search; dx <= search; dx += 2) {
        const cx = this.tx + dx;
        if (cx - half < 0 || cx + half >= 160) continue;
        let err = 0;
        for (let py = 0; py < this.patchSize; py += 2) {
          const row = (cy - half + py) * 160 + (cx - half);
          const tRow = py * this.patchSize;
          for (let px = 0; px < this.patchSize; px += 2) {
            err += Math.abs(g[row + px] - tmpl[tRow + px]);
          }
        }
        if (err < bestErr) {
          bestErr = err;
          bestX = cx;
          bestY = cy;
        }
      }
    }

    const avgErr = bestErr / 81;
    // Measure template contrast so blank white tiles never cause random drift
    let tMean = 0;
    for (let i = 0; i < tmpl.length; i++) tMean += tmpl[i];
    tMean /= tmpl.length;
    let tVar = 0;
    for (let i = 0; i < tmpl.length; i++) tVar += (tmpl[i] - tMean) ** 2;
    const tStd = Math.sqrt(tVar / tmpl.length);

    if (avgErr < 22 && tStd > 9) {
      this.lostFrames = 0;
      const conf = Math.max(0.35, Math.min(1, 1 - avgErr / 26));
      state.trackConfidence = conf;
      state.trackStatus = conf > 0.6 ? "locked" : "degraded";
      const mdx = bestX - this.tx;
      const mdy = bestY - this.ty;
      // Deadzone eliminates micro-jitter while preserving smooth camera stabilization
      if (Math.abs(mdx) >= 2 || Math.abs(mdy) >= 2) {
        const span = getVisibleFloorSpan(-2.0);
        camAnchorOffset.x = Math.max(-6.5, Math.min(6.5, camAnchorOffset.x - (mdx / 160) * span * 0.72));
        camAnchorOffset.z = Math.max(-5.5, Math.min(5.5, camAnchorOffset.z - (mdy / 90) * span * 0.52));
      }
      this.tx = bestX;
      this.ty = bestY;
      // Slowly refresh template so gentle lighting changes stay locked across doorways
      let idx = 0;
      for (let y = -half; y < half; y++) {
        for (let x = -half; x < half; x++) {
          tmpl[idx] = (tmpl[idx] * 7 + g[(bestY + y) * 160 + (bestX + x)]) >> 3;
          idx++;
        }
      }
    } else {
      // Tracking confidence dropped (fast pan / doorway / blank floor):
      // Preserve reliable car transform smoothly, pause excessive runaway speed, and auto re-seed when settled!
      this.lostFrames = (this.lostFrames || 0) + 1;
      state.trackConfidence = Math.max(0, state.trackConfidence - 0.14);
      state.trackStatus = this.lostFrames > 6 ? "lost" : "degraded";
      camAnchorOffset.multiplyScalar(0.96);
      if (this.lostFrames > 18) {
        const sp = tableToScreen(truck.x, truck.z, 0);
        this.pinAt(sp.x, sp.y);
        this.lostFrames = 0;
      }
    }
  },
};

// =========================================================================
// Direct Touchscreen / Mouse Drawing + Tap-to-Pin Spot Selection
// =========================================================================
let activePointerId = null;
drawCanvas.addEventListener("pointerdown", (ev) => {
  if (state.spotPickMode && (state.mode === "truck" || state.mode === "transform")) {
    const pt = screenToTable(ev.clientX, ev.clientY);
    truck.x = pt.x;
    truck.z = pt.z;
    truck.speed = 0;
    truck.targetSpeed = 0;
    state.cruiseOn = false;
    spotAnchor.pinAt(ev.clientX, ev.clientY);
    obstacle.reset();
    if (state.camActive) obstacle.calibrate();
    state.spotPickMode = false;
    document.body.classList.remove("spot-pick-mode");
    syncTruckMesh(1, 1);
    updateHUD();
    return;
  }
  if (state.mode !== "draw") return;
  activePointerId = ev.pointerId;
  drawCanvas.setPointerCapture(ev.pointerId);
  sketch.drawing = true;
  sketch.cursor = { x: ev.clientX, y: ev.clientY };
  sketch.cursorActive = true;
  sketch.current = [{ x: ev.clientX, y: ev.clientY }];
});
drawCanvas.addEventListener("pointermove", (ev) => {
  if (activePointerId !== ev.pointerId || !sketch.drawing) return;
  const last = sketch.current[sketch.current.length - 1];
  sketch.cursor = { x: ev.clientX, y: ev.clientY };
  if (Math.hypot(ev.clientX - last.x, ev.clientY - last.y) >= 3) {
    sketch.current.push({ x: ev.clientX, y: ev.clientY });
  }
});
function endPointer(ev) {
  if (activePointerId !== ev.pointerId) return;
  activePointerId = null;
  sketch.cursorActive = false;
  if (sketch.drawing) finishStroke();
}
drawCanvas.addEventListener("pointerup", endPointer);
drawCanvas.addEventListener("pointercancel", endPointer);

// =========================================================================
// Camera Startup & Switching (with universal fallback & clear error reasons)
// =========================================================================
function showCameraReason(msg) {
  state.coachAutoHideAt = performance.now() + 6500;
  if (coachText) coachText.textContent = msg;
  if (coachBar) coachBar.className = "warn";
}

async function startCamera(facing = "environment") {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    startDemoMode();
    showCameraReason(
      window.isSecureContext
        ? "Camera API unavailable on this browser"
        : "Camera blocked on HTTP — use HTTPS link"
    );
    return;
  }
  if (state.camStream) {
    state.camStream.getTracks().forEach((t) => t.stop());
    state.camStream = null;
  }
  state.camFacing = facing;
  try {
    let stream = null;
    const attempts = [
      { video: { facingMode: { exact: facing }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 60, min: 24 } }, audio: false },
      { video: { facingMode: { ideal: facing }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false },
      { video: { facingMode: facing }, audio: false },
      { video: true, audio: false },
    ];
    let lastErr = null;
    for (const constraints of attempts) {
      try {
        stream = await navigator.mediaDevices.getUserMedia(constraints);
        break;
      } catch (e) {
        lastErr = e;
        if (e?.name === "NotAllowedError" || e?.name === "PermissionDeniedError") throw e;
      }
    }
    if (!stream) throw lastErr || new Error("No camera stream");

    state.camStream = stream;
    videoEl.muted = true;
    videoEl.setAttribute("playsinline", "");
    videoEl.srcObject = stream;
    videoEl.classList.toggle("mirrored", facing === "user");
    try { await videoEl.play(); } catch (_playErr) {}
    state.camActive = true;
    fallbackCanvas.style.display = "none";
    videoEl.style.display = "block";
    const s = stream.getVideoTracks()[0]?.getSettings?.() || {};
    state.camLabel = s.width && s.height ? `${s.width}x${s.height}` : "Live";
    startGate.classList.add("hidden");
    document.getElementById("btnBackCam").classList.toggle("primary", facing === "environment");
    document.getElementById("btnFrontCam").classList.toggle("primary", facing === "user");
    updateHUD();
  } catch (err) {
    console.warn("Camera start failed:", err);
    startDemoMode();
    const name = err?.name || "";
    if (name === "NotAllowedError" || name === "PermissionDeniedError") {
      showCameraReason("Camera permission denied — allow in browser");
    } else if (name === "NotReadableError" || name === "TrackStartError") {
      showCameraReason("Camera busy in another app");
    } else if (name === "NotFoundError" || name === "DevicesNotFoundError") {
      showCameraReason("No camera detected");
    } else {
      showCameraReason("Camera unavailable — Demo mode");
    }
  }
}

function startDemoMode() {
  state.camActive = false;
  state.camLabel = "Demo table";
  videoEl.style.display = "none";
  fallbackCanvas.style.display = "block";
  drawFallbackTable();
  startGate.classList.add("hidden");
  updateHUD();
}

// =========================================================================
// Resize Handler
// =========================================================================
function resizeAll() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  updateCameraProjection();
  renderer.setSize(w, h, false);
  for (const c of [fallbackCanvas, roadCanvas, drawCanvas]) {
    c.width = w;
    c.height = h;
  }
  if (state.mode === "truck" || state.mode === "transform") {
    truck.scale = getIdealTruckScale();
    syncTruckMesh(1, 1);
  }
  if (!state.camActive) drawFallbackTable();
  updateHUD();
}
window.addEventListener("resize", resizeAll);
window.addEventListener("orientationchange", () => setTimeout(resizeAll, 120));
if (window.screen?.orientation?.addEventListener) {
  window.screen.orientation.addEventListener("change", () => setTimeout(resizeAll, 120));
}
resizeAll();

// =========================================================================
// Driving Control Logic (Realistic Arcade-Sim Physics + Drift + Spot Lock)
// =========================================================================
function updateDriving(dt) {
  const k = state.driveKeys;

  if (state.mode === "transform") {
    state.transformT += dt;
    const t = Math.min(1, Math.max(0, (state.transformT - 0.35) / 0.85));
    const ease = 1 - (1 - t) ** 3;
    syncTruckMesh(ease, 0.45 + 0.55 * ease);
    if (state.transformT >= 1.25) {
      state.mode = "truck";
      sketch.clear();
      syncTruckMesh(1, 1);
      const sp = tableToScreen(truck.x, truck.z, 0);
      spotAnchor.pinAt(sp.x, sp.y);
      truck.drive();
      updateHUD();
    }
    return;
  }

  if (state.mode !== "truck") return;

  let coasting = false;
  let handbrake = false;

  // Smart Auto-Bypass maneuver
  if (state.evadeTimer > 0) {
    state.evadeTimer = Math.max(0, state.evadeTimer - dt);
    const sgn = state.evadeSide === "right" ? 1 : -1;
    if (state.evadeTimer > 1.0) {
      truck.steerTarget = 0.65 * sgn;
      truck.reverse();
    } else if (state.evadeTimer > 0.25) {
      truck.steerTarget = -0.55 * sgn;
      truck.drive();
    } else {
      truck.steerTarget = 0.2 * sgn;
      truck.drive();
    }
    if (state.evadeTimer === 0) {
      truck.steerTarget = 0;
      truck.stop();
    }
  } else if (k.brake) {
    state.cruiseOn = false;
    state.autoDriveOrigin = null;
    handbrake = true;
    // Allow steering during brake at speed to trigger controlled handbrake DRIFT!
    truck.steerTarget = (k.left ? 1 : 0) - (k.right ? 1 : 0);
    truck.stop();
  } else if (k.drive || k.boost || k.reverse || k.left || k.right) {
    state.autoDriveOrigin = null;
    truck.steerTarget = (k.left ? 1 : 0) - (k.right ? 1 : 0);
    if (k.drive || k.boost) {
      // ALWAYS respond immediately to FWD and BOOST — never freeze the player's car!
      truck.drive(k.boost);
    } else if (k.reverse) {
      state.cruiseOn = false;
      truck.reverse();
    } else if (state.cruiseOn) {
      truck.drive();
    } else {
      coasting = true;
    }
  } else if (state.cruiseOn) {
    truck.steerTarget = 0;
    truck.drive();
  } else if (state.handOn && handState.found) {
    state.autoDriveOrigin = null;
    if (handState.mode === "stop") {
      handbrake = true;
      truck.steerTarget = 0;
      truck.stop();
    } else if (handState.mode === "drive") {
      truck.steerTarget = handState.steer;
      truck.drive();
    } else if (handState.mode === "reverse") {
      truck.steerTarget = handState.steer;
      truck.reverse();
    } else {
      coasting = true;
    }
  } else {
    // Initial spawn roll stops smoothly after driving into view; afterwards coast naturally!
    if (state.autoDriveOrigin) {
      if (Math.hypot(truck.x - state.autoDriveOrigin.x, truck.z - state.autoDriveOrigin.z) > 6.5) {
        truck.stop();
        state.autoDriveOrigin = null;
      }
    } else {
      truck.steerTarget = 0;
      coasting = true;
    }
  }

  truck.step(dt, coasting, handbrake);
  syncTruckMesh(1, 1);
}

// =========================================================================
// HUD Sync
// =========================================================================
function syncToggleButtons() {
  const setT = (id, on) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.classList.toggle("toggled", on);
    el.textContent = on ? "On" : "Off";
  };
  setT("togAnchor", state.anchorOn);
  setT("togRoad", state.roadOn);
  setT("togObstacle", state.obsOn);
  setT("togVoice", state.voiceOn);
  setT("togHand", state.handOn);
  document.getElementById("btnSpotPin").classList.toggle("toggled", state.spotPickMode);
  document.getElementById("btnRoadQuick").classList.toggle("toggled", state.roadOn);
  document.getElementById("btnHandQuick").classList.toggle("toggled", state.handOn);
  document.getElementById("btnCruise").classList.toggle("toggled", state.cruiseOn);
  document.getElementById("stHand").textContent = state.handStatus;
}

function updateHUD() {
  const isTruck = state.mode === "truck" || state.mode === "transform";
  drawDock.classList.toggle("hidden", isTruck);
  rcHud.classList.toggle("active", isTruck);
  document.getElementById("btnSpotPin").style.display = isTruck ? "inline-flex" : "none";
  gearLabel.textContent = `SPD ${state.speedLevel}/4`;

  const wc = sketch.wheels.length;
  document.getElementById("sp1").className = "step-pill " + (wc >= 1 ? "done" : "now");
  document.getElementById("sp2").className = "step-pill " + (wc >= 2 ? "done" : wc === 1 ? "now" : "");
  document.getElementById("sp3").className = "step-pill " + (wc >= 2 ? "now" : "");

  const unitEl = document.querySelector(".speed-unit");
  if (unitEl) unitEl.textContent = isTruck ? "KM/H" : "WHEELS";
  if (isTruck) {
    const kmh = Math.round(Math.abs(truck.speed) * 5.2);
    speedBox.textContent = (truck.speed < -0.2 ? "-" : "") + kmh;
    const nowMs = performance.now();
    if (state.spotPickMode) {
      statusDot.className = "brand-dot";
      coachBar.className = "";
      btnSmartEvade.classList.remove("show");
      coachText.textContent = "Tap floor to pin";
    } else if (truck.isRolledOver) {
      statusDot.className = "brand-dot warn";
      coachBar.className = "warn";
      coachText.textContent = "Rolled over!";
      btnSmartEvade.textContent = "Flip Car";
      btnSmartEvade.classList.add("show");
    } else if (state.anchorOn && state.camActive && state.trackStatus === "lost") {
      statusDot.className = "brand-dot warn";
      coachBar.className = "warn";
      btnSmartEvade.classList.remove("show");
      coachText.textContent = "Steady phone — re-locking";
    } else if (state.obsOn && obstacle.blocked && nowMs < state.obsToastUntil) {
      statusDot.className = "brand-dot warn";
      coachBar.className = "warn";
      coachText.textContent = obstacle.advice;
      btnSmartEvade.textContent = "Bypass";
      btnSmartEvade.classList.add("show");
    } else if (truck.isDrifting) {
      statusDot.className = "brand-dot warn";
      coachBar.className = "";
      btnSmartEvade.classList.remove("show");
      coachText.textContent = "DRIFT";
    } else if (state.handOn && handState.found) {
      statusDot.className = "brand-dot";
      coachBar.className = "";
      btnSmartEvade.classList.remove("show");
      coachText.textContent = handState.label;
    } else {
      statusDot.className = "brand-dot";
      btnSmartEvade.classList.remove("show");
      coachText.textContent = "Ready to race";
      coachBar.className = nowMs > state.coachAutoHideAt ? "auto-hidden" : "";
    }
  } else {
    statusDot.className = "brand-dot";
    speedBox.textContent = `${wc}/2`;
    coachBar.className = "";
    btnSmartEvade.classList.remove("show");
    if (wc === 0) coachText.textContent = "Draw Wheel 1";
    else if (wc === 1) coachText.textContent = "Draw Wheel 2";
    else coachText.textContent = "Draw car body";
  }

  const sizeLbl = document.getElementById("sizeLabel");
  if (sizeLbl) sizeLbl.textContent = Math.abs(state.sizeMul - 1) < 0.04 ? "Auto" : `${Math.round(state.sizeMul * 100)}%`;
  const sb = document.getElementById("scoreBox");
  if (sb) sb.textContent = String(state.score);
  const ss = document.getElementById("stScore");
  if (ss) ss.textContent = `${state.score} / ${state.bestScore}`;
  document.getElementById("stCam").textContent = state.camLabel;
  syncToggleButtons();
}

// =========================================================================
// Wire UI Controls
// =========================================================================
document.getElementById("btnStartCam").addEventListener("click", () => { try { soundEngine.unlock(); } catch (_e) {} startCamera("environment"); });
document.getElementById("btnStartDemo").addEventListener("click", () => { try { soundEngine.unlock(); } catch (_e) {} startDemoMode(); });
document.getElementById("btnAudio").addEventListener("click", () => {
  soundEngine.unlock();
  state.soundOn = !state.soundOn;
  const on = state.soundOn;
  document.getElementById("btnAudio").classList.toggle("toggled", on);
  document.getElementById("icSoundOn").style.display = on ? "block" : "none";
  document.getElementById("icSoundOff").style.display = on ? "none" : "block";
});
document.getElementById("btnLights").addEventListener("click", () => {
  setLightsEnabled(!state.lightsOn);
});
const btnHorn = document.getElementById("btnHorn");
if (btnHorn) {
  const honkOn = (e) => { e.preventDefault(); btnHorn.classList.add("held"); soundEngine.setHorn(true); if (navigator.vibrate) try { navigator.vibrate(15); } catch (_e) {} };
  const honkOff = () => { btnHorn.classList.remove("held"); soundEngine.setHorn(false); };
  btnHorn.addEventListener("pointerdown", honkOn);
  btnHorn.addEventListener("pointerup", honkOff);
  btnHorn.addEventListener("pointercancel", honkOff);
  btnHorn.addEventListener("lostpointercapture", honkOff);
}
document.getElementById("btnBackCam").addEventListener("click", () => startCamera("environment"));
document.getElementById("btnFrontCam").addEventListener("click", () => startCamera("user"));
document.getElementById("btnFlipCam").addEventListener("click", () =>
  startCamera(state.camFacing === "environment" ? "user" : "environment")
);

document.getElementById("btnPaint").addEventListener("click", () =>
  applyTruckPaint(state.paint === "yellow" ? "red" : "yellow")
);
document.getElementById("btnUndo").addEventListener("click", () => { sketch.undo(); updateHUD(); });
document.getElementById("btnClear").addEventListener("click", () => { sketch.clear(); updateHUD(); });
document.getElementById("btnInstantTruck").addEventListener("click", spawnInstantTruck);
document.getElementById("btnNewCar").addEventListener("click", resetToDrawMode);
document.getElementById("btnSpotPin").addEventListener("click", () => {
  state.spotPickMode = !state.spotPickMode;
  document.body.classList.toggle("spot-pick-mode", state.spotPickMode);
  updateHUD();
});
document.getElementById("togAnchor").addEventListener("click", () => {
  state.anchorOn = !state.anchorOn;
  if (!state.anchorOn) spotAnchor.reset();
  else if (state.mode === "truck") {
    const sp = tableToScreen(truck.x, truck.z, 0);
    spotAnchor.pinAt(sp.x, sp.y);
  }
  updateHUD();
});

document.getElementById("btnSizeDown").addEventListener("click", () => {
  state.sizeMul = Math.max(0.55, +(state.sizeMul - 0.15).toFixed(2));
  if (state.mode === "truck" || state.mode === "transform") {
    truck.scale = getIdealTruckScale();
    syncTruckMesh(1, 1);
  }
  updateHUD();
});
document.getElementById("btnSizeUp").addEventListener("click", () => {
  state.sizeMul = Math.min(1.65, +(state.sizeMul + 0.15).toFixed(2));
  if (state.mode === "truck" || state.mode === "transform") {
    truck.scale = getIdealTruckScale();
    syncTruckMesh(1, 1);
  }
  updateHUD();
});

document.getElementById("btnSpeedDown").addEventListener("click", () => {
  state.speedLevel = Math.max(1, state.speedLevel - 1);
  if (navigator.vibrate) try { navigator.vibrate(10); } catch (_e) {}
  if (state.cruiseOn || state.driveKeys.drive || state.driveKeys.boost) truck.drive(state.driveKeys.boost);
  else if (state.driveKeys.reverse) truck.reverse();
  updateHUD();
});
document.getElementById("btnSpeedUp").addEventListener("click", () => {
  state.speedLevel = Math.min(4, state.speedLevel + 1);
  if (navigator.vibrate) try { navigator.vibrate(10); } catch (_e) {}
  if (state.cruiseOn || state.driveKeys.drive || state.driveKeys.boost) truck.drive(state.driveKeys.boost);
  else if (state.driveKeys.reverse) truck.reverse();
  updateHUD();
});
document.getElementById("btnCruise").addEventListener("click", () => {
  state.cruiseOn = !state.cruiseOn;
  state.autoDriveOrigin = null;
  if (!state.cruiseOn) truck.stop();
  updateHUD();
});
document.getElementById("btnRoadQuick").addEventListener("click", () => { state.roadOn = !state.roadOn; updateHUD(); });
document.getElementById("btnHandQuick").addEventListener("click", () => toggleHandTracking());
document.getElementById("btnSmartEvade").addEventListener("click", () => {
  if (truck.isRolledOver) {
    truck.recover();
    updateHUD();
    return;
  }
  state.evadeSide = obstacle.side;
  state.evadeTimer = 1.65;
  state.cruiseOn = false;
  state.autoDriveOrigin = null;
});

// Settings Sheet
const setSheet = (open) => {
  sheet.classList.toggle("open", open);
  sheetBackdrop.classList.toggle("open", open);
};
document.getElementById("btnMenu").addEventListener("click", () => setSheet(!sheet.classList.contains("open")));
document.getElementById("btnCloseSheet").addEventListener("click", () => setSheet(false));
sheetBackdrop.addEventListener("click", () => setSheet(false));
document.getElementById("togRoad").addEventListener("click", () => { state.roadOn = !state.roadOn; updateHUD(); });
document.getElementById("togObstacle").addEventListener("click", () => { state.obsOn = !state.obsOn; if (!state.obsOn) obstacle.reset(); updateHUD(); });
document.getElementById("togVoice").addEventListener("click", () => { state.voiceOn = !state.voiceOn; updateHUD(); });
document.getElementById("togHand").addEventListener("click", () => toggleHandTracking());

// Ultra-reliable Multi-Touch Pointer Events for Steering & Right Drive Pod
document.querySelectorAll("[data-drive]").forEach((btn) => {
  const key = btn.dataset.drive;
  const activePointers = new Set();

  const press = (e) => {
    e.preventDefault();
    soundEngine.unlock();
    try { btn.setPointerCapture(e.pointerId); } catch (_err) {}
    activePointers.add(e.pointerId);
    btn.classList.add("held");
    state.driveKeys[key] = true;
    if (navigator.vibrate) try { navigator.vibrate(10); } catch (_e) {}
  };

  const release = (e) => {
    activePointers.delete(e.pointerId);
    if (activePointers.size === 0) {
      btn.classList.remove("held");
      state.driveKeys[key] = false;
    }
  };

  btn.addEventListener("pointerdown", press);
  btn.addEventListener("pointerup", release);
  btn.addEventListener("pointercancel", release);
  btn.addEventListener("lostpointercapture", release);
  btn.addEventListener("contextmenu", (e) => e.preventDefault());
});

// Desktop Keyboard Controls
const KEY_MAP = {
  ArrowUp: "drive",
  ArrowDown: "reverse",
  ArrowLeft: "left",
  ArrowRight: "right",
  b: "brake",
  B: "brake",
  Shift: "boost",
};
window.addEventListener("keydown", (ev) => {
  if (KEY_MAP[ev.key]) {
    ev.preventDefault();
    state.driveKeys[KEY_MAP[ev.key]] = true;
  } else if (ev.key === " " && !ev.repeat) {
    ev.preventDefault();
    spawnInstantTruck();
  } else if ((ev.key === "r" || ev.key === "R") && !ev.repeat) {
    resetToDrawMode();
  } else if ((ev.key === "c" || ev.key === "C") && !ev.repeat) {
    sketch.clear();
    updateHUD();
  } else if ((ev.key === "z" || ev.key === "Z") && !ev.repeat) {
    sketch.undo();
    updateHUD();
  } else if ((ev.key === "+" || ev.key === "=") && !ev.repeat) {
    state.speedLevel = Math.min(4, state.speedLevel + 1);
    updateHUD();
  } else if ((ev.key === "h" || ev.key === "H") && !ev.repeat) {
    soundEngine.setHorn(true);
  } else if ((ev.key === "l" || ev.key === "L") && !ev.repeat) {
    setLightsEnabled(!state.lightsOn);
  } else if ((ev.key === "f" || ev.key === "F") && !ev.repeat) {
    truck.recover();
    updateHUD();
  } else if ((ev.key === "-") && !ev.repeat) {
    state.speedLevel = Math.max(1, state.speedLevel - 1);
    updateHUD();
  }
});
window.addEventListener("keyup", (ev) => {
  if (KEY_MAP[ev.key]) state.driveKeys[KEY_MAP[ev.key]] = false;
  if (ev.key === "h" || ev.key === "H") soundEngine.setHorn(false);
});

// =========================================================================
// Native 120 Hz Render & Physics Loop (Automatically runs at 60/90/120/144 Hz!)
// =========================================================================
let hudTick = 0;
function loop(nowMs) {
  requestAnimationFrame(loop);

  const rawDt = Math.max(0.001, (nowMs - state.lastFrameTime) / 1000);
  state.lastFrameTime = nowMs;
  const dt = Math.min(rawDt, 0.033);
  state.fpsSmooth = state.fpsSmooth * 0.92 + (1 / rawDt) * 0.08;

  // Async throttled hand tracking (~30 Hz) so 3D rendering stays locked up to 120 Hz
  processHandTracking(nowMs);

  // Track selected floor spot so subtle phone panning keeps the 3D truck pinned in place
  spotAnchor.update();
  applyCameraTransform();

  // Real-time tabletop obstacle scan (~10 Hz)
  if (nowMs - state.obsTickTime >= 95) {
    state.obsTickTime = nowMs;
    obstacle.update();
  }

  updateDriving(dt);
  coins.update(dt, nowMs / 1000);
  if (state.shakeAmt > 0.01) state.shakeAmt = Math.max(0, state.shakeAmt - dt * 3.8);
  soundEngine.updateEngine(truck.speed, truck.slipIntensity || 0, state.driveKeys.boost, state.mode === "truck");
  skidMarks.update(dt);
  updateDust(dt);
  renderRoadOverlay(nowMs / 1000);
  renderSketchOverlay(dt, nowMs / 1000);
  renderer.render(scene, camera);

  // Update lightweight DOM telemetry at ~6 Hz
  if (nowMs - hudTick >= 160) {
    hudTick = nowMs;
    const hz = Math.round(state.fpsSmooth);
    hzBox.textContent = `${hz} HZ`;
    document.getElementById("stFps").textContent = `${hz} Hz`;
    if (state.mode === "truck") updateHUD();
  }
}

updateHUD();
requestAnimationFrame(loop);
