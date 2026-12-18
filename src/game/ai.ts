import * as THREE from 'three';
import type { CarPhysics } from './physics';
import type { Difficulty, InputState, TrackData } from './types';

export interface DifficultyProfile {
  base: number;      // pace multiplier vs the theoretical optimal lap profile
  rubber: number;    // rubber-banding toward the player (0 = no mercy)
  lookScale: number; // lookahead horizon scale (lower = later, braver braking)
  brakeDecel: number; // assumed braking capability for the entry-speed horizon
  block: number;     // 0..1 defensive blocking intensity
  aggression: number; // 0..1 overtaking dive bravery
  topEnd: number;    // extra pace carried only through fast sweepers & straights
  opening: number;   // opening-lap multiplier (INSANE treats lap 1 like qualifying)
}

export const DIFFICULTY_PACE: Record<Difficulty, DifficultyProfile> = {
  club:   { base: 0.77, rubber: 0.07,  lookScale: 1.05, brakeDecel: 9.8,  block: 0,   aggression: 0.45, topEnd: 0.02, opening: 1 },
  pro:    { base: 0.89, rubber: 0.055, lookScale: 1.0,  brakeDecel: 10.6, block: 0,   aggression: 0.65, topEnd: 0.03, opening: 1 },
  master: { base: 0.99, rubber: 0.03,  lookScale: 0.96, brakeDecel: 11.4, block: 0.4, aggression: 0.82, topEnd: 0.04, opening: 1.006 },
  // INSANE: zero mercy, zero mistakes, zero rubber-banding. They qualify-flat-out the
  // opening lap, trail-brake to the apex, and run a sticky one-move defense with a real
  // reaction delay you can feint. Extra pace lives only where tires have genuine margin
  // (fast sweepers & straights). Still beatable: clean laps + slipstream slingshots.
  insane: { base: 1.015, rubber: 0,    lookScale: 0.9,  brakeDecel: 12.8, block: 1,   aggression: 1,    topEnd: 0.075, opening: 1.025 },
};

export class AIDriver {
  public readonly skill: number;
  private preferredLane: number;
  private laneTimer: number;
  private stuckTimer = 0;
  private offStuckTimer = 0;
  private reverseTimer = 0;
  // Sticky one-move defense: committed side + hold timer + reaction delay to a feint
  private blockSide = 0;
  private blockHold = 0;
  private blockGain = 0;
  private blockReact = 0;
  private deepStuckTimer = 0;

  constructor(skill: number, seedIndex: number) {
    this.skill = skill;
    this.preferredLane = ((seedIndex % 3) - 1) * 1.4;
    this.laneTimer = 1.5 + seedIndex * 0.9;
  }

  public computeInput(
    car: CarPhysics,
    allCars: CarPhysics[],
    player: CarPhysics,
    track: TrackData,
    difficulty: Difficulty,
    dt: number
  ): InputState {
    const out: InputState = {
      throttle: 1,
      brake: 0,
      steer: 0,
      handbrake: 0,
      shiftUp: false,
      shiftDown: false,
      isAnalogSteer: true,
    };

    const proj = car.proj;
    if (!proj) return out;

    const L = track.totalLength;
    const cfg = DIFFICULTY_PACE[difficulty];

    // Gentle, fair rubber-banding relative to player so races stay close & thrilling
    let paceMult = cfg.base * this.skill;
    if (car.isPlayer) {
      // Post-race cooldown autopilot
      paceMult = 0.68;
    } else {
      if (!player.finished) {
        const gapMeters = car.totalProgress - player.totalProgress;
        const rb = THREE.MathUtils.clamp(-gapMeters / 220, -1, 1) * cfg.rubber;
        paceMult += rb;
      }
      // INSANE rivals treat the opening lap like qualifying: flat-out while you fight the pack
      if (!car.startedCrossed) paceMult *= cfg.opening;
    }

    // Dynamic overtaking / traffic avoidance + defensive blocking
    this.laneTimer -= dt;
    let avoidOffset = 0;
    let blockOffset = 0;
    let threatSideNow = 0;
    let threatGain = 0;
    let closeAheadSpeed = Infinity;
    const passGap = 3.6 - cfg.aggression * 0.55; // insane dives leave almost no daylight
    for (const other of allCars) {
      if (other === car) continue;
      let ds = other.proj.s - proj.s;
      if (ds < -L * 0.5) ds += L;
      if (ds > L * 0.5) ds -= L;
      const dLat = other.proj.lateral - proj.lateral;
      if (ds > 2.5 && ds < 28 && Math.abs(dLat) < 3.4) {
        // Shift laterally away from slower car ahead
        const hw = proj.width * 0.5 - 2.0;
        const passSide =
          dLat >= 0
            ? other.proj.lateral - passGap > -hw
              ? -1
              : 1
            : other.proj.lateral + passGap < hw
              ? 1
              : -1;
        avoidOffset = passSide * (passGap - Math.abs(dLat)) * (1 - ds / 32);
        if (ds < 11 && Math.abs(dLat) < 2.15 + cfg.aggression * 0.5) {
          closeAheadSpeed = Math.min(closeAheadSpeed, other.speed * (0.94 + cfg.aggression * 0.045));
        }
      }
      // Defensive blocking threat detection (resolved as a sticky one-move defense below)
      if (cfg.block > 0 && ds < -2.5 && ds > -17 && Math.abs(dLat) < 4.8 && other.speed > car.speed * 0.88) {
        const side = Math.sign(dLat) || (other.x >= car.x ? 1 : -1);
        const closeness = 1 + ds / 17; // 0..1, stronger the closer they are
        if (closeness > threatGain || (closeness === threatGain && side !== 0)) {
          threatSideNow = side;
          threatGain = closeness;
        }
      }
    }

    // Sticky one-move defense: commit to a side and HOLD it. If the attacker feints to
    // the other side, the defender only reacts after blockReactDelay — that delay IS the
    // passing window (switchback or slipstream slingshot). No reaction-weaving, ever.
    this.blockReact = Math.max(0, this.blockReact - dt);
    this.blockHold = Math.max(0, this.blockHold - dt);
    if (threatGain > 0) {
      if (threatSideNow !== this.blockSide) {
        if (this.blockReact <= 0) {
          this.blockSide = threatSideNow;
          this.blockGain = threatGain;
          this.blockHold = 1.25;
          this.blockReact = 0.55; // human-ish reaction delay = the feint window
        }
      } else {
        this.blockHold = 1.25;
        this.blockGain = Math.max(this.blockGain * 0.9, threatGain);
      }
    } else if (this.blockHold <= 0) {
      this.blockSide = 0;
      this.blockGain = 0;
    }
    if (this.blockHold > 0 && this.blockSide !== 0) {
      blockOffset = this.blockSide * this.blockGain * 2.1 * cfg.block;
    }
    blockOffset = THREE.MathUtils.clamp(blockOffset, -2.5, 2.5);

    if (this.laneTimer <= 0 && Math.abs(avoidOffset) < 0.2) {
      this.laneTimer = 3.5 + Math.random() * 4;
      const wander = 1 - cfg.block * 0.9; // insane drivers hold a surgical line
      this.preferredLane = (Math.random() - 0.5) * 2.2 * wander;
    }

    // Dynamic lookahead distance scales cleanly with speed
    const lookDist = THREE.MathUtils.clamp(
      (12 + car.speed * 0.4) * cfg.lookScale,
      12,
      54
    );
    const targetSample = track.sampleAtS(proj.s + lookDist);
    const hw = targetSample.width * 0.5 - 1.85;
    // Stay strictly on racing line during corners & braking zones; relax slightly on straights
    const lineLock = THREE.MathUtils.clamp(
      Math.abs(targetSample.curvature) * 190 + proj.brakeIntensity * 0.9,
      0,
      1
    );
    const desiredLat = THREE.MathUtils.clamp(
      THREE.MathUtils.lerp(
        targetSample.racingOffset + this.preferredLane,
        targetSample.racingOffset,
        lineLock
      ) + avoidOffset + blockOffset * (1 - lineLock * (0.6 - cfg.block * 0.25)),
      -hw,
      hw
    );

    const tx = targetSample.pos.x + targetSample.right.x * desiredLat;
    const tz = targetSample.pos.z + targetSample.right.z * desiredLat;
    const dx = tx - car.x;
    const dz = tz - car.z;

    // Bearing angle relative to car forward (+Z => yaw = 0, +X => yaw = +PI/2)
    const desiredYaw = Math.atan2(dx, dz);
    let yawErr = desiredYaw - car.yaw;
    while (yawErr > Math.PI) yawErr -= Math.PI * 2;
    while (yawErr < -Math.PI) yawErr += Math.PI * 2;

    // Proportional-derivative steering: INSANE turns in slightly harder but with MORE
    // derivative damping so the car never hunts/oscillates at the limit (stability = speed)
    const steerCmd = yawErr * (2.15 + cfg.aggression * 0.38) - car.yawRate * (0.22 + cfg.aggression * 0.11);
    out.steer = THREE.MathUtils.clamp(steerCmd, -1, 1);

    // Pace shaping: harder difficulties carry bonus speed only through fast sections
    // (optimalSpeed > 30 m/s), where tires genuinely have margin — never on hairpins.
    // Cap the fast-section bonus at 80% of the ramp so INSANE lives just under the
    // tire limit everywhere — relentless, not roulette
    const localPace = (optV: number) =>
      paceMult * (1 + cfg.topEnd * THREE.MathUtils.clamp((optV - 30) / 40, 0, 0.8));

    // Check minimum optimal speed across full 220m braking horizon (handles 290->85 km/h hairpins!)
    let targetSpeed = targetSample.optimalSpeed * localPace(targetSample.optimalSpeed);
    const brakeDecelEst = cfg.brakeDecel;
    for (const d of [8, 18, 34, 56, 85, 120, 165, 215]) {
      const sAhead = track.sampleAtS(proj.s + d);
      const safeV = sAhead.optimalSpeed * localPace(sAhead.optimalSpeed);
      const entryAllow = Math.sqrt(safeV * safeV + 2 * brakeDecelEst * Math.max(0, d - 10));
      if (entryAllow < targetSpeed) targetSpeed = entryAllow;
    }
    if (closeAheadSpeed < targetSpeed) {
      targetSpeed = closeAheadSpeed;
    }


    // Speed control: aggressive drivers brake harder on the money and get back on
    // throttle earlier at the exit (tighter modulation band)
    const speedErr = targetSpeed - car.vLong;
    const brakeDiv = 9.5 - cfg.aggression * 1.5;
    if (speedErr < -1.5) {
      out.throttle = 0;
      out.brake = THREE.MathUtils.clamp(-speedErr / brakeDiv, 0.15, 1);
    } else if (speedErr < 3.0 - cfg.aggression * 1.1) {
      out.throttle = THREE.MathUtils.clamp((speedErr + 1.5) / 4.5, 0.1, 0.82 + cfg.aggression * 0.12);
      out.brake = 0;
    } else {
      out.throttle = 1;
      out.brake = 0;
    }

    // Trim throttle slightly if sliding hard or wide near the wall
    if (Math.abs(yawErr) > 0.4 && car.speed > 18) {
      out.throttle *= 0.4;
    }
    if (!car.offTrack && Math.abs(proj.lateral) > proj.width * 0.48) {
      // Steer decisively back toward track centerline to prevent wall-riding
      const centerBias = Math.sign(proj.lateral) * 0.32;
      out.steer = THREE.MathUtils.clamp(out.steer + centerBias, -1, 1);
      out.throttle = Math.min(out.throttle, 0.78);
    }

    // Off-track recovery: stop chasing the racing line (it points deeper into the trap).
    // Aim at a point on the centerline slightly AHEAD so the car re-joins at a merging
    // angle instead of crossing the trap into the opposite barrier. Traction control
    // keeps the wheels from spinning uselessly on gravel/grass.
    if (car.offTrack) {
      // Deep in the runoff: aim almost straight at the track instead of diagonally down it
      const deepOff = Math.abs(proj.lateral) > proj.width * 0.5 + 2.5;
      const cs = track.sampleAtS(proj.s + (deepOff && car.speed < 6 ? 4 : 14));
      const dx = cs.pos.x - car.x;
      const dz = cs.pos.z - car.z;
      const wantYaw = Math.atan2(dx, dz);
      let centerErr = wantYaw - car.yaw;
      while (centerErr > Math.PI) centerErr -= Math.PI * 2;
      while (centerErr < -Math.PI) centerErr += Math.PI * 2;
      const recoverSteer = THREE.MathUtils.clamp(centerErr * 2.6 - car.yawRate * 0.22, -1, 1);
      const facingWrong = Math.abs(centerErr) > 1.9;

      if (car.speed < 2) this.offStuckTimer += dt;
      else this.offStuckTimer = Math.max(0, this.offStuckTimer - dt * 2);
      if (car.speed < 1.5) this.deepStuckTimer += dt;
      else this.deepStuckTimer = 0;

      // Trigger a committed reverse manoeuvre when facing wrong & stuck — or when
      // flat tyres / deep gravel keep the car crawling regardless of heading
      const deepStuck = this.deepStuckTimer > 4;
      if (this.offStuckTimer > 1.8 && (facingWrong || deepStuck) && this.reverseTimer <= 0) {
        this.reverseTimer = deepStuck ? 3.2 : 4.2;
        this.deepStuckTimer = 0;
      }

      if (this.reverseTimer > 0) {
        this.reverseTimer -= dt;
        if (this.reverseTimer > 1.8) {
          // Phase 1: brake engages reverse gear, then back up while rotating toward the track
          out.throttle = 0;
          out.brake = 1;
          out.steer = -recoverSteer; // steering effect is mirrored while reversing
        } else {
          // Phase 2: throttle in R brakes to a stop, auto box selects 1st, drive out
          out.throttle = 1;
          out.brake = 0;
          out.steer = recoverSteer;
        }
        if (this.reverseTimer <= 0) this.offStuckTimer = -4; // long grace period
        return out;
      }

      out.steer = recoverSteer;
      out.throttle = 1;
      out.brake = 0;
    } else {
      this.offStuckTimer = 0;
      this.deepStuckTimer = 0;
    }

    // Simple stuck recovery (reverse briefly if pinned against a wall on-track)
    if (!car.offTrack && car.speed < 2.2) {
      this.stuckTimer += dt;
      if (this.stuckTimer > 2.2) {
        out.throttle = 0;
        out.brake = 0.8;
        out.steer = proj.lateral > 0 ? 0.7 : -0.7;
        if (this.stuckTimer > 3.6) this.stuckTimer = 0;
      }
    } else {
      this.stuckTimer = 0;
    }

    return out;
  }
}
