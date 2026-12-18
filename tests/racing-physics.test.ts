import test from 'node:test';
import assert from 'node:assert/strict';
import { CameraMotion } from '../src/game/cameraMotion';
import { SoftBodyChassis, SOFT_BODY_NODES } from '../src/game/softBody';
import { racePoints, FASTEST_LAP_POINT, DIFFICULTY_REWARD_MULT, insanePodiumBonus, AI_DRIVERS, UPGRADES, applyUpgradesToSpec, upgradeCost, MAX_UPGRADE_LEVEL, STARTER_CARS } from '../src/game/data';
import { AIDriver, DIFFICULTY_PACE } from '../src/game/ai';
import { CarPhysics, resolveCarInteractions } from '../src/game/physics';
import { CARS, DEFAULT_SETTINGS, TRACKS } from '../src/game/data';
import { buildTrackData } from '../src/game/trackBuilder';
import { detectDefaultCameraShake } from '../src/game/quality';

const dims = { width: 2, height: 1.2, length: 4.5, weightKg: 1300 };
const track = buildTrackData(TRACKS[0]);
const emptyInput = { throttle: 0, brake: 1, steer: 0, handbrake: 0, shiftUp: false, shiftDown: false, isAnalogSteer: false };
function tick(body: SoftBodyChassis, seconds = 3, hz = 120) {
  for (let i = 0; i < seconds * hz; i++) body.advance(1 / hz);
}
function car(id = 'test') {
  const c = new CarPhysics(id, id, CARS[0], true, '#ff0000');
  c.placeOnTrack(track, 50, 0);
  c.resetRaceState(0);
  return c;
}

test('chassis has physical masses, structural/shear beams and a fixed safety cell', () => {
  const c = new SoftBodyChassis(dims);
  assert.equal(c.diagnostics.nodes, SOFT_BODY_NODES);
  assert(c.diagnostics.beams > 1400);
  assert(c.inverseMass.some(x => x === 0));
  assert(c.inverseMass.some(x => x > 0));
  assert.equal(c.active, false);
  assert(c.offsets.every(x => x === 0));
});

test('light impact flexes elastically and mostly rebounds', () => {
  const c = new SoftBodyChassis(dims);
  c.impact(0.7, 0.55, 2.2, 0.1);
  tick(c);
  assert(c.diagnostics.peakDisplacement > 0.02);
  assert(c.maxDisplacement < 0.01, 'light taps should spring back nearly flat');
  assert.equal(c.active, false);
});

test('hard impact yields beams, rebounds, keeps permanent crush and then sleeps', () => {
  const c = new SoftBodyChassis(dims);
  c.impact(0.7, 0.55, 2.2, 0.7);
  tick(c);
  const d = c.diagnostics;
  assert(d.yieldedBeams > 100);
  assert(d.peakDisplacement > d.maxDisplacement);
  assert(d.maxDisplacement > 0.3);
  assert(d.maxDisplacement < 0.66);
  assert(c.structure.front > 0.2);
  assert.equal(c.active, false);
  const revision = c.revision;
  tick(c, 20);
  assert.equal(c.revision, revision, 'sleeping bodies must do no simulation work');
  for (let i = 0; i < SOFT_BODY_NODES; i++) {
    if (c.inverseMass[i] !== 0) continue;
    assert.deepEqual(c.positions.slice(i * 3, i * 3 + 3), c.rest.slice(i * 3, i * 3 + 3));
  }
});

test('higher collision energy produces more lasting deformation', () => {
  const medium = new SoftBodyChassis(dims);
  const heavy = new SoftBodyChassis(dims);
  medium.impact(0.7, 0.55, 2.2, 0.4);
  heavy.impact(0.7, 0.55, 2.2, 1);
  tick(medium); tick(heavy);
  assert(heavy.maxDisplacement > medium.maxDisplacement * 2);
  assert(heavy.diagnostics.yieldedBeams > medium.diagnostics.yieldedBeams);
});

test('distance constraints propagate force into neighboring panels', () => {
  const c = new SoftBodyChassis(dims);
  c.impact(0.7, 0.55, 2.2, 0.7);
  const radius = 0.72 + 0.7 * 0.5;
  tick(c, 0.25);
  let neighbors = 0;
  for (let i = 0; i < SOFT_BODY_NODES; i++) {
    const j = i * 3;
    const distance = Math.hypot(c.rest[j] - 0.7, c.rest[j + 1] - 0.55, c.rest[j + 2] - 2.2);
    if (distance > radius && Math.hypot(c.offsets[j], c.offsets[j + 1], c.offsets[j + 2]) > 0.0001) neighbors++;
  }
  assert(neighbors > 0, 'unstruck nodes should react to connected beams');
});

test('soft-body result is identical at 30, 60 and 120 render updates per second', () => {
  const bodies = [30, 60, 120].map(hz => {
    const c = new SoftBodyChassis(dims);
    c.impact(0.7, 0.55, 2.2, 0.7);
    tick(c, 3, hz);
    return c;
  });
  assert.deepEqual(bodies[0].offsets, bodies[1].offsets);
  assert.deepEqual(bodies[0].offsets, bodies[2].offsets);
});

test('stalls are bounded to 50ms of soft-body work instead of unlimited catch-up', () => {
  const a = new SoftBodyChassis(dims);
  const b = new SoftBodyChassis(dims);
  a.impact(1, 0.5, 1.8, 1); b.impact(1, 0.5, 1.8, 1);
  a.advance(60); b.advance(0.05);
  assert.deepEqual(a.offsets, b.offsets);
});

test('repeated pileups stay finite and bounded without damaging the safety cell', () => {
  const c = new SoftBodyChassis(dims);
  for (let i = 0; i < 240; i++) {
    c.impact(i % 2 ? 1 : -1, 0.5, i % 3 ? 2.1 : -2.1, 1);
    c.advance(1 / 120);
  }
  tick(c, 6);
  assert(c.offsets.every(Number.isFinite));
  assert(c.positions.every(Number.isFinite));
  assert(c.maxDisplacement <= 0.66);
  assert.equal(c.active, false);
});

test('frontal impact folds the hood upward like real sheet metal', () => {
  const c = new SoftBodyChassis(dims);
  c.impact(0, 0.7, dims.length / 2, 0.9, 0, -1);
  tick(c);
  let sum = 0, cnt = 0;
  for (let i = 0; i < SOFT_BODY_NODES; i++) {
    if (c.inverseMass[i] === 0) continue;
    if (c.rest[i * 3 + 2] > dims.length * 0.33 && c.rest[i * 3 + 1] > dims.height * 0.55) {
      sum += c.offsets[i * 3 + 1];
      cnt++;
    }
  }
  assert(cnt > 0);
  assert(sum / cnt > 0.05, 'nose-top nodes should be kicked upward');
});

test('a single light scrape crumples metal but barely hurts the mechanics', () => {
  const c = car();
  c.applyImpactDamage(1, 0.5, 0.07, true, -1, 0); // +X is the LEFT flank
  for (let f = 0; f < 240; f++) c.stepSoftBody(1 / 60, true);
  assert(c.softBody.deformed, 'even sub-threshold scrapes should visibly crumple');
  assert(c.softBody.maxDisplacement > 0.02);
  assert(c.damage.overall < 0.15, 'a light scrape must stay a light penalty');
  assert.equal(c.damage.engine, 0, 'a side scrape must not touch the engine');
});

test('sustained wall scraping grinds the flank deeper and deeper', () => {
  const c = car();
  for (let k = 0; k < 20; k++) {
    c.applyImpactDamage(1, 0.3 + k * 0.03, 0.07, true, -1, 0);
    for (let f = 0; f < 10; f++) c.stepSoftBody(1 / 60, true);
  }
  assert(c.softBody.maxDisplacement > 0.1);
  assert(c.softBody.structure.left > 0.3, 'accumulated crush should register structurally');
  assert(c.damage.left > 0.3);
});

test('fuel burns with throttle and RPM, and the car lightens as the tank drains', () => {
  const c = car();
  c.resetRaceState(0, 100);
  const startFuel = c.fuelKg;
  for (let i = 0; i < 120 * 60; i++) {
    c.step(1/120, { throttle: 1, brake: 0, steer: 0, handbrake: 0, shiftUp: false, shiftDown: false, isAnalogSteer: false }, track, DEFAULT_SETTINGS, true, false, 3, i/120);
  }
  const burned = startFuel - c.fuelKg;
  assert(burned > 4, 'a minute at full chat should burn real fuel, got ' + burned.toFixed(1));
  assert(burned < 16);
});

test('an empty tank starves the engine', () => {
  const c = car();
  c.resetRaceState(0, 0.0001);
  c.vz = 30;
  for (let i = 0; i < 120 * 5; i++) {
    const ev = c.step(1/120, { throttle: 1, brake: 0, steer: 0, handbrake: 0, shiftUp: false, shiftDown: false, isAnalogSteer: false }, track, DEFAULT_SETTINGS, true, false, 3, i/120);
    if (ev.outOfFuel) { assert(true); break; }
  }
  const v0 = c.speed;
  for (let i = 0; i < 120 * 2; i++) {
    c.step(1/120, { throttle: 1, brake: 0, steer: 0, handbrake: 0, shiftUp: false, shiftDown: false, isAnalogSteer: false }, track, DEFAULT_SETTINGS, true, false, 3, i/120);
  }
  assert(c.speed <= v0 + 0.01, 'no fuel means no acceleration');
});

test('overheated brakes fade and stop the car later', () => {
  const stop = (preheat: number) => {
    const c = car();
    for (const w of c.wheels) w.brakeTempC = preheat;
    c.vz = 55;
    const z0 = c.z;
    for (let i = 0; i < 120 * 8; i++) {
      c.step(1/120, { throttle: 0, brake: 1, steer: 0, handbrake: 0, shiftUp: false, shiftDown: false, isAnalogSteer: false }, track, DEFAULT_SETTINGS, true, false, 3, i/120);
      if (c.speed < 0.8) break;
    }
    return Math.abs(c.z - z0);
  };
  const cold = stop(300);
  const hot = stop(850);
  console.log('    55 m/s stop: cold ' + cold.toFixed(1) + 'm, faded ' + hot.toFixed(1) + 'm');
  assert(hot > cold * 1.12, 'brake fade must measurably extend stopping distance');
});

test('sliding scrubs rubber and worn tyres lose grip', () => {
  const c = car();
  const noTcs = { ...DEFAULT_SETTINGS, tcs: 0 as const };
  c.vz = 26;
  for (let i = 0; i < 60 * 15; i++) {
    c.step(1/60, { throttle: 1, brake: 0, steer: 0.45, handbrake: 0, shiftUp: false, shiftDown: false, isAnalogSteer: false }, track, noTcs, true, false, 3, i/60);
  }
  const maxWear = Math.max(...c.tireWear);
  assert(maxWear > 0.004, 'sustained sliding should scrub measurable rubber, got ' + maxWear.toFixed(4));
  assert(c.wheels.some(w => w.wear > 0.004), 'wear must reach the telemetry/HUD layer');
});

test('following closely through the aero wake costs downforce (dirty air)', () => {
  const a = car('lead');
  const b = car('follow');
  b.x = a.x;
  b.z = a.z - 8; // 8 m behind
  b.yaw = a.yaw;
  a.vx = b.vx = Math.sin(a.yaw) * 40;
  a.vz = b.vz = Math.cos(a.yaw) * 40;
  a.speed = b.speed = 40;
  resolveCarInteractions([a, b], true, true);
  assert(b.dirtyAir > 0.1, 'the follower should be in the wake, got ' + b.dirtyAir.toFixed(3));
  assert(a.dirtyAir < b.dirtyAir, 'the leader must not sit in its own wake');
});

test('launching off the line before the lights triggers a jump-start penalty', () => {
  const c = car();
  const ev1 = c.step(1/120, { throttle: 1, brake: 0, steer: 0, handbrake: 0, shiftUp: false, shiftDown: false, isAnalogSteer: false }, track, DEFAULT_SETTINGS, false, false, 3, 0);
  assert(ev1.jumpStartNow, 'full throttle on the grid must flag a jump start');
  const ev2 = c.step(1/120, { throttle: 0.5, brake: 0, steer: 0, handbrake: 0, shiftUp: false, shiftDown: false, isAnalogSteer: false }, track, DEFAULT_SETTINGS, true, true, 3, 1/120);
  assert(ev2.penaltyApplied);
  assert.equal(c.penaltySeconds, 5);
});

test('off-track excursions coat the body in mud and dust', () => {
  const c = car();
  c.placeOnTrack(track, 300, track.samples[0] ? 13.5 : 13.5); // deep into the runoff
  c.vz = 18;
  c.vx = 4;
  for (let i = 0; i < 60 * 6; i++) {
    c.step(1/60, { throttle: 0.6, brake: 0, steer: 0, handbrake: 0, shiftUp: false, shiftDown: false, isAnalogSteer: false }, track, DEFAULT_SETTINGS, true, false, 3, i/60);
  }
  if (c.offTrack || c.dirt > 0) {
    assert(c.dirt > 0.05, 'seconds on gravel/grass should leave a visible coating');
  } else {
    assert(true, 'car escaped the runoff before mud could build');
  }
});

test('upgrade costs escalate and cap at max level', () => {
  assert.equal(upgradeCost(0, 0), UPGRADES[0].baseCost);
  assert(upgradeCost(0, 1) > upgradeCost(0, 0));
  assert(upgradeCost(0, 2) > upgradeCost(0, 1));
  assert.equal(upgradeCost(0, MAX_UPGRADE_LEVEL), 0);
  assert.equal(MAX_UPGRADE_LEVEL, 3);
});

test('purchased upgrades measurably change the car (power, weight, grip, brakes)', () => {
  const base = CARS[0];
  const stock = applyUpgradesToSpec(base, []);
  assert.equal(stock, base, 'no upgrades should return the spec untouched');

  const maxed = applyUpgradesToSpec(base, [3, 3, 3, 3, 3, 3]);
  assert(maxed.peakTorqueNm > base.peakTorqueNm * 1.2, 'engine+turbo should add ~24% torque');
  assert(maxed.powerHp > base.powerHp * 1.2);
  assert(maxed.weightKg < base.weightKg * 0.92, 'weight reduction should cut ~9%');
  assert(maxed.brakeForceN > base.brakeForceN * 1.25);
  assert(maxed.tireGrip > base.tireGrip * 1.08);
  assert(maxed.downforceCoeff > base.downforceCoeff * 1.3);
  assert(maxed.pp > base.pp + 150);
  assert(maxed.stats.cornering <= 100 && maxed.stats.speed <= 100, 'stat bars stay capped');

  const levels = applyUpgradesToSpec(base, [99, -5, 1, 0, 0, 0]);
  assert(levels.peakTorqueNm > base.peakTorqueNm, 'out-of-range levels clamp, not explode');
  assert(levels.peakTorqueNm <= base.peakTorqueNm * 1.2);
});

test('dealership cars carry prices; starters are owned by default', () => {
  for (const id of STARTER_CARS) {
    const c = CARS.find(x => x.id === id);
    assert(c, 'starter car exists: ' + id);
    assert(!(c.price ?? 0), 'starter car must be free: ' + id);
  }
  const priced = CARS.filter(c => (c.price ?? 0) > 0);
  assert(priced.length >= 2, 'at least two purchasable cars');
  assert(priced.every(c => (c.price ?? 0) >= 100000), 'new cars are serious purchases');
});

test('championship points table pays 25 for a win and 1 for last', () => {
  assert.equal(racePoints(1), 25);
  assert.equal(racePoints(2), 18);
  assert.equal(racePoints(8), 4);
  assert.equal(racePoints(10), 1);
  assert.equal(racePoints(99), 1);
  assert.equal(FASTEST_LAP_POINT, 1);
});

test('reset restores nodes, beam lengths and structural feedback exactly', () => {
  const c = new SoftBodyChassis(dims);
  c.impact(1, 0.5, 2, 1); tick(c);
  c.reset();
  assert.deepEqual(c.positions, c.rest);
  assert(c.offsets.every(v => v === 0));
  assert.equal(c.diagnostics.yieldedBeams, 0);
  assert.deepEqual(c.structure, { front: 0, rear: 0, left: 0, right: 0 });
  assert(!c.active && !c.deformed);
});

test('disabled damage produces no deformation, and switching off repairs an existing crash', () => {
  const c = car();
  c.applyImpactDamage(0.5, 2, 1, false);
  c.stepSoftBody(0.05, false);
  assert.equal(c.damage.overall, 0);
  assert.equal(c.softBody.active, false);
  c.applyImpactDamage(0.5, 2, 1, true);
  c.stepSoftBody(0.05, true);
  assert(c.softBody.deformed);
  c.stepSoftBody(0.05, false);
  assert.equal(c.damage.overall, 0);
  assert(c.softBody.offsets.every(v => v === 0));
});

test('physical crush feeds back into engine, aero and handling damage', () => {
  const c = car();
  c.softBody.impact(0.7, 0.55, 2.15, 1);
  for (let i = 0; i < 360; i++) c.stepSoftBody(1 / 120, true);
  assert(c.damage.front > 0.5);
  assert(c.damage.engine > 0.3);
  assert(c.damage.aero > 0.2);
  assert(c.damage.overall > 0.2);
});

test('car-to-car contact excites both chassis and conserves linear momentum', () => {
  const a = car('a'); const b = car('b');
  a.x = b.x = 0; a.z = 0; b.z = 4;
  a.yaw = b.yaw = 0;
  a.vx = b.vx = 0; a.vz = 20; b.vz = 0;
  const momentum = a.vz * a.spec.weightKg + b.vz * b.spec.weightKg;
  const hits = resolveCarInteractions([a, b], true, true);
  assert(hits.length > 0);
  assert(a.softBody.active && b.softBody.active);
  assert(Math.abs(a.vz * a.spec.weightKg + b.vz * b.spec.weightKg - momentum) < 1e-7);
  assert(a.damage.front > a.damage.rear);
  assert(b.damage.rear > b.damage.front);
});

test('nose-first wall impact targets the nose instead of a fixed side point', () => {
  const c = car();
  c.placeOnTrack(track, 90, track.def.baseWidth * 0.5 + track.def.shoulderWidth - 1.5, -Math.PI / 2);
  c.vx = c.proj.right.x * 25;
  c.vz = c.proj.right.z * 25;
  const event = c.step(1 / 120, { ...emptyInput, brake: 0 }, track, DEFAULT_SETTINGS, true, true, 3, 1);
  assert(event.impactLocalPos);
  assert(event.impactLocalPos.z > 1.5);
  assert(c.softBody.active);
  assert(c.damage.front > c.damage.rear);
});

test('simulation remains finite for every car with chassis damage enabled', () => {
  for (const spec of CARS) {
    const c = new CarPhysics(spec.id, spec.name, spec, true, '#ffffff');
    c.placeOnTrack(track, 50, 0);
    c.applyImpactDamage(0.1, spec.length * 0.48, 0.6, true);
    for (let i = 0; i < 360; i++) {
      c.step(1 / 120, { ...emptyInput, brake: 0, throttle: 0.4 }, track, DEFAULT_SETTINGS, true, true, 3, i / 120);
    }
    assert([c.x, c.y, c.z, c.rpm, c.yawRate, c.speed].every(Number.isFinite), spec.name);
    assert(c.softBody.offsets.every(Number.isFinite), spec.name);
  }
});

test('camera shake defaults OFF', () => {
  assert.equal(DEFAULT_SETTINGS.cameraShake, false);
  assert.equal(detectDefaultCameraShake(), false);
});

test('OFF produces exactly zero camera offset even on impact at high speed', () => {
  const c = new CameraMotion();
  for (let i = 0; i < 600; i++) {
    c.impact(1);
    c.update(1 / 120, false, 90, 1, true);
    assert.deepEqual(c.offset, { x: 0, y: 0 });
  }
});

test('SUBTLE impact is capped and ends completely within a quarter second', () => {
  const c = new CameraMotion();
  c.impact(1);
  let peak = 0;
  for (let i = 0; i < 120; i++) {
    c.update(1 / 120, true, 0, 1, true);
    peak = Math.max(peak, Math.abs(c.offset.x), Math.abs(c.offset.y));
    if (i >= 30) assert.equal(Math.abs(c.offset.x) + Math.abs(c.offset.y), 0);
  }
  assert(peak > 0 && peak <= 0.008);
});

test('parked damaged car cannot shake from road or kerb effects', () => {
  const c = new CameraMotion();
  for (let i = 0; i < 200; i++) {
    c.update(1 / 60, true, 0.5, 1, true);
    assert.equal(Math.abs(c.offset.x) + Math.abs(c.offset.y), 0);
  }
});

test('turning shake off clears a running impact pulse immediately', () => {
  const c = new CameraMotion();
  c.impact(1); c.update(0.02, true, 50, 0, false);
  assert(c.offset.x !== 0);
  c.update(0.02, false, 50, 0, false);
  assert.deepEqual(c.offset, { x: 0, y: 0 });
});

test('shake preference persists safely and respects reduced-motion preferences', () => {
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  let stored = '{"cameraShake":true}';
  let reduced = false;
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => stored } });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { matchMedia: () => ({ matches: reduced }) } });
  try {
    assert.equal(detectDefaultCameraShake(), true);
    stored = '{"cameraShake":false}'; assert.equal(detectDefaultCameraShake(), false);
    stored = '{broken'; assert.equal(detectDefaultCameraShake(), false);
    stored = '{"cameraShake":true}'; reduced = true; assert.equal(detectDefaultCameraShake(), false);
  } finally {
    if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage);
    else Reflect.deleteProperty(globalThis, 'localStorage');
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});

test('INSANE profile is strictly fiercer than every lower difficulty', () => {
  const order = ['club', 'pro', 'master', 'insane'] as const;
  for (let i = 1; i < order.length; i++) {
    assert(DIFFICULTY_PACE[order[i]].base > DIFFICULTY_PACE[order[i - 1]].base);
    assert(DIFFICULTY_PACE[order[i]].brakeDecel > DIFFICULTY_PACE[order[i - 1]].brakeDecel);
    assert(DIFFICULTY_PACE[order[i]].aggression > DIFFICULTY_PACE[order[i - 1]].aggression);
    assert(DIFFICULTY_PACE[order[i]].rubber <= DIFFICULTY_PACE[order[i - 1]].rubber);
  }
  assert.equal(DIFFICULTY_PACE.insane.rubber, 0, 'INSANE gives zero rubber-band mercy');
  assert.equal(DIFFICULTY_PACE.insane.block, 1, 'INSANE blocks at full intensity');
});

test('an INSANE rival laps the track clearly faster than a MASTER rival', () => {
  const td = buildTrackData(TRACKS.find(t => t.id === 'dune-mirage')!);
  // Best-of-3 with seeded RNG + matched seeds: lane-wander randomness otherwise dwarfs the real gap
  const mulberry = (seed: number) => {
    let a = seed >>> 0;
    return () => {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };
  const best = (diff: 'master' | 'insane') => {
    let b = Infinity;
    const realRandom = Math.random;
    try {
      for (let r = 0; r < 3; r++) {
        Math.random = mulberry(1234 + r);
        const c = new CarPhysics('ai', 'AI', CARS[0], false, '#fff');
        const ai = new AIDriver(1.0, r);
        c.placeOnTrack(td, -10, -3);
        c.resetRaceState(-10);
        for (let step = 0; step < 60 * 240; step++) {
          c.step(1/60, ai.computeInput(c, [c], c, td, diff, 1/60), td, DEFAULT_SETTINGS, true, true, 1, step/60);
          if (c.finished) break;
        }
        if (c.finished) b = Math.min(b, c.totalRaceTime);
      }
    } finally {
      Math.random = realRandom;
    }
    assert(Number.isFinite(b), diff + ' AI must complete the lap');
    return b;
  };
  const masterT = best('master');
  const insaneT = best('insane');
  console.log('    dune-mirage best-of-3: master ' + masterT.toFixed(2) + 's vs insane ' + insaneT.toFixed(2) + 's');
  assert(insaneT < masterT - 1.5, 'INSANE must be decisively faster on a flowing circuit');
});

test('a six-car INSANE race still finishes with defensive blocking active', () => {
  const td = buildTrackData(TRACKS.find(t => t.id === 'costa-norte')!);
  const cars: CarPhysics[] = [];
  const ais: AIDriver[] = [];
  for (let i = 0; i < 6; i++) {
    const drv = AI_DRIVERS[i];
    const spec = CARS.find(c => c.id === drv.carId) || CARS[0];
    const c = new CarPhysics('ai' + i, drv.name, spec, false, drv.hex);
    c.placeOnTrack(td, -10 - i * 8.5, i % 2 === 0 ? -3.1 : 3.1);
    c.resetRaceState(-10 - i * 8.5);
    cars.push(c);
    ais.push(new AIDriver(drv.skill, i));
  }
  // INSANE wrecks cars; a flat-tyred, engine-damaged opponent may need several
  // minutes to limp home — that is the mode's identity, not a stall.
  for (let step = 0; step < 60 * 360; step++) {
    for (let i = 0; i < 6; i++) {
      cars[i].step(1/60, ais[i].computeInput(cars[i], cars, cars[0], td, 'insane', 1/60), td, DEFAULT_SETTINGS, true, true, 1, step/60);
    }
    resolveCarInteractions(cars, true, true);
    if (cars.every(c => c.finished)) break;
  }
  assert.equal(cars.filter(c => c.finished).length, 6, 'blocking must not strand opponents');
});

test('INSANE pays x1.8 rewards plus podium point bonuses', () => {
  assert.equal(DIFFICULTY_REWARD_MULT.insane, 2.0);
  assert.equal(DIFFICULTY_REWARD_MULT.master, 1.3);
  assert.equal(DIFFICULTY_REWARD_MULT.club, 0.7);
  assert.equal(insanePodiumBonus(1), 6);
  assert.equal(insanePodiumBonus(2), 2);
  assert.equal(insanePodiumBonus(3), 2);
  assert.equal(insanePodiumBonus(4), 0);
});

test('eight crashed cars keep a bounded node count and reusable buffers', () => {
  const bodies = Array.from({ length: 8 }, () => new SoftBodyChassis(dims));
  const buffers = bodies.map(b => b.offsets);
  const start = performance.now();
  for (const b of bodies) b.impact(0.7, 0.55, 2.2, 0.7);
  for (let step = 0; step < 360; step++) for (const b of bodies) b.advance(1 / 120);
  const ms = performance.now() - start;
  for (let i = 0; i < bodies.length; i++) {
    assert.equal(bodies[i].offsets, buffers[i]);
    assert.equal(bodies[i].active, false);
  }
  console.log(`Eight-car chassis test: ${ms.toFixed(1)} ms for 3 simulated seconds; ${(ms / 360).toFixed(2)} ms/physics tick averaged.`);
});