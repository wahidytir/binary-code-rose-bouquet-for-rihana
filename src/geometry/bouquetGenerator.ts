import * as THREE from 'three';
import { mix, mulberry32, smooth } from './roseGenerator';
import { Kind, SurfaceBuilder, V, type Sheet } from './surfaceBuilder';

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
  position: V(0, -0.12, 0.62), axis: V(0.02, 0.84, 0.56), scale: 1.12, spin: 0.4, shade: 1,
};

/** Eight companions, in blooming order. */
export const COMPANIONS: RosePlacement[] = [
  { position: V(-1.02, 0.66, -0.3), axis: V(-0.24, 0.86, 0.44), scale: 0.88, spin: 1.3, shade: 0.97 },
  { position: V(1.06, 0.6, -0.3), axis: V(0.28, 0.85, 0.45), scale: 0.86, spin: 4.1, shade: 0.97 },
  { position: V(-1.56, -0.36, 0.1), axis: V(-0.34, 0.76, 0.56), scale: 0.84, spin: 2.2, shade: 1 },
  { position: V(1.58, -0.42, 0.1), axis: V(0.36, 0.76, 0.54), scale: 0.86, spin: 5.0, shade: 1 },
  { position: V(0.04, 1.08, -0.75), axis: V(0.03, 0.9, 0.42), scale: 0.84, spin: 0.2, shade: 0.94 },
  { position: V(-0.02, -1.24, 0.98), axis: V(-0.02, 0.68, 0.73), scale: 0.92, spin: 3.3, shade: 1 },
  { position: V(-0.98, -1.16, 0.5), axis: V(-0.26, 0.68, 0.68), scale: 0.76, spin: 1.9, shade: 0.97 },
  { position: V(1.0, -1.2, 0.5), axis: V(0.28, 0.67, 0.68), scale: 0.74, spin: 0.9, shade: 0.97 },
];

/** True inside an open rose: the CPU twin of clearance() in surfaceShader.ts. */
const insideRose = (p: THREE.Vector3) => [HERO, ...COMPANIONS].some(({ position, axis, scale }) => {
  const up = axis.clone().normalize(), d = p.clone().sub(position).divideScalar(scale);
  const h = d.dot(up), r = d.addScaledVector(up, -h).length();
  return r < 0.97 && h > 0.02 + 0.30 * r * r;
});

/** Triangle wave in -1..1: gives pleats a sharp crease instead of a ripple. */
const pleat = (x: number) => 4 * Math.abs(x - Math.floor(x) - 0.5) - 1;

function addWrapper(b: SurfaceBuilder) {
  const PLEATS = 26, TALL = 4;
  const backness = (u: number) => (1 - Math.cos((u - 0.5) * TAU)) / 2;
  // u = 0.5 faces the viewer. The sheet opens in a V at the front, where the
  // stems show, and climbs behind the flowers.
  const layer = (height: number, flare: number, gap: number, bright: number) => {
    const fold = (u: number) => pleat(u * PLEATS);
    const hem = (u: number) => (0.40 + 3.56 * smooth(0, 1, backness(u) ** 0.62)) * height * (1 + 0.045 * fold(u));
    const at = (u: number, y: number) => {
      const phi = (u - 0.5) * TAU;
      const r = 0.33 + gap + flare * (y / TALL) ** 0.72 * (1 + 0.10 * fold(u) * smooth(0, 0.5, y));
      return V(Math.sin(phi) * r * 1.04, WAIST_Y + y, Math.cos(phi) * r * 0.86 - 0.1);
    };
    const light = (u: number, y: number) => {
      const p = at(u, y);
      const hidden = smooth(2.25, 1.55, Math.hypot(p.x, (p.y + 0.1) * 1.05)) * smooth(0.4, -0.2, p.z);
      return bright * mix(0.70, 1.08, y / 2.2) * (1 - 0.78 * hidden);
    };
    const common = { kind: Kind.Paper, pattern: (u: number, v: number): [number, number] => [fold(u), v] };
    const sheet: Sheet = {
      ...common,
      at: (u, v) => at(u, v * hem(u)),
      tone: (u, v) => light(u, v * hem(u)) + (v > 0.985 ? 0.6 : 0),
      delay: (u, v) => 0.12 + (v * hem(u)) / 6,
    };
    // The same surface measured in height, so rows of characters run level.
    const rings: Sheet = {
      ...common, at: (u, v) => at(u, v * TALL), tone: (u, v) => light(u, v * TALL), delay: (_, v) => 0.12 + v * 0.65,
    };
    b.mesh(sheet, PLEATS * 8, 18);
    b.letters(rings, 0.074, PLEATS * 2, {
      keep: (u, v, p) => v * TALL < hem(u) - 0.05 && !(gap > 0 && p.z < -0.4), // the outer layer is hidden at the back
    });
    for (let i = 0; i < PLEATS * 8; i++) { // a bright line of characters along the hem
      b.letter({ ...sheet, tone: () => 1.35 * bright }, (i + 0.5) / (PLEATS * 8), 0.99, 0.062, (_u, _v, p) => p.z > -1);
    }
  };
  layer(1, 2.2, 0, 1);
  layer(0.72, 2.34, 0.035, 1.06);

  // Lower skirt: pleats pressed together at the waist and fanning out below.
  const skirt: Sheet = {
    kind: Kind.Paper,
    at: (u, v) => {
      const phi = (u - 0.5) * 1.3 * Math.PI, fold = pleat(u * 11);
      const r = (0.32 + 0.36 * v ** 0.85) * (1 + 0.13 * fold * smooth(0, 0.25, v));
      return V(Math.sin(phi) * r, WAIST_Y - v * (1.6 + 0.05 * fold), Math.cos(phi) * r * 0.9);
    },
    tone: (u, v) => mix(0.44, 0.74, v) * mix(1, 0.7, Math.abs(u - 0.5) * 2) + (v > 0.97 ? 0.3 : 0),
    delay: (_, v) => 0.1 + v * 0.4,
    pattern: (u, v) => [pleat(u * 11), v],
  };
  b.mesh(skirt, 88, 12);
  b.letters(skirt, 0.056, 22);
}

function addRibbon(b: SurfaceBuilder) {
  const silk = (at: Sheet['at'], start: number, tone = 1): Sheet => ({
    kind: Kind.Ribbon, at, delay: (_, v) => start + v * 0.3,
    tone: (u) => tone * (Math.abs(u - 0.5) > 0.4 ? 1.18 : 1), // woven edges
  });

  for (const side of [-1, 1]) {
    // Each loop lies in a plane tipped towards the viewer. Its near half
    // catches the light; you look into the shadowed inside of the far half.
    const lift = 0.30, tip = 0.56;
    const out = V(side * Math.cos(lift), Math.sin(lift), 0);
    const up = V(-side * Math.sin(lift) * Math.cos(tip), Math.cos(lift) * Math.cos(tip), Math.sin(tip));
    const across = out.clone().cross(up).multiplyScalar(-side);
    const loop = silk((u, v) => {
      const a = v * TAU, x = u - 0.5, open = Math.sin(Math.PI * v);
      const reach = 0.04 + 0.56 * (1 - Math.cos(a));
      const width = 0.11 + 0.26 * Math.sin(Math.PI * Math.min(v, 1 - v) * 1.5) ** 0.8;
      // Gathers fan out from the knot, and the edges roll in slightly.
      const gather = 0.028 * Math.cos(x * 16) * (1 - smooth(0, 0.42, open)) - 0.10 * x * x * open;
      return KNOT.clone().add(V(0, 0.01 - 0.12 * reach * reach, 0.13 - 0.10 * reach))
        .addScaledVector(out, reach)
        .addScaledVector(up, 0.40 * Math.sin(a) * open ** 0.7 + gather)
        .addScaledVector(across, x * width);
    }, 0.25);
    b.mesh(loop, 8, 56);
    b.letters(loop, 0.046, 3);

    const spine = new THREE.CatmullRomCurve3([
      V(0.02, -0.04, 0.14), V(0.17, -0.42, 0.27), V(0.35, -0.90, 0.33), V(0.45, -1.40, 0.31), V(0.58, -1.94, 0.27),
    ].map((p) => p.multiply(V(side, 1, 1)).add(KNOT)), false, 'centripetal');
    const tail = silk((u, v) => {
      const x = u - 0.5;
      const t = Math.min(0.9999, Math.max(0, v * (1 - 0.055 * (1 - 2 * Math.abs(x))))); // swallowtail end
      const p = spine.getPoint(t), tan = spine.getTangent(t);
      const flat = V(-tan.y, tan.x, 0).normalize(), deep = flat.clone().cross(tan);
      const turn = 0.62 * Math.sin(t * 6.2 + (side > 0 ? 0.6 : 1.5)) * smooth(0, 0.25, t); // hangs in soft waves
      return p.addScaledVector(flat, x * Math.cos(turn) * mix(0.12, 0.29, smooth(0, 0.4, t)))
        .addScaledVector(deep, x * Math.sin(turn) * 0.29);
    }, 0.3, 0.94);
    b.mesh(tail, 6, 40);
    b.letters(tail, 0.046, 3);
  }

  const belt = silk((u, v) => {
    const phi = (u - 0.5) * Math.PI * 1.1;
    return V(Math.sin(phi) * 0.40, KNOT.y + (v - 0.5) * 0.17, Math.cos(phi) * 0.40);
  }, 0.2, 0.8);
  b.mesh(belt, 18, 3);
  b.letters(belt, 0.042, 6);
  const knot = silk((u, v) => {
    const th = (v - 0.5) * Math.PI * 0.96, phi = (u - 0.5) * Math.PI;
    const crease = 1 - 0.09 * Math.abs(Math.sin(u * Math.PI * 3)) * Math.cos(th);
    return V(Math.sin(phi) * Math.cos(th) * 0.125, Math.sin(th) * 0.15, Math.cos(phi) * Math.cos(th) * 0.12)
      .multiplyScalar(crease).add(KNOT).add(V(0, -0.01, 0.15));
  }, 0.25);
  b.mesh(knot, 18, 14);
  b.letters(knot, 0.042, 4);

  // Dotted string to the tag's punch-hole.
  const string = new THREE.QuadraticBezierCurve3(
    KNOT.clone().add(V(0.07, -0.07, 0.27)), V(0.36, -3.34, 1.05), TAG.pivot.clone().add(V(0, 0, 0.02)));
  for (let i = 0; i <= 44; i++) {
    b.glyph(string.getPoint(i / 44), V(0, 0.3, 1).normalize(), 0.05, Kind.Breath, 1.45, 0.6);
  }
}

/** Underside of each flower, where its stem arrives. */
const calyx = (rose: RosePlacement) =>
  rose.position.clone().addScaledVector(rose.axis.clone().normalize(), -0.02 * rose.scale);

function addStems(b: SurfaceBuilder) {
  const stem = (i: number, root: THREE.Vector3, bend: THREE.Vector3, top: THREE.Vector3, radius: number, tone: number) => {
    const curve = new THREE.QuadraticBezierCurve3(root, bend, top);
    const s: Sheet = {
      kind: Kind.Stem, stem: i,
      at: (u, v) => {
        const phi = (u - 0.5) * Math.PI * 1.1;
        return curve.getPoint(v).add(V(Math.sin(phi) * radius, 0, Math.cos(phi) * radius));
      },
      tone: (_, v) => tone * mix(0.72, 1.12, v),
      delay: (_, v) => 0.2 + v * 0.5,
    };
    b.mesh(s, 6, 16);
    b.letters(s, 0.058, 1);
  };
  [HERO, ...COMPANIONS].forEach((rose, i) => {
    const top = calyx(rose), a = (i / 9) * TAU + 0.5;
    stem(i, V(Math.sin(a) * 0.15, WAIST_Y - 0.02, Math.cos(a) * 0.13 + 0.06), V(top.x * 0.42, (top.y + WAIST_Y) / 2, top.z * 0.7), top, i ? 0.042 : 0.05, 1);
  });
  // Greenery that fills the open front, between the roses' own stems.
  for (let i = 0; i < 5; i++) {
    const x = (i / 4 - 0.5) * 2;
    stem(-1, V(x * 0.2, WAIST_Y - 0.02, 0.22), V(x * 0.46, -2.3, 0.36), V(x * 0.84, -1.5 + 0.1 * Math.cos(i * 2.4), 0.4), 0.03, 0.9);
  }
}

function addLeaf(
  b: SurfaceBuilder, from: THREE.Vector3, dir: THREE.Vector3, facing: THREE.Vector3,
  len: number, tone: number, delay: number,
) {
  const base = from.clone(), d = dir.clone().normalize();
  const side = d.clone().cross(facing).normalize();
  const up = side.clone().cross(d).normalize();
  const TEETH = 7;
  // Half-width with a saw-tooth margin that leans towards the tip.
  const half = (v: number) => {
    const tooth = v > 0.04 && v < 0.97 ? 0.80 + 0.26 * ((v * TEETH) % 1) : 0.8;
    return len * 0.36 * Math.pow(Math.max(0, Math.sin(Math.PI * Math.min(1, v * 0.93 + 0.04))), 0.8) * (1 - 0.34 * v) * tooth;
  };
  const s: Sheet = {
    kind: Kind.Leaf,
    at: (u, v) => {
      const x = u * 2 - 1, w = half(v);
      return base.clone().addScaledVector(d, v * len).addScaledVector(side, x * w)
        .addScaledVector(up, Math.abs(x) * w * 0.42 - v * v * len * 0.22);
    },
    tone: (_, v) => tone * mix(0.78, 1.16, v),
    delay: () => delay,
  };
  // Leaves near a flower step back until they pass behind its petals.
  const crosses = () => [0, 0.3, 0.6, 1].some((v) => [0, 0.5, 1].some((u) => insideRose(s.at(u, v))));
  for (let i = 0; i < 9 && base.y > -1.3 && crosses(); i++) base.add(V(d.x * 0.03, d.y * 0.03, -0.12));
  b.mesh(s, 4, TEETH * 4);
  const rows = Math.round(len / 0.062);
  for (let r = 0; r < rows; r++) {
    const v = (r + 0.6) / rows;
    const cols = Math.max(1, Math.round((2 * half(v)) / 0.06));
    for (let c = 0; c < cols; c++) {
      const u = (c + 0.5) / cols;
      const n = up.clone().addScaledVector(side, -Math.sign(u - 0.5) * 0.42).normalize();
      b.glyph(s.at(u, v), n, 0.058, Kind.Leaf, s.tone(u, v), delay);
    }
  }
}

function addFoliage(b: SurfaceBuilder, rand: () => number) {
  // Clusters of three leaves ring the dome and peek out between the roses.
  const CLUSTERS = 22;
  for (let i = 0; i < CLUSTERS; i++) {
    const a = (i / CLUSTERS) * TAU + (rand() - 0.5) * 0.16;
    const rx = 1.90 + rand() * 0.14;
    const ry = a > Math.PI && a < TAU ? 1.62 : 1.5;
    const base = V(Math.cos(a) * rx, -0.3 + Math.sin(a) * ry, -0.32 - rand() * 0.3);
    if (base.y < -1.1) base.x *= 0.86; // tuck into the narrowing cone
    const out = V(Math.cos(a), Math.sin(a) * 0.9 + 0.15, 0.12).normalize();
    for (let k = -1; k <= 1; k++) {
      const dir = out.clone().applyAxisAngle(V(0, 0, 1), k * 0.85 + (rand() - 0.5) * 0.25);
      const facing = V((rand() - 0.5) * 0.9, 0.35 + rand() * 0.4, 1).normalize();
      addLeaf(b, base, dir, facing, (k === 0 ? 0.56 : 0.45) * (0.9 + rand() * 0.22), 0.86 + rand() * 0.34, 0.55 + rand() * 0.4);
    }
  }
  // Leaves on the stems, inside the open front of the wrapper.
  for (const [x, y, z, dx, dy] of [
    [-0.36, -2.02, 0.44, -1, 0.75], [0.40, -2.06, 0.44, 1, 0.7],
    [-0.66, -1.78, 0.36, -1, 0.7], [0.68, -1.80, 0.36, 1, 0.7], [-1.02, -1.42, 0.2, -0.9, 1], [1.04, -1.44, 0.2, 0.9, 1],
  ]) {
    addLeaf(b, V(x, y, z), V(dx, dy, 0.25), V(dx * 0.3, 0.45, 1).normalize(), 0.42, 1.0, 0.5);
  }
  // Dark leaves in the gaps between the roses, so no paper shows through.
  for (const [x, y] of [
    [-0.55, 0.62], [0.6, 0.58], [-1.0, 0.04], [1.02, 0.0], [-0.52, -0.98], [0.54, -1.0],
    [-1.42, -1.0], [1.44, -1.04], [-1.5, 0.3], [1.52, 0.26], [-0.45, 1.1], [0.5, 1.08],
  ]) {
    for (let k = 0; k < 3; k++) {
      const a = k * 2.1 + rand() * 0.8, dir = V(Math.cos(a), Math.sin(a), 0.1);
      addLeaf(b, V(x, y, (y > 1 ? -1.1 : -0.46) + rand() * 0.1).addScaledVector(dir, -0.2), dir, V((rand() - 0.5) * 0.5, 0.5, 1).normalize(), 0.56, 0.66, 0.6);
    }
  }
}

function addBabysBreath(b: SurfaceBuilder, rand: () => number) {
  const SPRIGS = 23;
  const n = V(0, 0.4, 1).normalize();
  const twig = (from: THREE.Vector3, to: THREE.Vector3, pitch: number, delay: number) => {
    const steps = Math.max(2, Math.round(from.distanceTo(to) / pitch));
    for (let k = 0; k < steps; k++) b.glyph(from.clone().lerp(to, k / steps), n, 0.034, Kind.Breath, 0.42, delay);
  };
  for (let i = 0; i < SPRIGS; i++) {
    const a = mix(-0.34, Math.PI + 0.34, i / (SPRIGS - 1)) + (rand() - 0.5) * 0.06;
    const reach = 0.97 + rand() * 0.12;
    const tip = V(Math.cos(a) * 2.2 * reach, -0.16 + Math.sin(a) * 1.84 * reach, -0.5 - rand() * 0.3);
    const root = V(tip.x * 0.72, tip.y * 0.72 - 0.25, -0.5);
    twig(root, tip, 0.06, 0.55);
    for (let q = 0; q < 6; q++) {
      const bud = q === 0 ? tip.clone()
        : tip.clone().add(V((rand() - 0.5) * 0.46, (rand() - 0.42) * 0.4, (rand() - 0.5) * 0.3));
      if (q) twig(root.clone().lerp(tip, 0.62), bud, 0.055, 0.65);
      // A blossom: five tiny petals around a bright eye.
      const r = 0.026 + rand() * 0.016, spin = rand() * TAU, bright = 0.85 + rand() * 0.5, late = 0.7 + rand() * 0.3;
      for (let k = 0; k < 5; k++) {
        const w = spin + (k / 5) * TAU;
        b.glyph(bud.clone().add(V(Math.cos(w) * r, Math.sin(w) * r * 0.9, 0)), n, r * 2.2, Kind.Breath, bright, late);
      }
      b.glyph(bud.clone().add(V(0, 0, 0.02)), n, r * 1.7, Kind.Breath, 1.5, late);
    }
  }
}

/** Everything that is not a rose: one mesh, and one set of characters. */
export function generateBouquet() {
  const rand = mulberry32(20140);
  const b = new SurfaceBuilder(rand);
  addWrapper(b);
  addRibbon(b);
  addStems(b);
  addFoliage(b, rand);
  addBabysBreath(b, rand);
  return b.build();
}

/** Loose petals: little cupped shapes carrying 15 to 25 characters each. */
export function generateDrift(count: number, seed: number, size = 1) {
  const rand = mulberry32(seed);
  const g = { origin: [] as number[], motion: [] as number[], leaf: [] as number[], seed: [] as number[] };
  const m = { origin: [] as number[], motion: [] as number[], leaf: [] as number[], index: [] as number[] };
  const ACROSS = 6, ALONG = 7;
  for (let i = 0; i < count; i++) {
    const o = [rand(), (i + rand() * 0.6) / count, rand(), (0.17 + rand() * 0.10) * size];
    const mo = [0.026 + rand() * 0.028, 0.15 + rand() * 0.25, (0.35 + rand() * 0.6) * (rand() < 0.5 ? -1 : 1), rand()];
    for (const [r, cols] of [2, 3, 4, 5, 5, 4].entries()) {
      for (let c = 0; c < cols; c++) {
        g.origin.push(...o);
        g.motion.push(...mo);
        g.leaf.push(cols === 1 ? 0 : ((c + 0.5) / cols) * 2 - 1, 0.08 + (r / 5) * 0.86);
        g.seed.push(rand() * 97);
      }
    }
    const base = m.leaf.length / 2;
    for (let r = 0; r <= ALONG; r++) {
      for (let c = 0; c <= ACROSS; c++) {
        m.origin.push(...o);
        m.motion.push(...mo);
        m.leaf.push((c / ACROSS) * 2 - 1, r / ALONG);
        if (r < ALONG && c < ACROSS) {
          const k = base + r * (ACROSS + 1) + c;
          m.index.push(k, k + 1, k + ACROSS + 1, k + 1, k + ACROSS + 2, k + ACROSS + 1);
        }
      }
    }
  }
  const geometry = (d: { origin: number[]; motion: number[]; leaf: number[] }) => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array((d.leaf.length / 2) * 3), 3));
    geo.setAttribute('aOrigin', new THREE.Float32BufferAttribute(d.origin, 4));
    geo.setAttribute('aMotion', new THREE.Float32BufferAttribute(d.motion, 4));
    geo.setAttribute('aLeaf', new THREE.Float32BufferAttribute(d.leaf, 2));
    return geo;
  };
  const glyphs = geometry(g), surface = geometry(m);
  glyphs.setAttribute('aSeed', new THREE.Float32BufferAttribute(g.seed, 1));
  surface.setIndex(m.index);
  return { glyphs, surface, count: g.seed.length };
}

/** A small burst of digits and hearts for each of the nine roses. */
export function generateSparks(perRose: number) {
  const rand = mulberry32(5);
  const spark: number[] = [], seed: number[] = [];
  for (let rose = 1; rose < 9; rose++) {
    for (let i = 0; i < perRose; i++) {
      const a = (i / perRose) * TAU + rand() * 0.6, y = 0.25 + 0.75 * Math.sin(a);
      spark.push(Math.cos(a) * 0.9, y * 0.85, 0.25 + rand() * 0.7, rose);
      seed.push(rand() * 97);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(seed.length * 3), 3));
  geo.setAttribute('aSpark', new THREE.Float32BufferAttribute(spark, 4));
  geo.setAttribute('aSeed', new THREE.Float32BufferAttribute(seed, 1));
  return { glyphs: geo, count: seed.length };
}
