import * as THREE from 'three';

// Deterministic fast PRNG so procedural textures look sharp and consistent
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

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  return [c, ctx];
}

export interface TextureLibrary {
  asphaltMap: THREE.CanvasTexture;
  asphaltBump: THREE.CanvasTexture;
  asphaltRough: THREE.CanvasTexture;
  grassMap: THREE.CanvasTexture;
  grassBump: THREE.CanvasTexture;
  gravelMap: THREE.CanvasTexture;
  gravelBump: THREE.CanvasTexture;
  carbonMap: THREE.CanvasTexture;
  carbonBump: THREE.CanvasTexture;
  rotorMap: THREE.CanvasTexture;
  checkerMap: THREE.CanvasTexture;
  contactShadowMap: THREE.CanvasTexture;
  particleSoftMap: THREE.CanvasTexture;
  armcoMap: THREE.CanvasTexture;
  armcoBump: THREE.CanvasTexture;
  getKerbTexture: (colors: [string, string, string?]) => THREE.CanvasTexture;
  kerbBump: THREE.CanvasTexture;
  getBrakeBoard: (meters: number) => THREE.CanvasTexture;
  getChevronBoard: (dir: -1 | 1) => THREE.CanvasTexture;
  getSponsorBoard: (variant: number) => THREE.CanvasTexture;
  getNumberPlate: (num: string, accent: string) => THREE.CanvasTexture;
  dispose: () => void;
}

export function createTextureLibrary(maxAnisotropy: number): TextureLibrary {
  const aniso = Math.min(16, Math.max(1, maxAnisotropy));
  const allTextures: THREE.Texture[] = [];

  const reg = (
    canvas: HTMLCanvasElement,
    repeat = true,
    srgb = true,
    useAniso = true
  ): THREE.CanvasTexture => {
    const tex = new THREE.CanvasTexture(canvas);
    if (repeat) {
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
    } else {
      tex.wrapS = THREE.ClampToEdgeWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
    }
    tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.anisotropy = useAniso ? aniso : 1;
    tex.needsUpdate = true;
    allTextures.push(tex);
    return tex;
  };

  // --- 1. ASPHALT (diffuse + bump + roughness) ---
  // U runs across track width (0 = left edge, 1 = right edge), V tiles along length
  const [aColC, aCol] = makeCanvas(512, 512);
  const [aBmpC, aBmp] = makeCanvas(512, 512);
  const [aRghC, aRgh] = makeCanvas(512, 512);
  const randA = mulberry32(104729);

  const imgCol = aCol.createImageData(512, 512);
  const imgBmp = aBmp.createImageData(512, 512);
  const imgRgh = aRgh.createImageData(512, 512);

  // Subtle column streaks (rubbered tracks + longitudinal paving bands)
  const colStreak = new Float32Array(512);
  for (let x = 0; x < 512; x++) {
    const u = x / 511;
    // Two darkened tire tracks near center-ish + general center wear
    const track1 = Math.exp(-Math.pow((u - 0.37) / 0.085, 2));
    const track2 = Math.exp(-Math.pow((u - 0.63) / 0.085, 2));
    const center = Math.exp(-Math.pow((u - 0.5) / 0.24, 2));
    const edgeDust = Math.pow(Math.max(0, Math.abs(u - 0.5) - 0.39) / 0.11, 1.5);
    colStreak[x] = -14 * (track1 + track2) - 5 * center + 16 * edgeDust;
  }

  for (let y = 0; y < 512; y++) {
    for (let x = 0; x < 512; x++) {
      const i = (y * 512 + x) * 4;
      const n1 = randA();
      const n2 = randA();
      // Mineral aggregate speckle
      const grain = (n1 - 0.5) * 28 + (n2 > 0.92 ? 22 : 0) - (n2 < 0.06 ? 16 : 0);
      const streak = colStreak[x];
      // Subtle low-freq tileable wave
      const wave =
        Math.sin((x / 512) * Math.PI * 10) * 2.5 +
        Math.cos((y / 512) * Math.PI * 6) * 2.0;

      const base = Math.max(24, Math.min(115, 58 + grain + streak + wave));
      imgCol.data[i] = base * 0.99;
      imgCol.data[i + 1] = base * 1.0;
      imgCol.data[i + 2] = base * 1.04;
      imgCol.data[i + 3] = 255;

      const bVal = Math.max(0, Math.min(255, 128 + grain * 2.6 + wave * 3));
      imgBmp.data[i] = bVal;
      imgBmp.data[i + 1] = bVal;
      imgBmp.data[i + 2] = bVal;
      imgBmp.data[i + 3] = 255;

      // Rubbered grooves are slightly smoother (catch subtle golden-hour sheen!)
      const rubberSmooth = streak < -8 ? -38 : 0;
      const rVal = Math.max(125, Math.min(242, 206 + rubberSmooth + (n1 - 0.5) * 24));
      imgRgh.data[i] = rVal;
      imgRgh.data[i + 1] = rVal;
      imgRgh.data[i + 2] = rVal;
      imgRgh.data[i + 3] = 255;
    }
  }
  aCol.putImageData(imgCol, 0, 0);
  aBmp.putImageData(imgBmp, 0, 0);
  aRgh.putImageData(imgRgh, 0, 0);

  // Subtle longitudinal paving seam
  aCol.fillStyle = 'rgba(18, 20, 24, 0.32)';
  aCol.fillRect(255, 0, 2, 512);
  aCol.fillRect(128, 0, 1, 512);
  aCol.fillRect(384, 0, 1, 512);

  // Crisp slightly weathered white FIA track-limit edge lines
  const drawEdgeLine = (x: number) => {
    aCol.fillStyle = 'rgba(232, 234, 236, 0.88)';
    aCol.fillRect(x, 0, 9, 512);
    // Tiny tire scuff breaks along white line
    for (let s = 0; s < 35; s++) {
      const sy = randA() * 512;
      aCol.fillStyle = `rgba(52, 54, 58, ${0.08 + randA() * 0.22})`;
      aCol.fillRect(x, sy, 9, 2 + randA() * 8);
    }
    aRgh.fillStyle = 'rgba(170,170,170,0.85)';
    aRgh.fillRect(x, 0, 9, 512);
  };
  drawEdgeLine(14);
  drawEdgeLine(512 - 23);

  const asphaltMap = reg(aColC, true, true, true);
  const asphaltBump = reg(aBmpC, true, false, true);
  const asphaltRough = reg(aRghC, true, false, true);
  asphaltMap.wrapS = THREE.ClampToEdgeWrapping;
  asphaltBump.wrapS = THREE.ClampToEdgeWrapping;
  asphaltRough.wrapS = THREE.ClampToEdgeWrapping;

  // --- 2. GRASS (mowed circuit stripes + organic noise) ---
  const [gColC, gCol] = makeCanvas(512, 512);
  const [gBmpC, gBmp] = makeCanvas(512, 512);
  const randG = mulberry32(42197);
  const gImg = gCol.createImageData(512, 512);
  const gBImg = gBmp.createImageData(512, 512);
  for (let y = 0; y < 512; y++) {
    for (let x = 0; x < 512; x++) {
      const i = (y * 512 + x) * 4;
      const stripe = Math.floor(x / 64) % 2 === 0 ? 1.0 : 0.91;
      const n = randG();
      const patch =
        Math.sin((x / 512) * Math.PI * 6) * Math.cos((y / 512) * Math.PI * 6) * 8;
      const r = Math.min(255, Math.max(0, (70 + (n - 0.5) * 28 + patch) * stripe));
      const g = Math.min(255, Math.max(0, (98 + (n - 0.5) * 32 + patch) * stripe));
      const b = Math.min(255, Math.max(0, (46 + (n - 0.5) * 18 + patch * 0.5) * stripe));
      gImg.data[i] = r;
      gImg.data[i + 1] = g;
      gImg.data[i + 2] = b;
      gImg.data[i + 3] = 255;

      const bv = Math.min(255, Math.max(0, 128 + (n - 0.5) * 90));
      gBImg.data[i] = bv;
      gBImg.data[i + 1] = bv;
      gBImg.data[i + 2] = bv;
      gBImg.data[i + 3] = 255;
    }
  }
  gCol.putImageData(gImg, 0, 0);
  gBmp.putImageData(gBImg, 0, 0);
  const grassMap = reg(gColC, true, true, true);
  const grassBump = reg(gBmpC, true, false, true);

  // --- 3. GRAVEL TRAP (raked coarse stone) ---
  const [grColC, grCol] = makeCanvas(256, 256);
  const [grBmpC, grBmp] = makeCanvas(256, 256);
  const randGr = mulberry32(8831);
  const grImg = grCol.createImageData(256, 256);
  const grBImg = grBmp.createImageData(256, 256);
  for (let y = 0; y < 256; y++) {
    const rake = Math.sin((y / 256) * Math.PI * 36) * 10;
    for (let x = 0; x < 256; x++) {
      const i = (y * 256 + x) * 4;
      const n = (randGr() - 0.5) * 48;
      const base = 158 + n + rake;
      grImg.data[i] = Math.min(255, Math.max(80, base * 1.05));
      grImg.data[i + 1] = Math.min(255, Math.max(75, base * 0.99));
      grImg.data[i + 2] = Math.min(255, Math.max(65, base * 0.87));
      grImg.data[i + 3] = 255;
      const bv = Math.min(255, Math.max(0, 128 + n * 1.9 + rake * 2.8));
      grBImg.data[i] = bv;
      grBImg.data[i + 1] = bv;
      grBImg.data[i + 2] = bv;
      grBImg.data[i + 3] = 255;
    }
  }
  grCol.putImageData(grImg, 0, 0);
  grBmp.putImageData(grBImg, 0, 0);
  const gravelMap = reg(grColC, true, true, true);
  const gravelBump = reg(grBmpC, true, false, true);

  // --- 4. CARBON FIBER TWILL ---
  const [cfC, cf] = makeCanvas(64, 64);
  const [cfBC, cfB] = makeCanvas(64, 64);
  for (let y = 0; y < 64; y++) {
    for (let x = 0; x < 64; x++) {
      const cell = (Math.floor(x / 4) + Math.floor(y / 4)) % 2;
      const diag = (x + y) % 8 < 4;
      const v = cell === 0 ? (diag ? 46 : 30) : diag ? 22 : 38;
      cf.fillStyle = `rgb(${v},${v + 1},${v + 3})`;
      cf.fillRect(x, y, 1, 1);
      const bv = cell === 0 ? (diag ? 190 : 110) : diag ? 70 : 150;
      cfB.fillStyle = `rgb(${bv},${bv},${bv})`;
      cfB.fillRect(x, y, 1, 1);
    }
  }
  const carbonMap = reg(cfC, true, true, true);
  carbonMap.repeat.set(8, 8);
  const carbonBump = reg(cfBC, true, false, true);
  carbonBump.repeat.set(8, 8);

  // --- 5. DRILLED BRAKE ROTOR ---
  const [rtC, rt] = makeCanvas(256, 256);
  const cx = 128;
  const cy = 128;
  const grad = rt.createRadialGradient(cx, cy, 42, cx, cy, 126);
  grad.addColorStop(0, '#2a2d32');
  grad.addColorStop(0.36, '#363a40');
  grad.addColorStop(0.38, '#8d949e');
  grad.addColorStop(0.7, '#b5bcc4');
  grad.addColorStop(0.96, '#848b94');
  grad.addColorStop(1, '#3b4047');
  rt.fillStyle = grad;
  rt.fillRect(0, 0, 256, 256);
  // Concentric brushed grooves
  rt.strokeStyle = 'rgba(40,44,50,0.22)';
  rt.lineWidth = 1;
  for (let r = 52; r < 122; r += 4) {
    rt.beginPath();
    rt.arc(cx, cy, r, 0, Math.PI * 2);
    rt.stroke();
  }
  // Cross-drilled cooling holes
  rt.fillStyle = '#181a1e';
  for (let spoke = 0; spoke < 12; spoke++) {
    const baseA = (spoke / 12) * Math.PI * 2;
    for (let k = 0; k < 4; k++) {
      const r = 64 + k * 14;
      const a = baseA + k * 0.085;
      rt.beginPath();
      rt.arc(cx + Math.cos(a) * r, cy + Math.sin(a) * r, 3.1, 0, Math.PI * 2);
      rt.fill();
    }
  }
  const rotorMap = reg(rtC, false, true, false);

  // --- 6. CHECKERED START/FINISH ---
  const [chC, ch] = makeCanvas(512, 128);
  const sq = 32;
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 16; x++) {
      ch.fillStyle = (x + y) % 2 === 0 ? '#ebedf0' : '#1b1d22';
      ch.fillRect(x * sq, y * sq, sq, sq);
    }
  }
  const checkerMap = reg(chC, false, true, true);

  // --- 7. CONTACT SHADOW BLOB ---
  const [csC, cs] = makeCanvas(256, 256);
  cs.clearRect(0, 0, 256, 256);
  const cGrad = cs.createRadialGradient(128, 128, 36, 128, 128, 122);
  cGrad.addColorStop(0, 'rgba(0,0,0,0.88)');
  cGrad.addColorStop(0.55, 'rgba(0,0,0,0.62)');
  cGrad.addColorStop(0.82, 'rgba(0,0,0,0.2)');
  cGrad.addColorStop(1, 'rgba(0,0,0,0)');
  cs.fillStyle = cGrad;
  cs.fillRect(0, 0, 256, 256);
  const contactShadowMap = reg(csC, false, false, false);

  // --- 8. SOFT PARTICLE SPRITE ---
  const [ptC, pt] = makeCanvas(128, 128);
  const pGrad = pt.createRadialGradient(64, 64, 4, 64, 64, 62);
  pGrad.addColorStop(0, 'rgba(255,255,255,0.95)');
  pGrad.addColorStop(0.4, 'rgba(255,255,255,0.52)');
  pGrad.addColorStop(0.78, 'rgba(255,255,255,0.12)');
  pGrad.addColorStop(1, 'rgba(255,255,255,0)');
  pt.fillStyle = pGrad;
  pt.fillRect(0, 0, 128, 128);
  const particleSoftMap = reg(ptC, false, true, false);

  // --- 9. ARMCO CORRUGATED STEEL BARRIER ---
  const [arC, ar] = makeCanvas(256, 128);
  const [arBC, arB] = makeCanvas(256, 128);
  for (let y = 0; y < 128; y++) {
    const wave = Math.sin((y / 128) * Math.PI * 6);
    const v = Math.floor(156 + wave * 34);
    ar.fillStyle = `rgb(${v},${v + 2},${v + 6})`;
    ar.fillRect(0, y, 256, 1);
    const bv = Math.floor(128 + wave * 110);
    arB.fillStyle = `rgb(${bv},${bv},${bv})`;
    arB.fillRect(0, y, 256, 1);
  }
  // Vertical panel seams & rubber scuff marks
  ar.fillStyle = 'rgba(40,45,52,0.45)';
  ar.fillRect(0, 0, 3, 128);
  ar.fillRect(128, 0, 2, 128);
  for (let k = 0; k < 12; k++) {
    ar.fillStyle = `rgba(30,30,34,${0.05 + (k % 3) * 0.04})`;
    ar.fillRect((k * 37) % 256, 52 + (k % 24), 48, 4);
  }
  const armcoMap = reg(arC, true, true, true);
  const armcoBump = reg(arBC, true, false, true);

  // --- 10. KERB TEXTURE + BUMP ---
  const kerbCache = new Map<string, THREE.CanvasTexture>();
  const [kbC, kb] = makeCanvas(64, 256);
  for (let y = 0; y < 256; y++) {
    const groove = Math.sin((y / 256) * Math.PI * 16) * 0.5 + 0.5;
    const bv = Math.floor(90 + groove * 135);
    kb.fillStyle = `rgb(${bv},${bv},${bv})`;
    kb.fillRect(0, y, 64, 1);
  }
  const kerbBump = reg(kbC, true, false, true);

  const getKerbTexture = (colors: [string, string, string?]): THREE.CanvasTexture => {
    const key = colors.join('|');
    const cached = kerbCache.get(key);
    if (cached) return cached;
    const palette = colors[2] ? [colors[0], colors[1], colors[2]] : [colors[0], colors[1]];
    const [kC, k] = makeCanvas(64, 256);
    const bandH = 256 / (palette.length * 2);
    for (let i = 0; i < palette.length * 2; i++) {
      k.fillStyle = palette[i % palette.length];
      k.fillRect(0, i * bandH, 64, bandH + 1);
    }
    // Weathered rubber scuffs on apex side
    const rk = mulberry32(991);
    for (let i = 0; i < 60; i++) {
      k.fillStyle = `rgba(25,26,30,${0.06 + rk() * 0.16})`;
      k.fillRect(rk() * 44, rk() * 256, 8 + rk() * 20, 2 + rk() * 6);
    }
    const tex = reg(kC, true, true, true);
    kerbCache.set(key, tex);
    return tex;
  };

  // --- 11. BRAKING DISTANCE BOARDS (200 / 150 / 100 / 50) ---
  const brakeBoardCache = new Map<number, THREE.CanvasTexture>();
  const getBrakeBoard = (meters: number): THREE.CanvasTexture => {
    const cached = brakeBoardCache.get(meters);
    if (cached) return cached;
    const [bC, b] = makeCanvas(256, 160);
    b.fillStyle = '#f3f4f6';
    b.fillRect(0, 0, 256, 160);
    b.fillStyle = '#dc2626';
    b.fillRect(0, 0, 256, 18);
    b.fillRect(0, 142, 256, 18);
    b.strokeStyle = '#111827';
    b.lineWidth = 6;
    b.strokeRect(3, 3, 250, 154);
    b.fillStyle = '#0f172a';
    b.font = 'bold 92px Rajdhani, sans-serif';
    b.textAlign = 'center';
    b.textBaseline = 'middle';
    b.fillText(String(meters), 128, 84);
    const tex = reg(bC, false, true, true);
    brakeBoardCache.set(meters, tex);
    return tex;
  };

  // Corner direction chevron arrows (dir = 1 => pointing RIGHT, -1 => LEFT)
  const chevronCache = new Map<number, THREE.CanvasTexture>();
  const getChevronBoard = (dir: -1 | 1): THREE.CanvasTexture => {
    const cached = chevronCache.get(dir);
    if (cached) return cached;
    const [cC, ctx] = makeCanvas(256, 128);
    ctx.fillStyle = '#111827';
    ctx.fillRect(0, 0, 256, 128);
    ctx.fillStyle = '#facc15';
    for (const bx of [54, 152]) {
      ctx.beginPath();
      if (dir === 1) {
        ctx.moveTo(bx - 28, 18);
        ctx.lineTo(bx + 12, 18);
        ctx.lineTo(bx + 46, 64);
        ctx.lineTo(bx + 12, 110);
        ctx.lineTo(bx - 28, 110);
        ctx.lineTo(bx + 6, 64);
      } else {
        ctx.moveTo(bx + 68, 18);
        ctx.lineTo(bx + 28, 18);
        ctx.lineTo(bx - 6, 64);
        ctx.lineTo(bx + 28, 110);
        ctx.lineTo(bx + 68, 110);
        ctx.lineTo(bx + 34, 64);
      }
      ctx.closePath();
      ctx.fill();
    }
    ctx.strokeStyle = '#f8fafc';
    ctx.lineWidth = 4;
    ctx.strokeRect(2, 2, 252, 124);
    const tex = reg(cC, false, true, true);
    chevronCache.set(dir, tex);
    return tex;
  };

  // --- 12. SPONSOR BOARDS ---
  const sponsors = [
    { bg: '#0f172a', fg: '#ffffff', accent: '#e11d48', title: 'APEX GT', sub: 'MOTORSPORT' },
    { bg: '#b91c1c', fg: '#ffffff', accent: '#facc15', title: 'KORSA', sub: 'RACING TIRES' },
    { bg: '#f8fafc', fg: '#0f172a', accent: '#0284c7', title: 'BREMBA', sub: 'CARBON CERAMIC' },
    { bg: '#111827', fg: '#facc15', accent: '#ffffff', title: 'VELOCE', sub: 'SYNTHETIC OIL' },
    { bg: '#1e3a8a', fg: '#ffffff', accent: '#38bdf8', title: 'KURO WORKS', sub: 'ENGINEERING' },
  ];
  const sponsorCache = new Map<number, THREE.CanvasTexture>();
  const getSponsorBoard = (variant: number): THREE.CanvasTexture => {
    const idx = Math.abs(variant) % sponsors.length;
    const cached = sponsorCache.get(idx);
    if (cached) return cached;
    const s = sponsors[idx];
    const [sC, ctx] = makeCanvas(512, 128);
    ctx.fillStyle = s.bg;
    ctx.fillRect(0, 0, 512, 128);
    ctx.fillStyle = s.accent;
    ctx.fillRect(0, 0, 18, 128);
    ctx.fillRect(494, 0, 18, 128);
    ctx.fillRect(18, 114, 476, 14);
    ctx.fillStyle = s.fg;
    ctx.font = '700 56px Rajdhani, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(s.title, 256, 54);
    ctx.fillStyle = s.accent;
    ctx.font = '600 20px Inter, sans-serif';
    ctx.fillText(s.sub, 256, 94);
    const tex = reg(sC, false, true, true);
    sponsorCache.set(idx, tex);
    return tex;
  };

  // --- 13. CAR DOOR NUMBER PLATE ---
  const numCache = new Map<string, THREE.CanvasTexture>();
  const getNumberPlate = (num: string, accent: string): THREE.CanvasTexture => {
    const key = `${num}|${accent}`;
    const cached = numCache.get(key);
    if (cached) return cached;
    const [nC, ctx] = makeCanvas(128, 128);
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(0, 0, 128, 128);
    ctx.fillStyle = accent;
    ctx.fillRect(0, 0, 128, 26);
    ctx.fillStyle = '#ffffff';
    ctx.font = '700 16px Rajdhani, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('APEX GT', 64, 13);
    ctx.fillStyle = '#0f172a';
    ctx.font = '700 78px Rajdhani, sans-serif';
    ctx.fillText(num, 64, 80);
    const tex = reg(nC, false, true, false);
    numCache.set(key, tex);
    return tex;
  };

  return {
    asphaltMap,
    asphaltBump,
    asphaltRough,
    grassMap,
    grassBump,
    gravelMap,
    gravelBump,
    carbonMap,
    carbonBump,
    rotorMap,
    checkerMap,
    contactShadowMap,
    particleSoftMap,
    armcoMap,
    armcoBump,
    getKerbTexture,
    kerbBump,
    getBrakeBoard,
    getChevronBoard,
    getSponsorBoard,
    getNumberPlate,
    dispose: () => {
      for (const t of allTextures) t.dispose();
      allTextures.length = 0;
    },
  };
}
