/**
 * Standalone Automated Physics Tests for ROOM RACER / TURBO AR (`crawler_physics.js`)
 * Tests each requirement SEPARATELY:
 *   1. Independent 4-wheel suspension articulation
 *   2. Realistic sequential stair climbing (front wheels first -> pitch up -> rear wheels -> level out)
 *   3. Obstacle traversal intelligence classification
 *   4. High-speed collision recoil, pitch shock & damage
 *   5. Physics-driven rollover & upright recovery
 */
import assert from "node:assert/strict";
import { CrawlerPhysics, TerrainField } from "../web/crawler_physics.js";
import { classifyObstacle } from "../web/crawler_physics.js";

const dt = 1 / 60;

// -------------------------------------------------------------------------
// Test 1: Independent Wheel Articulation (single rock under FL only!)
// -------------------------------------------------------------------------
{
  const terrain = new TerrainField();
  const sim = new CrawlerPhysics();
  sim.reset(0, 0, 0, 1.0); // facing -Z
  // Place small rock ONLY under Front-Left wheel (lx=-1.48, lz=-1.55 -> world x=-1.48, z=-1.55)
  terrain.addBox(-1.48, -1.55, 1.4, 1.4, 0.52, "rock");
  for (let i = 0; i < 45; i++) sim.step(dt, terrain, { coasting: true });

  const [fl, fr, rl, rr] = sim.wheels;
  assert.ok(fl.contactHeight > 0.35, `Expected FL lifted by rock, got ${fl.contactHeight}`);
  assert.ok(fr.contactHeight < 0.05, `Expected FR flat on floor, got ${fr.contactHeight}`);
  assert.ok(rl.contactHeight < 0.05, `Expected RL flat on floor, got ${rl.contactHeight}`);
  assert.ok(rr.contactHeight < 0.05, `Expected RR flat on floor, got ${rr.contactHeight}`);
  assert.ok(sim.roll > 0.04, `Expected chassis roll from single-wheel rock, got ${sim.roll}`);
  assert.ok(sim.pitch > 0.02, `Expected slight nose-up pitch from FL rock, got ${sim.pitch}`);
  console.log("PASS Test 1 — Independent 4-wheel articulation:", {
    flH: +fl.contactHeight.toFixed(2),
    frH: +fr.contactHeight.toFixed(2),
    rollDeg: +(sim.roll * 180 / Math.PI).toFixed(1),
    pitchDeg: +(sim.pitch * 180 / Math.PI).toFixed(1),
  });
}

// -------------------------------------------------------------------------
// Test 2: Sequential Stair Climbing (Front wheels BEFORE rear, pitch UP, then level!)
// -------------------------------------------------------------------------
{
  const terrain = new TerrainField();
  // 4 climbable steps facing -Z
  for (let i = 0; i < 4; i++) terrain.addBox(0, -(4.5 + i * 2.4), 5.6, 2.5, 0.42 * (i + 1), "step");
  terrain.addBox(0, -(4.5 + 4 * 2.4 + 1.5), 6.0, 6.0, 1.68, "step");

  const sim = new CrawlerPhysics();
  sim.reset(0, 0, 0, 1.0);
  sim.targetSpeed = 7.0;

  let frontFirstTick = null;
  let rearFirstTick = null;
  let maxPitchDeg = 0;
  for (let i = 0; i < 200; i++) {
    // Coast smoothly onto the elevated top platform to verify it stabilizes flat!
    if (sim.z < -12.8) sim.targetSpeed = 0;
    sim.step(dt, terrain);
    const [fl, , rl] = sim.wheels;
    if (frontFirstTick === null && fl.contactHeight > 0.15) frontFirstTick = i;
    if (rearFirstTick === null && rl.contactHeight > 0.15) rearFirstTick = i;
    maxPitchDeg = Math.max(maxPitchDeg, (sim.pitch * 180) / Math.PI);
  }
  const finalPitchDeg = Math.abs((sim.pitch * 180) / Math.PI);
  assert.ok(frontFirstTick !== null && rearFirstTick !== null, "Both axles must climb stairs");
  assert.ok(frontFirstTick < rearFirstTick, `Front must contact step BEFORE rear (${frontFirstTick} vs ${rearFirstTick})`);
  assert.ok(maxPitchDeg > 5.0, `Expected upward chassis pitch while climbing, got ${maxPitchDeg}`);
  assert.ok(sim.y > 1.35, `Expected chassis to reach elevated top platform, got y=${sim.y}`);
  assert.ok(finalPitchDeg < 6.0, `Expected chassis to level out on top platform, got ${finalPitchDeg}`);
  console.log("PASS Test 2 — Sequential stair climbing:", {
    frontFirstTick,
    rearFirstTick,
    maxPitchDeg: +maxPitchDeg.toFixed(1),
    finalY: +sim.y.toFixed(2),
    finalPitchDeg: +finalPitchDeg.toFixed(1),
  });
}

// -------------------------------------------------------------------------
// Test 3: Obstacle Traversal Intelligence
// -------------------------------------------------------------------------
{
  const lowStep = new TerrainField();
  lowStep.addBox(0, -3.5, 4.0, 1.8, 0.42, "step");
  const r1 = classifyObstacle(lowStep, 0, 0, 0, 1.0);
  assert.equal(r1.action, "climb_over", `Expected climb_over, got ${r1.action}`);

  const sideWall = new TerrainField();
  sideWall.addBox(0, -3.6, 2.8, 1.6, 2.4, "wall");
  const r2 = classifyObstacle(sideWall, 0, 0, 0, 1.0);
  assert.equal(r2.action, "drive_around", `Expected drive_around, got ${r2.action}`);
  assert.ok(r2.side === "left" || r2.side === "right");

  const fullWall = new TerrainField();
  fullWall.addBox(0, -3.6, 12.0, 1.6, 2.8, "wall");
  const r3 = classifyObstacle(fullWall, 0, 0, 0, 1.0);
  assert.ok(r3.action === "stop" || r3.action === "reverse", `Expected stop/reverse, got ${r3.action}`);
  console.log("PASS Test 3 — Obstacle traversal AI:", { lowStep: r1.action, sideWall: r2.action + ":" + r2.side, fullWall: r3.action });
}

// -------------------------------------------------------------------------
// Test 4: High-Speed Wall Collision (Recoil, Vibration, Damage!)
// -------------------------------------------------------------------------
{
  const wall = new TerrainField();
  wall.addBox(0, -6.5, 8.0, 1.6, 3.0, "wall");
  const sim = new CrawlerPhysics();
  sim.reset(0, 0, 0, 1.0);
  sim.targetSpeed = 12.0;

  let hitEv = null;
  for (let i = 0; i < 120; i++) {
    const evs = sim.step(dt, wall);
    const imp = evs.find((e) => e.type === "impact");
    if (imp) { hitEv = imp; break; }
  }
  assert.ok(hitEv, "Expected collision impact event against tall wall");
  assert.ok(sim.speed < 0, `Expected rebound recoil velocity, got ${sim.speed}`);
  assert.ok(sim.damage > 0.05, `Expected cumulative structural damage, got ${sim.damage}`);
  assert.ok(sim.vibration > 0.2, `Expected chassis vibration shock, got ${sim.vibration}`);
  console.log("PASS Test 4 — Collision response & damage:", {
    impactForce: +hitEv.force.toFixed(2),
    reboundSpeed: +sim.speed.toFixed(2),
    damage: +sim.damage.toFixed(2),
  });
}

// -------------------------------------------------------------------------
// Test 5: Physics-Driven High-Speed Rollover & Recovery
// -------------------------------------------------------------------------
{
  const flat = new TerrainField();
  const sim = new CrawlerPhysics();
  sim.reset(0, 0, 0, 1.0);
  sim.targetSpeed = 13.8 * 1.45; // Gear 3 speed
  let rolled = false;
  for (let i = 0; i < 200; i++) {
    sim.steerTarget = i >= 90 ? 1.0 : 0.0;
    const evs = sim.step(dt, flat);
    if (evs.some((e) => e.type === "rollover")) { rolled = true; break; }
  }
  assert.ok(rolled && sim.isRolledOver, "Expected physics rollover under sustained excessive-speed full turn");
  sim.recover();
  assert.ok(!sim.isRolledOver && Math.abs(sim.roll) < 0.01, "Expected upright recovery");
  console.log("PASS Test 5 — Physics rollover & upright recovery: OK");
}

console.log("ALL 5 CRAWLER PHYSICS TESTS PASSED!");
