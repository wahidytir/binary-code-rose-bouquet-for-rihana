import * as THREE from 'three';

/**
 * A rose is a golden-angle spiral of petals. Each petal is a surface over
 * (u, v): u runs across it, v from base to tip. Its spine is a cubic Bezier in
 * the (radius, height) plane, blended between a tight bud and full bloom, so
 * opening a flower is a real change of shape and not a scale.
 */

export const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

export const petalSurfaceGLSL = /* glsl */ `
  vec3 petalSurface(float u, float v, vec4 petal, float open, float seedShift) {
    float layer = petal.y;
    float wob = petal.z * 6.2831 + seedShift;
    // Outer petals let go first, the heart follows.
    float o = smoothstep((1.0 - layer) * 0.45, 0.55 + (1.0 - layer) * 0.45, open);

    float tipR = 0.05 + 0.93 * pow(layer, 1.18);
    float tipY = 0.66 - 0.60 * pow(layer, 1.9);
    vec2 a = vec2(0.03, 0.0);
    vec2 b = vec2(tipR * 0.60 + 0.12 * (1.0 - layer), mix(0.12, -0.06, layer));
    vec2 c = vec2(tipR * mix(1.30, 0.80, smoothstep(0.0, 0.7, layer)) + 0.03,
                  tipY + mix(-0.10, 0.27, smoothstep(0.15, 1.0, layer)));
    vec2 d = vec2(tipR, tipY) * petal.w;

    vec2 b0 = vec2(0.24 + 0.16 * layer, 0.02);
    vec2 c0 = vec2(0.32 + 0.16 * layer, 0.58);
    vec2 d0 = vec2(0.04 + 0.12 * layer, 0.74 - 0.05 * layer);
    b = mix(b0, b, o); c = mix(c0, c, o); d = mix(d0, d, o);

    // Rounded shoulders, a soft wave along the lip.
    float au = abs(u);
    float s = v * (1.0 - 0.15 * au * au * au + 0.018 * sin(u * 4.0 + wob) * layer);
    float k = 1.0 - s;
    vec2 q = k * k * k * a + 3.0 * k * k * s * b + 3.0 * k * s * s * c + s * s * s * d;

    float half_ = mix(1.30, mix(1.45, 0.88, smoothstep(0.0, 0.75, layer)), o);
    float phi = petal.x + u * half_ * (1.0 - 0.10 * s * s * o * layer);
    float lip = v * v * v * o;
    q.x += u * 0.045 * (0.4 + layer) * v;                       // spiral overlap
    q.x += lip * layer * 0.035 * sin(u * 5.0 + wob * 1.7);      // ruffle
    q.y += lip * layer * 0.050 * sin(u * 3.4 + wob * 2.3);
    q.y -= lip * au * au * 0.07 * layer;                        // edges curl back
    return vec3(q.x * sin(phi), q.y, q.x * cos(phi));
  }
`;

/** CPU estimate of an open petal's size, used to spread characters evenly. */
function petalExtent(layer: number) {
  const tipR = 0.05 + 0.93 * layer ** 1.18;
  const length = 0.62 + 0.55 * layer;
  const width = 2 * Math.max(tipR * (1.28 - 0.3 * layer), 0.17) * (1.45 - 0.57 * Math.min(1, layer / 0.75));
  return { length, width };
}

export interface RoseOptions {
  petals: number;
  spacing: number; // distance between neighbouring characters
  seed: number;
}

export function generateRose({ petals, spacing, seed }: RoseOptions): THREE.BufferGeometry {
  const petal: number[] = [];
  const grid: number[] = [];
  const seeds: number[] = [];
  const shape = mulberry32(seed); // petal shapes stay put when density changes
  const rand = mulberry32(seed + 1);

  for (let i = 0; i < petals; i++) {
    const layer = Math.pow(i / (petals - 1), 0.80);
    const angle = i * GOLDEN_ANGLE + (shape() - 0.5) * 0.12;
    const petalSeed = shape();
    const lengthJitter = 1 + (shape() - 0.5) * 0.12 * layer;
    const { length, width } = petalExtent(layer);
    // The base of an inner petal is never visible, so it gets no characters.
    const v0 = 0.62 - 0.44 * layer;
    const rows = Math.max(5, Math.round((length * (1 - v0)) / spacing));
    const cols = Math.max(8, Math.round(width / spacing));
    const du = 2 / (cols - 1);
    const dv = (1 - v0) / (rows - 1);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        petal.push(angle, layer, petalSeed, lengthJitter);
        grid.push(-1 + c * du, v0 + r * dv, du, dv);
        seeds.push(rand() * 97);
      }
    }
  }

  const count = seeds.length;
  const geo = new THREE.BufferGeometry();
  // Three.js needs a position attribute; the shader derives the real one.
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
  geo.setAttribute('aPetal', new THREE.Float32BufferAttribute(petal, 4));
  geo.setAttribute('aGrid', new THREE.Float32BufferAttribute(grid, 4));
  geo.setAttribute('aSeed', new THREE.Float32BufferAttribute(seeds, 1));
  return geo;
}

/** Small deterministic PRNG, so the bouquet is identical on every visit. */
export function mulberry32(a: number) {
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
