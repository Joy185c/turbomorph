/**
 * ROOM RACER / TURBO AR — Independent 4-Wheel Off-Road Physics Engine
 *
 * Strictly decoupled from rendering / DOM / Three.js so physics runs identically
 * in browser 60/120 Hz loops AND automated Node.js unit tests.
 *
 * Coordinate convention (matches glTF / Three.js Monster Truck):
 *   - Forward: -Z    Right: +X    Up: +Y
 *   - Wheels: FL (-x, -z), FR (+x, -z), RL (-x, +z), RR (+x, +z)
 */

export const WHEEL_LAYOUT = [
  { id: "FL", lx: -1.48, lz: -1.55, isFront: true, isLeft: true },
  { id: "FR", lx: 1.48, lz: -1.55, isFront: true, isLeft: false },
  { id: "RL", lx: -1.48, lz: 1.55, isFront: false, isLeft: true },
  { id: "RR", lx: 1.48, lz: 1.55, isFront: false, isLeft: false },
];

export const DEFAULT_CRAWLER_PARAMS = {
  mass: 1.0,
  gravity: 22.0,
  wheelRadius: 0.95,
  restLength: 0.72,        // Unloaded suspension travel
  maxCompression: 0.62,    // Bump-stop limit
  springK: 48.0,           // Per-wheel spring stiffness
  damperC: 6.4,            // Per-wheel rebound/compression damping
  antiRollK: 14.0,         // Axle sway-bar stiffness (keeps roll realistic, still articulates!)
  pitchInertia: 1.9,
  rollInertia: 1.45,
  cgHeight: 1.15,
  maxClimbFactor: 0.78,    // Max single-step height as fraction of wheelRadius
  wheelbase: 3.1,
  maxSpeed: 13.8,
  accel: 21.0,
  brake: 23.0,
};

/**
 * Modular Terrain Heightfield & Obstacle Geometry Field.
 * Holds real-world proxy blocks (stairs, rocks, impassable walls) in world (x, z) space.
 * When empty (pure real-camera floor mode), every point returns flat height y = 0.
 */
export class TerrainField {
  constructor() {
    this.boxes = []; // { x, z, hx, hz, h, kind: "step" | "rock" | "wall", yaw? }
  }

  clear() {
    this.boxes = [];
  }

  addBox(x, z, width, depth, height, kind = "step") {
    this.boxes.push({ x, z, hx: width * 0.5, hz: depth * 0.5, h: height, kind });
  }

  /**
   * Builds a clean test course anchored relative to the vehicle spawn pose:
   *  - 4-step climbable staircase straight ahead (each step within tire climb limit!)
   *  - Uneven alternating rock bumps to the left (tests independent wheel articulation!)
   *  - Tall impassable wall block to the right (tests collision, recoil & "drive_around" AI!)
   */
  buildTestCourse(originX, originZ, heading = -Math.PI / 2, scale = 1.0) {
    this.clear();
    const fx = -Math.sin(heading);
    const fz = -Math.cos(heading);
    const rx = Math.cos(heading);
    const rz = -Math.sin(heading);

    // Local helper: convert (forwardDist, rightDist) to world (x, z)
    const place = (fwd, lat, w, d, h, kind) => {
      const wx = originX + fx * fwd * scale + rx * lat * scale;
      const wz = originZ + fz * fwd * scale + rz * lat * scale;
      // Compute axis-aligned half-extents respecting heading (approx for cardinal headings)
      const cosA = Math.abs(Math.cos(heading));
      const sinA = Math.abs(Math.sin(heading));
      const ex = (w * cosA + d * sinA) * scale;
      const ez = (w * sinA + d * cosA) * scale;
      this.addBox(wx, wz, ex, ez, h * scale, kind);
    };

    // 1. 4-Step Climbable Staircase ahead (each riser = 0.42 * scale, well inside 0.78 * wheelRadius!)
    for (let i = 0; i < 4; i++) {
      place(6.5 + i * 2.4, 0, 5.4, 2.5, 0.42 * (i + 1), "step");
    }
    // Wide top landing platform so the truck stabilizes cleanly with all 4 wheels elevated!
    place(6.5 + 4 * 2.4 + 1.4, 0, 5.8, 5.2, 1.68, "step");

    // 2. Uneven Off-Road Articulation Bumps (left side)
    place(7.2, -5.8, 2.2, 2.0, 0.48, "rock");
    place(10.0, -4.4, 2.0, 2.0, 0.56, "rock");
    place(12.6, -6.1, 2.4, 2.2, 0.44, "rock");

    // 3. Tall Impassable Wall Block (right side — physically taller than max climb height!)
    place(10.5, 5.8, 4.4, 1.8, 2.8, "wall");
  }

  sampleHeight(wx, wz) {
    let bestH = 0;
    let kind = "floor";
    for (let i = 0; i < this.boxes.length; i++) {
      const b = this.boxes[i];
      if (Math.abs(wx - b.x) <= b.hx && Math.abs(wz - b.z) <= b.hz) {
        if (b.h > bestH) {
          bestH = b.h;
          kind = b.kind;
        }
      }
    }
    return { height: bestH, kind };
  }

  /**
   * Computes smoothed ground height underneath a circular tire footprint of radius `r`,
   * simulating the tire wrapping onto the leading edge of a step rather than teleporting.
   */
  sampleWheelContact(wx, wz, fwdX, fwdZ, wheelRadius, currentBaseH = 0) {
    const center = this.sampleHeight(wx, wz);
    const front = this.sampleHeight(wx + fwdX * wheelRadius * 0.42, wz + fwdZ * wheelRadius * 0.42);
    const rear = this.sampleHeight(wx - fwdX * wheelRadius * 0.42, wz - fwdZ * wheelRadius * 0.42);
    const maxStepH = Math.max(center.height, front.height, rear.height);
    const rise = maxStepH - currentBaseH;
    // Tall vertical wall above climbing capability stays reported as blocked
    if (rise > wheelRadius * 0.78 + 0.05) {
      return { height: center.height, blocked: true, blockHeight: maxStepH, kind: front.kind };
    }
    // Gradual leading-edge ramp contact as tire rolls up a climbable step riser
    const blended = Math.max(center.height, rear.height * 0.65, front.height * 0.85);
    return { height: blended, blocked: false, blockHeight: 0, kind: center.height >= front.height ? center.kind : front.kind };
  }
}

/**
 * Classifies obstacles ahead using multi-ray terrain/scene probing and recommends
 * a physically valid action ("climb_over" | "slow_down" | "drive_around" | "stop" | "reverse" | "clear").
 */
export function classifyObstacle(terrain, x, z, heading, scale = 1.0, params = DEFAULT_CRAWLER_PARAMS) {
  const maxClimb = params.wheelRadius * params.maxClimbFactor * scale;
  const fx = -Math.sin(heading);
  const fz = -Math.cos(heading);
  const rx = Math.cos(heading);
  const rz = -Math.sin(heading);
  const baseH = terrain.sampleHeight(x, z).height;

  const probe = (dist, lat) => {
    const s = terrain.sampleHeight(x + fx * dist * scale + rx * lat * scale, z + fz * dist * scale + rz * lat * scale);
    return { height: Math.max(0, s.height - baseH), kind: s.kind, dist };
  };

  let maxCenterH = 0;
  let nearestDist = Infinity;
  let nearestKind = "floor";
  for (let d = 1.6; d <= 5.2; d += 0.7) {
    const p = probe(d, 0);
    if (p.height > 0.08 && d < nearestDist) {
      nearestDist = d;
      nearestKind = p.kind;
    }
    if (p.height > maxCenterH) maxCenterH = p.height;
  }

  if (maxCenterH <= 0.08) {
    return { action: "clear", side: null, obstacleHeight: 0, distance: Infinity, traversable: true, label: "" };
  }

  // Check alternate left / right clearance lanes
  let leftMax = 0, rightMax = 0;
  for (let d = 1.8; d <= 4.8; d += 0.9) {
    leftMax = Math.max(leftMax, probe(d, -3.4).height);
    rightMax = Math.max(rightMax, probe(d, 3.4).height);
  }
  const leftClear = leftMax <= maxClimb;
  const rightClear = rightMax <= maxClimb;

  if (maxCenterH <= maxClimb * 0.65) {
    return {
      action: "climb_over",
      side: null,
      obstacleHeight: maxCenterH,
      distance: nearestDist,
      traversable: true,
      label: nearestKind === "step" ? "Step ahead — climbing" : "Low rock — climbable",
    };
  }
  if (maxCenterH <= maxClimb) {
    return {
      action: "slow_down",
      side: null,
      obstacleHeight: maxCenterH,
      distance: nearestDist,
      traversable: true,
      label: "Steep step — slow climb",
    };
  }
  if (leftClear || rightClear) {
    const side = leftClear && (!rightClear || leftMax <= rightMax) ? "left" : "right";
    return {
      action: "drive_around",
      side,
      obstacleHeight: maxCenterH,
      distance: nearestDist,
      traversable: false,
      label: `Too tall — steer ${side}`,
    };
  }
  return {
    action: nearestDist < 2.4 ? "reverse" : "stop",
    side: null,
    obstacleHeight: maxCenterH,
    distance: nearestDist,
    traversable: false,
    label: nearestDist < 2.4 ? "Blocked — reverse" : "Wall too tall — stop",
  };
}

/**
 * Full 4-Wheel Independent Rigid-Body Off-Road Crawler Simulation.
 * Completely independent of rendering / visual animation.
 */
export class CrawlerPhysics {
  constructor(params = {}) {
    this.params = { ...DEFAULT_CRAWLER_PARAMS, ...params };
    this.wheels = WHEEL_LAYOUT.map((spec) => ({
      ...spec,
      compression: 0,
      prevCompression: 0,
      compressionVel: 0,
      force: 0,
      contact: true,
      contactHeight: 0,
      slip: 0,
      spinAngle: 0,
      worldX: 0,
      worldZ: 0,
      visualOffsetY: 0, // Local wheel vertical offset relative to body rest position
    }));
    this.reset(0, -2, -Math.PI / 2, 1.0);
  }

  reset(x, z, heading, scale = 1.0) {
    this.x = x;
    this.y = 0;         // Chassis base elevation above Y=0
    this.z = z;
    this.vx = 0;
    this.vy = 0;
    this.vz = 0;
    this.heading = heading;
    this.yawRate = 0;
    this.pitch = 0;     // +pitch = nose UP (climbing stairs!)
    this.pitchVel = 0;
    this.roll = 0;      // +roll = leaning left/right
    this.rollVel = 0;
    this.scale = scale;

    this.speed = 0;
    this.targetSpeed = 0;
    this.steerTarget = 0;
    this.steerSmooth = 0;
    this.accelNow = 0;
    this.distance = 0;
    this.isDrifting = false;
    this.slipIntensity = 0;
    this.isRolledOver = false;
    this.rollCooldown = 0;
    this.damage = 0;        // 0..1 cumulative structural damage from real impacts
    this.vibration = 0;     // Decaying chassis vibration after collisions
    this.lastImpact = null; // { force, dirX, dirZ, kind }

    for (const w of this.wheels) {
      w.compression = 0.22;
      w.prevCompression = 0.22;
      w.compressionVel = 0;
      w.force = 0;
      w.contact = true;
      w.contactHeight = 0;
      w.slip = 0;
      w.spinAngle = 0;
      w.visualOffsetY = 0;
    }
  }

  forwardVec() {
    return { x: -Math.sin(this.heading), z: -Math.cos(this.heading) };
  }
  rightVec() {
    return { x: Math.cos(this.heading), z: -Math.sin(this.heading) };
  }

  recover() {
    this.isRolledOver = false;
    this.roll = 0;
    this.rollVel = 0;
    this.pitch = 0;
    this.pitchVel = 0;
    this.rollCooldown = 1.2;
    this.vx *= 0.2;
    this.vz *= 0.2;
    this.vy = 2.6;
    this.speed *= 0.2;
    this.yawRate = 0;
  }

  /**
   * Computes exact world-space contact position of each independent wheel.
   */
  updateWheelWorldPositions() {
    const f = this.forwardVec();
    const r = this.rightVec();
    const s = this.scale;
    for (const w of this.wheels) {
      // w.lz is -1.55 (front) or +1.55 (rear); forward is -Z -> multiply by -w.lz
      const fwdDist = -w.lz * s;
      const latDist = w.lx * s;
      w.worldX = this.x + f.x * fwdDist + r.x * latDist;
      w.worldZ = this.z + f.z * fwdDist + r.z * latDist;
    }
  }

  /**
   * Steps the independent 4-wheel suspension + rigid-body chassis solver forward by `dt`.
   * Returns events array: e.g. [{ type: "impact", force, kind }, { type: "rollover" }].
   */
  step(dt, terrain, controls = {}) {
    const events = [];
    const p = this.params;
    const s = this.scale;
    const coasting = !!controls.coasting;
    const handbrake = !!controls.handbrake;
    const trackingDamp = typeof controls.trackingDamp === "number" ? controls.trackingDamp : 1.0;

    if (this.rollCooldown > 0) this.rollCooldown = Math.max(0, this.rollCooldown - dt);
    if (this.vibration > 0) this.vibration = Math.max(0, this.vibration - dt * 5.0);
    this.lastImpact = null;

    const f0 = this.forwardVec();
    const r0 = this.rightVec();
    let vFwd = this.vx * f0.x + this.vz * f0.z;
    let vLat = this.vx * r0.x + this.vz * r0.z;
    const prevVFwd = vFwd;

    // ----- 1. Rolled-Over Slide Physics -----
    if (this.isRolledOver) {
      const slideDrag = 6.2;
      const mag = Math.hypot(this.vx, this.vz);
      if (mag > slideDrag * dt) {
        this.vx -= (this.vx / mag) * slideDrag * dt;
        this.vz -= (this.vz / mag) * slideDrag * dt;
      } else {
        this.vx = 0;
        this.vz = 0;
      }
      this.yawRate *= Math.max(0, 1 - dt * 4.5);
      const restRoll = Math.sign(this.roll || 1) * Math.PI * 0.52;
      this.rollVel += (restRoll - this.roll) * dt * 10;
      this.rollVel *= Math.max(0, 1 - dt * 5.2);
      this.roll += this.rollVel * dt;
      this.x += this.vx * dt;
      this.z += this.vz * dt;
      const floorH = terrain.sampleHeight(this.x, this.z).height;
      this.y += (floorH - this.y) * Math.min(1, dt * 12);
      this.speed = this.vx * f0.x + this.vz * f0.z;
      this.slipIntensity = Math.min(1, mag / 10);
      this.updateWheelWorldPositions();
      return events;
    }

    // ----- 2. Independent Wheel Ground Contact & Suspension Forces -----
    this.updateWheelWorldPositions();
    let blockedForce = 0;
    let blockedFront = false;
    let anyContactCount = 0;
    let netSupportY = 0;
    let frontTargetH = 0, rearTargetH = 0;
    let leftTargetH = 0, rightTargetH = 0;

    const restL = p.restLength * s;
    const maxComp = p.maxCompression * s;
    const wRad = p.wheelRadius * s;

    // Calculate each wheel's independent ground contact height
    for (const w of this.wheels) {
      const sample = terrain.sampleWheelContact(w.worldX, w.worldZ, f0.x, f0.z, wRad, w.contactHeight);
      if (sample.blocked && vFwd > 0.25 && w.isFront) {
        blockedFront = true;
        blockedForce = Math.max(blockedForce, Math.abs(vFwd));
      } else {
        // Tire climbs gradually (physics velocity-limited rise, never instant teleport!)
        const diffH = sample.height - w.contactHeight;
        if (diffH > 0) {
          const climbRate = Math.max(2.6, Math.abs(vFwd) * 1.45) * dt;
          w.contactHeight += Math.min(diffH, climbRate);
        } else {
          const dropRate = 9.0 * dt;
          w.contactHeight += Math.max(diffH, -dropRate);
        }
      }

      // Compute exact chassis attachment height at this wheel corner
      const attachH = this.y + (-w.lz * s) * Math.sin(this.pitch) + (-w.lx * s) * Math.sin(this.roll);
      const rawComp = (w.contactHeight + restL) - (attachH + restL);
      w.prevCompression = w.compression;
      if (rawComp > -0.04 * s) {
        w.contact = true;
        w.compression = Math.max(0, Math.min(maxComp, rawComp + restL * 0.28));
        anyContactCount++;
      } else {
        // Wheel airborne / drooped!
        w.contact = false;
        w.compression = 0;
      }
      w.compressionVel = (w.compression - w.prevCompression) / Math.max(dt, 1e-4);

      // Per-wheel spring-damper vertical force (only pushes UP, never sucks vehicle down)
      if (w.contact) {
        w.force = Math.max(0, p.springK * (w.compression / Math.max(s, 0.2)) - p.damperC * w.compressionVel);
      } else {
        w.force = 0;
      }
      // Visual offset relative to body neutral suspension height
      w.visualOffsetY = (w.compression / Math.max(s, 0.2)) * 0.65 - (w.contact ? 0 : 0.28);

      netSupportY += w.contactHeight;
      if (w.isFront) frontTargetH += w.contactHeight * 0.5;
      else rearTargetH += w.contactHeight * 0.5;
      if (w.isLeft) leftTargetH += w.contactHeight * 0.5;
      else rightTargetH += w.contactHeight * 0.5;
    }

    // Anti-roll sway bar forces across front & rear axles
    const [fl, fr, rl, rr] = this.wheels;
    const arbFront = p.antiRollK * (fl.compression - fr.compression);
    const arbRear = p.antiRollK * (rl.compression - rr.compression);
    if (fl.contact) fl.force = Math.max(0, fl.force + arbFront);
    if (fr.contact) fr.force = Math.max(0, fr.force - arbFront);
    if (rl.contact) rl.force = Math.max(0, rl.force + arbRear);
    if (rr.contact) rr.force = Math.max(0, rr.force - arbRear);

    // ----- 3. Impassable Obstacle Collision Response (Force, Recoil, Damage, Shock!) -----
    if (blockedFront && blockedForce > 1.0) {
      const recoil = Math.min(0.45, 0.2 + blockedForce / 24);
      vFwd = -blockedForce * recoil;
      this.pitchVel -= Math.min(4.2, blockedForce * 0.26); // realistic nose-impact jolt
      this.vy += Math.min(2.2, blockedForce * 0.14);       // slight rear wheel lift on hard impact
      this.vibration = Math.min(1.0, blockedForce / 10);
      const dmgAdd = Math.max(0, (blockedForce - 3.5) / 28);
      this.damage = Math.min(1.0, this.damage + dmgAdd);
      this.lastImpact = { force: blockedForce, dirX: -f0.x, dirZ: -f0.z, kind: "wall" };
      events.push({ type: "impact", force: blockedForce, kind: "wall" });
    }

    // ----- 4. Longitudinal Drive Traction (scaled by wheels actually touching ground!) -----
    const tractionRatio = anyContactCount > 0 ? Math.max(0.25, anyContactCount / 4) : 0;
    const slopeSin = Math.sin(this.pitch); // climbing uphill resists drive slightly!
    const slopeDrag = slopeSin * 6.5;

    if (anyContactCount === 0) {
      // Airborne: momentum coasts cleanly
      vFwd *= Math.max(0, 1 - dt * 0.15);
    } else if (coasting && !handbrake) {
      const drag = 3.0 + Math.abs(vFwd) * 0.36;
      vFwd -= Math.sign(vFwd) * Math.min(Math.abs(vFwd), drag * dt);
      vFwd -= slopeDrag * dt * 0.35;
    } else {
      const desired = this.targetSpeed * trackingDamp;
      const braking = handbrake || desired === 0 || vFwd * desired < 0;
      const topRef = Math.max(p.maxSpeed, 1);
      const speedFrac = Math.min(1, Math.abs(vFwd) / topRef);
      const torque = braking ? 1.0 : (1.30 - 0.50 * speedFrac);
      const rate = (braking ? p.brake : p.accel) * torque * tractionRatio;
      if (vFwd < desired) vFwd = Math.min(desired, vFwd + rate * dt - slopeDrag * dt * 0.25);
      else if (vFwd > desired) vFwd = Math.max(desired, vFwd - rate * dt);
    }
    this.accelNow = (vFwd - prevVFwd) / Math.max(dt, 1e-4);

    // ----- 5. Steering, Slip Angle & Lateral Grip -----
    const sRate = Math.abs(this.steerTarget) > Math.abs(this.steerSmooth) ? 13.0 : 15.0;
    const sDiff = this.steerTarget - this.steerSmooth;
    const sStep = sRate * dt;
    this.steerSmooth = Math.abs(sDiff) <= sStep ? this.steerTarget : this.steerSmooth + Math.sign(sDiff) * sStep;

    const drifting = anyContactCount >= 2 && handbrake && Math.abs(vFwd) > 2.0 && Math.abs(this.steerSmooth) > 0.2;
    this.isDrifting = drifting;

    const speedNorm = Math.min(1, Math.abs(vFwd) / 16);
    const maxSteerDeg = (drifting ? 46 : 40) * (1 - 0.12 * speedNorm);
    const wheelbase = Math.max(2.0, p.wheelbase * s * 0.80);
    const steerAng = (maxSteerDeg * Math.PI / 180) * this.steerSmooth;

    let targetYaw = 0;
    if (anyContactCount >= 2) {
      if (Math.abs(vFwd) > 0.12) targetYaw = (vFwd / wheelbase) * Math.tan(steerAng) * (drifting ? 1.88 : 1.38);
      else if (Math.abs(this.steerSmooth) > 0.18) targetYaw = this.steerSmooth * 2.85;
    }
    this.yawRate += (targetYaw - this.yawRate) * Math.min(1, dt * (drifting ? 6.5 : 10.5));
    this.heading += this.yawRate * dt;

    const peakLatGrip = (drifting ? 2.4 : (Math.abs(vFwd) > 15.0 ? 6.2 : 9.4)) * tractionRatio;
    const desiredVLat = -this.steerSmooth * Math.abs(vFwd) * (drifting ? 0.36 : 0.08);
    vLat += Math.max(-peakLatGrip * dt, Math.min(peakLatGrip * dt, desiredVLat - vLat));
    if (!drifting && anyContactCount > 0) vLat *= Math.max(0, 1 - dt * 5.0);

    const hardBrakeSlip = (anyContactCount >= 2 && handbrake && Math.abs(vFwd) > 2.6) ? Math.min(1, Math.abs(vFwd) / 11) : 0;
    const latSlip = Math.max(0, (Math.abs(vLat) - 1.1) / 4.2);
    this.slipIntensity = Math.min(1, Math.max(hardBrakeSlip, drifting ? 0.85 : 0, latSlip));

    // Recompose world-space velocity & integrate horizontal position
    const f = this.forwardVec();
    const r = this.rightVec();
    this.vx = f.x * vFwd + r.x * vLat;
    this.vz = f.z * vFwd + r.z * vLat;
    this.speed = vFwd;
    const nx = this.x + this.vx * dt;
    const nz = this.z + this.vz * dt;
    this.distance += Math.hypot(nx - this.x, nz - this.z);
    this.x = nx;
    this.z = nz;

    // ----- 6. Rigid-Body Vertical Heave, Pitch (Stair Climbing!) & Roll (Articulation + Rollover!) -----
    const targetAvgY = netSupportY / 4;
    const wheelHeightError = targetAvgY - this.y;
    const heaveAcc = wheelHeightError * 42.0 - this.vy * 8.2 + (anyContactCount === 0 ? -p.gravity : 0);
    this.vy += heaveAcc * dt;
    this.y += this.vy * dt;
    if (this.y < targetAvgY - 0.18 * s) {
      this.y = targetAvgY - 0.18 * s;
      if (this.vy < -2.0) {
        this.vibration = Math.min(1, Math.abs(this.vy) / 9);
        events.push({ type: "land", force: Math.abs(this.vy) });
      }
      this.vy = Math.max(0, this.vy);
    }

    // Natural pitch from FRONT vs REAR wheel contact elevation + acceleration squat/dive
    const wheelBaseW = Math.max(0.5, p.wheelbase * s);
    const trackW = Math.max(0.5, 2.96 * s);
    const terrainPitch = Math.atan2(frontTargetH - rearTargetH, wheelBaseW);
    const squatPitch = Math.max(-0.14, Math.min(0.14, this.accelNow * 0.008));
    const pitchTorque = (terrainPitch + squatPitch - this.pitch) * 32.0 - this.pitchVel * 6.8;
    this.pitchVel += (pitchTorque / p.pitchInertia) * dt;
    this.pitch = Math.max(-0.75, Math.min(0.75, this.pitch + this.pitchVel * dt));

    // Natural roll from LEFT vs RIGHT uneven wheel elevation + CoM lateral acceleration tipping torque
    const terrainRoll = Math.atan2(leftTargetH - rightTargetH, trackW);
    const maxTireLat = drifting ? 45 : 75;
    const aLat = Math.max(-maxTireLat, Math.min(maxTireLat, vFwd * this.yawRate));
    const ssf = 52.0;
    const speedFactor = Math.max(0, Math.min(1.5, (Math.abs(vFwd) - 13.5) / 6.0));
    const tipTorque = Math.sign(aLat) * Math.max(0, Math.abs(aLat) - ssf) * 0.42 * speedFactor;
    const restoring = -14.5 * Math.sin(this.roll - terrainRoll) - 4.0 * this.rollVel;
    this.rollVel += (restoring + (this.rollCooldown <= 0 ? tipTorque : 0) + aLat * 0.055) * dt;
    this.roll += this.rollVel * dt;

    if (this.rollCooldown <= 0 && Math.abs(this.roll - terrainRoll) >= 1.05 && Math.abs(vFwd) > 14.0) {
      this.isRolledOver = true;
      this.damage = Math.min(1.0, this.damage + 0.35);
      events.push({ type: "rollover" });
    }

    // Individual wheel spin (adds slight extra slip spin when drifting/climbing!)
    const dAngBase = (vFwd * dt) / Math.max(wRad, 0.1);
    for (const w of this.wheels) {
      w.slip = w.contact ? (this.slipIntensity * (w.isFront ? 0.35 : 1.0)) : 0.2;
      const slipBoost = w.isFront ? 1.0 : (1.0 + w.slip * 0.45);
      w.spinAngle += dAngBase * slipBoost;
    }

    this.updateWheelWorldPositions();
    return events;
  }
}
