import * as THREE from 'three';

/**
 * Every particle is an opaque, depth-tested tile: a dark tinted backing with a
 * bright glyph on top. Opaque tiles make the flowers occlude themselves, which
 * is what gives the folds their depth, and it needs no per-frame sorting.
 */

export const GLYPH = { ZERO: 0, ONE: 1, DOT: 2, HEART: 3 } as const;

const CELL = 128;
const COLS = 4;

/** Draws 0, 1, . and a heart into a single-row, mip-mapped atlas. */
export function createGlyphAtlas(renderer: THREE.WebGLRenderer): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = CELL * COLS;
  canvas.height = CELL;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#fff';
  ctx.font = `700 ${CELL * 0.98}px "JetBrains Mono", "IBM Plex Mono", ui-monospace, Menlo, monospace`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  for (const [i, ch] of ['0', '1'].entries()) {
    const m = ctx.measureText(ch);
    const y = CELL / 2 + (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2;
    ctx.fillText(ch, CELL * (i + 0.5), y);
  }
  ctx.beginPath();
  ctx.arc(CELL * 2.5, CELL / 2, CELL * 0.17, 0, Math.PI * 2);
  ctx.fill();
  // The heart is a path, because fonts may substitute a colour emoji.
  const [hx, hy, s] = [CELL * 3.5, CELL * 0.52, CELL * 0.36];
  ctx.beginPath();
  ctx.moveTo(hx, hy + s);
  ctx.bezierCurveTo(hx - s * 2, hy - s * 0.2, hx - s * 0.9, hy - s * 1.5, hx, hy - s * 0.4);
  ctx.bezierCurveTo(hx + s * 0.9, hy - s * 1.5, hx + s * 2, hy - s * 0.2, hx, hy + s);
  ctx.fill();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.NoColorSpace;
  tex.flipY = false;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
  return tex;
}

const vertexCommon = /* glsl */ `
  precision highp float;
  uniform float uTime;
  uniform float uPixelScale;   // device px per world unit at distance 1
  uniform float uPulse;        // romantic luminance swell, 0..1
  uniform vec3  uKey;          // key light, view space

  varying vec3  vInk;
  varying vec3  vTile;
  varying float vGlyph;
  varying float vLod;
  varying float vBacked;       // 1 = tile behind glyph, 0 = bare glyph

  float hash(float n) { return fract(sin(n * 127.1) * 43758.5453); }

  // About 7% of the characters flip, each on its own slow clock.
  float binaryGlyph(float seed) {
    float flips = step(0.93, hash(seed * 1.7 + 3.1));
    float tick = floor(uTime * mix(0.35, 0.9, hash(seed + 9.0)) + seed * 13.0);
    float bit = step(0.5, hash(seed * 3.3 + flips * tick * 0.618));
    float dot_ = step(0.965, hash(seed * 5.9 + 1.0));
    return mix(bit, 2.0, dot_);
  }

  float twinkle(float seed) {
    float wave = sin(uTime * mix(0.8, 1.9, hash(seed + 4.0)) + seed * 40.0);
    return step(0.9, hash(seed * 2.3)) * smoothstep(0.55, 1.0, wave);
  }

  void place(vec3 viewPos, float size) {
    gl_Position = projectionMatrix * vec4(viewPos, 1.0);
    gl_PointSize = max(size * uPixelScale / max(-viewPos.z, 0.1), 0.0);
    // GPUs round tiny points up to a pixel, so park the hidden ones off-screen.
    if (gl_PointSize < 0.6) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vLod = clamp(log2(${CELL}.0 / max(gl_PointSize, 1.0)) - 0.65, 0.0, 5.0);
  }

  struct Light { float key; float rim; float spec; };
  Light shade(vec3 n, vec3 viewPos) {
    vec3 v = normalize(-viewPos);
    if (dot(n, v) < 0.0) n = -n;
    Light l;
    float k = dot(n, uKey);
    l.key = clamp(k * 0.72 + 0.28, 0.0, 1.0);
    l.rim = pow(1.0 - clamp(dot(n, v), 0.0, 1.0), 3.0);
    l.spec = pow(clamp(dot(n, normalize(uKey + v)), 0.0, 1.0), 28.0);
    return l;
  }
`;

export const glyphFragment = /* glsl */ `
  precision highp float;
  uniform sampler2D uAtlas;
  varying vec3  vInk;
  varying vec3  vTile;
  varying float vGlyph;
  varying float vLod;
  varying float vBacked;

  void main() {
    vec2 p = gl_PointCoord;
    vec2 uv = vec2((clamp(p.x, 0.02, 0.98) + floor(vGlyph + 0.5)) / ${COLS}.0, p.y);
    float ink = textureLod(uAtlas, uv, vLod).r;
    if (vBacked < 0.5) {
      if (ink < 0.3) discard;
      gl_FragColor = vec4(vInk * smoothstep(0.1, 0.7, ink), 1.0);
      return;
    }
    if (abs(p.x - 0.5) > 0.43) discard;
    gl_FragColor = vec4(mix(vTile, vInk, smoothstep(0.02, 0.85, ink)), 1.0);
  }
`;

/** Rose petals. `petalSurface` comes from roseGenerator so CPU and GPU agree. */
export const roseVertex = (petalSurface: string) => /* glsl */ `
  ${vertexCommon}
  attribute vec4 aPetal;   // angle, layer (0 heart .. 1 outer), seed, length jitter
  attribute vec4 aGrid;    // u, v, du, dv
  attribute float aSeed;

  uniform float uOpen;     // 0 tight bud .. 1 full bloom
  uniform float uGlow;     // ember glow while budding
  uniform float uSeedShift;
  uniform float uShade;    // roses deeper in the dome sit in shadow
  uniform vec3 uShadow, uCore, uMid, uOuter, uRim;

  ${petalSurface}

  void main() {
    float seed = aSeed + uSeedShift;
    float u = aGrid.x, v = aGrid.y, layer = aPetal.y;
    vec3 p  = petalSurface(u, v, aPetal, uOpen, uSeedShift);
    vec3 pu = petalSurface(u + 0.02, v, aPetal, uOpen, uSeedShift) - p;
    vec3 pv = petalSurface(u, v - 0.02, aPetal, uOpen, uSeedShift) - p;
    vec3 n = normalize(normalMatrix * cross(pu, pv) + vec3(0.0, 0.0, 1e-5));

    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    float worldScale = length(modelViewMatrix[0].xyz);
    float stepU = length(pu) / 0.02 * aGrid.z;
    float stepV = length(pv) / 0.02 * aGrid.w;
    float size = clamp(max(stepU * 1.12, stepV), 0.012, 0.09) * worldScale * 1.14;

    float edge = max(smoothstep(0.90, 0.995, v), smoothstep(0.9, 1.0, abs(u)) * smoothstep(0.55, 0.9, v) * 0.75);
    mv.xyz += normalize(-mv.xyz) * edge * 0.022 * worldScale;
    place(mv.xyz, size * (1.0 + edge * 0.06));

    Light l = shade(n, mv.xyz);
    // Which face are we looking at? The inside of a petal lives in the fold.
    vec3 axisOut = normalize(normalMatrix * vec3(p.x, 0.0, p.z) + vec3(0.0, 0.0, 1e-5));
    float inside = smoothstep(-0.25, 0.7, -dot(axisOut, normalize(-mv.xyz)));

    float fold = smoothstep(mix(0.64, 0.34, layer), mix(1.0, 0.94, layer), v);
    fold = mix(1.0, fold, mix(0.55, 0.96, uOpen));
    float light = (0.12 + 1.0 * l.key) * mix(0.05, 1.08, fold);
    light *= mix(1.0, mix(0.42, 0.74, layer), inside * uOpen);

    // Smouldering heart, paler outer petals.
    float tone = smoothstep(0.30, 1.0, layer) * smoothstep(0.25, 1.0, v) * mix(0.15, 1.0, uOpen);
    vec3 base = mix(uCore, uMid, smoothstep(0.05, 0.95, tone) * 0.72);
    base = mix(base, uOuter, smoothstep(0.72, 1.05, tone) * 0.26);
    // The heart is lit from within, so it smoulders instead of going black.
    float ember = (1.0 - smoothstep(0.10, 0.50, layer)) * smoothstep(0.62, 1.0, v) * uOpen;
    light = max(light, ember * (0.62 + 0.38 * l.key));
    vec3 col = mix(uShadow * 0.42, base, clamp(light, 0.0, 1.0));
    col = mix(col, uMid, l.rim * 0.35 * fold);

    float lip = edge * mix(0.30, 1.0, smoothstep(0.12, 0.7, layer)) * mix(0.35, 1.0, uOpen) * mix(0.45, 1.0, clamp(light, 0.0, 1.0));
    vec3 ink = mix(col * 1.12 + uOuter * (0.05 + 0.17 * light) + uCore * ember * 0.22, uRim, lip * (0.44 + 0.52 * l.key));
    ink = mix(ink, uRim, twinkle(seed) * 0.45 * fold);

    float lift = (1.0 + 0.24 * uPulse) * uShade;
    vInk = (ink * lift) * (1.0 + uGlow * 0.55);
    vTile = col * mix(0.50 + 0.26 * ember, 0.68, lip) * lift * (1.0 + uGlow * 0.7);
    vGlyph = binaryGlyph(seed);
    vBacked = 1.0;
  }
`;

/** Stems, leaves, baby's breath, paper and ribbon: static shape, live light. */
export const bouquetVertex = /* glsl */ `
  ${vertexCommon}
  attribute vec3 aNormal;
  attribute vec4 aInfo;    // size, seed, material, tone
  attribute float aDelay;  // when it materialises, 0..1

  uniform float uReveal;
  uniform vec3 uLo[4];     // 0 paper, 1 ribbon, 2 green, 3 baby's breath
  uniform vec3 uMidTone[4];
  uniform vec3 uHi[4];

  void main() {
    int kind = int(aInfo.z + 0.5);
    float seed = aInfo.y;
    float show = smoothstep(aDelay * 0.7, aDelay * 0.7 + 0.3, uReveal);
    vec3 p = position;
    // Characters settle into place from slightly further out.
    p.xz *= 1.0 + (1.0 - show) * 0.16;
    p.y -= (1.0 - show) * 0.25;
    if (kind == 3) p.x += sin(uTime * 0.9 + position.y * 2.0 + seed) * 0.012;

    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    vec3 n = normalize(normalMatrix * aNormal);
    place(mv.xyz, aInfo.x * show);

    Light l = shade(n, mv.xyz);
    float tw = twinkle(seed);
    float light = clamp((0.04 + 0.90 * l.key) * aInfo.w, 0.0, 1.0);
    vec3 col = light < 0.55
      ? mix(uLo[kind] * 0.42, uMidTone[kind], light / 0.55)
      : mix(uMidTone[kind], uHi[kind], (light - 0.55) / 0.45);
    float gloss = kind == 1 ? 0.5 : (kind == 0 ? 0.12 : 0.05);
    vec3 ink = col + uHi[kind] * (l.spec * gloss + tw * (kind == 1 ? 0.45 : 0.22) + l.rim * 0.10);
    float lift = (1.0 + 0.16 * uPulse);
    float strength = kind == 0 ? 0.88 : (kind == 1 ? 0.98 : (kind == 3 ? 0.8 : 1.0));
    vInk = ink * lift * strength;
    vTile = col * (kind == 2 ? 0.36 : (kind == 1 ? 0.27 : 0.21)) * lift;
    vGlyph = kind == 3 && aInfo.w > 0.9 ? 2.0 : binaryGlyph(seed);
    vBacked = kind == 3 ? 0.0 : 1.0;
  }
`;

/** Loose petals tumbling through the foreground and background. */
export const driftVertex = /* glsl */ `
  ${vertexCommon}
  attribute vec4 aOrigin;  // x, y, z in 0..1, scale
  attribute vec4 aMotion;  // fall speed, sway, spin, phase
  attribute vec3 aLocal;   // position on the little petal
  attribute float aSeed;
  uniform vec3 uField;     // half extents of the volume they fall through
  uniform vec3 uFieldCenter;
  uniform float uSoft;     // 1 = out-of-focus background layer
  uniform vec4 uQuiet[2];  // text lines, as clip-space ellipses: centre, radii
  uniform vec3 uCore, uMid, uOuter, uRim;
  varying float vAlpha;

  mat3 tumble(float a, float b) {
    float ca = cos(a), sa = sin(a), cb = cos(b), sb = sin(b);
    return mat3(ca, sa, 0.0, -sa, ca, 0.0, 0.0, 0.0, 1.0)
         * mat3(1.0, 0.0, 0.0, 0.0, cb, sb, 0.0, -sb, cb);
  }

  void main() {
    float t = uTime + aMotion.w * 37.0;
    vec3 c;
    c.y = 1.0 - 2.0 * fract(aOrigin.y + t * aMotion.x);
    c.x = 2.0 * fract(aOrigin.x + t * aMotion.x * 0.42) - 1.0;
    c.z = aOrigin.z * 2.0 - 1.0;
    float fade = smoothstep(1.0, 0.86, abs(c.y)) * smoothstep(1.0, 0.9, abs(c.x));
    vec3 center = uFieldCenter + c * uField;
    center.x += sin(t * 0.7 + aMotion.w * 6.0) * aMotion.y;
    // Petals dissolve as they pass a line of text, so the words stay clean.
    vec4 clip = projectionMatrix * modelViewMatrix * vec4(center, 1.0);
    for (int i = 0; i < 2; i++) {
      fade *= smoothstep(0.9, 1.3, length((clip.xy / clip.w - uQuiet[i].xy) / uQuiet[i].zw));
    }
    mat3 rot = tumble(t * aMotion.z + aMotion.w * 6.28, t * aMotion.z * 1.37 + aMotion.w * 3.0);
    vec3 local = rot * aLocal * aOrigin.w;
    vec3 n = normalize(normalMatrix * (rot * normalize(vec3(-aLocal.x, 0.35, 1.0))));
    vec4 mv = modelViewMatrix * vec4(center + local, 1.0);

    place(mv.xyz, aOrigin.w * mix(0.40, 0.95, uSoft) * step(0.002, fade));
    Light l = shade(n, mv.xyz);
    float light = 0.25 + 0.95 * l.key;
    vec3 col = mix(uCore, uMid, clamp(light * 0.8, 0.0, 1.0)) * light;
    float dim = fade;
    vInk = mix(col, uRim, 0.35 * l.key + 0.35 * twinkle(aSeed)) * dim * 1.1;
    vTile = col * 0.5 * dim;
    vAlpha = 0.085 * dim;
    vGlyph = binaryGlyph(aSeed);
    vBacked = 1.0;
  }
`;

export const softFragment = /* glsl */ `
  precision highp float;
  varying vec3 vInk;
  varying float vAlpha;
  void main() {
    float d = length(gl_PointCoord - 0.5) * 2.0;
    float a = smoothstep(1.0, 0.0, d);
    gl_FragColor = vec4(vInk * a * vAlpha, 1.0);
  }
`;
