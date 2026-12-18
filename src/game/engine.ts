import * as THREE from 'three';
import { AIDriver } from './ai';
import { RacingAudio } from './audio';
import { CameraMotion } from './cameraMotion';
import type { CarVisualHandle } from './carMesh';
import { buildCarVisual, withEffectiveDims } from './modelCar';
import {
  AI_DRIVERS,
  applyUpgradesToSpec,
  DEFAULT_SETTINGS,
  DIFFICULTY_REWARD_MULT,
  ENGINE_CYLINDERS,
  FASTEST_LAP_POINT,
  MAX_UPGRADE_LEVEL,
  CARS as ALL_CARS,
  getCarById,
  getPaintById,
  getTrackById,
  PAINT_FINISHES,
  STARTER_CARS,
  upgradeCost,
  insanePodiumBonus,
  racePoints,
  TIME_PRESETS,
} from './data';
import { EffectsSystem } from './effects';
import {
  makeRoomCode,
  NetSession,
  SnapBuffer,
  SNAP_FLAG,
  type GuestMsg,
  type HostMsg,
  type NetCarInfo,
  type NetCarSnap,
} from './net';
import { CarPhysics, resolveCarInteractions } from './physics';
import { createSkySystem, type SkySystem } from './sky';
import { createTextureLibrary, type TextureLibrary } from './textures';
import { buildTrackData, buildTrackScene, type TrackSceneHandle } from './trackBuilder';
import type {
  CameraMode,
  DriverStanding,
  GamePhase,
  GameSettings,
  GraphicsQuality,
  InputState,
  MenuDrawer,
  NetLobbyPlayer,
  NetUiState,
  PaintFinish,
  RadarBlip,
  TelemetrySnapshot,
  TimeOfDay,
  TimePreset,
  TrackData,
} from './types';

const FIXED_DT = 1 / 120;
const CAMERA_ORDER: CameraMode[] = ['chase', 'far', 'hood', 'cockpit', 'bumper'];
const RECORDS_KEY = 'apexgt_records_v1';
const PROFILE_KEY = 'apexgt_profile_v1';

interface CarEntity {
  physics: CarPhysics;
  visual: CarVisualHandle;
  ai: AIDriver | null;
  lastImpactMs: number;
  lastImpactIntensity: number;
  remoteConn?: string; // host-side: the guest connection driving this car
  paint?: PaintFinish;
}

interface PendingImpact {
  wx: number;
  wy: number;
  wz: number;
  lx: number;
  ly: number;
  lz: number;
  intensity: number;
  wingDetached: boolean;
  puncture: boolean;
}

function sanitizeUpgrades(v: unknown): number[] {
  const out = [0, 0, 0, 0, 0, 0];
  if (Array.isArray(v)) {
    for (let i = 0; i < 6; i++) {
      const n = Math.round(Number(v[i] ?? 0));
      out[i] = Number.isFinite(n) ? Math.max(0, Math.min(MAX_UPGRADE_LEVEL, n)) : 0;
    }
  }
  return out;
}

export interface EngineCallbacks {
  onTelemetry: (snap: TelemetrySnapshot) => void;
  onPhaseChange: (phase: GamePhase) => void;
  onNetState: (state: NetUiState) => void;
}

export class RacingEngine {
  private container: HTMLElement;
  private callbacks: EngineCallbacks;

  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private textures: TextureLibrary;
  private sky: SkySystem;
  private effects: EffectsSystem;
  private audio: RacingAudio;

  private trackData!: TrackData;
  private trackScene: TrackSceneHandle | null = null;
  private trackLengths = new Map<string, number>();

  private cars: CarEntity[] = [];
  private entityByPhysics = new Map<CarPhysics, CarEntity>();
  private pendingImpacts = new Map<CarEntity, PendingImpact>();
  private player!: CarEntity;
  private cooldownAI = new AIDriver(0.85, 0);

  // Selection & state
  private carId = 'korsa-v10';
  private paintId = 'rosso-corsa';
  private trackId = 'monte-rosso';
  private timeOfDay: TimeOfDay = 'golden';
  private settings: GameSettings = { ...DEFAULT_SETTINGS };
  private phase: GamePhase = 'menu';
  private activeDrawer: MenuDrawer = 'none';
  private cameraMode: CameraMode = 'chase';

  // Loop & timing
  private rafId = 0;
  private lastFrameMs = 0;
  private accumulator = 0;
  private simTime = 0;
  private telemetryTimer = 0;
  private disposed = false;
  private quality: GraphicsQuality = 'high';
  private minFrameMs = 0;

  // Countdown & banners
  private countdownTimer = 0;
  private countdownLights = 0;
  private countdownGo = false;
  private countdownGoTimer = 0;
  private raceElapsed = 0;
  private banner: TelemetrySnapshot['banner'] = null;
  private bannerTimer = 0;

  // Camera smoothing state
  private camPos = new THREE.Vector3();
  private camLook = new THREE.Vector3();
  private camYaw = 0;
  private camInitialized = false;
  private readonly cameraMotion = new CameraMotion();
  private camAccelerationOffset = 0;
  private orbitAngle = 0.58;
  private orbitPitch = 0.2;
  private orbitDist = 6.0;
  private userZoom = 0;
  private isDraggingOrbit = false;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private orbitIdleTimer = 0;
  private lookingBack = false;

  // Input state
  private keys = new Set<string>();
  private touchInput = { throttle: 0, brake: 0, steer: 0, handbrake: 0 };
  private gamepadConnected = false;
  private prevGpCam = false;
  private prevGpPause = false;

  // Track best lap records (trackId -> seconds)
  private records: Record<string, number> = {};
  // Driver profile: credits, experience & championship points earned from races
  private credits = 0;
  private xp = 0;
  private points = 0;
  private recordAtRaceStart: number | null = null;
  private lastRewards: { credits: number; xp: number; balance: number; points: number; fastestLap: boolean; insaneBonus: number } | null = null;

  // Realism layers: adaptive exposure + cockpit head motion
  private baseExposure = 1.08;
  private headX = 0;
  private headZ = 0;
  private readonly tmpVec2 = new THREE.Vector3();

  // ---- Multiplayer (PeerJS / WebRTC) ----
  private net: NetSession | null = null;
  private netMode: 'off' | 'host' | 'guest' | 'joining' = 'off';
  private netYouId = '';
  private netHostName = '';
  private netInRace = false; // host is racing (guest UI shows waiting state)
  private netError: string | null = null;
  private lobby = new Map<string, { name: string; carId: string; paintId: string; upgrades?: number[] }>();
  // Credit economy: owned cars, per-car upgrade levels, owned paints
  private ownedCars = new Set<string>(STARTER_CARS);
  private ownedPaints = new Set<string>(PAINT_FINISHES.filter((p) => !(p.price ?? 0)).map((p) => p.id));
  private upgradesByCar: Record<string, number[]> = {};
  private remoteInputs = new Map<string, InputState>();
  private snapBuf = new SnapBuffer();
  private netSnapAccum = 0;
  private netInputAccum = 0;
  private netPingTimer = 0;
  private guestPing = 0;
  private rosterById = new Map<string, NetCarInfo>();
  private callsign = 'DRIVER';
  private netSilent = false; // guard while applying host settings on a guest

  // Reusable scratch math objects
  private tmpUp = new THREE.Vector3();
  private tmpFwd = new THREE.Vector3();
  private tmpLeft = new THREE.Vector3();
  private tmpMat = new THREE.Matrix4();
  private tmpVec = new THREE.Vector3();

  constructor(container: HTMLElement, callbacks: EngineCallbacks) {
    this.container = container;
    this.callbacks = callbacks;
    this.loadRecords();
    if (new URLSearchParams(window.location.search).has('debug')) {
      (window as unknown as { __apexGT?: RacingEngine }).__apexGT = this;
    }

    // Renderer
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(container.clientWidth, container.clientHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.appendChild(this.renderer.domElement);

    // Scene & Camera
    this.scene = new THREE.Scene();
    const aspect = Math.max(1, container.clientWidth) / Math.max(1, container.clientHeight);
    this.camera = new THREE.PerspectiveCamera(50, aspect, 0.12, 3200);

    // Core subsystems
    this.textures = createTextureLibrary(this.renderer.capabilities.getMaxAnisotropy());
    this.sky = createSkySystem(this.scene);
    this.effects = new EffectsSystem(this.textures);
    this.scene.add(this.effects.group);
    this.audio = new RacingAudio();
    this.audio.setVolume(this.settings.volume, this.settings.muted);

    // Build initial circuit & showcase hero car
    this.loadTrack(this.trackId);
    this.applyTimeOfDay(this.timeOfDay);
    this.setupShowcaseCar();

    // Bind events
    this.bindEvents();

    // Start frame loop
    this.lastFrameMs = performance.now();
    this.emitTelemetry();
    this.loop(this.lastFrameMs);
  }

  private loadRecords(): void {
    try {
      const raw = localStorage.getItem(RECORDS_KEY);
      if (raw) this.records = JSON.parse(raw) as Record<string, number>;
    } catch {
      this.records = {};
    }
    try {
      const prof = localStorage.getItem(PROFILE_KEY);
      if (prof) {
        const p = JSON.parse(prof) as {
          credits?: number;
          xp?: number;
          points?: number;
          callsign?: string;
          ownedCars?: string[];
          ownedPaints?: string[];
          upgrades?: Record<string, number[]>;
        };
        this.credits = p.credits ?? 0;
        this.xp = p.xp ?? 0;
        this.points = p.points ?? 0;
        if (p.callsign) this.callsign = p.callsign;
        if (Array.isArray(p.ownedCars) && p.ownedCars.length > 0) {
          const valid = new Set(ALL_CARS.map((c) => c.id));
          this.ownedCars = new Set([...STARTER_CARS, ...p.ownedCars.filter((id) => valid.has(id))]);
        }
        if (Array.isArray(p.ownedPaints)) {
          const validPaints = new Set(PAINT_FINISHES.map((pf) => pf.id));
          for (const id of p.ownedPaints) if (validPaints.has(id)) this.ownedPaints.add(id);
        }
        if (p.upgrades && typeof p.upgrades === 'object') {
          for (const [carId, levels] of Object.entries(p.upgrades)) {
            this.upgradesByCar[carId] = sanitizeUpgrades(levels);
          }
        }
      }
    } catch {
      this.credits = 0;
      this.xp = 0;
      this.points = 0;
    }
  }

  private saveProfile(): void {
    try {
      localStorage.setItem(
        PROFILE_KEY,
        JSON.stringify({
          credits: this.credits,
          xp: this.xp,
          points: this.points,
          callsign: this.callsign,
          ownedCars: [...this.ownedCars],
          ownedPaints: [...this.ownedPaints],
          upgrades: this.upgradesByCar,
          graphics: this.settings.graphics,
          damage: this.settings.damage,
          cameraShake: this.settings.cameraShake,
        })
      );
    } catch {
      // ignore storage quota errors
    }
  }

  private grantRewards(): void {
    const p = this.player.physics;
    const sorted = [...this.cars].sort((a, b) => b.physics.totalProgress - a.physics.totalProgress);
    const pos = Math.max(1, sorted.findIndex((c) => c.physics.isPlayer) + 1);
    const isRace = this.settings.mode === 'race';
    const lapsMul = isRace ? (this.settings.laps >= 5 ? 2.2 : this.settings.laps === 3 ? 1.6 : 1) : 1;
    const posTable = [15000, 10000, 7000, 5000, 3500, 3000, 2500, 2000];
    const lapsDone = Math.max(1, p.lapTimes.length);
    const diffMul = DIFFICULTY_REWARD_MULT[this.settings.difficulty] ?? 1;
    const credits = Math.round(
      (isRace
        ? posTable[Math.min(7, pos - 1)] * lapsMul + (p.cleanRace ? 3000 : 0)
        : 1200 * lapsDone + (p.cleanRace ? 500 : 0)) * diffMul
    );
    const xp = Math.round(
      (isRace
        ? (800 - (pos - 1) * 90) * lapsMul + (p.cleanRace ? 200 : 0)
        : 150 * lapsDone) * diffMul
    );

    // Championship points: race finishing position (+1 bonus for fastest lap of the race),
    // time trial rewards completed laps and beating the saved track record.
    let earnedPoints = 0;
    let fastestLap = false;
    if (isRace) {
      earnedPoints = racePoints(pos);
      const rivalsBest = Math.min(
        ...this.cars.filter((c) => !c.physics.isPlayer).map((c) => c.physics.bestLapTime ?? Infinity)
      );
      fastestLap = p.bestLapTime !== null && p.bestLapTime <= rivalsBest;
      if (fastestLap) earnedPoints += FASTEST_LAP_POINT;
      // INSANE risk/reward: bonus championship points for surviving the podium
      if (this.settings.difficulty === 'insane') earnedPoints += insanePodiumBonus(pos);
    } else {
      earnedPoints = Math.min(10, p.lapTimes.length);
      if (
        this.recordAtRaceStart !== null &&
        p.bestLapTime !== null &&
        p.bestLapTime < this.recordAtRaceStart
      ) {
        earnedPoints += 5;
      }
    }

    this.credits += credits;
    this.xp += xp;
    this.points += earnedPoints;
    this.saveProfile();
    this.lastRewards = {
      credits,
      xp,
      balance: this.credits,
      points: earnedPoints,
      fastestLap,
      insaneBonus:
        isRace && this.settings.difficulty === 'insane' ? insanePodiumBonus(pos) : 0,
    };
  }

  /** Debug hooks (only attached to window with ?debug=1) for deterministic visual checks. */
  public debugSetOrbit(angle: number, pitch = 0.14, zoom = 0): void {
    this.orbitIdleTimer = -1e9;
    this.orbitAngle = angle;
    this.orbitPitch = pitch;
    this.userZoom = zoom;
    this.camInitialized = false;
  }

  public debugSetSteer(rad: number): void {
    this.player.physics.wheels[0].steerAngle = rad;
    this.player.physics.wheels[1].steerAngle = rad;
  }

  public debugHit(localX = 0.9, localZ = 1.6, intensity = 0.95): void {
    if (!this.settings.damage) return;
    this.orbitIdleTimer = -1e9;
    const p = this.player.physics;
    const res = p.applyImpactDamage(localX, localZ, intensity, this.settings.damage);
    this.player.visual.applyImpact?.(localX, 0.55, localZ, intensity, p.damage);
    if (res.wingDetached) {
      this.player.visual.applyImpact?.(0, 0.55, -p.spec.length * 0.45, 0.01, p.damage);
    }
    this.emitTelemetry();
  }

  public debugResetDamage(): void {
    this.player.physics.resetDamage();
    this.player.visual.resetDamage?.();
  }

  /** Test hook: advance N rendered frames with a fake clock (fast-forwards sim). */
  public debugStep(n = 1, dtMs = 33): void {
    let t = this.lastFrameMs;
    for (let i = 0; i < n; i++) {
      t += dtMs;
      this.loop(t);
    }
  }

  /** Test hook: skip the countdown and go straight to green. */
  public debugStartRacing(): void {
    this.countdownTimer = 5;
    this.countdownLights = 5;
    this.countdownGo = true;
    this.countdownGoTimer = 1.0;
    this.trackScene?.setStartLights(5, true);
    this.setPhase('racing');
  }

  public debugFinishRace(): void {
    if (this.phase !== 'racing') return;
    const p = this.player.physics;
    p.finished = true;
    p.lapTimes.push(p.bestLapTime ?? 88.88);
    this.grantRewards();
    this.player.visual.setCockpitVisibility(false);
    this.setPhase('finished');
    this.emitTelemetry();
  }

  public debugInfo(): { programs: number; geometries: number; calls: number; triangles: number } {
    return {
      programs: this.renderer.info.programs?.length ?? 0,
      geometries: this.renderer.info.memory.geometries,
      calls: this.renderer.info.render.calls,
      triangles: this.renderer.info.render.triangles,
    };
  }

  public getBalance(): number {
    return this.credits;
  }

  /** Redeem the 1234 cheat code. Each completed entry awards one million credits. */
  public redeemCoinCode(code: string): boolean {
    if (code !== '1234') return false;
    this.credits += 1_000_000;
    this.saveProfile();
    if (this.phase !== 'menu') {
      this.showBanner('BONUS CREDITS', '+1,000,000 CR.', 'gold', 3.2);
      this.emitTelemetry();
    }
    return true;
  }

  public getSelectedCarId(): string {
    return this.carId;
  }

  public getSelectedPaintId(): string {
    return this.paintId;
  }

  public getCallsign(): string {
    return this.callsign;
  }

  public setCallsign(name: string): void {
    this.callsign = name.trim().toUpperCase().slice(0, 12) || 'DRIVER';
    this.saveProfile();
    if (this.net && this.netMode === 'guest') {
      // lobby name update
      this.emitNetState();
    }
  }

  public isOnline(): boolean {
    return this.netMode !== 'off';
  }

  private emitNetState(): void {
    const players: NetLobbyPlayer[] = [];
    if (this.netMode === 'host') {
      players.push({ connId: '', name: this.callsign, carId: this.carId, paintId: this.paintId, isHost: true, isYou: true });
      for (const [connId, p] of this.lobby) {
        players.push({ connId, name: p.name, carId: p.carId, paintId: p.paintId, isHost: false, isYou: false });
      }
    } else if (this.netMode === 'guest' || this.netMode === 'joining') {
      players.push({ connId: '', name: this.netHostName || 'HOST', carId: '', paintId: '', isHost: true, isYou: false });
      for (const [connId, p] of this.lobby) {
        players.push({ connId, name: p.name, carId: p.carId, paintId: p.paintId, isHost: false, isYou: connId === this.netYouId });
      }
    }
    this.callbacks.onNetState({
      status: this.netMode === 'joining' ? 'joining' : this.netMode === 'host' ? 'hosting' : this.netMode === 'guest' ? 'guest' : 'off',
      code: this.net?.roomCode ?? '',
      hostName: this.netHostName,
      inRace: this.netInRace,
      players,
      ping: this.guestPing,
      error: this.netError,
    });
  }

  // ------------------------------------------------------------------
  // MULTIPLAYER — HOST
  // ------------------------------------------------------------------

  public hostRoom(): void {
    this.leaveRoom(true);
    this.netError = null;
    const session = new NetSession('host', {
      onOpen: () => {
        this.netMode = 'host';
        this.emitNetState();
      },
      onPeerJoined: (connId) => {
        void connId; // waits for the 'join' message before registering
      },
      onPeerLeft: (connId) => this.handleGuestLeft(connId),
      onMessage: (connId, msg) => this.handleHostMessage(connId, msg as GuestMsg),
      onFatal: (reason) => {
        this.netError = reason;
        if (reason.includes('CLASH')) {
          // try once more with a fresh code
          this.netError = null;
          this.net?.destroy();
          this.net = new NetSession('host', this.makeHostEvents());
          this.net.hostRoom(makeRoomCode());
          return;
        }
        this.emitNetState();
      },
    });
    this.net = session;
    this.netMode = 'joining';
    session.hostRoom(makeRoomCode());
    this.emitNetState();
  }

  private makeHostEvents(): Parameters<typeof NetSession.prototype.hostRoom> extends never ? never : ConstructorParameters<typeof NetSession>[1] {
    return {
      onOpen: () => {
        this.netMode = 'host';
        this.emitNetState();
      },
      onPeerJoined: () => undefined,
      onPeerLeft: (connId) => this.handleGuestLeft(connId),
      onMessage: (connId, msg) => this.handleHostMessage(connId, msg as GuestMsg),
      onFatal: (reason) => {
        this.netError = reason;
        this.emitNetState();
      },
    };
  }

  private handleGuestLeft(connId: string): void {
    const info = this.lobby.get(connId);
    this.lobby.delete(connId);
    this.remoteInputs.delete(connId);
    if (info) this.showBanner(info.name + ' LEFT', undefined, 'neutral', 2.0);
    // remove their car mid-race
    const idx = this.cars.findIndex((c) => c.remoteConn === connId);
    if (idx >= 0 && this.phase !== 'menu') {
      const ent = this.cars[idx];
      this.scene.remove(ent.visual.root);
      ent.visual.dispose();
      this.entityByPhysics.delete(ent.physics);
      this.cars.splice(idx, 1);
    }
    this.broadcastPlayers();
    this.emitNetState();
  }

  private broadcastPlayers(): void {
    if (this.netMode !== 'host' || !this.net) return;
    const players: NetLobbyPlayer[] = [
      { connId: '', name: this.callsign, carId: this.carId, paintId: this.paintId, isHost: true, isYou: false },
    ];
    for (const [connId, p] of this.lobby) {
      players.push({ connId, name: p.name, carId: p.carId, paintId: p.paintId, isHost: false, isYou: connId === '' });
    }
    this.net.broadcast({ t: 'players', players });
  }

  private broadcastSettings(): void {
    if (this.netMode !== 'host' || !this.net || this.netSilent) return;
    this.net.broadcast({ t: 'settings', settings: this.settings, trackId: this.trackId, timeOfDay: this.timeOfDay });
  }

  private handleHostMessage(connId: string, msg: GuestMsg): void {
    switch (msg.t) {
      case 'join': {
        if (this.lobby.size >= 5) {
          this.net?.send(connId, { t: 'event', kind: 'busy', text: 'LOBBY FULL' });
          return;
        }
        const name = (msg.name || 'DRIVER').toUpperCase().slice(0, 12);
        this.lobby.set(connId, { name, carId: msg.carId, paintId: msg.paintId, upgrades: sanitizeUpgrades(msg.upgrades) });
        const players: NetLobbyPlayer[] = [
          { connId: '', name: this.callsign, carId: this.carId, paintId: this.paintId, isHost: true, isYou: false },
        ];
        for (const [cid, p] of this.lobby) {
          players.push({ connId: cid, name: p.name, carId: p.carId, paintId: p.paintId, isHost: false, isYou: cid === connId });
        }
        this.net?.send(connId, {
          t: 'welcome',
          youId: connId,
          hostName: this.callsign,
          players,
          settings: this.settings,
          trackId: this.trackId,
          timeOfDay: this.timeOfDay,
          inRace: this.netInRace,
        });
        this.broadcastPlayers();
        this.showBanner(name + ' JOINED', undefined, 'neutral', 2.0);
        this.emitNetState();
        break;
      }
      case 'car': {
        const p = this.lobby.get(connId);
        if (p) {
          p.carId = msg.carId;
          p.paintId = msg.paintId;
          p.upgrades = sanitizeUpgrades(msg.upgrades);
          this.broadcastPlayers();
          this.emitNetState();
        }
        break;
      }
      case 'input': {
        this.remoteInputs.set(connId, {
          throttle: msg.throttle,
          brake: msg.brake,
          steer: msg.steer,
          handbrake: msg.handbrake,
          shiftUp: msg.shiftUp,
          shiftDown: msg.shiftDown,
          isAnalogSteer: msg.isAnalogSteer,
        });
        break;
      }
      case 'ping': {
        this.net?.send(connId, { t: 'pong', sentMs: msg.sentMs });
        break;
      }
      case 'bye': {
        this.handleGuestLeft(connId);
        break;
      }
    }
  }

  // ------------------------------------------------------------------
  // MULTIPLAYER — GUEST
  // ------------------------------------------------------------------

  public joinRoom(code: string): void {
    this.leaveRoom(true);
    this.netError = null;
    this.netMode = 'joining';
    const session = new NetSession('guest', {
      onOpen: () => {
        // connection opens via the 'host' conn; welcome message finalizes join
      },
      onPeerJoined: () => {
        session.send('host', { t: 'join', name: this.callsign, carId: this.carId, paintId: this.paintId });
      },
      onPeerLeft: () => {
        // lost the host
        if (this.netMode !== 'off') {
          this.showBanner('HOST DISCONNECTED', undefined, 'warn', 3.0);
          this.leaveRoom(true);
        }
      },
      onMessage: (_connId, msg) => this.handleGuestMessage(msg as HostMsg),
      onFatal: (reason) => {
        this.netError = reason;
        this.netMode = 'off';
        this.emitNetState();
      },
    });
    this.net = session;
    session.joinRoom(code.trim().toUpperCase());
    this.emitNetState();
  }

  public netGuestSelectCar(carId: string, paintId: string): void {
    if (this.netMode === 'guest' && this.net) {
      this.net.send('host', { t: 'car', carId, paintId, upgrades: this.getUpgrades(carId) });
    }
  }

  public leaveRoom(silent = false): void {
    if (this.net) {
      if (this.netMode === 'guest') this.net.send('host', { t: 'bye' });
      if (this.netMode === 'host') this.net.broadcast({ t: 'event', kind: 'hostclosing' });
      this.net.destroy();
    }
    this.net = null;
    this.netMode = 'off';
    this.netYouId = '';
    this.netHostName = '';
    this.netInRace = false;
    this.guestPing = 0;
    this.lobby.clear();
    this.remoteInputs.clear();
    this.snapBuf.clear();
    this.rosterById.clear();
    if (!silent) {
      this.returnToMenu();
      this.emitNetState();
    }
  }

  private handleGuestMessage(msg: HostMsg): void {
    switch (msg.t) {
      case 'welcome': {
        this.netMode = 'guest';
        this.netYouId = msg.youId;
        this.netHostName = msg.hostName;
        this.netInRace = msg.inRace;
        this.lobby.clear();
        for (const p of msg.players) {
          if (p.isHost) continue;
          this.lobby.set(p.isYou ? msg.youId : p.connId, { name: p.name, carId: p.carId, paintId: p.paintId });
        }
        // Adopt the host's circuit & rules
        this.netSilent = true;
        this.selectTrack(msg.trackId);
        this.setTimeOfDay(msg.timeOfDay);
        this.updateSettings(msg.settings);
        this.netSilent = false;
        this.netError = null;
        this.emitNetState();
        break;
      }
      case 'players': {
        this.lobby.clear();
        for (const p of msg.players) {
          if (p.isHost) continue;
          this.lobby.set(p.isYou ? this.netYouId : p.connId, { name: p.name, carId: p.carId, paintId: p.paintId });
        }
        this.emitNetState();
        break;
      }
      case 'settings': {
        this.netSilent = true;
        this.selectTrack(msg.trackId);
        this.setTimeOfDay(msg.timeOfDay);
        this.updateSettings(msg.settings);
        this.netSilent = false;
        break;
      }
      case 'raceStart': {
        this.rosterById.clear();
        for (const c of msg.cars) this.rosterById.set(c.id, c);
        this.buildGuestPuppets(msg.cars);
        this.netInRace = true;
        this.snapBuf.clear();
        this.emitNetState();
        break;
      }
      case 'snap': {
        this.snapBuf.push({
          t: performance.now(),
          cars: msg.cars,
          standings: msg.standings,
          phase: msg.phase,
          lights: msg.lights,
          go: msg.go,
          raceElapsed: msg.raceElapsed,
          banner: msg.banner,
        });
        break;
      }
      case 'impact': {
        const ent = this.cars.find((c) => c.physics.id === msg.carId);
        if (ent) {
          ent.physics.softBody.impact(msg.lx, msg.ly, msg.lz, Math.max(0.28, msg.intensity));
          ent.visual.applyImpact?.(msg.lx, msg.ly, msg.lz, msg.intensity, ent.physics.damage);
          if (msg.intensity > 0.3) {
            this.effects.spawnDebris(
              ent.physics.x, ent.physics.y + 0.55, ent.physics.z,
              ent.physics.y, ent.physics.vx, ent.physics.vz, msg.intensity, ent.physics.color
            );
          }
          if (msg.intensity > 0.5) {
            this.effects.spawnBurst(ent.physics.x, ent.physics.y + 0.55, ent.physics.z, 7, 0.62, 0.58, 0.52);
          }
          if (ent.physics.isPlayer) {
            this.effects.spawnSparks(ent.physics.x, ent.physics.y + 0.55, ent.physics.z, msg.intensity);
            this.audio.playImpact(msg.intensity);
            if (msg.wing) this.showBanner('WING LOST', 'AERO DOWNFORCE REDUCED', 'warn', 2.2);
            if (msg.puncture) this.showBanner('PUNCTURE', 'TYRE LOSING AIR · PULLING', 'warn', 2.4);
          } else {
            this.effects.spawnSparks(ent.physics.x, ent.physics.y + 0.55, ent.physics.z, msg.intensity * 0.6);
          }
        }
        break;
      }
      case 'event': {
        if (msg.kind === 'jumpstart') this.showBanner('JUMP START', '+5 SECOND PENALTY', 'warn', 3.0);
        else if (msg.kind === 'outoffuel') this.showBanner('OUT OF FUEL', 'ENGINE STARVED', 'warn', 3.0);
        else if (msg.kind === 'busy') this.showBanner(msg.text ?? 'LOBBY FULL', undefined, 'warn', 3.0);
        else if (msg.kind === 'hostclosing') {
          this.showBanner('HOST CLOSED THE ROOM', undefined, 'warn', 3.0);
          this.leaveRoom(true);
        }
        break;
      }
      case 'pong': {
        this.guestPing = Math.max(1, Math.round(performance.now() - msg.sentMs));
        this.emitNetState();
        break;
      }
      case 'finish': {
        this.credits += msg.rewards.credits;
        this.xp += msg.rewards.xp;
        this.points += msg.rewards.points;
        this.saveProfile();
        this.lastRewards = {
          credits: msg.rewards.credits,
          xp: msg.rewards.xp,
          balance: this.credits,
          points: msg.rewards.points,
          fastestLap: msg.rewards.fastestLap,
          insaneBonus: msg.rewards.insaneBonus,
        };
        this.player?.visual.setCockpitVisibility(false);
        this.netInRace = false;
        this.setPhase('finished');
        this.emitNetState();
        this.emitTelemetry();
        break;
      }
      case 'toMenu': {
        this.netInRace = false;
        this.returnToMenu();
        this.emitNetState();
        break;
      }
    }
  }

  /** Guest: create puppet cars from the host roster (no local simulation). */
  private buildGuestPuppets(roster: NetCarInfo[]): void {
    this.clearCars();
    this.effects.clear();
    this.activeDrawer = 'none';
    const myId = 'net-' + this.netYouId;
    for (const info of roster) {
      const spec = withEffectiveDims(getCarById(info.carId));
      const paint: PaintFinish = {
        id: 'net-' + info.id,
        name: info.name,
        hex: info.paintHex,
        accentHex: info.accentHex,
        metalness: 0.72,
        roughness: 0.16,
        clearcoat: 1.0,
        caliperHex: info.accentHex,
      };
      const phys = new CarPhysics(info.id, info.name, spec, info.id === myId, info.paintHex);
      phys.placeOnTrack(this.trackData, -10, -3.1, 0);
      phys.resetRaceState(-10, 100);
      const vis = buildCarVisual(getCarById(info.carId), paint, this.textures, info.number, info.id === myId);
      vis.setCockpitVisibility(info.id === myId && this.cameraMode === 'cockpit');
      this.scene.add(vis.root);
      const ent: CarEntity = { physics: phys, visual: vis, ai: null, lastImpactMs: 0, lastImpactIntensity: 0, paint };
      this.cars.push(ent);
      this.entityByPhysics.set(phys, ent);
      if (info.id === myId) this.player = ent;
    }
    this.countdownTimer = 0;
    this.countdownLights = 0;
    this.countdownGo = false;
    this.raceElapsed = 0;
    this.banner = null;
    this.lastRewards = null;
    this.camInitialized = false;
    this.setPhase('countdown');
    this.emitTelemetry();
  }

  public getPoints(): number {
    return this.points;
  }

  // ------------------------------------------------------------------
  // CREDIT ECONOMY — dealership, upgrades, premium paints
  // ------------------------------------------------------------------

  public getOwnedCars(): string[] {
    return [...this.ownedCars];
  }

  public getOwnedPaints(): string[] {
    return [...this.ownedPaints];
  }

  public getUpgrades(carId: string): number[] {
    return [...(this.upgradesByCar[carId] ?? [])];
  }

  private netSyncCar(): void {
    if (this.netMode === 'guest' && this.net) {
      this.net.send('host', {
        t: 'car',
        carId: this.carId,
        paintId: this.paintId,
        upgrades: this.getUpgrades(this.carId),
      });
    }
  }

  public buyCar(carId: string): boolean {
    const def = getCarById(carId);
    const price = def.price ?? 0;
    if (this.ownedCars.has(def.id) || price <= 0) return false;
    if (this.credits < price) return false;
    this.credits -= price;
    this.ownedCars.add(def.id);
    this.saveProfile();
    if (this.phase === 'menu') this.selectCar(def.id);
    this.netSyncCar();
    this.emitTelemetry();
    return true;
  }

  public buyUpgrade(carId: string, trackIdx: number): boolean {
    if (trackIdx < 0 || trackIdx > 5) return false;
    const levels = this.getUpgrades(carId);
    while (levels.length < 6) levels.push(0);
    const cost = upgradeCost(trackIdx, levels[trackIdx]);
    if (cost <= 0 || this.credits < cost) return false;
    this.credits -= cost;
    levels[trackIdx] = Math.min(MAX_UPGRADE_LEVEL, levels[trackIdx] + 1);
    this.upgradesByCar[carId] = levels;
    this.saveProfile();
    this.netSyncCar();
    this.emitTelemetry();
    return true;
  }

  public buyPaint(paintId: string): boolean {
    const paint = getPaintById(paintId);
    const price = paint.price ?? 0;
    if (this.ownedPaints.has(paint.id) || price <= 0) return false;
    if (this.credits < price) return false;
    this.credits -= price;
    this.ownedPaints.add(paint.id);
    this.saveProfile();
    this.selectPaint(paint.id);
    this.netSyncCar();
    this.emitTelemetry();
    return true;
  }

  private saveRecord(trackId: string, time: number): void {
    const prev = this.records[trackId];
    if (prev === undefined || time < prev) {
      this.records[trackId] = time;
      try {
        localStorage.setItem(RECORDS_KEY, JSON.stringify(this.records));
      } catch {
        // ignore storage quota errors
      }
    }
  }

  public getTrackLengthKm(trackId: string): number {
    const cached = this.trackLengths.get(trackId);
    if (cached !== undefined) return cached / 1000;
    const data = buildTrackData(getTrackById(trackId));
    this.trackLengths.set(trackId, data.totalLength);
    return data.totalLength / 1000;
  }

  public getTrackRecord(trackId: string): number | null {
    return this.records[trackId] ?? null;
  }

  // --- TRACK & LIGHTING ---

  private loadTrack(id: string): void {
    this.trackId = id;
    if (this.trackScene) {
      this.scene.remove(this.trackScene.group);
      this.trackScene.dispose();
      this.trackScene = null;
    }
    const def = getTrackById(id);
    this.trackData = buildTrackData(def);
    this.trackLengths.set(id, this.trackData.totalLength);
    this.trackScene = buildTrackScene(this.trackData, this.textures);
    this.trackScene.setRacingLineMode(this.phase === 'menu' ? 'off' : this.settings.racingLine);
    this.scene.add(this.trackScene.group);
    this.effects.clear();
  }

  public selectTrack(id: string): void {
    if (id === this.trackId) return;
    const def = getTrackById(id);
    this.loadTrack(id);
    this.timeOfDay = def.defaultTime;
    this.applyTimeOfDay(this.timeOfDay);
    if (this.phase === 'menu') {
      this.placeShowcaseCar();
    }
    this.broadcastSettings();
    this.emitTelemetry();
  }

  public setTimeOfDay(tod: TimeOfDay): void {
    this.timeOfDay = tod;
    this.applyTimeOfDay(tod);
    this.broadcastSettings();
  }

  private applyTimeOfDay(tod: TimeOfDay): void {
    const preset = TIME_PRESETS[tod];
    // LOW graphics: don't re-bake the expensive PMREM reflection map when lighting changes
    this.sky.applyPreset(preset, this.renderer, this.scene, this.quality === 'low');
    this.trackScene?.update(this.simTime, preset);
    this.applyFogForQuality(preset.fogDensity);
    this.baseExposure = preset.exposure;
  }

  private applyFogForQuality(baseDensity: number): void {
    if (this.scene.fog instanceof THREE.FogExp2) {
      const mult = this.quality === 'low' ? 1.7 : this.quality === 'medium' ? 1.15 : 1;
      this.scene.fog.density = baseDensity * mult;
    }
  }

  /**
   * Applies the current quality preset. Called once at startup (via updateSettings)
   * and whenever the player switches preset in SETUP or with the HUD quick toggle.
   *
   *  HIGH   : native resolution up to 2x DPR, 2048px sun shadows, full sky/clouds, all particles.
   *  MEDIUM : resolution capped at 1.25x DPR, 1024px shadows, slightly milder fog.
   *  LOW    : 62% internal resolution, 30 fps render cap, no shadow pass, cloud-free sky,
   *           reduced draw distance, no PMREM re-bakes and no smoke/dust particles.
   */
  private applyGraphicsQuality(): void {
    const q = this.settings.graphics;
    this.quality = q;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const ratio =
      q === 'high' ? dpr : q === 'medium' ? Math.min(dpr, 1.25) : Math.max(0.5, dpr * 0.62);
    this.minFrameMs = q === 'low' ? 1000 / 30 : 0;

    // Shadows (biggest single win: removes a whole extra scene pass)
    const shadowsOn = q !== 'low';
    this.renderer.shadowMap.enabled = shadowsOn;
    const shadowSize = q === 'medium' ? 1024 : 2048;
    if (this.sky.sunLight.shadow.mapSize.x !== shadowSize) {
      this.sky.sunLight.shadow.mapSize.set(shadowSize, shadowSize);
      if (this.sky.sunLight.shadow.map) {
        this.sky.sunLight.shadow.map.dispose();
        this.sky.sunLight.shadow.map = null;
      }
    }
    this.sky.sunLight.shadow.needsUpdate = true;
    this.sky.setSimpleSky(q === 'low');
    this.effects.lowQuality = q === 'low';

    // Draw distance
    const far = q === 'low' ? 1700 : q === 'medium' ? 2500 : 3200;
    this.camera.far = far;
    this.camera.updateProjectionMatrix();
    // Keep the sky dome inside the shorter far plane (it is still drawn around the camera).
    // The shader reads local positions, so scaling the geometry does not distort the sky gradient.
    this.sky.dome.scale.setScalar(Math.min(1, (far * 0.86) / 2400));

    // Internal resolution
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(
      Math.max(1, this.container.clientWidth),
      Math.max(1, this.container.clientHeight)
    );

    // Fog thickens slightly in LOW so the shorter draw distance stays invisible
    this.applyFogForQuality(TIME_PRESETS[this.timeOfDay].fogDensity);

    // Toggling shadows requires shader recompilation for materials that sample them
    this.scene.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
      if (!mat) return;
      const list = Array.isArray(mat) ? mat : [mat];
      for (const m of list) {
        if (m && 'needsUpdate' in m) m.needsUpdate = true;
      }
    });

    // Returning to HIGH after LOW skipped an environment bake? Refresh it now.
    if (q !== 'low') {
      this.applyTimeOfDay(this.timeOfDay);
    }
  }

  // --- CAR & GARAGE ---

  private clearCars(): void {
    for (const c of this.cars) {
      this.scene.remove(c.visual.root);
      c.visual.dispose();
    }
    this.cars = [];
    this.entityByPhysics.clear();
    this.pendingImpacts.clear();
  }

  private queueImpact(
    entity: CarEntity | undefined,
    wx: number,
    wy: number,
    wz: number,
    lx: number,
    ly: number,
    lz: number,
    intensity: number,
    wingDetached: boolean,
    puncture: boolean
  ): void {
    if (!entity) return;
    const prev = this.pendingImpacts.get(entity);
    if (!prev) {
      this.pendingImpacts.set(entity, { wx, wy, wz, lx, ly, lz, intensity, wingDetached, puncture });
      return;
    }
    if (intensity > prev.intensity) {
      prev.wx = wx;
      prev.wy = wy;
      prev.wz = wz;
      prev.lx = lx;
      prev.ly = ly;
      prev.lz = lz;
      prev.intensity = intensity;
    }
    if (wingDetached) prev.wingDetached = true;
    if (puncture) prev.puncture = true;
  }

  private setupShowcaseCar(): void {
    this.clearCars();
    const spec = getCarById(this.carId);
    const paint = getPaintById(this.paintId);
    const physics = new CarPhysics('player', 'YOU', spec, true, paint.hex);
    const visual = buildCarVisual(spec, paint, this.textures, spec.number, true);
    this.scene.add(visual.root);
    this.player = { physics, visual, ai: null, lastImpactMs: 0, lastImpactIntensity: 0 };
    this.cars = [this.player];
    this.entityByPhysics.set(physics, this.player);
    this.audio.setEngineType(spec.engineType);
    this.placeShowcaseCar();
  }

  private placeShowcaseCar(): void {
    if (!this.player) return;
    // Park heroically just past start/finish line, subtly angled 3/4 toward the camera
    this.player.physics.placeOnTrack(this.trackData, 14, -1.2, 0.28);
    // Subtle sporty turned front wheels!
    this.player.physics.wheels[0].steerAngle = -0.34;
    this.player.physics.wheels[1].steerAngle = -0.34;
    this.syncCarVisual(this.player, TIME_PRESETS[this.timeOfDay].headlightsOn);
    this.orbitAngle = 0.62;
    this.orbitPitch = 0.16;
    this.orbitDist = 5.9;
    this.camInitialized = false;
  }

  public selectCar(carId: string, paintId?: string): void {
    const def = getCarById(carId);
    if ((def.price ?? 0) > 0 && !this.ownedCars.has(def.id)) return; // locked in dealership
    this.carId = carId;
    if (paintId) {
      this.paintId = paintId;
    } else {
      this.paintId = getCarById(carId).defaultPaintId;
    }
    if (this.phase === 'menu') {
      this.setupShowcaseCar();
    }
    this.emitTelemetry();
  }

  public selectPaint(paintId: string): void {
    const pf = getPaintById(paintId);
    if ((pf.price ?? 0) > 0 && !this.ownedPaints.has(pf.id)) return; // locked premium paint
    this.paintId = paintId;
    const paint = getPaintById(paintId);
    if (this.player) {
      this.player.visual.setPaint(paint);
    }
    this.emitTelemetry();
  }

  public setActiveDrawer(drawer: MenuDrawer): void {
    this.activeDrawer = drawer;
  }

  public updateSettings(next: GameSettings): void {
    const qualityChanged = next.graphics !== this.settings.graphics || next.graphics !== this.quality;
    const damageChanged = next.damage !== this.settings.damage;
    const shakeChanged = next.cameraShake !== this.settings.cameraShake;
    this.settings = { ...next };
    this.audio.setVolume(this.settings.volume, this.settings.muted);
    if (this.trackScene) {
      this.trackScene.setRacingLineMode(this.phase === 'menu' ? 'off' : this.settings.racingLine);
    }
    if (damageChanged) {
      if (!next.damage) {
        for (const c of this.cars) {
          c.physics.resetDamage();
          c.visual.resetDamage?.();
        }
      }
      this.saveProfile();
    }
    if (qualityChanged) {
      this.applyGraphicsQuality();
      this.saveProfile();
    }
    if (shakeChanged) {
      this.cameraMotion.reset();
      if (this.phase === 'paused') this.updateRaceCamera(1 / 60);
      this.saveProfile();
    }
    this.broadcastSettings();
    if (damageChanged || shakeChanged) this.emitTelemetry();
  }

  public toggleMute(): void {
    this.settings.muted = !this.settings.muted;
    this.audio.setVolume(this.settings.volume, this.settings.muted);
  }

  // --- RACE LIFECYCLE ---

  public startRace(): void {
    this.audio.unlock();
    this.cameraMotion.reset();
    this.camAccelerationOffset = 0;
    this.clearCars();
    this.effects.clear();
    this.activeDrawer = 'none';

    const baseSpec = getCarById(this.carId);
    const tune = this.settings.tune;
    const playerSpec = withEffectiveDims({
      ...baseSpec,
      finalDrive: baseSpec.finalDrive * tune.finalDrive,
      downforceCoeff: baseSpec.downforceCoeff * tune.downforce,
      dragCoeff: baseSpec.dragCoeff + Math.max(0, tune.downforce - 1) * 0.06,
      brakeBiasF: tune.brakeBiasF,
    });
    const upgradedPlayerSpec = applyUpgradesToSpec(playerSpec, this.getUpgrades(baseSpec.id));
    const playerPaint = getPaintById(this.paintId);
    this.audio.setEngineType(playerSpec.engineType);

    const remoteHumans =
      this.netMode === 'host'
        ? [...this.lobby.entries()].map(([connId, p]) => ({ connId, ...p }))
        : [];
    const aiCount = this.settings.mode === 'timetrial' ? 0 : this.settings.opponents;
    const humanCount = 1 + remoteHumans.length;
    const totalGrid = aiCount + humanCount;
    // Tank sized so a full-throttle race finishes with ~40% reserve: the car gets
    // visibly lighter lap by lap, but nobody strands on an empty tank.
    const estLapSec = this.trackData.totalLength / 34;
    const raceLaps = this.settings.mode === 'timetrial' ? 12 : this.settings.laps;
    const fuelStart = THREE.MathUtils.clamp(estLapSec * raceLaps * 0.16 * 1.8, 45, 140);
    // Online: humans fill the front of the grid; solo keeps the classic P-last start
    const playerSlot =
      this.netMode === 'host' ? 0 : aiCount === 0 ? 0 : Math.min(aiCount, Math.max(2, totalGrid - 1));

    const roster: NetCarInfo[] = [];

    // Build grid slots: slot 0 = pole (-10m behind S/F), slot k = -10 - k * 8.5m
    let aiIdx = 0;
    let remoteSlot = 0;
    for (let slot = 0; slot < totalGrid; slot++) {
      const startOffset = -10 - slot * 8.5;
      const lateral = slot % 2 === 0 ? -3.1 : 3.1;

      if (slot === playerSlot) {
        const phys = new CarPhysics('player', this.netMode === 'host' ? this.callsign : 'YOU', upgradedPlayerSpec, true, playerPaint.hex);
        phys.placeOnTrack(this.trackData, startOffset, lateral, 0);
        phys.resetRaceState(startOffset, fuelStart);
        const vis = buildCarVisual(baseSpec, playerPaint, this.textures, upgradedPlayerSpec.number, true);
        vis.setCockpitVisibility(this.cameraMode === 'cockpit');
        this.scene.add(vis.root);
        this.player = { physics: phys, visual: vis, ai: null, lastImpactMs: 0, lastImpactIntensity: 0, paint: playerPaint };
        this.cars.push(this.player);
        this.entityByPhysics.set(phys, this.player);
        roster.push({ id: 'player', carId: baseSpec.id, name: this.player.physics.name, color: playerPaint.hex, archetype: baseSpec.archetype, paintHex: playerPaint.hex, accentHex: playerPaint.accentHex, number: upgradedPlayerSpec.number, isHuman: true });
      } else if (this.netMode === 'host' && remoteSlot < remoteHumans.length) {
        const rh = remoteHumans[remoteSlot++];
        const rSpecBase = getCarById(rh.carId);
        const rSpec = applyUpgradesToSpec(withEffectiveDims(rSpecBase), sanitizeUpgrades(rh.upgrades));
        const rPaint = getPaintById(rh.paintId);
        const phys = new CarPhysics('net-' + rh.connId, rh.name, rSpec, false, rPaint.hex);
        phys.placeOnTrack(this.trackData, startOffset, lateral, 0);
        phys.resetRaceState(startOffset, fuelStart);
        const vis = buildCarVisual(rSpecBase, rPaint, this.textures, rSpec.number, false);
        this.scene.add(vis.root);
        const ent: CarEntity = { physics: phys, visual: vis, ai: null, lastImpactMs: 0, lastImpactIntensity: 0, remoteConn: rh.connId, paint: rPaint };
        this.cars.push(ent);
        this.entityByPhysics.set(phys, ent);
        roster.push({ id: phys.id, carId: rSpecBase.id, name: rh.name, color: rPaint.hex, archetype: rSpecBase.archetype, paintHex: rPaint.hex, accentHex: rPaint.accentHex, number: rSpec.number, isHuman: true });
      } else {
        const drv = AI_DRIVERS[aiIdx % AI_DRIVERS.length];
        // Match AI cars cleanly to player's class (Hypercar gets faster rival mix)
        const rivalCarId =
          upgradedPlayerSpec.id === 'valhalla-lm' && aiIdx < 3 ? 'valhalla-lm' : drv.carId;
        const spec = withEffectiveDims(getCarById(rivalCarId));
        const paint: PaintFinish = {
          id: `ai-${aiIdx}`,
          name: drv.name,
          hex: drv.hex,
          accentHex: drv.accent,
          metalness: 0.72,
          roughness: 0.16,
          clearcoat: 1.0,
          caliperHex: drv.accent,
        };
        const phys = new CarPhysics(`ai-${aiIdx}`, drv.name, spec, false, drv.hex);
        phys.placeOnTrack(this.trackData, startOffset, lateral, 0);
        phys.resetRaceState(startOffset, fuelStart);
        const vis = buildCarVisual(getCarById(rivalCarId), paint, this.textures, drv.number, false);
        this.scene.add(vis.root);
        const ent: CarEntity = {
          physics: phys,
          visual: vis,
          ai: new AIDriver(drv.skill, aiIdx),
          lastImpactMs: 0,
          lastImpactIntensity: 0,
          paint,
        };
        this.cars.push(ent);
        this.entityByPhysics.set(phys, ent);
        roster.push({ id: phys.id, carId: rivalCarId, name: drv.name, color: drv.hex, archetype: getCarById(rivalCarId).archetype, paintHex: drv.hex, accentHex: drv.accent, number: drv.number, isHuman: false });
        aiIdx++;
      }
    }

    // Initialize visuals & racing line
    const preset = TIME_PRESETS[this.timeOfDay];
    for (const c of this.cars) this.syncCarVisual(c, preset.headlightsOn);
    this.trackScene?.setRacingLineMode(this.settings.racingLine);
    this.trackScene?.setStartLights(0, false);

    // Begin 5-red-light FIA countdown
    this.countdownTimer = 0;
    this.countdownLights = 0;
    this.countdownGo = false;
    this.countdownGoTimer = 0;
    this.raceElapsed = 0;
    this.banner = null;
    this.bannerTimer = 0;
    this.lastRewards = null;
    this.recordAtRaceStart = this.records[this.trackId] ?? null;
    this.camInitialized = false;
    this.camYaw = this.player.physics.yaw;

    // Online: ship the roster so every guest builds the same grid
    if (this.netMode === 'host' && this.net) {
      this.netInRace = true;
      this.netSnapAccum = 0;
      this.net.broadcast({ t: 'raceStart', cars: roster, mode: this.settings.mode, laps: this.settings.laps });
      this.emitNetState();
    }

    this.setPhase('countdown');
    this.emitTelemetry();
  }

  public pauseRace(): void {
    if (this.phase === 'racing' || this.phase === 'countdown') {
      this.setPhase('paused');
    }
  }

  public resumeRace(): void {
    if (this.phase === 'paused') {
      this.setPhase(this.countdownTimer < 3.45 && this.raceElapsed <= 0 ? 'countdown' : 'racing');
      this.lastFrameMs = performance.now();
    }
  }

  public returnToMenu(): void {
    this.cameraMotion.reset();
    if (this.netMode === 'host' && this.net && this.netInRace) {
      this.net.broadcast({ t: 'toMenu' });
    }
    this.netInRace = false;
    this.snapBuf.clear();
    this.trackScene?.setRacingLineMode('off');
    this.trackScene?.setStartLights(0, false);
    this.effects.clear();
    this.banner = null;
    this.lookingBack = false;
    this.setupShowcaseCar();
    this.setPhase('menu');
    this.emitTelemetry();
  }

  /** Leave the online session and return to solo play. */
  public leaveRoomAndMenu(): void {
    this.leaveRoom(false);
  }

  public cycleCamera(): void {
    const idx = CAMERA_ORDER.indexOf(this.cameraMode);
    this.cameraMode = CAMERA_ORDER[(idx + 1) % CAMERA_ORDER.length];
    if (this.player && this.phase !== 'menu') {
      this.player.visual.setCockpitVisibility(this.cameraMode === 'cockpit');
    }
    this.camInitialized = false;
    this.emitTelemetry();
  }

  public resetCarToTrack(): void {
    if (this.phase !== 'racing' || !this.player || this.player.physics.finished) return;
    this.cameraMotion.reset();
    const p = this.player.physics;
    p.placeOnTrack(this.trackData, p.proj.s, 0, 0);
    p.cleanRace = false;
    this.camYaw = p.yaw;
    this.camInitialized = false;
    this.showBanner('RESET', 'BACK ON TRACK', 'warn', 1.4);
  }

  public setTouchInput(partial: Partial<typeof this.touchInput>): void {
    this.audio.unlock();
    Object.assign(this.touchInput, partial);
  }

  private setPhase(next: GamePhase): void {
    this.phase = next;
    this.callbacks.onPhaseChange(next);
  }

  private showBanner(
    text: string,
    sub: string | undefined,
    tone: 'neutral' | 'good' | 'warn' | 'gold',
    duration = 2.4
  ): void {
    this.banner = { text, sub, tone };
    this.bannerTimer = duration;
  }

  // --- INPUT READING ---

  private readPlayerInput(): InputState {
    const k = this.keys;
    let throttle = k.has('KeyW') || k.has('ArrowUp') ? 1 : 0;
    let brake = k.has('KeyS') || k.has('ArrowDown') ? 1 : 0;
    const left = k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0;
    const right = k.has('KeyD') || k.has('ArrowRight') ? 1 : 0;
    let steer = left - right; // +1 left, -1 right
    let handbrake = k.has('Space') ? 1 : 0;
    let shiftUp = k.has('KeyE') || k.has('ShiftLeft') || k.has('ShiftRight');
    let shiftDown = k.has('KeyQ') || k.has('ControlLeft') || k.has('ControlRight');
    let isAnalogSteer = false;

    // Merge touch overlay controls
    if (this.touchInput.throttle > throttle) throttle = this.touchInput.throttle;
    if (this.touchInput.brake > brake) brake = this.touchInput.brake;
    if (Math.abs(this.touchInput.steer) > 0.01) steer = this.touchInput.steer;
    if (this.touchInput.handbrake > handbrake) handbrake = this.touchInput.handbrake;

    // Poll HTML5 Gamepad API (standard mapping)
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    const gp = pads[0] ?? pads[1] ?? pads[2] ?? pads[3] ?? null;
    this.gamepadConnected = Boolean(gp && gp.connected);
    if (gp && gp.connected) {
      const rt = gp.buttons[7]?.value ?? 0;
      const lt = gp.buttons[6]?.value ?? 0;
      if (rt > 0.04) throttle = Math.max(throttle, rt);
      if (lt > 0.04) brake = Math.max(brake, lt);
      const ax = gp.axes[0] ?? 0;
      if (Math.abs(ax) > 0.08) {
        const norm = (Math.abs(ax) - 0.08) / 0.92;
        steer = -Math.sign(ax) * norm; // left stick -1 => steer +1 (left)
        isAnalogSteer = true;
      }
      if (gp.buttons[1]?.pressed) handbrake = 1; // B / Circle
      if (gp.buttons[5]?.pressed || gp.buttons[0]?.pressed) shiftUp = true; // RB / A
      if (gp.buttons[4]?.pressed || gp.buttons[2]?.pressed) shiftDown = true; // LB / X
      const camBtn = Boolean(gp.buttons[3]?.pressed); // Y / Triangle
      if (camBtn && !this.prevGpCam) this.cycleCamera();
      this.prevGpCam = camBtn;
      const pauseBtn = Boolean(gp.buttons[9]?.pressed); // Start
      if (pauseBtn && !this.prevGpPause) {
        if (this.phase === 'paused') this.resumeRace();
        else if (this.phase === 'racing' || this.phase === 'countdown') this.pauseRace();
      }
      this.prevGpPause = pauseBtn;
    }

    return { throttle, brake, steer, handbrake, shiftUp, shiftDown, isAnalogSteer };
  }

  // --- MAIN LOOP ---

  private loop = (nowMs: number): void => {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(this.loop);

    // LOW graphics mode: render at most 30 fps (physics still runs at a full 120 Hz substep pace)
    if (this.minFrameMs > 0 && nowMs - this.lastFrameMs < this.minFrameMs - 1.5) {
      return;
    }

    const rawDt = Math.min(0.05, Math.max(0.001, (nowMs - this.lastFrameMs) / 1000));
    this.lastFrameMs = nowMs;
    this.simTime += rawDt;

    if (this.bannerTimer > 0) {
      this.bannerTimer -= rawDt;
      if (this.bannerTimer <= 0) this.banner = null;
    }

    const preset = TIME_PRESETS[this.timeOfDay];

    if (this.phase === 'menu') {
      this.player.physics.stepSoftBody(rawDt, this.settings.damage);
      this.syncCarVisual(this.player, preset.headlightsOn);
      this.updateShowcase(rawDt);
      this.sky.update(this.simTime, this.player.visual.root.position);
      this.trackScene?.update(this.simTime, preset);
      this.audio.update({
        playing: false,
        rpm: 900,
        maxRpm: 8000,
        throttle: 0,
        speedMs: 0,
        slip: 0,
        surface: 'asphalt',
        kerbRumble: 0,
        dt: rawDt,
        cockpit: false,
      });
      this.renderer.render(this.scene, this.camera);
      return;
    }

    // ONLINE GUEST: no local simulation — interpolate the host's snapshots
    if (this.netMode === 'guest' && this.cars.length > 0) {
      this.guestRaceFrame(rawDt, preset);
      return;
    }

    if (this.phase === 'paused' && this.netMode === 'off') {
      // Changes to damage/shake settings apply immediately without advancing physics.
      // (Online races never pause — the overlay is informational only.)
      for (const c of this.cars) this.syncCarVisual(c, preset.headlightsOn);
      this.audio.update({
        playing: false,
        rpm: this.player.physics.rpm,
        maxRpm: this.player.physics.spec.maxRpm,
        throttle: 0,
        speedMs: 0,
        slip: 0,
        surface: 'asphalt',
        kerbRumble: 0,
        dt: rawDt,
        cockpit: false,
      });
      this.renderer.render(this.scene, this.camera);
      return;
    }

    // Countdown sequence (5 red lights at 0.58s intervals + snappy green!)
    if (this.phase === 'countdown') {
      this.countdownTimer += rawDt;
      const nextLit = Math.min(5, Math.floor(this.countdownTimer / 0.58));
      if (nextLit > this.countdownLights) {
        this.countdownLights = nextLit;
        this.trackScene?.setStartLights(this.countdownLights, false);
        this.audio.playBeep(520, 0.16, 0.34);
        this.emitTelemetry();
      }
      if (this.countdownTimer >= 3.45) {
        this.countdownGo = true;
        this.countdownGoTimer = 1.05;
        this.trackScene?.setStartLights(5, true);
        this.audio.playBeep(1040, 0.38, 0.44);
        this.setPhase('racing');
        this.emitTelemetry();
      }
    } else if (this.countdownGoTimer > 0) {
      this.countdownGoTimer -= rawDt;
      if (this.countdownGoTimer <= 0) {
        this.countdownGo = false;
        this.trackScene?.setStartLights(0, false);
      }
    }

    if (this.phase === 'racing') {
      this.raceElapsed += rawDt;
    }

    // Fixed-timestep physics sub-stepping (120Hz)
    // Online races never freeze: 'paused' is an overlay-only state while connected
    const canMove =
      this.phase === 'racing' ||
      this.phase === 'finished' ||
      (this.phase === 'paused' && this.netMode !== 'off');
    const raceActive = this.phase === 'racing';
    const totalLaps = this.settings.mode === 'timetrial' ? 99 : this.settings.laps;
    const playerInput = this.readPlayerInput();
    const allPhysics = this.cars.map((c) => c.physics);

    this.pendingImpacts.clear();
    let maxPlayerImpact = 0;

    this.accumulator += rawDt;
    while (this.accumulator >= FIXED_DT) {
      this.accumulator -= FIXED_DT;

      for (const entity of this.cars) {
        let inp: InputState;
        if (entity.physics.isPlayer) {
          inp =
            entity.physics.finished || this.phase === 'finished'
              ? this.cooldownAI.computeInput(
                  entity.physics,
                  allPhysics,
                  this.player.physics,
                  this.trackData,
                  'club',
                  FIXED_DT
                )
              : playerInput;
        } else if (entity.remoteConn) {
          inp = this.remoteInputs.get(entity.remoteConn) ?? {
            throttle: 0,
            brake: this.countdownLights >= 5 ? 0 : 1,
            steer: 0,
            handbrake: 0,
            shiftUp: false,
            shiftDown: false,
            isAnalogSteer: true,
          };
          if (entity.physics.finished || this.phase === 'finished') {
            inp = this.cooldownAI.computeInput(entity.physics, allPhysics, this.player.physics, this.trackData, 'club', FIXED_DT);
          }
        } else if (canMove && entity.ai) {
          inp = entity.ai.computeInput(
            entity.physics,
            allPhysics,
            this.player.physics,
            this.trackData,
            this.settings.difficulty,
            FIXED_DT
          );
        } else {
          // AI revs eagerly on the starting grid!
          inp = {
            throttle: this.countdownLights >= 3 ? 0.55 + (Math.sin(this.simTime * 11) * 0.15) : 0.12,
            brake: 1,
            steer: 0,
            handbrake: 0,
            shiftUp: false,
            shiftDown: false,
            isAnalogSteer: true,
          };
        }

        const ev = entity.physics.step(
          FIXED_DT,
          inp,
          this.trackData,
          this.settings,
          canMove,
          raceActive,
          totalLaps,
          this.simTime
        );

        if (ev.impactPos && ev.impactIntensity > 0.15) {
          const lp = ev.impactLocalPos ?? { x: 0, y: 0.55, z: 0 };
          this.queueImpact(
            entity,
            ev.impactPos.x,
            ev.impactPos.y,
            ev.impactPos.z,
            lp.x,
            lp.y,
            lp.z,
            ev.impactIntensity,
            ev.wingDetachedNow,
            ev.punctureNow
          );
          if (entity.physics.isPlayer && ev.impactIntensity > maxPlayerImpact) {
            maxPlayerImpact = ev.impactIntensity;
          }
        }

        if (entity.physics.isPlayer) {
          if (ev.shifted) this.audio.playShift(ev.backfireTriggered);
          if (ev.penaltyApplied) {
            this.showBanner('JUMP START', '+5 SECOND PENALTY', 'warn', 3.0);
            this.audio.playBeep(392, 0.3, 0.3);
          }
          if (ev.outOfFuel) {
            this.showBanner('OUT OF FUEL', 'ENGINE STARVED', 'warn', 3.0);
          }
          if (ev.lapCompleted !== null && ev.lapTime !== null) {
            if (ev.isNewBestLap) {
              this.saveRecord(this.trackId, ev.lapTime);
            }
            if (!ev.finishedRace) {
              if (this.settings.mode === 'race' && entity.physics.lap === this.settings.laps) {
                this.showBanner('FINAL LAP', ev.isNewBestLap ? 'NEW PERSONAL BEST' : undefined, 'gold', 2.8);
                this.audio.playBeep(880, 0.22, 0.3);
              } else if (ev.isNewBestLap) {
                this.showBanner('BEST LAP', this.formatShort(ev.lapTime), 'good', 2.5);
                this.audio.playBeep(784, 0.2, 0.26);
              } else {
                this.showBanner(`LAP ${entity.physics.lap}`, undefined, 'neutral', 1.8);
                this.audio.playBeep(660, 0.15, 0.2);
              }
            }
          }
          if (ev.finishedRace) {
            this.grantRewards();
            this.player.visual.setCockpitVisibility(false);
            this.showBanner('FINISH', undefined, 'gold', 3.0);
            this.audio.playBeep(1046, 0.45, 0.38);
            this.setPhase('finished');
            this.emitTelemetry();
          }
        } else if (entity.remoteConn) {
          // Keep the connected guest informed about their own car's drama
          if (ev.penaltyApplied) this.net?.send(entity.remoteConn, { t: 'event', kind: 'jumpstart' });
          if (ev.outOfFuel) this.net?.send(entity.remoteConn, { t: 'event', kind: 'outoffuel' });
          if (ev.finishedRace) this.sendFinishToGuest(entity);
        }
      }

      if (canMove) {
        const hits = resolveCarInteractions(allPhysics, raceActive, this.settings.damage);
        for (const h of hits) {
          this.queueImpact(
            this.entityByPhysics.get(h.carA),
            h.x, h.y, h.z,
            h.localA.x, h.localA.y, h.localA.z,
            h.intensity,
            h.wingDetachedA,
            h.punctureA
          );
          this.queueImpact(
            this.entityByPhysics.get(h.carB),
            h.x, h.y, h.z,
            h.localB.x, h.localB.y, h.localB.z,
            h.intensity,
            h.wingDetachedB,
            h.punctureB
          );
          if (h.involvesPlayer && h.intensity > maxPlayerImpact) {
            maxPlayerImpact = h.intensity;
          }
        }
      }
    }

    // Drain coalesced impacts at most ONCE per car per rendered frame (never inside 120 Hz loop!)
    if (this.pendingImpacts.size > 0) {
      for (const [entity, imp] of this.pendingImpacts) {
        const car = entity.physics;
        this.effects.spawnSparks(imp.wx, imp.wy, imp.wz, imp.intensity);
        if (this.netMode === 'host' && this.net) {
          this.net.broadcast({
            t: 'impact',
            carId: car.id,
            lx: imp.lx,
            ly: imp.ly,
            lz: imp.lz,
            intensity: imp.intensity,
            wing: imp.wingDetached,
            puncture: imp.puncture,
          });
        }
        if (this.settings.damage) {
          const dtImpact = nowMs - entity.lastImpactMs;
          if (dtImpact >= 65 || imp.intensity > entity.lastImpactIntensity + 0.2 || imp.wingDetached) {
            entity.lastImpactMs = nowMs;
            entity.lastImpactIntensity = imp.intensity;
            entity.visual.applyImpact?.(imp.lx, imp.ly, imp.lz, imp.intensity, car.damage);
          }
          if (imp.intensity > 0.3) {
            this.effects.spawnDebris(
              imp.wx, imp.wy, imp.wz,
              car.y, car.vx, car.vz,
              imp.intensity, car.color
            );
          }
          if (imp.intensity > 0.5) {
            this.effects.spawnBurst(imp.wx, imp.wy, imp.wz, 7, 0.62, 0.58, 0.52);
          }
          if (imp.puncture && car.isPlayer) {
            this.showBanner('PUNCTURE', 'TYRE LOSING AIR · PULLING', 'warn', 2.4);
          }
          if (imp.wingDetached) {
            const hasWing = car.spec.archetype === 'gt3' || car.spec.archetype === 'm4csl';
            this.effects.spawnDebris(
              car.x - Math.sin(car.yaw) * (car.spec.length * 0.45),
              car.y + 0.9,
              car.z - Math.cos(car.yaw) * (car.spec.length * 0.45),
              car.y, car.vx, car.vz, 0.85, car.color, hasWing
            );
            if (car.isPlayer) {
              this.showBanner(
                hasWing ? 'WING LOST' : 'AERO DAMAGED',
                'DOWNFORCE REDUCED',
                'warn',
                2.2
              );
            }
          }
        }
      }
      if (maxPlayerImpact > 0.15) {
        this.audio.playImpact(maxPlayerImpact);
        if (this.settings.cameraShake) this.cameraMotion.impact(maxPlayerImpact);
      }
      this.pendingImpacts.clear();
    }

    // Sync 3D car visuals, skidmarks & particles
    for (const c of this.cars) {
      this.syncCarVisual(c, preset.headlightsOn);
    }
    this.effects.update(allPhysics, rawDt);

    // ONLINE HOST: stream 15 Hz world snapshots to every guest
    if (this.netMode === 'host' && this.net) {
      this.netSnapAccum += rawDt;
      if (this.netSnapAccum >= 1 / 15) {
        this.netSnapAccum = 0;
        this.sendNetSnap();
      }
    }

    // Update camera, sky shadows & water
    this.updateRaceCamera(rawDt);
    this.sky.update(this.simTime, this.player.visual.root.position);
    this.trackScene?.update(this.simTime, preset);

    // Nearest rival engines: synthesized with distance pan & doppler shift
    this.updateOpponentAudio();

    // Update procedural audio synthesizer
    const pp = this.player.physics;
    this.audio.update({
      playing: this.phase === 'countdown' || this.phase === 'racing',
      rpm: pp.rpm,
      maxRpm: pp.spec.maxRpm,
      throttle: pp.throttleOut,
      speedMs: pp.speed,
      slip: pp.maxSlip,
      surface: pp.surface,
      kerbRumble: pp.kerbRumble,
      dt: rawDt,
      cockpit: this.cameraMode === 'cockpit',
    });

    // Adaptive exposure: the eye closes down when staring into the low sun
    this.camera.getWorldDirection(this.tmpVec2);
    const sunFacing = Math.pow(Math.max(0, this.tmpVec2.dot(this.sky.sunDir)), 3);
    const targetExposure = this.baseExposure * (1 - 0.32 * sunFacing);
    this.renderer.toneMappingExposure +=
      (targetExposure - this.renderer.toneMappingExposure) * Math.min(1, rawDt * 2.2);

    this.renderer.render(this.scene, this.camera);

    // Emit HUD telemetry at ~30Hz (silky & light on React)
    this.telemetryTimer += rawDt;
    if (this.telemetryTimer >= 1 / 30) {
      this.telemetryTimer = 0;
      this.emitTelemetry();
    }
  };

  private formatShort(sec: number): string {
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    const ms = Math.floor((sec * 1000) % 1000);
    return `${m}:${s.toString().padStart(2, '0')}.${ms.toString().padStart(3, '0')}`;
  }

  private syncCarVisual(entity: CarEntity, headlightsOn: boolean): void {
    const p = entity.physics;
    entity.visual.root.position.set(p.x, p.y, p.z);

    // Align local +Y to banked road normal while keeping local +Z aligned to yaw
    this.tmpUp.copy(p.smoothedNormal).normalize();
    this.tmpFwd.set(Math.sin(p.yaw), 0, Math.cos(p.yaw));
    this.tmpLeft.crossVectors(this.tmpUp, this.tmpFwd).normalize();
    this.tmpFwd.crossVectors(this.tmpLeft, this.tmpUp).normalize();
    this.tmpMat.makeBasis(this.tmpLeft, this.tmpUp, this.tmpFwd);
    entity.visual.root.quaternion.setFromRotationMatrix(this.tmpMat);

    entity.visual.update({
      wheels: p.wheels,
      pitch: p.pitch,
      roll: p.roll,
      heave: p.heave,
      brake: p.brakeOut,
      headlightsOn,
      steerAngle: p.steerAngle,
      rpmRatio: p.rpm / p.spec.maxRpm,
      backfire: p.backfire,
      reverse: p.gear === -1,
      damage: this.settings.damage ? p.damage : undefined,
      softBody: this.settings.damage ? p.softBody : undefined,
      dirt: p.dirt,
    });
  }

  private updateShowcase(dt: number): void {
    if (!this.isDraggingOrbit) {
      this.orbitIdleTimer += dt;
      if (this.orbitIdleTimer > 0.6) {
        this.orbitAngle += dt * 0.14; // graceful GT Scapes dolly glide
      }
    }
    const p = this.player.physics;
    const target = this.tmpVec.set(p.x, p.y + 0.38, p.z);
    const desiredDist = (this.activeDrawer === 'none' ? 6.15 : 6.7) + this.userZoom;
    this.orbitDist += (desiredDist - this.orbitDist) * Math.min(1, dt * 5);

    const cx = target.x + Math.sin(this.orbitAngle) * Math.cos(this.orbitPitch) * this.orbitDist;
    const cy = Math.max(p.y + 0.48, target.y + Math.sin(this.orbitPitch) * this.orbitDist);
    const cz = target.z + Math.cos(this.orbitAngle) * Math.cos(this.orbitPitch) * this.orbitDist;

    // Slight look offset when a right drawer is open so the car sits cleanly in the left/center frame
    const rightVec = new THREE.Vector3(Math.cos(this.orbitAngle), 0, -Math.sin(this.orbitAngle));
    const drawerShift = this.activeDrawer === 'none' ? 0 : 1.05;
    const look = target.clone().addScaledVector(rightVec, drawerShift);

    if (!this.camInitialized) {
      this.camPos.set(cx, cy, cz);
      this.camLook.copy(look);
      this.camInitialized = true;
    } else {
      const k = Math.min(1, dt * 6);
      this.camPos.lerp(new THREE.Vector3(cx, cy, cz), k);
      this.camLook.lerp(look, k);
    }

    this.camera.fov += (40 - this.camera.fov) * Math.min(1, dt * 5);
    this.camera.updateProjectionMatrix();
    this.camera.position.copy(this.camPos);
    this.camera.lookAt(this.camLook);
  }

  private updateRaceCamera(dt: number): void {
    const p = this.player.physics;

    // Post-race dramatic rolling victory orbit camera
    if (this.phase === 'finished') {
      this.orbitAngle += dt * 0.36;
      const dist = 6.2;
      const cx = p.x + Math.sin(this.orbitAngle) * dist;
      const cy = p.y + 1.85 + Math.sin(this.simTime * 0.8) * 0.25;
      const cz = p.z + Math.cos(this.orbitAngle) * dist;
      this.camPos.lerp(new THREE.Vector3(cx, cy, cz), Math.min(1, dt * 5));
      this.camLook.lerp(new THREE.Vector3(p.x, p.y + 0.65, p.z), Math.min(1, dt * 7));
      this.camera.fov += (46 - this.camera.fov) * Math.min(1, dt * 4);
      this.camera.updateProjectionMatrix();
      this.camera.position.copy(this.camPos);
      this.camera.lookAt(this.camLook);
      return;
    }

    const speedRatio = THREE.MathUtils.clamp((p.speed * 3.6) / 310, 0, 1.15);
    const fx = Math.sin(p.yaw);
    const fz = Math.cos(p.yaw);
    const dirSign = this.lookingBack ? -1 : 1;

    this.cameraMotion.update(dt, this.settings.cameraShake, p.speed, p.kerbRumble, p.offTrack);
    const shakeX = this.cameraMotion.offset.x;
    const shakeY = this.cameraMotion.offset.y;

    // Brief sweeping low grid intro during the first ~1.5s of countdown, snapping crisply behind car
    if (this.phase === 'countdown' && this.countdownTimer < 1.55) {
      const t = THREE.MathUtils.smoothstep(this.countdownTimer, 0, 1.55);
      // Sweeping arc: from low in front of the car, around its left flank, to the chase position
      const lx = Math.cos(p.yaw);
      const lz = -Math.sin(p.yaw);
      const ang = THREE.MathUtils.lerp(0.42, Math.PI, t);
      const rad = 5.6;
      const dirX = Math.cos(ang) * fx + Math.sin(ang) * lx;
      const dirZ = Math.cos(ang) * fz + Math.sin(ang) * lz;
      this.camera.position.set(
        p.x + dirX * rad,
        THREE.MathUtils.lerp(p.y + 0.7, p.y + 1.72, t),
        p.z + dirZ * rad
      );
      this.camera.lookAt(
        THREE.MathUtils.lerp(p.x, p.x + fx * 16, t),
        THREE.MathUtils.lerp(p.y + 0.5, p.y + 0.95, t),
        THREE.MathUtils.lerp(p.z, p.z + fz * 16, t)
      );
      this.camera.fov = THREE.MathUtils.lerp(44, 56, t);
      this.camera.updateProjectionMatrix();
      this.camPos.copy(this.camera.position);
      this.camInitialized = true;
      return;
    }

    if (this.cameraMode === 'chase' || this.cameraMode === 'far') {
      // Smooth damped yaw follows velocity vector slightly so drifts feel readable & thrilling!
      let targetYaw = p.yaw;
      if (p.speed > 10 && !this.lookingBack) {
        const velYaw = Math.atan2(p.vx, p.vz);
        let slipDiff = velYaw - p.yaw;
        while (slipDiff > Math.PI) slipDiff -= Math.PI * 2;
        while (slipDiff < -Math.PI) slipDiff += Math.PI * 2;
        targetYaw = p.yaw + slipDiff * 0.34;
      }
      let dYaw = targetYaw - this.camYaw;
      while (dYaw > Math.PI) dYaw -= Math.PI * 2;
      while (dYaw < -Math.PI) dYaw += Math.PI * 2;
      this.camYaw += dYaw * Math.min(1, dt * (this.lookingBack ? 24 : 7.8));

      const cfx = Math.sin(this.camYaw) * dirSign;
      const cfz = Math.cos(this.camYaw) * dirSign;
      const baseDist = this.cameraMode === 'far' ? 7.35 : 5.45;
      const baseH = this.cameraMode === 'far' ? 2.28 : 1.66;
      const accelPull = this.settings.cameraShake ? THREE.MathUtils.clamp(p.gLong * 0.12, -0.16, 0.18) : 0;
      this.camAccelerationOffset += (accelPull - this.camAccelerationOffset) * (1 - Math.exp(-5 * dt));
      const dist = baseDist + this.camAccelerationOffset + speedRatio * 0.35;

      const desiredPos = new THREE.Vector3(
        p.x - cfx * dist,
        p.y + baseH + Math.max(0, -p.proj.tangent.y * 1.4),
        p.z - cfz * dist
      );
      const desiredLook = new THREE.Vector3(
        p.x + cfx * 15,
        p.y + 0.96 + p.proj.tangent.y * dirSign * 1.5,
        p.z + cfz * 15
      );

      if (!this.camInitialized || this.lookingBack) {
        this.camPos.copy(desiredPos);
        this.camLook.copy(desiredLook);
        this.camInitialized = true;
      } else {
        this.camPos.lerp(desiredPos, Math.min(1, dt * 16));
        this.camLook.lerp(desiredLook, Math.min(1, dt * 18));
      }

      const targetFov = (this.cameraMode === 'far' ? 60 : 56) + speedRatio * 15;
      this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, dt * 6);
      this.camera.updateProjectionMatrix();
      this.camera.position.copy(this.camPos);
      this.camera.position.x += shakeX;
      this.camera.position.y += shakeY;
      this.camera.lookAt(this.camLook);
    } else {
      // Rigidly attached hood / cockpit / bumper cameras mounted in car local frame
      const q = this.player.visual.root.quaternion;
      // Head slides toward the outside of the corner and pitches under braking —
      // the natural neck response that makes cockpit view feel like a real cabin
      if (this.cameraMode === 'cockpit') {
        this.headX += (THREE.MathUtils.clamp(p.gLat * 0.03, -0.055, 0.055) - this.headX) * Math.min(1, dt * 5);
        this.headZ += (THREE.MathUtils.clamp(-p.gLong * 0.018, -0.03, 0.035) - this.headZ) * Math.min(1, dt * 5);
      } else {
        this.headX += (0 - this.headX) * Math.min(1, dt * 5);
        this.headZ += (0 - this.headZ) * Math.min(1, dt * 5);
      }
      const localEye =
        this.cameraMode === 'hood'
          ? new THREE.Vector3(0, p.spec.height * 0.81, p.spec.length * 0.2)
          : this.cameraMode === 'cockpit'
            ? new THREE.Vector3(0.33 + this.headX, p.spec.height * 0.84, -0.06 + this.headZ)
            : new THREE.Vector3(0, 0.42, p.spec.length * 0.5 + 0.12);

      if (this.lookingBack) {
        localEye.set(0, p.spec.height + 0.18, -p.spec.length * 0.5 - 0.15);
      }

      const localTarget = new THREE.Vector3(
        localEye.x,
        localEye.y - (this.cameraMode === 'hood' ? 0.04 : 0.0),
        localEye.z + 24 * dirSign
      );

      const worldEye = localEye.applyQuaternion(q).add(this.player.visual.root.position);
      worldEye.x += shakeX * 0.5;
      worldEye.y += shakeY * 0.5;
      const worldTarget = localTarget.applyQuaternion(q).add(this.player.visual.root.position);

      this.camera.position.copy(worldEye);
      this.camera.up.copy(p.smoothedNormal);
      this.camera.lookAt(worldTarget);
      this.camera.up.set(0, 1, 0);

      const baseFov =
        this.cameraMode === 'bumper' ? 66 : this.cameraMode === 'cockpit' ? 62 : 60;
      const targetFov = baseFov + speedRatio * 12;
      this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, dt * 6);
      this.camera.updateProjectionMatrix();
    }
  }

  // --- TELEMETRY & SUGGESTED GEAR ---

  private computeSuggestedGear(): { gear: number | null; brakeWarn: boolean } {
    const p = this.player.physics;
    if (!p.proj || p.speed < 20 || this.phase !== 'racing') {
      return { gear: null, brakeWarn: false };
    }
    const lookHorizon = Math.min(180, (p.speed * p.speed) / (2 * 13.0) + 18);
    let minOpt = Infinity;
    let maxBrake = 0;
    for (let d = 14; d <= lookHorizon; d += 12) {
      const s = this.trackData.sampleAtS(p.proj.s + d);
      if (s.optimalSpeed < minOpt) minOpt = s.optimalSpeed;
      if (d < 55 && s.brakeIntensity > maxBrake) maxBrake = s.brakeIntensity;
    }
    if (p.speed > minOpt * 1.12 || maxBrake > 0.42) {
      // Find ideal gear for minOpt apex speed
      const spec = p.spec;
      const targetWheelRpm = (minOpt / (2 * Math.PI * spec.wheelRadiusR)) * 60;
      let bestG = 1;
      for (let g = 1; g <= spec.gearRatios.length; g++) {
        const rpm = targetWheelRpm * spec.gearRatios[g - 1] * spec.finalDrive;
        if (rpm <= spec.redlineRpm * 0.88) {
          bestG = g;
          break;
        }
      }
      if (bestG < p.gear || p.speed > minOpt * 1.18) {
        return { gear: bestG, brakeWarn: p.speed > minOpt * 1.08 };
      }
    }
    return { gear: null, brakeWarn: false };
  }

  /** Nearest rival engines, panned by bearing and doppler-shifted by closing speed. */
  private updateOpponentAudio(): void {
    const pp = this.player?.physics;
    if (!pp) return;
    const near: Array<{ pan: number; dist: number; freq: number; rpmFrac: number }> = [];
    if (this.phase === 'racing' || this.phase === 'countdown') {
      const plx = Math.cos(pp.yaw);
      const plz = -Math.sin(pp.yaw);
      for (const c of this.cars) {
        if (c.physics.isPlayer) continue;
        const dxW = c.physics.x - pp.x;
        const dzW = c.physics.z - pp.z;
        const dist = Math.hypot(dxW, dzW);
        if (dist > 65 || dist < 0.5) continue;
        const rvx = c.physics.vx - pp.vx;
        const rvz = c.physics.vz - pp.vz;
        const vApproach = -(rvx * (dxW / dist) + rvz * (dzW / dist));
        const doppler = 340 / (340 - THREE.MathUtils.clamp(vApproach, -90, 90));
        const cyl = ENGINE_CYLINDERS[c.physics.spec.engineType] ?? 8;
        near.push({
          pan: THREE.MathUtils.clamp((dxW * plx + dzW * plz) / 22, -1, 1),
          dist,
          freq: (c.physics.rpm / 60) * (cyl / 2) * 0.48 * doppler,
          rpmFrac: c.physics.rpm / c.physics.spec.maxRpm,
        });
      }
      near.sort((a, b) => a.dist - b.dist);
    }
    this.audio.updateOpponents(near.slice(0, 3));
  }

  // ------------------------------------------------------------------
  // MULTIPLAYER — snapshot streaming (host) & playback (guest)
  // ------------------------------------------------------------------

  private lastGuestSample: ReturnType<SnapBuffer['sample']> = null;

  private buildNetStandings(): import('./net').NetStanding[] {
    const p = this.player.physics;
    const sorted = [...this.cars].sort((a, b) => b.physics.totalProgress - a.physics.totalProgress);
    return sorted.map((c, idx) => {
      const cp = c.physics;
      const refSpeed = Math.max(22, (p.speed + cp.speed) * 0.5);
      return {
        id: cp.id,
        name: cp.name,
        color: cp.color,
        pos: idx + 1,
        lap: cp.lap,
        finished: cp.finished,
        gap: cp.isPlayer ? 0 : (p.totalProgress - cp.totalProgress) / refSpeed,
        bestLap: cp.bestLapTime ?? -1,
        totalTime: cp.totalRaceTime + cp.penaltySeconds,
        prog: cp.totalProgress,
        x: cp.x,
        z: cp.z,
        heading: cp.yaw,
        isHuman: Boolean((this.entityByPhysics.get(cp) as CarEntity | undefined)?.remoteConn) || cp.isPlayer,
      };
    });
  }

  private sendNetSnap(): void {
    if (!this.net) return;
    const cars: NetCarSnap[] = this.cars.map((e) => {
      const c = e.physics;
      let skidBits = 0;
      for (let i = 0; i < 4; i++) if (c.wheels[i].isSkidding) skidBits |= 1 << i;
      let flags = 0;
      if (c.finished) flags |= SNAP_FLAG.finished;
      if (c.wrongWay) flags |= SNAP_FLAG.wrongWay;
      if (c.offTrack) flags |= SNAP_FLAG.offTrack;
      if (c.dirtyAir > 0.06) flags |= SNAP_FLAG.dirtyAir;
      if (c.draftFactor > 0.05) flags |= SNAP_FLAG.draft;
      const d = c.damage;
      return {
        id: c.id,
        x: c.x,
        y: c.y,
        z: c.z,
        yaw: c.yaw,
        vx: c.vx,
        vz: c.vz,
        gear: c.gear,
        rpm: c.rpm,
        steer: c.steerAngle,
        brake: c.brakeOut,
        throttle: c.throttleOut,
        pitch: c.pitch,
        roll: c.roll,
        heave: c.heave,
        spin: [c.wheels[0].spinAngle, c.wheels[1].spinAngle, c.wheels[2].spinAngle, c.wheels[3].spinAngle],
        comp: [c.wheels[0].compression, c.wheels[1].compression, c.wheels[2].compression, c.wheels[3].compression],
        brkT: [c.wheels[0].brakeTempC, c.wheels[1].brakeTempC, c.wheels[2].brakeTempC, c.wheels[3].brakeTempC],
        skidBits,
        dmg: [d.front, d.rear, d.left, d.right, d.engine, d.aero, d.wingDetached ? 1 : 0, d.tyres[0], d.tyres[1], d.tyres[2], d.tyres[3]],
        fuel: c.fuelKg,
        lap: c.lap,
        prog: c.totalProgress,
        curLap: c.currentLapTime,
        lastLap: c.lastLapTime ?? -1,
        bestLap: c.bestLapTime ?? -1,
        penalty: c.penaltySeconds,
        flags,
      };
    });
    this.net.broadcast({
      t: 'snap',
      time: performance.now(),
      phase: this.phase,
      lights: this.countdownLights,
      go: this.countdownGo,
      raceElapsed: this.raceElapsed,
      cars,
      standings: this.buildNetStandings(),
      banner: this.banner,
    });
  }

  private computeRewardsFor(
    pos: number,
    isRace: boolean,
    lapsDone: number,
    cleanRace: boolean,
    bestLap: number | null,
    rivalsBest: number
  ): { credits: number; xp: number; points: number; fastestLap: boolean; insaneBonus: number } {
    const lapsMul = isRace ? (this.settings.laps >= 5 ? 2.2 : this.settings.laps === 3 ? 1.6 : 1) : 1;
    const posTable = [15000, 10000, 7000, 5000, 3500, 3000, 2500, 2000];
    const diffMul = DIFFICULTY_REWARD_MULT[this.settings.difficulty] ?? 1;
    const credits = Math.round(
      (isRace
        ? posTable[Math.min(7, pos - 1)] * lapsMul + (cleanRace ? 3000 : 0)
        : 1200 * lapsDone + (cleanRace ? 500 : 0)) * diffMul
    );
    const xp = Math.round(
      (isRace ? (800 - (pos - 1) * 90) * lapsMul + (cleanRace ? 200 : 0) : 150 * lapsDone) * diffMul
    );
    let points = 0;
    let fastestLap = false;
    if (isRace) {
      points = racePoints(pos);
      fastestLap = bestLap !== null && bestLap <= rivalsBest;
      if (fastestLap) points += FASTEST_LAP_POINT;
      if (this.settings.difficulty === 'insane') points += insanePodiumBonus(pos);
    } else {
      points = Math.min(10, lapsDone);
      if (this.recordAtRaceStart !== null && bestLap !== null && bestLap < this.recordAtRaceStart) {
        points += 5;
      }
    }
    return { credits, xp, points, fastestLap, insaneBonus: isRace && this.settings.difficulty === 'insane' ? insanePodiumBonus(pos) : 0 };
  }

  private sendFinishToGuest(entity: CarEntity): void {
    if (!entity.remoteConn || !this.net) return;
    const sorted = [...this.cars].sort((a, b) => b.physics.totalProgress - a.physics.totalProgress);
    const pos = Math.max(1, sorted.indexOf(entity) + 1);
    const rivalsBest = Math.min(
      ...this.cars.filter((c) => c !== entity).map((c) => c.physics.bestLapTime ?? Infinity)
    );
    const rewards = this.computeRewardsFor(
      pos,
      this.settings.mode === 'race',
      Math.max(1, entity.physics.lapTimes.length),
      entity.physics.cleanRace,
      entity.physics.bestLapTime,
      rivalsBest
    );
    this.net.send(entity.remoteConn, { t: 'finish', pos, rewards });
  }

  private applySnapToPuppet(entity: CarEntity, snap: NetCarSnap): void {
    const c = entity.physics;
    c.x = snap.x;
    c.y = snap.y;
    c.z = snap.z;
    c.yaw = snap.yaw;
    c.vx = snap.vx;
    c.vz = snap.vz;
    c.speed = Math.hypot(snap.vx, snap.vz);
    const fx = Math.sin(snap.yaw);
    const fz = Math.cos(snap.yaw);
    c.vLong = snap.vx * fx + snap.vz * fz;
    c.vLatR = snap.vx * -fz + snap.vz * fx;
    c.gear = snap.gear;
    c.rpm = snap.rpm;
    c.steerAngle = snap.steer;
    c.steerNorm = snap.steer;
    c.brakeOut = snap.brake;
    c.throttleOut = snap.throttle;
    c.pitch = snap.pitch;
    c.roll = snap.roll;
    c.heave = snap.heave;
    c.fuelKg = snap.fuel;
    c.lap = snap.lap;
    c.totalProgress = snap.prog;
    c.currentLapTime = snap.curLap;
    c.lastLapTime = snap.lastLap >= 0 ? snap.lastLap : null;
    c.bestLapTime = snap.bestLap >= 0 ? snap.bestLap : null;
    c.penaltySeconds = snap.penalty;
    c.finished = (snap.flags & SNAP_FLAG.finished) !== 0;
    c.wrongWay = (snap.flags & SNAP_FLAG.wrongWay) !== 0;
    c.offTrack = (snap.flags & SNAP_FLAG.offTrack) !== 0;
    c.dirtyAir = (snap.flags & SNAP_FLAG.dirtyAir) !== 0 ? 0.1 : 0;
    c.draftFactor = (snap.flags & SNAP_FLAG.draft) !== 0 ? 0.1 : 0;
    const d = c.damage;
    d.front = snap.dmg[0];
    d.rear = snap.dmg[1];
    d.left = snap.dmg[2];
    d.right = snap.dmg[3];
    d.engine = snap.dmg[4];
    d.aero = snap.dmg[5];
    d.wingDetached = snap.dmg[6] > 0.5;
    d.tyres = [snap.dmg[7], snap.dmg[8], snap.dmg[9], snap.dmg[10]];
    d.overall = Math.min(
      1,
      Math.max(d.front, d.rear, d.left, d.right) * 0.45 + (d.front + d.rear + d.left + d.right) * 0.14
    );
    for (let i = 0; i < 4; i++) {
      const w = c.wheels[i];
      w.spinAngle = snap.spin[i];
      w.compression = snap.comp[i];
      w.brakeTempC = snap.brkT[i];
      w.steerAngle = i < 2 ? snap.steer : 0;
      w.isSkidding = (snap.skidBits & (1 << i)) !== 0;
      w.worldX = c.x + Math.cos(c.yaw) * (i % 2 === 0 ? 1 : -1) * c.spec.trackWidthF * 0.5;
      w.worldZ = c.z - Math.sin(c.yaw) * (i % 2 === 0 ? 1 : -1) * c.spec.trackWidthF * 0.5;
      w.worldY = c.y + 0.35;
      w.wear = d.tyres[i] * 0.4;
    }
    c.proj = this.trackData.project(c.x, c.z, c.sampleHint);
    c.sampleHint = c.proj.sampleIndex;
    c.smoothedNormal.copy(c.proj.normal);
    c.kerbRumble = c.surface === 'kerb' ? Math.min(1, c.speed / 35) : 0;
    c.surface = c.proj.surface;
    c.maxSlip = (snap.skidBits & 0b1111) !== 0 ? 0.35 : 0;
  }

  private guestRaceFrame(rawDt: number, preset: TimePreset): void {
    // Stream inputs to the host at ~30 Hz
    this.netInputAccum += rawDt;
    if (this.netInputAccum >= 1 / 30 && this.net) {
      this.netInputAccum = 0;
      if (this.phase !== 'finished') {
        const inp = this.readPlayerInput();
        this.net.send('host', {
          t: 'input',
          throttle: inp.throttle,
          brake: inp.brake,
          steer: inp.steer,
          handbrake: inp.handbrake,
          shiftUp: inp.shiftUp,
          shiftDown: inp.shiftDown,
          isAnalogSteer: inp.isAnalogSteer,
        });
      }
      // periodic ping for the HUD latency chip
      this.netPingTimer += 1 / 30;
      if (this.netPingTimer >= 2) {
        this.netPingTimer = 0;
        this.net.send('host', { t: 'ping', sentMs: performance.now() });
      }
    }

    // Interpolate the authoritative world 120 ms in the past
    const sample = this.snapBuf.sample(performance.now() - 120);
    if (sample) {
      this.lastGuestSample = sample;
      for (const e of this.cars) {
        const snap = sample.cars.get(e.physics.id);
        if (snap) this.applySnapToPuppet(e, snap);
      }
      if (sample.phase !== this.phase && this.phase !== 'paused') {
        this.setPhase(sample.phase);
      }
      this.countdownLights = sample.lights;
      this.countdownGo = sample.go;
      this.raceElapsed = sample.raceElapsed;
      this.banner = sample.banner;
      this.bannerTimer = sample.banner ? 1 : 0;
    }

    // Drive the sweeping grid intro camera locally during countdown
    if (this.phase === 'countdown') this.countdownTimer += rawDt;

    const allPhysics = this.cars.map((c) => c.physics);
    for (const c of this.cars) this.syncCarVisual(c, preset.headlightsOn);
    this.effects.update(allPhysics, rawDt);
    this.updateRaceCamera(rawDt);
    this.sky.update(this.simTime, this.player.visual.root.position);
    this.trackScene?.update(this.simTime, preset);

    const pp = this.player.physics;
    this.audio.update({
      playing: this.phase === 'countdown' || this.phase === 'racing',
      rpm: pp.rpm,
      maxRpm: pp.spec.maxRpm,
      throttle: pp.throttleOut,
      speedMs: pp.speed,
      slip: pp.maxSlip,
      surface: pp.surface,
      kerbRumble: pp.kerbRumble,
      dt: rawDt,
      cockpit: this.cameraMode === 'cockpit',
    });
    this.updateOpponentAudio();

    this.camera.getWorldDirection(this.tmpVec2);
    const sunFacing = Math.pow(Math.max(0, this.tmpVec2.dot(this.sky.sunDir)), 3);
    const targetExposure = this.baseExposure * (1 - 0.32 * sunFacing);
    this.renderer.toneMappingExposure +=
      (targetExposure - this.renderer.toneMappingExposure) * Math.min(1, rawDt * 2.2);

    this.renderer.render(this.scene, this.camera);

    this.telemetryTimer += rawDt;
    if (this.telemetryTimer >= 1 / 30) {
      this.telemetryTimer = 0;
      this.emitTelemetry();
    }
  }

  private emitTelemetry(): void {
    const p = this.player.physics;
    const td = this.trackData;
    const span = Math.max(td.maxX - td.minX, td.maxZ - td.minZ, 1);
    const cx = (td.minX + td.maxX) * 0.5;
    const cz = (td.minZ + td.maxZ) * 0.5;

    // Guest: standings arrive pre-computed from the host (gaps recomputed vs own puppet)
    let guestStandings: DriverStanding[] | null = null;
    if (this.netMode === 'guest' && this.lastGuestSample) {
      const myProg = p.totalProgress;
      const mySpeed = Math.max(22, p.speed);
      guestStandings = this.lastGuestSample.standings.map((st) => ({
        id: st.id,
        name: st.name,
        carName: this.rosterById.get(st.id)?.carId ?? '',
        isPlayer: st.id === p.id,
        position: st.pos,
        lap: st.lap,
        finished: st.finished,
        totalTime: st.totalTime,
        bestLap: st.bestLap >= 0 ? st.bestLap : null,
        gapSeconds: st.id === p.id ? 0 : (myProg - st.prog) / mySpeed,
        color: st.color,
        progress: st.prog,
        minimapX: 0.5 - ((st.x - cx) / span) * 0.82,
        minimapY: 0.5 - ((st.z - cz) / span) * 0.82,
        heading: st.heading,
      }));
    }

    // Sort standings by total progress descending
    const sorted = [...this.cars].sort((a, b) => b.physics.totalProgress - a.physics.totalProgress);
    const standings: DriverStanding[] = guestStandings ?? sorted.map((c, idx) => {
      const cp = c.physics;
      const gapMeters = p.totalProgress - cp.totalProgress;
      const refSpeed = Math.max(22, (p.speed + cp.speed) * 0.5);
      return {
        id: cp.id,
        name: cp.name,
        carName: cp.spec.name,
        isPlayer: cp.isPlayer,
        position: idx + 1,
        lap: cp.lap,
        finished: cp.finished,
        totalTime: cp.totalRaceTime + cp.penaltySeconds,
        bestLap: cp.bestLapTime,
        gapSeconds: cp.isPlayer ? 0 : -gapMeters / refSpeed, // negative = rival is ahead
        color: cp.color,
        progress: cp.totalProgress,
        minimapX: 0.5 - ((cp.x - cx) / span) * 0.82,
        minimapY: 0.5 - ((cp.z - cz) / span) * 0.82,
        heading: cp.yaw,
      };
    });
    const playerPos = standings.find((s) => s.isPlayer)?.position ?? 1;
    void sorted;

    // GT7 proximity radar blips (opponents within 20m)
    const radar: RadarBlip[] = [];
    const fx = Math.sin(p.yaw);
    const fz = Math.cos(p.yaw);
    const rx = -Math.cos(p.yaw);
    const rz = Math.sin(p.yaw);
    for (const c of this.cars) {
      if (c.physics.isPlayer) continue;
      const dxW = c.physics.x - p.x;
      const dzW = c.physics.z - p.z;
      if (dxW * dxW + dzW * dzW > 20 * 20) continue;
      const dx = dxW * rx + dzW * rz; // + right
      const dz = dxW * fx + dzW * fz; // + ahead
      radar.push({
        id: c.physics.id,
        dx,
        dz,
        danger: Math.abs(dx) < 3.4 && Math.abs(dz) < 6.2,
      });
    }

    const sug = this.computeSuggestedGear();

    this.callbacks.onTelemetry({
      phase: this.phase,
      countdownLights: this.countdownLights,
      countdownGo: this.countdownGo,
      speedKmh: Math.abs(p.vLong) * 3.6,
      rpm: p.rpm,
      redlineRpm: p.spec.redlineRpm,
      maxRpm: p.spec.maxRpm,
      gear: p.gear,
      suggestedGear: sug.gear,
      brakeWarning: sug.brakeWarn,
      throttle: p.throttleOut,
      brake: p.brakeOut,
      steer: p.steerNorm,
      absActive: p.absActive,
      tcsActive: p.tcsActive,
      drsOrDraft: p.draftFactor > 0.05,
      gLat: p.gLat,
      gLong: p.gLong,
      wheels: [
        { ...p.wheels[0] },
        { ...p.wheels[1] },
        { ...p.wheels[2] },
        { ...p.wheels[3] },
      ],
      position: playerPos,
      totalDrivers: this.cars.length,
      lap: p.lap,
      totalLaps: this.settings.mode === 'timetrial' ? 0 : this.settings.laps,
      currentLapTime: p.currentLapTime,
      lastLapTime: p.lastLapTime,
      bestLapTime: p.bestLapTime,
      trackRecordTime: this.records[this.trackId] ?? null,
      deltaTime: p.deltaTime,
      totalRaceTime: p.totalRaceTime,
      wrongWay: p.wrongWay,
      offTrack: p.offTrack,
      cleanRace: p.cleanRace,
      fuelPct: THREE.MathUtils.clamp(p.fuelKg / p.fuelStartKg, 0, 1),
      penaltySeconds: p.penaltySeconds,
      dirtyAir: p.dirtyAir > 0.06,
      banner: this.banner,
      standings,
      radar,
      cameraMode: this.cameraMode,
      lookingBack: this.lookingBack,
      carName: p.spec.name,
      trackName: td.def.name,
      minimapPoints: td.minimapPoints,
      playerHeading: p.yaw,
      gamepadConnected: this.gamepadConnected,
      raceElapsed: this.raceElapsed,
      rewards: this.lastRewards,
      lapHistory: this.player.physics.lapTimes.slice(),
      damage: { ...p.damage, tyres: [...p.damage.tyres] as [number, number, number, number] },
      damageEnabled: this.settings.damage,
      netInfo: {
        role: this.netMode === 'joining' ? 'off' : this.netMode,
        ping: this.guestPing,
      },
    });
  }

  // --- DOM EVENTS ---

  private onKeyDown = (e: KeyboardEvent): void => {
    this.audio.unlock();
    if (
      ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)
    ) {
      e.preventDefault();
    }
    this.keys.add(e.code);

    if (e.repeat) return;
    if (e.code === 'KeyC' && (this.phase === 'racing' || this.phase === 'countdown')) {
      this.cycleCamera();
    } else if (e.code === 'KeyB') {
      this.lookingBack = true;
    } else if (e.code === 'KeyR' && this.phase === 'racing') {
      this.resetCarToTrack();
    } else if (e.code === 'KeyM') {
      this.toggleMute();
    } else if (e.code === 'Escape' || e.code === 'KeyP') {
      if (this.phase === 'racing' || this.phase === 'countdown') this.pauseRace();
      else if (this.phase === 'paused') this.resumeRace();
    }
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.code);
    if (e.code === 'KeyB') this.lookingBack = false;
  };

  private onBlur = (): void => {
    this.keys.clear();
    this.lookingBack = false;
    this.isDraggingOrbit = false;
  };

  private onPointerDown = (e: PointerEvent): void => {
    if (this.phase !== 'menu') return;
    this.isDraggingOrbit = true;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;
    this.orbitIdleTimer = 0;
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (!this.isDraggingOrbit || this.phase !== 'menu') return;
    const dx = e.clientX - this.lastPointerX;
    const dy = e.clientY - this.lastPointerY;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;
    this.orbitAngle -= dx * 0.0065;
    this.orbitPitch = THREE.MathUtils.clamp(this.orbitPitch + dy * 0.0045, 0.05, 0.62);
    this.orbitIdleTimer = 0;
  };

  private onPointerUp = (): void => {
    this.isDraggingOrbit = false;
  };

  private onWheel = (e: WheelEvent): void => {
    if (this.phase !== 'menu') return;
    this.userZoom = THREE.MathUtils.clamp(this.userZoom + e.deltaY * 0.0035, -1.9, 3.2);
  };

  private onResize = (): void => {
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    // Keep the LOW-mode internal resolution scale across window resizes
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const ratio =
      this.quality === 'high'
        ? dpr
        : this.quality === 'medium'
          ? Math.min(dpr, 1.25)
          : Math.max(0.5, dpr * 0.62);
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(w, h);
  };

  private bindEvents(): void {
    const dom = this.renderer.domElement;
    window.addEventListener('keydown', this.onKeyDown, { passive: false });
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
    window.addEventListener('resize', this.onResize);
    dom.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
    dom.addEventListener('wheel', this.onWheel, { passive: true });
  }

  public dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    if (this.net) {
      this.net.destroy();
      this.net = null;
    }
    const dom = this.renderer.domElement;
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
    window.removeEventListener('resize', this.onResize);
    dom.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    dom.removeEventListener('wheel', this.onWheel);
    this.clearCars();
    this.trackScene?.dispose();
    this.effects.dispose();
    this.sky.dispose();
    this.textures.dispose();
    this.audio.dispose();
    this.renderer.dispose();
    if (dom.parentElement === this.container) {
      this.container.removeChild(dom);
    }
  }
}
