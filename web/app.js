/**
 * TURBOMORPH (turbo-ar-v8) — AR Finger-Draw to 3D Open-World Racing
 *
 * Modules:
 *   - world_system.js : Persistent world coordinates, smooth third-person follow camera,
 *                       dynamic 3D segmented road, confidence-gated spatial floor anchor.
 *   - vehicles.js     : 5-vehicle 3D garage (Monster Truck GLB, GT Coupe, Jeep 4x4,
 *                       Cyber Truck, Rally Buggy) + 8 metallic paint finishes.
 */
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import {
  FollowCameraController,
  DynamicWorldRoad,
  SpatialAnchorTracker,
} from "./world_system.js";
import {
  VEHICLE_CATALOG,
  VEHICLE_COLORS,
  VEHICLE_PHYSICS,
  buildProceduralVehicle,
  wrapMonsterTruckGLB,
} from "./vehicles.js";
import { SkidMarkPool, WorldPropsManager } from "./world_props.js";

// =========================================================================
// Safe DOM Helper & Core References
// =========================================================================
const $ = (id) => document.getElementById(id);

const videoEl = $("camVideo");
const fallbackCanvas = $("fallbackTable");
const glCanvas = $("glCanvas");
const drawCanvas = $("drawCanvas");
const dctx = drawCanvas.getContext("2d");

const startGate = $("startGate");
const speedBox = $("speedBox");
const arcFill = $("arcFill");
const arcClipRect = $("arcClipRect");
const coachBar = $("coachBar");
const coachText = $("coachText");
const btnSmartEvade = $("btnSmartEvade");
const drawDock = $("drawDock");
const rcHud = $("rcHud");
const gearLabel = $("gearLabel");
const sheet = $("sheet");
const sheetBackdrop = $("sheetBackdrop");
const garageSheet = $("garageSheet");
const garageBackdrop = $("garageBackdrop");
const vehicleGrid = $("vehicleGrid");
const colorGrid = $("colorGrid");

// Offscreen canvas for optional tabletop obstacle scan (~10 Hz)
const obsCanvas = document.createElement("canvas");
obsCanvas.width = 320;
obsCanvas.height = 180;
const obsCtx = obsCanvas.getContext("2d", { willReadFrequently: true });

// =========================================================================
// Persistent Garage Preferences
// =========================================================================
const savedVeh = localStorage.getItem("turbo_vehicle_id");
const savedCol = localStorage.getItem("turbo_color_hex");
const validVehIds = new Set(VEHICLE_CATALOG.map((v) => v.id));
const validColorHex = new Set(VEHICLE_COLORS.map((c) => c.hex));

// =========================================================================
// App State
// =========================================================================
const state = {
  camActive: false,
  camFacing: "environment",
  camStream: null,
  camLabel: "Demo table",
  mode: "draw", // "draw" | "transform" | "truck"
  vehicleId: validVehIds.has(savedVeh) ? savedVeh : "gt_sports",
  colorHex: validColorHex.has(savedCol) ? savedCol : "#22c55e",
  roadOn: false,          // Pure real-life AR floor by default (toggleable optional guide)
  propsOn: false,         // Optional ramps/boost pads/cones (off by default for clean floor AR)
  obsOn: false,
  handOn: false,
  handStatus: "Off",
  cruiseOn: false,
  speedLevel: 2, // 1..4
  sizeMul: 1.0,  // user fine-tune multiplier (0.55..1.65)
  anchorOn: true,
  spotPickMode: false,
  coachAutoHideAt: 0,
  obsToastUntil: 0,
  obsCooldownUntil: 0,
  soundOn: true,
  lightsOn: true,
  score: 0,
  bestScore: Number(localStorage.getItem("turbo_best_score") || 0),
  lastCrashAt: 0,
  boostPadTimer: 0,
  lastSkidDist: 0,
  fpsSmooth: 60,
  lastFrameTime: performance.now(),
  obsTickTime: 0,
  evadeTimer: 0,
  evadeSide: "right",
  wasBlocked: false,
  transformT: 0,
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

const GEAR_MULT = { 1: 0.62, 2: 1.0, 3: 1.48, 4: 2.05 };
let activePhysics = VEHICLE_PHYSICS.gt_sports;

// PWA Service Worker registration (auto-checks for new deploys & refreshes stale caches)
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
// Three.js Scene, Lighting, Dynamic World Road & Follow Camera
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
const camera = new THREE.PerspectiveCamera(46, window.innerWidth / Math.max(window.innerHeight, 1), 0.5, 280);

const followCam = new FollowCameraController(camera);
const worldRoad = new DynamicWorldRoad(scene);
const spatialAnchor = new SpatialAnchorTracker();
const skidMarks = new SkidMarkPool(scene, 220);
const worldProps = new WorldPropsManager(scene);

// Studio lighting matching indoor countertop daylight; keyLight follows vehicle in world space
const hemi = new THREE.HemisphereLight(0xf6f8fb, 0x5c5b58, 1.08);
scene.add(hemi);

const keyLight = new THREE.DirectionalLight(0xfff4e4, 2.25);
keyLight.position.set(-12, 24, 14);
keyLight.castShadow = true;
const shSize = isMobileGPU ? 512 : 1024;
keyLight.shadow.mapSize.set(shSize, shSize);
keyLight.shadow.camera.near = 2;
keyLight.shadow.camera.far = 85;
const sd = 22;
keyLight.shadow.camera.left = -sd;
keyLight.shadow.camera.right = sd;
keyLight.shadow.camera.top = sd;
keyLight.shadow.camera.bottom = -sd;
keyLight.shadow.bias = -0.0005;
scene.add(keyLight);
scene.add(keyLight.target);

const fillLight = new THREE.DirectionalLight(0xbad4f5, 0.78);
fillLight.position.set(14, 10, -10);
scene.add(fillLight);

// Shadow-receiving ground plane that rides invisibly beneath the vehicle in world space
const shadowPlane = new THREE.Mesh(
  new THREE.PlaneGeometry(140, 140),
  new THREE.ShadowMaterial({ opacity: 0.34 })
);
shadowPlane.rotation.x = -Math.PI / 2;
shadowPlane.position.y = 0;
shadowPlane.receiveShadow = true;
shadowPlane.visible = false;
scene.add(shadowPlane);

// Soft ambient-occlusion contact shadow blob under chassis (scales softly during jump!)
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

const contactBlobMat = new THREE.MeshBasicMaterial({
  map: makeContactShadowTexture(),
  transparent: true,
  depthWrite: false,
  opacity: 0.85,
});
const contactBlob = new THREE.Mesh(new THREE.PlaneGeometry(4.4, 5.8), contactBlobMat);
contactBlob.rotation.x = -Math.PI / 2;
contactBlob.position.y = 0.016;
contactBlob.visible = false;
scene.add(contactBlob);

// Dust particle pool behind rear wheels
const DUST_COUNT = 38;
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
  d.life = 0.52 + Math.random() * 0.44;
  d.age = 0;
  d.s0 = scale * (0.58 + Math.random() * 0.55);
  d.vx = vx + (Math.random() - 0.5) * 1.1;
  d.vy = 0.6 + Math.random() * 0.9;
  d.vz = vz + (Math.random() - 0.5) * 1.1;
  d.mesh.position.set(x, 0.22 * scale, z);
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

// =========================================================================
// Coordinate Projection Helpers (Screen <-> Y=0 World Plane)
// =========================================================================
const raycaster = new THREE.Raycaster();
const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const tmpVec2 = new THREE.Vector2();
const tmpVec3 = new THREE.Vector3();

function screenToTable(px, py) {
  const w = Math.max(window.innerWidth, 1);
  const h = Math.max(window.innerHeight, 1);
  tmpVec2.set((px / w) * 2 - 1, -(py / h) * 2 + 1);
  raycaster.setFromCamera(tmpVec2, camera);
  const hit = new THREE.Vector3();
  const ok = raycaster.ray.intersectPlane(groundPlane, hit);
  if (!ok) return { x: followCam.targetWorld.x, z: followCam.targetWorld.z };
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

function getVisibleFloorSpan() {
  const left = screenToTable(0, window.innerHeight * 0.58);
  const right = screenToTable(window.innerWidth, window.innerHeight * 0.58);
  const span = Math.abs(right.x - left.x);
  return Math.max(8, span || 16);
}

function getIdealTruckScale() {
  const aspect = window.innerWidth / Math.max(window.innerHeight, 1);
  const span = getVisibleFloorSpan();
  const targetFrac = aspect < 1.0 ? 0.36 : 0.24;
  const base = Math.max(0.55, Math.min(1.18, (span * targetFrac) / 4.7));
  return Math.max(0.45, Math.min(1.65, base * state.sizeMul));
}

// =========================================================================
// 5-Vehicle Garage Manager (Lazy Cache + Instant World-Space Swap)
// =========================================================================
const vehicleCache = new Map();
let activeRig = null;
let truckReady = false;

function getOrBuildRig(id) {
  if (vehicleCache.has(id)) return vehicleCache.get(id);
  if (id === "monster_truck") return null; // loaded asynchronously via GLTFLoader
  const rig = buildProceduralVehicle(id);
  if (rig) {
    rig.root.visible = false;
    scene.add(rig.root);
    vehicleCache.set(id, rig);
  }
  return rig;
}

function setActiveVehicle(id, colorHex = state.colorHex) {
  const targetId = validVehIds.has(id) ? id : "gt_sports";
  state.vehicleId = targetId;
  state.colorHex = validColorHex.has(colorHex) ? colorHex : state.colorHex;
  try {
    localStorage.setItem("turbo_vehicle_id", state.vehicleId);
    localStorage.setItem("turbo_color_hex", state.colorHex);
  } catch (_e) {}

  let rig = getOrBuildRig(targetId);
  if (!rig) {
    // Monster truck still downloading: gracefully show GT Coupe until GLB arrives
    rig = getOrBuildRig("gt_sports");
  }
  if (!rig) return;

  if (activeRig && activeRig !== rig) activeRig.root.visible = false;
  activeRig = rig;
  activePhysics = VEHICLE_PHYSICS[targetId] || VEHICLE_PHYSICS.gt_sports;
  if (truckReady) truck.applyPhysics(activePhysics);
  activeRig.applyColor(state.colorHex);
  activeRig.setLights(state.lightsOn);
  activeRig.root.visible = state.mode === "truck" || state.mode === "transform";
  if (truckReady) syncTruckMesh(1, 1);
  renderGarageSelection();
}

function setVehicleColor(hex) {
  if (!validColorHex.has(hex)) return;
  state.colorHex = hex;
  try { localStorage.setItem("turbo_color_hex", hex); } catch (_e) {}
  if (activeRig) activeRig.applyColor(hex);
  renderGarageSelection();
}

function setLightsEnabled(on) {
  state.lightsOn = on;
  if (activeRig) activeRig.setLights(on);
  const btn = $("btnLights");
  if (btn) btn.classList.toggle("toggled", on);
}

// Immediately mount starting vehicle (instant frame 1!)
setActiveVehicle(state.vehicleId, state.colorHex);

// Background-load articulated GLB Monster Truck so switching to it is seamless
new GLTFLoader().load(
  "./assets/monster_truck.glb",
  (gltf) => {
    const rig = wrapMonsterTruckGLB(gltf.scene);
    rig.root.visible = false;
    scene.add(rig.root);
    vehicleCache.set("monster_truck", rig);
    if (state.vehicleId === "monster_truck") {
      setActiveVehicle("monster_truck", state.colorHex);
    }
  },
  undefined,
  (err) => console.warn("monster_truck.glb load failed:", err)
);

// Build Garage UI cards & 8 color swatches
function buildGarageUI() {
  if (vehicleGrid) {
    vehicleGrid.innerHTML = "";
    for (const v of VEHICLE_CATALOG) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "veh-card";
      btn.dataset.vid = v.id;
      const pInfo = VEHICLE_PHYSICS[v.id];
      btn.innerHTML = `<span class="veh-name">${v.name}</span><span class="veh-desc">${pInfo ? pInfo.label : v.desc}</span>`;
      btn.addEventListener("click", () => {
        setActiveVehicle(v.id, state.colorHex);
        if (navigator.vibrate) try { navigator.vibrate(10); } catch (_e) {}
      });
      vehicleGrid.appendChild(btn);
    }
  }
  if (colorGrid) {
    colorGrid.innerHTML = "";
    for (const c of VEHICLE_COLORS) {
      const sw = document.createElement("button");
      sw.type = "button";
      sw.className = "color-swatch";
      sw.dataset.hex = c.hex;
      sw.title = c.name;
      sw.setAttribute("aria-label", c.name);
      sw.style.background = c.hex;
      sw.addEventListener("click", () => {
        setVehicleColor(c.hex);
        if (navigator.vibrate) try { navigator.vibrate(8); } catch (_e) {}
      });
      colorGrid.appendChild(sw);
    }
  }
  renderGarageSelection();
}

function renderGarageSelection() {
  if (vehicleGrid) {
    vehicleGrid.querySelectorAll(".veh-card").forEach((el) => {
      el.classList.toggle("active", el.dataset.vid === state.vehicleId);
    });
  }
  if (colorGrid) {
    colorGrid.querySelectorAll(".color-swatch").forEach((el) => {
      el.classList.toggle("active", el.dataset.hex === state.colorHex);
    });
  }
}

// =========================================================================
// Procedural Real-Car Web Audio Sound Engine
// =========================================================================
const soundEngine = {
  ctx: null,
  engOsc1: null,
  engOsc2: null,
  engGain: null,
  engFilter: null,
  hornGain: null,
  driftGain: null,
  noiseBuf: null,

  unlock() {
    try {
      if (this.ctx) {
        if (this.ctx.state === "suspended") this.ctx.resume().catch(() => {});
        return;
      }
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      const ctx = new AC();
      this.ctx = ctx;

      const sr = ctx.sampleRate;
      const buf = ctx.createBuffer(1, sr * 1.2, sr);
      const data = buf.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
      this.noiseBuf = buf;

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
    } catch (err) {
      console.warn("Audio unlock skipped:", err);
      this.ctx = null;
    }
  },

  updateEngine(speed, drifting, boosting, active) {
    if (!this.ctx || !this.engGain) return;
    const t = this.ctx.currentTime;
    if (!state.soundOn || !active) {
      this.engGain.gain.setTargetAtTime(0, t, 0.08);
      this.driftGain.gain.setTargetAtTime(0, t, 0.05);
      return;
    }
    const spd = Math.abs(speed);
    const rpmNorm = Math.min(1.6, spd / 12.0 + (boosting ? 0.35 : 0));
    const baseHz = 46 + rpmNorm * 82 + (state.speedLevel - 1) * 8;
    this.engOsc1.frequency.setTargetAtTime(baseHz, t, 0.04);
    this.engOsc2.frequency.setTargetAtTime(baseHz * 2.02, t, 0.04);
    this.engFilter.frequency.setTargetAtTime(170 + rpmNorm * 380, t, 0.05);
    const vol = Math.min(0.095, 0.02 + Math.min(1, spd / 10) * 0.055 + (boosting ? 0.02 : 0));
    this.engGain.gain.setTargetAtTime(vol, t, 0.06);
    this.driftGain.gain.setTargetAtTime(drifting ? 0.045 : 0, t, 0.04);
  },

  setHorn(on) {
    this.unlock();
    if (!this.ctx || !this.hornGain) return;
    this.hornGain.gain.setTargetAtTime(on && state.soundOn ? 0.085 : 0, this.ctx.currentTime, 0.015);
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
    playTone(987.77, t, 0.14, 0.12);
    playTone(1318.51, t + 0.065, 0.24, 0.12);
  },

  playJump() {
    this.unlock();
    if (!this.ctx || !state.soundOn) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(160, t);
    osc.frequency.exponentialRampToValueAtTime(380, t + 0.16);
    g.gain.setValueAtTime(0.14, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.2);
    osc.connect(g);
    g.connect(ctx.destination);
    osc.start(t);
    osc.stop(t + 0.22);
  },

  playBoost() {
    this.unlock();
    if (!this.ctx || !state.soundOn) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(220, t);
    osc.frequency.exponentialRampToValueAtTime(760, t + 0.28);
    g.gain.setValueAtTime(0.11, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.34);
    const flt = ctx.createBiquadFilter();
    flt.type = "lowpass";
    flt.frequency.value = 1800;
    osc.connect(flt);
    flt.connect(g);
    g.connect(ctx.destination);
    osc.start(t);
    osc.stop(t + 0.36);
  },

  playConeHit() {
    this.unlock();
    if (!this.ctx || !state.soundOn) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(310, t);
    osc.frequency.exponentialRampToValueAtTime(115, t + 0.09);
    g.gain.setValueAtTime(0.16, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.11);
    osc.connect(g);
    g.connect(ctx.destination);
    osc.start(t);
    osc.stop(t + 0.12);
  },

  playCrash(light = false) {
    this.unlock();
    if (!this.ctx || !state.soundOn) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const og = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(light ? 115 : 145, t);
    osc.frequency.exponentialRampToValueAtTime(34, t + 0.26);
    og.gain.setValueAtTime(light ? 0.18 : 0.30, t);
    og.gain.exponentialRampToValueAtTime(0.001, t + 0.28);
    osc.connect(og);
    og.connect(ctx.destination);
    osc.start(t);
    osc.stop(t + 0.30);

    if (!light && this.noiseBuf) {
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuf;
      const flt = ctx.createBiquadFilter();
      flt.type = "bandpass";
      flt.frequency.setValueAtTime(750, t);
      flt.Q.value = 1.2;
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.22, t);
      ng.gain.exponentialRampToValueAtTime(0.001, t + 0.24);
      src.connect(flt);
      flt.connect(ng);
      ng.connect(ctx.destination);
      src.start(t);
      src.stop(t + 0.26);
    }
  },
};

function triggerImpact(label = "Impact!", light = false) {
  const nowMs = performance.now();
  if (nowMs - state.lastCrashAt < 650) return;
  state.lastCrashAt = nowMs;
  followCam.shakeAmt = light ? 0.42 : 0.85;
  soundEngine.playCrash(light);
  if (navigator.vibrate) try { navigator.vibrate(light ? 18 : [35, 30, 45]); } catch (_e) {}
  if (!light) {
    const flash = $("crashFlash");
    if (flash) {
      flash.classList.add("active");
      setTimeout(() => flash.classList.remove("active"), 180);
    }
    state.coachAutoHideAt = nowMs + 1400;
    if (coachText) coachText.textContent = label;
    if (coachBar) coachBar.className = "warn";
  }
}

// =========================================================================
// Persistent World-Space Vehicle Physics + Ramp Jump + 4-Corner Suspension
// =========================================================================
class SpringCorner {
  constructor() {
    this.pos = 0;
    this.vel = 0;
    this.k = 64;
    this.c = 7.4;
  }
  step(dt, push) {
    const acc = -this.k * this.pos - this.c * this.vel + push;
    this.vel += acc * dt;
    this.pos += this.vel * dt;
  }
}

const truck = {
  x: 0,
  y: 0,
  vy: 0,
  z: -2,
  heading: 0, // 0 = -Z (forward downrange), +PI/2 = -X (left), -PI/2 = +X (right)
  scale: 1.0,
  speed: 0,
  targetSpeed: 0,
  maxSpeed: 11.4,
  accel: 15.5,
  brake: 19.0,
  steerTarget: 0,
  steerSmooth: 0,
  accelNow: 0,
  rampPitch: 0,
  driftFactor: 0,
  isDrifting: false,
  distance: 0,
  wheelAngles: [0, 0, 0, 0],
  springs: [new SpringCorner(), new SpringCorner(), new SpringCorner(), new SpringCorner()],

  applyPhysics(p) {
    this.maxSpeed = p.maxSpeed;
    this.accel = p.accel;
    this.brake = p.brake;
    for (const s of this.springs) {
      s.k = p.suspensionK;
      s.c = p.suspensionC;
    }
  },

  reset(x, z, heading, scale) {
    this.x = x;
    this.y = 0;
    this.vy = 0;
    this.z = z;
    this.heading = heading;
    this.scale = scale;
    this.speed = 0;
    this.targetSpeed = 0;
    this.steerTarget = 0;
    this.steerSmooth = 0;
    this.accelNow = 0;
    this.rampPitch = 0;
    this.driftFactor = 0;
    this.isDrifting = false;
    this.distance = 0;
    this.wheelAngles = [0, 0, 0, 0];
    this.springs.forEach((s) => { s.pos = 0; s.vel = 0; });
    this.applyPhysics(activePhysics);
  },

  forwardVec() {
    return { x: -Math.sin(this.heading), z: -Math.cos(this.heading) };
  },
  rightVec() {
    return { x: Math.cos(this.heading), z: -Math.sin(this.heading) };
  },
  drive(boost = false) {
    const padBoost = state.boostPadTimer > 0 ? 1.38 : 1.0;
    const mult = (GEAR_MULT[state.speedLevel] || 1) * (boost ? 1.42 : 1.0) * padBoost;
    this.targetSpeed = this.maxSpeed * mult;
  },
  reverse() {
    const mult = Math.max(0.75, Math.min(1.3, (GEAR_MULT[state.speedLevel] || 1) * 0.85));
    this.targetSpeed = -this.maxSpeed * 0.65 * mult;
  },
  stop() {
    this.targetSpeed = 0;
  },
  jump(impulseOverride = null) {
    if (this.y > 0.14 && !impulseOverride) return;
    this.vy = impulseOverride || activePhysics.jumpImpulse;
    this.springs[0].vel += 1.9;
    this.springs[1].vel += 1.9;
    soundEngine.playJump();
    if (navigator.vibrate) try { navigator.vibrate(16); } catch (_e) {}
    if (Math.abs(this.speed) < 3.5) this.speed = Math.max(this.speed, 4.5);
  },

  step(dt, coasting = false, handbrake = false) {
    const prevSpeed = this.speed;
    if (coasting && !handbrake) {
      const drag = 3.0 + Math.abs(this.speed) * 0.36;
      if (Math.abs(this.speed) <= drag * dt) this.speed = 0;
      else this.speed -= Math.sign(this.speed) * drag * dt;
    } else {
      const braking = handbrake || this.targetSpeed === 0 || this.speed * this.targetSpeed < 0;
      const topRef = Math.max(this.maxSpeed * (GEAR_MULT[state.speedLevel] || 1), 1);
      const speedFrac = Math.min(1, Math.abs(this.speed) / topRef);
      const torque = braking ? 1.0 : 1.3 - 0.5 * speedFrac;
      const rate = (braking ? this.brake : this.accel) * torque;
      if (this.speed < this.targetSpeed) this.speed = Math.min(this.targetSpeed, this.speed + rate * dt);
      else if (this.speed > this.targetSpeed) this.speed = Math.max(this.targetSpeed, this.speed - rate * dt);
    }
    this.accelNow = (this.speed - prevSpeed) / Math.max(dt, 1e-4);

    // Check 3D Jump Ramp slope & auto-launch off the lip!
    const rampInfo = worldProps.sampleRamp(this.x, this.z);
    const groundH = rampInfo.height;
    let airborne = false;

    if (this.vy > 0 || this.y > groundH + 0.08) {
      airborne = true;
      this.vy -= activePhysics.gravity * dt;
      this.y += this.vy * dt;
      this.rampPitch *= Math.max(0, 1 - dt * 4);
      if (this.y <= groundH) {
        this.y = groundH;
        const impact = Math.abs(this.vy);
        this.vy = 0;
        for (const s of this.springs) s.vel -= Math.min(4.6, impact * 0.38);
        const f = this.forwardVec();
        const r = this.rightVec();
        const tw = activePhysics.trackWidth * this.scale;
        for (const sx of [-tw, tw]) {
          emitDust(this.x + r.x * sx, this.z + r.z * sx, -f.x * 0.8, -f.z * 0.8, this.scale * 1.4);
          if (groundH < 0.05 && impact > 4.2) {
            skidMarks.stamp(this.x - f.x * activePhysics.rearZ * this.scale + r.x * sx, this.z - f.z * activePhysics.rearZ * this.scale + r.z * sx, this.heading, this.scale, 0.5);
          }
        }
        if (impact > 4.0) triggerImpact("Landing!", true);
      }
    } else {
      // Grounded on flat floor OR smoothly riding up a 3D Jump Ramp
      this.y = groundH;
      this.rampPitch += (rampInfo.pitch - this.rampPitch) * Math.min(1, dt * 14);
      if (rampInfo.onRamp && rampInfo.onRamp.t >= 0.78 && Math.abs(this.speed) >= 4.2 && rampInfo.onRamp.ramp.cooldown <= 0) {
        rampInfo.onRamp.ramp.cooldown = 0.9;
        const launchVy = Math.max(activePhysics.jumpImpulse * 0.82, Math.abs(this.speed) * 0.92);
        this.jump(launchVy);
        const sp = tableToScreen(this.x, this.z, this.y + 0.8);
        sketch.emitRingSparks(sp.x, sp.y, 24, 24);
        state.coachAutoHideAt = performance.now() + 1400;
        if (coachText) coachText.textContent = "RAMP JUMP!";
        if (coachBar) coachBar.className = "";
        airborne = true;
      }
    }

    // Faster, more flexible steering response & crisp return-to-center
    const sRate = Math.abs(this.steerTarget) > Math.abs(this.steerSmooth) ? 13.0 : 15.0;
    const diff = this.steerTarget - this.steerSmooth;
    const stepS = sRate * dt;
    this.steerSmooth = Math.abs(diff) <= stepS ? this.steerTarget : this.steerSmooth + Math.sign(diff) * stepS;

    const drifting = !airborne && handbrake && Math.abs(this.speed) > 2.0 && Math.abs(this.steerSmooth) > 0.2;
    this.isDrifting = drifting;
    this.driftFactor += ((drifting ? 1 : 0) - this.driftFactor) * Math.min(1, dt * 8);

    const speedNorm = Math.min(1, Math.abs(this.speed) / 16);
    const maxSteerDeg = (drifting ? activePhysics.steerMaxDeg + 6 : activePhysics.steerMaxDeg) * (1 - 0.1 * speedNorm);
    const wheelbase = Math.max(2.0, activePhysics.wheelbase * this.scale * 0.8);
    const steerAng = (maxSteerDeg * Math.PI / 180) * this.steerSmooth;
    if (!airborne) {
      if (Math.abs(this.speed) > 0.12) {
        const turnMult = drifting ? 1.85 : 1.38;
        this.heading += (this.speed / wheelbase) * Math.tan(steerAng) * turnMult * dt;
      } else if (Math.abs(this.steerSmooth) > 0.18) {
        // Super nimble 360° pivot spin right on the real floor
        this.heading += this.steerSmooth * 2.85 * dt;
      }
    }

    const f = this.forwardVec();
    const r = this.rightVec();
    const slipLat = drifting ? -this.steerSmooth * this.speed * activePhysics.driftSlip : 0;

    // OPEN WORLD: No viewport edge wall clamping!
    const nx = this.x + (f.x * this.speed + r.x * slipLat) * dt;
    const nz = this.z + (f.z * this.speed + r.z * slipLat) * dt;
    this.distance += Math.hypot(nx - this.x, nz - this.z);
    this.x = nx;
    this.z = nz;

    // Wheel spin matched to active vehicle's exact tire radius
    const radiusWorld = Math.max(0.1, activePhysics.wheelRadius * this.scale);
    const dAng = (this.speed * dt) / radiusWorld;
    for (let i = 0; i < 4; i++) this.wheelAngles[i] += dAng;

    // Active suspension with per-vehicle body-roll tuning
    const speedRatio = Math.abs(this.speed) / Math.max(this.maxSpeed, 1);
    for (let i = 0; i < 4; i++) {
      const ph = this.distance * 0.9 + i * 1.7;
      const bump = airborne ? 0 : 0.72 * Math.sin(ph * 2.3) + 0.38 * Math.sin(ph * 5.1 + i);
      this.springs[i].step(dt, 4.4 * bump * speedRatio);
    }
    const pitchPush = Math.max(-1, Math.min(1, this.accelNow / 14)) * 0.032;
    const rollPush = this.steerSmooth * Math.min(1.25, speedRatio) * 0.038 * activePhysics.rollScale;
    this.springs[0].pos += (pitchPush - rollPush) * dt * 5;
    this.springs[1].pos += (pitchPush + rollPush) * dt * 5;
    this.springs[2].pos += (-pitchPush - rollPush) * dt * 5;
    this.springs[3].pos += (-pitchPush + rollPush) * dt * 5;

    // Tire skid marks on ground during drifting, hard braking, or hard electric launch
    const hardBraking = !airborne && handbrake && Math.abs(this.speed) > 2.4;
    const hardLaunch = !airborne && this.accelNow > 12.5 && Math.abs(this.speed) < 6.5;
    if (!airborne && groundH < 0.05 && (drifting || hardBraking || hardLaunch) && this.distance - state.lastSkidDist >= 0.42) {
      state.lastSkidDist = this.distance;
      const tw = activePhysics.trackWidth * this.scale;
      const rz = activePhysics.rearZ * this.scale;
      const op = drifting ? 0.46 : hardBraking ? 0.38 : 0.24;
      for (const sx of [-tw, tw]) {
        skidMarks.stamp(
          this.x - f.x * rz + r.x * sx,
          this.z - f.z * rz + r.z * sx,
          this.heading,
          this.scale,
          op
        );
      }
    }

    // Rear wheel dust / tire smoke (extra dense on Boost Pad or Drift!)
    const smokeProb = drifting ? 0.95 : state.boostPadTimer > 0 ? 0.8 : Math.min(0.6, speedRatio * dt * 26);
    if (!airborne && Math.abs(this.speed) > 1.6 && Math.random() < smokeProb) {
      const s = this.scale;
      const tw = activePhysics.trackWidth * s;
      const rz = activePhysics.rearZ * s;
      for (const sx of [-tw, tw]) {
        emitDust(
          this.x - f.x * rz + r.x * sx,
          this.z - f.z * rz + r.z * sx,
          -f.x * this.speed * 0.16 + (drifting ? -r.x * this.steerSmooth * 1.4 : 0),
          -f.z * this.speed * 0.16 + (drifting ? -r.z * this.steerSmooth * 1.4 : 0),
          drifting ? s * 1.25 : s * 0.95
        );
      }
    }
  },
};
truckReady = true;
truck.applyPhysics(activePhysics);

function syncTruckMesh(_alpha = 1, extraScale = 1) {
  if (!activeRig) return;
  const s = truck.scale * extraScale;
  activeRig.root.position.set(truck.x, truck.y, truck.z);
  activeRig.root.rotation.set(0, truck.heading, 0);
  activeRig.root.scale.setScalar(s);

  if (activeRig.bodyGroup) {
    const sp = truck.springs;
    const bob = (sp[0].pos + sp[1].pos + sp[2].pos + sp[3].pos) / 4;
    const front = (sp[0].pos + sp[1].pos) / 2;
    const rear = (sp[2].pos + sp[3].pos) / 2;
    const left = (sp[0].pos + sp[2].pos) / 2;
    const right = (sp[1].pos + sp[3].pos) / 2;
    const airPitch = truck.y > 0.02 ? Math.max(-0.28, Math.min(0.32, truck.vy * 0.026)) : 0;
    activeRig.bodyGroup.position.y = bob;
    activeRig.bodyGroup.rotation.x = Math.atan2(front - rear, activePhysics.wheelbase) + airPitch + (state.propsOn ? truck.rampPitch : 0);
    activeRig.bodyGroup.rotation.z = Math.atan2(left - right, activePhysics.wheelbase);
  }
  for (let i = 0; i < activeRig.wheels.length; i++) {
    const w = activeRig.wheels[i];
    if (w.steerPivot) {
      w.steerPivot.rotation.y = (28 * Math.PI / 180) * truck.steerSmooth;
    }
    const isGLBLeft = activeRig.id === "monster_truck" && w.id[1] === "L";
    const sign = isGLBLeft ? 1 : -1;
    w.node.rotation.x = sign * truck.wheelAngles[i];
  }
  for (let i = 0; i < activeRig.springs.length; i++) {
    activeRig.springs[i].scale.y = Math.max(0.55, Math.min(1.5, 1 + truck.springs[i].pos * 1.2));
  }

  const brakingNow = state.driveKeys.brake || state.driveKeys.reverse || truck.speed < -0.2;
  for (const bg of activeRig.brakeGlows) {
    bg.material.opacity = brakingNow ? 0.95 : 0.14;
  }

  // Contact shadow & directional light follow vehicle in world space
  const airFactor = Math.max(0.35, 1 - truck.y * 0.12);
  contactBlob.position.set(truck.x, 0.016, truck.z);
  contactBlob.rotation.set(-Math.PI / 2, 0, truck.heading);
  contactBlob.scale.set(s * (1 + truck.y * 0.08), s * (1 + truck.y * 0.08), 1);
  contactBlobMat.opacity = 0.85 * airFactor;

  shadowPlane.position.set(truck.x, 0, truck.z);
  keyLight.position.set(truck.x - 12, 24, truck.z + 14);
  keyLight.target.position.set(truck.x, 0, truck.z);
}

// =========================================================================
// 3D Floating Spinning Golden Coins (Spawns ahead in World Space!)
// =========================================================================
const coins = {
  items: [],
  popups: [],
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

  spawnAheadWave(count = 6) {
    // Free-roam coin scatter around the car on your real floor (360° play!)
    const f = truck.forwardVec();
    const r = truck.rightVec();
    for (let i = 0; i < count; i++) {
      let wx, wz;
      if (i < 2) {
        // Two coins softly inviting ahead of nose
        const dist = 5.5 + i * 4.2;
        wx = truck.x + f.x * dist + r.x * (i === 0 ? -1.4 : 1.4);
        wz = truck.z + f.z * dist + r.z * (i === 0 ? -1.4 : 1.4);
      } else {
        // Remaining coins spread around a wide free-roam ring on the floor
        const ang = Math.random() * Math.PI * 2;
        const rad = 5.5 + Math.random() * 11.5;
        wx = truck.x + Math.cos(ang) * rad;
        wz = truck.z + Math.sin(ang) * rad;
      }
      if (this.items.some((o) => Math.hypot(o.x - wx, o.z - wz) < 2.8)) continue;
      this.makeCoin(wx, wz);
    }
  },

  update(dt, nowSec) {
    if (state.mode !== "truck") return;

    // Recycle coins left far behind so memory stays constant on endless open-world drives
    for (let i = this.items.length - 1; i >= 0; i--) {
      const c = this.items[i];
      if (Math.hypot(c.x - truck.x, c.z - truck.z) > 42) {
        scene.remove(c.group);
        scene.remove(c.shadow);
        this.items.splice(i, 1);
      }
    }
    if (this.items.length < 5) this.spawnAheadWave(5);

    const pickupR = Math.max(2.1, 2.5 * truck.scale);
    for (let i = this.items.length - 1; i >= 0; i--) {
      const c = this.items[i];
      c.group.rotation.y += dt * 3.4;
      const bob = 1.05 + Math.sin(nowSec * 3.8 + c.phase) * 0.22;
      c.group.position.y = bob * Math.max(0.75, truck.scale * 0.9);
      const sScale = 0.85 + Math.sin(nowSec * 3.8 + c.phase) * 0.1;
      c.shadow.scale.setScalar(sScale * Math.max(0.75, truck.scale * 0.85));

      const dist = Math.hypot(truck.x - c.x, truck.z - c.z);
      if (dist <= pickupR && truck.y < 2.6) {
        state.score += 10;
        if (state.score > state.bestScore) {
          state.bestScore = state.score;
          try { localStorage.setItem("turbo_best_score", String(state.bestScore)); } catch (_e) {}
        }
        soundEngine.playCoin();
        if (navigator.vibrate) try { navigator.vibrate(14); } catch (_e) {}
        const sp = tableToScreen(c.x, c.z, c.group.position.y + 0.5);
        sketch.emitRingSparks(sp.x, sp.y, 18, 18);
        this.popups.push({ x: sp.x, y: sp.y, text: "+10", age: 0, life: 0.85 });

        scene.remove(c.group);
        scene.remove(c.shadow);
        this.items.splice(i, 1);
        const sb = $("scoreBox");
        if (sb) sb.textContent = String(state.score);
      }
    }

    for (let i = this.popups.length - 1; i >= 0; i--) {
      const p = this.popups[i];
      p.age += dt;
      p.y -= dt * 52;
      if (p.age >= p.life) this.popups.splice(i, 1);
    }
  },
};

// =========================================================================
// Progressive Auto-Sketch Engine (Circle -> Wheel, 2 Wheels + Body -> Car)
// =========================================================================
const sketch = {
  wheels: [],
  bodyStrokes: [],
  current: [],
  history: [],
  drawing: false,
  cursor: null,
  cursorActive: false,
  snappedFacing: 1,
  sparks: [],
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

function beginWorldSession(wx, wz, heading, scale, fromTransform = false) {
  truck.reset(wx, wz, heading, scale);
  obstacle.reset();
  if (state.camActive) obstacle.calibrate();
  state.mode = fromTransform ? "transform" : "truck";
  state.transformT = 0;
  state.coachAutoHideAt = performance.now() + 2600;
  state.autoDriveOrigin = { x: wx, z: wz };
  document.body.classList.add("truck-mode");
  if (activeRig) activeRig.root.visible = true;
  shadowPlane.visible = true;
  contactBlob.visible = true;
  followCam.snapTo(wx, wz);
  worldRoad.setVisible(state.roadOn);
  if (state.roadOn) worldRoad.resetAt(wx, wz, heading);
  else worldRoad.clear();
  worldProps.setVisible(state.propsOn);
  if (state.propsOn) worldProps.resetAt(wx, wz, heading);
  else worldProps.clear();
  skidMarks.clear();
  state.lastSkidDist = 0;
  state.boostPadTimer = 0;
  syncTruckMesh(1, fromTransform ? 0.5 : 1);
  if (state.camActive) {
    const sp = tableToScreen(wx, wz, 0);
    spatialAnchor.pinAt(sp.x, sp.y, videoEl, state.camFacing === "user", followCam);
  }
  state.score = 0;
  coins.clear();
  coins.spawnAheadWave(6);
  if (!fromTransform) truck.drive();
  updateHUD();
}

function triggerTruckTransform(w1, w2, facing) {
  sketch.snappedFacing = facing;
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
  const ideal = getIdealTruckScale();
  const rawScale = dist > 0.4 ? dist / activePhysics.wheelbase : ideal;
  const scale = Math.max(ideal * 0.72, Math.min(ideal * 1.18, rawScale));

  const burstPts = [];
  for (const s of sketch.bodyStrokes) burstPts.push(...s);
  for (const w of sketch.wheels) {
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      burstPts.push({ x: w.cx + w.r * Math.cos(a), y: w.cy + w.r * Math.sin(a) });
    }
  }
  if (burstPts.length > 0) sketch.emitSparks(burstPts, 96);

  beginWorldSession(midX, midZ, heading, scale, true);
}

function spawnInstantTruck() {
  const s = getIdealTruckScale();
  sketch.clear();
  // Face slightly forward-right downrange for dramatic third-person follow-cam launch
  beginWorldSession(0, -2.0, -0.18, s, false);
}

function resetToDrawMode() {
  state.mode = "draw";
  state.cruiseOn = false;
  state.evadeTimer = 0;
  state.wasBlocked = false;
  state.autoDriveOrigin = null;
  state.spotPickMode = false;
  document.body.classList.remove("spot-pick-mode");
  spatialAnchor.reset(followCam);
  worldRoad.clear();
  worldProps.clear();
  skidMarks.clear();
  state.boostPadTimer = 0;
  coins.clear();
  soundEngine.setHorn(false);
  soundEngine.updateEngine(0, false, false, false);
  Object.keys(state.driveKeys).forEach((k) => { state.driveKeys[k] = false; });
  document.querySelectorAll(".held").forEach((el) => el.classList.remove("held"));
  sketch.clear();
  obstacle.reset();
  if (activeRig) activeRig.root.visible = false;
  shadowPlane.visible = false;
  contactBlob.visible = false;
  document.body.classList.remove("truck-mode");
  followCam.snapTo(0, -1.5);
  updateHUD();
}

// =========================================================================
// Sketch, Sparks, Coin Popups & Optional Obstacle Bracket Overlay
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
  dctx.beginPath();
  dctx.arc(w.cx, w.cy, r, 0, Math.PI * 2);
  dctx.strokeStyle = "rgba(245, 248, 252, 0.78)";
  dctx.lineWidth = lw + 4;
  dctx.stroke();
  dctx.strokeStyle = "#181a1e";
  dctx.lineWidth = lw;
  dctx.stroke();

  const rRim = r * 0.62;
  const rHub = r * 0.17;
  dctx.beginPath();
  dctx.arc(w.cx, w.cy, rRim, 0, Math.PI * 2);
  dctx.lineWidth = lwThin;
  dctx.stroke();
  dctx.beginPath();
  dctx.arc(w.cx, w.cy, rHub, 0, Math.PI * 2);
  dctx.stroke();

  for (let k = 0; k < 10; k++) {
    const a = (k / 10) * Math.PI * 2 + 0.15;
    dctx.beginPath();
    dctx.moveTo(w.cx + r * 0.96 * Math.cos(a), w.cy + r * 0.96 * Math.sin(a));
    dctx.lineTo(w.cx + r * 0.80 * Math.cos(a), w.cy + r * 0.80 * Math.sin(a));
    dctx.stroke();
  }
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

function renderOverlay(dt, nowSec) {
  dctx.clearRect(0, 0, drawCanvas.width, drawCanvas.height);

  if (state.mode === "transform") {
    const t = Math.min(1, Math.max(0, (state.transformT - 0.12) / 0.85));
    const fade = 1 - t * t * (3 - 2 * t);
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

  // Optional obstacle corner bracket (only when user enables Obstacle Alert)
  if (state.obsOn && obstacle.blocked && obstacle.roiScreen && state.mode === "truck") {
    const { x0, y0, x1, y1 } = obstacle.roiScreen;
    const arm = Math.max(10, Math.min(22, (x1 - x0) / 4));
    dctx.save();
    dctx.strokeStyle = "#f4be2a";
    dctx.lineWidth = 2.5;
    for (const [cx, cy, dx, dy] of [[x0, y0, 1, 1], [x1, y0, -1, 1], [x0, y1, 1, -1], [x1, y1, -1, -1]]) {
      dctx.beginPath();
      dctx.moveTo(cx + dx * arm, cy);
      dctx.lineTo(cx, cy);
      dctx.lineTo(cx, cy + dy * arm);
      dctx.stroke();
    }
    dctx.restore();
  }

  // Spatial anchor pin confirmation pulse
  if (spatialAnchor.pinScreen && performance.now() - spatialAnchor.pulseAt < 850) {
    const f = (performance.now() - spatialAnchor.pulseAt) / 850;
    dctx.save();
    dctx.strokeStyle = `rgba(95, 209, 248, ${(1 - f).toFixed(2)})`;
    dctx.lineWidth = 2.5;
    dctx.beginPath();
    dctx.arc(spatialAnchor.pinScreen.x, spatialAnchor.pinScreen.y, 12 + f * 38, 0, Math.PI * 2);
    dctx.stroke();
    dctx.restore();
  }

  // Spark particles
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

  // Rising golden "+10" popups
  if (coins.popups.length > 0) {
    dctx.save();
    dctx.font = "700 20px Inter, 'Segoe UI', system-ui, sans-serif";
    dctx.textAlign = "center";
    for (const p of coins.popups) {
      const f = 1 - p.age / p.life;
      dctx.globalAlpha = Math.max(0, f);
      dctx.strokeStyle = "rgba(12, 14, 18, 0.85)";
      dctx.lineWidth = 4;
      dctx.strokeText(p.text, p.x, p.y);
      dctx.fillStyle = "#ffe066";
      dctx.fillText(p.text, p.x, p.y);
    }
    dctx.restore();
  }
}

// =========================================================================
// Optional Tabletop Obstacle Detector (non-blocking)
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

    if (sc >= 1.28) { this.hitStreak++; this.clearStreak = 0; }
    else if (sc < 0.85) { this.clearStreak++; this.hitStreak = 0; }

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
      }
      state.wasBlocked = true;
    } else {
      state.wasBlocked = false;
      this.advice = "";
    }
  },
};

// =========================================================================
// World-Space Perspective Grid Background (Demo Mode without camera)
// =========================================================================
function drawFallbackTable() {
  const w = fallbackCanvas.width;
  const h = fallbackCanvas.height;
  const g = fallbackCanvas.getContext("2d");
  const grad = g.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, "#14181f");
  grad.addColorStop(0.28, "#22272f");
  grad.addColorStop(1, "#2f353d");
  g.fillStyle = grad;
  g.fillRect(0, 0, w, h);

  // Project a true world-space grid anchored around followCam.targetWorld so scrolling feels physical
  const step = 4;
  const cx = Math.floor(followCam.targetWorld.x / step) * step;
  const cz = Math.floor(followCam.targetWorld.z / step) * step;
  g.strokeStyle = "rgba(255, 255, 255, 0.07)";
  g.lineWidth = 1;
  for (let gx = cx - 28; gx <= cx + 28; gx += step) {
    const p0 = tableToScreen(gx, cz - 36, 0);
    const p1 = tableToScreen(gx, cz + 18, 0);
    if (p0.z < 1 && p1.z < 1) {
      g.beginPath();
      g.moveTo(p0.x, p0.y);
      g.lineTo(p1.x, p1.y);
      g.stroke();
    }
  }
  for (let gz = cz - 36; gz <= cz + 18; gz += step) {
    const p0 = tableToScreen(cx - 28, gz, 0);
    const p1 = tableToScreen(cx + 28, gz, 0);
    if (p0.z < 1 && p1.z < 1) {
      g.beginPath();
      g.moveTo(p0.x, p0.y);
      g.lineTo(p1.x, p1.y);
      g.stroke();
    }
  }
}

// =========================================================================
// Optional On-Device MediaPipe JS Hand Tracking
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
        if (Math.hypot(sx - last.x, sy - last.y) >= 3) sketch.current.push({ x: sx, y: sy });
        if (sketch.wheels.length < 2 && sketch.current.length >= 12) {
          const tight = detectCircleStroke(sketch.current, true);
          if (tight && wheelNonOverlapping(tight)) { finishStroke(); return; }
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

  const palmX = (lm[0].x + lm[5].x + lm[9].x + lm[13].x + lm[17].x) / 5;
  const pxDisplay = mirror ? 1 - palmX : palmX;
  const dxTilt = (mirror ? -1 : 1) * (lm[9].x - lm[0].x);
  const dyTilt = Math.max(0.05, lm[0].y - lm[9].y);
  const steer = Math.max(-1, Math.min(1, 0.6 * (-dxTilt / (dyTilt * 0.55)) + 0.4 * ((0.5 - pxDisplay) / 0.28)));

  if (nUp === 0) handState = { found: true, mode: "stop", steer: 0, label: "Fist: Brake" };
  else if (idx && mid && !rng && !pnk) handState = { found: true, mode: "reverse", steer, label: "2-Finger: Reverse" };
  else if (nUp >= 3) handState = { found: true, mode: "drive", steer: Math.abs(steer) < 0.16 ? 0 : steer, label: "Palm: Drive" };
  else handState = { found: true, mode: "neutral", steer: 0, label: "Hand idle" };
}

// =========================================================================
// Direct Touchscreen / Mouse Drawing + Tap-to-Pin Floor Spot Selection
// =========================================================================
let activePointerId = null;
drawCanvas.addEventListener("pointerdown", (ev) => {
  if (state.spotPickMode && (state.mode === "truck" || state.mode === "transform")) {
    const pt = screenToTable(ev.clientX, ev.clientY);
    truck.x = pt.x;
    truck.z = pt.z;
    truck.y = 0;
    truck.vy = 0;
    truck.speed = 0;
    truck.targetSpeed = 0;
    state.cruiseOn = false;
    if (state.roadOn) worldRoad.resetAt(pt.x, pt.z, truck.heading);
    if (state.propsOn) worldProps.resetAt(pt.x, pt.z, truck.heading);
    spatialAnchor.pinAt(ev.clientX, ev.clientY, videoEl, state.camFacing === "user", followCam);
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
  try { drawCanvas.setPointerCapture(ev.pointerId); } catch (_e) {}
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
// Camera Startup & Switching
// =========================================================================
async function startCamera(facing = "environment") {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    startDemoMode();
    return;
  }
  const btn = $("btnStartCam");
  if (btn && !startGate?.classList.contains("hidden")) {
    btn.textContent = "Opening camera...";
    btn.disabled = true;
  }
  if (state.camStream) {
    state.camStream.getTracks().forEach((t) => t.stop());
    state.camStream = null;
  }
  state.camFacing = facing;
  try {
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { exact: facing },
          width: { ideal: 1280 },
          height: { ideal: 720 },
          frameRate: { ideal: 60, min: 24 },
        },
        audio: false,
      });
    } catch (_e) {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: facing }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
    }
    state.camStream = stream;
    videoEl.srcObject = stream;
    videoEl.classList.toggle("mirrored", facing === "user");
    await videoEl.play();
    state.camActive = true;
    fallbackCanvas.style.display = "none";
    videoEl.style.display = "block";
    const s = stream.getVideoTracks()[0]?.getSettings?.() || {};
    state.camLabel = s.width && s.height ? `${s.width}x${s.height}` : "Live";
    startGate?.classList.add("hidden");
    $("btnBackCam")?.classList.toggle("accent", facing === "environment");
    $("btnFrontCam")?.classList.toggle("accent", facing === "user");
    updateHUD();
  } catch (_err) {
    startDemoMode();
  } finally {
    if (btn) {
      btn.textContent = "Start AR Camera";
      btn.disabled = false;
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
  followCam.updateProjection();
  renderer.setSize(w, h, false);
  for (const c of [fallbackCanvas, drawCanvas]) {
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
// Driving Control Loop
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
      if (state.camActive) {
        const sp = tableToScreen(truck.x, truck.z, 0);
        spatialAnchor.pinAt(sp.x, sp.y, videoEl, state.camFacing === "user", followCam);
      }
      truck.drive();
      updateHUD();
    }
    return;
  }

  if (state.mode !== "truck") return;

  let coasting = false;
  let handbrake = false;

  if (state.evadeTimer > 0) {
    state.evadeTimer = Math.max(0, state.evadeTimer - dt);
    const sgn = state.evadeSide === "right" ? 1 : -1;
    if (state.evadeTimer > 1.0) { truck.steerTarget = 0.65 * sgn; truck.reverse(); }
    else if (state.evadeTimer > 0.25) { truck.steerTarget = -0.55 * sgn; truck.drive(); }
    else { truck.steerTarget = 0.2 * sgn; truck.drive(); }
    if (state.evadeTimer === 0) { truck.steerTarget = 0; truck.stop(); }
  } else if (k.brake) {
    state.cruiseOn = false;
    state.autoDriveOrigin = null;
    handbrake = true;
    truck.steerTarget = (k.left ? 1 : 0) - (k.right ? 1 : 0);
    truck.stop();
  } else if (k.drive || k.boost || k.reverse || k.left || k.right) {
    state.autoDriveOrigin = null;
    truck.steerTarget = (k.left ? 1 : 0) - (k.right ? 1 : 0);
    if (k.drive || k.boost) truck.drive(k.boost);
    else if (k.reverse) { state.cruiseOn = false; truck.reverse(); }
    else if (state.cruiseOn) truck.drive();
    else coasting = true;
  } else if (state.cruiseOn) {
    truck.steerTarget = 0;
    truck.drive();
  } else if (state.handOn && handState.found) {
    state.autoDriveOrigin = null;
    if (handState.mode === "stop") { handbrake = true; truck.steerTarget = 0; truck.stop(); }
    else if (handState.mode === "drive") { truck.steerTarget = handState.steer; truck.drive(); }
    else if (handState.mode === "reverse") { truck.steerTarget = handState.steer; truck.reverse(); }
    else coasting = true;
  } else {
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
  if (state.boostPadTimer > 0) state.boostPadTimer = Math.max(0, state.boostPadTimer - dt);
  worldProps.update(dt, truck, (evType, info) => {
    if (evType === "boost") {
      state.boostPadTimer = 1.25;
      truck.speed = Math.max(truck.speed, truck.maxSpeed * 1.52);
      truck.targetSpeed = Math.max(truck.targetSpeed, truck.maxSpeed * 1.38);
      soundEngine.playBoost();
      if (navigator.vibrate) try { navigator.vibrate(22); } catch (_e) {}
      const sp = tableToScreen(info.x, info.z, 0.5);
      sketch.emitRingSparks(sp.x, sp.y, 26, 22);
      state.coachAutoHideAt = performance.now() + 1400;
      if (coachText) coachText.textContent = "BOOST PAD!";
      if (coachBar) coachBar.className = "";
    } else if (evType === "cone") {
      soundEngine.playConeHit();
      followCam.shakeAmt = Math.max(followCam.shakeAmt, 0.24);
      truck.speed *= 0.94;
      for (const s of truck.springs) s.vel += (Math.random() - 0.5) * 1.8;
      if (navigator.vibrate) try { navigator.vibrate(14); } catch (_e) {}
    }
  });
  syncTruckMesh(1, 1);
  worldRoad.update(truck);
}

// =========================================================================
// HUD Sync (Semicircular RPM Arc + Telemetry)
// =========================================================================
function syncToggleButtons() {
  const setT = (id, on) => {
    const el = $(id);
    if (!el) return;
    el.classList.toggle("toggled", on);
    el.textContent = on ? "On" : "Off";
  };
  setT("togAnchor", state.anchorOn);
  setT("togRoad", state.roadOn);
  setT("togProps", state.propsOn);
  setT("togObstacle", state.obsOn);
  setT("togHand", state.handOn);
  $("btnSpotPin")?.classList.toggle("toggled", state.spotPickMode);
  $("btnCruise")?.classList.toggle("toggled", state.cruiseOn);
}

function updateGauge(kmhAbs) {
  const maxKmh = 185;
  const ratio = Math.max(0, Math.min(1, kmhAbs / maxKmh));
  if (arcClipRect) {
    // Arc outer stroke spans x=16..204 (188 px wide) for linear 0..100% fill across browsers
    arcClipRect.setAttribute("width", String(Math.round(ratio * 188)));
  }
  if (arcFill) {
    arcFill.style.stroke = ratio >= 0.85 ? "#ef4444" : ratio >= 0.55 ? "#f4be2a" : "#84e148";
  }
}

function updateHUD() {
  const isTruck = state.mode === "truck" || state.mode === "transform";
  drawDock?.classList.toggle("hidden", isTruck);
  rcHud?.classList.toggle("active", isTruck);

  const btnPin = $("btnSpotPin");
  const btnJump = $("btnJump");
  if (btnPin) btnPin.style.display = isTruck ? "inline-flex" : "none";
  if (btnJump) btnJump.style.display = isTruck ? "inline-flex" : "none";
  if (gearLabel) gearLabel.textContent = `G${state.speedLevel}`;

  const wc = sketch.wheels.length;
  const sp1 = $("sp1"), sp2 = $("sp2"), sp3 = $("sp3");
  if (sp1) sp1.className = "step-pill " + (wc >= 1 ? "done" : "now");
  if (sp2) sp2.className = "step-pill " + (wc >= 2 ? "done" : wc === 1 ? "now" : "");
  if (sp3) sp3.className = "step-pill " + (wc >= 2 ? "now" : "");

  if (isTruck) {
    const kmhAbs = Math.round(Math.abs(truck.speed) * 5.2);
    if (speedBox) speedBox.textContent = (truck.speed < -0.2 ? "-" : "") + kmhAbs;
    updateGauge(kmhAbs);
    const nowMs = performance.now();
    if (state.spotPickMode) {
      if (coachBar) coachBar.className = "";
      btnSmartEvade?.classList.remove("show");
      if (coachText) coachText.textContent = "Tap floor to relocate";
    } else if (state.obsOn && obstacle.blocked && nowMs < state.obsToastUntil) {
      if (coachBar) coachBar.className = "warn";
      if (coachText) coachText.textContent = obstacle.advice;
      btnSmartEvade?.classList.add("show");
    } else if (truck.isDrifting) {
      if (coachBar) coachBar.className = "";
      btnSmartEvade?.classList.remove("show");
      if (coachText) coachText.textContent = "DRIFT";
    } else if (truck.y > 0.25) {
      if (coachBar) coachBar.className = "";
      btnSmartEvade?.classList.remove("show");
      if (coachText) coachText.textContent = "AIRBORNE";
    } else if (state.handOn && handState.found) {
      if (coachBar) coachBar.className = "";
      btnSmartEvade?.classList.remove("show");
      if (coachText) coachText.textContent = handState.label;
    } else {
      btnSmartEvade?.classList.remove("show");
      if (coachText) coachText.textContent = "Ready to race";
      if (coachBar) coachBar.className = nowMs > state.coachAutoHideAt ? "auto-hidden" : "";
    }
  } else {
    updateGauge(0);
    if (coachBar) coachBar.className = "";
    btnSmartEvade?.classList.remove("show");
    if (coachText) {
      if (wc === 0) coachText.textContent = "Draw Wheel 1";
      else if (wc === 1) coachText.textContent = "Draw Wheel 2";
      else coachText.textContent = "Draw car body";
    }
  }

  const sizeLbl = $("sizeLabel");
  if (sizeLbl) sizeLbl.textContent = Math.abs(state.sizeMul - 1) < 0.04 ? "Auto" : `${Math.round(state.sizeMul * 100)}%`;
  const sb = $("scoreBox");
  if (sb) sb.textContent = String(state.score);
  const ss = $("stScore");
  if (ss) ss.textContent = `${state.score} / ${state.bestScore}`;
  const sw = $("stWorld");
  if (sw) sw.textContent = `${truck.x.toFixed(1)}, ${truck.z.toFixed(1)}`;
  const sa = $("stAnchor");
  if (sa) {
    if (!state.camActive) sa.textContent = "Demo";
    else if (!state.anchorOn) sa.textContent = "Off";
    else if (followCam.trackingLost) sa.textContent = "Recovering";
    else if (spatialAnchor.confidence > 0) sa.textContent = `Lock ${Math.round(spatialAnchor.confidence * 100)}%`;
    else sa.textContent = "Ready";
  }
  syncToggleButtons();
}

// =========================================================================
// Wire UI Controls & Sheets
// =========================================================================
buildGarageUI();

$("btnStartCam")?.addEventListener("click", () => { soundEngine.unlock(); startCamera("environment"); });
$("btnStartDemo")?.addEventListener("click", () => { soundEngine.unlock(); startDemoMode(); });

$("btnBackDraw")?.addEventListener("click", () => {
  if (state.mode === "draw") spawnInstantTruck();
  else resetToDrawMode();
});

$("btnAudio")?.addEventListener("click", () => {
  soundEngine.unlock();
  state.soundOn = !state.soundOn;
  $("btnAudio").classList.toggle("toggled", state.soundOn);
  const onEl = $("icSoundOn"), offEl = $("icSoundOff");
  if (onEl) onEl.style.display = state.soundOn ? "block" : "none";
  if (offEl) offEl.style.display = state.soundOn ? "none" : "block";
});

$("btnLights")?.addEventListener("click", () => setLightsEnabled(!state.lightsOn));

$("btnJump")?.addEventListener("click", () => {
  soundEngine.unlock();
  if (state.mode === "truck") truck.jump();
});

const btnHorn = $("btnHorn");
if (btnHorn) {
  const honkOn = (e) => {
    e.preventDefault();
    btnHorn.classList.add("held");
    soundEngine.setHorn(true);
    if (navigator.vibrate) try { navigator.vibrate(15); } catch (_e) {}
  };
  const honkOff = () => {
    btnHorn.classList.remove("held");
    soundEngine.setHorn(false);
  };
  btnHorn.addEventListener("pointerdown", honkOn);
  btnHorn.addEventListener("pointerup", honkOff);
  btnHorn.addEventListener("pointercancel", honkOff);
  btnHorn.addEventListener("lostpointercapture", honkOff);
}

$("btnBackCam")?.addEventListener("click", () => startCamera("environment"));
$("btnFrontCam")?.addEventListener("click", () => startCamera("user"));
$("btnFlipCam")?.addEventListener("click", () =>
  startCamera(state.camFacing === "environment" ? "user" : "environment")
);

$("btnUndo")?.addEventListener("click", () => { sketch.undo(); updateHUD(); });
$("btnClear")?.addEventListener("click", () => { sketch.clear(); updateHUD(); });
$("btnInstantTruck")?.addEventListener("click", () => { soundEngine.unlock(); spawnInstantTruck(); });

$("btnSpotPin")?.addEventListener("click", () => {
  state.spotPickMode = !state.spotPickMode;
  document.body.classList.toggle("spot-pick-mode", state.spotPickMode);
  updateHUD();
});

$("togAnchor")?.addEventListener("click", () => {
  state.anchorOn = !state.anchorOn;
  spatialAnchor.enabled = state.anchorOn;
  if (!state.anchorOn) spatialAnchor.reset(followCam);
  else if (state.mode === "truck" && state.camActive) {
    const sp = tableToScreen(truck.x, truck.z, 0);
    spatialAnchor.pinAt(sp.x, sp.y, videoEl, state.camFacing === "user", followCam);
  }
  updateHUD();
});

$("btnSizeDown")?.addEventListener("click", () => {
  state.sizeMul = Math.max(0.55, +(state.sizeMul - 0.15).toFixed(2));
  if (state.mode === "truck" || state.mode === "transform") {
    truck.scale = getIdealTruckScale();
    syncTruckMesh(1, 1);
  }
  updateHUD();
});
$("btnSizeUp")?.addEventListener("click", () => {
  state.sizeMul = Math.min(1.65, +(state.sizeMul + 0.15).toFixed(2));
  if (state.mode === "truck" || state.mode === "transform") {
    truck.scale = getIdealTruckScale();
    syncTruckMesh(1, 1);
  }
  updateHUD();
});

$("btnSpeedDown")?.addEventListener("click", () => {
  state.speedLevel = Math.max(1, state.speedLevel - 1);
  if (navigator.vibrate) try { navigator.vibrate(10); } catch (_e) {}
  if (state.cruiseOn || state.driveKeys.drive || state.driveKeys.boost) truck.drive(state.driveKeys.boost);
  else if (state.driveKeys.reverse) truck.reverse();
  updateHUD();
});
$("btnSpeedUp")?.addEventListener("click", () => {
  state.speedLevel = Math.min(4, state.speedLevel + 1);
  if (navigator.vibrate) try { navigator.vibrate(10); } catch (_e) {}
  if (state.cruiseOn || state.driveKeys.drive || state.driveKeys.boost) truck.drive(state.driveKeys.boost);
  else if (state.driveKeys.reverse) truck.reverse();
  updateHUD();
});

$("btnCruise")?.addEventListener("click", () => {
  state.cruiseOn = !state.cruiseOn;
  state.autoDriveOrigin = null;
  if (!state.cruiseOn) truck.stop();
  updateHUD();
});

$("btnSmartEvade")?.addEventListener("click", () => {
  state.evadeSide = obstacle.side;
  state.evadeTimer = 1.65;
  state.cruiseOn = false;
  state.autoDriveOrigin = null;
});

// Garage & Settings Sheets (mutually exclusive)
const setGarage = (open) => {
  if (open) setSheet(false);
  garageSheet?.classList.toggle("open", open);
  garageBackdrop?.classList.toggle("open", open);
};
const setSheet = (open) => {
  if (open) {
    garageSheet?.classList.remove("open");
    garageBackdrop?.classList.remove("open");
  }
  sheet?.classList.toggle("open", open);
  sheetBackdrop?.classList.toggle("open", open);
};

$("btnGarage")?.addEventListener("click", () => setGarage(!garageSheet?.classList.contains("open")));
$("btnCloseGarage")?.addEventListener("click", () => setGarage(false));
garageBackdrop?.addEventListener("click", () => setGarage(false));

$("btnMenu")?.addEventListener("click", () => setSheet(!sheet?.classList.contains("open")));
$("btnCloseSheet")?.addEventListener("click", () => setSheet(false));
sheetBackdrop?.addEventListener("click", () => setSheet(false));

$("togRoad")?.addEventListener("click", () => {
  state.roadOn = !state.roadOn;
  worldRoad.setVisible(state.roadOn);
  if (state.roadOn && state.mode === "truck") worldRoad.resetAt(truck.x, truck.z, truck.heading);
  else worldRoad.clear();
  updateHUD();
});
$("togProps")?.addEventListener("click", () => {
  state.propsOn = !state.propsOn;
  worldProps.setVisible(state.propsOn);
  if (state.propsOn && state.mode === "truck") worldProps.resetAt(truck.x, truck.z, truck.heading);
  else worldProps.clear();
  updateHUD();
});
$("togObstacle")?.addEventListener("click", () => {
  state.obsOn = !state.obsOn;
  if (!state.obsOn) obstacle.reset();
  updateHUD();
});
$("togHand")?.addEventListener("click", () => toggleHandTracking());

// Reliable Multi-Touch Pointer Events for all [data-drive] controls (arrows, pedals, REV)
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
    soundEngine.unlock();
    if (state.mode === "truck") truck.jump();
    else spawnInstantTruck();
  } else if ((ev.key === "j" || ev.key === "J") && !ev.repeat) {
    if (state.mode === "truck") truck.jump();
  } else if ((ev.key === "r" || ev.key === "R") && !ev.repeat) {
    resetToDrawMode();
  } else if ((ev.key === "g" || ev.key === "G") && !ev.repeat) {
    setGarage(!garageSheet?.classList.contains("open"));
  } else if ((ev.key === "c" || ev.key === "C") && !ev.repeat) {
    sketch.clear();
    updateHUD();
  } else if ((ev.key === "z" || ev.key === "Z") && !ev.repeat) {
    sketch.undo();
    updateHUD();
  } else if ((ev.key === "+" || ev.key === "=") && !ev.repeat) {
    state.speedLevel = Math.min(4, state.speedLevel + 1);
    updateHUD();
  } else if (ev.key === "-" && !ev.repeat) {
    state.speedLevel = Math.max(1, state.speedLevel - 1);
    updateHUD();
  } else if ((ev.key === "h" || ev.key === "H") && !ev.repeat) {
    soundEngine.setHorn(true);
  } else if ((ev.key === "l" || ev.key === "L") && !ev.repeat) {
    setLightsEnabled(!state.lightsOn);
  }
});
window.addEventListener("keyup", (ev) => {
  if (KEY_MAP[ev.key]) state.driveKeys[KEY_MAP[ev.key]] = false;
  if (ev.key === "h" || ev.key === "H") soundEngine.setHorn(false);
});

// =========================================================================
// Native Refresh-Rate Loop (60 / 90 / 120 / 144 Hz!)
// =========================================================================
let hudTick = 0;
function loop(nowMs) {
  requestAnimationFrame(loop);

  const rawDt = Math.max(0.001, (nowMs - state.lastFrameTime) / 1000);
  state.lastFrameTime = nowMs;
  const dt = Math.min(rawDt, 0.033);
  state.fpsSmooth = state.fpsSmooth * 0.92 + (1 / rawDt) * 0.08;

  // Async throttled hand tracking (~30 Hz)
  processHandTracking(nowMs);

  // Update monocular spatial anchor offset if enabled & camera is live
  if (state.camActive && state.mode === "truck") {
    spatialAnchor.update(videoEl, state.camFacing === "user", true, followCam, getVisibleFloorSpan());
  }

  // Advance persistent world-space vehicle physics & dynamic 3D road
  updateDriving(dt);

  // Follow camera stays centered smoothly; keep real camera floor completely open!
  followCam.update(dt, truck, state.mode);

  // Redraw demo world-space perspective grid scrolling smoothly under camera
  if (!state.camActive) drawFallbackTable();

  // Optional tabletop obstacle scan (~10 Hz)
  if (nowMs - state.obsTickTime >= 95) {
    state.obsTickTime = nowMs;
    obstacle.update();
  }

  coins.update(dt, nowMs / 1000);
  soundEngine.updateEngine(truck.speed, truck.isDrifting, state.driveKeys.boost || state.boostPadTimer > 0, state.mode === "truck");
  skidMarks.update(dt);
  updateDust(dt);
  renderOverlay(dt, nowMs / 1000);
  renderer.render(scene, camera);

  // Lightweight DOM telemetry at ~6 Hz
  if (nowMs - hudTick >= 160) {
    hudTick = nowMs;
    const hz = Math.round(state.fpsSmooth);
    const fpsEl = $("stFps");
    if (fpsEl) fpsEl.textContent = `${hz} Hz`;
    if (state.mode === "truck") updateHUD();
  }
}

updateHUD();
requestAnimationFrame(loop);
