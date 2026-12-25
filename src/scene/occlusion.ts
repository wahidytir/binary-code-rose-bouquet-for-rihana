import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { GOLDEN_ANGLE, OCCLUSION_ATLAS, occlusionQuads, smooth } from '../geometry/roseGenerator';
import {
  bakeFragment, bakeResolveFragment, bakeVertex, depthFragment, roseDepthVertex,
} from '../shaders/surfaceShader';

/** Maps clip space to texture space. */
export const TO_UV = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);

/** A depth map the GPU can compare against and filter in one fetch. */
export function shadowTarget(size: number) {
  const depthTexture = new THREE.DepthTexture(size, size);
  depthTexture.compareFunction = THREE.LessEqualCompare;
  depthTexture.minFilter = depthTexture.magFilter = THREE.LinearFilter;
  return new THREE.WebGLRenderTarget(size, size, { depthTexture, format: THREE.RedFormat });
}

/**
 * Lights an open rose from many directions, once, while the page loads, and
 * stores how much of that light reaches every point of every petal. This is
 * what makes the folds near the heart sink into velvet shadow.
 */
export function bakeOcclusion(
  renderer: THREE.WebGLRenderer, surface: THREE.BufferGeometry, petals: number, out: THREE.WebGLRenderTarget,
) {
  const DIRECTIONS = 72;
  const depth = shadowTarget(256);
  const sum = new THREE.WebGLRenderTarget(out.width, out.height, { type: THREE.HalfFloatType, depthBuffer: false });
  const camera = new THREE.OrthographicCamera(-1.4, 1.4, 1.4, -1.4, 0.1, 5.9);
  const center = new THREE.Vector3(0, 0.4, 0);

  const rose = new THREE.Mesh(surface, new THREE.ShaderMaterial({
    vertexShader: roseDepthVertex, fragmentShader: depthFragment, side: THREE.DoubleSide, colorWrite: false,
    uniforms: { uOpen: { value: 1 }, uSeedShift: { value: 0 } },
  }));
  const uniforms = {
    uDepth: { value: depth.depthTexture },
    uLight: { value: new THREE.Matrix4() },
    uDirection: { value: new THREE.Vector3() },
    uWeight: { value: 1 },
  };
  const tiles = new THREE.Mesh(occlusionQuads(surface, petals), new THREE.ShaderMaterial({
    vertexShader: bakeVertex, fragmentShader: bakeFragment, uniforms, side: THREE.DoubleSide,
    transparent: true, depthTest: false, depthWrite: false,
    blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
  }));
  rose.frustumCulled = tiles.frustumCulled = false;

  const autoClear = renderer.autoClear;
  renderer.autoClear = false;
  renderer.setRenderTarget(sum);
  renderer.setClearAlpha(0);
  renderer.clear();
  renderer.setClearAlpha(1);
  for (let i = 0; i < DIRECTIONS; i++) {
    // An even spiral over the sky, with a little light from below.
    const y = 1 - ((i + 0.5) / DIRECTIONS) * 1.3, r = Math.sqrt(1 - y * y), a = i * GOLDEN_ANGLE;
    uniforms.uDirection.value.set(Math.cos(a) * r, y, Math.sin(a) * r);
    uniforms.uWeight.value = 0.15 + 0.85 * smooth(-0.3, 0.7, y);
    camera.position.copy(center).addScaledVector(uniforms.uDirection.value, 3);
    camera.lookAt(center);
    camera.updateMatrixWorld();
    uniforms.uLight.value.copy(TO_UV).multiply(camera.projectionMatrix).multiply(camera.matrixWorldInverse);
    renderer.setRenderTarget(depth);
    renderer.clear();
    renderer.render(rose, camera);
    renderer.setRenderTarget(sum);
    renderer.render(tiles, camera);
  }

  const resolve = new FullScreenQuad(new THREE.ShaderMaterial({
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: bakeResolveFragment, uniforms: { uSum: { value: sum.texture } }, depthTest: false, depthWrite: false,
  }));
  renderer.setRenderTarget(out);
  resolve.render(renderer);
  renderer.setRenderTarget(null);
  renderer.autoClear = autoClear;

  depth.depthTexture!.dispose();
  for (const thing of [depth, sum, rose.material, tiles.material, tiles.geometry, resolve.material, resolve]) {
    (thing as { dispose(): void }).dispose();
  }
}

export const occlusionTarget = () => new THREE.WebGLRenderTarget(
  OCCLUSION_ATLAS.cols * OCCLUSION_ATLAS.tile, OCCLUSION_ATLAS.rows * OCCLUSION_ATLAS.tile, { depthBuffer: false });
