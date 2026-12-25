import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { PALETTE, TAG_TEXT, TIMELINE } from '../config';
import {
  BOUNDS, COMPANIONS, HERO, TAG, WAIST_Y, generateBouquet, generateDrift, type RosePlacement,
} from '../geometry/bouquetGenerator';
import { generateRose, petalSurfaceGLSL } from '../geometry/roseGenerator';
import {
  bouquetVertex, createGlyphAtlas, driftVertex, glyphFragment, roseVertex, softFragment,
} from '../shaders/glyphShader';

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const span = (t: number, a: number, b: number) => clamp01((t - a) / (b - a));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const easeInOutCubic = (x: number) => (x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2);
const easeOutCubic = (x: number) => 1 - (1 - x) ** 3;
const easeInOutQuint = (x: number) => (x < 0.5 ? 16 * x ** 5 : 1 - (-2 * x + 2) ** 5 / 2);

const FOV = 26;
const HALF_TAN = Math.tan(THREE.MathUtils.degToRad(FOV / 2));
const CAMERA_PITCH = THREE.MathUtils.degToRad(8);
const MAX_TILT = THREE.MathUtils.degToRad(8);

/** The palette is authored in display space, so colours pass through as-is. */
const display = (hex: string) => {
  const c = new THREE.Color().setStyle(hex, THREE.LinearSRGBColorSpace);
  return new THREE.Vector3(c.r, c.g, c.b);
};

export interface FrameInfo { time: number; fps: number; points: number; opened: number }
export interface TextLayout { topY: number; bottomY: number }

interface Rose { group: THREE.Group; uniforms: Record<string, THREE.IUniform>; place: RosePlacement; start: number }

export class BinaryBouquetScene {
  onFrame: (info: FrameInfo) => void = () => {};
  onLayout: (layout: TextLayout) => void = () => {};

  private renderer: THREE.WebGLRenderer;
  private composer: EffectComposer;
  private bloom: UnrealBloomPass;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(FOV, 1, 0.5, 80);
  private world = new THREE.Group(); // parallax
  private bouquet = new THREE.Group(); // sway, pivoting at the waist
  private tag!: THREE.Group;
  private tagMaterial!: THREE.MeshBasicMaterial;
  private roses: Rose[] = [];
  private bouquetUniforms!: Record<string, THREE.IUniform>;
  private driftMaterials: THREE.ShaderMaterial[] = [];
  private finish: ShaderPass;
  private shared: Record<string, THREE.IUniform>;
  private aura: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;

  private time = 0;
  private frozen: number | null = null;
  private held = 0; // frames drawn since a frozen view last changed
  private last = 0;
  private raf = 0;
  private points = 0;
  private fps = 60;
  private slowFrames = 0;
  private pixelRatio: number;
  private width = 1;
  private height = 1;
  private panel = 0; // eased height of the code panel, px
  private panelTarget = 0;
  private quiet = [new THREE.Vector4(0, 9, 1, 1), new THREE.Vector4(0, 9, 1, 1)];
  private pointer = new THREE.Vector2();
  private tilt = new THREE.Vector2();
  private calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  private observer: ResizeObserver;

  constructor(private canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, powerPreference: 'high-performance' });
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    this.renderer.setClearColor(0x000000, 1);
    this.pixelRatio = Math.min(window.devicePixelRatio || 1, 2);

    const theme = {
      uShadow: { value: display(PALETTE.petalShadow) },
      uCore: { value: display(PALETTE.petalCore) },
      uMid: { value: display(PALETTE.petalMid) },
      uOuter: { value: display(PALETTE.petalOuter) },
      uRim: { value: display(PALETTE.petalRim) },
    };
    this.shared = {
      uTime: { value: 0 },
      uPixelScale: { value: 1 },
      uPulse: { value: 0 },
      uKey: { value: new THREE.Vector3(-0.42, 0.74, 0.62).normalize() },
      uAtlas: { value: createGlyphAtlas(this.renderer) },
      ...theme,
    };

    this.aura = this.buildAura();
    this.scene.add(this.aura, this.world);
    this.world.add(this.bouquet);
    this.bouquet.position.y = WAIST_Y;
    this.buildRoses();
    this.buildBouquet();
    this.buildTag();
    this.buildDrift();

    const target = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType, samples: this.pixelRatio < 1.5 ? 4 : 0,
    });
    this.composer = new EffectComposer(this.renderer, target);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.4, 0.62, 0.3);
    // Wider halos lean crimson, so white paper glows warm instead of fogging grey.
    this.bloom.bloomTintColors.forEach((c, i) => c.set(1, 0.80 - i * 0.13, 0.80 - i * 0.12));
    this.composer.addPass(this.bloom);
    this.finish = new ShaderPass(finishShader);
    this.composer.addPass(this.finish);

    const freeze = new URLSearchParams(location.search).get('t'); // ?t=6.5 holds a frame
    if (freeze !== null && Number.isFinite(Number(freeze))) this.frozen = Number(freeze);

    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(canvas.parentElement ?? canvas);
    window.addEventListener('pointermove', this.onPointer, { passive: true });
    window.addEventListener('pointerdown', this.onPointer, { passive: true });
    window.addEventListener('pointerup', this.onPointerEnd, { passive: true });
    document.addEventListener('pointerleave', this.onPointerRest);
    this.resize();
    this.raf = requestAnimationFrame(this.tick);
  }

  replay() {
    this.time = 0;
    this.frozen = null;
  }

  /** Reserve room at the bottom of the screen, so the panel never covers the flowers. */
  setPanelHeight(px: number) {
    this.panelTarget = px;
    this.held = 0;
  }

  dispose() {
    cancelAnimationFrame(this.raf);
    this.observer.disconnect();
    window.removeEventListener('pointermove', this.onPointer);
    window.removeEventListener('pointerdown', this.onPointer);
    window.removeEventListener('pointerup', this.onPointerEnd);
    document.removeEventListener('pointerleave', this.onPointerRest);
    this.scene.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      (m.material as THREE.Material | undefined)?.dispose();
    });
    (this.shared.uAtlas.value as THREE.Texture).dispose();
    this.tagMaterial.map?.dispose();
    this.composer.dispose();
    this.bloom.dispose();
    this.renderer.dispose();
  }

  // --- construction ---------------------------------------------------------

  private glyphPoints(geometry: THREE.BufferGeometry, vertexShader: string, uniforms: Record<string, THREE.IUniform>) {
    const material = new THREE.ShaderMaterial({ vertexShader, fragmentShader: glyphFragment, uniforms });
    const points = new THREE.Points(geometry, material);
    points.frustumCulled = false; // real positions only exist on the GPU
    return points;
  }

  private buildRoses() {
    const hero = generateRose({ petals: 24, spacing: 0.0495, seed: 19 });
    const small = generateRose({ petals: 18, spacing: 0.078, seed: 21 });
    const shader = roseVertex(petalSurfaceGLSL);
    [HERO, ...COMPANIONS].forEach((place, i) => {
      const geometry = i === 0 ? hero : small;
      const uniforms = {
        ...this.shared,
        uOpen: { value: i === 0 ? 1 : 0 },
        uGlow: { value: 0 },
        uSeedShift: { value: i * 1.7 },
        uShade: { value: place.shade },
      };
      const points = this.glyphPoints(geometry, shader, uniforms);
      const group = new THREE.Group();
      group.add(points);
      group.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), place.axis.clone().normalize());
      this.bouquet.add(group);
      this.points += geometry.attributes.aSeed.count;
      this.roses.push({
        group, uniforms, place,
        start: i === 0 ? -1 : TIMELINE.firstBloom + (i - 1) * TIMELINE.bloomGap,
      });
    });
  }

  private buildBouquet() {
    const [lo, mid, hi] = PALETTE.paper.map(display);
    const [silk, silkHi] = PALETTE.ribbon.map(display);
    const stemLo = display(PALETTE.stemDark), stemHi = display(PALETTE.stemLight), tip = display(PALETTE.breathTip);
    this.bouquetUniforms = {
      ...this.shared,
      uReveal: { value: 0 },
      uLo: { value: [lo, silk.clone().multiplyScalar(0.62), stemLo, stemHi] },
      uMidTone: { value: [mid, silk, stemLo.clone().lerp(stemHi, 0.55), tip] },
      uHi: { value: [hi, silkHi, stemHi.clone().multiplyScalar(1.12), tip.clone().lerp(silkHi, 0.55)] },
    };
    const geometry = generateBouquet();
    const points = this.glyphPoints(geometry, bouquetVertex, this.bouquetUniforms);
    points.position.y = -WAIST_Y;
    this.bouquet.add(points);
    this.points += geometry.attributes.aSeed?.count ?? geometry.attributes.position.count;
  }

  private buildTag() {
    const W = 1240, H = 500, pad = 26;
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const g = c.getContext('2d')!;
    const plate = (inset: number, r: number) => { g.beginPath(); g.roundRect(inset, inset, W - inset * 2, H - inset * 2, r); };
    plate(pad, 62); g.fillStyle = '#0A0A0A'; g.fill();
    g.strokeStyle = 'rgba(255,255,255,0.22)'; g.lineWidth = 34; g.stroke();
    g.strokeStyle = '#F4F1F0'; g.lineWidth = 13; plate(pad, 62); g.stroke();
    g.strokeStyle = 'rgba(214,208,210,0.42)'; g.lineWidth = 5; plate(pad + 30, 42); g.stroke();
    g.beginPath(); g.arc(142, H / 2 - 62, 26, 0, Math.PI * 2);
    g.fillStyle = '#000'; g.fill(); g.strokeStyle = '#F4F1F0'; g.lineWidth = 11; g.stroke();
    g.fillStyle = '#F3ECEE';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    let size = 128;
    const font = (s: number) => { g.font = `400 ${s}px "JetBrains Mono", "IBM Plex Mono", ui-monospace, Menlo, monospace`; };
    for (font(size); g.measureText(TAG_TEXT).width > W - 330 && size > 40; font((size -= 4)));
    g.fillText(TAG_TEXT, W / 2 + 62, H / 2 + 8);

    const map = new THREE.CanvasTexture(c);
    map.colorSpace = THREE.NoColorSpace;
    map.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    this.tagMaterial = new THREE.MeshBasicMaterial({ map, transparent: true, opacity: 0, side: THREE.DoubleSide });
    const plane = new THREE.Mesh(new THREE.PlaneGeometry(TAG.width, TAG.height), this.tagMaterial);
    // Hang from the punch-hole, not from the centre.
    plane.position.set(TAG.width / 2 - (142 / W) * TAG.width, -TAG.height * (62 / H), 0);
    plane.renderOrder = 5;
    this.tag = new THREE.Group();
    this.tag.add(plane);
    this.tag.position.copy(TAG.pivot).y -= WAIST_Y;
    this.bouquet.add(this.tag);
  }

  private buildDrift() {
    const layer = (count: number, seed: number, soft: number, field: THREE.Vector3, center: THREE.Vector3) => {
      const material = new THREE.ShaderMaterial({
        vertexShader: driftVertex,
        fragmentShader: soft ? softFragment : glyphFragment,
        uniforms: {
          ...this.shared,
          uField: { value: field }, uFieldCenter: { value: center }, uSoft: { value: soft }, uQuiet: { value: this.quiet },
        },
        ...(soft ? { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending } : {}),
      });
      const geometry = generateDrift(count, seed);
      const points = new THREE.Points(geometry, material);
      points.frustumCulled = false;
      this.driftMaterials.push(material);
      this.points += geometry.attributes.aSeed.count;
      this.scene.add(points);
    };
    layer(20, 91, 0, new THREE.Vector3(4, 5.4, 2.4), new THREE.Vector3(0, -1.2, 0.5));
    layer(14, 47, 1, new THREE.Vector3(5, 6, 1), new THREE.Vector3(0, -1.2, -3.4));
  }

  private buildAura() {
    const [r, g, b, a] = PALETTE.aura;
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
      depthTest: false, depthWrite: false,
      uniforms: {
        uColor: { value: new THREE.Vector3(r, g, b).multiplyScalar(a / 255) },
        uCenter: { value: new THREE.Vector2() }, uRadius: { value: new THREE.Vector2(1, 1) }, uGain: { value: 1 },
      },
      vertexShader: 'varying vec2 vP; void main(){ vP = position.xy; gl_Position = vec4(position.xy, 1.0, 1.0); }',
      fragmentShader: `varying vec2 vP; uniform vec3 uColor; uniform vec2 uCenter, uRadius; uniform float uGain;
        void main(){ float d = clamp(1.0 - length((vP - uCenter) / uRadius), 0.0, 1.0);
          gl_FragColor = vec4(uColor * uGain * d * d * (3.0 - 2.0 * d), 1.0); }`,
    }));
    mesh.frustumCulled = false;
    mesh.renderOrder = -10;
    return mesh;
  }

  // --- framing --------------------------------------------------------------

  private resize() {
    const box = (this.canvas.parentElement ?? this.canvas).getBoundingClientRect();
    this.width = Math.max(1, box.width);
    this.height = Math.max(1, box.height);
    this.applySize();
  }

  private applySize() {
    this.held = 0;
    const { width: w, height: h, pixelRatio: dpr } = this;
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h, false);
    this.composer.setPixelRatio(dpr);
    this.composer.setSize(w, h);
    // The glow is low-frequency: quarter resolution looks the same, costs far less.
    this.bloom.setSize((w * dpr) / 2, (h * dpr) / 2);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.shared.uPixelScale.value = (h * dpr) / (2 * HALF_TAN);
    this.finish.uniforms.uResolution.value.set(w * dpr, h * dpr);
    const halfH = 5.6, halfW = Math.max(3.2, Math.min(8.5, (halfH * w) / h));
    for (const m of this.driftMaterials) {
      m.uniforms.uField.value.x = halfW * (m.uniforms.uSoft.value ? 1.25 : 1);
      m.uniforms.uField.value.y = halfH * (m.uniforms.uSoft.value ? 1.25 : 1);
    }
    this.frame(this.now());
  }

  /** Fits bouquet and text into the space above the code panel. */
  private frame(t: number) {
    const w = this.width, h = this.height;
    const free = h - this.panel;
    const roomy = Math.min(w, free);
    const textRoom = THREE.MathUtils.clamp(roomy * 0.12, 34, 92);
    const bottomRoom = textRoom + (this.panel > 1 ? 0 : THREE.MathUtils.clamp(free * 0.05, 4, 40));
    const worldW = BOUNDS.right - BOUNDS.left, worldH = BOUNDS.top - BOUNDS.bottom;
    const px = Math.min((w * 0.985) / worldW, (free - textRoom - bottomRoom) / worldH);
    const midY = (textRoom + (free - bottomRoom)) / 2; // where the bouquet's centre lands

    const zoom = this.calm ? 1 : easeInOutCubic(span(t, TIMELINE.pullStart, TIMELINE.pullEnd));
    const heroPx = Math.max(px, Math.min((w * 0.94) / 2.3, (free * 0.84) / 2.2));
    const breathe = 1 + 0.03 * (1 - easeOutCubic(span(t, 0, 1.4)));
    const scale = Math.exp(lerp(Math.log(heroPx * breathe), Math.log(px), zoom));
    const hero = HERO.position;
    const target = new THREE.Vector3(
      0, lerp(hero.y + 0.18, (BOUNDS.top + BOUNDS.bottom) / 2, zoom), lerp(hero.z, 0, zoom));
    const screenY = lerp(free * 0.48, midY, zoom);

    const dist = h / scale / (2 * HALF_TAN);
    const up = new THREE.Vector3(0, Math.cos(CAMERA_PITCH), -Math.sin(CAMERA_PITCH));
    target.addScaledVector(up, (screenY - h / 2) / scale);
    this.camera.position.set(0, Math.sin(CAMERA_PITCH) * dist, Math.cos(CAMERA_PITCH) * dist).add(target);
    this.camera.lookAt(target);

    const auraPx = lerp(heroPx * 2.6, px * 4.4, zoom);
    const auraY = lerp(screenY, midY - px * 0.9, zoom);
    this.aura.material.uniforms.uCenter.value.set(0, 1 - (2 * auraY) / h);
    this.aura.material.uniforms.uRadius.value.set((auraPx * 2) / w, (auraPx * 2) / h);

    const em = THREE.MathUtils.clamp(Math.min(w * 0.041, h * 0.034), 12, 23); // matches .line in styles.css
    const topY = midY - (px * worldH) / 2, bottomY = midY + (px * worldH) / 2;
    const keepClear = (zone: THREE.Vector4, y: number, seen: boolean) =>
      zone.set(0, seen ? 1 - (2 * y) / h : 9, (em * 13) / (w / 2), (em * 2.1) / (h / 2));
    keepClear(this.quiet[0], topY - em * 0.95, t > TIMELINE.pullStart);
    keepClear(this.quiet[1], bottomY + em * 1.35, t > TIMELINE.pulseStart - 0.6);

    this.onLayout({ topY, bottomY });
  }

  // --- choreography ---------------------------------------------------------

  private now() {
    return this.frozen ?? this.time;
  }

  private choreograph(t: number) {
    const pulseIn = easeInOutCubic(span(t, TIMELINE.pulseStart, 11.6));
    const settle = easeInOutCubic(span(t, 13.4, TIMELINE.end));
    const beat = 0.5 + 0.5 * Math.sin((t - TIMELINE.pulseStart) * 1.9 - Math.PI / 2);
    const pulse = pulseIn * lerp(0.55 + 0.45 * beat, 0.42 + 0.2 * beat, settle);
    this.shared.uTime.value = t % 3600; // keeps GPU precision after hours of looping
    this.shared.uPulse.value = pulse;

    // Hero turns through the close-up, then rests into a slow drift.
    const entrance = 1.5 * (1 - easeOutCubic(span(t, 0, 3.4)));
    this.roses.forEach(({ group, uniforms, place, start }, i) => {
      const p = i === 0 ? 1 : span(t, start, start + TIMELINE.bloomLength);
      const appear = i === 0 ? 1 : easeOutCubic(span(p, 0, 0.42));
      const open = i === 0 ? 1 : easeInOutQuint(span(p, 0.12, 1)) * 0.35 + easeInOutCubic(span(p, 0.15, 1)) * 0.65;
      group.visible = p > 0;
      const breath = 1 + 0.008 * Math.sin(t * 1.1 + i * 1.9);
      uniforms.uOpen.value = open * (0.985 + 0.015 * Math.sin(t * 0.8 + i * 2.3));
      uniforms.uGlow.value = i === 0 ? 0 : (1 - open) * 0.9;
      group.scale.setScalar(Math.max(1e-4, place.scale * lerp(0.3, 1, open) * appear * breath));
      const rise = lerp(0.86, 1, easeOutCubic(p));
      group.position.set(place.position.x * rise, place.position.y * rise - WAIST_Y * rise, place.position.z);
      group.children[0].rotation.y = place.spin
        + (i === 0 ? entrance - t * 0.035 : (1 - open) * -1.1) + 0.02 * Math.sin(t * 0.6 + i);
    });

    const reveal = easeInOutCubic(span(t, TIMELINE.pullStart, TIMELINE.pullEnd + 0.15));
    this.bouquetUniforms.uReveal.value = reveal;
    const tagIn = easeOutCubic(span(t, 1.9, 2.6));
    this.tagMaterial.opacity = tagIn;
    this.tag.visible = tagIn > 0;
    this.tag.rotation.z = TAG.angle + 0.035 * Math.sin(t * 1.25 + 0.6) + (1 - tagIn) * 0.5;

    const sway = reveal * (this.calm ? 0.3 : 1);
    this.bouquet.rotation.z = sway * (0.020 * Math.sin(t * 0.72) + 0.006 * Math.sin(t * 1.31));
    this.bouquet.rotation.x = sway * 0.010 * Math.sin(t * 0.53 + 1);
    this.bouquet.rotation.y = sway * 0.045 * Math.sin(t * 0.41);
    this.world.rotation.set(this.tilt.y * MAX_TILT, this.tilt.x * MAX_TILT, 0);

    const close = 1 - span(t, TIMELINE.pullStart, TIMELINE.pullEnd);
    this.bloom.strength = 0.31 + 0.13 * close + 0.23 * pulse;
    this.aura.material.uniforms.uGain.value = 0.85 + 0.15 * close + 0.45 * pulse;
  }

  private tick = (ms: number) => {
    this.raf = requestAnimationFrame(this.tick);
    const raw = this.last ? (ms - this.last) / 1000 : 1 / 60;
    this.last = ms;
    const dt = Math.min(raw, 0.1); // a hidden tab pauses instead of skipping ahead
    if (this.frozen === null) this.time += dt;
    if (raw < 0.5) {
      this.fps = lerp(this.fps, 1 / Math.max(raw, 1e-3), 0.05);
      this.adapt(raw);
    }

    if (this.frozen !== null && this.held++ > 3) return; // a held frame needs no redraw

    const follow = 1 - Math.exp(-dt * 4.5);
    this.tilt.lerp(this.pointer, this.calm ? 0 : follow);
    const gap = this.panelTarget - this.panel;
    this.panel = Math.abs(gap) < 0.5 || this.frozen !== null ? this.panelTarget : this.panel + gap * (1 - Math.exp(-dt * 8));

    const t = this.now();
    this.choreograph(t);
    this.frame(t);
    this.finish.uniforms.uSeed.value = (ms % 1000) / 1000;
    this.composer.render();
    this.onFrame({
      time: t, fps: this.fps, points: this.points,
      opened: this.roses.filter((r) => r.uniforms.uOpen.value > 0.9).length,
    });
  };

  /** Steps resolution down on slow GPUs, so motion stays smooth. */
  private adapt(raw: number) {
    this.slowFrames = Math.max(0, this.slowFrames + (raw > 1 / 48 ? 1 : -0.5));
    if (this.slowFrames > 40 && this.pixelRatio > 1 && this.frozen === null) {
      this.pixelRatio = Math.max(1, this.pixelRatio - 0.25);
      this.slowFrames = 0;
      this.applySize();
    }
  }

  private onPointer = (e: PointerEvent) => {
    this.pointer.set(
      THREE.MathUtils.clamp((e.clientX / this.width) * 2 - 1, -1, 1),
      THREE.MathUtils.clamp((e.clientY / this.height) * 2 - 1, -1, 1));
  };
  private onPointerEnd = (e: PointerEvent) => { if (e.pointerType !== 'mouse') this.onPointerRest(); };
  private onPointerRest = () => { this.pointer.set(0, 0); };
}

const finishShader = {
  uniforms: {
    tDiffuse: { value: null }, uResolution: { value: new THREE.Vector2(1, 1) }, uSeed: { value: 0 },
  },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
  fragmentShader: `
    varying vec2 vUv; uniform sampler2D tDiffuse; uniform vec2 uResolution; uniform float uSeed;
    float n(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233)) + uSeed * 43.0) * 43758.5453); }
    void main(){
      vec3 c = texture2D(tDiffuse, vUv).rgb;
      // Roll highlights off softly so the glow never clips to flat white.
      c = mix(c, 1.0 - exp(-(c - 0.7) / 0.42) * 0.3, step(0.7, c));
      // Dither away banding in the dark aura, leaving pure black untouched.
      float d = (n(gl_FragCoord.xy) + n(gl_FragCoord.xy + 17.0) - 1.0) / 255.0;
      c += d * smoothstep(0.0, 0.012, max(c.r, max(c.g, c.b)));
      gl_FragColor = vec4(c, 1.0);
    }`,
};

