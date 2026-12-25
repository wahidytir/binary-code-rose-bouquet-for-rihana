import * as THREE from 'three';
import { mulberry32 } from './roseGenerator';

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const TAU = Math.PI * 2;

/** World-space frame shared by geometry, camera fitting and text placement. */
export const WAIST_Y = -2.85;
export const KNOT = V(0, WAIST_Y, 0.56);
export const BOUNDS = { left: -2.62, right: 2.62, top: 2.02, bottom: -4.86 };
export const TAG = { width: 1.24, height: 0.5, pivot: V(0.74, -3.5, 0.95), angle: -22 * (Math.PI / 180) };

export interface RosePlacement {
  position: THREE.Vector3;
  axis: THREE.Vector3; // direction the flower faces
  scale: number;
  spin: number;
  shade: number;
}

export const HERO: RosePlacement = {
  position: V(0, -0.12, 0.62), axis: V(0.02, 0.84, 0.56), scale: 1.16, spin: 0.4, shade: 1,
};

/** Eight companions, in blooming order. */
export const COMPANIONS: RosePlacement[] = [
  { position: V(-1.02, 0.66, -0.3), axis: V(-0.24, 0.86, 0.44), scale: 0.88, spin: 1.3, shade: 0.9 },
  { position: V(1.06, 0.6, -0.3), axis: V(0.28, 0.85, 0.45), scale: 0.86, spin: 4.1, shade: 0.9 },
  { position: V(-1.56, -0.36, 0.1), axis: V(-0.34, 0.76, 0.56), scale: 0.84, spin: 2.2, shade: 0.94 },
  { position: V(1.58, -0.42, 0.1), axis: V(0.36, 0.76, 0.54), scale: 0.86, spin: 5.0, shade: 0.94 },
  { position: V(0.04, 1.08, -0.75), axis: V(0.03, 0.9, 0.42), scale: 0.84, spin: 0.2, shade: 0.84 },
  { position: V(-0.02, -1.24, 0.98), axis: V(-0.02, 0.68, 0.73), scale: 0.92, spin: 3.3, shade: 0.98 },
  { position: V(-0.98, -1.16, 0.5), axis: V(-0.26, 0.68, 0.68), scale: 0.76, spin: 1.9, shade: 0.88 },
  { position: V(1.0, -1.2, 0.5), axis: V(0.28, 0.67, 0.68), scale: 0.74, spin: 0.9, shade: 0.88 },
];

const enum Kind { Paper = 0, Ribbon = 1, Green = 2, Breath = 3 }

class PointSink {
  pos: number[] = [];
  nor: number[] = [];
  info: number[] = [];
  delay: number[] = [];
  constructor(private rand: () => number) {}

  add(p: THREE.Vector3, n: THREE.Vector3, size: number, kind: Kind, tone: number, delay: number) {
    this.pos.push(p.x, p.y, p.z);
    this.nor.push(n.x, n.y, n.z);
    this.info.push(size, this.rand() * 97, kind, tone);
    this.delay.push(Math.min(1, Math.max(0, delay + (this.rand() - 0.5) * 0.22)));
  }

  /** Samples a surface on a grid; normals come from finite differences. */
  surface(
    f: (u: number, v: number) => THREE.Vector3, cols: number, rows: number, size: number,
    kind: Kind, tone: (u: number, v: number) => number, delay: (u: number, v: number) => number,
    keep?: (u: number, v: number) => boolean,
  ) {
    const e = 1e-3;
    for (let r = 0; r < rows; r++) {
      const v = rows > 1 ? r / (rows - 1) : 0.5;
      for (let c = 0; c < cols; c++) {
        const u = cols > 1 ? c / (cols - 1) : 0.5;
        if (keep && !keep(u, v)) continue;
        const p = f(u, v);
        const n = f(u + e, v).sub(p).cross(f(u, v + e).sub(p));
        if (n.lengthSq() < 1e-18) n.set(0, 0, 1);
        this.add(p, n.normalize(), size, kind, tone(u, v), delay(u, v));
      }
    }
  }

  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('aNormal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('aInfo', new THREE.Float32BufferAttribute(this.info, 4));
    g.setAttribute('aDelay', new THREE.Float32BufferAttribute(this.delay, 1));
    return g;
  }
}

/** Triangle wave in -1..1: gives pleats a sharp crease instead of a ripple. */
const pleat = (x: number) => 4 * Math.abs(x - Math.floor(x) - 0.5) - 1;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

function addWrapper(s: PointSink) {
  const PLEATS = 26;
  // phi = 0 faces the viewer. The sheet is low in front and tall behind.
  const sheet = (lift: number, flare: number, offset: number) => (u: number, v: number) => {
    const phi = (u - 0.5) * TAU;
    const back = (1 - Math.cos(phi)) / 2;
    const h = (1.12 + 2.95 * Math.pow(back, 0.85) + lift) * (1 + 0.035 * pleat(u * PLEATS + offset));
    const y = WAIST_Y + h * v;
    const open = Math.pow(v * h / 4, 0.78);
    const r = 0.34 + flare * open * (1 + 0.075 * pleat(u * PLEATS + offset) * smooth(0, 0.3, v));
    return V(Math.sin(phi) * r * 1.04, y, Math.cos(phi) * r * 0.86 - 0.1);
  };
  const tone = (u: number, v: number) => {
    const back = (1 - Math.cos((u - 0.5) * TAU)) / 2;
    return mix(1.12, 0.5, back) * mix(0.72, 1, v) + (v > 0.97 ? 0.35 : 0);
  };
  // Columns double as the cone widens, so the weave stays even from waist to hem.
  const main = sheet(0, 2.02, 0);
  for (const [from, to, cols, rows] of [[0, 0.18, 52, 7], [0.18, 0.45, 104, 10], [0.45, 1, 208, 15]]) {
    const at = (v: number) => mix(from, to, v);
    s.surface((u, v) => main(u, at(v)), cols + 1, rows, 0.09, Kind.Paper,
      (u, v) => tone(u, at(v)), (_, v) => 0.12 + at(v) * 0.65);
  }
  // A second, shorter layer gives the front its folded collar.
  s.surface(sheet(-0.42, 2.3, 0.5), 78, 16, 0.066, Kind.Paper, (u, v) => tone(u, v) * 1.05,
    (_, v) => 0.12 + v * 0.6, (u) => u > 0.14 && u < 0.86);

  // Lower skirt: pleats pressed together at the waist and fanning out below.
  const skirt = (u: number, v: number) => {
    const phi = (u - 0.5) * 2.1 * Math.PI * 0.62;
    const r = (0.33 + 0.3 * Math.pow(v, 0.8)) * (1 + 0.13 * pleat(u * 9) * smooth(0, 0.25, v));
    return V(Math.sin(phi) * r, WAIST_Y - v * (1.62 + 0.03 * pleat(u * 9)), Math.cos(phi) * r * 0.9);
  };
  s.surface(skirt, 50, 30, 0.064, Kind.Paper,
    (u, v) => mix(0.62, 0.82, v) * mix(1, 0.7, Math.abs(u - 0.5) * 2), (_, v) => 0.1 + v * 0.4);
}

function addRibbon(s: PointSink) {
  const WIDTH = 0.25;
  const band = (
    curve: THREE.Curve<THREE.Vector3>, width: (t: number) => number, twist: number,
    rows: number, cols: number, cut = 0,
  ) => {
    const f = (u: number, v: number) => {
      const t = Math.min(0.9999, Math.max(0, v * (1 - cut * (1 - 2 * Math.abs(u - 0.5)))));
      const p = curve.getPoint(t);
      const tan = curve.getTangent(t);
      const side = V(-tan.y, tan.x, 0).normalize().multiplyScalar(twist).add(V(0, 0, Math.sqrt(1 - twist * twist)));
      return p.addScaledVector(side.normalize(), (u - 0.5) * width(t));
    };
    s.surface(f, cols, rows, 0.052, Kind.Ribbon,
      (u) => 0.7 + (u < 0.1 || u > 0.9 ? 0.38 : 0), (_, v) => 0.25 + v * 0.3);
  };

  for (const side of [-1, 1]) {
    const loop = new THREE.CatmullRomCurve3([
      V(0.04, 0.0, 0.05), V(0.38, 0.17, 0.14), V(0.78, 0.33, 0.17), V(1.09, 0.25, 0.12),
      V(1.13, 0.0, 0.05), V(0.92, -0.18, 0.02), V(0.5, -0.12, 0.05), V(0.04, -0.03, 0.1),
    ].map((p) => p.multiply(V(side, 1, 1)).add(KNOT)), false, 'centripetal');
    band(loop, (t) => WIDTH * (0.55 + 0.6 * Math.sin(Math.PI * Math.min(1, Math.max(0, t)))), 0.8 * side, 84, 7);

    const tail = new THREE.CatmullRomCurve3([
      V(0.03, -0.05, 0.12), V(0.2, -0.45, 0.24), V(0.39, -0.98, 0.3), V(0.5, -1.45, 0.3), V(0.57, -1.92, 0.26),
    ].map((p) => p.multiply(V(side, 1, 1)).add(KNOT)), false, 'centripetal');
    band(tail, (t) => WIDTH * (0.62 + 0.42 * Math.min(1, t * 2.4)), 0.97, 56, 7, 0.06);
  }

  // Belt and knot.
  s.surface((u, v) => {
    const phi = (u - 0.5) * Math.PI * 1.1;
    return V(Math.sin(phi) * 0.41, KNOT.y + (v - 0.5) * 0.17, Math.cos(phi) * 0.41);
  }, 24, 5, 0.045, Kind.Ribbon, () => 0.72, () => 0.2);
  s.surface((u, v) => {
    const th = (v - 0.5) * Math.PI * 0.92;
    const phi = (u - 0.5) * Math.PI;
    return V(Math.sin(phi) * Math.cos(th) * 0.15, Math.sin(th) * 0.15, Math.cos(phi) * Math.cos(th) * 0.13)
      .add(KNOT).add(V(0, -0.01, 0.13));
  }, 9, 9, 0.045, Kind.Ribbon, () => 0.95, () => 0.25);

  // Dotted string to the tag's punch-hole.
  const string = new THREE.QuadraticBezierCurve3(
    KNOT.clone().add(V(0.08, -0.06, 0.24)), V(0.36, -3.34, 1.05), TAG.pivot.clone().add(V(0, 0, 0.02)));
  for (let i = 0; i <= 42; i++) {
    s.add(string.getPoint(i / 42), V(0, 0.3, 1).normalize(), 0.05, Kind.Breath, 1.45, 0.6);
  }
}

function addStems(s: PointSink) {
  [HERO, ...COMPANIONS].forEach((rose, i) => {
    const top = rose.position.clone().addScaledVector(rose.axis.clone().normalize(), 0.04);
    const a = (i / 9) * TAU;
    const root = V(Math.sin(a) * 0.14, WAIST_Y + 0.02, Math.cos(a) * 0.14);
    const curve = new THREE.QuadraticBezierCurve3(root, V(top.x * 0.42, (top.y + WAIST_Y) / 2, top.z * 0.6), top);
    const rows = Math.round(curve.getLength() / 0.062);
    const radius = i === 0 ? 0.075 : 0.06;
    s.surface((u, v) => {
      const p = curve.getPoint(Math.min(0.999, Math.max(0, v)));
      const phi = (u - 0.5) * Math.PI;
      return p.add(V(Math.sin(phi) * radius, 0, Math.cos(phi) * radius));
    }, 4, rows, 0.056, Kind.Green, (_, v) => mix(0.45, 0.95, v), (_, v) => 0.2 + v * 0.5);
  });
}

function addLeaf(s: PointSink, base: THREE.Vector3, dir: THREE.Vector3, facing: THREE.Vector3, len: number, tone: number, delay: number) {
  const d = dir.clone().normalize();
  const side = d.clone().cross(facing).normalize();
  const up = side.clone().cross(d).normalize();
  const rows = Math.round(len / 0.062);
  for (let r = 0; r <= rows; r++) {
    const v = r / rows;
    // Leaf outline with saw-tooth serration.
    const tooth = 1 + 0.2 * ((v * 6) % 1);
    const w = len * 0.31 * Math.pow(Math.sin(Math.PI * Math.min(1, v * 0.96 + 0.03)), 0.72) * tooth * (1 - 0.3 * v);
    const cols = Math.max(1, Math.round((2 * w) / 0.06));
    for (let c = 0; c < cols; c++) {
      const u = cols === 1 ? 0 : (c / (cols - 1)) * 2 - 1;
      const p = base.clone().addScaledVector(d, v * len).addScaledVector(side, u * w)
        .addScaledVector(up, Math.abs(u) * w * 0.45 - v * v * len * 0.2);
      const n = up.clone().addScaledVector(side, -Math.sign(u) * 0.5).normalize();
      s.add(p, n, 0.065, Kind.Green, tone * (Math.abs(u) < 0.12 ? 1.4 : 1) * mix(0.7, 1.15, v), delay);
    }
  }
}

function addFoliage(s: PointSink, rand: () => number) {
  // Clusters of three leaves ring the dome and peek out between the roses.
  const CLUSTERS = 22;
  for (let i = 0; i < CLUSTERS; i++) {
    const a = (i / CLUSTERS) * TAU + (rand() - 0.5) * 0.16;
    const rx = 1.92 + rand() * 0.14;
    const ry = a > Math.PI && a < TAU ? 1.62 : 1.5;
    const base = V(Math.cos(a) * rx, -0.3 + Math.sin(a) * ry, -0.32 - rand() * 0.3);
    if (base.y < -1.1) base.x *= 0.86; // tuck into the narrowing cone
    const out = V(Math.cos(a), Math.sin(a) * 0.9 + 0.15, 0.12).normalize();
    for (let k = -1; k <= 1; k++) {
      const dir = out.clone().applyAxisAngle(V(0, 0, 1), k * 0.85 + (rand() - 0.5) * 0.25);
      const facing = V((rand() - 0.5) * 0.7, 0.35 + rand() * 0.3, 1).normalize();
      addLeaf(s, base, dir, facing, (k === 0 ? 0.52 : 0.42) * (0.9 + rand() * 0.22), 0.78 + rand() * 0.3, 0.55 + rand() * 0.4);
    }
  }
  // Leaves inside the open front of the wrapper.
  for (const [x, y, z, dx] of [[-0.62, -1.75, 0.35, -0.6], [0.64, -1.78, 0.35, 0.6], [-0.3, -1.95, 0.55, -0.25], [0.32, -1.98, 0.55, 0.3], [-1.02, -1.42, 0.2, -0.9], [1.04, -1.44, 0.2, 0.9]]) {
    addLeaf(s, V(x, y, z), V(dx, 1, 0.25), V(0, 0.4, 1).normalize(), 0.56, 0.85, 0.5);
  }
}

function addBabysBreath(s: PointSink, rand: () => number) {
  const SPRIGS = 26;
  const n = V(0, 0.4, 1).normalize();
  for (let i = 0; i < SPRIGS; i++) {
    const a = mix(-0.32, Math.PI + 0.32, i / (SPRIGS - 1)) + (rand() - 0.5) * 0.08;
    const reach = 1 + rand() * 0.13;
    const tip = V(Math.cos(a) * 2.24 * reach, -0.18 + Math.sin(a) * 1.86 * reach, -0.5 - rand() * 0.3);
    const root = V(tip.x * 0.55, tip.y * 0.5 - 0.6, -0.5);
    for (let k = 0; k < 15; k++) {
      s.add(root.clone().lerp(tip, 0.35 + (k / 15) * 0.65), n, 0.042, Kind.Breath, 0.5, 0.5 + k * 0.02);
    }
    for (let b = 0; b < 9; b++) {
      const q = tip.clone().add(V((rand() - 0.5) * 0.44, (rand() - 0.5) * 0.4, (rand() - 0.5) * 0.3));
      for (let k = 1; k <= 2; k++) s.add(tip.clone().lerp(q, k / 3), n, 0.03, Kind.Breath, 0.5, 0.7);
      s.add(q, n, 0.085 + rand() * 0.05, Kind.Breath, 1.0 + rand() * 0.5, 0.7 + rand() * 0.3);
    }
  }
}

/** Everything that is not a rose, in one buffer. */
export function generateBouquet(): THREE.BufferGeometry {
  const rand = mulberry32(20140);
  const sink = new PointSink(rand);
  addWrapper(sink);
  addRibbon(sink);
  addStems(sink);
  addFoliage(sink, rand);
  addBabysBreath(sink, rand);
  return sink.build();
}

/** Loose petals: `count` little cupped ovals of 15-25 characters each. */
export function generateDrift(count: number, seed: number): THREE.BufferGeometry {
  const rand = mulberry32(seed);
  const origin: number[] = [], motion: number[] = [], local: number[] = [], seeds: number[] = [];
  for (let i = 0; i < count; i++) {
    const o = [rand(), (i + rand() * 0.6) / count, rand(), 0.15 + rand() * 0.09];
    const m = [0.026 + rand() * 0.028, 0.15 + rand() * 0.25, (0.35 + rand() * 0.6) * (rand() < 0.5 ? -1 : 1), rand()];
    for (let r = -2; r <= 2; r++) {
      const half = [1, 2, 2, 2, 1][r + 2];
      const taper = [0.45, 0.72, 0.98, 1.02, 0.86][r + 2]; // narrow base, broad tip
      for (let c = -half; c <= half; c++) {
        if (rand() < 0.06) continue;
        const x = c * 0.27 * taper, y = r * 0.29 - (r === 2 ? Math.abs(c) * 0.08 : 0);
        origin.push(...o); motion.push(...m); seeds.push(rand() * 97);
        local.push(x, y, 0.75 * (x * x + y * y * 0.5));
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(seeds.length * 3), 3));
  g.setAttribute('aOrigin', new THREE.Float32BufferAttribute(origin, 4));
  g.setAttribute('aMotion', new THREE.Float32BufferAttribute(motion, 4));
  g.setAttribute('aLocal', new THREE.Float32BufferAttribute(local, 3));
  g.setAttribute('aSeed', new THREE.Float32BufferAttribute(seeds, 1));
  return g;
}
