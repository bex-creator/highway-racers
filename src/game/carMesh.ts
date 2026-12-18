import * as THREE from 'three';
import type { SoftBodyState } from './softBody';
import type { TextureLibrary } from './textures';
import type { CarArchetype, CarSpec, DamageState, PaintFinish, WheelTelemetry } from './types';

interface LoftStation {
  z: number; // fraction of length (-0.5 rear .. +0.5 front)
  yBot: number; // bottom height (m)
  yLow: number; // mid-lower flare height (m)
  yBelt: number; // shoulder/beltline height (m)
  yDeck: number; // center deck/hood height (m)
  wBot: number; // half-width fraction of spec.width * 0.5
  wLow: number;
  wBelt: number;
  wDeck: number; // half-width of flat-ish inner deck before dropping into hood
}

function getBodyStations(archetype: CarArchetype): LoftStation[] {
  switch (archetype) {
    case 'f40':
    case 'corvette':
    case 'gtr35':
    case 'centenario':
      return [
        { z: -0.5, yBot: 0.24, yLow: 0.42, yBelt: 0.68, yDeck: 0.66, wBot: 0.84, wLow: 0.94, wBelt: 0.88, wDeck: 0.56 },
        { z: -0.44, yBot: 0.16, yLow: 0.4, yBelt: 0.72, yDeck: 0.72, wBot: 0.92, wLow: 1.0, wBelt: 0.94, wDeck: 0.58 },
        { z: -0.32, yBot: 0.11, yLow: 0.38, yBelt: 0.76, yDeck: 0.78, wBot: 0.94, wLow: 1.03, wBelt: 0.98, wDeck: 0.52 },
        { z: -0.18, yBot: 0.1, yLow: 0.36, yBelt: 0.73, yDeck: 0.76, wBot: 0.88, wLow: 0.94, wBelt: 0.9, wDeck: 0.54 },
        { z: -0.02, yBot: 0.1, yLow: 0.34, yBelt: 0.69, yDeck: 0.72, wBot: 0.86, wLow: 0.9, wBelt: 0.87, wDeck: 0.56 },
        { z: 0.14, yBot: 0.1, yLow: 0.34, yBelt: 0.68, yDeck: 0.66, wBot: 0.9, wLow: 0.95, wBelt: 0.91, wDeck: 0.58 },
        { z: 0.29, yBot: 0.11, yLow: 0.36, yBelt: 0.67, yDeck: 0.58, wBot: 0.94, wLow: 1.0, wBelt: 0.95, wDeck: 0.5 },
        { z: 0.41, yBot: 0.12, yLow: 0.32, yBelt: 0.53, yDeck: 0.45, wBot: 0.92, wLow: 0.95, wBelt: 0.88, wDeck: 0.48 },
        { z: 0.485, yBot: 0.13, yLow: 0.26, yBelt: 0.38, yDeck: 0.34, wBot: 0.86, wLow: 0.88, wBelt: 0.78, wDeck: 0.44 },
        { z: 0.51, yBot: 0.15, yLow: 0.22, yBelt: 0.29, yDeck: 0.28, wBot: 0.74, wLow: 0.76, wBelt: 0.66, wDeck: 0.36 },
      ];
    case 'm4csl':
    case 'sl63':
      return [
        { z: -0.5, yBot: 0.26, yLow: 0.48, yBelt: 0.84, yDeck: 0.86, wBot: 0.88, wLow: 0.96, wBelt: 0.92, wDeck: 0.64 },
        { z: -0.43, yBot: 0.17, yLow: 0.46, yBelt: 0.88, yDeck: 0.9, wBot: 0.94, wLow: 1.0, wBelt: 0.96, wDeck: 0.66 },
        { z: -0.31, yBot: 0.13, yLow: 0.44, yBelt: 0.89, yDeck: 0.91, wBot: 0.96, wLow: 1.03, wBelt: 0.98, wDeck: 0.64 },
        { z: -0.14, yBot: 0.12, yLow: 0.42, yBelt: 0.86, yDeck: 0.88, wBot: 0.94, wLow: 0.98, wBelt: 0.95, wDeck: 0.66 },
        { z: 0.06, yBot: 0.12, yLow: 0.41, yBelt: 0.83, yDeck: 0.85, wBot: 0.94, wLow: 0.97, wBelt: 0.94, wDeck: 0.66 },
        { z: 0.2, yBot: 0.12, yLow: 0.42, yBelt: 0.81, yDeck: 0.83, wBot: 0.95, wLow: 0.99, wBelt: 0.95, wDeck: 0.64 },
        { z: 0.32, yBot: 0.13, yLow: 0.42, yBelt: 0.78, yDeck: 0.79, wBot: 0.96, wLow: 1.01, wBelt: 0.96, wDeck: 0.62 },
        { z: 0.43, yBot: 0.14, yLow: 0.38, yBelt: 0.67, yDeck: 0.68, wBot: 0.94, wLow: 0.97, wBelt: 0.91, wDeck: 0.58 },
        { z: 0.49, yBot: 0.15, yLow: 0.34, yBelt: 0.54, yDeck: 0.54, wBot: 0.88, wLow: 0.9, wBelt: 0.83, wDeck: 0.52 },
        { z: 0.508, yBot: 0.18, yLow: 0.3, yBelt: 0.43, yDeck: 0.43, wBot: 0.78, wLow: 0.8, wBelt: 0.72, wDeck: 0.44 },
      ];
    case 'p911':
      return [
        { z: -0.5, yBot: 0.24, yLow: 0.46, yBelt: 0.78, yDeck: 0.8, wBot: 0.85, wLow: 0.95, wBelt: 0.9, wDeck: 0.58 },
        { z: -0.43, yBot: 0.16, yLow: 0.44, yBelt: 0.82, yDeck: 0.86, wBot: 0.94, wLow: 1.02, wBelt: 0.96, wDeck: 0.6 },
        { z: -0.29, yBot: 0.12, yLow: 0.42, yBelt: 0.84, yDeck: 0.89, wBot: 0.96, wLow: 1.05, wBelt: 1.0, wDeck: 0.58 },
        { z: -0.11, yBot: 0.12, yLow: 0.39, yBelt: 0.79, yDeck: 0.82, wBot: 0.91, wLow: 0.95, wBelt: 0.91, wDeck: 0.6 },
        { z: 0.08, yBot: 0.12, yLow: 0.38, yBelt: 0.76, yDeck: 0.77, wBot: 0.9, wLow: 0.94, wBelt: 0.9, wDeck: 0.58 },
        { z: 0.22, yBot: 0.12, yLow: 0.38, yBelt: 0.76, yDeck: 0.72, wBot: 0.93, wLow: 0.98, wBelt: 0.93, wDeck: 0.54 },
        { z: 0.34, yBot: 0.13, yLow: 0.38, yBelt: 0.73, yDeck: 0.65, wBot: 0.95, wLow: 1.0, wBelt: 0.94, wDeck: 0.5 },
        { z: 0.43, yBot: 0.14, yLow: 0.34, yBelt: 0.6, yDeck: 0.54, wBot: 0.91, wLow: 0.94, wBelt: 0.87, wDeck: 0.48 },
        { z: 0.488, yBot: 0.15, yLow: 0.29, yBelt: 0.45, yDeck: 0.42, wBot: 0.82, wLow: 0.85, wBelt: 0.76, wDeck: 0.42 },
        { z: 0.506, yBot: 0.18, yLow: 0.26, yBelt: 0.35, yDeck: 0.34, wBot: 0.7, wLow: 0.72, wBelt: 0.62, wDeck: 0.34 },
      ];
    case 'gt3':
    default:
      return [
        { z: -0.5, yBot: 0.24, yLow: 0.45, yBelt: 0.78, yDeck: 0.79, wBot: 0.88, wLow: 0.97, wBelt: 0.92, wDeck: 0.6 },
        { z: -0.43, yBot: 0.16, yLow: 0.43, yBelt: 0.81, yDeck: 0.83, wBot: 0.95, wLow: 1.02, wBelt: 0.97, wDeck: 0.6 },
        { z: -0.3, yBot: 0.11, yLow: 0.41, yBelt: 0.82, yDeck: 0.84, wBot: 0.96, wLow: 1.04, wBelt: 0.99, wDeck: 0.58 },
        { z: -0.14, yBot: 0.11, yLow: 0.39, yBelt: 0.78, yDeck: 0.8, wBot: 0.92, wLow: 0.96, wBelt: 0.92, wDeck: 0.58 },
        { z: 0.04, yBot: 0.11, yLow: 0.38, yBelt: 0.75, yDeck: 0.77, wBot: 0.91, wLow: 0.95, wBelt: 0.91, wDeck: 0.58 },
        { z: 0.19, yBot: 0.11, yLow: 0.38, yBelt: 0.74, yDeck: 0.72, wBot: 0.93, wLow: 0.98, wBelt: 0.94, wDeck: 0.56 },
        { z: 0.31, yBot: 0.12, yLow: 0.39, yBelt: 0.72, yDeck: 0.66, wBot: 0.96, wLow: 1.01, wBelt: 0.96, wDeck: 0.52 },
        { z: 0.42, yBot: 0.13, yLow: 0.34, yBelt: 0.58, yDeck: 0.53, wBot: 0.93, wLow: 0.96, wBelt: 0.89, wDeck: 0.5 },
        { z: 0.485, yBot: 0.14, yLow: 0.28, yBelt: 0.42, yDeck: 0.39, wBot: 0.86, wLow: 0.89, wBelt: 0.8, wDeck: 0.45 },
        { z: 0.508, yBot: 0.16, yLow: 0.23, yBelt: 0.31, yDeck: 0.3, wBot: 0.74, wLow: 0.76, wBelt: 0.66, wDeck: 0.38 },
      ];
  }
}

interface CabinStation {
  z: number;
  yBase: number;
  yTop: number;
  wBase: number;
  wTop: number;
}

function getCabinStations(archetype: CarArchetype): CabinStation[] {
  switch (archetype) {
    case 'f40':
    case 'corvette':
    case 'gtr35':
    case 'centenario':
      return [
        { z: -0.34, yBase: 0.74, yTop: 0.78, wBase: 0.52, wTop: 0.3 },
        { z: -0.2, yBase: 0.72, yTop: 1.04, wBase: 0.66, wTop: 0.4 },
        { z: -0.02, yBase: 0.68, yTop: 1.11, wBase: 0.7, wTop: 0.46 },
        { z: 0.11, yBase: 0.66, yTop: 1.07, wBase: 0.68, wTop: 0.45 },
        { z: 0.27, yBase: 0.63, yTop: 0.67, wBase: 0.64, wTop: 0.54 },
      ];
    case 'm4csl':
    case 'sl63':
      return [
        { z: -0.37, yBase: 0.86, yTop: 0.92, wBase: 0.74, wTop: 0.58 },
        { z: -0.21, yBase: 0.85, yTop: 1.24, wBase: 0.78, wTop: 0.6 },
        { z: 0.0, yBase: 0.82, yTop: 1.28, wBase: 0.79, wTop: 0.61 },
        { z: 0.11, yBase: 0.8, yTop: 1.24, wBase: 0.78, wTop: 0.59 },
        { z: 0.26, yBase: 0.77, yTop: 0.82, wBase: 0.76, wTop: 0.64 },
      ];
    case 'p911':
      return [
        { z: -0.44, yBase: 0.8, yTop: 0.85, wBase: 0.64, wTop: 0.42 },
        { z: -0.26, yBase: 0.82, yTop: 1.08, wBase: 0.72, wTop: 0.5 },
        { z: -0.06, yBase: 0.78, yTop: 1.23, wBase: 0.76, wTop: 0.54 },
        { z: 0.09, yBase: 0.74, yTop: 1.2, wBase: 0.75, wTop: 0.53 },
        { z: 0.24, yBase: 0.71, yTop: 0.76, wBase: 0.72, wTop: 0.58 },
      ];
    case 'gt3':
    default:
      return [
        { z: -0.38, yBase: 0.78, yTop: 0.84, wBase: 0.62, wTop: 0.42 },
        { z: -0.22, yBase: 0.78, yTop: 1.12, wBase: 0.72, wTop: 0.48 },
        { z: -0.02, yBase: 0.74, yTop: 1.18, wBase: 0.74, wTop: 0.52 },
        { z: 0.12, yBase: 0.72, yTop: 1.14, wBase: 0.73, wTop: 0.5 },
        { z: 0.28, yBase: 0.68, yTop: 0.73, wBase: 0.7, wTop: 0.58 },
      ];
  }
}

/**
 * Builds a closed manifold lofted geometry with guaranteed outward normals.
 * Ring points are ordered: bottom -> right (-X) -> top -> left (+X) -> back to bottom.
 */
function buildLoftFromRings(rings: Array<Array<[number, number, number]>>): THREE.BufferGeometry {
  const m = rings.length;
  const k = rings[0].length;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i < m; i++) {
    const v = i / (m - 1);
    for (let j = 0; j <= k; j++) {
      const pt = rings[i][j % k];
      positions.push(pt[0], pt[1], pt[2]);
      uvs.push(j / k, v);
    }
  }

  const stride = k + 1;
  for (let i = 0; i < m - 1; i++) {
    for (let j = 0; j < k; j++) {
      const a = i * stride + j;
      const b = (i + 1) * stride + j;
      const c = i * stride + (j + 1);
      const d = (i + 1) * stride + (j + 1);
      // Outward winding: (b - a) × (c - a) = dZ × dJ = outward
      indices.push(a, b, c, b, d, c);
    }
  }

  // Cap rear (i = 0, facing -Z -> reverse winding)
  const rearCenterIdx = positions.length / 3;
  let ry = 0;
  for (let j = 0; j < k; j++) ry += rings[0][j][1];
  ry /= k;
  positions.push(0, ry, rings[0][0][2]);
  uvs.push(0.5, 0);
  for (let j = 0; j < k; j++) {
    indices.push(rearCenterIdx, j, j + 1);
  }

  // Cap front (i = m - 1, facing +Z)
  const frontCenterIdx = positions.length / 3;
  let fy = 0;
  for (let j = 0; j < k; j++) fy += rings[m - 1][j][1];
  fy /= k;
  const lastBase = (m - 1) * stride;
  positions.push(0, fy, rings[m - 1][0][2]);
  uvs.push(0.5, 1);
  for (let j = 0; j < k; j++) {
    indices.push(frontCenterIdx, lastBase + j + 1, lastBase + j);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function catmull1D(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
}

/** Smoothly densifies longitudinal loft stations so metallic clearcoat reflections curve seamlessly. */
function densifyStations(raw: LoftStation[], subsPerSeg = 3): LoftStation[] {
  const out: LoftStation[] = [];
  const n = raw.length;
  const clamp = (i: number) => raw[Math.max(0, Math.min(n - 1, i))];
  for (let i = 0; i < n - 1; i++) {
    const a = clamp(i - 1);
    const b = clamp(i);
    const c = clamp(i + 1);
    const d = clamp(i + 2);
    for (let s = 0; s < subsPerSeg; s++) {
      const t = s / subsPerSeg;
      out.push({
        z: b.z + (c.z - b.z) * t,
        yBot: catmull1D(a.yBot, b.yBot, c.yBot, d.yBot, t),
        yLow: catmull1D(a.yLow, b.yLow, c.yLow, d.yLow, t),
        yBelt: catmull1D(a.yBelt, b.yBelt, c.yBelt, d.yBelt, t),
        yDeck: catmull1D(a.yDeck, b.yDeck, c.yDeck, d.yDeck, t),
        wBot: catmull1D(a.wBot, b.wBot, c.wBot, d.wBot, t),
        wLow: catmull1D(a.wLow, b.wLow, c.wLow, d.wLow, t),
        wBelt: catmull1D(a.wBelt, b.wBelt, c.wBelt, d.wBelt, t),
        wDeck: catmull1D(a.wDeck, b.wDeck, c.wDeck, d.wDeck, t),
      });
    }
  }
  out.push(raw[n - 1]);
  return out;
}

function sampleStationAtZ(stations: LoftStation[], zFrac: number): LoftStation {
  if (zFrac <= stations[0].z) return stations[0];
  for (let i = 0; i < stations.length - 1; i++) {
    const a = stations[i];
    const b = stations[i + 1];
    if (zFrac >= a.z && zFrac <= b.z) {
      const t = (zFrac - a.z) / Math.max(1e-5, b.z - a.z);
      return {
        z: zFrac,
        yBot: a.yBot + (b.yBot - a.yBot) * t,
        yLow: a.yLow + (b.yLow - a.yLow) * t,
        yBelt: a.yBelt + (b.yBelt - a.yBelt) * t,
        yDeck: a.yDeck + (b.yDeck - a.yDeck) * t,
        wBot: a.wBot + (b.wBot - a.wBot) * t,
        wLow: a.wLow + (b.wLow - a.wLow) * t,
        wBelt: a.wBelt + (b.wBelt - a.wBelt) * t,
        wDeck: a.wDeck + (b.wDeck - a.wDeck) * t,
      };
    }
  }
  return stations[stations.length - 1];
}

function buildBodyGeometry(spec: CarSpec, denseStations: LoftStation[]): THREE.BufferGeometry {
  const hw = spec.width * 0.5;
  const L = spec.length;

  const rings: Array<Array<[number, number, number]>> = denseStations.map((s) => {
    const z = s.z * L;
    const xBot = s.wBot * hw;
    const xLow = s.wLow * hw;
    const xBelt = s.wBelt * hw;
    const xDeck = s.wDeck * hw;
    const yMidTop = (s.yBelt + s.yDeck) * 0.5 + 0.025;
    const xMidTop = (xBelt + xDeck) * 0.5;
    // Order: bottom-center -> right (-X) -> top -> left (+X)
    return [
      [0, s.yBot, z],
      [-xBot, s.yBot + 0.02, z],
      [-xLow, s.yLow, z],
      [-xBelt, s.yBelt, z],
      [-xMidTop, yMidTop, z],
      [-xDeck, s.yDeck, z],
      [0, s.yDeck + 0.018, z],
      [xDeck, s.yDeck, z],
      [xMidTop, yMidTop, z],
      [xBelt, s.yBelt, z],
      [xLow, s.yLow, z],
      [xBot, s.yBot + 0.02, z],
    ];
  });
  return buildLoftFromRings(rings);
}

function buildCabinGeometry(spec: CarSpec): THREE.BufferGeometry {
  const raw = getCabinStations(spec.archetype);
  const stations: CabinStation[] = [];
  const n = raw.length;
  const clamp = (i: number) => raw[Math.max(0, Math.min(n - 1, i))];
  for (let i = 0; i < n - 1; i++) {
    const a = clamp(i - 1);
    const b = clamp(i);
    const c = clamp(i + 1);
    const d = clamp(i + 2);
    for (let s = 0; s < 3; s++) {
      const t = s / 3;
      stations.push({
        z: b.z + (c.z - b.z) * t,
        yBase: catmull1D(a.yBase, b.yBase, c.yBase, d.yBase, t),
        yTop: catmull1D(a.yTop, b.yTop, c.yTop, d.yTop, t),
        wBase: catmull1D(a.wBase, b.wBase, c.wBase, d.wBase, t),
        wTop: catmull1D(a.wTop, b.wTop, c.wTop, d.wTop, t),
      });
    }
  }
  stations.push(raw[n - 1]);
  const hw = spec.width * 0.5;
  const L = spec.length;
  const rings: Array<Array<[number, number, number]>> = stations.map((s) => {
    const z = s.z * L;
    const xb = s.wBase * hw;
    const xt = s.wTop * hw;
    const xm = (xb + xt) * 0.52;
    const ym = (s.yBase + s.yTop) * 0.54;
    return [
      [0, s.yBase - 0.02, z],
      [-xb, s.yBase, z],
      [-xm, ym, z],
      [-xt, s.yTop, z],
      [0, s.yTop + 0.032, z],
      [xt, s.yTop, z],
      [xm, ym, z],
      [xb, s.yBase, z],
    ];
  });
  return buildLoftFromRings(rings);
}

interface WheelAssembly {
  steerPivot: THREE.Group;
  suspNode: THREE.Group;
  spinNode: THREE.Group;
  rotorMat: THREE.MeshStandardMaterial;
  baseY: number;
}

export interface CarVisualHandle {
  root: THREE.Group;
  chassis: THREE.Group;
  setPaint: (paint: PaintFinish, number?: string) => void;
  setCockpitVisibility: (isCockpit: boolean) => void;
  applyImpact?: (
    localX: number,
    localY: number,
    localZ: number,
    intensity: number,
    damage: DamageState
  ) => void;
  resetDamage?: () => void;
  update: (params: {
    wheels: WheelTelemetry[];
    pitch: number; // rad (positive = nose down? Let's stick to Three.js rotX: +X is left, +Z fwd -> rotX > 0 tilts +Z DOWN (nose dive)!)
    roll: number; // rad (rotZ > 0 tilts +X UP, -X DOWN -> body roll right during left turn)
    heave: number;
    brake: number; // 0..1
    headlightsOn: boolean;
    steerAngle: number;
    rpmRatio: number;
    backfire: number; // 0..1
    reverse: boolean;
    damage?: DamageState;
    softBody?: SoftBodyState;
    dirt?: number; // 0..1 mud/dust coating
  }) => void;
  dispose: () => void;
}

function buildWheelMesh(
  radius: number,
  width: number,
  isLeft: boolean,
  textures: TextureLibrary,
  caliperMat: THREE.MeshStandardMaterial,
  disposables: Array<{ dispose: () => void }>
): WheelAssembly {
  const reg = <T extends { dispose: () => void }>(x: T): T => {
    disposables.push(x);
    return x;
  };

  const steerPivot = new THREE.Group();
  const suspNode = new THREE.Group();
  const spinNode = new THREE.Group();
  steerPivot.add(suspNode);
  suspNode.add(spinNode);

  // Curved shoulder racing slick tire via LatheGeometry
  const hw = width * 0.5;
  const rRim = radius * 0.64;
  const rIn = radius * 0.58;
  const pts = [
    new THREE.Vector2(rIn, -hw * 0.92),
    new THREE.Vector2(rRim, -hw * 0.98),
    new THREE.Vector2(radius * 0.88, -hw * 1.02),
    new THREE.Vector2(radius * 0.97, -hw * 0.88),
    new THREE.Vector2(radius, -hw * 0.72),
    new THREE.Vector2(radius, hw * 0.72),
    new THREE.Vector2(radius * 0.97, hw * 0.88),
    new THREE.Vector2(radius * 0.88, hw * 1.02),
    new THREE.Vector2(rRim, hw * 0.98),
    new THREE.Vector2(rIn, hw * 0.92),
  ];
  const tireGeo = reg(new THREE.LatheGeometry(pts, 28));
  tireGeo.rotateZ(Math.PI / 2);
  const tireMat = reg(
    new THREE.MeshStandardMaterial({
      color: '#191b1f',
      roughness: 0.82,
      metalness: 0.04,
    })
  );
  const tire = new THREE.Mesh(tireGeo, tireMat);
  tire.castShadow = true;
  spinNode.add(tire);

  // Outer forged alloy rim lip & inner barrel
  const rimMat = reg(
    new THREE.MeshStandardMaterial({
      color: '#cfd5dd',
      metalness: 0.9,
      roughness: 0.2,
    })
  );
  const darkBarrelMat = reg(
    new THREE.MeshStandardMaterial({
      color: '#1e2228',
      metalness: 0.7,
      roughness: 0.45,
      side: THREE.DoubleSide,
    })
  );
  const barrel = new THREE.Mesh(
    reg(new THREE.CylinderGeometry(rRim * 0.98, rRim * 0.98, width * 0.86, 24, 1, true)),
    darkBarrelMat
  );
  barrel.rotation.z = Math.PI / 2;
  spinNode.add(barrel);

  const outSign = isLeft ? 1 : -1;
  const lip = new THREE.Mesh(reg(new THREE.TorusGeometry(rRim * 0.96, 0.018, 8, 28)), rimMat);
  lip.rotation.y = Math.PI / 2;
  lip.position.x = outSign * (hw * 0.78);
  spinNode.add(lip);

  // 10 crisp forged Y-spoke pairs
  const spokeGeo = reg(new THREE.BoxGeometry(0.022, rRim * 0.88, 0.026));
  for (let i = 0; i < 5; i++) {
    const baseA = (i / 5) * Math.PI * 2;
    for (const sgn of [-1, 1]) {
      const sp = new THREE.Mesh(spokeGeo, rimMat);
      const a = baseA + sgn * 0.16;
      sp.position.set(outSign * (hw * 0.66), Math.cos(a) * rRim * 0.48, Math.sin(a) * rRim * 0.48);
      sp.rotation.x = -(baseA + sgn * 0.34);
      spinNode.add(sp);
    }
  }

  // Center-lock anodized racing hub nut
  const hub = new THREE.Mesh(
    reg(new THREE.CylinderGeometry(0.055, 0.068, 0.06, 12)),
    rimMat
  );
  hub.rotation.z = Math.PI / 2;
  hub.position.x = outSign * (hw * 0.64);
  spinNode.add(hub);
  const lockNut = new THREE.Mesh(
    reg(new THREE.CylinderGeometry(0.032, 0.032, 0.03, 6)),
    reg(new THREE.MeshStandardMaterial({ color: '#dc2626', metalness: 0.75, roughness: 0.25 }))
  );
  lockNut.rotation.z = Math.PI / 2;
  lockNut.position.x = outSign * (hw * 0.76);
  spinNode.add(lockNut);

  // Drilled ventilated brake rotor (glows cherry-orange under heavy braking!)
  const rotorMat = reg(
    new THREE.MeshStandardMaterial({
      map: textures.rotorMap,
      metalness: 0.82,
      roughness: 0.28,
      emissive: new THREE.Color('#ff3b00'),
      emissiveIntensity: 0,
    })
  );
  const rotor = new THREE.Mesh(
    reg(new THREE.CylinderGeometry(rRim * 0.78, rRim * 0.78, 0.026, 22)),
    rotorMat
  );
  rotor.rotation.z = Math.PI / 2;
  rotor.position.x = outSign * (hw * 0.34);
  spinNode.add(rotor);

  // Fixed Brembo-style 6-piston caliper (attached to suspNode so it never spins!)
  const caliper = new THREE.Mesh(
    reg(new THREE.BoxGeometry(0.085, 0.16, 0.09)),
    caliperMat
  );
  caliper.position.set(outSign * (hw * 0.42), 0.03, -rRim * 0.56);
  caliper.rotation.x = 0.2;
  suspNode.add(caliper);

  return { steerPivot, suspNode, spinNode, rotorMat, baseY: radius };
}

export function buildProceduralCarVisual(
  spec: CarSpec,
  paint: PaintFinish,
  textures: TextureLibrary,
  numberOverride?: string,
  isPlayer = false
): CarVisualHandle {
  const root = new THREE.Group();
  const chassis = new THREE.Group();
  root.add(chassis);

  const disposables: Array<{ dispose: () => void }> = [];
  const reg = <T extends { dispose: () => void }>(x: T): T => {
    disposables.push(x);
    return x;
  };

  // --- MATERIALS ---
  const bodyMat = reg(
    new THREE.MeshPhysicalMaterial({
      color: new THREE.Color(paint.hex),
      metalness: paint.metalness,
      roughness: paint.roughness,
      clearcoat: paint.clearcoat,
      clearcoatRoughness: 0.04,
      envMapIntensity: 1.48,
    })
  );
  const accentMat = reg(
    new THREE.MeshPhysicalMaterial({
      color: new THREE.Color(paint.accentHex),
      metalness: 0.3,
      roughness: 0.25,
      clearcoat: 0.9,
      clearcoatRoughness: 0.06,
    })
  );
  const carbonMat = reg(
    new THREE.MeshPhysicalMaterial({
      map: textures.carbonMap,
      bumpMap: textures.carbonBump,
      bumpScale: 0.008,
      color: '#22262d',
      metalness: 0.45,
      roughness: 0.32,
      clearcoat: 0.65,
      clearcoatRoughness: 0.14,
    })
  );
  const glassMat = reg(
    new THREE.MeshPhysicalMaterial({
      color: '#0b0f17',
      metalness: 0.25,
      roughness: 0.04,
      clearcoat: 1.0,
      clearcoatRoughness: 0.02,
      envMapIntensity: 1.8,
    })
  );
  const darkMat = reg(
    new THREE.MeshStandardMaterial({ color: '#101216', roughness: 0.85, metalness: 0.15 })
  );
  const caliperMat = reg(
    new THREE.MeshStandardMaterial({
      color: paint.caliperHex,
      metalness: 0.45,
      roughness: 0.3,
    })
  );
  const headlightMat = reg(
    new THREE.MeshStandardMaterial({
      color: '#f8fafc',
      emissive: '#e0f2fe',
      emissiveIntensity: 1.6,
      roughness: 0.1,
    })
  );
  const taillightMat = reg(
    new THREE.MeshStandardMaterial({
      color: '#450a0a',
      emissive: '#ef4444',
      emissiveIntensity: 1.1,
      roughness: 0.15,
    })
  );
  const reverseMat = reg(
    new THREE.MeshStandardMaterial({
      color: '#e5e7eb',
      emissive: '#ffffff',
      emissiveIntensity: 0,
      roughness: 0.2,
    })
  );
  const flameMat = reg(
    new THREE.MeshBasicMaterial({
      color: '#ff7b1a',
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
  );

  const L = spec.length;
  const W = spec.width;
  const hw = W * 0.5;
  const halfWb = spec.wheelbase * 0.5;

  // --- 1. GROUNDED CONTACT SHADOW ---
  const shadowPlane = new THREE.Mesh(
    reg(new THREE.PlaneGeometry(W * 1.38, L * 1.2)),
    reg(
      new THREE.MeshBasicMaterial({
        map: textures.contactShadowMap,
        transparent: true,
        opacity: 0.78,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
      })
    )
  );
  shadowPlane.rotation.x = -Math.PI / 2;
  shadowPlane.position.y = 0.028;
  shadowPlane.renderOrder = 1;
  root.add(shadowPlane);

  // --- 2. SCULPTED LOFTED LOWER BODY (smooth Catmull-Rom 28-station loft!) ---
  const denseBody = densifyStations(getBodyStations(spec.archetype), 3);
  const bodyMesh = new THREE.Mesh(reg(buildBodyGeometry(spec, denseBody)), bodyMat);
  bodyMesh.castShadow = true;
  bodyMesh.receiveShadow = true;
  chassis.add(bodyMesh);

  // Dark carbon flat undertray floor
  const floor = new THREE.Mesh(reg(new THREE.BoxGeometry(W * 0.88, 0.04, L * 0.94)), darkMat);
  floor.position.y = 0.1;
  chassis.add(floor);

  // Exact hood-surface-aligned racing stripe & carbon heat-extractor vent (zero buried clipping!)
  const stHoodRear = sampleStationAtZ(denseBody, 0.26);
  const stHoodFront = sampleStationAtZ(denseBody, 0.44);
  const hoodSlope = -Math.atan2(
    stHoodFront.yDeck - stHoodRear.yDeck,
    (stHoodFront.z - stHoodRear.z) * L
  );
  const hoodMid = sampleStationAtZ(denseBody, 0.35);
  const hoodStripe = new THREE.Mesh(reg(new THREE.BoxGeometry(0.16, 0.012, L * 0.22)), accentMat);
  hoodStripe.position.set(0, hoodMid.yDeck + 0.026, hoodMid.z * L);
  hoodStripe.rotation.x = hoodSlope;
  chassis.add(hoodStripe);

  const stVent = sampleStationAtZ(denseBody, 0.3);
  const hoodVent = new THREE.Mesh(reg(new THREE.BoxGeometry(0.66, 0.018, 0.34)), darkMat);
  hoodVent.position.set(0, stVent.yDeck + 0.026, stVent.z * L);
  hoodVent.rotation.x = hoodSlope * 0.82;
  chassis.add(hoodVent);

  // Slatted dark carbon rear engine-bay cooling louvers (signature GT3 / Supercar detail!)
  const louverGeo = reg(new THREE.BoxGeometry(W * 0.42, 0.014, 0.08));
  for (let i = 0; i < 4; i++) {
    const zf = -0.34 - i * 0.032;
    const stR = sampleStationAtZ(denseBody, zf);
    const lv = new THREE.Mesh(louverGeo, darkMat);
    lv.position.set(0, stR.yDeck + 0.028, zf * L);
    lv.rotation.x = -0.18;
    chassis.add(lv);
  }

  // Dark side air intakes (especially prominent on mid-engine gt3 & hyper)
  if (spec.archetype === 'gt3' || spec.archetype === 'centenario') {
    const intakeGeo = reg(new THREE.BoxGeometry(0.1, 0.28, 0.55));
    for (const sgn of [-1, 1]) {
      const intake = new THREE.Mesh(intakeGeo, darkMat);
      intake.position.set(sgn * (hw * 0.94), 0.48, -L * 0.14);
      intake.rotation.y = sgn * -0.14;
      chassis.add(intake);
    }
  }

  // Dark wheel-well recess liners
  const wellGeo = reg(new THREE.CylinderGeometry(spec.wheelRadiusR * 1.12, spec.wheelRadiusR * 1.12, 0.38, 16));
  wellGeo.rotateZ(Math.PI / 2);
  const wheelCoords: Array<[number, number, number]> = [
    [spec.trackWidthF * 0.44, spec.wheelRadiusF, halfWb],
    [-spec.trackWidthF * 0.44, spec.wheelRadiusF, halfWb],
    [spec.trackWidthR * 0.44, spec.wheelRadiusR, -halfWb],
    [-spec.trackWidthR * 0.44, spec.wheelRadiusR, -halfWb],
  ];
  for (const [wx, wy, wz] of wheelCoords) {
    const well = new THREE.Mesh(wellGeo, darkMat);
    well.position.set(wx, wy + 0.01, wz);
    chassis.add(well);
  }

  // --- 3. EXTERIOR GREENHOUSE / CANOPY (hidden in cockpit cam!) ---
  const exteriorCanopy = new THREE.Group();
  const cabinMesh = new THREE.Mesh(reg(buildCabinGeometry(spec)), glassMat);
  cabinMesh.castShadow = true;
  exteriorCanopy.add(cabinMesh);

  // Painted roof cap panel sitting flush on top of greenhouse
  const roofH = spec.height;
  const roofW =
    spec.archetype === 'centenario' ? W * 0.44 : (spec.archetype === 'm4csl' || spec.archetype === 'sl63') ? W * 0.58 : W * 0.5;
  const roofL = spec.archetype === 'm4csl' || spec.archetype === 'sl63' ? L * 0.28 : L * 0.23;
  const roofCap = new THREE.Mesh(reg(new THREE.BoxGeometry(roofW, 0.045, roofL)), bodyMat);
  roofCap.position.set(0, roofH + 0.01, spec.archetype === 'm4csl' || spec.archetype === 'sl63' ? -0.22 : -0.18);
  exteriorCanopy.add(roofCap);

  // Roof scoop for GT3 & Hypercar
  if (spec.archetype === 'centenario' || spec.archetype === 'gt3') {
    const scoop = new THREE.Mesh(reg(new THREE.BoxGeometry(0.24, 0.1, 0.48)), carbonMat);
    scoop.position.set(0, roofH + 0.06, -0.35);
    exteriorCanopy.add(scoop);
  }

  // Le Mans dorsal shark fin for Valhalla Hyper
  if (spec.archetype === 'centenario') {
    const finShape = new THREE.Shape();
    finShape.moveTo(0, 0);
    finShape.lineTo(1.25, 0);
    finShape.lineTo(1.25, 0.14);
    finShape.lineTo(0.12, 0.36);
    finShape.lineTo(0, 0.32);
    finShape.closePath();
    const finGeo = reg(new THREE.ExtrudeGeometry(finShape, { depth: 0.025, bevelEnabled: false }));
    finGeo.rotateY(Math.PI / 2);
    const fin = new THREE.Mesh(finGeo, carbonMat);
    fin.position.set(-0.0125, 0.72, -0.45);
    chassis.add(fin);
  }
  chassis.add(exteriorCanopy);

  // --- 4. COCKPIT INTERIOR (dash, A-pillars, rotating GT3 wheel + shift LEDs) ---
  const cockpitInterior = new THREE.Group();
  const dashY = spec.archetype === 'm4csl' || spec.archetype === 'sl63' ? 0.86 : 0.76;
  const dash = new THREE.Mesh(reg(new THREE.BoxGeometry(W * 0.66, 0.24, 0.52)), carbonMat);
  dash.position.set(0, dashY, 0.62);
  cockpitInterior.add(dash);

  // A-pillar frames for authentic cockpit view framing
  const pillarGeo = reg(new THREE.CylinderGeometry(0.028, 0.036, 0.72, 6));
  for (const sgn of [-1, 1]) {
    const ap = new THREE.Mesh(pillarGeo, darkMat);
    ap.position.set(sgn * (W * 0.31), dashY + 0.22, 0.56);
    ap.rotation.x = -0.82;
    ap.rotation.z = sgn * 0.24;
    cockpitInterior.add(ap);
  }

  // Rotating flat-bottom GT3 steering wheel
  const steeringWheel = new THREE.Group();
  const driverX = 0.32; // Left-hand drive (+X is left)
  steeringWheel.position.set(driverX, dashY + 0.1, 0.32);
  steeringWheel.rotation.x = 0.25;
  const rim = new THREE.Mesh(
    reg(new THREE.TorusGeometry(0.145, 0.019, 8, 20)),
    reg(new THREE.MeshStandardMaterial({ color: '#14161a', roughness: 0.9 }))
  );
  const centerHub = new THREE.Mesh(reg(new THREE.BoxGeometry(0.18, 0.08, 0.035)), carbonMat);
  const topMarker = new THREE.Mesh(
    reg(new THREE.BoxGeometry(0.02, 0.042, 0.042)),
    reg(new THREE.MeshBasicMaterial({ color: '#ef4444' }))
  );
  topMarker.position.y = 0.145;
  steeringWheel.add(rim, centerHub, topMarker);

  // 7 tiny glowing RPM shift LEDs atop steering wheel!
  const wheelLedMats: THREE.MeshBasicMaterial[] = [];
  for (let i = 0; i < 7; i++) {
    const lm = reg(new THREE.MeshBasicMaterial({ color: '#111111' }));
    wheelLedMats.push(lm);
    const led = new THREE.Mesh(reg(new THREE.BoxGeometry(0.014, 0.01, 0.01)), lm);
    led.position.set((i - 3) * 0.02, 0.052, -0.02);
    steeringWheel.add(led);
  }
  cockpitInterior.add(steeringWheel);
  cockpitInterior.visible = false;
  chassis.add(cockpitInterior);

  // --- 5. FRONT CARBON SPLITTER, GRILLE & HEADLIGHTS ---
  const splitter = new THREE.Mesh(
    reg(new THREE.BoxGeometry(W * 0.98, 0.035, 0.42)),
    carbonMat
  );
  splitter.position.set(0, 0.105, L * 0.48);
  splitter.castShadow = true;
  chassis.add(splitter);

  // Side aerodynamic canards
  const canardGeo = reg(new THREE.BoxGeometry(0.09, 0.018, 0.24));
  for (const sgn of [-1, 1]) {
    const c = new THREE.Mesh(canardGeo, carbonMat);
    c.position.set(sgn * (hw * 0.96), 0.24, L * 0.43);
    c.rotation.x = 0.25;
    c.rotation.z = sgn * 0.15;
    chassis.add(c);
  }

  // Front radiator intake grille
  const grilleH = spec.archetype === 'm4csl' || spec.archetype === 'sl63' ? 0.24 : 0.15;
  const grille = new THREE.Mesh(reg(new THREE.BoxGeometry(W * 0.62, grilleH, 0.08)), darkMat);
  grille.position.set(0, 0.24, L * 0.495);
  chassis.add(grille);

  // Headlights & crisp signature DRL blades aligned directly to exact lofted nose surface
  const stNose = sampleStationAtZ(denseBody, 0.465);
  const hlY = stNose.yBelt + 0.025;
  const hlZ = L * 0.472;
  for (const sgn of [-1, 1]) {
    const housing = new THREE.Mesh(
      reg(
        spec.archetype === 'p911'
          ? new THREE.CylinderGeometry(0.11, 0.13, 0.08, 14)
          : new THREE.BoxGeometry(0.32, 0.09, 0.24)
      ),
      darkMat
    );
    housing.position.set(sgn * (hw * 0.66), hlY, hlZ);
    if (spec.archetype === 'p911') {
      housing.rotation.x = Math.PI / 2 - 0.55;
    } else {
      housing.rotation.y = sgn * -0.28;
      housing.rotation.x = 0.35;
    }
    chassis.add(housing);

    const drl = new THREE.Mesh(
      reg(
        spec.archetype === 'p911'
          ? new THREE.RingGeometry(0.06, 0.095, 16)
          : new THREE.BoxGeometry(0.3, 0.032, 0.06)
      ),
      headlightMat
    );
    drl.position.set(sgn * (hw * 0.66), hlY + 0.015, hlZ + 0.095);
    if (spec.archetype === 'p911') {
      drl.rotation.x = -0.55;
      drl.rotation.y = sgn * 0.18;
    } else {
      drl.rotation.y = sgn * -0.28;
    }
    chassis.add(drl);
  }

  // Optional subtle additive headlight beam cones for player at dusk/golden
  const headlightBeams: THREE.Mesh[] = [];
  if (isPlayer) {
    const beamGeo = reg(new THREE.ConeGeometry(2.6, 26, 16, 1, true));
    beamGeo.rotateX(Math.PI / 2);
    beamGeo.translate(0, 0, 13);
    const beamMat = reg(
      new THREE.MeshBasicMaterial({
        color: '#fff6e5',
        transparent: true,
        opacity: 0.055,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      })
    );
    for (const sgn of [-1, 1]) {
      const b = new THREE.Mesh(beamGeo, beamMat);
      b.position.set(sgn * (hw * 0.62), hlY, L * 0.5);
      b.rotation.x = 0.035;
      b.visible = false;
      chassis.add(b);
      headlightBeams.push(b);
    }
  }

  // --- 6. SIDE SKIRTS, MIRRORS & DOOR NUMBER PLATES ---
  const skirtGeo = reg(new THREE.BoxGeometry(0.14, 0.04, spec.wheelbase * 0.72));
  const mirrorArmGeo = reg(new THREE.BoxGeometry(0.14, 0.03, 0.06));
  const mirrorCapGeo = reg(new THREE.BoxGeometry(0.15, 0.075, 0.14));
  const numPlateMat = reg(
    new THREE.MeshStandardMaterial({
      map: textures.getNumberPlate(numberOverride ?? spec.number, paint.accentHex),
      roughness: 0.35,
    })
  );
  const plateGeo = reg(new THREE.PlaneGeometry(0.36, 0.36));

  for (const sgn of [-1, 1]) {
    const skirt = new THREE.Mesh(skirtGeo, carbonMat);
    skirt.position.set(sgn * (hw * 0.96), 0.115, 0);
    chassis.add(skirt);

    const arm = new THREE.Mesh(mirrorArmGeo, carbonMat);
    arm.position.set(sgn * (hw * 0.88), dashY + 0.06, 0.66);
    const cap = new THREE.Mesh(mirrorCapGeo, carbonMat);
    cap.position.set(sgn * (hw * 0.96), dashY + 0.09, 0.65);
    chassis.add(arm, cap);

    const stDoor = sampleStationAtZ(denseBody, 0.02);
    const doorX = Math.max(stDoor.wLow, stDoor.wBelt) * hw + 0.024;
    const plate = new THREE.Mesh(plateGeo, numPlateMat);
    plate.position.set(sgn * doorX, (stDoor.yLow + stDoor.yBelt) * 0.48, 0.08);
    plate.rotation.y = sgn * (Math.PI / 2);
    chassis.add(plate);
  }

  // --- 7. REAR FASCIA, DIFFUSER, TAILLIGHTS, EXHAUSTS & GT3 WING ---
  const rearZ = -L * 0.5;
  const tlY = spec.archetype === 'm4csl' || spec.archetype === 'sl63' ? 0.72 : spec.archetype === 'centenario' ? 0.58 : 0.66;
  const rearGrille = new THREE.Mesh(reg(new THREE.BoxGeometry(W * 0.8, 0.24, 0.06)), darkMat);
  rearGrille.position.set(0, tlY - 0.04, rearZ + 0.01);
  chassis.add(rearGrille);

  // Archetype-authentic signature taillights!
  if (spec.archetype === 'm4csl' || spec.archetype === 'sl63') {
    // Iconic quad circular GT-R afterburner rings!
    const ringGeo = reg(new THREE.TorusGeometry(0.068, 0.02, 8, 20));
    for (const sgn of [-1, 1]) {
      const outer = new THREE.Mesh(ringGeo, taillightMat);
      outer.position.set(sgn * (hw * 0.68), tlY, rearZ - 0.018);
      const inner = new THREE.Mesh(ringGeo, taillightMat);
      inner.scale.setScalar(0.82);
      inner.position.set(sgn * (hw * 0.48), tlY, rearZ - 0.018);
      chassis.add(outer, inner);
    }
  } else if (spec.archetype === 'p911') {
    // Sleek full-width 911R OLED light bar!
    const bar = new THREE.Mesh(reg(new THREE.BoxGeometry(W * 0.78, 0.042, 0.04)), taillightMat);
    bar.position.set(0, tlY + 0.02, rearZ - 0.012);
    chassis.add(bar);
  } else {
    // Razor-sharp wide twin OLED blades (Korsa V10 & Valhalla)
    for (const sgn of [-1, 1]) {
      const blade = new THREE.Mesh(reg(new THREE.BoxGeometry(0.48, 0.052, 0.045)), taillightMat);
      blade.position.set(sgn * (hw * 0.56), tlY + 0.01, rearZ - 0.012);
      blade.rotation.z = sgn * 0.06;
      chassis.add(blade);
    }
  }

  // Center F1/GT3 rain/third brake light
  const centerBrake = new THREE.Mesh(reg(new THREE.BoxGeometry(0.11, 0.075, 0.035)), taillightMat);
  centerBrake.position.set(0, 0.28, rearZ - 0.018);
  chassis.add(centerBrake);

  // Subtle crimson FIA rear tow-hook ring
  const towHook = new THREE.Mesh(
    reg(new THREE.TorusGeometry(0.038, 0.009, 6, 14)),
    reg(new THREE.MeshStandardMaterial({ color: '#ef4444', roughness: 0.35, metalness: 0.5 }))
  );
  towHook.position.set(-0.38, 0.36, rearZ - 0.05);
  chassis.add(towHook);

  // Soft additive taillight bloom + red tarmac bounce glow under braking
  const brakeGlowMat = reg(
    new THREE.MeshBasicMaterial({
      map: textures.particleSoftMap,
      color: '#ff1e2d',
      transparent: true,
      opacity: 0.12,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
  );
  const tailBloom = new THREE.Mesh(reg(new THREE.PlaneGeometry(W * 1.15, 0.72)), brakeGlowMat);
  tailBloom.position.set(0, tlY, rearZ - 0.06);
  chassis.add(tailBloom);
  const tarmacBounce = new THREE.Mesh(reg(new THREE.PlaneGeometry(W * 1.5, 2.2)), brakeGlowMat);
  tarmacBounce.rotation.x = -Math.PI / 2;
  tarmacBounce.position.set(0, 0.045, rearZ - 1.05);
  chassis.add(tarmacBounce);

  // Reverse light bar
  const revLight = new THREE.Mesh(reg(new THREE.BoxGeometry(0.18, 0.032, 0.03)), reverseMat);
  revLight.position.set(0, tlY - 0.14, rearZ - 0.012);
  chassis.add(revLight);

  // Aggressive multi-fin rear carbon diffuser
  const diffBase = new THREE.Mesh(reg(new THREE.BoxGeometry(W * 0.78, 0.16, 0.34)), carbonMat);
  diffBase.position.set(0, 0.19, rearZ + 0.14);
  diffBase.rotation.x = 0.26;
  chassis.add(diffBase);
  const finGeo = reg(new THREE.BoxGeometry(0.022, 0.17, 0.36));
  for (const fx of [-0.52, -0.26, 0.26, 0.52]) {
    const df = new THREE.Mesh(finGeo, carbonMat);
    df.position.set(fx, 0.18, rearZ + 0.12);
    df.rotation.x = 0.26;
    chassis.add(df);
  }

  // Brushed titanium exhaust tips + dynamic backfire flame cones
  const exhaustMat = reg(
    new THREE.MeshStandardMaterial({ color: '#9ca3af', metalness: 0.92, roughness: 0.22 })
  );
  const pipeGeo = reg(new THREE.CylinderGeometry(0.048, 0.052, 0.18, 12));
  pipeGeo.rotateX(Math.PI / 2);
  const flameGeo = reg(new THREE.ConeGeometry(0.075, 0.48, 10));
  flameGeo.rotateX(-Math.PI / 2);
  flameGeo.translate(0, 0, -0.24);
  const exhaustXs =
    spec.archetype === 'm4csl' || spec.archetype === 'sl63' ? [-0.62, -0.5, 0.5, 0.62] : [-0.14, 0.14];
  const flameMeshes: THREE.Mesh[] = [];
  for (const ex of exhaustXs) {
    const pipe = new THREE.Mesh(pipeGeo, exhaustMat);
    pipe.position.set(ex, 0.34, rearZ - 0.02);
    chassis.add(pipe);
    const fl = new THREE.Mesh(flameGeo, flameMat);
    fl.position.set(ex, 0.34, rearZ - 0.1);
    chassis.add(fl);
    flameMeshes.push(fl);
  }

  // Swan-neck carbon GT3 rear wing
  const wingW = spec.archetype === 'centenario' ? W * 1.0 : W * 0.92;
  const wingY = spec.archetype === 'm4csl' || spec.archetype === 'sl63' ? 1.16 : spec.archetype === 'centenario' ? 1.02 : 1.08;
  const wingZ = rearZ + 0.14;
  const wingBlade = new THREE.Mesh(reg(new THREE.BoxGeometry(wingW, 0.036, 0.3)), carbonMat);
  wingBlade.position.set(0, wingY, wingZ);
  wingBlade.rotation.x = 0.14;
  wingBlade.castShadow = true;
  chassis.add(wingBlade);

  const endPlateGeo = reg(new THREE.BoxGeometry(0.025, 0.24, 0.38));
  const strutGeo = reg(new THREE.BoxGeometry(0.03, wingY - 0.72, 0.16));
  for (const sgn of [-1, 1]) {
    const ep = new THREE.Mesh(endPlateGeo, accentMat);
    ep.position.set(sgn * (wingW * 0.5), wingY - 0.02, wingZ);
    chassis.add(ep);
    const strut = new THREE.Mesh(strutGeo, carbonMat);
    strut.position.set(sgn * 0.34, (wingY + 0.72) * 0.5, wingZ + 0.08);
    strut.rotation.x = -0.22;
    chassis.add(strut);
  }

  // --- 8. FOUR DETAILED MULTI-PART WHEELS (FL=0, FR=1, RL=2, RR=3) ---
  const wheelDefs: Array<{ x: number; z: number; r: number; w: number; left: boolean }> = [
    { x: spec.trackWidthF * 0.5, z: halfWb, r: spec.wheelRadiusF, w: spec.wheelWidthF, left: true },
    { x: -spec.trackWidthF * 0.5, z: halfWb, r: spec.wheelRadiusF, w: spec.wheelWidthF, left: false },
    { x: spec.trackWidthR * 0.5, z: -halfWb, r: spec.wheelRadiusR, w: spec.wheelWidthR, left: true },
    { x: -spec.trackWidthR * 0.5, z: -halfWb, r: spec.wheelRadiusR, w: spec.wheelWidthR, left: false },
  ];
  const wheels = wheelDefs.map((wd) => {
    const wa = buildWheelMesh(wd.r, wd.w, wd.left, textures, caliperMat, disposables);
    wa.steerPivot.position.set(wd.x, wd.r, wd.z);
    // Subtle realistic GT3 negative camber (-2.2° front, -1.5° rear)
    wa.suspNode.rotation.z = (wd.left ? -1 : 1) * (wd.z > 0 ? 0.038 : 0.026);
    root.add(wa.steerPivot);
    return wa;
  });

  const setPaint = (newPaint: PaintFinish, num?: string) => {
    bodyMat.color.set(newPaint.hex);
    baseColor.copy(bodyMat.color);
    bodyMat.metalness = newPaint.metalness;
    bodyMat.roughness = newPaint.roughness;
    bodyMat.clearcoat = newPaint.clearcoat;
    accentMat.color.set(newPaint.accentHex);
    caliperMat.color.set(newPaint.caliperHex);
    numPlateMat.map = textures.getNumberPlate(num ?? numberOverride ?? spec.number, newPaint.accentHex);
    numPlateMat.needsUpdate = true;
  };

  const setCockpitVisibility = (isCockpit: boolean) => {
    exteriorCanopy.visible = !isCockpit;
    cockpitInterior.visible = isCockpit;
  };

  const mudColor = new THREE.Color('#5a4a35');
  const baseColor = bodyMat.color.clone();
  const baseRough = bodyMat.roughness;
  const update: CarVisualHandle['update'] = ({
    wheels: wTel,
    pitch,
    roll,
    heave,
    brake,
    headlightsOn,
    steerAngle,
    rpmRatio,
    backfire,
    reverse,
    dirt = 0,
  }) => {
    // Mud/dust coating from off-track excursions
    bodyMat.color.copy(baseColor).lerp(mudColor, dirt * 0.5);
    bodyMat.roughness = Math.min(0.8, baseRough + dirt * 0.24);

    // Dynamic suspension pitch/roll/heave on sprung chassis
    chassis.rotation.x = pitch;
    chassis.rotation.z = roll;
    chassis.position.y = heave;

    // 4 wheels: spin, steer, vertical suspension deflection, and glowing hot brake rotors!
    for (let i = 0; i < 4; i++) {
      const wa = wheels[i];
      const wt = wTel[i];
      if (!wt) continue;
      wa.steerPivot.rotation.y = wt.steerAngle;
      wa.suspNode.position.y = wt.compression;
      wa.spinNode.rotation.x = wt.spinAngle;
      // Glow cherry-orange above 320°C
      const glow = THREE.MathUtils.clamp((wt.brakeTempC - 300) / 480, 0, 1);
      wa.rotorMat.emissiveIntensity = glow * glow * 3.8;
    }

    // Reactive brake lights, bloom glow & headlights
    const baseTail = headlightsOn ? 1.85 : 0.75;
    taillightMat.emissiveIntensity = baseTail + brake * 5.2;
    brakeGlowMat.opacity = (headlightsOn ? 0.16 : 0.04) + brake * (headlightsOn ? 0.52 : 0.34);
    headlightMat.emissiveIntensity = headlightsOn ? 4.2 : 1.5;
    reverseMat.emissiveIntensity = reverse ? 3.5 : 0;
    for (const b of headlightBeams) {
      b.visible = headlightsOn;
    }

    // Exhaust backfire pop flame
    flameMat.opacity = backfire;
    if (backfire > 0.02) {
      const sc = 0.7 + backfire * 0.7;
      for (const fl of flameMeshes) {
        fl.visible = true;
        fl.scale.set(sc, sc, 0.7 + Math.random() * 0.8);
      }
    } else {
      for (const fl of flameMeshes) fl.visible = false;
    }

    // Cockpit steering wheel rotation & live RPM shift LEDs
    if (cockpitInterior.visible) {
      steeringWheel.rotation.z = -steerAngle * 3.2;
      for (let i = 0; i < 7; i++) {
        const thresh = 0.62 + (i / 6) * 0.34;
        if (rpmRatio >= thresh) {
          wheelLedMats[i].color.set(i < 3 ? '#22c55e' : i < 5 ? '#f59e0b' : '#ef4444');
        } else {
          wheelLedMats[i].color.set('#14161a');
        }
      }
    }
  };

  return {
    root,
    chassis,
    setPaint,
    setCockpitVisibility,
    update,
    dispose: () => {
      for (const d of disposables) d.dispose();
    },
  };
}
