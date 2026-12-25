import * as THREE from 'three';
import { PALETTE, TAG_TEXT, TIMELINE } from '../config';
import {
  BOUNDS, COMPANIONS, HERO, TAG, WAIST_Y, generateBouquet, generateDrift, generateSparks, type RosePlacement,
} from '../geometry/bouquetGenerator';
import { generateRose, mix, smooth, type RoseGeometry } from '../geometry/roseGenerator';
import {
  bouquetGlyphVertex, createGlyphAtlas, driftGlyphVertex, glyphFragment, roseGlyphVertex, sparkVertex,
} from '../shaders/glyphShader';
import {
  bouquetDepthFragment, bouquetDepthVertex, bouquetSurfaceFragment, bouquetSurfaceVertex, depthFragment, driftSurfaceFragment,
  driftSurfaceVertex, roseDepthVertex, roseSurfaceFragment, roseSurfaceVertex,
} from '../shaders/surfaceShader';
import { TO_UV, bakeOcclusion, occlusionTarget, shadowTarget } from './occlusion';
import { Pipeline } from './Pipeline';

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const span = (t: number, a: number, b: number) => clamp01((t - a) / (b - a));
const easeInOutCubic = (x: number) => (x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2);
const easeOutCubic = (x: number) => 1 - (1 - x) ** 3;

const FOV = 26;
const HALF_TAN = Math.tan(THREE.MathUtils.degToRad(FOV / 2));
const CAMERA_PITCH = THREE.MathUtils.degToRad(8);
const MAX_TILT = THREE.MathUtils.degToRad(8);
const KEY_LIGHT = new THREE.Vector3(-0.56, 0.72, 0.5).normalize();
const SHADOW_SIZE = 1024;
const CONTROLS_WIDTH = 170; // px kept free for the buttons, bottom right
const SHADOW_LAYER = 1;

/** The palette is authored in display space, so colours pass through as-is. */
const display = (hex: string) => {
  const c = new THREE.Color().setStyle(hex, THREE.LinearSRGBColorSpace);
  return new THREE.Vector3(c.r, c.g, c.b);
};

type Uniforms = Record<string, THREE.IUniform>;
export interface FrameInfo { time: number; fade: number; fps: number; points: number; opened: number }
export interface TextLayout { topY: number; bottomY: number }

interface Rose { group: THREE.Group; body: THREE.Group; uniforms: Uniforms; place: RosePlacement; start: number }

export class BinaryBouquetScene {
  onFrame: (info: FrameInfo) => void = () => {};
  onLayout: (layout: TextLayout) => void = () => {};
  onReady: () => void = () => {};
  onTap: (across: number) => void = () => {}; // 0 left .. 1 right

  private renderer: THREE.WebGLRenderer;
  private pipeline: Pipeline;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(FOV, 1, 0.5, 80);
  private sun = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 20);
  private shadows = shadowTarget(SHADOW_SIZE);
  private world = new THREE.Group(); // parallax
  private bouquet = new THREE.Group(); // sway, pivoting at the waist
  private aura: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private roses: Rose[] = [];
  private baked: { rose: RoseGeometry; petals: number; map: THREE.WebGLRenderTarget }[] = [];
  private tag!: THREE.Group;
  private tagMaterial!: THREE.MeshBasicMaterial;
  private bouquetUniforms!: Uniforms;
  private driftFields: { field: THREE.Vector3; spread: number }[] = [];
  private shared: Uniforms;

  private time = 0;
  private frozen: number | null = null;
  private held = 0; // frames drawn since a frozen view last changed
  private last = 0;
  private raf = 0;
  private points = 0;
  private fps = 60;
  private pixelRatio: number;
  private pace = { frames: 0, seconds: 0, before: 0, settled: false };
  private leaving = 0; // seconds left of the fade before a replay
  private disposed = false;
  private width = 1;
  private height = 1;
  private panel = 0; // eased height of the code panel, px
  private panelTarget = 0;
  private zoom = 0; // 0 close-up .. 1 whole bouquet
  private quiet = [new THREE.Vector4(0, 9, 1, 1), new THREE.Vector4(0, 9, 1, 1)];
  private pointer = new THREE.Vector2();
  private tilt = new THREE.Vector2();
  private lantern = { at: new THREE.Vector2(), light: 0, until: 0 }; // follows the pointer
  private ripples: THREE.Vector4[] = [0, 1, 2].map(() => new THREE.Vector4(0, 0, 99, 0)); // px from centre, age, strength
  private lastRipple = new THREE.Vector2();
  private level: THREE.Vector2 | null = null; // how the phone is usually held
  private calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  private observer: ResizeObserver;

  constructor(private canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, powerPreference: 'high-performance' });
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    this.renderer.setClearColor(0x000000, 1);
    this.pixelRatio = Math.min(window.devicePixelRatio || 1, 2);

    this.shared = {
      uShadow: { value: display(PALETTE.petalShadow) },
      uCore: { value: display(PALETTE.petalCore) },
      uMid: { value: display(PALETTE.petalMid) },
      uOuter: { value: display(PALETTE.petalOuter) },
      uRim: { value: display(PALETTE.petalRim) },
      uGreen: { value: display(PALETTE.stemLight) },
      uAtlas: { value: createGlyphAtlas(this.renderer) },
      uTime: { value: 0 },
      uPulse: { value: 0 },
      uPixelScale: { value: 1 },
      uUnit: { value: 1 },
      uTouch: { value: this.ripples },
      uKey: { value: new THREE.Vector3() },
      uLantern: { value: new THREE.Vector4(0, 0, 0, 0) },
      uBeat: { value: new THREE.Vector4() },
      uBeatGain: { value: 0 },
      uShadowMap: { value: this.shadows.depthTexture },
      uShadowMatrix: { value: new THREE.Matrix4() },
      uShadowTexel: { value: 1 / SHADOW_SIZE },
      uFlow: { value: new Array(9).fill(-9) },
      uBurst: { value: new Array(9).fill(-1) },
      uCenters: {
        value: [HERO, ...COMPANIONS].map((r) => r.position.clone().addScaledVector(r.axis, 0.2 * r.scale)),
      },
      uRoseAt: { value: [HERO, ...COMPANIONS].map(({ position: p }) => new THREE.Vector4(p.x, p.y, p.z, 1e-4)) },
      uRoseUp: {
        value: [HERO, ...COMPANIONS].map((r) => {
          const a = r.axis.clone().normalize();
          return new THREE.Vector4(a.x, a.y, a.z, 0);
        }),
      },
      uQuiet: { value: this.quiet },
      uTagAt: { value: new THREE.Vector3() },
    };

    this.aura = this.buildAura();
    this.scene.add(this.aura, this.world);
    this.world.add(this.bouquet);
    this.bouquet.position.y = WAIST_Y;
    this.sun.layers.set(SHADOW_LAYER);
    this.buildRoses();
    this.buildBouquet();
    this.buildTag();
    this.buildDrift();

    this.pipeline = new Pipeline(this.renderer, this.pixelRatio < 1.5 ? 4 : 2);

    // ?t=6.5 holds a single moment, ?from=12 plays on from one.
    const at = (key: string) => {
      const value = new URLSearchParams(location.search).get(key);
      return value === null || !Number.isFinite(Number(value)) ? null : Number(value);
    };
    this.frozen = at('t');
    this.time = at('from') ?? 0;

    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(canvas.parentElement ?? canvas);
    window.addEventListener('pointermove', this.onPointer, { passive: true });
    window.addEventListener('pointerup', this.onPointerEnd, { passive: true });
    window.addEventListener('pointercancel', this.onPointerEnd, { passive: true });
    document.addEventListener('pointerleave', this.onPointerRest);
    canvas.addEventListener('pointerdown', this.onTouch, { passive: true });
    canvas.addEventListener('webglcontextrestored', this.bake);
    // Phones that share their orientation without asking get parallax by hand.
    if ('DeviceOrientationEvent' in window && !('requestPermission' in DeviceOrientationEvent)) {
      window.addEventListener('deviceorientation', this.onOrientation, { passive: true });
    }
    this.bake();
    this.resize();
  }

  /** Compiles and warms everything first, so the opening seconds never stutter. */
  async start() {
    if (this.renderer.extensions.has('KHR_parallel_shader_compile')) {
      const patience = new Promise((resolve) => setTimeout(resolve, 4000)); // some drivers never report back
      await Promise.race([this.renderer.compileAsync(this.scene, this.camera).catch(() => undefined), patience]);
    }
    if (this.disposed) return;
    this.draw(this.now());
    this.onReady();
    this.raf = requestAnimationFrame(this.tick);
  }

  replay() {
    if (this.frozen !== null) this.time = this.frozen;
    this.frozen = null;
    this.leaving = 0.35;
  }

  /** Reserve room at the bottom of the screen, so the panel never covers the flowers. */
  setPanelHeight(px: number) {
    this.panelTarget = px;
    this.held = 0;
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.observer.disconnect();
    window.removeEventListener('pointermove', this.onPointer);
    window.removeEventListener('pointerup', this.onPointerEnd);
    window.removeEventListener('pointercancel', this.onPointerEnd);
    window.removeEventListener('deviceorientation', this.onOrientation);
    document.removeEventListener('pointerleave', this.onPointerRest);
    this.canvas.removeEventListener('pointerdown', this.onTouch);
    this.canvas.removeEventListener('webglcontextrestored', this.bake);
    this.scene.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      (m.material as THREE.Material | undefined)?.dispose();
    });
    (this.shared.uAtlas.value as THREE.Texture).dispose();
    this.tagMaterial.map?.dispose();
    this.baked.forEach((b) => b.map.dispose());
    this.shadows.depthTexture?.dispose();
    this.shadows.dispose();
    this.pipeline.dispose();
    this.renderer.dispose();
  }

  // --- construction ---------------------------------------------------------

  /** Characters blend over the surface they lie on, and are hidden with it. */
  private addGlyphs(parent: THREE.Object3D, geometry: THREE.BufferGeometry, vertexShader: string, uniforms: Uniforms) {
    const material = new THREE.ShaderMaterial({
      vertexShader, fragmentShader: glyphFragment, uniforms, transparent: true, premultipliedAlpha: true, depthWrite: false,
    });
    const points = new THREE.Points(geometry, material);
    points.frustumCulled = false; // real positions only exist on the GPU
    points.renderOrder = 2;
    parent.add(points);
    return points;
  }

  private addSurface(
    parent: THREE.Object3D, geometry: THREE.BufferGeometry, vertexShader: string, fragmentShader: string, uniforms: Uniforms,
    depthVertex?: string, depthPixels = depthFragment,
  ) {
    const add = (material: THREE.ShaderMaterial, layer: number) => {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.frustumCulled = false;
      mesh.layers.set(layer);
      parent.add(mesh);
      return mesh;
    };
    if (depthVertex) {
      add(new THREE.ShaderMaterial({
        vertexShader: depthVertex, fragmentShader: depthPixels, uniforms, side: THREE.DoubleSide, colorWrite: false,
      }), SHADOW_LAYER);
    }
    return add(new THREE.ShaderMaterial({ vertexShader, fragmentShader, uniforms, side: THREE.DoubleSide }), 0);
  }

  private buildRoses() {
    const make = (petals: number, sepals: number, spacing: number, seed: number, mesh: [number, number]) => {
      const entry = { rose: generateRose({ petals, sepals, spacing, seed, mesh }), petals: petals + sepals, map: occlusionTarget() };
      this.baked.push(entry);
      return entry;
    };
    const hero = make(24, 0, 0.043, 19, [20, 16]);
    const small = make(18, 5, 0.074, 21, [14, 12]);
    [HERO, ...COMPANIONS].forEach((place, i) => {
      const { rose, map } = i === 0 ? hero : small;
      const uniforms = {
        ...this.shared,
        uOcclusion: { value: map.texture },
        uOpen: { value: i === 0 ? 1 : 0 },
        uGlow: { value: 0 },
        uSeedShift: { value: i * 1.7 },
        uShade: { value: place.shade },
      };
      const group = new THREE.Group(), body = new THREE.Group();
      this.addSurface(body, rose.surface, roseSurfaceVertex, roseSurfaceFragment, uniforms, roseDepthVertex);
      this.addGlyphs(body, rose.glyphs, roseGlyphVertex, uniforms);
      group.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), place.axis.clone().normalize());
      group.add(body);
      this.bouquet.add(group);
      this.points += rose.count;
      this.roses.push({
        group, body, uniforms, place,
        start: i === 0 ? -1 : TIMELINE.firstBloom + (i - 1) * TIMELINE.bloomGap,
      });
    });
  }

  private bake = () => {
    for (const { rose, petals, map } of this.baked) bakeOcclusion(this.renderer, rose.surface, petals, map);
  };

  private buildBouquet() {
    const [lo, mid, hi] = PALETTE.paper.map(display);
    const [silk, silkHi] = PALETTE.ribbon.map(display);
    const green = display(PALETTE.stemDark), greenHi = display(PALETTE.stemLight), tip = display(PALETTE.breathTip);
    // One ramp per material: paper, silk, stem, baby's breath, leaf.
    this.bouquetUniforms = {
      ...this.shared,
      uReveal: { value: 0 },
      uLo: { value: [lo, silk.clone().multiplyScalar(0.62), green, greenHi, green] },
      uMidTone: { value: [mid, silk, green.clone().lerp(greenHi, 0.55), tip, green.clone().lerp(greenHi, 0.6)] },
      uHi: { value: [hi, silkHi, greenHi.clone().multiplyScalar(1.1), tip.clone().lerp(silkHi, 0.55), greenHi.clone().lerp(tip, 0.45)] },
    };
    const { surface, glyphs, count } = generateBouquet();
    const holder = new THREE.Group();
    holder.position.y = -WAIST_Y;
    this.addSurface(
      holder, surface, bouquetSurfaceVertex, bouquetSurfaceFragment, this.bouquetUniforms, bouquetDepthVertex, bouquetDepthFragment);
    this.addGlyphs(holder, glyphs, bouquetGlyphVertex, this.bouquetUniforms);
    const sparks = generateSparks(40);
    this.addGlyphs(holder, sparks.glyphs, sparkVertex, this.shared).renderOrder = 4;
    this.bouquet.add(holder);
    this.points += count + sparks.count;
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
    // soft: 0 in focus and made of characters, 1 blurred by its distance from the lens
    const layer = (
      count: number, seed: number, size: number, soft: number, gain: number, depth: number, center: THREE.Vector3, spread: number,
    ) => {
      const field = new THREE.Vector3(4, 5.4, depth);
      const uniforms = {
        ...this.shared, uField: { value: field }, uFieldCenter: { value: center }, uSoft: { value: soft }, uGain: { value: gain },
      };
      const { surface, glyphs, count: chars } = generateDrift(count, seed, size);
      const body = this.addSurface(this.scene, surface, driftSurfaceVertex, driftSurfaceFragment, uniforms);
      if (soft) {
        Object.assign(body.material as THREE.ShaderMaterial, {
          transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
        });
        glyphs.dispose();
      } else {
        this.addGlyphs(this.scene, glyphs, driftGlyphVertex, uniforms);
        this.points += chars;
      }
      this.driftFields.push({ field, spread });
    };
    layer(20, 91, 1, 0, 1, 2.4, new THREE.Vector3(0, -1.2, 0.5), 1);
    layer(9, 47, 1.5, 1, 0.30, 1, new THREE.Vector3(0, -1.2, -3.4), 1.25);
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
    this.pipeline.setSize(Math.floor(w * dpr), Math.floor(h * dpr));
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.shared.uPixelScale.value = (h * dpr) / (2 * HALF_TAN);
    const halfH = 5.6, halfW = Math.max(3.2, Math.min(8.5, (halfH * w) / h));
    for (const { field, spread } of this.driftFields) {
      field.x = halfW * spread;
      field.y = halfH * spread;
    }
    this.frame(this.now());
  }

  /** Fits bouquet and text into the space above the code panel. */
  private frame(t: number) {
    const w = this.width, h = this.height;
    const free = h - this.panel;
    const roomy = Math.min(w, free);
    const em = THREE.MathUtils.clamp(Math.min(w * 0.041, h * 0.034), 12, 23); // matches .line in styles.css
    const textRoom = THREE.MathUtils.clamp(roomy * 0.12, 34, 92);
    // In squarish windows the closing line would run into the buttons, so lift it above them.
    const crowded = w / 2 < em * 8 + CONTROLS_WIDTH;
    const bottomRoom = textRoom + (this.panel > 1 ? 0 : THREE.MathUtils.clamp(free * 0.05, crowded ? 48 : 4, 48));
    const worldW = BOUNDS.right - BOUNDS.left, worldH = BOUNDS.top - BOUNDS.bottom;
    const px = Math.min((w * 0.985) / worldW, (free - textRoom - bottomRoom) / worldH);
    const midY = (textRoom + (free - bottomRoom)) / 2; // where the bouquet's centre lands

    const zoom = this.zoom = this.calm ? 1 : easeInOutCubic(span(t, TIMELINE.pullStart, TIMELINE.pullEnd));
    const heroPx = Math.max(px, Math.min((w * 0.94) / 2.6, (free * 0.84) / 2.4));
    const breathe = 1 + 0.03 * (1 - easeOutCubic(span(t, 0, 1.4)));
    const scale = Math.exp(mix(Math.log(heroPx * breathe), Math.log(px), zoom));
    const hero = HERO.position;
    const target = new THREE.Vector3(
      0, mix(hero.y + 0.28, (BOUNDS.top + BOUNDS.bottom) / 2, zoom), mix(hero.z, 0, zoom));
    const screenY = mix(free * 0.48, midY, zoom);

    const dist = h / scale / (2 * HALF_TAN);
    const up = new THREE.Vector3(0, Math.cos(CAMERA_PITCH), -Math.sin(CAMERA_PITCH));
    target.addScaledVector(up, (screenY - h / 2) / scale);
    this.camera.position.set(0, Math.sin(CAMERA_PITCH) * dist, Math.cos(CAMERA_PITCH) * dist).add(target);
    this.camera.lookAt(target);
    this.camera.updateMatrixWorld();
    this.shared.uUnit.value = scale * this.pixelRatio;

    const auraPx = mix(heroPx * 2.6, px * 4.4, zoom);
    const auraY = mix(screenY, midY - px * 0.9, zoom);
    this.aura.material.uniforms.uCenter.value.set(0, 1 - (2 * auraY) / h);
    this.aura.material.uniforms.uRadius.value.set((auraPx * 2) / w, (auraPx * 2) / h);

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
    const pulse = pulseIn * mix(0.55 + 0.45 * beat, 0.42 + 0.2 * beat, settle);
    this.shared.uTime.value = t % 3600; // keeps GPU precision after hours of looping
    this.shared.uPulse.value = pulse;

    // Hero turns through the close-up, then rests into a slow drift.
    const entrance = 1.2 * (1 - easeOutCubic(span(t, 0, 3.4)));
    this.roses.forEach(({ group, body, uniforms, place, start }, i) => {
      // Companions wait as closed green buds. Light climbs the stem, and they open.
      const hero = i === 0;
      const p = hero ? 1 : span(t, start, start + TIMELINE.bloomLength);
      const bud = hero ? 1 : easeOutCubic(span(t, 1.75 + i * 0.05, 2.5 + i * 0.05));
      const unroll = span(p, 0.06, 1);
      const open = hero ? 1 : mix(unroll, easeInOutCubic(unroll), 0.3); // steady, with soft ends
      const lit = hero ? 1 : easeOutCubic(span(p, 0, 0.16));
      group.visible = bud > 0;
      const breath = 1 + 0.008 * Math.sin(t * 1.1 + i * 1.9);
      uniforms.uOpen.value = open * (0.985 + 0.015 * Math.sin(t * 0.8 + i * 2.3));
      uniforms.uGlow.value = lit * (1 - open) * 1.1;
      uniforms.uShade.value = place.shade * mix(0.5, 1, lit);
      const size = Math.max(1e-4, place.scale * mix(0.54, 1, open) * bud * breath);
      group.scale.setScalar(size);
      this.shared.uRoseAt.value[i].w = size;
      this.shared.uRoseUp.value[i].w = smooth(0, 0.72, open); // the outer petals go first
      group.position.copy(place.position).y -= WAIST_Y;
      body.rotation.y = place.spin
        + (hero ? entrance - t * 0.035 : (1 - open) * -1.1) + 0.02 * Math.sin(t * 0.6 + i);
      // Later, a new pulse of code climbs one stem after another, for ever.
      const wait = t - TIMELINE.loopStart - (i - 1) * TIMELINE.loopGap;
      const again = wait < 0 ? -1 : wait % (8 * TIMELINE.loopGap);
      if (!hero && again >= 0) uniforms.uGlow.value += 0.55 * Math.exp(-(((again - 1.25) / 0.45) ** 2));
      this.shared.uBurst.value[i] = hero ? -1 : again >= 0 ? again - 1.1 : t - start - 0.25;
      this.shared.uFlow.value[i] = hero ? -9 : mix(-0.3, 1.25, again >= 0 ? again / 1.2 : (t - start + 0.75) / 0.9);
    });

    // Once the message is written, a heartbeat travels out from the middle rose.
    const since = t < TIMELINE.heartAt ? 99 : (t - TIMELINE.heartAt) % TIMELINE.heartbeat;
    this.shared.uBeat.value.w = since * 2.9;
    this.shared.uBeatGain.value = 0.9 * Math.max(0, 1 - since / 1.7);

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
    this.pipeline.glow = 0.24 + 0.04 * close + 0.12 * pulse + 0.05 * Math.exp(-since * 3);
    this.pipeline.fade = this.leaving > 0 ? this.leaving / 0.35 : this.frozen !== null ? 1 : easeOutCubic(span(t, 0, 0.7));
    this.aura.material.uniforms.uGain.value = 0.85 + 0.15 * close + 0.45 * pulse;
  }

  /** Points the key light and draws its depth map, tight around what is in view. */
  private castShadows() {
    const { sun, zoom } = this;
    const center = new THREE.Vector3(0, mix(0.2, -1.3, zoom), mix(0.6, 0.1, zoom));
    const radius = mix(1.55, 3.75, zoom);
    sun.position.copy(center).addScaledVector(KEY_LIGHT, 10);
    sun.lookAt(center);
    sun.left = sun.bottom = -radius;
    sun.right = sun.top = radius;
    sun.near = 10 - radius * 1.1;
    sun.far = 10 + radius * 1.1;
    sun.updateProjectionMatrix();
    sun.updateMatrixWorld();
    this.shared.uShadowMatrix.value.copy(TO_UV)
      .multiply(sun.projectionMatrix).multiply(sun.matrixWorldInverse).multiply(this.camera.matrixWorld);
    this.shared.uKey.value.copy(KEY_LIGHT).transformDirection(this.camera.matrixWorldInverse);
    this.renderer.setRenderTarget(this.shadows);
    this.renderer.clear();
    this.renderer.render(this.scene, sun);
    this.renderer.setRenderTarget(null);
  }

  private draw(t: number) {
    this.choreograph(t);
    this.frame(t);
    this.placeLights();
    this.castShadows();
    this.pipeline.render(this.scene, this.camera);
    this.onFrame({
      time: t, fade: this.pipeline.fade, fps: this.fps, points: this.points,
      opened: this.roses.filter((r) => r.uniforms.uOpen.value > 0.9).length,
    });
  }

  private tick = (ms: number) => {
    this.raf = requestAnimationFrame(this.tick);
    if (ms - this.last < 9.2) return; // on 120 Hz screens every other frame is plenty, and keeps the phone cool
    const raw = this.last ? (ms - this.last) / 1000 : 1 / 60;
    this.last = ms;
    const dt = Math.min(raw, 0.1); // a hidden tab pauses instead of skipping ahead
    if (this.frozen === null) {
      if (this.leaving > 0 && (this.leaving -= dt) <= 0) this.time = 0;
      else this.time += dt;
      this.adapt(raw);
    } else if (this.held++ > 3) return; // a held frame needs no redraw

    const ease = (rate: number) => 1 - Math.exp(-dt * rate);
    this.tilt.lerp(this.pointer, this.calm ? 0 : ease(4.5));
    this.lantern.at.lerp(this.pointer, ease(9));
    this.lantern.light += ((ms < this.lantern.until ? 0.3 : 0) - this.lantern.light) * ease(3.5);
    for (const r of this.ripples) r.z += dt;
    const gap = this.panelTarget - this.panel;
    this.panel = Math.abs(gap) < 0.5 || this.frozen !== null ? this.panelTarget : this.panel + gap * ease(8);
    this.draw(this.now());
  };

  /**
   * Lowers the resolution when frames come too slowly. If that changes nothing,
   * the screen itself is capped (battery saver, say), so sharpness is restored.
   */
  private adapt(raw: number) {
    if (raw > 0.25) return; // a pause, not a slow frame
    this.fps = mix(this.fps, 1 / Math.max(raw, 1e-3), 0.05);
    const { pace } = this;
    if (pace.settled) return;
    pace.frames++;
    pace.seconds += raw;
    if (pace.frames < 45) return;
    const average = pace.seconds / pace.frames;
    pace.frames = pace.seconds = 0;
    if (pace.before && average > pace.before * 0.92) {
      this.pixelRatio = Math.min(2, this.pixelRatio / 0.8);
      pace.settled = true;
    } else if (average > 1 / 50 && this.pixelRatio > 0.9) {
      pace.before = average;
      this.pixelRatio *= 0.8;
    } else {
      pace.before = 0;
      return;
    }
    this.applySize();
  }

  // --- the visitor ----------------------------------------------------------

  private placeLights() {
    const reach = this.camera.position.z - HERO.position.z - 1.4; // just in front of the flowers
    this.shared.uLantern.value.set(
      this.lantern.at.x * HALF_TAN * this.camera.aspect * reach, -this.lantern.at.y * HALF_TAN * reach, -reach, this.lantern.light);
    const beat = this.shared.uBeat.value as THREE.Vector4;
    const heart = this.roses[0].group.getWorldPosition(new THREE.Vector3()).applyMatrix4(this.camera.matrixWorldInverse);
    beat.set(heart.x, heart.y, heart.z, beat.w);
    this.tag.children[0].getWorldPosition(this.shared.uTagAt.value);
  }

  private ripple(x: number, y: number) {
    const oldest = this.ripples.reduce((a, b) => (b.z > a.z ? b : a));
    oldest.set((x - this.width / 2) * this.pixelRatio, (this.height / 2 - y) * this.pixelRatio, 0, 1);
    this.onTap(x / this.width);
    this.lastRipple.set(x, y);
    this.held = 0;
  }

  private onTouch = (e: PointerEvent) => {
    this.onPointer(e);
    this.lantern.at.copy(this.pointer);
    this.ripple(e.clientX, e.clientY);
  };
  private onPointer = (e: PointerEvent) => {
    this.pointer.set(
      THREE.MathUtils.clamp((e.clientX / this.width) * 2 - 1, -1, 1),
      THREE.MathUtils.clamp((e.clientY / this.height) * 2 - 1, -1, 1));
    this.lantern.until = performance.now() + 3500;
    // Dragging leaves a trail of ripples.
    if (e.buttons && e.target === this.canvas && Math.hypot(e.clientX - this.lastRipple.x, e.clientY - this.lastRipple.y) > 90) {
      this.ripple(e.clientX, e.clientY);
    }
  };
  private onPointerEnd = (e: PointerEvent) => { if (e.pointerType !== 'mouse') this.onPointerRest(); };
  private onPointerRest = () => {
    this.pointer.set(0, 0);
    this.lantern.until = 0;
  };
  private onOrientation = (e: DeviceOrientationEvent) => {
    if (e.beta === null || e.gamma === null || performance.now() < this.lantern.until) return;
    const turned = Math.abs(screen.orientation?.angle ?? 0) % 180 === 90;
    const now = turned ? new THREE.Vector2(e.beta, e.gamma) : new THREE.Vector2(e.gamma, e.beta);
    this.level = this.level ? this.level.lerp(now, 0.01) : now.clone(); // drifts to wherever it is held
    this.pointer.set(
      THREE.MathUtils.clamp((now.x - this.level.x) / 22, -1, 1), THREE.MathUtils.clamp((now.y - this.level.y) / 22, -1, 1));
  };
}
