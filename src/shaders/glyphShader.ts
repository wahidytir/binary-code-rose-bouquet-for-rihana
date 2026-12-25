import * as THREE from 'three';
import { petalSurfaceGLSL } from '../geometry/roseGenerator';
import { lightGLSL, petalShadeGLSL } from './light';
import { clearanceGLSL, driftMotionGLSL, stuffShadeGLSL } from './surfaceShader';

/**
 * Every character is one GPU point. The vertex shader lays it into the surface
 * it belongs to: upright on screen, foreshortened with the petal, lit by the
 * same light, and with its true depth at every pixel.
 */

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
  ctx.font = `700 ${CELL * 1.12}px "JetBrains Mono", "IBM Plex Mono", ui-monospace, Menlo, monospace`;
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
  const [hx, hy, s] = [CELL * 3.5, CELL * 0.54, CELL * 0.38];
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

const glyphVertexGLSL = /* glsl */ `
  uniform float uPixelScale;   // device px per world unit at distance 1
  uniform float uUnit;         // device px per world unit at the bouquet
  uniform vec4  uTouch[3];     // ripples: px from screen centre, age, strength

  varying vec4 vPlane;         // sprite to character coordinates
  varying vec3 vDepth;         // depth at the centre, and along both axes
  varying vec4 vInk;
  varying vec4 vTile;
  varying vec2 vGlyph;         // character, mip level

  // As a ripple passes, some characters turn into hearts for a moment.
  float becomesHeart(float seed, float touched) {
    return step(0.16, touched) * step(0.68, hash(seed * 8.1));
  }

  // About 7% of the characters flip, each on its own slow clock.
  float character(float seed, float touched) {
    float flips = step(0.93, hash(seed * 1.7 + 3.1));
    float tick = floor(uTime * mix(0.35, 0.9, hash(seed + 9.0)) + seed * 13.0);
    float bit = step(0.5, hash(seed * 3.3 + flips * tick * 0.618));
    bit = abs(bit - step(0.10, touched) * step(0.5, hash(seed * 6.1)));
    float code = mix(bit, 2.0, step(0.972, hash(seed * 5.9 + 1.0)));
    return mix(code, 3.0, becomesHeart(seed, touched));
  }

  float twinkle(float seed) {
    float wave = sin(uTime * mix(0.8, 1.9, hash(seed + 4.0)) + seed * 40.0);
    return step(0.9, hash(seed * 2.3)) * smoothstep(0.55, 1.0, wave);
  }

  // Rings spreading from each touch, 0..1 at the crest.
  float ripple(vec3 p) {
    vec2 at = p.xy / -p.z * uPixelScale;
    float sum = 0.0;
    for (int i = 0; i < 3; i++) {
      float x = (distance(at, uTouch[i].xy) / uUnit - uTouch[i].z * 2.4) / 0.22;
      sum += uTouch[i].w * exp(-x * x - uTouch[i].z * 1.35);
    }
    return min(sum, 1.0);
  }

  float depthOf(vec3 p) {
    vec4 c = projectionMatrix * vec4(p, 1.0);
    return c.z / c.w * 0.5 + 0.5;
  }

  void hide() { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 1.0; }

  // Seen edge-on, rows pile up on each other. Fade every other character there,
  // in a checkerboard, so the ones that remain have room to be read.
  float thin(vec3 p, vec3 n, vec2 place) {
    float even = mod(place.x + place.y, 2.0);
    return max(even, smoothstep(0.14, 0.34, abs(dot(n, normalize(p)))));
  }

  // 'lean' lifts the character off grazing surfaces so it stays readable.
  void inlay(vec3 p, vec3 n, float size, float lean) {
    vec3 V = normalize(-p);
    if (dot(n, V) < 0.0) n = -n;
    n = normalize(n + V * lean);
    vec3 up = normalize(vec3(0.0, max(n.z, 0.08), -n.y)); // vertical on screen
    vec3 right = normalize(cross(up, n));
    float k = uPixelScale / -p.z;
    vec2 eye = p.xy / -p.z;
    vec2 a = (right.xy + eye * right.z) * size * k;
    vec2 b = (up.xy + eye * up.z) * size * k;
    float det = a.x * b.y - a.y * b.x;
    float px = max(abs(a.x) + abs(b.x), abs(a.y) + abs(b.y)) + 1.0;
    if (px < 1.6 || det < 0.5) { hide(); return; }

    p += V * size * 0.30;
    gl_Position = projectionMatrix * vec4(p, 1.0);
    gl_PointSize = px;
    vPlane = vec4(b.y, -b.x, -a.y, a.x) * px / det;
    vDepth.x = depthOf(p);
    vDepth.yz = vec2(depthOf(p + right * size), depthOf(p + up * size)) - vDepth.x;
    vGlyph.y = clamp(log2(${CELL}.0 / sqrt(det)) - 0.75, 0.0, 5.0);
  }
`;

export const glyphFragment = /* glsl */ `
  uniform sampler2D uAtlas;
  varying vec4 vPlane;
  varying vec3 vDepth;
  varying vec4 vInk;
  varying vec4 vTile;
  varying vec2 vGlyph;

  void main() {
    vec2 q = vec2(gl_PointCoord.x - 0.5, 0.5 - gl_PointCoord.y);
    vec2 cell = vec2(dot(vPlane.xy, q), dot(vPlane.zw, q)); // -0.5..0.5 across the character
    vec2 edge = abs(cell);
    if (max(edge.x, edge.y) > 0.5) discard;
    vec2 uv = vec2((cell.x + 0.5 + floor(vGlyph.x + 0.5)) / ${COLS}.0, 0.5 - cell.y);
    float ink = smoothstep(0.06, 0.72, textureLod(uAtlas, uv, vGlyph.y).r) * vInk.a;
    // A soft dark plate behind each digit keeps it crisp against the petal.
    float plate = vTile.a * smoothstep(0.5, 0.30, edge.x) * smoothstep(0.5, 0.40, edge.y) * (1.0 - ink);
    float alpha = ink + plate;
    if (alpha < 0.012) discard;
    gl_FragDepth = vDepth.x + dot(vDepth.yz, cell);
    gl_FragColor = vec4(vInk.rgb * ink + vTile.rgb * plate, alpha);
  }
`;

export const roseGlyphVertex = /* glsl */ `
  ${lightGLSL}
  ${petalShadeGLSL}
  ${glyphVertexGLSL}
  attribute vec4 aPetal;   // angle, layer, personality, length
  attribute vec4 aGrid;    // u, v, du, dv
  attribute vec2 aMeta;    // seed, petal index
  uniform float uSeedShift;
  ${petalSurfaceGLSL}

  void main() {
    float seed = aMeta.x + uSeedShift;
    float u = aGrid.x, v = aGrid.y, layer = aPetal.y;
    vec3 p = petalSurface(u, v, aPetal, uOpen, uSeedShift);
    vec2 stretch;
    vec3 n = petalNormal(u, v, aPetal, uOpen, uSeedShift, p, stretch);
    n = normalize(normalMatrix * n * 1e3 + vec3(0.0, 0.0, 1e-5));
    vec3 view = (modelViewMatrix * vec4(p, 1.0)).xyz;
    float world = length(modelViewMatrix[0].xyz);
    vec2 gap = stretch * aGrid.zw;
    float size = clamp(sqrt(gap.x * gap.y), 0.010, 0.085) * world * 1.10;

    vec2 occlusion = textureLod(uOcclusion, occlusionUv(aMeta.y, u, v), 0.0).rg;
    float sepal = isSepal(aPetal);
    Velvet s = shadePetal(n, view, occlusion, layer, v, aPetal.z, sepal, seed);

    // The last row of characters runs along the very edge and catches the light.
    float last = step(0.98, v);
    float lip = max(last, smoothstep(0.90, 0.99, abs(u)) * smoothstep(0.55, 0.95, v) * 0.6);
    lip *= mix(0.45, 1.0, smoothstep(0.05, 0.55, layer)) * mix(0.35, 1.0, uOpen);
    float blush = smoothstep(0.62, 0.97, v) * smoothstep(0.1, 0.7, layer);
    float room = max(thin(view, n, floor(aGrid.xy / aGrid.zw + 0.25)), last);
    float touched = ripple(view);
    float shine = twinkle(seed);

    float lit = clamp(s.light, 0.0, 1.2);
    vec3 ink = s.color * 1.22 + uMid * (0.03 + 0.10 * lit + 0.22 * s.sheen);
    ink = mix(ink, uOuter * (0.35 + 0.65 * lit), blush * 0.55 * smoothstep(0.15, 0.9, lit));
    ink = mix(ink, uRim * (0.60 + 0.40 * lit), lip * (0.25 + 0.70 * smoothstep(0.05, 0.8, lit)));
    ink = mix(ink, s.color * 1.5 + uGreen * 0.1, sepal);
    ink = mix(ink, uRim, shine * 0.55 * smoothstep(0.1, 0.5, lit));
    ink += s.color * heartbeat(view) * 0.35;
    float heart = becomesHeart(seed, touched);
    ink = mix(ink, uRim * 1.05, touched * mix(0.28, 0.95, heart));

    view += normalize(n * sign(dot(n, -view))) * touched * heart * 0.07;
    inlay(view, n, size * (1.0 + lip * 0.10 + touched * heart * 0.60), 0.30);
    vInk = vec4(ink * (1.0 + 0.10 * uPulse) * (1.0 + uGlow * 0.6 * (1.0 - sepal)), room);
    vTile = vec4(s.color * 0.26, 0.50 * room);
    vGlyph.x = character(seed, touched);
  }
`;

export const bouquetGlyphVertex = /* glsl */ `
  ${lightGLSL}
  ${stuffShadeGLSL}
  ${glyphVertexGLSL}
  attribute vec3 aNormal;
  attribute vec4 aInfo;    // size, seed, material, tone
  attribute vec3 aExtra;   // when it materialises, stem index, distance up the stem
  uniform float uReveal;
  uniform float uFlow[9];
  uniform vec3 uCore, uMid, uOuter, uRim;
  ${clearanceGLSL}

  void main() {
    int kind = int(aInfo.z + 0.5);
    float seed = aInfo.y;
    float show = smoothstep(aExtra.x * 0.7, aExtra.x * 0.7 + 0.3, uReveal);
    if (show < 0.01 || clearance(position, aInfo.z) < 0.0) { hide(); return; }
    vec3 p = position;
    // Characters stream up from below and settle into place.
    float away = 1.0 - show;
    p.xz *= 1.0 + away * away * 0.35;
    p.y -= away * away * (0.5 + hash(seed) * 0.9);
    if (kind == 3) p.x += sin(uTime * 0.9 + position.y * 2.0 + seed) * 0.012;

    vec3 view = (modelViewMatrix * vec4(p, 1.0)).xyz;
    vec3 n = normalize(normalMatrix * aNormal);

    Stuff s = shadeStuff(kind, n, view, aInfo.w, seed);
    float shine = twinkle(seed);
    float touched = ripple(view);
    float gain = kind == 0 ? 0.92 : (kind == 1 ? 1.10 : (kind == 3 ? 0.92 : (kind == 2 ? 1.25 : 1.05)));
    vec3 ink = s.color * gain + uHi[kind] * (s.spec * (kind == 1 ? 0.42 : 0.14) + shine * (kind == 1 ? 0.50 : 0.24));
    if (aExtra.y > -0.5) {
      float x = (aExtra.z - uFlow[int(aExtra.y + 0.5)]) / 0.10;
      ink = mix(ink, uRim, clamp(exp(-x * x) * 1.2, 0.0, 1.0));
    }
    float heart = becomesHeart(seed, touched);
    ink = mix(ink, uRim, touched * mix(0.28, 0.95, heart));
    ink = mix(uRim, ink, smoothstep(0.55, 1.0, show)); // arrives white-hot, cools to its colour
    float room = kind == 3 ? 1.0 : thin(view, n, vec2(floor(hash(seed * 4.7) * 2.0), 0.0));

    inlay(view, n, aInfo.x * (0.4 + 0.6 * show) * (1.0 + touched * heart * 0.60), kind == 3 ? 4.0 : 0.30);
    vInk = vec4(ink, show * room);
    vTile = vec4(s.color * 0.16, kind == 3 ? 0.0 : 0.42 * show * room);
    vGlyph.x = kind == 3 && touched < 0.16 ? 2.0 : character(seed, touched);
  }
`;

export const driftGlyphVertex = /* glsl */ `
  ${lightGLSL}
  ${glyphVertexGLSL}
  attribute float aSeed;
  uniform vec3 uShadow, uCore, uMid, uOuter, uRim;
  ${driftMotionGLSL}
  void main() {
    vec3 p, n;
    float fade = driftPetal(uTime, 1.0, p, n);
    if (fade < 0.004) { hide(); return; }
    n = normalize(normalMatrix * n);
    vec3 view = (modelViewMatrix * vec4(p, 1.0)).xyz;
    vec3 V = normalize(-view);
    if (dot(n, V) < 0.0) n = -n;
    float facing = dot(n, uKey);
    float light = 0.30 + 0.80 * max(facing, 0.0) + 0.40 * max(-facing, 0.0);
    float touched = ripple(view);
    vec3 ink = mix(uCore, uMid, clamp(light, 0.0, 1.0)) * light * 1.25 + uOuter * 0.16;
    ink = mix(ink, uRim, clamp(0.55 * smoothstep(0.75, 1.0, max(aLeaf.y, abs(aLeaf.x))) * light + 0.5 * twinkle(aSeed), 0.0, 1.0));
    inlay(view, n, aOrigin.w * 0.27 * (1.0 + touched * 0.5), 0.30);
    vInk = vec4(ink + uRim * touched, fade);
    vTile = vec4(uShadow * 0.5 * light, 0.45 * fade);
    vGlyph.x = character(aSeed, touched);
  }
`;

/** Digits and hearts thrown off as a bud opens. */
export const sparkVertex = /* glsl */ `
  ${lightGLSL}
  ${glyphVertexGLSL}
  attribute vec4 aSpark;     // direction, rose index
  attribute float aSeed;
  uniform vec3 uCenters[9];
  uniform float uBurst[9];   // seconds since each rose ignited, negative before
  uniform vec3 uMid, uOuter, uRim;
  void main() {
    int rose = int(aSpark.w + 0.5);
    float age = uBurst[rose] / mix(1.1, 2.0, hash(aSeed));
    if (age <= 0.0 || age >= 1.0) { hide(); return; }
    float out_ = 1.0 - pow(1.0 - age, 3.0);
    vec3 p = uCenters[rose] + aSpark.xyz * (0.16 + out_ * mix(0.40, 1.20, hash(aSeed * 3.0)));
    p.y += out_ * 0.12 - age * age * 0.38;
    p.x += sin(age * 5.0 + aSeed) * 0.05;
    vec3 view = (modelViewMatrix * vec4(p, 1.0)).xyz;
    float fade = smoothstep(0.0, 0.08, age) * pow(1.0 - age, 1.4);
    inlay(view, vec3(0.0, 0.0, 1.0), mix(0.045, 0.085, hash(aSeed * 7.0)), 1.0);
    vInk = vec4(mix(uRim, uMid, age) * 1.15, fade);
    vTile = vec4(0.0);
    vGlyph.x = hash(aSeed * 5.0) > 0.72 ? 3.0 : step(0.5, hash(aSeed * 9.0));
  }
`;
