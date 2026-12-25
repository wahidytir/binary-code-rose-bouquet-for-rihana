import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

const LEVELS = 6;

/**
 * Scene to screen: an anti-aliased HDR image, a soft glow gathered through a
 * pyramid of ever smaller copies, and one finishing pass that adds it back.
 */
export class Pipeline {
  glow = 0.2;
  fade = 1; // 0 black .. 1 fully visible

  private image: THREE.WebGLRenderTarget;
  private levels: THREE.WebGLRenderTarget[];
  private quad = new FullScreenQuad();
  private down = pass(downsample, { tMap: null, uTexel: new THREE.Vector2(), uFirst: 1 });
  private up = pass(upsample, { tMap: null, uTexel: new THREE.Vector2(), uTint: new THREE.Vector3() }, {
    blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, transparent: true,
  });
  private finish = pass(finishing, { tMap: null, tGlow: null, uGlow: 0, uFade: 1, uSeed: 0 });

  constructor(private renderer: THREE.WebGLRenderer, samples: number) {
    this.image = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples, resolveDepthBuffer: false });
    this.levels = Array.from({ length: LEVELS }, () =>
      new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false }));
    this.finish.uniforms.tMap.value = this.image.texture;
    this.finish.uniforms.tGlow.value = this.levels[0].texture;
  }

  /** Size in device pixels. */
  setSize(w: number, h: number) {
    this.image.setSize(w, h);
    this.levels.forEach((l, i) => l.setSize(Math.max(1, w >> (i + 1)), Math.max(1, h >> (i + 1))));
  }

  render(scene: THREE.Scene, camera: THREE.Camera) {
    const { renderer, levels, down, up, finish } = this;
    renderer.setRenderTarget(this.image);
    renderer.render(scene, camera);

    let from = this.image;
    levels.forEach((to, i) => {
      down.uniforms.uFirst.value = i === 0 ? 1 : 0;
      this.draw(down, from, to);
      from = to;
    });
    renderer.autoClear = false; // each level adds to the sharper one above it
    for (let i = LEVELS - 1; i > 0; i--) {
      // Light turns from white to crimson the further it spreads.
      up.uniforms.uTint.value.set(0.92, 1.02 - i * 0.13, 1.0 - i * 0.12);
      this.draw(up, levels[i], levels[i - 1]);
    }
    renderer.autoClear = true;

    finish.uniforms.uGlow.value = this.glow;
    finish.uniforms.uFade.value = this.fade;
    finish.uniforms.uSeed.value = Math.random();
    renderer.setRenderTarget(null);
    this.quad.material = finish;
    this.quad.render(renderer);
  }

  dispose() {
    this.image.dispose();
    this.levels.forEach((l) => l.dispose());
    [this.down, this.up, this.finish, this.quad].forEach((x) => x.dispose());
  }

  private draw(material: THREE.ShaderMaterial, from: THREE.WebGLRenderTarget, to: THREE.WebGLRenderTarget) {
    material.uniforms.tMap.value = from.texture;
    material.uniforms.uTexel.value.set(1 / from.width, 1 / from.height);
    this.renderer.setRenderTarget(to);
    this.quad.material = material;
    this.quad.render(this.renderer);
  }
}

function pass(fragmentShader: string, values: Record<string, unknown>, extra: THREE.ShaderMaterialParameters = {}) {
  return new THREE.ShaderMaterial({
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: `varying vec2 vUv; uniform sampler2D tMap; ${fragmentShader}`,
    uniforms: Object.fromEntries(Object.entries(values).map(([k, value]) => [k, { value }])),
    depthTest: false, depthWrite: false, ...extra,
  });
}

const downsample = /* glsl */ `
  uniform vec2 uTexel;
  uniform float uFirst;
  vec3 at(float x, float y) { return texture2D(tMap, vUv + vec2(x, y) * uTexel).rgb; }
  void main() {
    vec3 c = at(0.0, 0.0) * 0.125
      + (at(-1.0, -1.0) + at(1.0, -1.0) + at(-1.0, 1.0) + at(1.0, 1.0)) * 0.125
      + (at(-2.0, 0.0) + at(2.0, 0.0) + at(0.0, -2.0) + at(0.0, 2.0)) * 0.0625
      + (at(-2.0, -2.0) + at(2.0, -2.0) + at(-2.0, 2.0) + at(2.0, 2.0)) * 0.03125;
    // Only what is already bright gives off light.
    if (uFirst > 0.5) c = min(c, 2.0) * smoothstep(0.10, 0.75, max(c.r, max(c.g, c.b)));
    gl_FragColor = vec4(c, 1.0);
  }
`;

const upsample = /* glsl */ `
  uniform vec2 uTexel;
  uniform vec3 uTint;
  vec3 at(float x, float y) { return texture2D(tMap, vUv + vec2(x, y) * uTexel).rgb; }
  void main() {
    vec3 c = at(0.0, 0.0) * 4.0
      + (at(-1.0, 0.0) + at(1.0, 0.0) + at(0.0, -1.0) + at(0.0, 1.0)) * 2.0
      + at(-1.0, -1.0) + at(1.0, -1.0) + at(-1.0, 1.0) + at(1.0, 1.0);
    gl_FragColor = vec4(c / 16.0 * uTint, 1.0);
  }
`;

const finishing = /* glsl */ `
  uniform sampler2D tGlow;
  uniform float uGlow, uFade, uSeed;
  float noise(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233)) + uSeed * 43.0) * 43758.5453); }
  void main() {
    vec3 c = texture2D(tMap, vUv).rgb + texture2D(tGlow, vUv).rgb * uGlow;
    // Roll highlights off by brightness, not per channel, so reds stay red.
    float peak = max(c.r, max(c.g, c.b));
    float soft = peak > 0.7 ? 1.0 - exp(-(peak - 0.7) / 0.42) * 0.3 : peak;
    vec3 hot = mix(c, 1.0 - exp(-(c - 0.7) / 0.42) * 0.3, step(0.7, c));
    c = mix(c * soft / max(peak, 1e-4), hot, 0.25) * uFade;
    // Dither away banding in the dark aura, leaving pure black untouched.
    float d = (noise(gl_FragCoord.xy) + noise(gl_FragCoord.xy + 17.0) - 1.0) / 255.0;
    c += d * smoothstep(0.0, 0.012, max(c.r, max(c.g, c.b)));
    gl_FragColor = vec4(c, 1.0);
  }
`;
