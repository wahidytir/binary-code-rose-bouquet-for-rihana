import { OCCLUSION_ATLAS, occlusionUvGLSL, petalSurfaceGLSL } from '../geometry/roseGenerator';
import { lightGLSL, petalShadeGLSL } from './light';

/**
 * The dark, smooth bodies under the characters. They give petals clean edges,
 * hide whatever is behind them, and carry the shading between the digits.
 */

const spinGLSL = /* glsl */ `
  // Interleaved gradient noise: turns shadow banding into a fine, even grain.
  float grainAngle() {
    return 6.2831 * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  }
`;

// --- roses --------------------------------------------------------------------

export const roseSurfaceVertex = /* glsl */ `
  attribute vec4 aPetal;
  attribute vec4 aGrid;
  attribute vec2 aMeta;
  uniform float uOpen;
  uniform float uSeedShift;
  varying vec3 vView, vNormal;
  varying vec4 vPetal; // u, v, layer, mood
  varying vec2 vLeaf; // petal index, sepal
  ${petalSurfaceGLSL}
  void main() {
    vec3 p = petalSurface(aGrid.x, aGrid.y, aPetal, uOpen, uSeedShift);
    vec2 stretch;
    vNormal = normalMatrix * petalNormal(aGrid.x, aGrid.y, aPetal, uOpen, uSeedShift, p, stretch) * 1e3;
    vPetal = vec4(aGrid.xy, aPetal.yz);
    vLeaf = vec2(aMeta.y, isSepal(aPetal));
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    vView = mv.xyz;
    gl_Position = projectionMatrix * mv;
  }
`;

export const roseSurfaceFragment = /* glsl */ `
  ${lightGLSL}
  ${petalShadeGLSL}
  ${spinGLSL}
  varying vec3 vView, vNormal;
  varying vec4 vPetal;
  varying vec2 vLeaf;
  void main() {
    float u = vPetal.x, v = vPetal.y, layer = vPetal.z;
    vec2 occlusion = texture2D(uOcclusion, occlusionUv(floor(vLeaf.x + 0.5), u, v)).rg;
    Velvet s = shadePetal(normalize(vNormal), vView, occlusion, layer, v, vPetal.w, vLeaf.y, grainAngle());

    // Faint veins fan out from the base, and the very lip catches the light.
    float veins = sin(u * mix(26.0, 46.0, layer) + sin(v * 9.0 + vPetal.w * 20.0) * 0.6);
    vec3 c = s.color * (0.38 + 0.03 * veins * (1.0 - v * 0.6));
    c += uMid * smoothstep(0.955, 1.0, v) * (0.05 + 0.24 * s.light) * smoothstep(0.05, 0.6, layer) * uOpen * (1.0 - vLeaf.y);
    gl_FragColor = vec4(c, 1.0);
  }
`;

export const roseDepthVertex = /* glsl */ `
  attribute vec4 aPetal;
  attribute vec4 aGrid;
  uniform float uOpen;
  uniform float uSeedShift;
  ${petalSurfaceGLSL}
  void main() {
    gl_Position = projectionMatrix * modelViewMatrix * vec4(petalSurface(aGrid.x, aGrid.y, aPetal, uOpen, uSeedShift), 1.0);
  }
`;

export const depthFragment = /* glsl */ `void main() { gl_FragColor = vec4(1.0); }`;

// --- occlusion bake: light a rose from every direction once, keep the average ---

export const bakeVertex = /* glsl */ `
  attribute vec4 aPetal;
  attribute vec2 aMeta;
  varying vec4 vPetal;
  varying vec2 vTile;
  void main() {
    vPetal = aPetal;
    vTile = position.xy;
    vec2 cell = vec2(mod(aMeta.y, ${OCCLUSION_ATLAS.cols}.0), floor(aMeta.y / ${OCCLUSION_ATLAS.cols}.0));
    gl_Position = vec4((cell + position.xy) / vec2(${OCCLUSION_ATLAS.cols}.0, ${OCCLUSION_ATLAS.rows}.0) * 2.0 - 1.0, 0.0, 1.0);
  }
`;

export const bakeFragment = /* glsl */ `
  uniform highp sampler2DShadow uDepth;
  uniform mat4 uLight;
  uniform vec3 uDirection;
  uniform float uWeight;
  varying vec4 vPetal;
  varying vec2 vTile;
  ${petalSurfaceGLSL}
  void main() {
    vec2 g = clamp((vTile * ${OCCLUSION_ATLAS.tile}.0 - 0.5) / ${OCCLUSION_ATLAS.tile - 1}.0, 0.0, 1.0);
    float u = g.x * 2.0 - 1.0, v = max(g.y, 0.03);
    vec3 p = petalSurface(u, v, vPetal, 1.0, 0.0);
    vec2 stretch;
    vec3 n = normalize(petalNormal(u, v, vPetal, 1.0, 0.0, p, stretch));
    float facing = dot(n, uDirection);
    vec3 q = (uLight * vec4(p + n * sign(facing) * 0.014, 1.0)).xyz;
    float seen = textureLod(uDepth, vec3(q.xy, q.z - 0.002), 0.0);
    float w = abs(facing) * uWeight;
    gl_FragColor = facing > 0.0 ? vec4(0.0, seen * w, 0.0, w) : vec4(seen * w, 0.0, w, 0.0);
  }
`;

export const bakeResolveFragment = /* glsl */ `
  uniform sampler2D uSum;
  varying vec2 vUv;
  void main() {
    vec4 s = texture2D(uSum, vUv);
    gl_FragColor = vec4(s.r / max(s.b, 1e-4), s.g / max(s.a, 1e-4), 0.0, 1.0);
  }
`;

// --- everything that is not a rose --------------------------------------------

/** Material ramps and lighting for paper, silk, stems, baby's breath, leaves. */
export const stuffShadeGLSL = /* glsl */ `
  uniform vec3 uLo[5];
  uniform vec3 uMidTone[5];
  uniform vec3 uHi[5];
  struct Stuff { vec3 color; float light; float spec; };
  Stuff shadeStuff(int kind, vec3 n, vec3 p, float tone, float spin) {
    vec3 V = normalize(-p);
    if (dot(n, V) < 0.0) n = -n;
    float facing = dot(n, uKey);
    float lit = keyVisibility(p, n * sign(facing), spin);
    float through = kind == 1 ? 0.10 : 0.34; // paper and leaves let light pass
    // A low fill from the front keeps paper folds readable under the flowers.
    float front = max(dot(n, normalize(vec3(0.62, 0.1, 0.78))), 0.0);
    float fill = kind == 0 ? 0.14 + 0.50 * front * front : (kind == 1 ? 0.26 + 0.30 * front * front : (kind == 2 ? 0.40 : 0.20));
    Stuff s;
    s.light = (fill + 0.10 * n.y + (0.80 * max(facing, 0.0) + through * max(-facing, 0.0)) * lit) * tone
      * (1.0 + 0.40 * heartbeat(p)) + lantern(p, n) * 0.8;
    s.spec = pow(clamp(dot(n, normalize(uKey + V)), 0.0, 1.0), kind == 1 ? 22.0 : 34.0) * lit;
    float x = clamp(s.light, 0.0, 1.0);
    vec3 c = x < 0.5 ? mix(uLo[kind] * 0.22, uMidTone[kind], x * 2.0) : mix(uMidTone[kind], uHi[kind], x * 2.0 - 1.0);
    s.color = c * (1.0 + 0.10 * uPulse);
    return s;
  }
`;

/** Flowers push paper and leaves aside: nothing may show inside an open one. */
export const clearanceGLSL = /* glsl */ `
  uniform vec4 uRoseAt[9]; // base of each flower, and its size
  uniform vec4 uRoseUp[9]; // the way it faces, and how far its outer petals are open
  float clearance(vec3 p, float kind) {
    if (kind == 2.0) return 1.0; // stems do reach the flowers
    float free = 1.0;
    for (int i = 0; i < 9; i++) {
      vec3 d = (p - uRoseAt[i].xyz) / uRoseAt[i].w;
      float open = uRoseUp[i].w, h = dot(d, uRoseUp[i].xyz);
      float r = length(d - h * uRoseUp[i].xyz);
      // A bowl whose floor follows the outer petals. Only the fine blossoms may float above it.
      float inside = max(r - mix(0.30, 0.97, open), mix(0.10, 0.02 + 0.30 * r * r, open) - h);
      if (kind == 3.0) inside = max(inside, h - mix(0.62, 0.84 - 0.42 * r * r, open));
      free = min(free, inside);
    }
    return free;
  }
`;

export const bouquetSurfaceVertex = /* glsl */ `
  attribute vec3 aNormal;
  attribute vec4 aInfo;    // size, seed, material, tone
  attribute vec3 aExtra;   // when it materialises, stem index, distance up the stem
  attribute vec2 aPattern; // material coordinates
  uniform float uReveal;
  varying vec3 vView, vNormal;
  varying vec2 vPattern;
  varying vec4 vStuff;     // material, tone, reveal, stem index
  varying float vClimb, vClear;
  ${clearanceGLSL}
  void main() {
    vClear = clearance(position, aInfo.z);
    vPattern = aPattern;
    float show = smoothstep(aExtra.x * 0.7, aExtra.x * 0.7 + 0.3, uReveal);
    vStuff = vec4(aInfo.zw, show, aExtra.y);
    vClimb = aExtra.z;
    vNormal = normalMatrix * aNormal;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vView = mv.xyz;
    gl_Position = projectionMatrix * mv;
  }
`;

export const bouquetSurfaceFragment = /* glsl */ `
  ${lightGLSL}
  ${stuffShadeGLSL}
  ${spinGLSL}
  uniform float uFlow[9]; // where the pulse of code is on each stem
  uniform vec3 uCore, uMid, uOuter;
  varying vec3 vView, vNormal;
  varying vec2 vPattern;
  varying vec4 vStuff;
  varying float vClimb, vClear;
  void main() {
    if (vClear < 0.0) discard;
    int kind = int(vStuff.x + 0.5);
    // Condenses out of the dark, a fine grain at a time, as its characters land.
    float show = vStuff.z;
    if (show < 0.999 && fract(grainAngle() / 6.2831) >= show * show) discard;

    vec3 n = normalize(vNormal);
    // Paper is made of flat facets between creases.
    if (kind == 0) n = normalize(cross(dFdx(vView), dFdy(vView)));
    float tone = vStuff.y;
    float gain = 0.40;
    if (kind == 0) {
      float ridge = smoothstep(0.80, 1.0, vPattern.x), valley = smoothstep(-0.70, -1.0, vPattern.x);
      tone *= 1.0 + 0.75 * ridge - 0.55 * valley;
      gain = 0.25;
    } else if (kind == 1) {
      float x = abs(vPattern.x);
      tone *= 0.94 + 0.28 * smoothstep(0.84, 0.94, x) * smoothstep(1.0, 0.95, x);
      gain = 0.34;
    } else if (kind == 2) {
      tone *= 1.25 - 0.95 * vPattern.x * vPattern.x; // round stems, dark between
      gain = 0.42;
    } else if (kind == 4) {
      float x = abs(vPattern.x);
      float side = abs(fract((vPattern.y - x * 0.32) * 7.0) - 0.5);
      tone *= 0.88 + 0.40 * smoothstep(0.10, 0.02, x) + 0.22 * smoothstep(0.10, 0.0, side) * (1.0 - x);
      gain = 0.46;
    }
    Stuff s = shadeStuff(kind, n, vView, tone, grainAngle());
    vec3 c = s.color * gain;
    if (kind == 1) c += uHi[1] * s.spec * 0.16;
    if (kind == 4) c += uHi[4] * s.spec * 0.10;
    if (vStuff.w > -0.5) {
      float x = (vClimb - uFlow[int(vStuff.w + 0.5)]) / 0.09;
      c += mix(uMid, uOuter, 0.4) * exp(-x * x) * 0.9;
    }
    gl_FragColor = vec4(c * show, 1.0);
  }
`;

export const bouquetDepthVertex = /* glsl */ `
  attribute vec4 aInfo;
  uniform float uReveal;
  varying float vClear;
  ${clearanceGLSL}
  void main() {
    vClear = clearance(position, aInfo.z);
    gl_Position = uReveal < 0.35 ? vec4(2.0, 2.0, 2.0, 1.0) : projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

export const bouquetDepthFragment = /* glsl */ `
  varying float vClear;
  void main() {
    if (vClear < 0.0) discard;
    gl_FragColor = vec4(1.0);
  }
`;

// --- loose petals ---------------------------------------------------------------

/** Where a drifting petal is, how it is turned, and how visible it is. */
export const driftMotionGLSL = /* glsl */ `
  attribute vec4 aOrigin;  // x, y, z in 0..1, scale
  attribute vec4 aMotion;  // fall speed, sway, spin, phase
  attribute vec2 aLeaf;    // place on the petal: across -1..1, along 0..1
  uniform vec3 uField;     // half extents of the volume they fall through
  uniform vec3 uFieldCenter;
  uniform vec4 uQuiet[2];  // text lines, as clip-space ellipses: centre, radii
  uniform vec3 uTagAt;     // middle of the name tag
  uniform float uSoft;     // 0 in focus, 1 blurred by its distance from the lens

  vec3 leafShape(vec2 g) {
    float w = 0.60 * pow(max(sin(3.14159 * (g.y * 0.80 + 0.075)), 0.0), 0.75) * (0.62 + 0.38 * g.y);
    float y = (g.y - 0.5) * 1.35 - 0.07 * exp(-g.x * g.x * 18.0) * smoothstep(0.8, 1.0, g.y);
    return vec3(g.x * w, y, 0.42 * w * g.x * g.x + 0.62 * (g.y - 0.42) * (g.y - 0.42) + 0.16 * smoothstep(0.75, 1.0, g.y) * -1.0);
  }

  mat3 tumble(float a, float b) {
    float ca = cos(a), sa = sin(a), cb = cos(b), sb = sin(b);
    return mat3(ca, sa, 0.0, -sa, ca, 0.0, 0.0, 0.0, 1.0)
         * mat3(1.0, 0.0, 0.0, 0.0, cb, sb, 0.0, -sb, cb);
  }

  float driftPetal(float time, float stretch, out vec3 position_, out vec3 normal_) {
    float t = time + aMotion.w * 37.0;
    vec3 c;
    c.y = 1.0 - 2.0 * fract(aOrigin.y + t * aMotion.x);
    c.x = 2.0 * fract(aOrigin.x + t * aMotion.x * 0.42) - 1.0;
    c.z = aOrigin.z * 2.0 - 1.0;
    float fade = smoothstep(1.0, 0.86, abs(c.y)) * smoothstep(1.0, 0.9, abs(c.x));
    vec3 center = uFieldCenter + c * uField;
    // Petals side-slip like falling leaves: sway and roll share one phase.
    float swing = t * 0.9 + aMotion.w * 6.0;
    center.x += sin(swing) * aMotion.y;
    center.y += cos(swing * 2.0) * aMotion.y * 0.18;

    // They dissolve as they pass a line of text, so the words stay clean.
    vec4 clip = projectionMatrix * modelViewMatrix * vec4(center, 1.0);
    for (int i = 0; i < 2; i++) {
      fade *= smoothstep(0.9, 1.3, length((clip.xy / clip.w - uQuiet[i].xy) / uQuiet[i].zw));
    }
    // And they always pass behind the tag, never across the name. Moving along
    // the line of sight changes their depth, but not their place on screen.
    vec3 ray = center - cameraPosition, toTag = uTagAt - cameraPosition;
    float far = length(ray);
    ray /= far;
    float along = dot(toTag, ray), miss = length(toTag - ray * along);
    center += ray * max(along + 0.3 - far, 0.0) * (1.0 - smoothstep(0.85, 1.2, miss));

    float flip = t * aMotion.z * 1.37 + aMotion.w * 3.0;
    flip = mix(flip, 0.6 * sin(flip), uSoft); // a blurred petal never turns edge-on
    mat3 rot = tumble(t * aMotion.z + aMotion.w * 6.28 + cos(swing) * 0.5, flip);
    vec3 p = leafShape(aLeaf);
    vec3 du = leafShape(aLeaf + vec2(0.04, 0.0)) - p, dv = leafShape(aLeaf + vec2(0.0, 0.04)) - p;
    position_ = center + rot * p * aOrigin.w * stretch * mix(smoothstep(0.0, 0.9, fade), 1.0, uSoft);
    normal_ = rot * normalize(cross(du, dv));
    return fade;
  }
`;

export const driftSurfaceVertex = /* glsl */ `
  uniform float uTime;
  varying vec3 vView, vNormal;
  varying vec2 vLeaf;
  varying float vFade;
  ${driftMotionGLSL}
  void main() {
    vec3 p, n;
    vFade = driftPetal(uTime, mix(1.0, 1.7, uSoft), p, n);
    vLeaf = aLeaf;
    vNormal = normalMatrix * n;
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    vView = mv.xyz;
    gl_Position = vFade < 0.004 ? vec4(2.0, 2.0, 2.0, 1.0) : projectionMatrix * mv;
  }
`;

export const driftSurfaceFragment = /* glsl */ `
  uniform vec3 uKey, uShadow, uCore, uMid, uOuter;
  uniform float uSoft, uGain;
  varying vec3 vView, vNormal;
  varying vec2 vLeaf;
  varying float vFade;
  void main() {
    vec3 n = normalize(vNormal), V = normalize(-vView);
    if (dot(n, V) < 0.0) n = -n;
    float facing = dot(n, uKey);
    float light = 0.24 + 0.80 * max(facing, 0.0) + 0.42 * max(-facing, 0.0);
    vec3 c = mix(uShadow * 0.6, mix(uCore, uMid, 0.35 + 0.4 * vLeaf.y), clamp(light, 0.0, 1.0));
    c += uOuter * pow(1.0 - clamp(dot(n, V), 0.0, 1.0), 3.0) * 0.30;
    c += uMid * smoothstep(0.93, 1.0, max(vLeaf.y, abs(vLeaf.x))) * 0.25 * light;
    if (uSoft < 0.5) {
      gl_FragColor = vec4(c * 0.46, 1.0);
    } else {
      float r = length(vec2(vLeaf.x, (vLeaf.y - 0.5) * 2.0));
      gl_FragColor = vec4(c * smoothstep(1.0, 0.1, r) * vFade * uGain, 1.0);
    }
  }
`;

export { occlusionUvGLSL };
