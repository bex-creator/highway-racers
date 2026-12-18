import * as THREE from 'three';
import type { CarPhysics } from './physics';
import type { TextureLibrary } from './textures';

const MAX_SKID_QUADS = 1400;
const MAX_PARTICLES = 360;
const MAX_DEBRIS = 28;

interface DebrisChunk {
  alive: boolean;
  age: number;
  life: number;
  groundY: number;
  x: number;
  y: number;
  z: number;
  rotX: number;
  rotY: number;
  rotZ: number;
  scaleX: number;
  scaleY: number;
  scaleZ: number;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  rz: number;
}

interface SkidPrev {
  active: boolean;
  lx: number;
  ly: number;
  lz: number;
  rx: number;
  ry: number;
  rz: number;
}

interface Particle {
  alive: boolean;
  age: number;
  life: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  sizeStart: number;
  sizeEnd: number;
  r: number;
  g: number;
  b: number;
  gravity: number;
}

export class EffectsSystem {
  public readonly group = new THREE.Group();
  /** LOW graphics mode: skip tire-smoke/dust particle emission (skidmarks stay, they are nearly free). */
  public lowQuality = false;
  private lowQualityCarry = 0;

  // Persistent pooled skidmark quads
  private skidGeo: THREE.BufferGeometry;
  private skidMat: THREE.MeshBasicMaterial;
  private skidPos: Float32Array;
  private skidCol: Float32Array;
  private skidCursor = 0;
  private skidPrev = new Map<string, [SkidPrev, SkidPrev, SkidPrev, SkidPrev]>();

  // Pooled soft particles (tire smoke, gravel dust, collision sparks, engine steam)
  private particles: Particle[] = [];
  private partCursor = 0;
  private partAliveCount = 0;
  private partDtAccum = 0;
  private lastSparkMs = 0;
  private lastDebrisMs = 0;
  private partGeo: THREE.BufferGeometry;
  private partMat: THREE.PointsMaterial;
  private partPos: Float32Array;
  private partCol: Float32Array;

  // Single-draw-call pooled 3D flying debris (InstancedMesh pre-warmed at startup => zero compile spike!)
  private debris: DebrisChunk[] = [];
  private debrisCursor = 0;
  private debrisAliveCount = 0;
  private debrisGeo: THREE.BufferGeometry;
  private debrisMat: THREE.MeshStandardMaterial;
  private debrisInst: THREE.InstancedMesh;
  private readonly tmpDummy = new THREE.Object3D();
  private readonly tmpColor = new THREE.Color();

  constructor(textures: TextureLibrary) {
    // --- Skidmarks ---
    this.skidPos = new Float32Array(MAX_SKID_QUADS * 6 * 3);
    this.skidCol = new Float32Array(MAX_SKID_QUADS * 6 * 3);
    this.skidGeo = new THREE.BufferGeometry();
    this.skidGeo.setAttribute('position', new THREE.BufferAttribute(this.skidPos, 3));
    this.skidGeo.setAttribute('color', new THREE.BufferAttribute(this.skidCol, 3));
    this.skidMat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.52,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -3,
    });
    const skidMesh = new THREE.Mesh(this.skidGeo, this.skidMat);
    skidMesh.frustumCulled = false;
    skidMesh.renderOrder = 3;
    this.group.add(skidMesh);

    // --- Particles ---
    this.partPos = new Float32Array(MAX_PARTICLES * 3);
    this.partCol = new Float32Array(MAX_PARTICLES * 3);
    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.particles.push({
        alive: false,
        age: 0,
        life: 1,
        x: 0,
        y: -999,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        sizeStart: 0.4,
        sizeEnd: 2.0,
        r: 0.9,
        g: 0.9,
        b: 0.9,
        gravity: 0,
      });
      this.partPos[i * 3 + 1] = -999;
    }
    this.partGeo = new THREE.BufferGeometry();
    this.partGeo.setAttribute('position', new THREE.BufferAttribute(this.partPos, 3));
    this.partGeo.setAttribute('color', new THREE.BufferAttribute(this.partCol, 3));
    this.partMat = new THREE.PointsMaterial({
      size: 1.55,
      map: textures.particleSoftMap,
      vertexColors: true,
      transparent: true,
      opacity: 0.56,
      depthWrite: false,
      sizeAttenuation: true,
    });
    const pts = new THREE.Points(this.partGeo, this.partMat);
    pts.frustumCulled = false;
    pts.renderOrder = 5;
    this.group.add(pts);

    // --- Single InstancedMesh 3D Debris pool (1 draw call, pre-compiled on frame 1) ---
    this.debrisGeo = new THREE.BoxGeometry(0.28, 0.04, 0.19);
    this.debrisMat = new THREE.MeshStandardMaterial({
      color: '#ffffff',
      roughness: 0.48,
      metalness: 0.3,
    });
    this.debrisInst = new THREE.InstancedMesh(this.debrisGeo, this.debrisMat, MAX_DEBRIS);
    this.debrisInst.frustumCulled = false;
    this.tmpDummy.position.set(0, -999, 0);
    this.tmpDummy.scale.set(0, 0, 0);
    this.tmpDummy.updateMatrix();
    this.tmpColor.set('#1c2026');
    for (let i = 0; i < MAX_DEBRIS; i++) {
      this.debrisInst.setMatrixAt(i, this.tmpDummy.matrix);
      this.debrisInst.setColorAt(i, this.tmpColor);
      this.debris.push({
        alive: false,
        age: 0,
        life: 3,
        groundY: 0,
        x: 0,
        y: -999,
        z: 0,
        rotX: 0,
        rotY: 0,
        rotZ: 0,
        scaleX: 1,
        scaleY: 1,
        scaleZ: 1,
        vx: 0,
        vy: 0,
        vz: 0,
        rx: 0,
        ry: 0,
        rz: 0,
      });
    }
    this.debrisInst.instanceMatrix.needsUpdate = true;
    if (this.debrisInst.instanceColor) this.debrisInst.instanceColor.needsUpdate = true;
    this.group.add(this.debrisInst);
  }

  public clear(): void {
    this.skidPos.fill(0);
    this.skidCursor = 0;
    this.skidPrev.clear();
    (this.skidGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.particles[i].alive = false;
      this.partPos[i * 3 + 1] = -999;
    }
    this.partAliveCount = 0;
    this.partDtAccum = 0;
    (this.partGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;

    this.tmpDummy.position.set(0, -999, 0);
    this.tmpDummy.scale.set(0, 0, 0);
    this.tmpDummy.updateMatrix();
    for (let i = 0; i < MAX_DEBRIS; i++) {
      this.debris[i].alive = false;
      this.debrisInst.setMatrixAt(i, this.tmpDummy.matrix);
    }
    this.debrisAliveCount = 0;
    this.debrisInst.instanceMatrix.needsUpdate = true;
  }

  public spawnDebris(
    x: number,
    y: number,
    z: number,
    groundY: number,
    baseVx: number,
    baseVz: number,
    intensity: number,
    colorHex: string,
    isWing = false
  ): void {
    if (this.lowQuality && !isWing) return;
    const now = performance.now();
    if (!isWing && now - this.lastDebrisMs < 85) return;
    if (!isWing) this.lastDebrisMs = now;

    const count = isWing ? 1 : Math.min(5, Math.max(2, Math.floor(2 + intensity * 3.5)));
    for (let i = 0; i < count; i++) {
      const slot = this.debrisCursor;
      this.debrisCursor = (this.debrisCursor + 1) % MAX_DEBRIS;
      const d = this.debris[slot];
      if (!d.alive) {
        d.alive = true;
        this.debrisAliveCount++;
      }
      d.age = 0;
      d.life = isWing ? 6.0 : 2.5 + Math.random() * 1.2;
      d.groundY = groundY + (isWing ? 0.05 : 0.03);
      d.x = x + (Math.random() - 0.5) * 0.4;
      d.y = y + (isWing ? 0.35 : 0.1) + Math.random() * 0.2;
      d.z = z + (Math.random() - 0.5) * 0.4;
      d.rotX = Math.random() * 3;
      d.rotY = Math.random() * 3;
      d.rotZ = Math.random() * 3;
      if (isWing) {
        d.scaleX = 5.4;
        d.scaleY = 1.25;
        d.scaleZ = 1.45;
      } else {
        const sc = 0.6 + Math.random() * 0.85;
        d.scaleX = sc;
        d.scaleY = sc;
        d.scaleZ = sc;
      }
      this.tmpColor.set(isWing || i % 2 === 0 ? '#1c2026' : colorHex);
      this.debrisInst.setColorAt(slot, this.tmpColor);
      const a = Math.random() * Math.PI * 2;
      const kick = isWing ? 4 + Math.random() * 3 : 3 + Math.random() * 8 * intensity;
      d.vx = baseVx * 0.55 + Math.cos(a) * kick;
      d.vz = baseVz * 0.55 + Math.sin(a) * kick;
      d.vy = (isWing ? 5.2 : 3.2 + Math.random() * 4.5) * (0.65 + intensity * 0.5);
      d.rx = (Math.random() - 0.5) * 12;
      d.ry = (Math.random() - 0.5) * 10;
      d.rz = (Math.random() - 0.5) * 12;
    }
    if (this.debrisInst.instanceColor) this.debrisInst.instanceColor.needsUpdate = true;
  }

  private spawnParticle(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    life: number,
    r: number,
    g: number,
    b: number,
    gravity: number
  ): void {
    const p = this.particles[this.partCursor];
    this.partCursor = (this.partCursor + 1) % MAX_PARTICLES;
    if (!p.alive) {
      p.alive = true;
      this.partAliveCount++;
    }
    p.age = 0;
    p.life = life;
    p.x = x;
    p.y = y;
    p.z = z;
    p.vx = vx;
    p.vy = vy;
    p.vz = vz;
    p.r = r;
    p.g = g;
    p.b = b;
    p.gravity = gravity;
  }

  /** Soft dust/smoke puff for heavy impacts (skipped in LOW graphics mode). */
  public spawnBurst(x: number, y: number, z: number, count: number, r: number, g: number, b: number): void {
    if (this.lowQuality) return;
    for (let i = 0; i < count; i++) {
      this.spawnParticle(
        x + (Math.random() - 0.5) * 0.6,
        y + Math.random() * 0.35,
        z + (Math.random() - 0.5) * 0.6,
        (Math.random() - 0.5) * 3.2,
        1.4 + Math.random() * 2.6,
        (Math.random() - 0.5) * 3.2,
        0.7 + Math.random() * 0.7,
        r,
        g,
        b,
        0.8
      );
    }
  }

  public spawnSparks(x: number, y: number, z: number, intensity: number): void {
    if (this.lowQuality) return;
    const now = performance.now();
    if (now - this.lastSparkMs < 55) return;
    this.lastSparkMs = now;
    const count = Math.floor(6 + intensity * 12);
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const spd = 4 + Math.random() * 14 * intensity;
      this.spawnParticle(
        x + (Math.random() - 0.5) * 0.3,
        y + (Math.random() - 0.5) * 0.25,
        z + (Math.random() - 0.5) * 0.3,
        Math.cos(a) * spd,
        2.5 + Math.random() * 7 * intensity,
        Math.sin(a) * spd,
        0.22 + Math.random() * 0.24,
        1.0,
        0.65 + Math.random() * 0.3,
        0.15,
        -18
      );
    }
  }

  private pushSkidQuad(
    prev: SkidPrev,
    lx: number,
    ly: number,
    lz: number,
    rx: number,
    ry: number,
    rz: number,
    r: number,
    g: number,
    b: number
  ): void {
    const base = this.skidCursor * 6 * 3;
    this.skidCursor = (this.skidCursor + 1) % MAX_SKID_QUADS;
    const p = this.skidPos;
    const c = this.skidCol;

    // Triangle 1: prevL, prevR, currL
    p[base] = prev.lx; p[base + 1] = prev.ly; p[base + 2] = prev.lz;
    p[base + 3] = prev.rx; p[base + 4] = prev.ry; p[base + 5] = prev.rz;
    p[base + 6] = lx; p[base + 7] = ly; p[base + 8] = lz;
    // Triangle 2: prevR, currR, currL
    p[base + 9] = prev.rx; p[base + 10] = prev.ry; p[base + 11] = prev.rz;
    p[base + 12] = rx; p[base + 13] = ry; p[base + 14] = rz;
    p[base + 15] = lx; p[base + 16] = ly; p[base + 17] = lz;

    for (let i = 0; i < 6; i++) {
      c[base + i * 3] = r;
      c[base + i * 3 + 1] = g;
      c[base + i * 3 + 2] = b;
    }
  }

  public update(cars: CarPhysics[], dt: number): void {
    let skidDirty = false;

    for (const car of cars) {
      let arr = this.skidPrev.get(car.id);
      if (!arr) {
        const mk = (): SkidPrev => ({ active: false, lx: 0, ly: 0, lz: 0, rx: 0, ry: 0, rz: 0 });
        arr = [mk(), mk(), mk(), mk()];
        this.skidPrev.set(car.id, arr);
      }

      const lxDir = Math.cos(car.yaw);
      const lzDir = -Math.sin(car.yaw);

      for (let i = 0; i < 4; i++) {
        const w = car.wheels[i];
        const prev = arr[i];
        const halfW = (i < 2 ? car.spec.wheelWidthF : car.spec.wheelWidthR) * 0.48;
        const wy = w.worldY + 0.032;
        const lx = w.worldX + lxDir * halfW;
        const lz = w.worldZ + lzDir * halfW;
        const rx = w.worldX - lxDir * halfW;
        const rz = w.worldZ - lzDir * halfW;

        if (w.isSkidding) {
          if (prev.active) {
            const distSq = (lx - prev.lx) * (lx - prev.lx) + (lz - prev.lz) * (lz - prev.lz);
            if (distSq > 0.14 && distSq < 18) {
              const isDirt = w.surface === 'gravel' || w.surface === 'grass';
              this.pushSkidQuad(
                prev,
                lx,
                wy,
                lz,
                rx,
                wy,
                rz,
                isDirt ? 0.24 : 0.05,
                isDirt ? 0.2 : 0.05,
                isDirt ? 0.14 : 0.06
              );
              skidDirty = true;
              prev.lx = lx; prev.ly = wy; prev.lz = lz;
              prev.rx = rx; prev.ry = wy; prev.rz = rz;
            } else if (distSq >= 18) {
              prev.active = false;
            }
          } else {
            prev.active = true;
            prev.lx = lx; prev.ly = wy; prev.lz = lz;
            prev.rx = rx; prev.ry = wy; prev.rz = rz;
          }

          // Emit tire smoke (asphalt) or warm dust spray (gravel/grass)
          const emitProb = car.isPlayer ? 0.55 : 0.22;
          if (!this.lowQuality && Math.random() < emitProb) {
            const isGravel = w.surface === 'gravel';
            const isGrass = w.surface === 'grass';
            const r = isGravel ? 0.72 : isGrass ? 0.45 : 0.86;
            const g = isGravel ? 0.64 : isGrass ? 0.48 : 0.87;
            const b = isGravel ? 0.52 : isGrass ? 0.34 : 0.9;
            this.spawnParticle(
              w.worldX + (Math.random() - 0.5) * 0.25,
              w.worldY + 0.16,
              w.worldZ + (Math.random() - 0.5) * 0.25,
              car.vx * 0.12 + (Math.random() - 0.5) * 1.8,
              0.7 + Math.random() * 1.4,
              car.vz * 0.12 + (Math.random() - 0.5) * 1.8,
              0.45 + Math.random() * 0.38,
              r,
              g,
              b,
              isGravel ? -3.2 : 0.5
            );
          }
        } else {
          prev.active = false;
        }
      }

      // Engine hood smoke / steam when front radiator/engine is damaged
      if (!this.lowQuality && car.damage.engine > 0.22 && Math.random() < car.damage.engine * 0.48) {
        const fx = Math.sin(car.yaw);
        const fz = Math.cos(car.yaw);
        const hx = car.x + fx * (car.spec.length * 0.32);
        const hz = car.z + fz * (car.spec.length * 0.32);
        const dark = car.damage.engine > 0.65 ? 0.32 : 0.78;
        this.spawnParticle(
          hx + (Math.random() - 0.5) * 0.35,
          car.y + car.spec.height * 0.56,
          hz + (Math.random() - 0.5) * 0.35,
          car.vx * 0.3 + (Math.random() - 0.5) * 0.9,
          1.6 + Math.random() * 1.8,
          car.vz * 0.3 + (Math.random() - 0.5) * 0.9,
          0.55 + Math.random() * 0.45,
          dark,
          dark * 0.98,
          dark * 0.96,
          0.9
        );
      }
    }

    if (skidDirty) {
      (this.skidGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
      (this.skidGeo.attributes.color as THREE.BufferAttribute).needsUpdate = true;
    }

    // Update 3D tumbling debris chunks (single InstancedMesh matrix upload, only when active)
    if (this.debrisAliveCount > 0) {
      const dummy = this.tmpDummy;
      for (let i = 0; i < MAX_DEBRIS; i++) {
        const d = this.debris[i];
        if (!d.alive) continue;
        d.age += dt;
        if (d.age >= d.life) {
          d.alive = false;
          this.debrisAliveCount--;
          dummy.position.set(0, -999, 0);
          dummy.scale.set(0, 0, 0);
          dummy.updateMatrix();
          this.debrisInst.setMatrixAt(i, dummy.matrix);
          continue;
        }
        d.vy -= 14.5 * dt;
        d.x += d.vx * dt;
        d.y += d.vy * dt;
        d.z += d.vz * dt;
        if (d.y <= d.groundY) {
          d.y = d.groundY;
          if (Math.abs(d.vy) > 1.2) {
            d.vy = -d.vy * 0.36;
            d.vx *= 0.72;
            d.vz *= 0.72;
            d.rx *= 0.65;
            d.rz *= 0.65;
          } else {
            d.vy = 0;
            d.vx *= 1 - Math.min(1, dt * 4.2);
            d.vz *= 1 - Math.min(1, dt * 4.2);
            d.rx *= 0.85;
            d.ry *= 0.85;
            d.rz *= 0.85;
          }
        }
        d.rotX += d.rx * dt;
        d.rotY += d.ry * dt;
        d.rotZ += d.rz * dt;
        dummy.position.set(d.x, d.y, d.z);
        dummy.rotation.set(d.rotX, d.rotY, d.rotZ);
        dummy.scale.set(d.scaleX, d.scaleY, d.scaleZ);
        dummy.updateMatrix();
        this.debrisInst.setMatrixAt(i, dummy.matrix);
      }
      this.debrisInst.instanceMatrix.needsUpdate = true;
    }

    // Update particles only when at least one is alive (skip idle GPU uploads completely)
    if (this.partAliveCount === 0) return;
    this.partDtAccum += dt;
    this.lowQualityCarry = (this.lowQualityCarry + 1) % 3;
    if (this.lowQuality && this.lowQualityCarry !== 0) return;
    const pDt = this.partDtAccum;
    this.partDtAccum = 0;

    for (let i = 0; i < MAX_PARTICLES; i++) {
      const p = this.particles[i];
      if (!p.alive) continue;
      p.age += pDt;
      if (p.age >= p.life) {
        p.alive = false;
        this.partAliveCount--;
        this.partPos[i * 3 + 1] = -999;
        continue;
      }
      p.vy += p.gravity * pDt;
      const drag = 1 - Math.min(1, pDt * 1.6);
      p.vx *= drag;
      p.vz *= drag;
      p.x += p.vx * pDt;
      p.y += p.vy * pDt;
      p.z += p.vz * pDt;
      const fade = 1 - p.age / p.life;
      this.partPos[i * 3] = p.x;
      this.partPos[i * 3 + 1] = p.y;
      this.partPos[i * 3 + 2] = p.z;
      this.partCol[i * 3] = p.r * fade;
      this.partCol[i * 3 + 1] = p.g * fade;
      this.partCol[i * 3 + 2] = p.b * fade;
    }
    (this.partGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.partGeo.attributes.color as THREE.BufferAttribute).needsUpdate = true;
  }

  public dispose(): void {
    this.skidGeo.dispose();
    this.skidMat.dispose();
    this.partGeo.dispose();
    this.partMat.dispose();
    this.debrisGeo.dispose();
    this.debrisMat.dispose();
  }
}
