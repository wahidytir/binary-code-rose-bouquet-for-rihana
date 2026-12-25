import * as THREE from 'three';

/**
 * A rose is a golden-angle spiral of petals. Each petal is a surface over
 * (u, v): u runs across it, v from base to tip.
 *
 * Its spine is two circular arcs of fixed length: a cup, then a lip that rolls
 * back. Opening a flower only turns the arcs' headings, so petals hinge and
 * unroll the way real ones do, and never stretch.
 */

export const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

export const petalSurfaceGLSL = /* glsl */ `
  // Walks an arc of length l while the heading turns from a to b.
  // Heading 0 points up, PI/2 points away from the flower's axis.
  vec2 arcWalk(float a, float b, float l, float s) {
    float k = b - a;
    k = abs(k) < 1e-3 ? 1e-3 : k;
    float e = a + k * s;
    return l / k * vec2(cos(a) - cos(e), sin(e) - sin(a));
  }

  // petal = angle, layer (0 heart .. 1 outermost), personality, length.
  // The short ones are sepals: they wrap the bud, then fold back beneath it.
  float isSepal(vec4 petal) { return step(petal.w, 0.75); }

  vec3 petalSurface(float u, float v, vec4 petal, float open, float seedShift) {
    float layer = petal.y;
    float wob = petal.z * 6.2831 + seedShift;
    float mood = petal.z - 0.5;
    float sepal = isSepal(petal);
    // Outer petals let go first, the heart follows.
    float o = smoothstep((1.0 - layer) * 0.45, 0.55 + (1.0 - layer) * 0.45 - sepal * 0.2, open);

    float cupLen = mix(0.56, 0.84, layer);
    float lipLen = mix(0.07, 0.23, smoothstep(0.0, 0.8, layer));

    // Headings in full bloom: at the base, where cup meets lip, at the tip.
    float a = mix(0.12, 1.46, pow(smoothstep(0.0, 1.0, layer), 0.85)) + mood * 0.16 * layer;
    float b = mix(-0.20, 0.98, pow(layer, 1.7)) + mood * 0.34 * layer;
    float c = b + mix(0.30, 1.70, smoothstep(0.08, 0.75, layer));
    a = mix(a, 1.95, sepal);
    b = mix(b, 3.30, sepal);
    // Headings in the bud: every petal closes over the one inside it.
    a = mix(mix(0.80, 1.22, layer), a, o);
    b = mix(mix(-0.62, -0.98, layer), b, o);
    c = mix(mix(-0.70, -0.92, layer), c, o);

    // Rounded shoulders and a soft point in the middle of the lip.
    float au = abs(u);
    float s = v * (1.0 - mix(0.20, 0.30, layer) * pow(au, 2.7)
      + (0.055 * exp(-u * u * 22.0) + 0.020 * sin(u * 4.0 + wob)) * layer * o);

    float d = s * (cupLen + lipLen) * petal.w;
    float onCup = min(d, cupLen) / cupLen;
    float onLip = max(d - cupLen, 0.0) / lipLen;
    vec2 q = vec2(0.028 + 0.02 * layer, mix(0.07, -0.02, layer))
      + arcWalk(a, b, cupLen, onCup) + arcWalk(b, c, lipLen, onLip);
    float heading = a + (b - a) * onCup + (c - b) * onLip;

    // Everything that bends a petal off its spine, along its outer face.
    float lip = smoothstep(0.55, 1.0, s);
    float off = u * (0.020 + 0.030 * layer) * smoothstep(0.0, 0.5, s);         // spiral overlap
    off += pow(au, 4.0) * mix(0.015, 0.150, layer) * smoothstep(0.15, 1.0, s) * o; // edges curl back
    off += lip * layer * o * (0.040 * sin(u * 4.6 + wob * 1.7) + 0.020 * sin(u * 8.3 + wob * 3.1));
    q += off * vec2(cos(heading), -sin(heading));

    q += sepal * vec2(cos(heading), -sin(heading)) * 0.035;

    float spread = mix(1.34, mix(1.62, 0.86, smoothstep(0.0, 0.8, layer)), o);
    spread = mix(spread, 0.62 * sqrt(max(1.0 - v * v, 0.0)) + 0.02, sepal);
    float phi = petal.x + u * spread * (1.0 - 0.12 * s * s * o * layer);
    return vec3(q.x * sin(phi), q.y, q.x * cos(phi));
  }

  // Outward-facing normal. Seen from inside the flower it points away.
  vec3 petalNormal(float u, float v, vec4 petal, float open, float seedShift, vec3 p, out vec2 stretch) {
    vec3 pu = petalSurface(u + 0.02, v, petal, open, seedShift) - p;
    vec3 pv = p - petalSurface(u, v - 0.02, petal, open, seedShift);
    stretch = vec2(length(pu), length(pv)) / 0.02; // world units per unit of u and v
    return cross(pu, pv);
  }
`;

/** Each petal owns one tile of the baked occlusion atlas. */
export const OCCLUSION_ATLAS = { cols: 6, rows: 4, tile: 40 } as const;

export const occlusionUvGLSL = /* glsl */ `
  vec2 occlusionUv(float index, float u, float v) {
    vec2 cell = vec2(mod(index, ${OCCLUSION_ATLAS.cols}.0), floor(index / ${OCCLUSION_ATLAS.cols}.0));
    vec2 inside = clamp(vec2(u * 0.5 + 0.5, v), 0.0, 1.0);
    inside = (inside * ${OCCLUSION_ATLAS.tile - 1}.0 + 0.5) / ${OCCLUSION_ATLAS.tile}.0;
    return (cell + inside) / vec2(${OCCLUSION_ATLAS.cols}.0, ${OCCLUSION_ATLAS.rows}.0);
  }
`;

/** Radius of an open petal's spine at s, the CPU twin of the GLSL above. */
function openRadius(layer: number, s: number) {
  const cup = mix(0.56, 0.84, layer);
  const lip = mix(0.07, 0.23, smooth(0, 0.8, layer));
  const a = mix(0.12, 1.46, smooth(0, 1, layer) ** 0.85);
  const b = mix(-0.2, 0.98, layer ** 1.7);
  const c = b + mix(0.3, 1.7, smooth(0.08, 0.75, layer));
  const walk = (from: number, to: number, l: number, t: number) => {
    const k = Math.abs(to - from) < 1e-3 ? 1e-3 : to - from;
    return (l / k) * (Math.cos(from) - Math.cos(from + k * t));
  };
  const d = s * (cup + lip);
  return {
    radius: 0.028 + 0.02 * layer + walk(a, b, cup, Math.min(d, cup) / cup) + walk(b, c, lip, Math.max(d - cup, 0) / lip),
    length: cup + lip,
  };
}

export interface RoseOptions {
  petals: number;
  sepals?: number; // petals and sepals together must fit the occlusion atlas
  spacing: number; // distance between neighbouring characters
  seed: number;
  mesh: [across: number, along: number];
}

export interface RoseGeometry {
  glyphs: THREE.BufferGeometry;
  surface: THREE.BufferGeometry;
  count: number;
}

export function generateRose({ petals, sepals = 0, spacing, seed, mesh }: RoseOptions): RoseGeometry {
  const shape = mulberry32(seed); // petal shapes stay put when density changes
  const rand = mulberry32(seed + 1);
  const g = { petal: [] as number[], grid: [] as number[], meta: [] as number[] };
  const m = { petal: [] as number[], grid: [] as number[], meta: [] as number[], index: [] as number[] };

  for (let i = 0; i < petals + sepals; i++) {
    const green = i >= petals;
    const layer = green ? 1 : Math.pow(i / (petals - 1), 0.82);
    const petal = [
      (green ? (i / sepals) * Math.PI * 2 : i * GOLDEN_ANGLE) + (shape() - 0.5) * 0.14, layer, shape(),
      green ? 0.62 : 1 + (shape() - 0.5) * 0.12 * layer,
    ];

    // --- characters: even spacing, whatever the petal's width at that height
    const spread = mix(1.62, 0.86, smooth(0, 0.8, layer));
    const { radius: tipRadius, length } = openRadius(layer, 1);
    const tipCols = Math.max(6, Math.round((2 * spread * Math.max(tipRadius, 0.1)) / spacing));
    const from = 0.62 - 0.47 * layer; // an inner petal's base is never visible
    const rows = Math.max(4, Math.round((length * petal[3] * (1 - from)) / spacing));
    const dv = (0.988 - from) / (rows - 1);
    for (let r = 0; r < rows; r++) {
      const v = from + r * dv;
      const ideal = (2 * spread * openRadius(layer, v).radius) / spacing;
      let cols = tipCols;
      while (cols > 6 && cols * 0.72 > ideal) cols = Math.round(cols / 2);
      if (green) cols = r < 2 ? 4 : r < rows - 2 ? 3 : 2;
      const du = 2 / cols;
      for (let c = 0; c < cols; c++) {
        g.petal.push(...petal);
        g.grid.push(-1 + (c + 0.5) * du, v, du, dv);
        g.meta.push(rand() * 97, i);
      }
    }

    // --- surface: finer rows towards the lip, where the curvature is
    const [across, along] = mesh;
    const base = m.meta.length / 2;
    for (let r = 0; r <= along; r++) {
      const v = 0.03 + 0.97 * (1 - (1 - r / along) ** 1.35);
      for (let c = 0; c <= across; c++) {
        m.petal.push(...petal);
        m.grid.push((c / across) * 2 - 1, v, 0, 0);
        m.meta.push(0, i);
        if (r < along && c < across) {
          const k = base + r * (across + 1) + c;
          m.index.push(k, k + 1, k + across + 1, k + 1, k + across + 2, k + across + 1);
        }
      }
    }
  }

  const build = (d: { petal: number[]; grid: number[]; meta: number[]; index?: number[] }) => {
    const geo = new THREE.BufferGeometry();
    // Three.js needs a position attribute; the shaders derive the real one.
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array((d.meta.length / 2) * 3), 3));
    geo.setAttribute('aPetal', new THREE.Float32BufferAttribute(d.petal, 4));
    geo.setAttribute('aGrid', new THREE.Float32BufferAttribute(d.grid, 4));
    geo.setAttribute('aMeta', new THREE.Float32BufferAttribute(d.meta, 2)); // seed, petal index
    if (d.index) geo.setIndex(d.index);
    return geo;
  };
  return { glyphs: build(g), surface: build(m), count: g.meta.length / 2 };
}

/** One quad per petal, laid out over the occlusion atlas for baking. */
export function occlusionQuads(surface: THREE.BufferGeometry, petals: number): THREE.BufferGeometry {
  const petal = surface.attributes.aPetal, meta = surface.attributes.aMeta;
  const aPetal: number[] = [], aMeta: number[] = [], corner: number[] = [], index: number[] = [];
  for (let i = 0; i < petals; i++) {
    let k = 0;
    while (meta.getY(k) !== i) k++;
    for (const [x, y] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
      aPetal.push(petal.getX(k), petal.getY(k), petal.getZ(k), petal.getW(k));
      aMeta.push(0, i);
      corner.push(x, y, 0);
    }
    const b = i * 4;
    index.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(corner, 3));
  geo.setAttribute('aPetal', new THREE.Float32BufferAttribute(aPetal, 4));
  geo.setAttribute('aMeta', new THREE.Float32BufferAttribute(aMeta, 2));
  geo.setIndex(index);
  return geo;
}

export const mix = (a: number, b: number, t: number) => a + (b - a) * t;
export const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Small deterministic PRNG, so the bouquet is identical on every visit. */
export function mulberry32(a: number) {
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
