import { occlusionUvGLSL } from '../geometry/roseGenerator';

/**
 * One lighting model, shared by the smooth surfaces and by the characters laid
 * into them, so a digit is always lit exactly like the petal it sits on.
 * Colours are authored in display space, so palette hexes appear as written.
 */
export const lightGLSL = /* glsl */ `
  uniform float uTime;
  uniform float uPulse;        // romantic swell, 0..1
  uniform vec3  uKey;          // towards the key light, view space
  uniform vec4  uLantern;      // the visitor's own light: view position, strength
  uniform vec4  uBeat;         // heartbeat wave: centre in view space, radius
  uniform float uBeatGain;
  uniform highp sampler2DShadow uShadowMap;
  uniform mat4  uShadowMatrix; // view space to shadow map
  uniform float uShadowTexel;

  float hash(float n) { return fract(sin(n * 127.1) * 43758.5453); }

  // How much of the key light reaches a point. 'spin' turns the soft sample disc.
  float keyVisibility(vec3 viewPos, vec3 litSide, float spin) {
    vec3 p = (uShadowMatrix * vec4(viewPos + litSide * 0.024, 1.0)).xyz;
    float sum = 0.0;
    for (int i = 0; i < 6; i++) {
      float f = float(i);
      float r = sqrt((f + 0.5) / 6.0) * 3.4 * uShadowTexel;
      float a = f * 2.399963 + spin;
      sum += textureLod(uShadowMap, vec3(p.xy + r * vec2(cos(a), sin(a)), p.z - 0.0015), 0.0);
    }
    return sum / 6.0;
  }

  float lantern(vec3 p, vec3 n) {
    vec3 d = uLantern.xyz - p;
    float q = dot(d, d);
    return uLantern.w * (0.3 + 0.7 * max(dot(n, d) / sqrt(q), 0.0)) / (1.0 + q * 1.3);
  }

  // Two rings, one behind the other: lub-dub.
  float heartbeat(vec3 p) {
    float x = (distance(p, uBeat.xyz) - uBeat.w) / 0.5, y = x + 2.1;
    return uBeatGain * (exp(-x * x) + 0.65 * exp(-y * y));
  }
`;

export const petalShadeGLSL = /* glsl */ `
  uniform vec3 uShadow, uCore, uMid, uOuter, uRim, uGreen;
  uniform sampler2D uOcclusion; // r: inside of the petal, g: outside
  uniform float uOpen;          // 0 tight bud .. 1 full bloom
  uniform float uGlow;          // ember glow while budding
  uniform float uShade;         // roses deeper in the dome sit in shadow

  ${occlusionUvGLSL}

  struct Velvet { vec3 color; float light; float sheen; };

  // Velvet: nearly black where folds close, saturated across the face, bright
  // where light grazes it, and glowing where light passes through from behind.
  Velvet shadePetal(vec3 outward, vec3 p, vec2 occlusion, float layer, float v, float mood, float sepal, float spin) {
    vec3 V = normalize(-p);
    float outside = step(0.0, dot(outward, V));
    vec3 n = outward * (outside * 2.0 - 1.0);
    float open = mix(occlusion.x, occlusion.y, outside);
    open = mix(0.55 + 0.45 * v, open, smoothstep(0.1, 0.8, uOpen)); // the bake is of a full bloom

    float facing = dot(n, uKey);
    float lit = keyVisibility(p, n * sign(facing), spin);
    float key = max(facing, 0.0) * lit;
    float through = max(-facing, 0.0) * lit;
    float sky = open * open * (0.50 + 0.36 * n.y);

    float tone = smoothstep(0.15, 0.95, layer) * smoothstep(0.35, 1.0, v);
    vec3 albedo = mix(uCore, uMid, tone * 0.62) * (0.94 + 0.12 * mood);

    // The heart is lit from within, so it smoulders instead of going black.
    float ember = (1.0 - smoothstep(0.06, 0.52, layer)) * smoothstep(0.45, 1.0, v) * uOpen;

    Velvet s;
    s.light = (sky * 0.62 + key * 0.86 + ember * 0.46 * (0.4 + 0.6 * open)
      + lantern(p, n)) * (1.0 + 0.55 * heartbeat(p)) * uShade;
    s.sheen = pow(1.0 - clamp(dot(n, V), 0.0, 1.0), 2.6) * open * (0.35 + 0.65 * lit) * uShade;

    vec3 c = mix(uShadow * 0.24, uShadow * 1.10, smoothstep(0.0, 0.24, s.light));
    c = mix(c, albedo, smoothstep(0.10, 0.86, s.light));
    c = mix(c, uOuter, smoothstep(0.85, 1.6, s.light) * 0.40);
    c += uCore * through * 0.60 * uShade;
    c += mix(uMid, uOuter, 0.25) * s.sheen * 0.34;
    c = mix(c, uGreen * (0.12 + 1.15 * s.light + 0.3 * s.sheen), sepal);
    s.color = c * (1.0 + 0.16 * uPulse) * (1.0 + uGlow * 0.55 * (1.0 - sepal)); // green stays green
    return s;
  }
`;
