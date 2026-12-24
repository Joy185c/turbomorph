/**
 * TURBOMORPH — Dynamic Camera Follow, Persistent World Space & Spatial Tracking System
 *
 * Coordinate Separation:
 *   1. WORLD SPACE (Y = 0 floor plane): Permanent vehicle position (x, z, heading).
 *      Never derived from or clamped to screen pixels.
 *   2. VEHICLE SPACE: Local forward (+-Z), right (+X), up (+Y) attached to the car transform.
 *   3. CAMERA SPACE: Smooth third-person follow camera tracking the vehicle within a
 *      configurable comfort region on screen, with velocity look-ahead & smooth damping.
 *   4. SCREEN SPACE: Projected pixels (only used for HUD overlays & initial drawing input).
 */
import * as THREE from "three";

// =========================================================================
// Configurable Follow Camera & Spatial Anchor Defaults
// =========================================================================
export const WORLD_CONFIG = {
  // Smooth third-person follow camera offsets relative to vehicle in world space
  followHeightPortrait: 11.8,
  followDistPortrait: 19.2,
  followHeightLandscape: 10.6,
  followDistLandscape: 16.8,
  lookAheadDistance: 4.2,       // Shifts target forward along vehicle velocity
  lookAheadSmooth: 5.5,
  followDamping: 4.8,           // Higher = tighter camera follow, lower = softer cinematic glide
  comfortMarginX: 0.24,         // Normalized screen comfort band [margin .. 1 - margin]
  comfortMarginY: 0.24,
  reconcileRate: 3.5,           // Smooth recovery speed after temporary tracking loss
  roadSegmentSpacing: 3.6,      // World units between dynamic 3D road tiles
  roadSegmentWidth: 5.8,
  roadMaxSegments: 36,          // Recycles older road tiles behind the vehicle
};

// =========================================================================
// Smooth Third-Person Follow Camera (keeps vehicle inside comfort viewport)
// =========================================================================
export class FollowCameraController {
  constructor(camera) {
    this.camera = camera;
    this.targetWorld = new THREE.Vector3(0, 0, -1.5);
    this.lookAheadVec = new THREE.Vector3(0, 0, 0);
    this.camPos = new THREE.Vector3(0, 11.2, 18.0);
    this.anchorOffset = new THREE.Vector3(0, 0, 0);      // From physical camera tracking
    this.anchorTarget = new THREE.Vector3(0, 0, 0);
    this.lastReliableWorld = new THREE.Vector3(0, 0, -2);
    this.trackingLost = false;
    this.isLandscape = false;
    this.shakeAmt = 0;
    this._projTmp = new THREE.Vector3();
    this._desiredCam = new THREE.Vector3();
    this._desiredTarget = new THREE.Vector3();
    this.updateProjection();
  }

  updateProjection() {
    const w = window.innerWidth;
    const h = Math.max(window.innerHeight, 1);
    const aspect = w / h;
    const land = window.matchMedia
      ? window.matchMedia("(orientation: landscape)").matches || aspect > 1.08
      : aspect > 1.08;
    this.isLandscape = land;
    document.body.classList.toggle("is-landscape", land);

    this.camera.aspect = aspect;
    if (!land) {
      // Portrait phone: ~58° horizontal FOV matching a real smartphone rear lens
      const hfovRad = (58 * Math.PI) / 180;
      const vfovDeg = (2 * Math.atan(Math.tan(hfovRad / 2) / Math.max(aspect, 0.35)) * 180) / Math.PI;
      this.camera.fov = Math.max(48, Math.min(82, vfovDeg));
    } else {
      this.camera.fov = aspect > 1.85 ? 42 : 46;
    }
    this.camera.updateProjectionMatrix();
  }

  snapTo(worldX, worldZ) {
    this.targetWorld.set(worldX, 0, worldZ);
    this.lookAheadVec.set(0, 0, 0);
    this.lastReliableWorld.set(worldX, 0, worldZ);
    const h = this.isLandscape ? WORLD_CONFIG.followHeightLandscape : WORLD_CONFIG.followHeightPortrait;
    const d = this.isLandscape ? WORLD_CONFIG.followDistLandscape : WORLD_CONFIG.followDistPortrait;
    this.camPos.set(worldX, h, worldZ + d);
    this.camera.position.copy(this.camPos);
    this.camera.lookAt(this.targetWorld);
  }

  /**
   * Computes whether the vehicle's current screen projection is drifting outside
   * the configured comfort zone [comfortMargin .. 1 - comfortMargin].
   */
  isOutsideComfortRegion(worldX, worldY, worldZ) {
    this._projTmp.set(worldX, worldY, worldZ).project(this.camera);
    const nx = this._projTmp.x * 0.5 + 0.5;
    const ny = -this._projTmp.y * 0.5 + 0.5;
    const mx = WORLD_CONFIG.comfortMarginX;
    const my = WORLD_CONFIG.comfortMarginY;
    return nx < mx || nx > 1 - mx || ny < my || ny > 1 - my || this._projTmp.z > 1;
  }

  /**
   * Updates camera transform each frame in WORLD space without altering the vehicle's
   * permanent world position.
   */
  update(dt, vehicle, activeMode) {
    const height = this.isLandscape ? WORLD_CONFIG.followHeightLandscape : WORLD_CONFIG.followHeightPortrait;
    const dist = this.isLandscape ? WORLD_CONFIG.followDistLandscape : WORLD_CONFIG.followDistPortrait;

    if (activeMode !== "truck" && activeMode !== "transform") {
      // Static calm framing while drawing
      this._desiredTarget.set(0, 0, -1.5);
      this._desiredCam.set(0, height, -1.5 + dist);
    } else {
      // 1. Velocity-based look-ahead keeps upcoming road & coins clearly visible
      const f = vehicle.forwardVec();
      const speedRatio = Math.max(-0.5, Math.min(1.2, vehicle.speed / Math.max(vehicle.maxSpeed, 1)));
      const laDist = WORLD_CONFIG.lookAheadDistance * speedRatio;
      const laLerp = Math.min(1, dt * WORLD_CONFIG.lookAheadSmooth);
      this.lookAheadVec.x += (f.x * laDist - this.lookAheadVec.x) * laLerp;
      this.lookAheadVec.z += (f.z * laDist - this.lookAheadVec.z) * laLerp;

      // 2. Always preserve vehicle inside comfortable screen region smoothly
      const out = this.isOutsideComfortRegion(vehicle.x, vehicle.y || 0, vehicle.z);
      const followRate = out ? WORLD_CONFIG.followDamping * 1.85 : WORLD_CONFIG.followDamping;
      const tLerp = Math.min(1, dt * followRate);

      // Reconcile smoothly if tracking just recovered (zero sudden teleportation)
      const recLerp = Math.min(1, dt * WORLD_CONFIG.reconcileRate);
      this.anchorOffset.lerp(this.anchorTarget, this.trackingLost ? 0.04 : recLerp);

      this._desiredTarget.set(
        vehicle.x + this.lookAheadVec.x,
        Math.max(0, (vehicle.y || 0) * 0.35),
        vehicle.z + this.lookAheadVec.z
      );
      this.targetWorld.lerp(this._desiredTarget, tLerp);

      // Camera orbits gently behind & above the vehicle's world position (true open-world follow!)
      this._desiredCam.set(
        this.targetWorld.x + this.anchorOffset.x,
        height,
        this.targetWorld.z + dist + this.anchorOffset.z
      );
      this.lastReliableWorld.set(vehicle.x, 0, vehicle.z);
    }

    const cLerp = Math.min(1, dt * (WORLD_CONFIG.followDamping * 1.15));
    this.camPos.lerp(this._desiredCam, cLerp);

    // Subtle micro shake on high-speed impact
    if (this.shakeAmt > 0.01) this.shakeAmt = Math.max(0, this.shakeAmt - dt * 3.8);
    const sx = this.shakeAmt > 0.01 ? (Math.random() - 0.5) * this.shakeAmt : 0;
    const sy = this.shakeAmt > 0.01 ? (Math.random() - 0.5) * this.shakeAmt * 0.65 : 0;

    this.camera.position.set(this.camPos.x + sx, this.camPos.y + sy, this.camPos.z);
    this.camera.lookAt(
      this.targetWorld.x + this.anchorOffset.x * 0.55 + sx * 0.4,
      this.targetWorld.y,
      this.targetWorld.z + this.anchorOffset.z * 0.55
    );
  }
}

// =========================================================================
// Dynamic World-Space 3D Road System (Extends endlessly ahead of the car!)
// =========================================================================
export class DynamicWorldRoad {
  constructor(scene) {
    this.scene = scene;
    this.visible = true;
    this.group = new THREE.Group();
    this.scene.add(this.group);
    this.segments = [];
    this.lastX = 0;
    this.lastZ = 0;
    this.lastHeading = 0;
    this.initialized = false;

    this._tileGeo = new THREE.PlaneGeometry(WORLD_CONFIG.roadSegmentWidth, WORLD_CONFIG.roadSegmentSpacing + 0.06);
    this._tileGeo.rotateX(-Math.PI / 2);

    this._tileMat = this._makeRoadTextureMat();
  }

  _makeRoadTextureMat() {
    const c = document.createElement("canvas");
    c.width = 256;
    c.height = 128;
    const g = c.getContext("2d");

    // Semi-transparent racing lane surface (subtle, lets real countertop texture shine through!)
    g.fillStyle = "rgba(18, 28, 38, 0.24)";
    g.fillRect(0, 0, 256, 128);

    // Crisp electric-cyan outer lane boundaries
    g.fillStyle = "rgba(0, 168, 255, 0.72)";
    g.fillRect(6, 0, 8, 128);
    g.fillRect(242, 0, 8, 128);

    // Center dashed guideline + subtle chevron
    g.fillStyle = "rgba(255, 255, 255, 0.42)";
    g.fillRect(123, 18, 10, 48);

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return new THREE.MeshBasicMaterial({
      map: tex,
      transparent: true,
      depthWrite: false,
      opacity: 0.85,
    });
  }

  setVisible(on) {
    this.visible = on;
    this.group.visible = on;
  }

  clear() {
    for (const s of this.segments) this.group.remove(s.mesh);
    this.segments = [];
    this.initialized = false;
  }

  resetAt(x, z, heading) {
    this.clear();
    this.lastX = x;
    this.lastZ = z;
    this.lastHeading = heading;
    this.initialized = true;
    // Seed initial road segments right beneath and ahead of spawn
    for (let i = -1; i < 8; i++) {
      const fx = -Math.sin(heading);
      const fz = -Math.cos(heading);
      const sx = x + fx * i * WORLD_CONFIG.roadSegmentSpacing;
      const sz = z + fz * i * WORLD_CONFIG.roadSegmentSpacing;
      this._spawnSegment(sx, sz, heading);
    }
    this.lastX = x + -Math.sin(heading) * 7 * WORLD_CONFIG.roadSegmentSpacing;
    this.lastZ = z + -Math.cos(heading) * 7 * WORLD_CONFIG.roadSegmentSpacing;
  }

  _spawnSegment(wx, wz, heading) {
    const mesh = new THREE.Mesh(this._tileGeo, this._tileMat);
    mesh.position.set(wx, 0.012, wz);
    mesh.rotation.y = heading;
    this.group.add(mesh);
    this.segments.push({ mesh, x: wx, z: wz, heading });
    if (this.segments.length > WORLD_CONFIG.roadMaxSegments) {
      const old = this.segments.shift();
      this.group.remove(old.mesh);
    }
  }

  update(vehicle) {
    if (!this.visible) return;
    if (!this.initialized) {
      this.resetAt(vehicle.x, vehicle.z, vehicle.heading);
      return;
    }

    const spacing = WORLD_CONFIG.roadSegmentSpacing;
    const fx = -Math.sin(vehicle.heading);
    const fz = -Math.cos(vehicle.heading);

    // Ensure there is always a seamless non-overlapping tile beneath the car
    const nearestUnder = this.segments.reduce(
      (minD, s) => Math.min(minD, Math.hypot(s.x - vehicle.x, s.z - vehicle.z)),
      Infinity
    );
    if (nearestUnder > spacing * 0.92) {
      this._spawnSegment(vehicle.x, vehicle.z, vehicle.heading);
      this.lastX = vehicle.x;
      this.lastZ = vehicle.z;
    }

    // Extend clean non-overlapping road tiles out to 7 segments ahead of the car
    for (let step = 1; step <= 7; step++) {
      const tx = vehicle.x + fx * (step * spacing);
      const tz = vehicle.z + fz * (step * spacing);
      let tooClose = false;
      for (let i = 0; i < this.segments.length; i++) {
        const s = this.segments[i];
        if (Math.hypot(s.x - tx, s.z - tz) < spacing * 0.72) {
          tooClose = true;
          break;
        }
      }
      if (!tooClose) {
        this._spawnSegment(tx, tz, vehicle.heading);
        this.lastX = tx;
        this.lastZ = tz;
        this.lastHeading = vehicle.heading;
      }
    }
  }
}

// =========================================================================
// Monocular Floor Spatial Anchor Tracker (confidence-gated + zero jitter)
// =========================================================================
export class SpatialAnchorTracker {
  constructor() {
    this.canvas = document.createElement("canvas");
    this.canvas.width = 160;
    this.canvas.height = 90;
    this.ctx = this.canvas.getContext("2d", { willReadFrequently: true });
    this.grayBuf = new Uint8Array(160 * 90);
    this.template = null;
    this.patchSize = 18;
    this.tx = 80;
    this.ty = 45;
    this.enabled = true;
    this.pinScreen = null;
    this.pulseAt = 0;
    this.confidence = 0;      // 0..1 tracking quality
    this.lostFrames = 0;
  }

  _captureGray(videoEl, mirrored) {
    if (!videoEl || videoEl.videoWidth === 0) return false;
    this.ctx.save();
    if (mirrored) {
      this.ctx.translate(160, 0);
      this.ctx.scale(-1, 1);
    }
    this.ctx.drawImage(videoEl, 0, 0, 160, 90);
    this.ctx.restore();
    const d = this.ctx.getImageData(0, 0, 160, 90).data;
    const g = this.grayBuf;
    for (let i = 0, p = 0; i < d.length; i += 4, p++) {
      g[p] = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
    }
    return true;
  }

  pinAt(screenX, screenY, videoEl, mirrored, followCam) {
    this.pinScreen = { x: screenX, y: screenY };
    this.pulseAt = performance.now();
    this.lostFrames = 0;
    followCam.anchorTarget.set(0, 0, 0);
    followCam.anchorOffset.set(0, 0, 0);
    followCam.trackingLost = false;

    if (!this.enabled || !this._captureGray(videoEl, mirrored)) {
      this.template = null;
      this.confidence = 0;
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
    this.confidence = 1;
  }

  reset(followCam) {
    this.template = null;
    this.pinScreen = null;
    this.confidence = 0;
    this.lostFrames = 0;
    if (followCam) {
      followCam.anchorTarget.set(0, 0, 0);
      followCam.anchorOffset.set(0, 0, 0);
      followCam.trackingLost = false;
    }
  }

  update(videoEl, mirrored, active, followCam, visibleSpan) {
    if (!this.enabled || !active || !this.template || !this._captureGray(videoEl, mirrored)) {
      followCam.trackingLost = false;
      return;
    }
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
    let tMean = 0;
    for (let i = 0; i < tmpl.length; i++) tMean += tmpl[i];
    tMean /= tmpl.length;
    let tVar = 0;
    for (let i = 0; i < tmpl.length; i++) tVar += (tmpl[i] - tMean) ** 2;
    const tStd = Math.sqrt(tVar / tmpl.length);

    if (avgErr < 22 && tStd > 9) {
      this.lostFrames = 0;
      this.confidence = Math.max(0, Math.min(1, 1 - avgErr / 28));
      followCam.trackingLost = false;
      const mdx = bestX - this.tx;
      const mdy = bestY - this.ty;
      if (Math.abs(mdx) >= 2 || Math.abs(mdy) >= 2) {
        followCam.anchorTarget.x = Math.max(-5.5, Math.min(5.5, followCam.anchorTarget.x - (mdx / 160) * visibleSpan * 0.65));
        followCam.anchorTarget.z = Math.max(-4.5, Math.min(4.5, followCam.anchorTarget.z - (mdy / 90) * visibleSpan * 0.45));
      }
      this.tx = bestX;
      this.ty = bestY;
      let idx = 0;
      for (let y = -half; y < half; y++) {
        for (let x = -half; x < half; x++) {
          tmpl[idx] = (tmpl[idx] * 7 + g[(bestY + y) * 160 + (bestX + x)]) >> 3;
          idx++;
        }
      }
    } else {
      // Temporary tracking loss: preserve last reliable transform, gently decay offset (no teleport!)
      this.lostFrames++;
      this.confidence = Math.max(0, this.confidence - 0.12);
      followCam.trackingLost = this.lostFrames > 4;
      followCam.anchorTarget.multiplyScalar(0.96);
    }
  }
}
