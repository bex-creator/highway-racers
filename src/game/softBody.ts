export const SOFT_BODY_X = 7;
export const SOFT_BODY_Y = 3;
export const SOFT_BODY_Z = 13;
export const SOFT_BODY_NODES = SOFT_BODY_X * SOFT_BODY_Y * SOFT_BODY_Z;

const STEP = 1 / 240;
const MAX_STEPS = 12;
const ITERATIONS = 3;
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

export interface ChassisDimensions {
  width: number;
  height: number;
  length: number;
  weightKg: number;
}

export interface SoftBodyState {
  readonly offsets: Float32Array;
  readonly revision: number;
  readonly active: boolean;
  readonly deformed: boolean;
}

interface Beam {
  a: number;
  b: number;
  originalLength: number;
  restLength: number;
  compliance: number;
  yieldStrain: number;
  lambda: number;
}

export interface StructuralDamage {
  front: number;
  rear: number;
  left: number;
  right: number;
}

/**
 * BeamNG-style deformable chassis: a rigid passenger safety cell wrapped in a
 * fine 7x3x13 node-and-beam lattice. XPBD distance constraints carry structural,
 * shear and torsional loads; beams that strain past their yield point shorten or
 * lengthen PERMANENTLY (plastic crumple), while light hits flex and spring back.
 *
 * Only these ~273 nodes are simulated (fixed 240 Hz timestep, stall-bounded),
 * never the rendered mesh — deformation reaches the GPU through a small uniform
 * array, so crashes cost microseconds instead of frame spikes.
 */
export class SoftBodyChassis implements SoftBodyState {
  readonly rest = new Float32Array(SOFT_BODY_NODES * 3);
  readonly positions = new Float32Array(SOFT_BODY_NODES * 3);
  readonly velocities = new Float32Array(SOFT_BODY_NODES * 3);
  readonly offsets = new Float32Array(SOFT_BODY_NODES * 3);
  readonly inverseMass = new Float32Array(SOFT_BODY_NODES);
  readonly structure: StructuralDamage = { front: 0, rear: 0, left: 0, right: 0 };

  private readonly previous = new Float32Array(SOFT_BODY_NODES * 3);
  private readonly anchors = new Float32Array(SOFT_BODY_NODES * 3);
  private readonly anchorStiffness = new Float32Array(SOFT_BODY_NODES);
  private readonly maxTravel = new Float32Array(SOFT_BODY_NODES);
  private readonly beams: Beam[] = [];
  private accumulator = 0;
  private quietTime = 0;
  private awakeTime = 0;
  private publishedPeak = 0;
  active = false;
  deformed = false;
  revision = 0;
  maxDisplacement = 0;

  constructor(readonly dimensions: ChassisDimensions) {
    const { width, height, length, weightKg } = dimensions;
    const index = (x: number, y: number, z: number) => (y * SOFT_BODY_Z + z) * SOFT_BODY_X + x;
    const nodeMass = Math.max(1.5, (weightKg * 0.42) / SOFT_BODY_NODES);

    for (let y = 0; y < SOFT_BODY_Y; y++) {
      for (let z = 0; z < SOFT_BODY_Z; z++) {
        for (let x = 0; x < SOFT_BODY_X; x++) {
          const i = index(x, y, z);
          const j = i * 3;
          this.rest[j] = (x / (SOFT_BODY_X - 1) - 0.5) * width;
          this.rest[j + 1] = (y / (SOFT_BODY_Y - 1)) * height;
          this.rest[j + 2] = (z / (SOFT_BODY_Z - 1) - 0.5) * length;
          // Rigid safety cell around the cockpit; everything else crumples.
          const safetyCell = x >= 2 && x <= 4 && z >= 4 && z <= 8;
          const crumpleZone = z <= 1 || z >= SOFT_BODY_Z - 2;
          const outerSide = x === 0 || x === SOFT_BODY_X - 1;
          this.inverseMass[i] = safetyCell ? 0 : 1 / nodeMass;
          this.anchorStiffness[i] = crumpleZone ? 420 : outerSide ? 900 : 1650;
          // Deep, dramatic crush travel in the nose/tail like a real crumple zone
          this.maxTravel[i] = safetyCell ? 0 : crumpleZone ? 0.62 : outerSide ? 0.46 : 0.34;
        }
      }
    }

    const connect = (a: number, b: number, stiffness: number) => {
      if (this.inverseMass[a] === 0 && this.inverseMass[b] === 0) return;
      const a3 = a * 3;
      const b3 = b * 3;
      const len = Math.hypot(
        this.rest[b3] - this.rest[a3],
        this.rest[b3 + 1] - this.rest[a3 + 1],
        this.rest[b3 + 2] - this.rest[a3 + 2]
      );
      const cabinLink = this.inverseMass[a] === 0 || this.inverseMass[b] === 0;
      this.beams.push({
        a,
        b,
        originalLength: len,
        restLength: len,
        compliance: 1 / (cabinLink ? stiffness : stiffness * 0.22),
        yieldStrain: cabinLink ? 0.08 : 0.018,
        lambda: 0,
      });
    };

    for (let y = 0; y < SOFT_BODY_Y; y++) {
      for (let z = 0; z < SOFT_BODY_Z; z++) {
        for (let x = 0; x < SOFT_BODY_X; x++) {
          const i = index(x, y, z);
          if (x + 1 < SOFT_BODY_X) connect(i, index(x + 1, y, z), 30000);
          if (y + 1 < SOFT_BODY_Y) connect(i, index(x, y + 1, z), 24000);
          if (z + 1 < SOFT_BODY_Z) connect(i, index(x, y, z + 1), 36000);
          if (x + 1 < SOFT_BODY_X && z + 1 < SOFT_BODY_Z) {
            connect(i, index(x + 1, y, z + 1), 16000);
            connect(index(x + 1, y, z), index(x, y, z + 1), 16000);
          }
          if (x + 1 < SOFT_BODY_X && y + 1 < SOFT_BODY_Y) {
            connect(i, index(x + 1, y + 1, z), 13000);
            connect(index(x + 1, y, z), index(x, y + 1, z), 13000);
          }
          if (z + 1 < SOFT_BODY_Z && y + 1 < SOFT_BODY_Y) {
            connect(i, index(x, y + 1, z + 1), 13000);
            connect(index(x, y + 1, z), index(x, y, z + 1), 13000);
          }
        }
      }
    }
    this.reset();
  }

  /** Contact direction is an inward normal in chassis-local coordinates. */
  impact(x: number, y: number, z: number, intensity: number, normalX = -x, normalZ = -z): void {
    if (![x, y, z, intensity, normalX, normalZ].every(Number.isFinite) || intensity < 0.05) return;
    intensity = clamp(intensity, 0, 1);
    x = clamp(x, -this.dimensions.width * 0.5, this.dimensions.width * 0.5);
    y = clamp(y, 0.08, this.dimensions.height);
    z = clamp(z, -this.dimensions.length * 0.5, this.dimensions.length * 0.5);
    const radius = 0.78 + intensity * 0.75;
    const radiusSq = radius * radius;
    const normalLength = Math.hypot(normalX, normalZ) || 1;
    const nx = normalX / normalLength;
    const nz = normalZ / normalLength;
    // Quadratic energy curve: scrapes barely move metal, big hits fold it.
    const speed = 2.0 + intensity * intensity * 46;
    const isNose = z > this.dimensions.length * 0.32;
    const isTail = z < -this.dimensions.length * 0.32;
    // Hoods & boots fold UPWARD under frontal/rear compression, like real sheet metal
    const upKick = isNose || isTail ? 0.55 : 0.16;

    for (let i = 0; i < SOFT_BODY_NODES; i++) {
      if (this.inverseMass[i] === 0) continue;
      const j = i * 3;
      const dx = this.positions[j] - x;
      const dy = this.positions[j + 1] - y;
      const dz = this.positions[j + 2] - z;
      const distanceSq = dx * dx + dy * dy + dz * dz;
      if (distanceSq >= radiusSq) continue;
      const falloff = 1 - Math.sqrt(distanceSq) / radius;
      const kick = speed * Math.pow(falloff, 1.35);
      this.velocities[j] = clamp(this.velocities[j] + nx * kick, -20, 20);
      this.velocities[j + 1] = clamp(this.velocities[j + 1] + kick * upKick, -12, 12);
      this.velocities[j + 2] = clamp(this.velocities[j + 2] + nz * kick, -20, 20);
    }
    this.active = true;
    this.quietTime = 0;
    this.awakeTime = 0;
  }

  advance(dt: number): boolean {
    if (!this.active || !Number.isFinite(dt) || dt <= 0) return false;
    this.accumulator = Math.min(this.accumulator + Math.min(dt, 0.05), STEP * MAX_STEPS);
    let steps = 0;
    while (this.accumulator + 1e-10 >= STEP && this.active && steps < MAX_STEPS) {
      this.accumulator -= STEP;
      this.integrate();
      steps++;
    }
    if (steps === 0) return false;
    this.publish();
    return true;
  }

  private integrate(): void {
    const h = STEP;
    const { positions: p, previous, anchors, velocities: v, inverseMass, beams } = this;
    const damping = Math.exp(-5.2 * h);
    previous.set(p);

    for (let i = 0; i < SOFT_BODY_NODES; i++) {
      if (inverseMass[i] === 0) continue;
      const j = i * 3;
      const spring = this.anchorStiffness[i] * inverseMass[i];
      for (let a = 0; a < 3; a++) {
        v[j + a] = clamp((v[j + a] - (p[j + a] - anchors[j + a]) * spring * h) * damping, -22, 22);
        p[j + a] += v[j + a] * h;
      }
    }

    // Plastic yield: overstressed beams permanently change rest length (crumple memory)
    for (const b of beams) {
      const a3 = b.a * 3;
      const b3 = b.b * 3;
      const len = Math.hypot(p[b3] - p[a3], p[b3 + 1] - p[a3 + 1], p[b3 + 2] - p[a3 + 2]);
      const delta = len - b.restLength;
      const yieldLength = b.originalLength * b.yieldStrain;
      if (Math.abs(delta) > yieldLength) {
        b.restLength = clamp(
          b.restLength + (delta - Math.sign(delta) * yieldLength) * (1 - Math.exp(-80 * h)),
          b.originalLength * 0.5,
          b.originalLength * 1.4
        );
      }
      b.lambda = 0;
    }

    for (let iteration = 0; iteration < ITERATIONS; iteration++) {
      for (const b of beams) {
        const a3 = b.a * 3;
        const b3 = b.b * 3;
        const dx = p[b3] - p[a3];
        const dy = p[b3 + 1] - p[a3 + 1];
        const dz = p[b3 + 2] - p[a3 + 2];
        const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (len < 1e-6) continue;
        const alpha = b.compliance / (h * h);
        const deltaLambda =
          (-(len - b.restLength) - alpha * b.lambda) / (inverseMass[b.a] + inverseMass[b.b] + alpha);
        b.lambda += deltaLambda;
        const aScale = (inverseMass[b.a] * deltaLambda) / len;
        const bScale = (inverseMass[b.b] * deltaLambda) / len;
        p[a3] -= dx * aScale;
        p[a3 + 1] -= dy * aScale;
        p[a3 + 2] -= dz * aScale;
        p[b3] += dx * bScale;
        p[b3 + 1] += dy * bScale;
        p[b3 + 2] += dz * bScale;
      }
    }

    let kinetic = 0;
    let mobile = 0;
    const plasticFlow = 1 - Math.exp(-40 * h);
    for (let i = 0; i < SOFT_BODY_NODES; i++) {
      if (inverseMass[i] === 0) continue;
      mobile++;
      const j = i * 3;
      const dx = p[j] - this.rest[j];
      const dy = p[j + 1] - this.rest[j + 1];
      const dz = p[j + 2] - this.rest[j + 2];
      const len = Math.hypot(dx, dy, dz);
      if (len > this.maxTravel[i]) {
        const factor = this.maxTravel[i] / len;
        p[j] = this.rest[j] + dx * factor;
        p[j + 1] = this.rest[j + 1] + dy * factor;
        p[j + 2] = this.rest[j + 2] + dz * factor;
      }
      p[j + 1] = Math.max(0, p[j + 1]);

      const elasticX = p[j] - anchors[j];
      const elasticY = p[j + 1] - anchors[j + 1];
      const elasticZ = p[j + 2] - anchors[j + 2];
      const elastic = Math.hypot(elasticX, elasticY, elasticZ);
      if (elastic > 0.024) {
        const flow = ((elastic - 0.024) / elastic) * plasticFlow;
        anchors[j] += elasticX * flow;
        anchors[j + 1] += elasticY * flow;
        anchors[j + 2] += elasticZ * flow;
      }
      for (let a = 0; a < 3; a++) {
        const velocity = (p[j + a] - previous[j + a]) / h;
        v[j + a] = velocity;
        kinetic += velocity * velocity;
      }
    }

    this.awakeTime += h;
    this.quietTime = kinetic / Math.max(1, mobile) < 0.000025 ? this.quietTime + h : 0;
    if (this.quietTime > 0.24 || this.awakeTime > 5) {
      this.active = false;
      this.accumulator = 0;
      v.fill(0);
    }
  }

  private publish(): void {
    let max = 0;
    const halfLength = this.dimensions.length * 0.5;
    const halfWidth = this.dimensions.width * 0.5;
    for (let i = 0; i < SOFT_BODY_NODES; i++) {
      const j = i * 3;
      const dx = this.positions[j] - this.rest[j];
      const dy = this.positions[j + 1] - this.rest[j + 1];
      const dz = this.positions[j + 2] - this.rest[j + 2];
      this.offsets[j] = dx;
      this.offsets[j + 1] = dy;
      this.offsets[j + 2] = dz;
      max = Math.max(max, Math.hypot(dx, dy, dz));
      // Permanent crush feeds engine/aero/handling damage in CarPhysics.
      const px = this.anchors[j] - this.rest[j];
      const pz = this.anchors[j + 2] - this.rest[j + 2];
      if (this.rest[j + 2] > halfLength * 0.72) {
        this.structure.front = Math.max(this.structure.front, clamp(-pz / 0.34, 0, 1));
      } else if (this.rest[j + 2] < -halfLength * 0.72) {
        this.structure.rear = Math.max(this.structure.rear, clamp(pz / 0.34, 0, 1));
      }
      if (Math.abs(this.rest[j + 2]) < halfLength * 0.8) {
        if (this.rest[j] > halfWidth * 0.68) {
          this.structure.left = Math.max(this.structure.left, clamp(-px / 0.26, 0, 1));
        }
        if (this.rest[j] < -halfWidth * 0.68) {
          this.structure.right = Math.max(this.structure.right, clamp(px / 0.26, 0, 1));
        }
      }
    }
    this.maxDisplacement = max;
    this.publishedPeak = Math.max(this.publishedPeak, max);
    this.deformed = max > 0.0005;
    this.revision++;
  }

  reset(): void {
    this.positions.set(this.rest);
    this.previous.set(this.rest);
    this.anchors.set(this.rest);
    this.velocities.fill(0);
    this.offsets.fill(0);
    for (const b of this.beams) {
      b.restLength = b.originalLength;
      b.lambda = 0;
    }
    this.structure.front = this.structure.rear = this.structure.left = this.structure.right = 0;
    this.active = false;
    this.deformed = false;
    this.maxDisplacement = this.publishedPeak = 0;
    this.accumulator = this.quietTime = this.awakeTime = 0;
    this.revision++;
  }

  get diagnostics() {
    return {
      nodes: SOFT_BODY_NODES,
      beams: this.beams.length,
      yieldedBeams: this.beams.filter((b) => Math.abs(b.restLength - b.originalLength) > 0.0005).length,
      maxDisplacement: this.maxDisplacement,
      peakDisplacement: this.publishedPeak,
      active: this.active,
    };
  }
}
