import Peer from 'peerjs';
import type { DataConnection } from 'peerjs';
import type {
  CarArchetype,
  GamePhase,
  GameSettings,
  RaceMode,
  TimeOfDay,
} from './types';

/**
 * APEX GT ONLINE — WebRTC multiplayer transport (PeerJS).
 *
 * Architecture: HOST-AUTHORITATIVE.
 *  - The host runs the full 120 Hz simulation for every car (humans + AI).
 *  - Guests stream their input at ~30 Hz and receive 15 Hz world snapshots.
 *  - Guests interpolate snapshots with a 120 ms delay buffer.
 *  - Crash impulses are broadcast so every client runs the same deterministic
 *    soft-body deformation locally (zero per-frame mesh traffic).
 */

export interface NetPlayerInfo {
  connId: string; // '' for the host
  name: string;
  carId: string;
  paintId: string;
  isHost: boolean;
  isYou: boolean;
}

export interface NetCarInfo {
  id: string;
  carId: string;
  name: string;
  color: string;
  archetype: CarArchetype;
  paintHex: string;
  accentHex: string;
  number: string;
  isHuman: boolean;
}

/** Compact per-car snapshot — everything a client needs to render + drive the HUD. */
export interface NetCarSnap {
  id: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
  vx: number;
  vz: number;
  gear: number;
  rpm: number;
  steer: number;
  brake: number;
  throttle: number;
  pitch: number;
  roll: number;
  heave: number;
  spin: [number, number, number, number];
  comp: [number, number, number, number];
  brkT: [number, number, number, number];
  skidBits: number; // 4 bits: FL FR RL RR isSkidding
  dmg: [number, number, number, number, number, number, number, number, number, number, number];
  //   front, rear, left, right, engine, aero, wingDetached, tyreFL, tyreFR, tyreRL, tyreRR
  fuel: number;
  lap: number;
  prog: number;
  curLap: number;
  lastLap: number; // -1 = none
  bestLap: number; // -1 = none
  penalty: number;
  flags: number; // bit0 finished, bit1 wrongWay, bit2 offTrack, bit3 dirtyAir, bit4 draft
}

export interface NetStanding {
  id: string;
  name: string;
  color: string;
  pos: number;
  lap: number;
  finished: boolean;
  gap: number;
  bestLap: number;
  totalTime: number;
  prog: number;
  x: number;
  z: number;
  heading: number;
  isHuman: boolean;
}

export type GuestMsg =
  | { t: 'join'; name: string; carId: string; paintId: string; upgrades?: number[] }
  | { t: 'car'; carId: string; paintId: string; upgrades?: number[] }
  | {
      t: 'input';
      throttle: number;
      brake: number;
      steer: number;
      handbrake: number;
      shiftUp: boolean;
      shiftDown: boolean;
      isAnalogSteer: boolean;
    }
  | { t: 'ping'; sentMs: number }
  | { t: 'bye' };

export type HostMsg =
  | {
      t: 'welcome';
      youId: string;
      hostName: string;
      players: NetPlayerInfo[];
      settings: GameSettings;
      trackId: string;
      timeOfDay: TimeOfDay;
      inRace: boolean;
    }
  | { t: 'players'; players: NetPlayerInfo[] }
  | { t: 'settings'; settings: GameSettings; trackId: string; timeOfDay: TimeOfDay }
  | { t: 'raceStart'; cars: NetCarInfo[]; mode: RaceMode; laps: number }
  | {
      t: 'snap';
      time: number;
      phase: GamePhase;
      lights: number;
      go: boolean;
      raceElapsed: number;
      cars: NetCarSnap[];
      standings: NetStanding[];
      banner: { text: string; sub?: string; tone: 'neutral' | 'good' | 'warn' | 'gold' } | null;
    }
  | {
      t: 'impact';
      carId: string;
      lx: number;
      ly: number;
      lz: number;
      intensity: number;
      wing: boolean;
      puncture: boolean;
    }
  | { t: 'event'; kind: 'jumpstart' | 'outoffuel' | 'busy' | 'hostclosing'; text?: string }
  | { t: 'pong'; sentMs: number }
  | {
      t: 'finish';
      pos: number;
      rewards: { credits: number; xp: number; points: number; fastestLap: boolean; insaneBonus: number };
    }
  | { t: 'toMenu' };

export const SNAP_FLAG = {
  finished: 1,
  wrongWay: 2,
  offTrack: 4,
  dirtyAir: 8,
  draft: 16,
};

const ROOM_PREFIX = 'apexgt7-';
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export function makeRoomCode(): string {
  let code = '';
  for (let i = 0; i < 5; i++) code += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  return code;
}

export interface NetEvents {
  onMessage: (connId: string, msg: GuestMsg | HostMsg) => void;
  onPeerJoined: (connId: string) => void;
  onPeerLeft: (connId: string) => void;
  onOpen: (peerId: string) => void;
  onFatal: (reason: string) => void;
}

/**
 * Owns the PeerJS peer + all data connections for one side of the session.
 * The engine drives everything through send/broadcast and the NetEvents callbacks.
 */
export class NetSession {
  readonly role: 'host' | 'guest';
  private peer: Peer | null = null;
  private conns = new Map<string, DataConnection>();
  private events: NetEvents;
  private destroyed = false;
  public roomCode = '';
  public selfId = '';

  constructor(role: 'host' | 'guest', events: NetEvents) {
    this.role = role;
    this.events = events;
  }

  /** Host: open a peer with a human-friendly room code. */
  public hostRoom(code: string): void {
    this.roomCode = code;
    const peer = new Peer(ROOM_PREFIX + code);
    this.wirePeer(peer);
    peer.on('connection', (conn) => this.wireConn(conn));
  }

  /** Guest: open an anonymous peer and connect to the room code. */
  public joinRoom(code: string): void {
    this.roomCode = code;
    const peer = new Peer();
    this.wirePeer(peer);
    peer.on('open', () => {
      if (this.destroyed) return;
      const conn = peer.connect(ROOM_PREFIX + code, { reliable: true });
      this.wireConn(conn);
    });
  }

  private wirePeer(peer: Peer): void {
    this.peer = peer;
    peer.on('open', (id) => {
      this.selfId = id;
      this.events.onOpen(id);
    });
    peer.on('disconnected', () => {
      if (!this.destroyed) {
        try {
          peer.reconnect();
        } catch {
          /* reconnect best-effort */
        }
      }
    });
    peer.on('error', (err: Error & { type?: string }) => {
      const type = err?.type ?? 'unknown';
      if (type === 'peer-unavailable') {
        this.events.onFatal('ROOM NOT FOUND — CHECK THE CODE');
      } else if (type === 'unavailable-id') {
        this.events.onFatal('ROOM CODE CLASH — TRY AGAIN');
      } else if (type === 'network' || type === 'server-error' || type === 'socket-error' || type === 'socket-closed') {
        this.events.onFatal('CANNOT REACH MATCHMAKING SERVER — CHECK YOUR CONNECTION');
      } else if (type !== 'disconnected') {
        this.events.onFatal('NETWORK ERROR: ' + type.toUpperCase());
      }
    });
  }

  private wireConn(conn: DataConnection): void {
    conn.on('open', () => {
      if (this.destroyed) {
        conn.close();
        return;
      }
      if (this.role === 'host') {
        this.conns.set(conn.connectionId, conn);
        this.events.onPeerJoined(conn.connectionId);
      } else {
        // guest keeps the single connection to the host
        this.conns.set('host', conn);
        this.events.onPeerJoined('host');
      }
    });
    conn.on('data', (data) => {
      this.events.onMessage(this.role === 'host' ? conn.connectionId : 'host', data as GuestMsg | HostMsg);
    });
    const drop = () => {
      const key = this.role === 'host' ? conn.connectionId : 'host';
      if (this.conns.delete(key)) this.events.onPeerLeft(key);
    };
    conn.on('close', drop);
    conn.on('error', drop);
  }

  public send(connId: string, msg: GuestMsg | HostMsg): void {
    const conn = this.conns.get(connId);
    if (conn && conn.open) {
      try {
        conn.send(msg);
      } catch {
        /* drop on transient transport errors */
      }
    }
  }

  public broadcast(msg: GuestMsg | HostMsg): void {
    for (const conn of this.conns.values()) {
      if (conn.open) {
        try {
          conn.send(msg);
        } catch {
          /* ignore */
        }
      }
    }
  }

  public peerIds(): string[] {
    return [...this.conns.keys()];
  }

  public destroy(): void {
    this.destroyed = true;
    for (const conn of this.conns.values()) {
      try {
        conn.close();
      } catch {
        /* ignore */
      }
    }
    this.conns.clear();
    if (this.peer) {
      try {
        this.peer.destroy();
      } catch {
        /* ignore */
      }
      this.peer = null;
    }
  }
}

/** Guest-side snapshot interpolation buffer (render 120 ms in the past). */
export class SnapBuffer {
  private buffer: Array<{ t: number; cars: NetCarSnap[]; standings: NetStanding[]; phase: GamePhase; lights: number; go: boolean; raceElapsed: number; banner: { text: string; sub?: string; tone: 'neutral' | 'good' | 'warn' | 'gold' } | null }> = [];

  public push(entry: { t: number; cars: NetCarSnap[]; standings: NetStanding[]; phase: GamePhase; lights: number; go: boolean; raceElapsed: number; banner: { text: string; sub?: string; tone: 'neutral' | 'good' | 'warn' | 'gold' } | null }): void {
    this.buffer.push(entry);
    if (this.buffer.length > 40) this.buffer.splice(0, this.buffer.length - 40);
  }

  public clear(): void {
    this.buffer = [];
  }

  /** Sample the world at time `t`, blending the two bracketing snapshots. */
  public sample(t: number): {
    cars: Map<string, NetCarSnap>;
    standings: NetStanding[];
    phase: GamePhase;
    lights: number;
    go: boolean;
    raceElapsed: number;
    banner: { text: string; sub?: string; tone: 'neutral' | 'good' | 'warn' | 'gold' } | null;
  } | null {
    const buf = this.buffer;
    if (buf.length === 0) return null;
    const last = buf[buf.length - 1];
    if (t >= last.t) {
      return { cars: toMap(last.cars), standings: last.standings, phase: last.phase, lights: last.lights, go: last.go, raceElapsed: last.raceElapsed, banner: last.banner };
    }
    let a = buf[0];
    let b = last;
    for (let i = 0; i < buf.length - 1; i++) {
      if (buf[i].t <= t && buf[i + 1].t >= t) {
        a = buf[i];
        b = buf[i + 1];
        break;
      }
    }
    const span = b.t - a.t;
    const f = span > 1e-6 ? (t - a.t) / span : 1;
    const aMap = toMap(a.cars);
    const bMap = toMap(b.cars);
    const out = new Map<string, NetCarSnap>();
    for (const [id, sa] of aMap) {
      const sb = bMap.get(id);
      out.set(id, sb ? lerpSnap(sa, sb, f) : sa);
    }
    for (const [id, sb] of bMap) {
      if (!out.has(id)) out.set(id, sb);
    }
    return { cars: out, standings: b.standings, phase: b.phase, lights: b.lights, go: b.go, raceElapsed: b.raceElapsed, banner: b.banner };
  }
}

function toMap(cars: NetCarSnap[]): Map<string, NetCarSnap> {
  const m = new Map<string, NetCarSnap>();
  for (const c of cars) m.set(c.id, c);
  return m;
}

function lerpAngle(a: number, b: number, f: number): number {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * f;
}

function lerpSnap(a: NetCarSnap, b: NetCarSnap, f: number): NetCarSnap {
  return {
    id: a.id,
    x: a.x + (b.x - a.x) * f,
    y: a.y + (b.y - a.y) * f,
    z: a.z + (b.z - a.z) * f,
    yaw: lerpAngle(a.yaw, b.yaw, f),
    vx: b.vx,
    vz: b.vz,
    gear: b.gear,
    rpm: a.rpm + (b.rpm - a.rpm) * f,
    steer: a.steer + (b.steer - a.steer) * f,
    brake: b.brake,
    throttle: b.throttle,
    pitch: a.pitch + (b.pitch - a.pitch) * f,
    roll: a.roll + (b.roll - a.roll) * f,
    heave: a.heave + (b.heave - a.heave) * f,
    spin: [
      lerpAngle(a.spin[0], b.spin[0], f),
      lerpAngle(a.spin[1], b.spin[1], f),
      lerpAngle(a.spin[2], b.spin[2], f),
      lerpAngle(a.spin[3], b.spin[3], f),
    ],
    comp: b.comp,
    brkT: b.brkT,
    skidBits: b.skidBits,
    dmg: b.dmg,
    fuel: b.fuel,
    lap: b.lap,
    prog: b.prog,
    curLap: b.curLap,
    lastLap: b.lastLap,
    bestLap: b.bestLap,
    penalty: b.penalty,
    flags: b.flags,
  };
}
