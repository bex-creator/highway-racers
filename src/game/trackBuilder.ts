import * as THREE from 'three';
import type { TextureLibrary } from './textures';
import type {
  RacingLineMode,
  SurfaceType,
  TimePreset,
  TrackData,
  TrackDef,
  TrackProjection,
  TrackSample,
} from './types';

const SAMPLE_COUNT = 640;
const KERB_WIDTH = 1.65;
const WORLD_UP = new THREE.Vector3(0, 1, 0);

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function wrapIndex(i: number, n: number): number {
  return ((i % n) + n) % n;
}

function wrapS(s: number, len: number): number {
  return ((s % len) + len) % len;
}

/**
 * Computes pure track geometry, racing line, optimal speeds, and fast spatial queries.
 * Single source of truth shared between physics, AI, rendering, and HUD minimap.
 */
export function buildTrackData(def: TrackDef): TrackData {
  const scaledPts = def.controlPoints.map(
    (p) => new THREE.Vector3(p.x * def.scale, p.y, p.z * def.scale)
  );
  const curve = new THREE.CatmullRomCurve3(scaledPts, true, 'centripetal', 0.5);
  const totalLength = curve.getLength();

  // Map control point properties (bank, width, gravel) onto uniform u in [0, 1)
  const cpCount = def.controlPoints.length;
  const cpBanks = def.controlPoints.map((p) => p.bank ?? 0);
  const cpWidths = def.controlPoints.map((p) => p.width ?? def.baseWidth);
  const cpGravelL = def.controlPoints.map((p) => (p.gravelL ? 1 : 0));
  const cpGravelR = def.controlPoints.map((p) => (p.gravelR ? 1 : 0));

  const interpProp = (arr: number[], u: number): number => {
    const f = u * cpCount;
    const i0 = wrapIndex(Math.floor(f), cpCount);
    const i1 = wrapIndex(i0 + 1, cpCount);
    const t = f - Math.floor(f);
    // Smoothstep interpolation avoids abrupt banking pops
    const st = t * t * (3 - 2 * t);
    return arr[i0] + (arr[i1] - arr[i0]) * st;
  };

  // Sample positions evenly by arc length
  const rawPositions = curve.getSpacedPoints(SAMPLE_COUNT);
  rawPositions.pop(); // closed curve duplicate

  // Shift so index 0 sits nicely mid-main-straight (slightly past control point 0->1 midpoint)
  // Actually let's locate the longest straight segment around index ~45..80 (x ≈ 0, z ≈ 0, heading +Z)
  let startShift = 0;
  let bestScore = -Infinity;
  for (let i = 0; i < SAMPLE_COUNT; i++) {
    const p = rawPositions[i];
    const pNext = rawPositions[wrapIndex(i + 1, SAMPLE_COUNT)];
    const dz = pNext.z - p.z;
    const dx = pNext.x - p.x;
    const headingZ = dz / (Math.hypot(dx, dz) + 1e-6);
    if (headingZ > 0.96 && Math.abs(p.x) < 25) {
      // Prefer z near -40 so the player has a thrilling 450m+ launch straight to Turn 1!
      const score = -Math.abs(p.z + 40);
      if (score > bestScore) {
        bestScore = score;
        startShift = i;
      }
    }
  }

  const samples: TrackSample[] = [];
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  let elevationGain = 0;

  for (let i = 0; i < SAMPLE_COUNT; i++) {
    const srcIdx = wrapIndex(i + startShift, SAMPLE_COUNT);
    const u = srcIdx / SAMPLE_COUNT;
    const pos = rawPositions[srcIdx].clone();
    const prev = rawPositions[wrapIndex(srcIdx - 1, SAMPLE_COUNT)];
    const next = rawPositions[wrapIndex(srcIdx + 1, SAMPLE_COUNT)];

    const tangent = new THREE.Vector3().subVectors(next, prev).normalize();
    const flatRight = new THREE.Vector3().crossVectors(tangent, WORLD_UP).normalize();
    const bank = interpProp(cpBanks, u);
    const qBank = new THREE.Quaternion().setFromAxisAngle(tangent, bank);
    const right = flatRight.clone().applyQuaternion(qBank).normalize();
    const up = new THREE.Vector3().crossVectors(right, tangent).normalize();
    if (up.y < 0) up.negate();

    const width = interpProp(cpWidths, u);
    const gL = interpProp(cpGravelL, u) > 0.42;
    const gR = interpProp(cpGravelR, u) > 0.42;

    minX = Math.min(minX, pos.x);
    maxX = Math.max(maxX, pos.x);
    minZ = Math.min(minZ, pos.z);
    maxZ = Math.max(maxZ, pos.z);
    if (i > 0) {
      const dy = pos.y - samples[i - 1].pos.y;
      if (dy > 0) elevationGain += dy;
    }

    samples.push({
      index: i,
      s: (i / SAMPLE_COUNT) * totalLength,
      pos,
      tangent,
      right,
      up,
      curvature: 0,
      width,
      bank,
      hasCurbL: false,
      hasCurbR: false,
      gravelL: gL,
      gravelR: gR,
      racingOffset: 0,
      optimalSpeed: 95,
      brakeIntensity: 0,
      suggestedGearRatio: 1,
    });
  }

  const ds = totalLength / SAMPLE_COUNT;

  // Compute signed curvature (+ = turning RIGHT, - = turning LEFT)
  const rawCurv = new Float32Array(SAMPLE_COUNT);
  for (let i = 0; i < SAMPLE_COUNT; i++) {
    const prev = samples[wrapIndex(i - 2, SAMPLE_COUNT)];
    const next = samples[wrapIndex(i + 2, SAMPLE_COUNT)];
    const dt = new THREE.Vector3().subVectors(next.tangent, prev.tangent);
    dt.y = 0;
    rawCurv[i] = dt.dot(samples[i].right) / (4 * ds);
  }

  // Wide Gaussian smoothing on curvature for silky, authentic GP apex transitions
  for (let i = 0; i < SAMPLE_COUNT; i++) {
    let sum = 0;
    let wSum = 0;
    for (let k = -7; k <= 7; k++) {
      const w = Math.exp(-(k * k) / 18);
      sum += rawCurv[wrapIndex(i + k, SAMPLE_COUNT)] * w;
      wSum += w;
    }
    samples[i].curvature = sum / wSum;
  }

  // Place FIA rumble kerbs crisply on corner apexes and corner exits (~35-45% of circuit)
  for (let i = 0; i < SAMPLE_COUNT; i++) {
    const c = samples[i].curvature;
    const cPrev = samples[wrapIndex(i - 10, SAMPLE_COUNT)].curvature;
    const cNext = samples[wrapIndex(i + 7, SAMPLE_COUNT)].curvature;
    // Turning right (c > 0): inside is RIGHT, exit is LEFT
    if (c > 0.0048 || cNext > 0.0068) samples[i].hasCurbR = true;
    if (cPrev > 0.0074 && c < 0.0055) samples[i].hasCurbL = true;
    // Turning left (c < 0): inside is LEFT, exit is RIGHT
    if (c < -0.0048 || cNext < -0.0068) samples[i].hasCurbL = true;
    if (cPrev < -0.0074 && c > -0.0055) samples[i].hasCurbR = true;
  }

  // Compute smooth racing line offset (hug inside of corners, drift outside on entry/exit)
  const rawOffset = new Float32Array(SAMPLE_COUNT);
  for (let i = 0; i < SAMPLE_COUNT; i++) {
    const c = samples[i].curvature;
    const cAhead = samples[wrapIndex(i + 18, SAMPLE_COUNT)].curvature;
    const cBehind = samples[wrapIndex(i - 16, SAMPLE_COUNT)].curvature;
    const hw = samples[i].width * 0.5 - 2.1;
    // Hug apex toward sign of curvature; swing slightly opposite beforehand/afterward
    let target = Math.tanh(c * 240) * hw;
    if (Math.abs(c) < 0.0028) {
      target -= Math.tanh((cAhead + cBehind * 0.7) * 140) * hw * 0.58;
    }
    rawOffset[i] = THREE.MathUtils.clamp(target, -hw, hw);
  }
  for (let pass = 0; pass < 4; pass++) {
    const copy = rawOffset.slice();
    for (let i = 0; i < SAMPLE_COUNT; i++) {
      rawOffset[i] =
        copy[wrapIndex(i - 3, SAMPLE_COUNT)] * 0.12 +
        copy[wrapIndex(i - 1, SAMPLE_COUNT)] * 0.24 +
        copy[i] * 0.28 +
        copy[wrapIndex(i + 1, SAMPLE_COUNT)] * 0.24 +
        copy[wrapIndex(i + 3, SAMPLE_COUNT)] * 0.12;
    }
  }
  for (let i = 0; i < SAMPLE_COUNT; i++) {
    samples[i].racingOffset = rawOffset[i];
  }

  // Optimal cornering speed profile (physics forward/backward pass)
  const maxStraightSpeed = 98; // m/s (~352 km/h)
  const maxLatAccel = 12.6; // ~1.28g reference GT3 cornering with combined-slip margin
  const maxBrakeDecel = 11.2; // ~1.14g reference braking margin
  const maxDriveAccel = 9.0;

  for (let i = 0; i < SAMPLE_COUNT; i++) {
    // Use racing line slightly wider effective radius
    const absC = Math.max(0.0001, Math.abs(samples[i].curvature) * 0.86);
    const bankBonus =
      Math.sign(samples[i].curvature) === -Math.sign(samples[i].bank)
        ? Math.abs(samples[i].bank) * 9.81 * 0.75
        : 0;
    const vCorner = Math.sqrt((maxLatAccel + bankBonus) / absC);
    samples[i].optimalSpeed = Math.min(maxStraightSpeed, Math.max(20, vCorner));
  }

  // Two full passes backward (braking zones) & forward (acceleration limits) for wrap-around closure
  for (let pass = 0; pass < 2; pass++) {
    for (let i = SAMPLE_COUNT - 1; i >= 0; i--) {
      const next = samples[wrapIndex(i + 1, SAMPLE_COUNT)];
      const slope = (next.pos.y - samples[i].pos.y) / ds;
      const effBrake = Math.max(8, maxBrakeDecel + slope * 9.81);
      const maxEntry = Math.sqrt(next.optimalSpeed * next.optimalSpeed + 2 * effBrake * ds);
      if (maxEntry < samples[i].optimalSpeed) {
        samples[i].optimalSpeed = maxEntry;
      }
    }
    for (let i = 0; i < SAMPLE_COUNT; i++) {
      const prev = samples[wrapIndex(i - 1, SAMPLE_COUNT)];
      const maxExit = Math.sqrt(prev.optimalSpeed * prev.optimalSpeed + 2 * maxDriveAccel * ds);
      if (maxExit < samples[i].optimalSpeed) {
        samples[i].optimalSpeed = maxExit;
      }
    }
  }

  // Derive smooth braking intensity (0..1) where speed is actively dropping
  for (let i = 0; i < SAMPLE_COUNT; i++) {
    const next = samples[wrapIndex(i + 2, SAMPLE_COUNT)];
    const v0 = samples[i].optimalSpeed;
    const v1 = next.optimalSpeed;
    const decel = (v0 * v0 - v1 * v1) / (4 * ds);
    samples[i].brakeIntensity = THREE.MathUtils.clamp((decel - 1.2) / 10.5, 0, 1);
  }
  // Soften transitions for graceful racing-line color blending
  const rawBrake = samples.map((s) => s.brakeIntensity);
  for (let i = 0; i < SAMPLE_COUNT; i++) {
    samples[i].brakeIntensity =
      rawBrake[wrapIndex(i - 2, SAMPLE_COUNT)] * 0.12 +
      rawBrake[wrapIndex(i - 1, SAMPLE_COUNT)] * 0.22 +
      rawBrake[i] * 0.32 +
      rawBrake[wrapIndex(i + 1, SAMPLE_COUNT)] * 0.22 +
      rawBrake[wrapIndex(i + 2, SAMPLE_COUNT)] * 0.12;
  }

  // Normalized 2D minimap points (padded neatly inside [0.08..0.92])
  // Flip X so map feels intuitive (straight heading UP, turning right goes right on screen)
  const span = Math.max(maxX - minX, maxZ - minZ, 1);
  const cx = (minX + maxX) * 0.5;
  const cz = (minZ + maxZ) * 0.5;
  const minimapPoints: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < SAMPLE_COUNT; i += 4) {
    const p = samples[i].pos;
    minimapPoints.push({
      x: 0.5 - ((p.x - cx) / span) * 0.82,
      y: 0.5 - ((p.z - cz) / span) * 0.82,
    });
  }

  // Spatial projection helper (O(1) with hint, automatic global fallback)
  const project = (x: number, z: number, hintIndex?: number): TrackProjection => {
    let bestIdx = 0;
    let bestD2 = Infinity;

    const searchRange = (start: number, count: number) => {
      for (let k = 0; k < count; k++) {
        const idx = wrapIndex(start + k, SAMPLE_COUNT);
        const p = samples[idx].pos;
        const dx = x - p.x;
        const dz = z - p.z;
        const d2 = dx * dx + dz * dz;
        if (d2 < bestD2) {
          bestD2 = d2;
          bestIdx = idx;
        }
      }
    };

    if (hintIndex !== undefined && hintIndex >= 0 && hintIndex < SAMPLE_COUNT) {
      searchRange(hintIndex - 14, 29);
      if (bestD2 > 55 * 55) {
        searchRange(0, SAMPLE_COUNT);
      }
    } else {
      searchRange(0, SAMPLE_COUNT);
    }

    const sCurr = samples[bestIdx];
    const sPrev = samples[wrapIndex(bestIdx - 1, SAMPLE_COUNT)];
    const sNext = samples[wrapIndex(bestIdx + 1, SAMPLE_COUNT)];

    // Check which adjacent segment [prev, curr] or [curr, next] contains the projection
    const toPtX = x - sCurr.pos.x;
    const toPtZ = z - sCurr.pos.z;
    const fwdX = sNext.pos.x - sCurr.pos.x;
    const fwdZ = sNext.pos.z - sCurr.pos.z;
    const fwdLenSq = fwdX * fwdX + fwdZ * fwdZ + 1e-6;
    let tNext = (toPtX * fwdX + toPtZ * fwdZ) / fwdLenSq;

    let a = sCurr;
    let b = sNext;
    let t = tNext;
    if (tNext < 0) {
      const pX = sCurr.pos.x - sPrev.pos.x;
      const pZ = sCurr.pos.z - sPrev.pos.z;
      const pLenSq = pX * pX + pZ * pZ + 1e-6;
      const tPrev = ((x - sPrev.pos.x) * pX + (z - sPrev.pos.z) * pZ) / pLenSq;
      a = sPrev;
      b = sCurr;
      t = tPrev;
    }
    t = THREE.MathUtils.clamp(t, 0, 1);

    const cxP = a.pos.x + (b.pos.x - a.pos.x) * t;
    const cyP = a.pos.y + (b.pos.y - a.pos.y) * t;
    const czP = a.pos.z + (b.pos.z - a.pos.z) * t;

    const right = new THREE.Vector3().lerpVectors(a.right, b.right, t).normalize();
    const tangent = new THREE.Vector3().lerpVectors(a.tangent, b.tangent, t).normalize();
    const normal = new THREE.Vector3().lerpVectors(a.up, b.up, t).normalize();

    const relX = x - cxP;
    const relZ = z - czP;
    // Project onto horizontal right vector
    const flatRightLen = Math.hypot(right.x, right.z) + 1e-6;
    const lateral = (relX * right.x + relZ * right.z) / flatRightLen;

    const height = cyP + right.y * (lateral / flatRightLen);
    const width = a.width + (b.width - a.width) * t;
    const hw = width * 0.5;

    let surface: SurfaceType = 'asphalt';
    const absLat = Math.abs(lateral);
    if (absLat > hw) {
      const isRight = lateral > 0;
      const hasCurb = isRight ? (t < 0.5 ? a.hasCurbR : b.hasCurbR) : (t < 0.5 ? a.hasCurbL : b.hasCurbL);
      if (hasCurb && absLat <= hw + KERB_WIDTH) {
        surface = 'kerb';
      } else {
        const hasGravel = isRight
          ? (t < 0.5 ? a.gravelR : b.gravelR)
          : (t < 0.5 ? a.gravelL : b.gravelL);
        surface = hasGravel ? 'gravel' : 'grass';
      }
    }

    const s = wrapS(a.s + ds * t, totalLength);
    return {
      s,
      lateral,
      height,
      normal,
      right,
      tangent,
      width,
      sampleIndex: a.index,
      t,
      surface,
      curvature: a.curvature + (b.curvature - a.curvature) * t,
      optimalSpeed: a.optimalSpeed + (b.optimalSpeed - a.optimalSpeed) * t,
      brakeIntensity: a.brakeIntensity + (b.brakeIntensity - a.brakeIntensity) * t,
      racingOffset: a.racingOffset + (b.racingOffset - a.racingOffset) * t,
      distSq: relX * relX + relZ * relZ,
    };
  };

  const sampleAtS = (s: number, outPos?: THREE.Vector3): TrackSample => {
    const ws = wrapS(s, totalLength);
    const f = (ws / totalLength) * SAMPLE_COUNT;
    const i0 = wrapIndex(Math.floor(f), SAMPLE_COUNT);
    const i1 = wrapIndex(i0 + 1, SAMPLE_COUNT);
    const t = f - Math.floor(f);
    if (outPos) {
      outPos.lerpVectors(samples[i0].pos, samples[i1].pos, t);
    }
    return t < 0.5 ? samples[i0] : samples[i1];
  };

  return {
    def,
    samples,
    totalLength,
    elevationGain,
    minX,
    maxX,
    minZ,
    maxZ,
    minimapPoints,
    project,
    sampleAtS,
  };
}

export interface TrackSceneHandle {
  group: THREE.Group;
  setStartLights: (litCount: number, isGo: boolean) => void;
  setRacingLineMode: (mode: RacingLineMode) => void;
  update: (time: number, preset: TimePreset) => void;
  dispose: () => void;
}

/**
 * Helper to create a continuous banked ribbon BufferGeometry along track samples.
 * Uses (L0, R0, L1) and (R0, R1, L1) winding so normals strictly point +UP.
 */
function buildRibbonGeometry(
  samples: TrackSample[],
  totalLength: number,
  leftFn: (s: TrackSample) => { offset: number; yLift: number },
  rightFn: (s: TrackSample) => { offset: number; yLift: number },
  vRepeatMeters: number,
  closed = true
): THREE.BufferGeometry {
  const n = samples.length;
  const segCount = closed ? n : n - 1;
  const positions = new Float32Array((segCount + 1) * 2 * 3);
  const normals = new Float32Array((segCount + 1) * 2 * 3);
  const uvs = new Float32Array((segCount + 1) * 2 * 2);
  const indices: number[] = [];

  for (let i = 0; i <= segCount; i++) {
    const s = samples[i % n];
    const dist = i === n ? totalLength : s.s;
    const L = leftFn(s);
    const R = rightFn(s);
    const vi = i * 2;

    positions[vi * 3] = s.pos.x + s.right.x * L.offset + s.up.x * L.yLift;
    positions[vi * 3 + 1] = s.pos.y + s.right.y * L.offset + s.up.y * L.yLift;
    positions[vi * 3 + 2] = s.pos.z + s.right.z * L.offset + s.up.z * L.yLift;

    positions[(vi + 1) * 3] = s.pos.x + s.right.x * R.offset + s.up.x * R.yLift;
    positions[(vi + 1) * 3 + 1] = s.pos.y + s.right.y * R.offset + s.up.y * R.yLift;
    positions[(vi + 1) * 3 + 2] = s.pos.z + s.right.z * R.offset + s.up.z * R.yLift;

    normals[vi * 3] = s.up.x;
    normals[vi * 3 + 1] = s.up.y;
    normals[vi * 3 + 2] = s.up.z;
    normals[(vi + 1) * 3] = s.up.x;
    normals[(vi + 1) * 3 + 1] = s.up.y;
    normals[(vi + 1) * 3 + 2] = s.up.z;

    const v = dist / vRepeatMeters;
    uvs[vi * 2] = 0;
    uvs[vi * 2 + 1] = v;
    uvs[(vi + 1) * 2] = 1;
    uvs[(vi + 1) * 2 + 1] = v;

    if (i < segCount) {
      const l0 = vi;
      const r0 = vi + 1;
      const l1 = vi + 2;
      const r1 = vi + 3;
      indices.push(l0, r0, l1, r0, r1, l1);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

const WATER_VERT = /* glsl */ `
  varying vec3 vWorldPos;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const WATER_FRAG = /* glsl */ `
  uniform float uTime;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uDeepColor;
  uniform vec3 uShallowColor;
  uniform vec3 uFogColor;
  uniform float uFogDensity;
  varying vec3 vWorldPos;

  void main() {
    vec2 p = vWorldPos.xz * 0.045;
    float w1 = sin(p.x * 1.4 + uTime * 1.1) * cos(p.y * 1.1 - uTime * 0.7);
    float w2 = sin(p.x * 3.1 - uTime * 1.6 + p.y * 2.2) * 0.45;
    float w3 = cos(p.y * 5.2 + uTime * 2.1 - p.x * 1.7) * 0.2;
    vec3 n = normalize(vec3((w1 + w2) * 0.09, 1.0, (w2 - w3) * 0.09));

    vec3 viewDir = normalize(cameraPosition - vWorldPos);
    float fresnel = pow(1.0 - max(dot(viewDir, n), 0.0), 3.6);
    vec3 base = mix(uDeepColor, uShallowColor, 0.35 + fresnel * 0.65);

    vec3 halfVec = normalize(normalize(uSunDir) + viewDir);
    float spec = pow(max(dot(n, halfVec), 0.0), 160.0) * 3.5;
    float specWide = pow(max(dot(n, halfVec), 0.0), 18.0) * 0.45;
    vec3 col = base + uSunColor * (spec + specWide);

    float dist = length(cameraPosition - vWorldPos);
    float fogFactor = 1.0 - exp(-pow(dist * uFogDensity, 2.0));
    col = mix(col, uFogColor, clamp(fogFactor, 0.0, 1.0));

    gl_FragColor = vec4(col, 0.96);
  }
`;

/**
 * Builds the complete 3D visual circuit and surrounding environment.
 */
export function buildTrackScene(
  data: TrackData,
  textures: TextureLibrary
): TrackSceneHandle {
  const { def, samples, totalLength } = data;
  const n = samples.length;
  const group = new THREE.Group();
  const disposables: Array<{ dispose: () => void }> = [];
  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    disposables.push(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    disposables.push(m);
    return m;
  };

  // --- 1. MAIN ASPHALT RIBBON ---
  const asphaltGeo = trackGeo(
    buildRibbonGeometry(
      samples,
      totalLength,
      (s) => ({ offset: -s.width * 0.5, yLift: 0 }),
      (s) => ({ offset: s.width * 0.5, yLift: 0 }),
      14
    )
  );
  const asphaltMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: textures.asphaltMap,
      bumpMap: textures.asphaltBump,
      bumpScale: 0.035,
      roughnessMap: textures.asphaltRough,
      roughness: 0.92,
      metalness: 0.04,
    })
  );
  const asphaltMesh = new THREE.Mesh(asphaltGeo, asphaltMat);
  asphaltMesh.receiveShadow = true;
  group.add(asphaltMesh);

  // --- 2. GRASS RUNOFF SHOULDERS ---
  const grassTint =
    def.theme === 'coastal'
      ? '#959960'
      : def.theme === 'fuji'
        ? '#6d8a55'
        : def.theme === 'desert'
          ? '#a5935f'
          : '#65854b';
  const grassMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: textures.grassMap,
      bumpMap: textures.grassBump,
      bumpScale: 0.06,
      color: grassTint,
      roughness: 0.95,
      metalness: 0.0,
    })
  );
  const shoulderOut = def.shoulderWidth + 1.5;
  const shoulderLGeo = trackGeo(
    buildRibbonGeometry(
      samples,
      totalLength,
      (s) => ({ offset: -(s.width * 0.5 + shoulderOut), yLift: -0.04 }),
      (s) => ({ offset: -s.width * 0.5 + 0.08, yLift: -0.02 }),
      14
    )
  );
  const shoulderRGeo = trackGeo(
    buildRibbonGeometry(
      samples,
      totalLength,
      (s) => ({ offset: s.width * 0.5 - 0.08, yLift: -0.02 }),
      (s) => ({ offset: s.width * 0.5 + shoulderOut, yLift: -0.04 }),
      14
    )
  );
  const sLMesh = new THREE.Mesh(shoulderLGeo, grassMat);
  const sRMesh = new THREE.Mesh(shoulderRGeo, grassMat);
  sLMesh.receiveShadow = true;
  sRMesh.receiveShadow = true;
  group.add(sLMesh, sRMesh);

  // --- 3. GRAVEL TRAPS (outside corners) ---
  const gravelMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: textures.gravelMap,
      bumpMap: textures.gravelBump,
      bumpScale: 0.1,
      roughness: 0.98,
      metalness: 0.0,
    })
  );
  const addSegmentedStrip = (
    pred: (s: TrackSample) => boolean,
    innerOff: (s: TrackSample) => number,
    outerOff: (s: TrackSample) => number,
    yIn: number,
    yOut: number,
    mat: THREE.Material,
    vRepeat: number
  ) => {
    const posArr: number[] = [];
    const normArr: number[] = [];
    const uvArr: number[] = [];
    const idxArr: number[] = [];
    let vBase = 0;

    for (let i = 0; i < n; i++) {
      const a = samples[i];
      if (!pred(a)) continue;
      const b = samples[(i + 1) % n];
      const aIn = innerOff(a);
      const aOut = outerOff(a);
      const bIn = innerOff(b);
      const bOut = outerOff(b);

      // Ensure left is smaller lateral offset than right for consistent +UP winding
      const aL = Math.min(aIn, aOut);
      const aR = Math.max(aIn, aOut);
      const bL = Math.min(bIn, bOut);
      const bR = Math.max(bIn, bOut);
      const yaL = aIn < aOut ? yIn : yOut;
      const yaR = aIn < aOut ? yOut : yIn;
      const ybL = bIn < bOut ? yIn : yOut;
      const ybR = bIn < bOut ? yOut : yIn;

      const pushV = (s: TrackSample, off: number, yL: number, u: number, v: number) => {
        posArr.push(
          s.pos.x + s.right.x * off + s.up.x * yL,
          s.pos.y + s.right.y * off + s.up.y * yL,
          s.pos.z + s.right.z * off + s.up.z * yL
        );
        normArr.push(s.up.x, s.up.y, s.up.z);
        uvArr.push(u, v);
      };

      const v0 = a.s / vRepeat;
      const v1 = (i === n - 1 ? totalLength : b.s) / vRepeat;
      pushV(a, aL, yaL, 0, v0);
      pushV(a, aR, yaR, 1, v0);
      pushV(b, bL, ybL, 0, v1);
      pushV(b, bR, ybR, 1, v1);
      idxArr.push(vBase, vBase + 1, vBase + 2, vBase + 1, vBase + 3, vBase + 2);
      vBase += 4;
    }

    if (idxArr.length === 0) return;
    const g = trackGeo(new THREE.BufferGeometry());
    g.setAttribute('position', new THREE.Float32BufferAttribute(posArr, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(normArr, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uvArr, 2));
    g.setIndex(idxArr);
    const m = new THREE.Mesh(g, mat);
    m.receiveShadow = true;
    group.add(m);
  };

  addSegmentedStrip(
    (s) => s.gravelL,
    (s) => -(s.width * 0.5 + 1.1),
    (s) => -(s.width * 0.5 + def.shoulderWidth - 0.1),
    0.006,
    0.0,
    gravelMat,
    9
  );
  addSegmentedStrip(
    (s) => s.gravelR,
    (s) => s.width * 0.5 + 1.1,
    (s) => s.width * 0.5 + def.shoulderWidth - 0.1,
    0.006,
    0.0,
    gravelMat,
    9
  );

  // --- 4. FIA RUMBLE KERBS (beveled slightly up) ---
  const kerbMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: textures.getKerbTexture(def.kerbColors),
      bumpMap: textures.kerbBump,
      bumpScale: 0.08,
      roughness: 0.72,
      metalness: 0.02,
    })
  );
  addSegmentedStrip(
    (s) => s.hasCurbL,
    (s) => -(s.width * 0.5 - 0.05),
    (s) => -(s.width * 0.5 + KERB_WIDTH),
    0.015,
    0.068,
    kerbMat,
    5.4
  );
  addSegmentedStrip(
    (s) => s.hasCurbR,
    (s) => s.width * 0.5 - 0.05,
    (s) => s.width * 0.5 + KERB_WIDTH,
    0.015,
    0.068,
    kerbMat,
    5.4
  );

  // --- 5. ARMCO CRASH BARRIERS + POSTS ---
  const armcoMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: textures.armcoMap,
      bumpMap: textures.armcoBump,
      bumpScale: 0.06,
      roughness: 0.38,
      metalness: 0.76,
      side: THREE.DoubleSide,
    })
  );
  const buildWall = (side: -1 | 1) => {
    const pos: number[] = [];
    const uv: number[] = [];
    const idx: number[] = [];
    const hBot = 0.02;
    const hTop = 1.05;
    for (let i = 0; i <= n; i++) {
      const s = samples[i % n];
      const dist = i === n ? totalLength : s.s;
      const off = side * (s.width * 0.5 + def.shoulderWidth);
      const bx = s.pos.x + s.right.x * off;
      const by = s.pos.y + s.right.y * off;
      const bz = s.pos.z + s.right.z * off;
      pos.push(bx, by + hBot, bz, bx, by + hTop, bz);
      uv.push(dist / 6, 0, dist / 6, 1);
      if (i < n) {
        const v = i * 2;
        idx.push(v, v + 2, v + 1, v + 1, v + 2, v + 3);
      }
    }
    const g = trackGeo(new THREE.BufferGeometry());
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    const m = new THREE.Mesh(g, armcoMat);
    m.receiveShadow = true;
    m.castShadow = true;
    group.add(m);
  };
  buildWall(-1);
  buildWall(1);

  // Instanced galvanized steel posts behind Armco
  const postStep = 2;
  const postCount = Math.floor(n / postStep) * 2;
  const postGeo = trackGeo(new THREE.BoxGeometry(0.14, 1.2, 0.14));
  const postMat = trackMat(
    new THREE.MeshStandardMaterial({ color: '#6b7280', metalness: 0.7, roughness: 0.45 })
  );
  const posts = new THREE.InstancedMesh(postGeo, postMat, postCount);
  const dummy = new THREE.Object3D();
  let pIdx = 0;
  for (let i = 0; i < n; i += postStep) {
    const s = samples[i];
    for (const side of [-1, 1] as const) {
      if (pIdx >= postCount) break;
      const off = side * (s.width * 0.5 + def.shoulderWidth + 0.16);
      dummy.position.set(
        s.pos.x + s.right.x * off,
        s.pos.y + s.right.y * off + 0.58,
        s.pos.z + s.right.z * off
      );
      dummy.rotation.set(0, Math.atan2(s.tangent.x, s.tangent.z), 0);
      dummy.updateMatrix();
      posts.setMatrixAt(pIdx++, dummy.matrix);
    }
  }
  posts.count = pIdx;
  posts.instanceMatrix.needsUpdate = true;
  group.add(posts);

  // --- 6. SPONSOR BOARDS & TIRE STACKS ---
  const boardGeo = trackGeo(new THREE.PlaneGeometry(8.5, 1.35));
  for (let i = 0; i < n; i += 14) {
    const s = samples[i];
    for (const side of [-1, 1] as const) {
      if ((i + (side > 0 ? 7 : 0)) % 28 !== 0) continue;
      // Leave coastal ocean view open along the waterfront straight
      if (def.theme === 'coastal' && side === -1 && (i < 55 || i > n - 35)) continue;
      const bMat = trackMat(
        new THREE.MeshStandardMaterial({
          map: textures.getSponsorBoard(i / 14 + (side > 0 ? 2 : 0)),
          roughness: 0.45,
          metalness: 0.05,
        })
      );
      const bMesh = new THREE.Mesh(boardGeo, bMat);
      const off = side * (s.width * 0.5 + def.shoulderWidth - 0.12);
      bMesh.position.set(
        s.pos.x + s.right.x * off,
        s.pos.y + s.right.y * off + 0.95,
        s.pos.z + s.right.z * off
      );
      const yaw = Math.atan2(s.tangent.x, s.tangent.z) + (side === 1 ? -Math.PI / 2 : Math.PI / 2);
      bMesh.rotation.y = yaw;
      group.add(bMesh);
    }
  }

  // Red/white tire barrier stacks on outside of heavy braking corners
  const tirePositions: Array<{ pos: THREE.Vector3; isRed: boolean }> = [];
  for (let i = 0; i < n; i += 2) {
    const s = samples[i];
    if (Math.abs(s.curvature) > 0.0052) {
      const outSide = s.curvature > 0 ? -1 : 1;
      const off = outSide * (s.width * 0.5 + def.shoulderWidth - 0.55);
      tirePositions.push({
        pos: new THREE.Vector3(
          s.pos.x + s.right.x * off,
          s.pos.y + s.right.y * off + 0.48,
          s.pos.z + s.right.z * off
        ),
        isRed: Math.floor(i / 4) % 2 === 0,
      });
    }
  }
  if (tirePositions.length > 0) {
    const tireGeo = trackGeo(new THREE.CylinderGeometry(0.46, 0.46, 0.95, 10));
    const tireRedMat = trackMat(new THREE.MeshStandardMaterial({ color: '#b91c1c', roughness: 0.85 }));
    const tireWhtMat = trackMat(new THREE.MeshStandardMaterial({ color: '#e5e7eb', roughness: 0.85 }));
    const reds = tirePositions.filter((t) => t.isRed);
    const whts = tirePositions.filter((t) => !t.isRed);
    const addTires = (list: typeof tirePositions, mat: THREE.Material) => {
      if (!list.length) return;
      const im = new THREE.InstancedMesh(tireGeo, mat, list.length);
      list.forEach((t, idx) => {
        dummy.position.copy(t.pos);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        im.setMatrixAt(idx, dummy.matrix);
      });
      im.instanceMatrix.needsUpdate = true;
      group.add(im);
    };
    addTires(reds, tireRedMat);
    addTires(whts, tireWhtMat);
  }

  // --- 7. BRAKING DISTANCE BOARDS (150, 100, 50m ahead of heavy corners) ---
  const ds = totalLength / n;
  const brakeBoardGeo = trackGeo(new THREE.PlaneGeometry(1.75, 1.1));
  const placedZones: number[] = [];
  for (let i = 0; i < n; i++) {
    const prev = samples[wrapIndex(i - 1, n)].brakeIntensity;
    const curr = samples[i].brakeIntensity;
    if (prev < 0.45 && curr >= 0.45) {
      if (placedZones.some((z) => Math.abs(z - i) < 28)) continue;
      placedZones.push(i);
      const cornerCurv = samples[wrapIndex(i + 18, n)].curvature;
      const outSide = cornerCurv >= 0 ? -1 : 1;
      for (const distM of [100, 50, 150]) {
        const idx = wrapIndex(Math.round(i + 6 - distM / ds), n);
        const s = samples[idx];
        const bMat = trackMat(
          new THREE.MeshStandardMaterial({
            map: textures.getBrakeBoard(distM),
            roughness: 0.35,
          })
        );
        const mesh = new THREE.Mesh(brakeBoardGeo, bMat);
        const off = outSide * (s.width * 0.5 + 3.1);
        mesh.position.set(
          s.pos.x + s.right.x * off,
          s.pos.y + s.right.y * off + 0.85,
          s.pos.z + s.right.z * off
        );
        // Face approaching driver (opposite tangent)
        mesh.rotation.y = Math.atan2(-s.tangent.x, -s.tangent.z);
        mesh.castShadow = true;
        group.add(mesh);
      }
    }
  }

  // High-visibility yellow/black corner chevron boards on outside of sharp hairpins
  const chevGeo = trackGeo(new THREE.PlaneGeometry(2.8, 1.4));
  for (let i = 0; i < n; i += 7) {
    const s = samples[i];
    if (Math.abs(s.curvature) > 0.0092) {
      const turnDir: -1 | 1 = s.curvature > 0 ? 1 : -1;
      const outSide = -turnDir;
      const cMat = trackMat(
        new THREE.MeshStandardMaterial({
          map: textures.getChevronBoard(turnDir),
          roughness: 0.32,
          emissive: '#facc15',
          emissiveIntensity: 0.14,
        })
      );
      const cm = new THREE.Mesh(chevGeo, cMat);
      const off = outSide * (s.width * 0.5 + def.shoulderWidth - 0.35);
      cm.position.set(
        s.pos.x + s.right.x * off,
        s.pos.y + s.right.y * off + 1.85,
        s.pos.z + s.right.z * off
      );
      cm.rotation.y = Math.atan2(-s.tangent.x, -s.tangent.z);
      group.add(cm);
    }
  }

  // --- 8. START/FINISH LINE, GRID BOXES, & FIA GANTRY ---
  const s0 = samples[0];
  const s0Yaw = Math.atan2(s0.tangent.x, s0.tangent.z);
  const sfGeo = trackGeo(new THREE.PlaneGeometry(s0.width - 0.8, 3.2));
  const sfMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: textures.checkerMap,
      roughness: 0.72,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    })
  );
  const sfMesh = new THREE.Mesh(sfGeo, sfMat);
  sfMesh.position.set(s0.pos.x, s0.pos.y + 0.02, s0.pos.z);
  sfMesh.rotation.order = 'YXZ';
  sfMesh.rotation.y = s0Yaw;
  sfMesh.rotation.x = -Math.PI / 2;
  sfMesh.receiveShadow = true;
  group.add(sfMesh);

  // Staggered starting grid markings
  const gridLineMat = trackMat(
    new THREE.MeshBasicMaterial({ color: '#e5e7eb', transparent: true, opacity: 0.82 })
  );
  for (let slot = 0; slot < 8; slot++) {
    const slotS = wrapS(-10 - slot * 8.5, totalLength);
    const lat = slot % 2 === 0 ? -3.1 : 3.1;
    const sp = new THREE.Vector3();
    const ss = data.sampleAtS(slotS, sp);
    const box = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(2.6, 0.28)), gridLineMat);
    box.position.set(sp.x + ss.right.x * lat, sp.y + 0.022, sp.z + ss.right.z * lat);
    box.rotation.order = 'YXZ';
    box.rotation.y = Math.atan2(ss.tangent.x, ss.tangent.z);
    box.rotation.x = -Math.PI / 2;
    group.add(box);
  }

  // Overhead Start/Finish Gantry with 5 live controllable red light pods
  const gantry = new THREE.Group();
  gantry.position.copy(s0.pos);
  gantry.rotation.y = s0Yaw;
  const gSpan = s0.width + 6.5;
  const gHeight = 7.4;
  const steelDark = trackMat(
    new THREE.MeshStandardMaterial({ color: '#1e2430', metalness: 0.75, roughness: 0.35 })
  );
  const steelLight = trackMat(
    new THREE.MeshStandardMaterial({ color: '#d1d5db', metalness: 0.65, roughness: 0.32 })
  );
  const pillarGeo = trackGeo(new THREE.BoxGeometry(0.95, gHeight, 1.35));
  const pL = new THREE.Mesh(pillarGeo, steelDark);
  pL.position.set(-gSpan * 0.5, gHeight * 0.5, 0);
  pL.castShadow = true;
  const pR = new THREE.Mesh(pillarGeo, steelDark);
  pR.position.set(gSpan * 0.5, gHeight * 0.5, 0);
  pR.castShadow = true;
  const beam = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(gSpan + 1.2, 2.0, 1.6)), steelLight);
  beam.position.set(0, gHeight, 0);
  beam.castShadow = true;
  // Crimson racing stripe across beam
  const bannerMat = trackMat(
    new THREE.MeshStandardMaterial({ map: textures.getSponsorBoard(0), roughness: 0.35 })
  );
  const bannerFront = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(gSpan - 1.5, 1.75)), bannerMat);
  bannerFront.position.set(0, gHeight, -0.82);
  bannerFront.rotation.y = Math.PI;
  const bannerBack = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(gSpan - 1.5, 1.75)), bannerMat);
  bannerBack.position.set(0, gHeight, 0.82);
  gantry.add(pL, pR, beam, bannerFront, bannerBack);

  // 5 FIA Start Light Pods facing approaching grid (-Z local)
  const podOffColor = new THREE.Color('#220709');
  const podRedColor = new THREE.Color('#ff1e2d');
  const podGoColor = new THREE.Color('#10b981');
  const lightPodMats: THREE.MeshStandardMaterial[] = [];
  for (let k = 0; k < 5; k++) {
    const housing = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.95, 1.35, 0.45)), steelDark);
    housing.position.set((k - 2) * 1.45, gHeight - 1.75, -0.95);
    gantry.add(housing);
    const lMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#111111',
        emissive: podOffColor.clone(),
        emissiveIntensity: 0.2,
        roughness: 0.2,
      })
    );
    lightPodMats.push(lMat);
    for (const dy of [-0.3, 0.3]) {
      const bulb = new THREE.Mesh(trackGeo(new THREE.CircleGeometry(0.24, 16)), lMat);
      bulb.position.set((k - 2) * 1.45, gHeight - 1.75 + dy, -1.19);
      bulb.rotation.y = Math.PI;
      gantry.add(bulb);
    }
  }
  group.add(gantry);

  // Secondary mid-circuit overhead sponsor bridge (gives thrilling speed rush mid-lap)
  {
    const midS = samples[Math.floor(n * 0.48)];
    const bridge = new THREE.Group();
    bridge.position.copy(midS.pos);
    bridge.rotation.y = Math.atan2(midS.tangent.x, midS.tangent.z);
    const bSpan = midS.width + 7.5;
    const bH = 6.9;
    const legL = new THREE.Mesh(pillarGeo, steelDark);
    legL.position.set(-bSpan * 0.5, bH * 0.5, 0);
    const legR = new THREE.Mesh(pillarGeo, steelDark);
    legR.position.set(bSpan * 0.5, bH * 0.5, 0);
    const spanBeam = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(bSpan + 1, 2.2, 2.1)), steelDark);
    spanBeam.position.set(0, bH, 0);
    spanBeam.castShadow = true;
    const midBannerMat = trackMat(
      new THREE.MeshStandardMaterial({ map: textures.getSponsorBoard(1), roughness: 0.35 })
    );
    const bf = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(bSpan - 1.2, 1.85)), midBannerMat);
    bf.position.set(0, bH, -1.07);
    bf.rotation.y = Math.PI;
    const bb = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(bSpan - 1.2, 1.85)), midBannerMat);
    bb.position.set(0, bH, 1.07);
    bridge.add(legL, legR, spanBeam, bf, bb);
    group.add(bridge);
  }

  // --- 9. GRANDSTANDS & PIT BUILDING ALONG MAIN STRAIGHT ---
  const buildGrandstand = (sCenter: number, side: -1 | 1, lengthM: number) => {
    const sp = new THREE.Vector3();
    const ss = data.sampleAtS(sCenter, sp);
    const gs = new THREE.Group();
    const off = side * (ss.width * 0.5 + def.shoulderWidth + 11.5);
    gs.position.set(sp.x + ss.right.x * off, sp.y + ss.right.y * off, sp.z + ss.right.z * off);
    const yaw = Math.atan2(ss.tangent.x, ss.tangent.z) + (side === 1 ? -Math.PI / 2 : Math.PI / 2);
    gs.rotation.y = yaw;

    const concrete = trackMat(
      new THREE.MeshStandardMaterial({ color: '#d6d3d1', roughness: 0.85, metalness: 0.04 })
    );
    const seatColors = ['#1e3a8a', '#b91c1c', '#334155', '#e2e8f0'];
    for (let tier = 0; tier < 6; tier++) {
      const mat = trackMat(
        new THREE.MeshStandardMaterial({
          color: seatColors[tier % seatColors.length],
          roughness: 0.72,
        })
      );
      const step = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(lengthM, 1.35, 1.9)), mat);
      step.position.set(0, 1.6 + tier * 1.25, -tier * 1.7);
      step.castShadow = true;
      step.receiveShadow = true;
      gs.add(step);
    }
    const baseWall = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(lengthM, 2.2, 11.5)), concrete);
    baseWall.position.set(0, 1.1, -4.4);
    const backWall = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(lengthM, 11.8, 0.8)), concrete);
    backWall.position.set(0, 5.9, -10.2);
    const roof = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(lengthM + 2, 0.55, 13.5)), steelLight);
    roof.position.set(0, 12.2, -3.9);
    roof.rotation.x = 0.08;
    roof.castShadow = true;
    gs.add(baseWall, backWall, roof);
    group.add(gs);
  };

  buildGrandstand(-25, 1, 78);
  buildGrandstand(85, 1, 72);
  if (def.theme !== 'coastal') {
    buildGrandstand(-35, -1, 66);
  }

  // Modern glass pit garage complex opposite main grandstand (except right on coastal ocean edge)
  {
    const side: -1 | 1 = def.theme === 'coastal' ? 1 : -1;
    const sp = new THREE.Vector3();
    const ss = data.sampleAtS(95, sp);
    const pit = new THREE.Group();
    const off = side * (ss.width * 0.5 + def.shoulderWidth + (def.theme === 'coastal' ? 26 : 11));
    pit.position.set(sp.x + ss.right.x * off, sp.y, sp.z + ss.right.z * off);
    pit.rotation.y = Math.atan2(ss.tangent.x, ss.tangent.z);
    const body = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(10, 7.2, 92)),
      trackMat(new THREE.MeshStandardMaterial({ color: '#e5e7eb', roughness: 0.45 }))
    );
    body.position.y = 3.6;
    body.castShadow = true;
    const glass = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(10.3, 2.3, 88)),
      trackMat(
        new THREE.MeshPhysicalMaterial({
          color: '#0f172a',
          metalness: 0.5,
          roughness: 0.08,
          clearcoat: 1.0,
        })
      )
    );
    glass.position.y = 5.2;
    const stripe = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(10.35, 0.5, 92)),
      trackMat(new THREE.MeshStandardMaterial({ color: '#dc2626', roughness: 0.4 }))
    );
    stripe.position.y = 6.85;
    pit.add(body, glass, stripe);
    group.add(pit);
  }

  // --- 10. TRACKSIDE FLOODLIGHT POLES (light up at golden/dusk) ---
  const lampBulbMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: '#fff7ed',
      emissive: '#ffedd5',
      emissiveIntensity: 0.2,
    })
  );
  const poleGeo = trackGeo(new THREE.CylinderGeometry(0.14, 0.22, 11, 6));
  const lampHeadGeo = trackGeo(new THREE.BoxGeometry(1.6, 0.32, 0.65));
  const lampPositions: Array<{ x: number; y: number; z: number; yaw: number }> = [];
  for (let i = 0; i < n; i += 20) {
    const s = samples[i];
    const side: -1 | 1 = i % 40 === 0 ? 1 : -1;
    if (def.theme === 'coastal' && side === -1 && (i < 55 || i > n - 35)) continue;
    const off = side * (s.width * 0.5 + def.shoulderWidth + 2.2);
    lampPositions.push({
      x: s.pos.x + s.right.x * off,
      y: s.pos.y,
      z: s.pos.z + s.right.z * off,
      yaw: Math.atan2(s.tangent.x, s.tangent.z) + (side === 1 ? -Math.PI / 2 : Math.PI / 2),
    });
  }
  const poleIM = new THREE.InstancedMesh(poleGeo, steelDark, lampPositions.length);
  const lampIM = new THREE.InstancedMesh(lampHeadGeo, lampBulbMat, lampPositions.length);
  lampPositions.forEach((lp, i) => {
    dummy.position.set(lp.x, lp.y + 5.5, lp.z);
    dummy.rotation.set(0, lp.yaw, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    poleIM.setMatrixAt(i, dummy.matrix);
    dummy.position.set(lp.x + Math.sin(lp.yaw) * 0.65, lp.y + 11.0, lp.z + Math.cos(lp.yaw) * 0.65);
    dummy.updateMatrix();
    lampIM.setMatrixAt(i, dummy.matrix);
  });
  poleIM.instanceMatrix.needsUpdate = true;
  lampIM.instanceMatrix.needsUpdate = true;
  group.add(poleIM, lampIM);

  // --- 11. DYNAMIC SCULPTED TERRAIN (smoothly hugs track elevation!) ---
  const tCenterX = (data.minX + data.maxX) * 0.5;
  const tCenterZ = (data.minZ + data.maxZ) * 0.5;
  const tSize = Math.max(data.maxX - data.minX, data.maxZ - data.minZ) + 1700;
  const tSegs = 104;
  const terrainGeo = trackGeo(new THREE.PlaneGeometry(tSize, tSize, tSegs, tSegs));
  terrainGeo.rotateX(-Math.PI / 2);
  const tPos = terrainGeo.attributes.position as THREE.BufferAttribute;
  const tColors = new Float32Array(tPos.count * 3);

  // Pre-extract strided track centerline for blazing-fast distance queries
  const stride = 2;
  const refCount = Math.floor(n / stride);
  const refX = new Float32Array(refCount);
  const refY = new Float32Array(refCount);
  const refZ = new Float32Array(refCount);
  const refClear = new Float32Array(refCount);
  for (let i = 0; i < refCount; i++) {
    const s = samples[i * stride];
    refX[i] = s.pos.x;
    refY[i] = s.pos.y;
    refZ[i] = s.pos.z;
    refClear[i] = s.width * 0.5 + def.shoulderWidth + 4;
  }

  const colLow = new THREE.Color(
    def.theme === 'coastal'
      ? '#929660'
      : def.theme === 'fuji'
        ? '#5c7847'
        : def.theme === 'desert'
          ? '#b3a077'
          : '#55733f'
  );
  const colMid = new THREE.Color(
    def.theme === 'coastal'
      ? '#9c8f73'
      : def.theme === 'fuji'
        ? '#495a46'
        : def.theme === 'desert'
          ? '#99825c'
          : '#65695b'
  );
  const colHigh = new THREE.Color(
    def.theme === 'coastal' ? '#b8a992' : def.theme === 'desert' ? '#c9a86a' : '#d8dee6'
  );
  const tmpCol = new THREE.Color();

  for (let i = 0; i < tPos.count; i++) {
    const wx = tPos.getX(i) + tCenterX;
    const wz = tPos.getZ(i) + tCenterZ;

    let minD2 = Infinity;
    let nearestY = 0;
    let nearestClear = 24;
    for (let j = 0; j < refCount; j++) {
      const dx = wx - refX[j];
      const dz = wz - refZ[j];
      const d2 = dx * dx + dz * dz;
      if (d2 < minD2) {
        minD2 = d2;
        nearestY = refY[j];
        nearestClear = refClear[j];
      }
    }
    const dist = Math.sqrt(minD2);

    // Smooth rolling hills far from track
    const hills =
      Math.sin(wx * 0.0028) * Math.cos(wz * 0.0025) * 42 +
      Math.sin(wx * 0.0065 + wz * 0.0042) * 18 +
      Math.cos(wz * 0.009 - wx * 0.003) * 9;

    let wy = nearestY - 0.35;
    if (dist > nearestClear) {
      const farT = THREE.MathUtils.clamp((dist - nearestClear) / 145, 0, 1);
      const smooth = farT * farT * (3 - 2 * farT);
      const ridgeBoost =
        Math.max(0, dist - 280) *
        (def.theme === 'alpine' ? 0.24 : def.theme === 'desert' ? 0.09 : 0.14);
      let outerY = nearestY + hills + ridgeBoost - 2;
      // Drop gracefully into ocean east of Costa Serena waterfront
      if (def.theme === 'coastal' && def.waterStartX !== undefined && wx > def.waterStartX - 18) {
        const seaT = THREE.MathUtils.clamp((wx - (def.waterStartX - 18)) / 75, 0, 1);
        outerY = THREE.MathUtils.lerp(outerY, -14, seaT);
      }
      wy = THREE.MathUtils.lerp(nearestY - 0.32, outerY, smooth);
    }

    tPos.setXYZ(i, wx, wy, wz);

    // Subtle elevation-based vertex tinting (lush meadow -> rocky slope -> alpine snow)
    if (wy < 45) {
      tmpCol.copy(colLow).lerp(colMid, THREE.MathUtils.clamp((wy - 5) / 40, 0, 1));
    } else {
      tmpCol.copy(colMid).lerp(colHigh, THREE.MathUtils.clamp((wy - 45) / 85, 0, 1));
    }
    tColors[i * 3] = tmpCol.r;
    tColors[i * 3 + 1] = tmpCol.g;
    tColors[i * 3 + 2] = tmpCol.b;
  }
  terrainGeo.setAttribute('color', new THREE.BufferAttribute(tColors, 3));
  terrainGeo.computeVertexNormals();

  const terrainMat = trackMat(
    new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.96,
      metalness: 0.0,
    })
  );
  const terrainMesh = new THREE.Mesh(terrainGeo, terrainMat);
  terrainMesh.receiveShadow = true;
  group.add(terrainMesh);

  // --- 12. HERO LANDMARKS (Mt. Fuji / Alpine Peaks / Coastal Ocean) ---
  let waterMat: THREE.ShaderMaterial | null = null;
  if (def.theme === 'fuji') {
    // Iconic snow-capped Mt. Fuji silhouette rising straight ahead of the main straight
    const fujiGroup = new THREE.Group();
    fujiGroup.position.set(160, -25, 1620);
    const slopeGeo = trackGeo(new THREE.ConeGeometry(820, 440, 48, 12, false));
    // Give realistic concave stratovolcano profile
    const fp = slopeGeo.attributes.position as THREE.BufferAttribute;
    const fc = new Float32Array(fp.count * 3);
    const fRock = new THREE.Color('#3b465e');
    const fSnow = new THREE.Color('#f1f5f9');
    for (let i = 0; i < fp.count; i++) {
      const y = fp.getY(i); // -220..+220
      const hT = (y + 220) / 440; // 0..1
      const flare = 1 + Math.pow(1 - hT, 2.2) * 0.45;
      const x = fp.getX(i) * flare;
      const z = fp.getZ(i) * flare;
      // Flatten peak slightly for classic crater silhouette
      const clampedY = Math.min(y, 198);
      fp.setXYZ(i, x, clampedY, z);
      const angle = Math.atan2(z, x);
      const snowLine = 0.56 + Math.sin(angle * 9) * 0.045 + Math.cos(angle * 15) * 0.025;
      const st = THREE.MathUtils.smoothstep(hT, snowLine - 0.05, snowLine + 0.05);
      tmpCol.copy(fRock).lerp(fSnow, st);
      fc[i * 3] = tmpCol.r;
      fc[i * 3 + 1] = tmpCol.g;
      fc[i * 3 + 2] = tmpCol.b;
    }
    slopeGeo.setAttribute('color', new THREE.BufferAttribute(fc, 3));
    slopeGeo.computeVertexNormals();
    const fuji = new THREE.Mesh(
      slopeGeo,
      trackMat(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 }))
    );
    fuji.position.y = 220;
    fujiGroup.add(fuji);
    group.add(fujiGroup);
  } else if (def.theme === 'alpine') {
    // Ring of rugged snow-dusted Italian Dolomite peaks
    const randM = mulberry32(5512);
    const peakMat = trackMat(
      new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92 })
    );
    for (let k = 0; k < 14; k++) {
      const ang = (k / 14) * Math.PI * 2 + randM() * 0.25;
      const rad = 1150 + randM() * 480;
      const h = 210 + randM() * 210;
      const r = 240 + randM() * 210;
      const g = trackGeo(new THREE.ConeGeometry(r, h, 7, 4));
      const p = g.attributes.position as THREE.BufferAttribute;
      const c = new Float32Array(p.count * 3);
      for (let i = 0; i < p.count; i++) {
        const y = p.getY(i);
        const hT = (y + h * 0.5) / h;
        const jit = hT < 0.98 ? 0.85 + randM() * 0.3 : 1;
        p.setXYZ(i, p.getX(i) * jit, y, p.getZ(i) * jit);
        tmpCol
          .set('#5a606c')
          .lerp(new THREE.Color('#eef2f6'), THREE.MathUtils.smoothstep(hT, 0.58, 0.78));
        c[i * 3] = tmpCol.r;
        c[i * 3 + 1] = tmpCol.g;
        c[i * 3 + 2] = tmpCol.b;
      }
      g.setAttribute('color', new THREE.BufferAttribute(c, 3));
      g.computeVertexNormals();
      const m = new THREE.Mesh(g, peakMat);
      m.position.set(tCenterX + Math.cos(ang) * rad, h * 0.38, tCenterZ + Math.sin(ang) * rad);
      group.add(m);
    }
  } else if (def.theme === 'coastal') {
    const waterGeo = trackGeo(new THREE.PlaneGeometry(3400, 3400));
    waterGeo.rotateX(-Math.PI / 2);
    waterMat = trackMat(
      new THREE.ShaderMaterial({
        vertexShader: WATER_VERT,
        fragmentShader: WATER_FRAG,
        transparent: true,
        uniforms: {
          uTime: { value: 0 },
          uSunDir: { value: new THREE.Vector3(0.8, 0.2, 0.4).normalize() },
          uSunColor: { value: new THREE.Color('#ff9d5c') },
          uDeepColor: { value: new THREE.Color('#0c3554') },
          uShallowColor: { value: new THREE.Color('#1d6f8a') },
          uFogColor: { value: new THREE.Color('#b97e6f') },
          uFogDensity: { value: 0.00072 },
        },
      })
    );
    const water = new THREE.Mesh(waterGeo, waterMat);
    water.position.set((def.waterStartX ?? 48) + 1650, def.waterLevel ?? 0, tCenterZ);
    group.add(water);
  } else if (def.theme === 'desert') {
    // Iconic red-rock mesas & wind-carved spires ringing the desert basin
    const randM = mulberry32(77131);
    const rockMat = trackMat(
      new THREE.MeshStandardMaterial({ color: '#a4552f', roughness: 0.95, flatShading: true })
    );
    const spireMat = trackMat(
      new THREE.MeshStandardMaterial({ color: '#b06a45', roughness: 0.92, flatShading: true })
    );
    for (let k = 0; k < 7; k++) {
      const ang = (k / 7) * Math.PI * 2 + randM() * 0.4;
      const rad = 950 + randM() * 480;
      const h = 110 + randM() * 90;
      const rTop = 55 + randM() * 40;
      const mesa = new THREE.Mesh(
        trackGeo(new THREE.CylinderGeometry(rTop, rTop * 1.45, h, 7, 1)),
        rockMat
      );
      mesa.position.set(tCenterX + Math.cos(ang) * rad, h * 0.42, tCenterZ + Math.sin(ang) * rad);
      mesa.rotation.y = randM() * Math.PI;
      group.add(mesa);
    }
    for (let k = 0; k < 6; k++) {
      const ang = (k / 6) * Math.PI * 2 + 0.5 + randM() * 0.5;
      const rad = 820 + randM() * 620;
      const h = 150 + randM() * 130;
      const spire = new THREE.Mesh(
        trackGeo(new THREE.ConeGeometry(16 + randM() * 16, h, 6)),
        spireMat
      );
      spire.position.set(tCenterX + Math.cos(ang) * rad, h * 0.4, tCenterZ + Math.sin(ang) * rad);
      group.add(spire);
    }
  }

  // --- 13. INSTANCED TRACKSIDE TREES (theme-authentic silhouettes) ---
  const randT = mulberry32(def.id.length * 9137 + 17);
  const treeList: Array<{ x: number; y: number; z: number; s: number; rot: number; alt: boolean }> = [];
  const treeCap = def.theme === 'desert' ? 150 : 360;
  for (let attempt = 0; attempt < 900 && treeList.length < treeCap; attempt++) {
    const sample = samples[Math.floor(randT() * n)];
    const side = randT() < 0.5 ? -1 : 1;
    const dist = sample.width * 0.5 + def.shoulderWidth + 7 + randT() * 95;
    const wx = sample.pos.x + sample.right.x * side * dist + (randT() - 0.5) * 20;
    const wz = sample.pos.z + sample.right.z * side * dist + (randT() - 0.5) * 20;

    // Keep out of ocean on coastal circuit
    if (def.theme === 'coastal' && def.waterStartX !== undefined && wx > def.waterStartX - 16) continue;
    // Keep clear of ALL track segments (avoid trees poking into adjacent hairpins!)
    let tooClose = false;
    let nearestY = sample.pos.y;
    let nearestD2 = Infinity;
    for (let j = 0; j < refCount; j++) {
      const dx = wx - refX[j];
      const dz = wz - refZ[j];
      const d2 = dx * dx + dz * dz;
      const minC = refClear[j] + 4.5;
      if (d2 < minC * minC) {
        tooClose = true;
        break;
      }
      if (d2 < nearestD2) {
        nearestD2 = d2;
        nearestY = refY[j];
      }
    }
    if (tooClose) continue;
    // Also keep clear of grandstand zone near start/finish
    if (Math.abs(wx) < 52 && wz > -170 && wz < 170) continue;

    // Estimate ground elevation at (wx, wz) matching terrain formula
    const d = Math.sqrt(nearestD2);
    const farT = THREE.MathUtils.clamp((d - 28) / 145, 0, 1);
    const smooth = farT * farT * (3 - 2 * farT);
    const hills =
      Math.sin(wx * 0.0028) * Math.cos(wz * 0.0025) * 42 +
      Math.sin(wx * 0.0065 + wz * 0.0042) * 18;
    const wy = THREE.MathUtils.lerp(nearestY - 0.25, nearestY + hills - 2, smooth);

    treeList.push({
      x: wx,
      y: wy,
      z: wz,
      s: 0.78 + randT() * 0.72,
      rot: randT() * Math.PI * 2,
      alt: randT() < (def.theme === 'fuji' ? 0.26 : 0.35),
    });
  }

  if (treeList.length > 0) {
    const trunkGeo = trackGeo(new THREE.CylinderGeometry(0.28, 0.46, 3.8, 6));
    const trunkMat = trackMat(new THREE.MeshStandardMaterial({ color: '#4a3728', roughness: 0.95 }));
    const crownA = trackGeo(
      def.theme === 'alpine'
        ? new THREE.ConeGeometry(1.75, 11.5, 7) // tall Italian cypress
        : def.theme === 'coastal'
          ? new THREE.DodecahedronGeometry(3.2, 1) // coastal umbrella pine / palm crown
          : def.theme === 'desert'
            ? new THREE.DodecahedronGeometry(1.5, 0) // dry desert scrub brush
            : new THREE.ConeGeometry(3.2, 10.5, 7) // Japanese cedar
    );
    const crownB = trackGeo(new THREE.DodecahedronGeometry(def.theme === 'desert' ? 1.2 : 3.4, def.theme === 'desert' ? 0 : 1));
    const matA = trackMat(
      new THREE.MeshStandardMaterial({
        color:
          def.theme === 'coastal'
            ? '#3d6338'
            : def.theme === 'desert'
              ? '#8a7a4e'
              : '#264226',
        roughness: 0.92,
      })
    );
    const matB = trackMat(
      new THREE.MeshStandardMaterial({
        color:
          def.theme === 'fuji'
            ? '#f5b8c8'
            : def.theme === 'coastal'
              ? '#527340'
              : def.theme === 'desert'
                ? '#6f6136'
                : '#35542d',
        roughness: 0.9,
      })
    );

    const listA = treeList.filter((t) => !t.alt);
    const listB = treeList.filter((t) => t.alt);
    const trunkIM = new THREE.InstancedMesh(trunkGeo, trunkMat, treeList.length);
    treeList.forEach((t, i) => {
      dummy.position.set(t.x, t.y + 1.8 * t.s, t.z);
      dummy.rotation.set(0, t.rot, 0);
      dummy.scale.set(t.s, t.s, t.s);
      dummy.updateMatrix();
      trunkIM.setMatrixAt(i, dummy.matrix);
    });
    trunkIM.instanceMatrix.needsUpdate = true;
    group.add(trunkIM);

    const addCrowns = (list: typeof treeList, geo: THREE.BufferGeometry, mat: THREE.Material, yOff: number, sx = 1, sy = 1) => {
      if (!list.length) return;
      const im = new THREE.InstancedMesh(geo, mat, list.length);
      list.forEach((t, i) => {
        dummy.position.set(t.x, t.y + yOff * t.s, t.z);
        dummy.rotation.set(0, t.rot, 0);
        dummy.scale.set(t.s * sx, t.s * sy, t.s * sx);
        dummy.updateMatrix();
        im.setMatrixAt(i, dummy.matrix);
      });
      im.instanceMatrix.needsUpdate = true;
      im.castShadow = true;
      group.add(im);
    };
    if (def.theme === 'desert') {
      addCrowns(listA, crownA, matA, 1.5, 1.25, 0.75);
      addCrowns(listB, crownB, matB, 1.2, 1.1, 0.7);
    } else {
      addCrowns(listA, crownA, matA, def.theme === 'coastal' ? 6.2 : 8.0, def.theme === 'coastal' ? 1.3 : 1, def.theme === 'coastal' ? 0.55 : 1);
      addCrowns(listB, crownB, matB, 6.4, 1.15, 0.92);
    }
  }

  // --- 14. DYNAMIC 3D RACING LINE RIBBON (emerald / amber / crimson) ---
  const rlPositions = new Float32Array((n + 1) * 2 * 3);
  const rlColors = new Float32Array((n + 1) * 2 * 3);
  const rlIndices: number[] = [];
  for (let i = 0; i <= n; i++) {
    const s = samples[i % n];
    const hw = 0.58;
    const vi = i * 2;
    const oL = s.racingOffset - hw;
    const oR = s.racingOffset + hw;
    rlPositions[vi * 3] = s.pos.x + s.right.x * oL + s.up.x * 0.048;
    rlPositions[vi * 3 + 1] = s.pos.y + s.right.y * oL + s.up.y * 0.048;
    rlPositions[vi * 3 + 2] = s.pos.z + s.right.z * oL + s.up.z * 0.048;
    rlPositions[(vi + 1) * 3] = s.pos.x + s.right.x * oR + s.up.x * 0.048;
    rlPositions[(vi + 1) * 3 + 1] = s.pos.y + s.right.y * oR + s.up.y * 0.048;
    rlPositions[(vi + 1) * 3 + 2] = s.pos.z + s.right.z * oR + s.up.z * 0.048;
    if (i < n) {
      rlIndices.push(vi, vi + 1, vi + 2, vi + 1, vi + 3, vi + 2);
    }
  }
  const rlGeo = trackGeo(new THREE.BufferGeometry());
  rlGeo.setAttribute('position', new THREE.BufferAttribute(rlPositions, 3));
  rlGeo.setAttribute('color', new THREE.BufferAttribute(rlColors, 3));
  rlGeo.setIndex(rlIndices);
  const rlMat = trackMat(
    new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.62,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    })
  );
  const racingLineMesh = new THREE.Mesh(rlGeo, rlMat);
  racingLineMesh.renderOrder = 2;
  group.add(racingLineMesh);

  const cGreen = new THREE.Color('#22c55e');
  const cAmber = new THREE.Color('#f59e0b');
  const cRed = new THREE.Color('#ef4444');
  const cBlack = new THREE.Color('#000000');

  const setRacingLineMode = (mode: RacingLineMode) => {
    racingLineMesh.visible = mode !== 'off';
    if (mode === 'off') return;
    const attr = rlGeo.attributes.color as THREE.BufferAttribute;
    for (let i = 0; i <= n; i++) {
      const b = samples[i % n].brakeIntensity;
      // Crisp dashed pulse so speed sensation stays intact
      const dash = i % 3 === 2 ? 0.35 : 1.0;
      if (mode === 'brake') {
        if (b < 0.08) {
          tmpCol.copy(cBlack);
        } else if (b < 0.5) {
          tmpCol.copy(cBlack).lerp(cAmber, (b - 0.08) / 0.42);
        } else {
          tmpCol.copy(cAmber).lerp(cRed, (b - 0.5) / 0.5);
        }
      } else {
        if (b < 0.12) {
          tmpCol.copy(cGreen).multiplyScalar(0.52);
        } else if (b < 0.55) {
          tmpCol.copy(cGreen).lerp(cAmber, (b - 0.12) / 0.43);
        } else {
          tmpCol.copy(cAmber).lerp(cRed, (b - 0.55) / 0.45);
        }
      }
      tmpCol.multiplyScalar(dash);
      attr.setXYZ(i * 2, tmpCol.r, tmpCol.g, tmpCol.b);
      attr.setXYZ(i * 2 + 1, tmpCol.r, tmpCol.g, tmpCol.b);
    }
    attr.needsUpdate = true;
  };
  setRacingLineMode('brake');

  const setStartLights = (litCount: number, isGo: boolean) => {
    for (let i = 0; i < 5; i++) {
      const m = lightPodMats[i];
      if (isGo) {
        m.emissive.copy(podGoColor);
        m.emissiveIntensity = 3.2;
      } else if (i < litCount) {
        m.emissive.copy(podRedColor);
        m.emissiveIntensity = 3.8;
      } else {
        m.emissive.copy(podOffColor);
        m.emissiveIntensity = 0.08;
      }
    }
  };

  const update = (time: number, preset: TimePreset) => {
    lampBulbMat.emissiveIntensity = preset.headlightsOn ? 3.2 : 0.15;
    if (waterMat) {
      const phi = THREE.MathUtils.degToRad(90 - preset.sunElevation);
      const theta = THREE.MathUtils.degToRad(preset.sunAzimuth);
      waterMat.uniforms.uTime.value = time;
      waterMat.uniforms.uSunDir.value.setFromSphericalCoords(1, phi, theta).normalize();
      waterMat.uniforms.uSunColor.value.set(preset.sunColor);
      waterMat.uniforms.uFogColor.value.set(preset.fogColor);
      waterMat.uniforms.uFogDensity.value = preset.fogDensity;
    }
  };

  return {
    group,
    setStartLights,
    setRacingLineMode,
    update,
    dispose: () => {
      for (const d of disposables) d.dispose();
    },
  };
}
