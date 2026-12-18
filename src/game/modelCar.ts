/// <reference types="vite/client" />
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import ferrariUrl from '../assets/ferrari-458.glb?url';
import f40Url from '../assets/ferrari-f40.glb?url';
import gtrUrl from '../assets/nissan-gtr-r35.glb?url';
import c8Url from '../assets/corvette-c8.glb?url';
import bmwUrl from '../assets/bmw-m4-csl.glb?url';
import porscheUrl from '../assets/porsche-911.glb?url';
import mercedesUrl from '../assets/mercedes-sl63.glb?url';
import lamboUrl from '../assets/lamborghini-centenario.glb?url';
import aoUrl from '../assets/ferrari_ao.png?url';
import { buildProceduralCarVisual, type CarVisualHandle } from './carMesh';
import type { TextureLibrary } from './textures';
import { SOFT_BODY_X as NX, SOFT_BODY_Y as NY, SOFT_BODY_Z as NZ, SOFT_BODY_NODES as NODE_COUNT } from './softBody';
import type { SoftBodyState } from './softBody';
import type { CarArchetype, CarSpec, DamageState, PaintFinish } from './types';

/**
 * Photorealistic multi-model vehicle loader & real-time 3D soft-body FFD damage.
 *
 * All 5 models are Meshopt + WebP optimized and bundled offline:
 *  - Ferrari 458 Italia            — vicent091036      (CC BY 4.0)
 *  - BMW m4 CSL 2023               — Black Snow        (CC BY 4.0)
 *  - (FREE) Porsche 911 Carrera 4S — Lionsharp Studios (CC BY-SA 4.0)
 *  - Mersedes-Benz SL63 AMG [Free] — Black Snow        (CC BY 4.0)
 *  - Lamborghini Centenario LP-770 — SDC PERFORMANCE   (CC BY 4.0)
 */

type WheelId = 'fl' | 'fr' | 'rl' | 'rr';
const WHEEL_IDS: WheelId[] = ['fl', 'fr', 'rl', 'rr'];

type PartRole =
  | 'body'
  | 'accent'
  | 'glassTinted'
  | 'glassClear'
  | 'frontLight'
  | 'rearLight'
  | 'brakeTexLight'
  | 'other';

interface ModelConfig {
  url: string;
  forwardSign: 1 | -1; // -1 rotates model 180 deg around +Y so nose faces +Z
  hide: string[];
  wheelAncestors: string[]; // exact Three.js node names whose subtree belongs to a wheel corner
  axlePaired?: boolean; // split geometry across X=0 into L/R wheels
  quadrantSplitMats?: string[]; // material names whose meshes merge all 4 wheels (split by quadrant)
  straightenFrontWheels?: boolean; // undo baked pre-steered yaw on front wheels (Porsche 911)
  caliperNameRx?: RegExp; // meshes that steer with wheel without spinning
  paintMats: string[];
  accentMats: string[];
  frontLightMats: string[];
  frontLightColor?: string;
  rearLightMats: string[];
  glassMats: string[];
  clearLensNodeRx?: RegExp; // headlight/taillight lens covers stay crystal clear instead of smoked
  clearLensMats?: string[];
  useFerrariAo?: boolean;
  preservePaintMap?: boolean; // keep woven carbon texture map on Centenario Carbon_R
  gt3Wing: boolean; // sleek sculpted airfoil GT3 wing fitted strictly to actual rear decklid
  defaultCaliperHex: string;
}

const MODEL_CONFIGS: Record<CarArchetype, ModelConfig> = {
  gt3: {
    url: ferrariUrl,
    forwardSign: -1,
    hide: [],
    wheelAncestors: ['wheel_fl', 'wheel_fr', 'wheel_rl', 'wheel_rr'],
    caliperNameRx: /^brake/i,
    paintMats: ['Body_Color'],
    accentMats: [],
    frontLightMats: ['Projector_Glass', 'Turn_Signal_LED'],
    frontLightColor: '#f0f7ff',
    rearLightMats: ['Taillight_Glass'],
    glassMats: ['Glass_Gray'],
    useFerrariAo: true,
    gt3Wing: true,
    defaultCaliperHex: '#facc15',
  },
  m4csl: {
    url: bmwUrl,
    forwardSign: 1,
    hide: ['M4xNME_unused'],
    wheelAncestors: [
      'M4xNME_wheels_enkeif',
      'M4xNME_wheels_enkeif001',
      'M4xNME_wheels_enkeif002',
      'M4xNME_wheels_enkeif003',
      'Object_4001',
      'Object_4002',
      'Object_4003',
      'Object_4004',
      'amdb11_brakedisc_FR001',
      'amdb11_brakedisc_FR002',
      'amdb11_brakedisc_FR003',
      'amdb11_brakedisc_FR004',
    ],
    caliperNameRx: /caliper|misc_chrome/i,
    paintMats: ['M4xNME_Paint'],
    accentMats: ['M4xNME_Paint2', 'M4xNME_Paint2.002'],
    frontLightMats: ['M4xNME_runningY', 'M4xNME_highbeam'],
    frontLightColor: '#ffd23a',
    rearLightMats: ['M4xNME_brake', 'M4xNME_brake.002', 'M4xNME_LS8.001', 'M4xNME_taillight_top.001'],
    glassMats: ['M4xNME_GlassClear', 'M4xNME_GlassClear.004'],
    clearLensNodeRx: /headlightglass|taillightglass/i,
    gt3Wing: true,
    defaultCaliperHex: '#dc2626',
  },
  p911: {
    url: porscheUrl,
    forwardSign: 1,
    hide: ['Plane', 'Plane_0', 'boot011', 'boot011_0', 'boot011_0_1'],
    wheelAncestors: ['Cylinder000', 'Cylinder001'],
    axlePaired: true,
    straightenFrontWheels: true,
    caliperNameRx: /Cylinder00[01]_3/i,
    paintMats: ['paint'],
    accentMats: [],
    frontLightMats: ['lights'],
    frontLightColor: '#f0f7ff',
    rearLightMats: [],
    glassMats: ['window'],
    clearLensMats: ['glass'],
    gt3Wing: false,
    defaultCaliperHex: '#eab308',
  },
  sl63: {
    url: mercedesUrl,
    forwardSign: 1,
    hide: [],
    wheelAncestors: [
      'SL63_wheel',
      'SL63_wheel001',
      'SL63_wheel002',
      'SL63_wheel003',
      'Object_4001',
      'Object_4002',
      'Object_4003',
      'Object_4004',
      'amdb11_brakedisc_FR001',
      'amdb11_brakedisc_FR002',
      'amdb11_brakedisc_FR003',
      'amdb11_brakedisc_FR004',
    ],
    caliperNameRx: /caliper|misc_chrome/i,
    paintMats: ['SL63_paint'],
    accentMats: [],
    frontLightMats: ['SL63_lowbeams-F.001', 'SL63_runninglight-Fr', 'SL63_runninglight-Fl'],
    frontLightColor: '#f0f7ff',
    rearLightMats: ['SL63_brakelight', 'SL63_runninglight-R', 'SL63_beams-R'],
    glassMats: ['SL63_tinted-glass'],
    clearLensMats: ['SL63_tinted-glass.001'],
    clearLensNodeRx: /headlight|taillight/i,
    gt3Wing: false,
    defaultCaliperHex: '#f59e0b',
  },
  f40: {
    url: f40Url,
    forwardSign: 1,
    hide: [],
    wheelAncestors: ['Object_37', 'Object_38', 'Object_39', 'Object_40'],
    quadrantSplitMats: ['F40_Rrims', 'F40_Brake'],
    caliperNameRx: /nevermatchcaliper/i,
    paintMats: ['material'],
    accentMats: [],
    frontLightMats: ['super_headlight', 'F40_Headlights'],
    frontLightColor: '#f0f7ff',
    rearLightMats: ['super_brakelight'],
    glassMats: ['F40_Glass', 'F40_Glass.001', 'F40_Window'],
    clearLensMats: ['F40_Window.001'],
    gt3Wing: false,
    defaultCaliperHex: '#eab308',
  },
  gtr35: {
    url: gtrUrl,
    forwardSign: 1,
    hide: [],
    wheelAncestors: [],
    quadrantSplitMats: ['r35_wheel_05a'],
    paintMats: ['PaletteMaterial001'],
    accentMats: [],
    frontLightMats: ['r35_highbeam'],
    frontLightColor: '#f0f7ff',
    rearLightMats: ['r35_taillight_2017'],
    glassMats: ['PaletteMaterial004'],
    gt3Wing: false,
    defaultCaliperHex: '#dc2626',
  },
  corvette: {
    url: c8Url,
    forwardSign: -1,
    hide: [],
    wheelAncestors: [],
    quadrantSplitMats: ['Tire_Treads', 'Tire_Sidewall', 'Brake_Disc', 'material', 'Misc_2'],
    caliperNameRx: /Misc_2|caliper/i,
    paintMats: ['PaletteMaterial001'],
    accentMats: [],
    frontLightMats: ['Lights', 'Headlights'],
    frontLightColor: '#f0f7ff',
    rearLightMats: [],
    glassMats: ['PaletteMaterial003'],
    gt3Wing: false,
    defaultCaliperHex: '#dc2626',
  },
  centenario: {
    url: lamboUrl,
    forwardSign: 1,
    hide: ['<Wheel001_1', 'Wheel001_1', '<Wheel.001_1'],
    wheelAncestors: ['<Wheel_0', '<Wheel003_2', '<Wheel002_3'],
    axlePaired: true,
    paintMats: ['Carbon_R'],
    accentMats: ['Material'],
    frontLightMats: ['LIGT_BLC'],
    frontLightColor: '#f5faff',
    rearLightMats: ['LIGT_RED'],
    glassMats: ['Glass', 'material_31'],
    clearLensMats: ['GLS_AR'],
    preservePaintMap: true,
    gt3Wing: false,
    defaultCaliperHex: '#facc15',
  },
};

export function effectiveDims(spec: CarSpec): { length: number; width: number; height: number } {
  return { length: spec.length, width: spec.width, height: spec.height };
}

export function withEffectiveDims(spec: CarSpec): CarSpec {
  return { ...spec };
}

interface WheelPart {
  geo: THREE.BufferGeometry;
  mat: THREE.Material;
  isCaliper: boolean;
}

interface WheelSlot {
  center: THREE.Vector3; // model units, car frame (+Z fwd, +X left, +Y up)
  parts: WheelPart[];
}

interface BodyPart {
  geo: THREE.BufferGeometry;
  mat: THREE.Material;
  role: PartRole;
  deformable: boolean;
}

interface Template {
  size: THREE.Vector3;
  bodyBox: THREE.Box3; // min/max of centered body in model units (excluding mirrors where possible)
  minY: number; // lowest tire point in model units (grounded to 0)
  maxY: number;
  deckWidth: number; // actual rear fender-to-fender width (excludes mirrors!)
  deckTopY: number; // actual rear decklid top Y for mounting GT3 wing flush
  wheelSlots: Record<WheelId, WheelSlot>;
  bodyParts: BodyPart[];
  paintMap: THREE.Texture | null;
  paintNormalMap: THREE.Texture | null;
}

const templateCache = new Map<CarArchetype, Promise<Template | null>>();
let aoTexture: THREE.Texture | null = null;
let sharedLoader: GLTFLoader | null = null;

async function getLoader(): Promise<GLTFLoader> {
  if (sharedLoader) return sharedLoader;
  await MeshoptDecoder.ready;
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  sharedLoader = loader;
  return loader;
}

function getMatName(mat: THREE.Material | THREE.Material[]): string {
  const m = Array.isArray(mat) ? mat[0] : mat;
  return m?.name ?? '';
}

function isHiddenObject(o: THREE.Object3D, hideSet: Set<string>): boolean {
  for (let p: THREE.Object3D | null = o; p; p = p.parent) {
    if (hideSet.has(p.name)) return true;
  }
  return false;
}

/**
 * Unpacks quantized / interleaved attributes (from Meshopt + KHR_mesh_quantization)
 * into plain Float32Array BufferAttributes so transforms & soft-body deformations never overflow.
 */
function dequantizeGeometry(geo: THREE.BufferGeometry): void {
  const fix = (name: 'position' | 'normal' | 'uv', size: number) => {
    const a = geo.attributes[name];
    if (!a) return;
    if (a.array instanceof Float32Array && !a.normalized && !('isInterleavedBufferAttribute' in a)) return;
    const out = new Float32Array(a.count * size);
    for (let i = 0; i < a.count; i++) {
      out[i * size] = a.getX(i);
      out[i * size + 1] = a.getY(i);
      if (size === 3) out[i * size + 2] = a.getZ(i);
    }
    geo.setAttribute(name, new THREE.BufferAttribute(out, size));
  };
  fix('position', 3);
  fix('normal', 3);
  fix('uv', 2);
}

/** Splits an axle-paired wheel geometry across X = 0 into independent left & right geometries. */
function splitGeometryByX(geo: THREE.BufferGeometry): {
  left: THREE.BufferGeometry | null;
  right: THREE.BufferGeometry | null;
} {
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const norm = geo.attributes.normal as THREE.BufferAttribute | undefined;
  const uv = geo.attributes.uv as THREE.BufferAttribute | undefined;
  const idx = geo.index;
  const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);

  const lPos: number[] = [];
  const rPos: number[] = [];
  const lNorm: number[] = [];
  const rNorm: number[] = [];
  const lUv: number[] = [];
  const rUv: number[] = [];

  for (let t = 0; t < triCount; t++) {
    const i0 = idx ? idx.getX(t * 3) : t * 3;
    const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
    const cx = (pos.getX(i0) + pos.getX(i1) + pos.getX(i2)) / 3;
    const isLeft = cx >= 0;
    const pArr = isLeft ? lPos : rPos;
    const nArr = isLeft ? lNorm : rNorm;
    const uArr = isLeft ? lUv : rUv;
    for (const vi of [i0, i1, i2]) {
      pArr.push(pos.getX(vi), pos.getY(vi), pos.getZ(vi));
      if (norm) nArr.push(norm.getX(vi), norm.getY(vi), norm.getZ(vi));
      if (uv) uArr.push(uv.getX(vi), uv.getY(vi));
    }
  }

  const mkGeo = (pA: number[], nA: number[], uA: number[]): THREE.BufferGeometry | null => {
    if (pA.length === 0) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pA, 3));
    if (nA.length === pA.length) g.setAttribute('normal', new THREE.Float32BufferAttribute(nA, 3));
    else g.computeVertexNormals();
    if (uA.length === (pA.length / 3) * 2) g.setAttribute('uv', new THREE.Float32BufferAttribute(uA, 2));
    return g;
  };

  return { left: mkGeo(lPos, lNorm, lUv), right: mkGeo(rPos, rNorm, rUv) };
}

/** Splits a merged four-wheel mesh into FL/FR/RL/RR by triangle centroid quadrant. */
function splitGeometryByQuadrant(
  geo: THREE.BufferGeometry,
  midX: number,
  midZ: number
): Record<WheelId, THREE.BufferGeometry | null> {
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const norm = geo.attributes.normal as THREE.BufferAttribute | undefined;
  const uv = geo.attributes.uv as THREE.BufferAttribute | undefined;
  const idx = geo.index;
  const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);

  const buckets: Record<WheelId, { p: number[]; n: number[]; u: number[] }> = {
    fl: { p: [], n: [], u: [] },
    fr: { p: [], n: [], u: [] },
    rl: { p: [], n: [], u: [] },
    rr: { p: [], n: [], u: [] },
  };

  for (let t = 0; t < triCount; t++) {
    const i0 = idx ? idx.getX(t * 3) : t * 3;
    const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
    const cx = (pos.getX(i0) + pos.getX(i1) + pos.getX(i2)) / 3;
    const cz = (pos.getZ(i0) + pos.getZ(i1) + pos.getZ(i2)) / 3;
    const slot: WheelId =
      cz >= midZ ? (cx >= midX ? 'fl' : 'fr') : cx >= midX ? 'rl' : 'rr';
    const b = buckets[slot];
    for (const vi of [i0, i1, i2]) {
      b.p.push(pos.getX(vi), pos.getY(vi), pos.getZ(vi));
      if (norm) b.n.push(norm.getX(vi), norm.getY(vi), norm.getZ(vi));
      if (uv) b.u.push(uv.getX(vi), uv.getY(vi));
    }
  }

  const mkGeo = (b: { p: number[]; n: number[]; u: number[] }): THREE.BufferGeometry | null => {
    if (b.p.length === 0) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(b.p, 3));
    if (b.n.length === b.p.length) g.setAttribute('normal', new THREE.Float32BufferAttribute(b.n, 3));
    else g.computeVertexNormals();
    if (b.u.length === (b.p.length / 3) * 2) g.setAttribute('uv', new THREE.Float32BufferAttribute(b.u, 2));
    return g;
  };

  return {
    fl: mkGeo(buckets.fl),
    fr: mkGeo(buckets.fr),
    rl: mkGeo(buckets.rl),
    rr: mkGeo(buckets.rr),
  };
}

/**
 * Calibrates legacy / Sketchfab-exported PBR materials so every car has authentic
 * alloy rims, matte rubber tires, satin black trim, chrome badges, and zero
 * mirror-chrome artifacts or transmission render passes.
 */
function calibrateRawMaterial(
  src: THREE.Material | THREE.Material[],
  archetype: CarArchetype,
  meshName: string,
  cache: Map<string, THREE.Material>
): THREE.Material {
  const base = Array.isArray(src) ? src[0] : src;
  const matName = base?.name ?? '';
  const isSteerRed = archetype === 'gt3' && meshName === 'steering_red_lights';
  const key = `${archetype}|${matName}|${isSteerRed ? 'sr' : ''}`;
  const hit = cache.get(key);
  if (hit) return hit;

  const s = base as THREE.MeshPhysicalMaterial;
  const m = new THREE.MeshPhysicalMaterial({
    name: matName,
    color: s?.color ? s.color.clone() : new THREE.Color('#808080'),
    metalness: typeof s?.metalness === 'number' ? s.metalness : 0.2,
    roughness: typeof s?.roughness === 'number' ? s.roughness : 0.6,
    map: s?.map ?? null,
    normalMap: s?.normalMap ?? null,
    roughnessMap: s?.roughnessMap ?? null,
    metalnessMap: s?.metalnessMap ?? null,
    emissive: s?.emissive ? s.emissive.clone() : new THREE.Color('#000000'),
    emissiveMap: s?.emissiveMap ?? null,
    emissiveIntensity: typeof s?.emissiveIntensity === 'number' ? s.emissiveIntensity : 0,
    transparent: Boolean(s?.transparent),
    opacity: typeof s?.opacity === 'number' ? s.opacity : 1,
    alphaTest: s?.alphaTest ?? 0,
    side: s?.side ?? THREE.FrontSide,
    envMapIntensity: 1.15,
  });

  // Always boost texture anisotropy and disable costly full-scene transmission
  m.transmission = 0;
  for (const t of [m.map, m.normalMap, m.roughnessMap, m.metalnessMap, m.emissiveMap]) {
    if (t) t.anisotropy = 8;
  }

  // Per-model material fixes
  if (archetype === 'gt3') {
    if (isSteerRed) {
      m.color.set('#5a1014');
      m.roughness = 0.4;
      m.metalness = 0.2;
      m.transparent = false;
      m.opacity = 1;
    } else if (matName === 'metal_gray') {
      m.color.set('#cfd4dc');
      m.metalness = 0.9;
      m.roughness = 0.24;
      m.envMapIntensity = 1.35;
    } else if (matName === 'metal_chrome') {
      m.color.set('#eef1f5');
      m.metalness = 0.98;
      m.roughness = 0.14;
      m.envMapIntensity = 1.4;
    } else if (matName === 'Tires') {
      m.color.set('#17191d');
      m.metalness = 0.04;
      m.roughness = 0.88;
    } else if (matName === 'Carbon_Fiber') {
      m.color.set('#1c1f26');
      m.metalness = 0.42;
      m.roughness = 0.28;
      m.clearcoat = 0.72;
      m.clearcoatRoughness = 0.08;
    } else if (matName === 'Carpet') {
      m.color.set('#181a1e');
      m.metalness = 0;
      m.roughness = 0.96;
    } else if (matName === 'Leather') {
      m.color.set('#23262c');
      m.metalness = 0.04;
      m.roughness = 0.74;
    } else if (matName === 'Leather_red') {
      m.color.set('#5e161b');
      m.metalness = 0.06;
      m.roughness = 0.68;
    } else if (matName === 'Interior_dark') {
      m.color.set('#181a1f');
      m.metalness = 0.08;
      m.roughness = 0.78;
    } else if (matName === 'Interior_light') {
      m.color.set('#34373f');
      m.metalness = 0.16;
      m.roughness = 0.62;
    } else if (matName === 'plastic_gray') {
      m.color.set('#22252b');
      m.metalness = 0.12;
      m.roughness = 0.66;
    } else if (matName === 'Ferrari_Yellow') {
      m.color.set('#facc15');
      m.metalness = 0.2;
      m.roughness = 0.26;
      m.clearcoat = 0.85;
    }
  } else if (archetype === 'm4csl') {
    if (matName === 'M4xNME_Black' || matName === 'M4xNME_Black.002') {
      // Fix legacy mirror-chrome black export (#656565, mt=1, rg=0)
      m.color.set('#15171c');
      m.metalness = 0.34;
      m.roughness = 0.34;
      m.clearcoat = 0.3;
    } else if (matName.startsWith('M4xNME_Grille')) {
      m.color.set('#121418');
      m.metalness = 0.4;
      m.roughness = 0.42;
    } else if (matName.startsWith('M4xNME_Carbon1')) {
      m.color.set('#1e2128');
      m.metalness = 0.38;
      m.roughness = 0.26;
      m.clearcoat = 0.78;
      m.clearcoatRoughness = 0.08;
    } else if (matName.startsWith('M4xNME_silver') || matName === 'M4xNME_mechanical') {
      m.color.set('#c4c9d2');
      m.metalness = 0.88;
      m.roughness = 0.24;
    } else if (matName === 'M4xNME_Lights') {
      m.color.set('#1d2128');
      m.metalness = 0.65;
      m.roughness = 0.24;
    } else if (matName === 'M4xNME_GlassClear.005') {
      m.color.set('#960410');
      m.metalness = 0.15;
      m.roughness = 0.1;
      m.transparent = true;
      m.opacity = 0.46;
      m.depthWrite = false;
    } else if (matName === 'M4xNME_fogred' || matName === 'M4xNME_red.001') {
      m.color.set('#8f0606');
      m.emissive.set('#dc2626');
      m.emissiveIntensity = 0.5;
      m.roughness = 0.25;
      m.metalness = 0.2;
    } else if (matName === 'Scene_-_Root.002') {
      m.color.set('#14161a');
      m.metalness = 0.04;
      m.roughness = 0.88;
    } else if (matName === 'amdb11_brake.002') {
      m.color.set('#8b919c');
      m.metalness = 0.86;
      m.roughness = 0.28;
    } else if (matName === 'amdb11_caliper.002') {
      m.color.set('#dc2626');
      m.metalness = 0.4;
      m.roughness = 0.28;
      m.clearcoat = 0.65;
    }
  } else if (archetype === 'p911') {
    if (matName === 'rubber') {
      m.color.set('#14161a');
      m.metalness = 0.04;
      m.roughness = 0.88;
    } else if (matName === 'full_black') {
      m.color.set('#14161a');
      m.metalness = 0.12;
      m.roughness = 0.55;
      m.polygonOffset = true;
      m.polygonOffsetFactor = 2;
      m.polygonOffsetUnits = 2;
    } else if (matName === 'plastic') {
      m.color.set('#1b1e24');
      m.metalness = 0.18;
      m.roughness = 0.48;
      m.polygonOffset = true;
      m.polygonOffsetFactor = 1;
      m.polygonOffsetUnits = 1;
    } else if (matName === 'silver') {
      m.color.set('#cfd4dc');
      m.metalness = 0.92;
      m.roughness = 0.22;
      m.envMapIntensity = 1.35;
    } else if (matName === 'Material.001') {
      m.color.set('#eab308');
      m.metalness = 0.35;
      m.roughness = 0.3;
      m.clearcoat = 0.6;
    } else if (matName === 'license' || matName === 'logo') {
      m.transparent = false;
      m.opacity = 1;
      m.roughness = 0.28;
      m.metalness = 0.25;
    } else if (matName === 'tex_shiny') {
      m.transparent = false;
      m.opacity = 1;
      m.metalness = 0.2;
      m.roughness = 0.22;
    }
  } else if (archetype === 'sl63') {
    if (matName === 'SL63_black') {
      m.color.set('#14161a');
      m.metalness = 0.36;
      m.roughness = 0.3;
      m.clearcoat = 0.35;
    } else if (matName === 'SL63_silver') {
      m.color.set('#cbd0d8');
      m.metalness = 0.9;
      m.roughness = 0.22;
      m.envMapIntensity = 1.3;
    } else if (matName === 'SL63_carbon') {
      m.color.set('#1f232a');
      m.metalness = 0.38;
      m.roughness = 0.26;
      m.clearcoat = 0.72;
    } else if (matName === 'SL63_plastic') {
      m.metalness = 0.08;
      m.roughness = 0.62;
    } else if (matName === 'Scene_-_Root.002') {
      m.color.set('#14161a');
      m.metalness = 0.04;
      m.roughness = 0.88;
    } else if (matName === 'amdb11_brake.002') {
      m.color.set('#8b919c');
      m.metalness = 0.86;
      m.roughness = 0.28;
    } else if (matName === 'amdb11_caliper.002') {
      m.color.set('#f59e0b');
      m.metalness = 0.4;
      m.roughness = 0.28;
      m.clearcoat = 0.65;
    } else if (matName === 'SL63_mirror') {
      m.color.set('#e5e7eb');
      m.metalness = 0.98;
      m.roughness = 0.08;
    } else if (matName === 'SL63_darkred') {
      m.color.set('#6e060a');
      m.metalness = 0.25;
      m.roughness = 0.2;
    }
  } else if (archetype === 'centenario') {
    if (matName === 'pneu.005') {
      m.color.set('#111317');
      m.metalness = 0.02;
      m.roughness = 0.94;
      m.side = THREE.DoubleSide;
    } else if (matName === 'TIRE32') {
      m.color.set('#d4a017');
      m.metalness = 0.04;
      m.roughness = 0.72;
    } else if (matName === 'Material.002') {
      m.color.set('#7d838d');
      m.metalness = 0.82;
      m.roughness = 0.3;
    } else if (matName === 'Carbon_M' || matName === 'CRBN_JANTE') {
      m.metalness = 0.38;
      m.roughness = 0.28;
      m.clearcoat = 0.55;
    } else if (matName === 'material_30' || matName === 'Metal_C') {
      m.metalness = 0.88;
      m.roughness = 0.2;
    } else if (matName === 'plastique') {
      m.color.set('#26282e');
      m.metalness = 0.25;
      m.roughness = 0.52;
    }
  }

  // Clamp zero-roughness metallic spikes globally so shading never blows out
  if (!m.transparent) {
    const minR = m.metalness > 0.8 ? 0.14 : 0.08;
    if (m.roughness < minR) m.roughness = minR;
  }

  cache.set(key, m);
  return m;
}

function classifyRole(
  mesh: THREE.Mesh,
  archetype: CarArchetype,
  cfg: ModelConfig
): PartRole {
  const meshName = mesh.name;
  const matName = getMatName(mesh.material);

  if (archetype === 'gt3') {
    if (meshName === 'body' || matName === 'Body_Color') return 'body';
    if (meshName === 'glass' || matName === 'Glass_Gray') return 'glassClear';
    if (meshName === 'lights' || meshName === 'leds') return 'frontLight';
    if (meshName === 'brakes' || meshName === 'lights_red') return 'rearLight';
    return 'other';
  }

  if (cfg.paintMats.includes(matName)) return 'body';
  if (cfg.accentMats.includes(matName)) return 'accent';
  if (cfg.frontLightMats.includes(matName)) return 'frontLight';
  if (cfg.rearLightMats.includes(matName)) return 'rearLight';
  if (archetype === 'p911' && matName === 'tex_shiny' && (meshName === 'Plane001_0' || meshName === 'boot003_0')) {
    return 'brakeTexLight';
  }
  if (cfg.clearLensMats?.includes(matName)) return 'glassClear';
  if (cfg.glassMats.includes(matName)) {
    if (cfg.clearLensNodeRx?.test(meshName) || cfg.clearLensNodeRx?.test(mesh.parent?.name ?? '')) {
      return 'glassClear';
    }
    return 'glassTinted';
  }
  return 'other';
}

/**
 * Computes the major-axis yaw angle (relative to +Z) of a wheel's XZ vertices
 * and rotates the entire wheel assembly straight so pre-steered source meshes spin true.
 */
function straightenWheelSlot(slot: WheelSlot): void {
  let sx = 0;
  let sz = 0;
  let n = 0;
  for (const part of slot.parts) {
    if (part.isCaliper) continue;
    const pos = part.geo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      sx += pos.getX(i);
      sz += pos.getZ(i);
      n++;
    }
  }
  if (n < 10) return;
  const mx = sx / n;
  const mz = sz / n;
  let sxx = 0;
  let szz = 0;
  let sxz = 0;
  for (const part of slot.parts) {
    if (part.isCaliper) continue;
    const pos = part.geo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const dx = pos.getX(i) - mx;
      const dz = pos.getZ(i) - mz;
      sxx += dx * dx;
      szz += dz * dz;
      sxz += dx * dz;
    }
  }
  const theta = 0.5 * Math.atan2(2 * sxz, szz - sxx);
  if (Math.abs(theta) < 0.015 || Math.abs(theta) > 0.75) return;
  for (const part of slot.parts) {
    part.geo.rotateY(-theta);
  }
}

function buildTemplate(root: THREE.Object3D, archetype: CarArchetype, cfg: ModelConfig): Template {
  const hideSet = new Set(cfg.hide);
  const frameQuat = new THREE.Quaternion().setFromEuler(
    new THREE.Euler(0, cfg.forwardSign < 0 ? Math.PI : 0, 0)
  );

  const wrap = new THREE.Group();
  wrap.quaternion.copy(frameQuat);
  wrap.add(root);
  wrap.updateMatrixWorld(true);

  const wheelAncestorSet = new Set<string>(cfg.wheelAncestors);
  const isWheelMesh = (o: THREE.Object3D): boolean => {
    for (let p: THREE.Object3D | null = o; p; p = p.parent) {
      if (wheelAncestorSet.has(p.name)) return true;
    }
    return false;
  };

  const matCache = new Map<string, THREE.Material>();
  const rawWheelBuckets: Record<WheelId, WheelPart[]> = { fl: [], fr: [], rl: [], rr: [] };
  const bodyParts: BodyPart[] = [];
  const fullBox = new THREE.Box3();
  const bodyBox = new THREE.Box3();
  const wheelMinYBox = new THREE.Box3();
  const tmpBox = new THREE.Box3();
  const tmpMat = new THREE.Matrix4();

  let paintMap: THREE.Texture | null = null;
  let paintNormalMap: THREE.Texture | null = null;

  const allMeshes: THREE.Mesh[] = [];
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh && !isHiddenObject(m, hideSet)) allMeshes.push(m);
  });

  // First pass: estimate rough car XZ center so wheel quadrant assignment (FL/FR/RL/RR) is exact
  const approxBox = new THREE.Box3();
  const quadSet = new Set(cfg.quadrantSplitMats ?? []);
  for (const mesh of allMeshes) {
    if (isWheelMesh(mesh) || quadSet.has(getMatName(mesh.material))) {
      tmpBox.setFromObject(mesh);
      approxBox.union(tmpBox);
    }
  }
  const midX = approxBox.isEmpty() ? 0 : (approxBox.min.x + approxBox.max.x) * 0.5;
  const midZ = approxBox.isEmpty() ? 0 : (approxBox.min.z + approxBox.max.z) * 0.5;

  for (const mesh of allMeshes) {
    const rawMatName = getMatName(mesh.material);
    if (archetype === 'p911' && (rawMatName === 'coat' || rawMatName === 'Material')) continue;

    const g = mesh.geometry.clone();
    dequantizeGeometry(g);
    tmpMat.copy(mesh.matrixWorld);
    g.applyMatrix4(tmpMat);
    g.computeBoundingBox();
    if (!g.boundingBox) {
      g.dispose();
      continue;
    }
    fullBox.union(g.boundingBox);

    const calMat = calibrateRawMaterial(mesh.material, archetype, mesh.name, matCache);
    const gc = g.boundingBox.getCenter(new THREE.Vector3());

    const isQuadrant = quadSet.has(rawMatName);
    if (isWheelMesh(mesh) || isQuadrant) {
      const isCaliper = Boolean(
        cfg.caliperNameRx?.test(mesh.name) || cfg.caliperNameRx?.test(rawMatName)
      );
      if (isQuadrant && !cfg.axlePaired) {
        const quads = splitGeometryByQuadrant(g, midX, midZ);
        g.dispose();
        for (const sid of WHEEL_IDS) {
          const qg = quads[sid];
          if (qg) rawWheelBuckets[sid].push({ geo: qg, mat: calMat, isCaliper });
        }
        if (!isCaliper) wheelMinYBox.union(g.boundingBox);
      } else if (cfg.axlePaired) {
        const isFront = gc.z >= midZ;
        // Shift X slightly by midX before splitting so off-center cars split cleanly
        if (Math.abs(midX) > 0.001) g.translate(-midX, 0, 0);
        const { left, right } = splitGeometryByX(g);
        if (Math.abs(midX) > 0.001) {
          left?.translate(midX, 0, 0);
          right?.translate(midX, 0, 0);
        }
        g.dispose();
        if (left) rawWheelBuckets[isFront ? 'fl' : 'rl'].push({ geo: left, mat: calMat, isCaliper });
        if (right) rawWheelBuckets[isFront ? 'fr' : 'rr'].push({ geo: right, mat: calMat, isCaliper });
      } else {
        const isFront = gc.z >= midZ;
        const isLeft = gc.x >= midX;
        const slot: WheelId = isFront ? (isLeft ? 'fl' : 'fr') : isLeft ? 'rl' : 'rr';
        rawWheelBuckets[slot].push({ geo: g, mat: calMat, isCaliper });
      }
      if (!isCaliper) wheelMinYBox.union(g.boundingBox);
    } else {
      const role = classifyRole(mesh, archetype, cfg);
      if (role === 'body') {
        const sm = calMat as THREE.MeshStandardMaterial;
        if (cfg.preservePaintMap && sm.map && !paintMap) paintMap = sm.map;
        if (sm.normalMap && !paintNormalMap) paintNormalMap = sm.normalMap;
      }
      const isGlass = role === 'glassClear' || role === 'glassTinted';
      const isInteriorOnly =
        role === 'other' &&
        /leather|carpet|seat|steer|stitch|button|gauge|gps|speaker|paddle|cuir|hud|ambiente|shiftlight|wiper|moteur|engine/i.test(
          `${mesh.name} ${rawMatName}`
        );
      // Deform all exterior metal/trim/accent/lights via GPU FFD; skip glass & hidden interior details
      const deformable = !isGlass && !isInteriorOnly;
      bodyParts.push({ geo: g, mat: calMat, role, deformable });
      bodyBox.union(g.boundingBox);
    }
  }

  // Center each wheel around its true spinning tire/rim bounding-box centroid
  const wheelSlots = {} as Record<WheelId, WheelSlot>;
  for (const id of WHEEL_IDS) {
    const parts = rawWheelBuckets[id];
    const wBox = new THREE.Box3();
    for (const part of parts) {
      if (!part.geo.boundingBox) part.geo.computeBoundingBox();
      if (part.geo.boundingBox && !part.isCaliper) wBox.union(part.geo.boundingBox);
    }
    const center = wBox.isEmpty() ? new THREE.Vector3() : wBox.getCenter(new THREE.Vector3());
    for (const part of parts) {
      part.geo.translate(-center.x, -center.y, -center.z);
    }
    wheelSlots[id] = { center, parts };
  }

  // Straighten pre-steered front wheels (Porsche 911 C4S) & make FL/FR symmetric
  if (cfg.straightenFrontWheels) {
    straightenWheelSlot(wheelSlots.fl);
    straightenWheelSlot(wheelSlots.fr);
    const avgZ = (wheelSlots.fl.center.z + wheelSlots.fr.center.z) * 0.5;
    const avgX = (Math.abs(wheelSlots.fl.center.x) + Math.abs(wheelSlots.fr.center.x)) * 0.5;
    wheelSlots.fl.center.z = avgZ;
    wheelSlots.fr.center.z = avgZ;
    wheelSlots.fl.center.x = Math.sign(wheelSlots.fl.center.x || 1) * avgX;
    wheelSlots.fr.center.x = -wheelSlots.fl.center.x;
  }

  // Symmetrize car XZ origin around its horizontal center
  const centerX = (fullBox.min.x + fullBox.max.x) * 0.5;
  const centerZ = (fullBox.min.z + fullBox.max.z) * 0.5;
  if (Math.abs(centerX) > 0.0005 || Math.abs(centerZ) > 0.0005) {
    for (const bp of bodyParts) {
      bp.geo.translate(-centerX, 0, -centerZ);
      bp.geo.computeBoundingBox();
    }
    for (const id of WHEEL_IDS) {
      wheelSlots[id].center.x -= centerX;
      wheelSlots[id].center.z -= centerZ;
    }
    bodyBox.translate(new THREE.Vector3(-centerX, 0, -centerZ));
  }

  const size = fullBox.getSize(new THREE.Vector3());
  const minY = wheelMinYBox.isEmpty() ? fullBox.min.y : wheelMinYBox.min.y;
  const maxY = fullBox.max.y;

  // Measure actual rear decklid width & height from body vertices near the tail (excludes mirrors!)
  let deckMaxAbsX = 0;
  let deckTopY = minY + (maxY - minY) * 0.66;
  let deckSamples = 0;
  let deckYSum = 0;
  const zRearLo = -size.z * 0.47;
  const zRearHi = -size.z * 0.35;
  for (const bp of bodyParts) {
    if (bp.role !== 'body') continue;
    const pos = bp.geo.attributes.position as THREE.BufferAttribute;
    const stride = Math.max(1, Math.floor(pos.count / 2500));
    for (let i = 0; i < pos.count; i += stride) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      if (z >= zRearLo && z <= zRearHi && y > minY + (maxY - minY) * 0.35) {
        deckMaxAbsX = Math.max(deckMaxAbsX, Math.abs(x));
        if (Math.abs(x) < size.x * 0.22 && y > minY + (maxY - minY) * 0.52) {
          deckYSum += y;
          deckSamples++;
        }
      }
    }
  }
  if (deckSamples > 8) deckTopY = Math.max(deckTopY, deckYSum / deckSamples);
  const deckWidth = deckMaxAbsX > 0.2 ? deckMaxAbsX * 2 : size.x * 0.84;

  return {
    size,
    bodyBox,
    minY,
    maxY,
    deckWidth,
    deckTopY,
    wheelSlots,
    bodyParts,
    paintMap,
    paintNormalMap,
  };
}

function loadTemplate(archetype: CarArchetype): Promise<Template | null> {
  const cached = templateCache.get(archetype);
  if (cached) return cached;
  const cfg = MODEL_CONFIGS[archetype];
  const prom = (async (): Promise<Template | null> => {
    try {
      const loader = await getLoader();
      const gltf = await new Promise<{ scene: THREE.Object3D }>((resolve, reject) => {
        loader.load(cfg.url, resolve, undefined, reject);
      });
      return buildTemplate(gltf.scene, archetype, cfg);
    } catch (err) {
      console.warn(`APEX GT: failed to load model (${archetype})`, err);
      return null;
    }
  })();
  templateCache.set(archetype, prom);
  return prom;
}

// The physics-owned node-and-beam chassis drives this immutable mesh through GPU interpolation.

interface FfdUniforms {
  uFfdActive: { value: number };
  uFfdMin: { value: THREE.Vector3 };
  uFfdCellInv: { value: THREE.Vector3 };
  uFfdDirtyMin: { value: THREE.Vector3 };
  uFfdDirtyMax: { value: THREE.Vector3 };
  uFfdScuff: { value: THREE.Vector2 };
  uFfd: { value: Float32Array };
}

function createFfdUniforms(box: THREE.Box3, scale: number): FfdUniforms {
  const span = new THREE.Vector3().subVectors(box.max, box.min).max(new THREE.Vector3(0.1, 0.1, 0.1));
  return {
    uFfdActive: { value: 0 },
    uFfdMin: { value: box.min.clone() },
    uFfdCellInv: { value: new THREE.Vector3((NX - 1) / span.x, (NY - 1) / span.y, (NZ - 1) / span.z) },
    uFfdDirtyMin: { value: new THREE.Vector3(1e6, 1e6, 1e6) },
    uFfdDirtyMax: { value: new THREE.Vector3(-1e6, -1e6, -1e6) },
    uFfdScuff: { value: new THREE.Vector2(0.085 / scale, scale / 0.24) },
    uFfd: { value: new Float32Array(NODE_COUNT * 3) },
  };
}

const FFD_VERT_PARS_BASE = /* glsl */ `
uniform float uFfdActive;
uniform vec3 uFfdMin;
uniform vec3 uFfdCellInv;
uniform vec3 uFfdDirtyMin;
uniform vec3 uFfdDirtyMax;
uniform vec2 uFfdScuff;
uniform vec3 uFfd[${NODE_COUNT}];
`;

function buildFfdVertBody(withScuff: boolean): string {
  return /* glsl */ `
vec3 ffdOffset = vec3(0.0);
${withScuff ? 'vFfdScuff = 0.0;' : ''}
if (uFfdActive > 0.5 &&
    position.x >= uFfdDirtyMin.x && position.x <= uFfdDirtyMax.x &&
    position.y >= uFfdDirtyMin.y && position.y <= uFfdDirtyMax.y &&
    position.z >= uFfdDirtyMin.z && position.z <= uFfdDirtyMax.z) {
  vec3 gp = clamp((position - uFfdMin) * uFfdCellInv, vec3(0.0), vec3(${NX - 1.0001}, ${NY - 1.0001}, ${NZ - 1.0001}));
  ivec3 gi = ivec3(floor(gp));
  vec3 ff = gp - vec3(gi);
  vec3 sf = ff * ff * (3.0 - 2.0 * ff);
  vec3 dsf = 6.0 * ff * (1.0 - ff) * uFfdCellInv;
  vec3 s0 = 1.0 - sf;

  int c000 = (gi.y * ${NZ} + gi.z) * ${NX} + gi.x;
  vec3 v000 = uFfd[c000];
  vec3 v100 = uFfd[c000 + 1];
  vec3 v001 = uFfd[c000 + ${NX}];
  vec3 v101 = uFfd[c000 + ${NX + 1}];
  vec3 v010 = uFfd[c000 + ${NX * NZ}];
  vec3 v110 = uFfd[c000 + ${NX * NZ + 1}];
  vec3 v011 = uFfd[c000 + ${NX * NZ + NX}];
  vec3 v111 = uFfd[c000 + ${NX * NZ + NX + 1}];

  vec3 a00 = v000 * s0.x + v100 * sf.x;
  vec3 a10 = v010 * s0.x + v110 * sf.x;
  vec3 a01 = v001 * s0.x + v101 * sf.x;
  vec3 a11 = v011 * s0.x + v111 * sf.x;
  vec3 b0 = a00 * s0.y + a10 * sf.y;
  vec3 b1 = a01 * s0.y + a11 * sf.y;
  ffdOffset = b0 * s0.z + b1 * sf.z;

  float fMag = length(ffdOffset);
  if (fMag > 0.0012) {
    vec3 da00 = (v100 - v000) * dsf.x;
    vec3 da10 = (v110 - v010) * dsf.x;
    vec3 da01 = (v101 - v001) * dsf.x;
    vec3 da11 = (v111 - v011) * dsf.x;
    vec3 col0 = (da00 * s0.y + da10 * sf.y) * s0.z + (da01 * s0.y + da11 * sf.y) * sf.z + vec3(1.0, 0.0, 0.0);
    vec3 col1 = ((a10 - a00) * s0.z + (a11 - a01) * sf.z) * dsf.y + vec3(0.0, 1.0, 0.0);
    vec3 col2 = (b1 - b0) * dsf.z + vec3(0.0, 0.0, 1.0);

    vec3 cf0 = cross(col1, col2);
    vec3 cf1 = cross(col2, col0);
    vec3 cf2 = cross(col0, col1);
    vec3 cn = cf0 * objectNormal.x + cf1 * objectNormal.y + cf2 * objectNormal.z;
    float cnl = length(cn);
    if (cnl > 0.0001) objectNormal = cn / cnl;
    ${withScuff ? 'float sc = clamp((fMag - uFfdScuff.x) * uFfdScuff.y, 0.0, 1.0); vFfdScuff = sc * sc * 0.44;' : ''}
  } else {
    ffdOffset = vec3(0.0);
  }
}
`;
}

const FFD_BODY_0 = buildFfdVertBody(false);
const FFD_BODY_1 = buildFfdVertBody(true);
const cacheKeyFfd0 = () => 'apex-ffd-0';
const cacheKeyFfd1 = () => 'apex-ffd-1';

/**
 * Patches a Standard/Physical material ONCE at creation to evaluate the car's
 * 3D soft-body lattice on the GPU. Uses a constant customProgramCacheKey so
 * all cars on the grid share the exact same compiled WebGL program while keeping
 * independent per-car uniform arrays.
 */
function attachFfdShader(mat: THREE.Material, uniforms: FfdUniforms, withScuff: boolean): void {
  mat.customProgramCacheKey = withScuff ? cacheKeyFfd1 : cacheKeyFfd0;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uFfdActive = uniforms.uFfdActive;
    shader.uniforms.uFfdMin = uniforms.uFfdMin;
    shader.uniforms.uFfdCellInv = uniforms.uFfdCellInv;
    shader.uniforms.uFfdDirtyMin = uniforms.uFfdDirtyMin;
    shader.uniforms.uFfdDirtyMax = uniforms.uFfdDirtyMax;
    shader.uniforms.uFfdScuff = uniforms.uFfdScuff;
    shader.uniforms.uFfd = uniforms.uFfd;

    const pars = withScuff ? `${FFD_VERT_PARS_BASE}varying float vFfdScuff;\n` : FFD_VERT_PARS_BASE;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${pars}`)
      .replace(
        '#include <beginnormal_vertex>',
        `#include <beginnormal_vertex>\n${withScuff ? FFD_BODY_1 : FFD_BODY_0}`
      )
      .replace('#include <begin_vertex>', '#include <begin_vertex>\ntransformed += ffdOffset;');

    if (withScuff) {
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying float vFfdScuff;\n')
        .replace(
          '#include <color_fragment>',
          '#include <color_fragment>\ndiffuseColor.rgb *= (1.0 - vFfdScuff);'
        );
    }
  };
}

function uploadSoftBody(state: SoftBodyState, uniforms: FfdUniforms, toModel: THREE.Vector3): void {
  const out = uniforms.uFfd.value;
  const min = uniforms.uFfdMin.value;
  const cell = uniforms.uFfdCellInv.value;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let any = false;
  const DRAMA = 1.25; // visual amplification so crumple reads clearly from the chase cam
  for (let i = 0; i < NODE_COUNT; i++) {
    const j = i * 3;
    const omx = state.offsets[j] * DRAMA;
    const omy = state.offsets[j + 1] * DRAMA;
    const omz = state.offsets[j + 2] * DRAMA;
    const mag = Math.hypot(omx, omy, omz);
    // Deterministic per-node crinkle: bent panels crease like real stamped sheet metal
    const cr = Math.min(0.035, mag * 0.11);
    out[j] = (omx + Math.sin(i * 9.71) * cr) * toModel.x;
    out[j + 1] = (omy + Math.abs(Math.cos(i * 5.37)) * cr * 0.55) * toModel.y;
    out[j + 2] = (omz + Math.cos(i * 7.13) * cr) * toModel.z;
    if (Math.abs(out[j]) + Math.abs(out[j + 1]) + Math.abs(out[j + 2]) < 0.0004) continue;
    any = true;
    const x = min.x + (i % NX) / cell.x;
    const y = min.y + Math.floor(i / (NX * NZ)) / cell.y;
    const z = min.z + (Math.floor(i / NX) % NZ) / cell.z;
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
  }
  uniforms.uFfdActive.value = any ? 1 : 0;
  if (any) {
    uniforms.uFfdDirtyMin.value.set(minX - 1.02 / cell.x, minY - 1.02 / cell.y, minZ - 1.02 / cell.z);
    uniforms.uFfdDirtyMax.value.set(maxX + 1.02 / cell.x, maxY + 1.02 / cell.y, maxZ + 1.02 / cell.z);
  }
}

/* ------------------------------------------------------------------------------------------
 * SLEEK SCULPTED GT3 SWAN-NECK WING (only on Ferrari 458 GT3 & BMW M4 CSL GT)
 * Width & mount points derived strictly from actual rear decklid geometry, NOT mirrors!
 * ---------------------------------------------------------------------------------------- */

function buildSleekGt3Wing(
  deckWidth: number,
  deckTopY: number,
  rearZ: number,
  carbonMat: THREE.Material,
  regGeo: <T extends THREE.BufferGeometry>(g: T) => T
): THREE.Group {
  const g = new THREE.Group();
  const wingW = deckWidth * 0.84; // tightly tucked inside rear fenders
  const pylonH = 0.14;
  const wingZ = rearZ + 0.25; // bolted squarely onto top of rear decklid
  g.position.set(0, deckTopY + pylonH, wingZ);

  // Curved airfoil cross-section extruded across wingW
  const foil = new THREE.Shape();
  foil.moveTo(-0.14, 0.0);
  foil.quadraticCurveTo(-0.04, 0.032, 0.13, 0.014);
  foil.quadraticCurveTo(0.02, 0.008, -0.14, 0.0);
  const foilGeo = regGeo(
    new THREE.ExtrudeGeometry(foil, {
      depth: wingW,
      bevelEnabled: true,
      bevelThickness: 0.004,
      bevelSize: 0.003,
      bevelSegments: 2,
      curveSegments: 10,
    })
  );
  foilGeo.rotateY(Math.PI / 2);
  foilGeo.translate(-wingW * 0.5, 0, 0);
  const blade = new THREE.Mesh(foilGeo, carbonMat);
  blade.castShadow = true;
  g.add(blade);

  // Sculpted teardrop endplates (compact & sleek, not giant vertical boards!)
  const epShape = new THREE.Shape();
  epShape.moveTo(-0.17, -0.065);
  epShape.lineTo(0.14, -0.045);
  epShape.quadraticCurveTo(0.17, 0.01, 0.12, 0.065);
  epShape.lineTo(-0.13, 0.055);
  epShape.quadraticCurveTo(-0.18, 0.01, -0.17, -0.065);
  const epGeo = regGeo(
    new THREE.ExtrudeGeometry(epShape, {
      depth: 0.012,
      bevelEnabled: true,
      bevelThickness: 0.002,
      bevelSize: 0.002,
      bevelSegments: 1,
    })
  );
  epGeo.rotateY(Math.PI / 2);
  epGeo.translate(-0.006, 0, 0);

  // Swept swan-neck pylons anchored forward onto the trunk top (never drooping over rear badge)
  const pylonShape = new THREE.Shape();
  pylonShape.moveTo(-0.14, -pylonH - 0.015);
  pylonShape.lineTo(-0.02, -pylonH - 0.015);
  pylonShape.quadraticCurveTo(0.04, -pylonH * 0.3, 0.04, 0.032);
  pylonShape.lineTo(-0.03, 0.032);
  pylonShape.quadraticCurveTo(-0.04, -pylonH * 0.35, -0.14, -pylonH - 0.015);
  const pylonGeo = regGeo(
    new THREE.ExtrudeGeometry(pylonShape, { depth: 0.016, bevelEnabled: false })
  );
  pylonGeo.rotateY(Math.PI / 2);
  pylonGeo.translate(-0.008, 0, 0);

  for (const sgn of [-1, 1]) {
    const ep = new THREE.Mesh(epGeo, carbonMat);
    ep.position.set(sgn * (wingW * 0.5), 0.005, 0);
    g.add(ep);
    const pylon = new THREE.Mesh(pylonGeo, carbonMat);
    pylon.position.set(sgn * Math.min(0.28, wingW * 0.18), 0, 0.02);
    g.add(pylon);
  }
  // Subtle razor gurney flap along trailing edge
  const gurney = new THREE.Mesh(regGeo(new THREE.BoxGeometry(wingW, 0.01, 0.01)), carbonMat);
  gurney.position.set(0, 0.02, -0.132);
  g.add(gurney);

  return g;
}

/* ------------------------------------------------------------------------------------------
 * INSTANTIATION
 * ---------------------------------------------------------------------------------------- */

type UpdateParams = Parameters<CarVisualHandle['update']>[0];

function instantiate(
  tpl: Template,
  spec: CarSpec,
  paint: PaintFinish,
  textures: TextureLibrary,
  isPlayer: boolean
): CarVisualHandle {
  const cfg = MODEL_CONFIGS[spec.archetype];
  const scale = spec.length / Math.max(0.01, tpl.size.z);
  const lift = -tpl.minY * scale;

  const root = new THREE.Group();
  const chassis = new THREE.Group();
  root.add(chassis);

  const bodyHolder = new THREE.Group();
  bodyHolder.scale.setScalar(scale);
  bodyHolder.position.y = lift;
  chassis.add(bodyHolder);

  const wheelHolder = new THREE.Group();
  wheelHolder.scale.setScalar(scale);
  wheelHolder.position.y = lift;
  root.add(wheelHolder);

  const ownGeos: THREE.BufferGeometry[] = [];
  const ownMats: THREE.Material[] = [];
  const mk = <T extends THREE.BufferGeometry>(g: T): T => {
    ownGeos.push(g);
    return g;
  };
  const mm = <T extends THREE.Material>(m: T): T => {
    ownMats.push(m);
    return m;
  };

  // --- Calibrated two-layer automotive lacquer (rich metallic basecoat + mirror clearcoat) ---
  const computePaintParams = (pf: PaintFinish) => {
    if (cfg.preservePaintMap && tpl.paintMap && pf.id === 'nero-carbon') {
      // Preserve iconic exposed dark woven carbon on Centenario!
      return { color: new THREE.Color('#343942'), metalness: 0.45, roughness: 0.34, clearcoat: 1.0 };
    }
    return {
      color: new THREE.Color(pf.hex),
      metalness: THREE.MathUtils.clamp(pf.metalness * 0.78, 0.2, 0.76),
      roughness: THREE.MathUtils.clamp(pf.roughness * 1.65, 0.24, 0.42),
      clearcoat: pf.clearcoat,
    };
  };
  const pp = computePaintParams(paint);
  const baseBodyColor = pp.color.clone();
  const mudColor = new THREE.Color('#5a4a35');
  const bodyMat = mm(
    new THREE.MeshPhysicalMaterial({
      color: pp.color,
      metalness: pp.metalness,
      roughness: pp.roughness,
      clearcoat: pp.clearcoat,
      clearcoatRoughness: 0.035,
      envMapIntensity: 1.32,
      map: cfg.preservePaintMap ? tpl.paintMap : null,
      normalMap: tpl.paintNormalMap,
      side: THREE.FrontSide,
    })
  );
  const accentMat = mm(
    new THREE.MeshPhysicalMaterial({
      color: new THREE.Color(spec.archetype === 'm4csl' ? '#c81018' : paint.accentHex),
      metalness: 0.35,
      roughness: 0.26,
      clearcoat: 0.85,
      clearcoatRoughness: 0.05,
    })
  );
  // Sleek tinted cabin glass (windshield & side windows) — transparent, no black headlight blackout
  const tintedGlassMat = mm(
    new THREE.MeshPhysicalMaterial({
      color: '#0e141e',
      metalness: 0.14,
      roughness: 0.04,
      clearcoat: 1.0,
      clearcoatRoughness: 0.02,
      envMapIntensity: 1.65,
      transparent: true,
      opacity: 0.46,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
  );
  // Crystal-clear automotive glass (headlight lenses, Ferrari glass, Centenario V12 cover)
  const clearGlassMat = mm(
    new THREE.MeshPhysicalMaterial({
      color: spec.archetype === 'gt3' ? '#18202c' : '#e6f0ff',
      metalness: 0.1,
      roughness: 0.03,
      clearcoat: 1.0,
      clearcoatRoughness: 0.02,
      envMapIntensity: 1.5,
      transparent: true,
      opacity: spec.archetype === 'gt3' ? 0.28 : 0.15,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
  );
  const frontLightMat = mm(
    new THREE.MeshStandardMaterial({
      color: cfg.frontLightColor ?? '#f5faff',
      emissive: new THREE.Color(cfg.frontLightColor ?? '#e6f2ff'),
      emissiveIntensity: 2.0,
      roughness: 0.1,
      metalness: 0.1,
    })
  );
  const rearLightMat = mm(
    new THREE.MeshStandardMaterial({
      color: '#280103',
      emissive: new THREE.Color('#c80008'),
      emissiveIntensity: 0.55,
      roughness: 0.18,
      metalness: 0.08,
    })
  );
  const brakeTexMats: THREE.MeshPhysicalMaterial[] = [];
  const carbonMat = mm(
    new THREE.MeshPhysicalMaterial({
      color: '#14171c',
      metalness: 0.28,
      roughness: 0.38,
      clearcoat: 0.42,
      clearcoatRoughness: 0.14,
    })
  );
  const glowMat = mm(
    new THREE.MeshBasicMaterial({
      map: textures.particleSoftMap,
      color: '#ff1e2d',
      transparent: true,
      opacity: 0.06,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
  );

  // --- Per-car GPU FFD uniforms (pre-wired once at creation => zero crash-time shader compile!) ---
  const ffdUniforms = createFfdUniforms(tpl.bodyBox, scale);
  attachFfdShader(bodyMat, ffdUniforms, true);
  attachFfdShader(accentMat, ffdUniforms, false);
  attachFfdShader(frontLightMat, ffdUniforms, false);
  attachFfdShader(rearLightMat, ffdUniforms, false);
  attachFfdShader(clearGlassMat, ffdUniforms, false);
  const instDeformMats = new Map<THREE.Material, THREE.Material>();

  // --- Body meshes (all geometries stay shared & immutable on the GPU!) ---
  for (const part of tpl.bodyParts) {
    let mat: THREE.Material = part.mat;
    if (part.role === 'body') mat = bodyMat;
    else if (part.role === 'accent') mat = accentMat;
    else if (part.role === 'glassTinted') mat = tintedGlassMat;
    else if (part.role === 'glassClear') mat = clearGlassMat;
    else if (part.role === 'frontLight') mat = frontLightMat;
    else if (part.role === 'rearLight') mat = rearLightMat;
    else if (part.role === 'brakeTexLight') {
      const bm = mm((part.mat as THREE.MeshPhysicalMaterial).clone());
      bm.emissive.set('#ef4444');
      bm.emissiveIntensity = 0.55;
      attachFfdShader(bm, ffdUniforms, false);
      brakeTexMats.push(bm);
      mat = bm;
    } else if (part.deformable) {
      let cloned = instDeformMats.get(part.mat);
      if (!cloned) {
        cloned = mm(part.mat.clone());
        attachFfdShader(cloned, ffdUniforms, false);
        instDeformMats.set(part.mat, cloned);
      }
      mat = cloned;
    }

    const mesh = new THREE.Mesh(part.geo, mat);
    // Only opaque exterior parts cast shadows (saves ~40% shadow-map work on interior seats/dash/trim)
    mesh.castShadow =
      part.deformable && part.role !== 'frontLight' && part.role !== 'rearLight';
    mesh.receiveShadow = false;
    if (part.role === 'glassClear' || part.role === 'glassTinted') {
      mesh.renderOrder = 3; // draw transparent lenses after opaque glowing projectors behind them!
    }
    bodyHolder.add(mesh);
  }

  // --- 4 independent spinning/steering wheel assemblies (tires + rims + rotors + stationary calipers) ---
  const steerPivots = {} as Record<WheelId, THREE.Group>;
  const spinPivots = {} as Record<WheelId, THREE.Group>;
  const baseY = {} as Record<WheelId, number>;
  for (const id of WHEEL_IDS) {
    const slot = tpl.wheelSlots[id];
    const steerPivot = new THREE.Group();
    steerPivot.position.copy(slot.center);
    const spinPivot = new THREE.Group();
    steerPivot.add(spinPivot);
    wheelHolder.add(steerPivot);
    steerPivots[id] = steerPivot;
    spinPivots[id] = spinPivot;
    baseY[id] = slot.center.y;

    for (const part of slot.parts) {
      const m = new THREE.Mesh(part.geo, part.mat);
      m.castShadow = !part.isCaliper;
      m.receiveShadow = false;
      if (part.isCaliper) steerPivot.add(m);
      else spinPivot.add(m);
    }
  }

  // --- Grounded contact shadow ---
  const W = tpl.size.x * scale;
  const L = tpl.size.z * scale;
  const H = (tpl.maxY - tpl.minY) * scale;
  const deckW = tpl.deckWidth * scale;
  const deckY = (tpl.deckTopY - tpl.minY) * scale;

  if (cfg.useFerrariAo) {
    if (!aoTexture) {
      aoTexture = new THREE.TextureLoader().load(aoUrl);
      aoTexture.colorSpace = THREE.SRGBColorSpace;
      aoTexture.anisotropy = 8;
    }
    const aoMat = mm(
      new THREE.MeshBasicMaterial({
        map: aoTexture,
        blending: THREE.MultiplyBlending,
        premultipliedAlpha: true,
        transparent: true,
        toneMapped: false,
        depthWrite: false,
      })
    );
    // Official Three.js Ferrari AO dimensions (2.62 x 5.20 in model units)
    const aoPlane = new THREE.Mesh(mk(new THREE.PlaneGeometry(0.655 * 4, 1.3 * 4)), aoMat);
    aoPlane.rotation.x = -Math.PI / 2;
    aoPlane.position.y = 0.015 / scale;
    aoPlane.renderOrder = 2;
    wheelHolder.add(aoPlane);
  } else {
    const shadowMat = mm(
      new THREE.MeshBasicMaterial({
        map: textures.contactShadowMap,
        transparent: true,
        opacity: 0.8,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
      })
    );
    const shadowPlane = new THREE.Mesh(mk(new THREE.PlaneGeometry(deckW * 1.32, L * 1.16)), shadowMat);
    shadowPlane.rotation.x = -Math.PI / 2;
    shadowPlane.position.y = 0.022;
    shadowPlane.renderOrder = 1;
    root.add(shadowPlane);
  }

  // --- Sleek fitted GT3 swan-neck wing (GT3 cars only; road cars keep crisp factory silhouette) ---
  let wingGroup: THREE.Group | null = null;
  let wingBaseY = 0;
  if (cfg.gt3Wing) {
    wingGroup = buildSleekGt3Wing(deckW, deckY, -L * 0.5, carbonMat, mk);
    wingBaseY = wingGroup.position.y;
    chassis.add(wingGroup);
  }

  // --- Subtle brake glow (no hard-edged volumetric beam cones) ---
  void isPlayer;
  const tailBloom = new THREE.Mesh(mk(new THREE.PlaneGeometry(deckW * 0.92, 0.36)), glowMat);
  tailBloom.position.set(0, H * 0.56, -L * 0.5 - 0.03);
  tailBloom.rotation.y = Math.PI;
  chassis.add(tailBloom);

  // --- Cockpit camera rotating steering wheel & shift LEDs ---
  const interior = new THREE.Group();
  const dash = new THREE.Mesh(mk(new THREE.BoxGeometry(Math.min(1.4, W * 0.62), 0.2, 0.44)), carbonMat);
  dash.position.set(0, H * 0.64, 0.24);
  interior.add(dash);
  const steering = new THREE.Group();
  steering.position.set(0.32, H * 0.76, 0.04);
  steering.rotation.x = 0.28;
  const rimT = new THREE.Mesh(
    mk(new THREE.TorusGeometry(0.138, 0.017, 8, 22)),
    mm(new THREE.MeshStandardMaterial({ color: '#14161a', roughness: 0.9 }))
  );
  const hub = new THREE.Mesh(mk(new THREE.BoxGeometry(0.17, 0.075, 0.032)), carbonMat);
  const marker = new THREE.Mesh(
    mk(new THREE.BoxGeometry(0.018, 0.038, 0.038)),
    mm(new THREE.MeshBasicMaterial({ color: '#ef4444' }))
  );
  marker.position.y = 0.138;
  steering.add(rimT, hub, marker);
  const ledMats: THREE.MeshBasicMaterial[] = [];
  const ledGeo = mk(new THREE.BoxGeometry(0.014, 0.01, 0.01));
  for (let i = 0; i < 7; i++) {
    const lm = mm(new THREE.MeshBasicMaterial({ color: '#111111' }));
    ledMats.push(lm);
    const led = new THREE.Mesh(ledGeo, lm);
    led.position.set((i - 3) * 0.02, 0.05, -0.02);
    steering.add(led);
  }
  interior.add(steering);
  interior.visible = false;
  chassis.add(interior);

  // Physics is stepped at a fixed rate in CarPhysics, never in the render loop.
  const toModel = new THREE.Vector3().subVectors(tpl.bodyBox.max, tpl.bodyBox.min);
  toModel.set(toModel.x / spec.width, toModel.y / spec.height, toModel.z / spec.length);
  let lastSoftState: SoftBodyState | undefined;
  let lastSoftRevision = -1;
  let cockpit = false;
  let flickerPhase = 0;
  let basePaintRough = bodyMat.roughness;
  let baseClearcoat = bodyMat.clearcoat;
  let hasAnyDamage = false;

  const applyImpact = (
    localX: number,
    _localY: number,
    _localZ: number,
    _intensity: number,
    damage: DamageState
  ) => {
    hasAnyDamage = true;
    if (wingGroup) {
      wingGroup.visible = !damage.wingDetached;
      if (!damage.wingDetached && damage.rear > 0.08) {
        wingGroup.rotation.z =
          Math.sin(damage.rear * 8 + (localX >= 0 ? 0.5 : -0.5)) * damage.rear * 0.22;
        wingGroup.rotation.x = damage.rear * 0.18;
        wingGroup.position.y = wingBaseY - damage.rear * 0.04;
      }
    }

  };

  const resetDamage = () => {
    hasAnyDamage = false;
    bodyMat.color.copy(baseBodyColor);
    bodyMat.roughness = basePaintRough;
    bodyMat.clearcoat = baseClearcoat;
    lastSoftRevision = -1;
    ffdUniforms.uFfdActive.value = 0;
    ffdUniforms.uFfd.value.fill(0);
    if (wingGroup) {
      wingGroup.visible = true;
      wingGroup.rotation.set(0, 0, 0);
      wingGroup.position.y = wingBaseY;
    }
    bodyMat.roughness = basePaintRough;
    bodyMat.clearcoat = baseClearcoat;
  };

  const update = (p: UpdateParams): void => {
    const nowMs = performance.now();
    // Paint ages with crash damage and accumulates mud/dust from off-track excursions
    const dirt = p.dirt ?? 0;
    bodyMat.color.copy(baseBodyColor).lerp(mudColor, dirt * 0.5);
    bodyMat.roughness = Math.min(0.8, basePaintRough + (hasAnyDamage ? 0.28 * (1 - bodyMat.clearcoat / Math.max(0.01, baseClearcoat)) : 0) + dirt * 0.24);
    const state = p.softBody;
    if (state && (state !== lastSoftState || state.revision !== lastSoftRevision)) {
      uploadSoftBody(state, ffdUniforms, toModel);
      lastSoftState = state;
      lastSoftRevision = state.revision;
    } else if (!state) {
      ffdUniforms.uFfdActive.value = 0;
      lastSoftRevision = -1;
    }

    for (let i = 0; i < 4; i++) {
      const id = WHEEL_IDS[i];
      const w = p.wheels[i];
      if (!w) continue;
      const isFront = id === 'fl' || id === 'fr';
      steerPivots[id].rotation.y = isFront ? w.steerAngle : 0;
      steerPivots[id].position.y = baseY[id] + w.compression / scale;
      spinPivots[id].rotation.x = w.spinAngle;
    }

    const dmg = p.damage;
    const frontDroop = dmg ? dmg.front * 0.024 : 0;
    const sideSag = dmg ? (dmg.right - dmg.left) * 0.028 : 0;
    chassis.rotation.x = p.pitch + frontDroop;
    chassis.rotation.z = p.roll + sideSag;
    chassis.position.y = p.heave;

    // No perpetual wing vibration: only flex while the chassis is still settling.
    if (wingGroup && dmg) {
      wingGroup.visible = !dmg.wingDetached;
      wingGroup.rotation.z = (dmg.left - dmg.right) * dmg.rear * 0.12 +
        (state?.active ? Math.sin(nowMs * 0.025) * dmg.rear * 0.006 : 0);
      wingGroup.rotation.x = dmg.rear * 0.18;
      wingGroup.position.y = wingBaseY - dmg.rear * 0.04;
    }
    if (dmg && dmg.overall > 0) {
      hasAnyDamage = true;
      bodyMat.roughness = Math.min(0.68, basePaintRough + dmg.overall * 0.28);
      bodyMat.clearcoat = Math.max(0.22, baseClearcoat * (1 - dmg.overall * 0.65));
    }

    // Reactive headlights & flicker when heavily damaged
    let hlMult = p.headlightsOn ? 3.8 : 1.5;
    if (dmg && dmg.front > 0.48) {
      flickerPhase += 0.4;
      if (dmg.front > 0.82) hlMult = 0.08;
      else if (Math.sin(flickerPhase * 11) > 0.45) hlMult *= 0.14;
    }
    frontLightMat.emissiveIntensity = hlMult;
    const tailInt = (p.headlightsOn ? 0.95 : 0.38) + p.brake * 2.4;
    rearLightMat.emissiveIntensity = tailInt;
    for (const bm of brakeTexMats) {
      bm.emissiveIntensity = (p.headlightsOn ? 0.72 : 0.32) + p.brake * 2.0;
    }
    glowMat.opacity = (p.headlightsOn ? 0.1 : 0.02) + p.brake * 0.36;

    if (cockpit) {
      steering.rotation.z = -p.steerAngle * 3.2;
      for (let i = 0; i < 7; i++) {
        const on = p.rpmRatio >= 0.62 + (i / 6) * 0.34;
        ledMats[i].color.set(on ? (i < 3 ? '#22c55e' : i < 5 ? '#f59e0b' : '#ef4444') : '#14161a');
      }
    }
  };

  return {
    root,
    chassis,
    setPaint(np: PaintFinish) {
      const nextP = computePaintParams(np);
      baseBodyColor.copy(nextP.color);
      bodyMat.color.copy(nextP.color);
      bodyMat.metalness = nextP.metalness;
      basePaintRough = nextP.roughness;
      baseClearcoat = nextP.clearcoat;
      if (!hasAnyDamage) {
        bodyMat.roughness = basePaintRough;
        bodyMat.clearcoat = baseClearcoat;
      }
      if (spec.archetype !== 'm4csl') {
        accentMat.color.set(np.accentHex);
      }
    },
    setCockpitVisibility(vv: boolean) {
      cockpit = vv;
      interior.visible = vv;
      tintedGlassMat.opacity = vv ? 0.12 : 0.46;
      clearGlassMat.opacity = vv ? 0.08 : spec.archetype === 'gt3' ? 0.28 : 0.15;
    },
    applyImpact,
    resetDamage,
    update,
    dispose() {
      for (const g of ownGeos) g.dispose();
      for (const m of ownMats) m.dispose();
    },
  };
}

/**
 * Returns a car visual that starts with a hidden procedural stand-in and swaps
 * to the real photoreal model as soon as it has decoded.
 */
export function buildCarVisual(
  spec: CarSpec,
  paint: PaintFinish,
  textures: TextureLibrary,
  numberOverride?: string,
  isPlayer = false
): CarVisualHandle {
  const root = new THREE.Group();
  const fallback = buildProceduralCarVisual(spec, paint, textures, numberOverride, isPlayer);
  root.add(fallback.root);
  fallback.root.visible = false;

  let active: CarVisualHandle = fallback;
  let curPaint = paint;
  let cockpit = false;
  let disposed = false;
  let lastUpdate: UpdateParams | null = null;
  const fallbackTimer = window.setTimeout(() => {
    if (!disposed && active === fallback) fallback.root.visible = true;
  }, 2800);

  loadTemplate(spec.archetype).then((tpl) => {
    window.clearTimeout(fallbackTimer);
    if (disposed || !tpl) {
      if (!disposed) fallback.root.visible = true;
      return;
    }
    let mh: CarVisualHandle;
    try {
      mh = instantiate(tpl, spec, curPaint, textures, isPlayer);
    } catch (err) {
      console.warn(`APEX GT: model instantiate failed (${spec.archetype})`, err);
      fallback.root.visible = true;
      return;
    }
    root.remove(fallback.root);
    fallback.dispose();
    root.add(mh.root);
    mh.setCockpitVisibility(cockpit);
    if (lastUpdate) mh.update(lastUpdate);
    active = mh;
  });

  return {
    root,
    chassis: root,
    setPaint(np: PaintFinish, num?: string) {
      curPaint = np;
      active.setPaint(np, num);
    },
    setCockpitVisibility(vv: boolean) {
      cockpit = vv;
      active.setCockpitVisibility(vv);
    },
    applyImpact(lx, ly, lz, intensity, damage) {
      active.applyImpact?.(lx, ly, lz, intensity, damage);
    },
    resetDamage() {
      active.resetDamage?.();
    },
    update(p: UpdateParams) {
      lastUpdate = p;
      active.update(p);
    },
    dispose() {
      disposed = true;
      window.clearTimeout(fallbackTimer);
      active.dispose();
    },
  };
}
