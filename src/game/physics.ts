import * as THREE from 'three';
import { SoftBodyChassis } from './softBody';
import type {
  CarSpec,
  DamageState,
  GameSettings,
  InputState,
  SurfaceType,
  TrackData,
  TrackProjection,
  WheelTelemetry,
} from './types';

const GRAVITY = 9.81;
const AIR_DENSITY = 1.225;
const DELTA_BUCKETS = 128;

const SURFACE_GRIP: Record<SurfaceType, number> = {
  asphalt: 1.0,
  kerb: 0.94,
  grass: 0.56,
  gravel: 0.46,
};

const SURFACE_DRAG: Record<SurfaceType, number> = {
  asphalt: 0.015,
  kerb: 0.022,
  grass: 0.13,
  gravel: 0.18, // real gravel traps stop cars; this keeps them escapable from rest
};

function PhysicsDamageDefaults(): DamageState {
  return {
    front: 0,
    rear: 0,
    left: 0,
    right: 0,
    engine: 0,
    aero: 0,
    overall: 0,
    wingDetached: false,
    tyres: [0, 0, 0, 0],
  };
}

export interface PhysicsEvents {
  shifted: 'up' | 'down' | null;
  backfireTriggered: boolean;
  impactIntensity: number; // 0..1
  impactPos: { x: number; y: number; z: number } | null;
  impactLocalPos: { x: number; y: number; z: number } | null;
  wingDetachedNow: boolean;
  punctureNow: boolean;
  jumpStartNow: boolean;
  penaltyApplied: boolean;
  outOfFuel: boolean;
  lapCompleted: number | null; // completed lap number (1-based)
  lapTime: number | null;
  isNewBestLap: boolean;
  finishedRace: boolean;
}

export class CarPhysics {
  public readonly id: string;
  public readonly name: string;
  public readonly isPlayer: boolean;
  public readonly color: string;
  public spec: CarSpec;
  public readonly softBody: SoftBodyChassis;

  // World pose & motion
  public x = 0;
  public y = 0;
  public z = 0;
  public yaw = 0; // rad around +Y (0 => +Z)
  public vx = 0;
  public vz = 0;
  public yawRate = 0; // rad/s (+ turns left)

  // Local velocity & acceleration telemetry
  public vLong = 0;
  public vLatR = 0;
  public speed = 0;
  public ax = 0; // m/s^2 forward
  public ay = 0; // m/s^2 right
  public gLong = 0;
  public gLat = 0;

  // Visual sprung body state
  public pitch = 0;
  public roll = 0;
  public heave = 0;
  private pitchVel = 0;
  private rollVel = 0;
  private roadNormal = new THREE.Vector3(0, 1, 0);
  public smoothedNormal = new THREE.Vector3(0, 1, 0);

  // Drivetrain
  public gear = 1; // -1 = R, 0 = N, 1..N
  public rpm = 1100;
  public shiftTimer = 0;
  public pendingGear = 1;
  private shiftCooldown = 0;
  private revLimiterPhase = 0;
  public backfire = 0;

  // Controls & assists
  public steerAngle = 0; // rad (+ left)
  public steerNorm = 0; // -1..+1 smoothed input
  public throttleOut = 0;
  public brakeOut = 0;
  public absActive = false;
  public tcsActive = false;
  public draftFactor = 0; // 0..0.24 drag reduction in slipstream
  public dirtyAir = 0; // 0..0.3 downforce loss when following closely through corners
  private reverseHoldTimer = 0;
  private prevShiftUp = false;
  private prevShiftDown = false;

  // Track projection & race timing
  public proj!: TrackProjection;
  public sampleHint = 0;
  public surface: SurfaceType = 'asphalt';
  public lap = 1;
  public maxSectorReached = 0; // 0..3
  public lastS = 0;
  public totalProgress = 0; // meters driven in race
  public startedCrossed = false;
  public currentLapTime = 0;
  public lastLapTime: number | null = null;
  public bestLapTime: number | null = null;
  public lapTimes: number[] = [];
  public totalRaceTime = 0;
  public finished = false;
  public wrongWay = false;
  public offTrack = false;
  public cleanRace = true;

  // Fuel, wear & procedure state (realistic race strategy layer)
  public fuelKg = 100;
  public fuelStartKg = 100;
  public tireWear: [number, number, number, number] = [0, 0, 0, 0];
  public dirt = 0; // 0..1 mud/dust coating picked up off-track
  public penaltySeconds = 0;
  private jumpStartFlagged = false;
  private penaltyDone = false;
  private outOfFuelFlagged = false;

  // Delta-to-best-lap split buckets
  private currentSplits = new Float32Array(DELTA_BUCKETS).fill(-1);
  private bestSplits: Float32Array | null = null;
  public deltaTime: number | null = null;

  // 4 wheels: FL=0, FR=1, RL=2, RR=3
  public wheels: [WheelTelemetry, WheelTelemetry, WheelTelemetry, WheelTelemetry];

  // Derived audio/FX metrics
  public maxSlip = 0;
  public kerbRumble = 0;

  // Structural & mechanical damage state (only active when settings.damage === true)
  public damage: DamageState = PhysicsDamageDefaults();

  // Seconds until another impact is allowed to add damage (stops wall scraping from
  // instantly wrecking a car every physics step)
  private dmgCooldown = 0;
  // Engine misfire timer (seconds of torque cut-out)
  private misfireTimer = 0;

  public resetDamage(): void {
    this.damage = PhysicsDamageDefaults();
    this.softBody.reset();
    this.dmgCooldown = 0;
    this.misfireTimer = 0;
  }

  public stepSoftBody(dt: number, enabled: boolean): void {
    this.dmgCooldown = Math.max(0, this.dmgCooldown - dt);
    if (!enabled) {
      if (this.softBody.deformed || this.softBody.active || this.damage.overall > 0) this.resetDamage();
      return;
    }
    if (!this.softBody.advance(dt)) return;
    const s = this.softBody.structure;
    const d = this.damage;
    d.front = Math.max(d.front, s.front);
    d.rear = Math.max(d.rear, s.rear);
    d.left = Math.max(d.left, s.left);
    d.right = Math.max(d.right, s.right);
    d.engine = Math.max(d.engine, s.front * 0.65);
    d.aero = Math.max(d.aero, s.front * 0.45, s.rear * 0.8);
    d.overall = Math.max(d.overall, Math.min(1,
      Math.max(d.front, d.rear, d.left, d.right) * 0.45 +
      (d.front + d.rear + d.left + d.right) * 0.14
    ));
  }

  /**
   * Applies crash damage. Returns what happened so the engine can play effects.
   * Side hits near a wheel can puncture that tyre; hard rear hits can tear off the wing.
   */
  public applyImpactDamage(
    localX: number,
    localZ: number,
    intensity: number,
    enabled: boolean,
    normalX = -localX,
    normalZ = -localZ
  ): { wingDetached: boolean; punctured: boolean } {
    const none = { wingDetached: false, punctured: false };
    if (!enabled || intensity < 0.06 || this.dmgCooldown > 0) return none;
    this.dmgCooldown = 0.12;
    // Light scrapes still fold metal visually (BeamNG-style continuous crumpling);
    // mechanical damage only accumulates above the 0.14 threshold.
    this.softBody.impact(localX, 0.55, localZ, Math.max(0.28, intensity), normalX, normalZ);
    if (intensity < 0.14) return none;
    const d = this.damage;
    const mag = Math.min(0.6, Math.pow(intensity, 1.1) * 0.7);
    const L = this.spec.length * 0.42;
    const W = this.spec.width * 0.45;
    const frontWeight = Math.max(0, Math.min(1, localZ / L));
    const rearWeight = Math.max(0, Math.min(1, -localZ / L));
    const leftWeight = Math.max(0, Math.min(1, localX / W));
    const rightWeight = Math.max(0, Math.min(1, -localX / W));

    d.front = Math.min(1, d.front + mag * (0.3 + frontWeight * 1.1));
    d.rear = Math.min(1, d.rear + mag * (0.25 + rearWeight * 1.05));
    d.left = Math.min(1, d.left + mag * (0.2 + leftWeight * 1.0));
    d.right = Math.min(1, d.right + mag * (0.2 + rightWeight * 1.0));

    if (frontWeight > 0.35) d.engine = Math.min(1, d.engine + mag * frontWeight * 1.05);
    d.aero = Math.min(1, d.aero + mag * (frontWeight * 0.5 + rearWeight * 0.9));

    let wingDetached = false;
    if (!d.wingDetached && d.rear >= 0.7) {
      d.wingDetached = true;
      d.aero = Math.min(1, d.aero + 0.35);
      wingDetached = true;
    }

    // Side impact next to a wheel can puncture that tyre
    let punctured = false;
    const sideHit = Math.abs(localX) > this.spec.width * 0.3 && Math.abs(localZ) < this.spec.length * 0.36;
    if (sideHit && intensity > 0.36 && Math.random() < intensity * 0.85) {
      const front = localZ >= 0;
      const left = localX > 0;
      const idx = (front ? 0 : 2) + (left ? 0 : 1);
      d.tyres[idx] = Math.min(1, d.tyres[idx] + 0.6 + intensity * 0.4);
      punctured = true;
    }

    d.overall = Math.min(
      1,
      Math.max(d.front, d.rear, d.left, d.right) * 0.45 +
        (d.front + d.rear + d.left + d.right) * 0.14 +
        (d.tyres[0] + d.tyres[1] + d.tyres[2] + d.tyres[3]) * 0.04
    );
    return { wingDetached, punctured };
  }

  constructor(
    id: string,
    name: string,
    spec: CarSpec,
    isPlayer: boolean,
    color: string
  ) {
    this.id = id;
    this.name = name;
    this.spec = spec;
    this.softBody = new SoftBodyChassis(spec);
    this.isPlayer = isPlayer;
    this.color = color;
    this.rpm = spec.idleRpm;

    const mkWheel = (): WheelTelemetry => ({
      slipRatio: 0,
      slipAngle: 0,
      loadN: (spec.weightKg * GRAVITY) / 4,
      tempC: 68,
      brakeTempC: 90,
      compression: 0,
      spinAngle: 0,
      steerAngle: 0,
      surface: 'asphalt',
      worldX: 0,
      worldY: 0,
      worldZ: 0,
      isSkidding: false,
      wear: 0,
    });
    this.wheels = [mkWheel(), mkWheel(), mkWheel(), mkWheel()];
  }

  public placeOnTrack(track: TrackData, s: number, lateral: number, headingOffset = 0): void {
    const wrappedS = ((s % track.totalLength) + track.totalLength) % track.totalLength;
    const sp = new THREE.Vector3();
    const sample = track.sampleAtS(wrappedS, sp);
    this.x = sp.x + sample.right.x * lateral;
    this.z = sp.z + sample.right.z * lateral;
    this.sampleHint = sample.index;
    this.proj = track.project(this.x, this.z, this.sampleHint);
    this.y = this.proj.height;
    this.yaw = Math.atan2(this.proj.tangent.x, this.proj.tangent.z) + headingOffset;
    this.vx = 0;
    this.vz = 0;
    this.yawRate = 0;
    this.vLong = 0;
    this.vLatR = 0;
    this.speed = 0;
    this.ax = 0;
    this.ay = 0;
    this.gLong = 0;
    this.gLat = 0;
    this.pitch = 0;
    this.roll = 0;
    this.heave = 0;
    this.pitchVel = 0;
    this.rollVel = 0;
    this.smoothedNormal.copy(this.proj.normal);
    this.roadNormal.copy(this.proj.normal);
    this.steerAngle = 0;
    this.steerNorm = 0;
    this.gear = 1;
    this.pendingGear = 1;
    this.shiftTimer = 0;
    this.rpm = this.spec.idleRpm;
    this.backfire = 0;
    this.surface = this.proj.surface;
    this.lastS = this.proj.s;
    this.updateWheelWorldPositions(0, 0, track);
  }

  public resetRaceState(startProgressOffset: number, fuelKg = 100): void {
    this.fuelKg = fuelKg;
    this.fuelStartKg = Math.max(1, fuelKg);
    this.tireWear = [0, 0, 0, 0];
    for (const w of this.wheels) w.wear = 0;
    this.dirt = 0;
    this.penaltySeconds = 0;
    this.jumpStartFlagged = false;
    this.penaltyDone = false;
    this.outOfFuelFlagged = false;
    this.dirtyAir = 0;
    this.lap = 1;
    this.maxSectorReached = 0;
    this.totalProgress = startProgressOffset; // negative meters behind S/F line on grid
    this.startedCrossed = false;
    this.currentLapTime = 0;
    this.lastLapTime = null;
    this.bestLapTime = null;
    this.lapTimes = [];
    this.totalRaceTime = 0;
    this.finished = false;
    this.wrongWay = false;
    this.offTrack = false;
    this.cleanRace = true;
    this.resetDamage();
    this.currentSplits.fill(-1);
    this.bestSplits = null;
    this.deltaTime = null;
    for (const w of this.wheels) {
      w.tempC = 72;
      w.brakeTempC = 110;
      w.slipRatio = 0;
      w.slipAngle = 0;
      w.isSkidding = false;
    }
  }

  private getEngineTorque(rpm: number): number {
    const s = this.spec;
    const clamped = THREE.MathUtils.clamp(rpm, s.idleRpm * 0.6, s.maxRpm);
    if (clamped <= s.peakTorqueRpm) {
      // Generous low-end buildup (stronger for twin-turbo V6)
      const t = (clamped - s.idleRpm * 0.6) / Math.max(1, s.peakTorqueRpm - s.idleRpm * 0.6);
      const base = s.engineType === 'v6tt' ? 0.68 : 0.62;
      return s.peakTorqueNm * (base + (1 - base) * Math.pow(t, 0.72));
    } else {
      // Smooth taper above peak torque toward redline
      const t = (clamped - s.peakTorqueRpm) / Math.max(1, s.maxRpm - s.peakTorqueRpm);
      const drop = s.engineType === 'v12' || s.engineType === 'flat6' ? 0.14 : 0.22;
      return s.peakTorqueNm * (1 - drop * t * t);
    }
  }

  private pacejka(slip: number, B: number, C: number, E: number): number {
    const bx = B * slip;
    return Math.sin(C * Math.atan(bx - E * (bx - Math.atan(bx))));
  }

  /**
   * Advances vehicle physics by fixed step `dt` (typically 1/120 s).
   */
  public step(
    dt: number,
    input: InputState,
    track: TrackData,
    settings: GameSettings,
    canMove: boolean,
    raceActive: boolean,
    totalLaps: number,
    simTime: number
  ): PhysicsEvents {
    const events: PhysicsEvents = {
      shifted: null,
      backfireTriggered: false,
      impactIntensity: 0,
      impactPos: null,
      impactLocalPos: null,
      wingDetachedNow: false,
      punctureNow: false,
      jumpStartNow: false,
      penaltyApplied: false,
      outOfFuel: false,
      lapCompleted: null,
      lapTime: null,
      isNewBestLap: false,
      finishedRace: false,
    };

    const spec = this.spec;
    // Jump-start penalty lands the moment the race goes live
    if (canMove && this.jumpStartFlagged && !this.penaltyDone) {
      this.penaltyDone = true;
      this.penaltySeconds += 5;
      events.penaltyApplied = true;
    }
    this.backfire = Math.max(0, this.backfire - dt * 5.8);
    this.shiftCooldown = Math.max(0, this.shiftCooldown - dt);
    this.stepSoftBody(canMove ? dt : 0, settings.damage);
    this.misfireTimer = Math.max(0, this.misfireTimer - dt);

    // Rising edges for manual shift paddles
    const shiftUpEdge = input.shiftUp && !this.prevShiftUp;
    const shiftDownEdge = input.shiftDown && !this.prevShiftDown;
    this.prevShiftUp = input.shiftUp;
    this.prevShiftDown = input.shiftDown;

    // 1. Pre-launch hold during countdown (allow revving the engine on the grid!)
    if (!canMove) {
      this.throttleOut = input.throttle;
      this.brakeOut = Math.max(0.25, input.brake);
      // Grid revving sips fuel
      this.fuelKg = Math.max(0, this.fuelKg - 0.16 * (0.2 + 0.8 * input.throttle) * dt * 0.35);
      // Jump start: launch-throttle input before the lights go out
      if (this.isPlayer && input.throttle > 0.8 && !this.jumpStartFlagged) {
        this.jumpStartFlagged = true;
        events.jumpStartNow = true;
      }
      const targetRpm =
        spec.idleRpm + input.throttle * (spec.redlineRpm * 0.92 - spec.idleRpm);
      this.rpm += (targetRpm - this.rpm) * Math.min(1, dt * 8.5);
      if (this.rpm > spec.redlineRpm * 0.89 && input.throttle > 0.7) {
        this.revLimiterPhase += dt * 42;
        this.rpm -= Math.sin(this.revLimiterPhase) * 140;
      }
      // Still allow turning front wheels slightly on the grid
      const targetSteer = input.steer * spec.maxSteerRad * 0.65;
      this.steerAngle += (targetSteer - this.steerAngle) * Math.min(1, dt * 9);
      this.wheels[0].steerAngle = this.steerAngle;
      this.wheels[1].steerAngle = this.steerAngle;
      this.kerbRumble = 0;
      this.maxSlip = 0;
      this.absActive = false;
      this.tcsActive = false;
      return events;
    }

    // 2. Local basis & velocity decomposition
    const fx = Math.sin(this.yaw);
    const fz = Math.cos(this.yaw);
    const rx = -Math.cos(this.yaw);
    const rz = Math.sin(this.yaw);
    this.vLong = this.vx * fx + this.vz * fz;
    this.vLatR = this.vx * rx + this.vz * rz;
    this.speed = Math.hypot(this.vx, this.vz);

    // 3. Project to track surface
    this.proj = track.project(this.x, this.z, this.sampleHint);
    this.sampleHint = this.proj.sampleIndex;
    this.surface = this.proj.surface;
    this.offTrack = this.surface === 'grass' || this.surface === 'gravel';
    this.roadNormal.copy(this.proj.normal);

    // Check wrong-way
    const align = fx * this.proj.tangent.x + fz * this.proj.tangent.z;
    this.wrongWay = raceActive && !this.finished && align < -0.35 && this.speed > 5;

    // 4. Speed-sensitive GT-style steering (crisp & progressive on keyboard & gamepad!)
    const speedKmh = this.speed * 3.6;
    const speedFactor = 1 / (1 + Math.pow(speedKmh / 108, 1.42));
    const dynMaxSteer = THREE.MathUtils.clamp(
      spec.maxSteerRad * (0.145 + 0.855 * speedFactor),
      0.068,
      spec.maxSteerRad
    );

    if (input.isAnalogSteer) {
      const shaped = Math.sign(input.steer) * Math.pow(Math.abs(input.steer), 1.3);
      this.steerNorm += (shaped - this.steerNorm) * Math.min(1, dt * 16);
    } else {
      const target = input.steer;
      const isReturning = Math.abs(target) < 0.05 || Math.sign(target) !== Math.sign(this.steerNorm);
      const rate = isReturning
        ? 8.5 + speedKmh * 0.02
        : 4.4 / (1 + speedKmh * 0.0045);
      const diff = target - this.steerNorm;
      const stepAmt = Math.sign(diff) * Math.min(Math.abs(diff), rate * dt);
      this.steerNorm += stepAmt;
    }

    // Subtle self-aligning countersteer assist for players (keeps GT3 cars catchable on keyboard)
    let counterSteer = 0;
    if (this.isPlayer && this.vLong > 10 && !input.isAnalogSteer) {
      const bodySlip = Math.atan2(this.vLatR, Math.max(8, this.vLong));
      const assistGain = settings.tcs === 0 ? 0.14 : 0.24 + settings.tcs * 0.05;
      // If sliding RIGHT (bodySlip > 0), steer RIGHT (negative) to catch
      counterSteer = THREE.MathUtils.clamp(-bodySlip * assistGain, -0.16, 0.16);
    }
    // Bent suspension alignment pull when Damage Physics is ON
    // Front damage (bent steering arms / radiator hit) reduces how far the wheel can turn
    const dmgSteerAuth = settings.damage
      ? Math.max(0.6, 1 - this.damage.front * 0.32 - this.damage.overall * 0.06)
      : 1;
    this.steerAngle = THREE.MathUtils.clamp(
      this.steerNorm * dynMaxSteer * dmgSteerAuth + counterSteer,
      -spec.maxSteerRad,
      spec.maxSteerRad
    );

    // 5. Auto-reverse / Manual gearbox & RPM calculation
    let throttle = THREE.MathUtils.clamp(input.throttle, 0, 1);
    let brake = THREE.MathUtils.clamp(input.brake, 0, 1);
    const useAuto = !this.isPlayer || settings.transmission === 'auto';

    if (useAuto) {
      if (this.gear >= 0) {
        if (this.vLong < 1.0 && brake > 0.35 && throttle < 0.1) {
          this.reverseHoldTimer += dt;
          if (this.reverseHoldTimer > 0.28) {
            this.gear = -1;
            this.pendingGear = -1;
            this.reverseHoldTimer = 0;
          }
        } else {
          this.reverseHoldTimer = 0;
        }
      } else {
        // In reverse: S/Brake drives backward, W/Throttle brakes & returns to 1st
        if (throttle > 0.25) {
          if (this.vLong > -1.5) {
            this.gear = 1;
            this.pendingGear = 1;
          } else {
            const tmp = throttle;
            throttle = 0;
            brake = tmp;
          }
        } else {
          throttle = brake;
          brake = 0;
        }
      }
    } else {
      // Manual shifting
      if (shiftUpEdge && this.shiftTimer <= 0 && this.gear < spec.gearRatios.length) {
        const next = this.gear === -1 ? 1 : this.gear + 1;
        this.triggerShift(next, events);
      } else if (shiftDownEdge && this.shiftTimer <= 0 && this.gear > -1) {
        const next = this.gear === 1 ? (this.vLong < 4 ? -1 : 1) : this.gear - 1;
        if (next !== this.gear) this.triggerShift(next, events);
      }
    }

    // Active gear ratio
    if (this.shiftTimer > 0) {
      this.shiftTimer -= dt;
      if (this.shiftTimer <= 0) {
        this.gear = this.pendingGear;
      }
    }

    const activeRatio =
      this.gear === -1
        ? -spec.reverseRatio
        : this.gear >= 1
          ? spec.gearRatios[Math.min(spec.gearRatios.length - 1, this.gear - 1)]
          : 0;

    // Couple wheel RPM to engine RPM
    const drivenRadius = spec.wheelRadiusR;
    const wheelRpm = (this.vLong / (2 * Math.PI * drivenRadius)) * 60;
    const coupledRpm = Math.abs(wheelRpm * activeRatio * spec.finalDrive);
    // Smooth clutch slip at launch in 1st / Reverse
    const clutchFloor =
      Math.abs(this.gear) === 1 && Math.abs(this.vLong) < 10
        ? spec.idleRpm + throttle * 3100
        : spec.idleRpm;
    const targetRpm = THREE.MathUtils.clamp(
      Math.max(coupledRpm, clutchFloor),
      spec.idleRpm * 0.9,
      spec.maxRpm + 120
    );
    this.rpm += (targetRpm - this.rpm) * Math.min(1, dt * (this.shiftTimer > 0 ? 18 : 22));

    // Automatic transmission shift decisions (smartly holds gear through heavy lateral cornering!)
    if (useAuto && this.gear >= 1 && this.shiftTimer <= 0 && this.shiftCooldown <= 0) {
      const upshiftRpm =
        spec.redlineRpm * (throttle > 0.7 ? 0.995 : 0.82);
      const downshiftRpm = spec.redlineRpm * (brake > 0.2 ? 0.56 : 0.44);
      const heavyCorner = Math.abs(this.gLat) > 1.05 && this.rpm < spec.redlineRpm * 1.01;
      if (
        this.rpm >= upshiftRpm &&
        this.gear < spec.gearRatios.length &&
        throttle > 0.15 &&
        !heavyCorner
      ) {
        this.triggerShift(this.gear + 1, events);
      } else if (this.rpm <= downshiftRpm && this.gear > 1) {
        // Verify downshift won't horribly over-rev
        const lowerRatio = spec.gearRatios[this.gear - 2];
        const predictedRpm = Math.abs(wheelRpm * lowerRatio * spec.finalDrive);
        if (predictedRpm < spec.maxRpm * 0.93) {
          this.triggerShift(this.gear - 1, events);
        }
      }
    }

    // Rev limiter soft cutoff
    let limiterCut = 1.0;
    if (this.rpm >= spec.maxRpm - 60 && throttle > 0.1) {
      this.revLimiterPhase += dt * 55;
      limiterCut = Math.sin(this.revLimiterPhase) > 0 ? 0.12 : 0.85;
    }

    // 6. Dynamic 4-wheel weight transfer & aerodynamic downforce
    const m = spec.weightKg + this.fuelKg; // car lightens as fuel burns — realistic lap-time gain
    const vSq = this.speed * this.speed;
    const frontalArea = 2.05;
    // Fuel burn: realistic GT-scale consumption scaling with throttle and engine speed
    const rpmFrac = THREE.MathUtils.clamp(this.rpm / spec.maxRpm, 0, 1);
    const burn =
      0.16 * (0.25 + 0.75 * throttle) * (0.4 + 0.6 * rpmFrac) * dt;
    this.fuelKg = Math.max(0, this.fuelKg - burn);
    if (this.fuelKg <= 0.001 && throttle > 0.05 && !this.outOfFuelFlagged) {
      this.outOfFuelFlagged = true;
      events.outOfFuel = true;
    }

    const dmgOn = settings.damage;
    // The player feels the full BeamNG-style penalty; AI cars get a softer version
    // so a battered opponent can still complete the lap instead of crawling forever.
    const sev = dmgOn ? (this.isPlayer ? 1 : 0.32) : 0;
    const dmgDragMult = 1 + (this.damage.front + this.damage.left + this.damage.right) * 0.09 * sev + this.damage.aero * 0.06 * sev;
    const dmgDownMult = Math.max(1 - 0.42 * sev, 1 - this.damage.aero * 0.42 * sev);
    const dmgPowerMult = Math.max(1 - 0.46 * sev, 1 - this.damage.engine * 0.46 * sev);
    const dmgGripMult = Math.max(1 - 0.2 * sev, 1 - this.damage.overall * 0.2 * sev);
    const dmgBrakeMult = Math.max(1 - 0.3 * sev, 1 - (this.damage.front * 0.22 + this.damage.rear * 0.08) * sev);
    // Flat or leaking tyres lose grip on their axle (full effect for everyone — punctures are punctures)
    const tyreGripF = dmgOn ? 1 - 0.34 * (this.damage.tyres[0] + this.damage.tyres[1]) * 0.5 : 1;
    const tyreGripR = dmgOn ? 1 - 0.34 * (this.damage.tyres[2] + this.damage.tyres[3]) * 0.5 : 1;
    // One-sided damage / flat tyres make the car pull toward that side (needs counter-steer)
    const tyreL = (this.damage.tyres[0] + this.damage.tyres[2]) * 0.5;
    const tyreR = (this.damage.tyres[1] + this.damage.tyres[3]) * 0.5;
    const dmgPullTorque = dmgOn
      ? ((this.damage.left - this.damage.right) * 1800 + (tyreL - tyreR) * 2600) *
        THREE.MathUtils.clamp(this.speed / 25, 0, 1) * (this.isPlayer ? 1 : 0.5)
      : 0;

    const effDrag = spec.dragCoeff * dmgDragMult * (1 - this.draftFactor);
    const aeroDragN = 0.5 * AIR_DENSITY * effDrag * frontalArea * vSq;
    const aeroDownN =
      0.5 * AIR_DENSITY * spec.downforceCoeff * dmgDownMult * (1 - this.dirtyAir) * frontalArea * vSq;

    const totalWeight = m * GRAVITY;
    const staticF = totalWeight * spec.weightBiasF + aeroDownN * 0.42;
    const staticR = totalWeight * (1 - spec.weightBiasF) + aeroDownN * 0.58;

    const longTransfer = THREE.MathUtils.clamp(
      (m * this.ax * spec.cgHeight) / spec.wheelbase,
      -staticF * 0.52,
      staticF * 0.52
    );
    const fzFront = Math.max(1200, staticF - longTransfer);
    const fzRear = Math.max(1200, staticR + longTransfer);

    const latTransferF = THREE.MathUtils.clamp(
      (m * this.ay * spec.cgHeight * 0.52) / spec.trackWidthF,
      -fzFront * 0.42,
      fzFront * 0.42
    );
    const latTransferR = THREE.MathUtils.clamp(
      (m * this.ay * spec.cgHeight * 0.48) / spec.trackWidthR,
      -fzRear * 0.42,
      fzRear * 0.42
    );

    // Individual wheel loads (FL=0, FR=1, RL=2, RR=3)
    // Accelerating RIGHT (ay > 0) shifts load toward LEFT (FL, RL)
    const wheelFz = [
      fzFront * 0.5 + latTransferF,
      fzFront * 0.5 - latTransferF,
      fzRear * 0.5 + latTransferR,
      fzRear * 0.5 - latTransferR,
    ];

    // Tire load sensitivity & temperature grip multiplier
    const avgTemp =
      (this.wheels[0].tempC +
        this.wheels[1].tempC +
        this.wheels[2].tempC +
        this.wheels[3].tempC) *
      0.25;
    const tempGrip =
      avgTemp < 70
        ? 0.94 + ((avgTemp - 30) / 40) * 0.06
        : avgTemp <= 105
          ? 1.0
          : Math.max(0.84, 1 - ((avgTemp - 105) / 50) * 0.16);

    const surfGrip = SURFACE_GRIP[this.surface];
    const racingLineBonus =
      this.surface === 'asphalt' && Math.abs(this.proj.lateral - this.proj.racingOffset) < 2.2
        ? 1.025
        : 1.0;

    // 7. Traction Control (TCS) & Engine Drive Force
    this.tcsActive = false;
    let effThrottle = this.shiftTimer > 0 ? 0.08 : throttle * limiterCut;
    if (this.fuelKg <= 0.001) effThrottle = 0; // dry tank: engine starves
    // Engine misfires: heavy engine damage randomly cuts torque for a fraction of a second
    if (dmgOn && this.damage.engine > 0.3 && this.misfireTimer <= 0 && throttle > 0.5) {
      if (Math.random() < dt * this.damage.engine * 1.8) this.misfireTimer = 0.09 + Math.random() * 0.08;
    }
    if (this.misfireTimer > 0) effThrottle *= 0.12;
    const tcsLevel = this.isPlayer ? settings.tcs : 2;
    if (tcsLevel > 0 && effThrottle > 0.25 && this.vLong > 2) {
      const slipCheck = Math.abs(Math.atan2(this.vLatR, Math.max(6, this.vLong)));
      const yawExcess = Math.abs(this.yawRate) * Math.max(0, slipCheck - 0.045);
      const offPenalty = this.offTrack ? 0.35 : 0;
      const limit = [1, 0.145, 0.105, 0.075][tcsLevel];
      if (slipCheck > limit || yawExcess > 0.09 || offPenalty > 0) {
        const cut = THREE.MathUtils.clamp(
          (slipCheck - limit) * 4.5 + yawExcess * 4 + offPenalty,
          0,
          0.62
        );
        if (cut > 0.08) {
          effThrottle *= 1 - cut;
          this.tcsActive = true;
        }
      }
    }
    this.throttleOut = effThrottle;

    const drivetrainEff = 0.89;
    const engineTorque = this.getEngineTorque(this.rpm);
    const rawDriveForce =
      effThrottle > 0.01 && activeRatio !== 0
        ? (engineTorque * dmgPowerMult * effThrottle * activeRatio * spec.finalDrive * drivetrainEff) /
          drivenRadius
        : 0;

    // Gentle engine braking when off-throttle
    const engineBrakeN =
      throttle < 0.04 && this.vLong > 3 ? (this.rpm / spec.maxRpm) * 1450 : 0;

    // 8. ABS-modulated Braking Force
    this.absActive = false;
    let effBrake = brake;
    const useAbs = this.isPlayer ? settings.abs : true;
    const maxBrakeMu = spec.tireGrip * surfGrip * tempGrip;
    // Brake fade: overheated rotors lose friction (rewards brake management)
    const fadeF = (t: number) => (t < 520 ? 1 : Math.max(0.6, 1 - ((t - 520) / 330) * 0.4));
    const axleFadeF = fadeF((this.wheels[0].brakeTempC + this.wheels[1].brakeTempC) * 0.5);
    const axleFadeR = fadeF((this.wheels[2].brakeTempC + this.wheels[3].brakeTempC) * 0.5);
    const requestedBrakeF = effBrake * spec.brakeForceN * spec.brakeBiasF * dmgBrakeMult * axleFadeF;
    const requestedBrakeR =
      effBrake * spec.brakeForceN * (1 - spec.brakeBiasF) * dmgBrakeMult * axleFadeR + input.handbrake * 16000;

    let brakeF = requestedBrakeF;
    let brakeR = requestedBrakeR;
    const lockLimitF = fzFront * maxBrakeMu * 0.98;
    const lockLimitR = fzRear * maxBrakeMu * 0.96;

    let lockSlipF = 0;
    let lockSlipR = 0;
    if (this.speed > 4 && (brake > 0.15 || input.handbrake > 0.2)) {
      if (brakeF > lockLimitF) {
        if (useAbs) {
          brakeF = lockLimitF * (0.94 + Math.sin(simTime * 75) * 0.04);
          this.absActive = true;
          lockSlipF = 0.16;
        } else {
          brakeF = lockLimitF * 0.78; // locked tire drops friction!
          lockSlipF = 0.65;
        }
      }
      if (brakeR > lockLimitR && input.handbrake < 0.2) {
        if (useAbs) {
          brakeR = lockLimitR * (0.92 + Math.sin(simTime * 75 + 1.5) * 0.04);
          this.absActive = true;
          lockSlipR = 0.14;
        } else {
          brakeR = lockLimitR * 0.74;
          lockSlipR = 0.6;
        }
      } else if (input.handbrake >= 0.2) {
        brakeR = lockLimitR * 0.82;
        lockSlipR = 0.75;
      }
    }
    this.brakeOut = brake;

    const dirSign = Math.abs(this.vLong) < 0.25 ? 0 : Math.sign(this.vLong);
    let fxFront = rawDriveForce * spec.torqueSplitF - dirSign * brakeF;
    let fxRear = rawDriveForce * (1 - spec.torqueSplitF) - dirSign * (brakeR + engineBrakeN);

    // 9. Pacejka Lateral Tire Forces + Combined-Slip Friction Circle
    const lf = spec.wheelbase * (1 - spec.weightBiasF);
    const lr = spec.wheelbase * spec.weightBiasF;
    const denom = Math.hypot(this.vLong, 2.8);

    const vLatAxleF = this.vLatR - this.yawRate * lf;
    const vLatAxleR = this.vLatR + this.yawRate * lr;
    const alphaF = Math.atan2(
      vLatAxleF + this.vLong * Math.sin(this.steerAngle),
      denom
    );
    const alphaR = Math.atan2(vLatAxleR, denom);

    // Slight drivetrain-characteristic grip balance (MR agile, AWD planted, RR rotates crisply)
    const balF = spec.drivetrain === 'RR' ? 1.03 : spec.drivetrain === 'AWD' ? 0.97 : 1.01;
    const balR = spec.drivetrain === 'AWD' ? 1.04 : 1.055; // tiny inherent understeer stability
    const refLoad = totalWeight * 0.5;
    const wearGripF = 1 - ((this.tireWear[0] + this.tireWear[1]) * 0.5) * 0.45;
    const wearGripR = 1 - ((this.tireWear[2] + this.tireWear[3]) * 0.5) * 0.45;
    const muF =
      spec.tireGrip * dmgGripMult * tyreGripF * wearGripF * surfGrip * tempGrip * racingLineBonus * balF * Math.pow(fzFront / refLoad, -0.09);
    const muR =
      spec.tireGrip * dmgGripMult * tyreGripR * wearGripR * surfGrip * tempGrip * racingLineBonus * balR * Math.pow(fzRear / refLoad, -0.09);

    const peakFyF = fzFront * muF;
    const peakFyR = fzRear * muR * (input.handbrake > 0.25 ? 0.52 : 1.0);

    // Pacejka Magic Formula (B = stiffness, C = shape, E = curvature/progressive breakaway)
    let fyFront = -peakFyF * this.pacejka(alphaF, 9.6, 1.38, -0.25);
    let fyRear = -peakFyR * this.pacejka(alphaR, 10.4, 1.4, -0.15);

    // Combined-slip friction circle (trail braking & throttle-on-exit!)
    let spinSlipR = 0;
    const capAxle = (fxA: number, fyA: number, maxF: number, isRear: boolean): [number, number] => {
      const mag = Math.hypot(fxA, fyA);
      if (mag > maxF && mag > 1) {
        const scale = maxF / mag;
        if (isRear && fxA > maxF * 0.72) {
          spinSlipR = Math.min(0.9, (mag - maxF) / maxF);
        }
        return [fxA * scale, fyA * scale * 0.94];
      }
      return [fxA, fyA];
    };
    [fxFront, fyFront] = capAxle(fxFront, fyFront, fzFront * muF * 1.02, false);
    [fxRear, fyRear] = capAxle(fxRear, fyRear, fzRear * muR * 1.02, true);

    // 10. Slope gravity (elevation!) & banking lateral assist
    const slopeSin = THREE.MathUtils.clamp(this.proj.tangent.y * align, -0.3, 0.3);
    const gravLong = -m * GRAVITY * slopeSin;
    const bankSin = THREE.MathUtils.clamp(this.proj.right.y, -0.25, 0.25);
    const gravLatR = -m * GRAVITY * bankSin * align;

    // Rolling resistance
    const rollDragN = totalWeight * SURFACE_DRAG[this.surface] * dirSign;

    // Sum local forces
    const cosS = Math.cos(this.steerAngle);
    const sinS = Math.sin(this.steerAngle);
    const totalFx =
      fxFront * cosS + fyFront * sinS + fxRear - aeroDragN * dirSign - rollDragN + gravLong;
    const totalFy = fyFront * cosS - fxFront * sinS + fyRear + gravLatR;

    // Yaw torque (+ turns left): pushing front toward +right (fyFront > 0) turns RIGHT (-)
    const yawDamp = -this.yawRate * (420 + this.speed * 42);
    const torqueZ = -(fyFront * cosS - fxFront * sinS) * lf + fyRear * lr + yawDamp + dmgPullTorque;
    const inertiaY = m * (spec.wheelbase * spec.wheelbase + spec.width * spec.width) * 0.2;

    // Integrate accelerations
    const axLocal = totalFx / m;
    const ayLocal = totalFy / m;
    const yawAcc = torqueZ / inertiaY;

    // Transform local acceleration to world XZ
    const awx = axLocal * fx + ayLocal * rx;
    const awz = axLocal * fz + ayLocal * rz;
    this.vx += awx * dt;
    this.vz += awz * dt;
    this.yawRate += yawAcc * dt;
    this.yawRate = THREE.MathUtils.clamp(this.yawRate, -2.9, 2.9);

    // Clean stop when braking at creep speed (prevents tiny drift on hills while parked)
    if (this.speed < 0.35 && brake > 0.35 && throttle < 0.05) {
      this.vx *= 0.7;
      this.vz *= 0.7;
      this.yawRate *= 0.6;
    }

    // Clamp top speed safely to spec headroom
    const maxSpeedMs = (spec.topSpeedKmh / 3.6) * (1 + this.draftFactor * 0.28 + 0.025);
    const newSpd = Math.hypot(this.vx, this.vz);
    if (newSpd > maxSpeedMs) {
      const k = maxSpeedMs / newSpd;
      this.vx *= k;
      this.vz *= k;
    }
    if (this.gear === -1 && this.vLong < -19) {
      const excess = -19 - this.vLong;
      this.vx += fx * excess;
      this.vz += fz * excess;
    }

    // Integrate world pose
    this.x += this.vx * dt;
    this.z += this.vz * dt;
    this.yaw += this.yawRate * dt;

    // Smooth telemetry acceleration (for suspension + G-force dot)
    this.ax += (axLocal - this.ax) * Math.min(1, dt * 11);
    this.ay += (ayLocal - this.ay) * Math.min(1, dt * 11);
    this.gLong = this.ax / GRAVITY;
    this.gLat = this.ay / GRAVITY;

    // 11. Armco Barrier Containment (smooth sliding, zero snagging!)
    const afterProj = track.project(this.x, this.z, this.sampleHint);
    this.proj = afterProj;
    this.sampleHint = afterProj.sampleIndex;
    this.y = afterProj.height;

    const wallSign = Math.sign(afterProj.lateral);
    const outwardX = afterProj.right.x * wallSign;
    const outwardZ = afterProj.right.z * wallSign;
    const normalLocalX = outwardX * Math.cos(this.yaw) - outwardZ * Math.sin(this.yaw);
    const normalLocalZ = outwardX * Math.sin(this.yaw) + outwardZ * Math.cos(this.yaw);
    const noseToAxle = spec.length * 0.5 - spec.width * 0.48;
    const wallSupport = spec.width * 0.48 + Math.abs(normalLocalZ) * noseToAxle;
    const maxLat = afterProj.width * 0.5 + track.def.shoulderWidth - wallSupport;
    if (Math.abs(afterProj.lateral) > maxLat) {
      const side = Math.sign(afterProj.lateral);
      const pen = Math.abs(afterProj.lateral) - maxLat;
      this.x -= afterProj.right.x * side * pen;
      this.z -= afterProj.right.z * side * pen;

      // Reflect outward velocity component gently & scrub tangential friction
      const vOut = this.vx * afterProj.right.x * side + this.vz * afterProj.right.z * side;
      if (vOut > 0) {
        const restitution = settings.damage ? 0.15 : 0.24;
        this.vx -= afterProj.right.x * side * vOut * (1 + restitution);
        this.vz -= afterProj.right.z * side * vOut * (1 + restitution);
        // Frame-rate-independent wall scrape drag (was a fixed 0.94 per substep,
        // which at 120 Hz multiplied speed by ~0.02 during a half-second scrape)
        const scrape = Math.exp(-2.1 * dt);
        this.vx *= scrape;
        this.vz *= scrape;
        // Gently align yaw slightly back off wall
        const wallYaw = Math.atan2(afterProj.tangent.x, afterProj.tangent.z);
        let dYaw = wallYaw - this.yaw;
        while (dYaw > Math.PI) dYaw -= Math.PI * 2;
        while (dYaw < -Math.PI) dYaw += Math.PI * 2;
        if (Math.abs(dYaw) < 1.1) {
          this.yaw += dYaw * 0.08;
          this.yawRate *= 0.55;
        }
        const intensity = THREE.MathUtils.clamp(vOut / 22, 0.08, 1);
        if (intensity > 0.06) {
          const contactZ = Math.abs(normalLocalZ) > 0.1 ? Math.sign(normalLocalZ) * noseToAxle : 0;
          const wx = this.x + outwardX * (spec.width * 0.48) + Math.sin(this.yaw) * contactZ;
          const wz = this.z + outwardZ * (spec.width * 0.48) + Math.cos(this.yaw) * contactZ;
          // Impact in car-local coordinates (+X left, +Z forward)
          const dxW = wx - this.x;
          const dzW = wz - this.z;
          const fxW = Math.sin(this.yaw);
          const fzW = Math.cos(this.yaw);
          const lxW = Math.cos(this.yaw);
          const lzW = -Math.sin(this.yaw);
          const locX = dxW * lxW + dzW * lzW;
          const locZ = dxW * fxW + dzW * fzW;
          const hitRes = this.applyImpactDamage(locX, locZ, intensity, settings.damage, -normalLocalX, -normalLocalZ);
          if (intensity > 0.14) {
            events.impactIntensity = Math.max(events.impactIntensity, intensity);
            events.impactPos = { x: wx, y: this.y + 0.55, z: wz };
            events.impactLocalPos = { x: locX, y: 0.55, z: locZ };
            if (hitRes.wingDetached) events.wingDetachedNow = true;
            if (hitRes.punctured) events.punctureNow = true;
            if (vOut > 4.5 && raceActive) this.cleanRace = false;
          }
        }
      }
    }

    // 12. Visual Sprung Chassis Pitch / Roll / Kerb Rumble
    const kerbHit = this.surface === 'kerb' && this.speed > 5 ? 1 : 0;
    const offRough = this.offTrack && this.speed > 4 ? 0.65 : 0;
    this.kerbRumble = kerbHit * Math.min(1, this.speed / 35);
    const bumpWave =
      kerbHit * Math.sin(this.proj.s * 3.8) * 0.024 +
      offRough * Math.sin(this.proj.s * 2.1 + simTime * 19) * 0.018;

    // rotX > 0 dips nose (+Z) down when braking (ax < 0)
    const targetPitch = THREE.MathUtils.clamp(-this.ax * 0.0028, -0.045, 0.052);
    // Turning LEFT (accel LEFT, ay < 0) rolls body RIGHT (+X up, -X down => rotZ > 0)
    const targetRoll = THREE.MathUtils.clamp(-this.ay * 0.0034 + bumpWave * 0.3, -0.068, 0.068);
    const springK = 88;
    const springD = 12.5;
    this.pitchVel += ((targetPitch - this.pitch) * springK - this.pitchVel * springD) * dt;
    this.rollVel += ((targetRoll - this.roll) * springK - this.rollVel * springD) * dt;
    this.pitch += this.pitchVel * dt;
    this.roll += this.rollVel * dt;
    // Slight aero squat at high speed + curb bounce
    this.heave = -Math.min(0.032, aeroDownN / 260000) + bumpWave * 0.55;
    this.smoothedNormal.lerp(this.roadNormal, Math.min(1, dt * 14)).normalize();

    // 13. Update Wheel Telemetry, Thermal Model & World Coords
    const slipMagF = Math.max(Math.abs(alphaF), lockSlipF);
    const slipMagR = Math.max(Math.abs(alphaR), lockSlipR, spinSlipR);
    this.maxSlip = Math.max(slipMagF, slipMagR);
    const coolRate = 1 + this.speed * 0.045;
    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i];
      const isFront = i < 2;
      w.loadN = wheelFz[i];
      w.steerAngle = isFront ? this.steerAngle : 0;
      w.slipAngle = isFront ? alphaF : alphaR;
      w.slipRatio = isFront ? lockSlipF : Math.max(lockSlipR, spinSlipR);
      const rad = isFront ? spec.wheelRadiusF : spec.wheelRadiusR;
      const wheelSpinVel =
        isFront
          ? this.vLong * (1 - lockSlipF * 0.85)
          : this.vLong * (1 + spinSlipR * 0.9 - lockSlipR * 0.85);
      w.spinAngle += (wheelSpinVel / rad) * dt;
      w.compression = THREE.MathUtils.clamp(
        (wheelFz[i] - totalWeight * 0.25) / 110000 + bumpWave * 0.5 -
          (settings.damage ? this.damage.tyres[i] * 0.045 : 0),
        -0.09,
        0.055
      );
      w.isSkidding =
        this.speed > 5 &&
        ((isFront ? slipMagF : slipMagR) > 0.2 || (this.offTrack && this.speed > 10));

      // Tire temperature
      const slipWork = Math.min(1.2, (isFront ? slipMagF : slipMagR) * this.speed * 0.08);
      // Tire wear: sliding scrubbs rubber; rears work harder under drive
      this.tireWear[i] = Math.min(1, this.tireWear[i] + slipWork * dt * 0.0024 * (isFront ? 1 : 1.18));
      w.wear = this.tireWear[i];
      const heatIn = slipWork * 11.5;
      const heatOut = (w.tempC - 48) * 0.055 * coolRate;
      w.tempC = THREE.MathUtils.clamp(w.tempC + (heatIn - heatOut) * dt, 35, 132);

      // Brake rotor temperature (glows bright cherry-orange on heavy braking!)
      const brkWork =
        (isFront ? brakeF : brakeR) * this.speed * 0.00145;
      const brkCool = (w.brakeTempC - 65) * 0.11 * coolRate;
      w.brakeTempC = THREE.MathUtils.clamp(w.brakeTempC + (brkWork - brkCool) * dt, 50, 880);
    }
    this.updateWheelWorldPositions(bumpWave, 0, track);

    // Mud/dust coating accumulates off-track (visual + tiny aero roughness)
    if (this.offTrack && this.speed > 6) {
      this.dirt = Math.min(1, this.dirt + dt * (this.surface === 'gravel' ? 0.16 : 0.1));
    }

    // 14. Lap, Sector, Progress & Real-Time Delta Timing
    if (raceActive && !this.finished) {
      this.totalRaceTime += dt;
      this.currentLapTime += dt;

      const L = track.totalLength;
      const currS = afterProj.s;
      let ds = currS - this.lastS;
      if (ds < -L * 0.5) ds += L;
      if (ds > L * 0.5) ds -= L;

      const frac = currS / L;
      if (frac > 0.22 && frac < 0.45 && this.maxSectorReached === 0) this.maxSectorReached = 1;
      if (frac > 0.48 && frac < 0.72 && this.maxSectorReached === 1) this.maxSectorReached = 2;
      if (frac > 0.74 && frac < 0.96 && this.maxSectorReached === 2) this.maxSectorReached = 3;

      // Crossed start/finish line forward (from near L to near 0)
      if (this.lastS > L * 0.85 && currS < L * 0.15 && ds > 0) {
        if (!this.startedCrossed) {
          this.startedCrossed = true;
          this.currentLapTime = 0;
          this.currentSplits.fill(-1);
          this.maxSectorReached = 0;
        } else if (this.maxSectorReached >= 2) {
          const completedTime = this.currentLapTime;
          events.lapCompleted = this.lap;
          events.lapTime = completedTime;
          this.lastLapTime = completedTime;
          this.lapTimes.push(completedTime);
          if (this.bestLapTime === null || completedTime < this.bestLapTime) {
            this.bestLapTime = completedTime;
            events.isNewBestLap = true;
            this.bestSplits = this.currentSplits.slice();
          }
          this.currentLapTime = 0;
          this.currentSplits.fill(-1);
          this.maxSectorReached = 0;
          this.deltaTime = null;
          if (this.lap >= totalLaps) {
            this.finished = true;
            events.finishedRace = true;
          } else {
            this.lap += 1;
          }
        }
      }

      // Live delta ghost comparison
      if (this.startedCrossed && !this.finished) {
        const bucket = Math.min(DELTA_BUCKETS - 1, Math.floor(frac * DELTA_BUCKETS));
        if (this.currentSplits[bucket] < 0) {
          this.currentSplits[bucket] = this.currentLapTime;
        }
        if (this.bestSplits && this.bestSplits[bucket] >= 0) {
          const rawDelta = this.currentLapTime - this.bestSplits[bucket];
          this.deltaTime =
            this.deltaTime === null
              ? rawDelta
              : this.deltaTime + (rawDelta - this.deltaTime) * Math.min(1, dt * 6);
        }
      }

      // Cumulative progress for race standings
      if (!this.startedCrossed) {
        this.totalProgress = currS > L * 0.5 ? currS - L : currS;
      } else {
        this.totalProgress = (this.lap - 1) * L + currS;
      }
      this.lastS = currS;
    } else if (this.finished) {
      const L = track.totalLength;
      this.totalProgress = totalLaps * L + 10000 - (this.totalRaceTime + this.penaltySeconds) * 10;
    }

    return events;
  }

  private triggerShift(nextGear: number, events: PhysicsEvents): void {
    const dir = nextGear > this.gear ? 'up' : 'down';
    this.pendingGear = nextGear;
    this.shiftTimer = this.spec.shiftTime;
    this.shiftCooldown = 0.24;
    events.shifted = dir;
    if ((dir === 'down' && this.rpm > this.spec.redlineRpm * 0.5) || (dir === 'up' && this.rpm > this.spec.redlineRpm * 0.9)) {
      this.backfire = 1.0;
      events.backfireTriggered = true;
    }
  }

  private updateWheelWorldPositions(_bump: number, _unused: number, track: TrackData): void {
    const s = this.spec;
    const halfWb = s.wheelbase * 0.5;
    const fx = Math.sin(this.yaw);
    const fz = Math.cos(this.yaw);
    const lx = Math.cos(this.yaw);
    const lz = -Math.sin(this.yaw);
    const offsets: Array<[number, number]> = [
      [s.trackWidthF * 0.5, halfWb],
      [-s.trackWidthF * 0.5, halfWb],
      [s.trackWidthR * 0.5, -halfWb],
      [-s.trackWidthR * 0.5, -halfWb],
    ];
    for (let i = 0; i < 4; i++) {
      const [ox, oz] = offsets[i];
      const wx = this.x + lx * ox + fx * oz;
      const wz = this.z + lz * ox + fz * oz;
      this.wheels[i].worldX = wx;
      this.wheels[i].worldZ = wz;
      // Exact plane height under each wheel using road surface normal (handles hills + banking!)
      const n = this.proj.normal;
      const ny = Math.max(0.5, n.y);
      this.wheels[i].worldY = this.y - ((wx - this.x) * n.x + (wz - this.z) * n.z) / ny;
      this.wheels[i].surface = track && this.proj ? this.proj.surface : 'asphalt';
    }
  }
}

/**
 * Resolves smooth 2-circle oriented car-to-car collisions + updates slipstream drafting factors.
 */
export interface CarContactHit {
  x: number;
  y: number;
  z: number;
  intensity: number;
  involvesPlayer: boolean;
  carA: CarPhysics;
  carB: CarPhysics;
  localA: { x: number; y: number; z: number };
  localB: { x: number; y: number; z: number };
  wingDetachedA: boolean;
  wingDetachedB: boolean;
  punctureA: boolean;
  punctureB: boolean;
}

export function resolveCarInteractions(
  cars: CarPhysics[],
  raceActive: boolean,
  damageEnabled: boolean
): CarContactHit[] {
  const hits: CarContactHit[] = [];

  for (const c of cars) {
    c.draftFactor = 0;
    c.dirtyAir = 0;
  }

  for (let i = 0; i < cars.length; i++) {
    const a = cars[i];
    const afx = Math.sin(a.yaw);
    const afz = Math.cos(a.yaw);

    for (let j = i + 1; j < cars.length; j++) {
      const b = cars[j];
      const dxC = b.x - a.x;
      const dzC = b.z - a.z;
      const distSq = dxC * dxC + dzC * dzC;

      // Slipstream / drafting (within 24m directly behind another fast car!)
      if (distSq < 26 * 26 && distSq > 16) {
        const dist = Math.sqrt(distSq);
        const alongA = (dxC * afx + dzC * afz) / dist;
        if (alongA > 0.965 && a.speed > 32) {
          a.draftFactor = Math.max(a.draftFactor, (1 - dist / 26) * 0.24);
        }
        const bfx = Math.sin(b.yaw);
        const bfz = Math.cos(b.yaw);
        const alongB = (-dxC * bfx - dzC * bfz) / dist;
        if (alongB > 0.965 && b.speed > 32) {
          b.draftFactor = Math.max(b.draftFactor, (1 - dist / 26) * 0.24);
        }
        // Dirty air: the FOLLOWING car loses downforce in the wake (the trade-off that
        // makes slipstream battles real — free speed on straights, understeer in corners)
        if (dist < 14 && (a.speed > 18 || b.speed > 18)) {
          const latNear = 1 - Math.min(1, Math.abs((a.x - b.x) * -bfz + (a.z - b.z) * bfx) / 3.2);
          if (latNear > 0) {
            const wake = (1 - dist / 14) * 0.3 * latNear;
            if (alongA < -0.5) {
              // b sits behind a -> b drives in a's wake
              b.dirtyAir = Math.max(b.dirtyAir, wake);
              a.dirtyAir = Math.max(a.dirtyAir, wake * 0.2);
            } else if (alongA > 0.5) {
              a.dirtyAir = Math.max(a.dirtyAir, wake);
              b.dirtyAir = Math.max(b.dirtyAir, wake * 0.2);
            } else {
              // side-by-side: both breathe disturbed air
              a.dirtyAir = Math.max(a.dirtyAir, wake * 0.5);
              b.dirtyAir = Math.max(b.dirtyAir, wake * 0.5);
            }
          }
        }
      }

      if (distSq > 6.2 * 6.2) continue;

      const bfx = Math.sin(b.yaw);
      const bfz = Math.cos(b.yaw);
      const rA = a.spec.width * 0.47;
      const rB = b.spec.width * 0.47;
      const minDist = rA + rB;
      const offA = a.spec.length * 0.27;
      const offB = b.spec.length * 0.27;

      for (const sa of [-1, 1]) {
        const axP = a.x + afx * sa * offA;
        const azP = a.z + afz * sa * offA;
        for (const sb of [-1, 1]) {
          const bxP = b.x + bfx * sb * offB;
          const bzP = b.z + bfz * sb * offB;
          const dx = bxP - axP;
          const dz = bzP - azP;
          const d2 = dx * dx + dz * dz;
          if (d2 >= minDist * minDist || d2 < 1e-6) continue;

          const d = Math.sqrt(d2);
          const nx = dx / d;
          const nz = dz / d;
          const pen = minDist - d;

          // Position separation
          const sep = pen * 0.52;
          a.x -= nx * sep;
          a.z -= nz * sep;
          b.x += nx * sep;
          b.z += nz * sep;

          // Impulse resolution
          const rvx = b.vx - a.vx;
          const rvz = b.vz - a.vz;
          const relNorm = rvx * nx + rvz * nz;
          if (relNorm < 0) {
            const restitution = damageEnabled ? 0.08 : 0.22;
            const invA = 1 / a.spec.weightKg;
            const invB = 1 / b.spec.weightKg;
            const impulse = -(1 + restitution) * relNorm / (invA + invB);
            const impA = impulse * invA;
            const impB = impulse * invB;
            a.vx -= nx * impA;
            a.vz -= nz * impA;
            b.vx += nx * impB;
            b.vz += nz * impB;

            // Gentle yaw nudge on side taps
            a.yawRate += sa * (nx * afz - nz * afx) * impA * 0.055;
            b.yawRate -= sb * (nx * bfz - nz * bfx) * impB * 0.055;

            const intensity = THREE.MathUtils.clamp(-relNorm / 18, 0.06, 1);
            if (intensity > 0.06) {
              const involvesPlayer = a.isPlayer || b.isPlayer;
              const hx = (axP + bxP) * 0.5;
              const hy = (a.y + b.y) * 0.5 + 0.55;
              const hz = (azP + bzP) * 0.5;
              const toLocal = (car: CarPhysics) => {
                const dxW = hx - car.x;
                const dzW = hz - car.z;
                return {
                  x: dxW * Math.cos(car.yaw) - dzW * Math.sin(car.yaw),
                  y: 0.55,
                  z: dxW * Math.sin(car.yaw) + dzW * Math.cos(car.yaw),
                };
              };
              const localA = toLocal(a);
              const localB = toLocal(b);
              const resA = a.applyImpactDamage(localA.x, localA.z, intensity, damageEnabled,
                -nx * Math.cos(a.yaw) + nz * Math.sin(a.yaw), -nx * afx - nz * afz);
              const resB = b.applyImpactDamage(localB.x, localB.z, intensity, damageEnabled,
                nx * Math.cos(b.yaw) - nz * Math.sin(b.yaw), nx * bfx + nz * bfz);
              if (intensity > 0.14) {
                hits.push({
                  x: hx,
                  y: hy,
                  z: hz,
                  intensity,
                  involvesPlayer,
                  carA: a,
                  carB: b,
                  localA,
                  localB,
                  wingDetachedA: resA.wingDetached,
                  wingDetachedB: resB.wingDetached,
                  punctureA: resA.punctured,
                  punctureB: resB.punctured,
                });
                if (raceActive && -relNorm > 5.5) {
                  a.cleanRace = false;
                  b.cleanRace = false;
                }
              }
            }
          }
        }
      }
    }
  }
  return hits;
}
