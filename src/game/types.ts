/**
 * Shared types and coordinate conventions for APEX GT.
 *
 * WORLD / CAR COORDINATE CONVENTION (Right-handed Three.js):
 *   +Y = UP
 *   +Z = CAR LOCAL FORWARD
 *   +X = CAR LOCAL LEFT
 *   -X = CAR LOCAL RIGHT (forward × up = (0,0,1) × (0,1,0) = (-1,0,0))
 *
 *   Yaw angle rotates around +Y:
 *     forward = (sin(yaw), 0, cos(yaw))
 *     right   = (-cos(yaw), 0, sin(yaw))
 *     Positive yaw turns LEFT; negative yaw turns RIGHT.
 *
 *   Track lateral offset:
 *     lateral = dot(pos - sample.pos, sample.right)
 *     lateral > 0 => right of centerline; lateral < 0 => left of centerline.
 */

import type * as THREE from 'three';

export type GamePhase = 'menu' | 'countdown' | 'racing' | 'paused' | 'finished';
export type MenuDrawer = 'none' | 'garage' | 'circuit' | 'settings' | 'online';
export type RaceMode = 'race' | 'timetrial';
export type TimeOfDay = 'morning' | 'noon' | 'golden' | 'dusk';
export type CameraMode = 'chase' | 'far' | 'hood' | 'cockpit' | 'bumper';
export type RacingLineMode = 'off' | 'brake' | 'full';
export type Difficulty = 'club' | 'pro' | 'master' | 'insane';
export type GraphicsQuality = 'high' | 'medium' | 'low';
export type Drivetrain = 'MR' | 'FR' | 'AWD' | 'RR';
export type EngineType = 'v10' | 'v6tt' | 'flat6' | 'v12' | 'v8';
export type CarArchetype = 'gt3' | 'm4csl' | 'p911' | 'sl63' | 'centenario' | 'f40' | 'gtr35' | 'corvette';

export interface DamageState {
  front: number; // 0..1
  rear: number; // 0..1
  left: number; // 0..1
  right: number; // 0..1
  engine: number; // 0..1
  aero: number; // 0..1
  overall: number; // 0..1
  wingDetached: boolean;
  tyres: [number, number, number, number]; // leak 0..1 for FL, FR, RL, RR (1 = flat)
}
export type SurfaceType = 'asphalt' | 'kerb' | 'grass' | 'gravel';
export type TrackTheme = 'alpine' | 'fuji' | 'coastal' | 'desert';

export interface PaintFinish {
  id: string;
  name: string;
  hex: string;
  accentHex: string;
  metalness: number;
  roughness: number;
  clearcoat: number;
  caliperHex: string;
  price?: number; // credits to unlock (undefined/0 = free)
}

export interface CarSpec {
  id: string;
  name: string;
  maker: string;
  category: string;
  archetype: CarArchetype;
  engineType: EngineType;
  drivetrain: Drivetrain;
  pp: number; // Performance Points (GT-style)
  powerHp: number;
  weightKg: number;
  topSpeedKmh: number;
  zeroToHundred: number;
  // Physical dimensions (meters)
  length: number;
  width: number;
  height: number;
  wheelbase: number;
  trackWidthF: number;
  trackWidthR: number;
  wheelRadiusF: number;
  wheelRadiusR: number;
  wheelWidthF: number;
  wheelWidthR: number;
  cgHeight: number;
  weightBiasF: number; // 0..1 fraction on front axle
  // Engine & drivetrain
  idleRpm: number;
  redlineRpm: number;
  maxRpm: number;
  peakTorqueNm: number;
  peakTorqueRpm: number;
  gearRatios: number[]; // index 0 = 1st gear
  reverseRatio: number;
  finalDrive: number;
  shiftTime: number; // seconds
  torqueSplitF: number; // 0 for RWD, 0.35 for AWD
  // Aero & Grip
  dragCoeff: number;
  downforceCoeff: number;
  tireGrip: number;
  brakeForceN: number;
  brakeBiasF: number;
  maxSteerRad: number;
  // Default visual paint id
  defaultPaintId: string;
  number: string;
  // Rating bars (0..100) for compact garage display
  stats: {
    speed: number;
    accel: number;
    braking: number;
    cornering: number;
  };
  // Attribution for the 3D vehicle model (CC BY / CC BY-SA)
  credit: string;
  price?: number; // credits to buy in the dealership (undefined/0 = owned by default)
}

export interface TrackControlPoint {
  x: number;
  y: number;
  z: number;
  bank?: number; // radians, positive tilts right edge up (good for left turn)
  width?: number;
  gravelL?: boolean;
  gravelR?: boolean;
}

export interface TrackDef {
  id: string;
  name: string;
  country: string;
  theme: TrackTheme;
  defaultTime: TimeOfDay;
  baseWidth: number;
  shoulderWidth: number;
  kerbColors: [string, string, string?];
  corners: number;
  controlPoints: TrackControlPoint[];
  scale: number;
  waterLevel?: number;
  waterStartX?: number;
}

export interface TrackSample {
  index: number;
  s: number; // cumulative arc-length from start/finish (m)
  pos: THREE.Vector3;
  tangent: THREE.Vector3; // forward unit vector
  right: THREE.Vector3; // horizontal/banked right unit vector
  up: THREE.Vector3; // banked road surface normal
  curvature: number; // signed rad/m (positive = turning right, negative = turning left)
  width: number; // total asphalt width
  bank: number;
  hasCurbL: boolean;
  hasCurbR: boolean;
  gravelL: boolean;
  gravelR: boolean;
  racingOffset: number; // lateral offset (m) for optimal racing line
  optimalSpeed: number; // target speed (m/s)
  brakeIntensity: number; // 0..1 braking urgency for racing line & gear hint
  suggestedGearRatio: number; // speed-derived hint
}

export interface TrackData {
  def: TrackDef;
  samples: TrackSample[];
  totalLength: number;
  elevationGain: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  // Pre-normalized 2D points [0..1] for crisp SVG minimap
  minimapPoints: Array<{ x: number; y: number }>;
  // Helper function for projecting world XZ to track coordinates
  project: (x: number, z: number, hintIndex?: number) => TrackProjection;
  sampleAtS: (s: number, outPos?: THREE.Vector3) => TrackSample;
}

export interface TrackProjection {
  s: number;
  lateral: number;
  height: number;
  normal: THREE.Vector3;
  right: THREE.Vector3;
  tangent: THREE.Vector3;
  width: number;
  sampleIndex: number;
  t: number; // 0..1 fraction between sampleIndex and next
  surface: SurfaceType;
  curvature: number;
  optimalSpeed: number;
  brakeIntensity: number;
  racingOffset: number;
  distSq: number;
}

export interface GameSettings {
  transmission: 'auto' | 'manual';
  tcs: 0 | 1 | 2 | 3;
  abs: boolean;
  racingLine: RacingLineMode;
  opponents: number; // 1..7
  difficulty: Difficulty;
  units: 'kmh' | 'mph';
  laps: 1 | 3 | 5;
  mode: RaceMode;
  volume: number; // 0..1
  muted: boolean;
  tune: TuneSetup;
  graphics: GraphicsQuality;
  damage: boolean;
  cameraShake: boolean;
}

export interface TuneSetup {
  finalDrive: number; // 0.86 (long) .. 1.16 (short)
  downforce: number; // 0.6 .. 1.4 multiplier
  brakeBiasF: number; // 0.55 .. 0.70 front bias
}

export interface InputState {
  throttle: number; // 0..1
  brake: number; // 0..1
  steer: number; // -1 (right) .. +1 (left)
  handbrake: number; // 0..1
  shiftUp: boolean;
  shiftDown: boolean;
  isAnalogSteer: boolean;
}

export interface WheelTelemetry {
  slipRatio: number;
  slipAngle: number;
  loadN: number;
  tempC: number; // 30..130
  brakeTempC: number; // 40..900
  compression: number; // -0.08..0.08 visual m
  spinAngle: number;
  steerAngle: number;
  surface: SurfaceType;
  worldX: number;
  worldY: number;
  worldZ: number;
  isSkidding: boolean;
  wear: number; // 0..1 tread wear
}

export interface DriverStanding {
  id: string;
  name: string;
  carName: string;
  isPlayer: boolean;
  position: number;
  lap: number;
  finished: boolean;
  totalTime: number;
  bestLap: number | null;
  gapSeconds: number;
  color: string;
  progress: number; // total distance covered
  minimapX: number;
  minimapY: number;
  heading: number;
}

export interface RadarBlip {
  id: string;
  dx: number; // meters right (+) / left (-) in player frame
  dz: number; // meters ahead (+) / behind (-) in player frame
  danger: boolean;
}

export interface TelemetrySnapshot {
  phase: GamePhase;
  countdownLights: number; // 0..5 red lights on
  countdownGo: boolean;
  speedKmh: number;
  rpm: number;
  redlineRpm: number;
  maxRpm: number;
  gear: number; // -1 = R, 0 = N, 1..7
  suggestedGear: number | null;
  brakeWarning: boolean;
  throttle: number;
  brake: number;
  steer: number;
  absActive: boolean;
  tcsActive: boolean;
  drsOrDraft: boolean;
  gLat: number; // lateral G (+ = right)
  gLong: number; // longitudinal G (+ = accel, - = brake)
  wheels: [WheelTelemetry, WheelTelemetry, WheelTelemetry, WheelTelemetry];
  position: number;
  totalDrivers: number;
  lap: number;
  totalLaps: number;
  currentLapTime: number;
  lastLapTime: number | null;
  bestLapTime: number | null;
  trackRecordTime: number | null;
  deltaTime: number | null; // vs best lap in seconds (negative = faster)
  totalRaceTime: number;
  wrongWay: boolean;
  offTrack: boolean;
  cleanRace: boolean;
  fuelPct: number;
  penaltySeconds: number;
  dirtyAir: boolean;
  banner: { text: string; sub?: string; tone: 'neutral' | 'good' | 'warn' | 'gold' } | null;
  standings: DriverStanding[];
  radar: RadarBlip[];
  cameraMode: CameraMode;
  lookingBack: boolean;
  carName: string;
  trackName: string;
  minimapPoints: Array<{ x: number; y: number }>;
  playerHeading: number;
  gamepadConnected: boolean;
  raceElapsed: number;
  rewards: { credits: number; xp: number; balance: number; points: number; fastestLap: boolean; insaneBonus: number } | null;
  lapHistory: number[];
  damage: DamageState;
  damageEnabled: boolean;
  netInfo: { role: 'off' | 'host' | 'guest'; ping: number };
}

export interface NetLobbyPlayer {
  connId: string; // '' for the host
  name: string;
  carId: string;
  paintId: string;
  isHost: boolean;
  isYou: boolean;
}

export interface NetUiState {
  status: 'off' | 'hosting' | 'joining' | 'guest';
  code: string;
  hostName: string;
  inRace: boolean; // host is mid-race (late joiners wait in lobby)
  players: NetLobbyPlayer[];
  ping: number;
  error: string | null;
}

export interface TimePreset {
  id: TimeOfDay;
  label: string;
  sunElevation: number; // degrees
  sunAzimuth: number; // degrees
  sunColor: string;
  sunIntensity: number;
  hemiSky: string;
  hemiGround: string;
  hemiIntensity: number;
  fogColor: string;
  fogDensity: number;
  skyZenith: string;
  skyHorizon: string;
  skyGround: string;
  cloudTint: string;
  exposure: number;
  headlightsOn: boolean;
  envIntensity: number;
}
