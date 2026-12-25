import * as THREE from 'three';

export const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** Material indices, shared with the ramps in surfaceShader.ts. */
export const enum Kind { Paper = 0, Ribbon = 1, Stem = 2, Breath = 3, Leaf = 4 }

export interface Sheet {
  at: (u: number, v: number) => THREE.Vector3; // u, v in 0..1
  kind: Kind;
  tone: (u: number, v: number) => number;
  delay: (u: number, v: number) => number; // when it materialises, 0..1
  pattern?: (u: number, v: number) => [number, number]; // material coordinates
  stem?: number; // index of the stem this belongs to
}

/**
 * Collects surfaces twice over: as a smooth mesh, and as the characters laid
 * on top of it. Both come from the same function, so they can never disagree.
 */
export class SurfaceBuilder {
  private g = { pos: [] as number[], nor: [] as number[], info: [] as number[], extra: [] as number[] };
  private m = {
    pos: [] as number[], nor: [] as number[], info: [] as number[], extra: [] as number[],
    pattern: [] as number[], index: [] as number[],
  };

  constructor(private rand: () => number) {}

  get glyphCount() {
    return this.g.pos.length / 3;
  }

  glyph(p: THREE.Vector3, n: THREE.Vector3, size: number, kind: Kind, tone: number, delay: number, stem = -1, climb = 0) {
    this.g.pos.push(p.x, p.y, p.z);
    this.g.nor.push(n.x, n.y, n.z);
    this.g.info.push(size, this.rand() * 97, kind, tone);
    this.g.extra.push(Math.min(1, Math.max(0, delay + (this.rand() - 0.5) * 0.22)), stem, climb);
  }

  /**
   * Characters at an even pitch: rows follow the sheet's length, and columns
   * double where it widens, so the weave stays regular from waist to hem.
   */
  letters(
    s: Sheet, pitch: number, base: number,
    { size = pitch * 1.04, keep }: { size?: number; keep?: (u: number, v: number, p: THREE.Vector3) => boolean } = {},
  ) {
    const STEPS = 64;
    const along = lengths(STEPS, (x) => s.at(0.5, x));
    const rows = Math.max(1, Math.round(along[STEPS] / pitch));
    for (let r = 0, k = 0; r < rows; r++) {
      const target = ((r + 0.5) / rows) * along[STEPS];
      while (k < STEPS - 1 && along[k + 1] < target) k++;
      const v = (k + (target - along[k]) / (along[k + 1] - along[k])) / STEPS;
      const width = lengths(24, (x) => s.at(x, v))[24];
      const cols = base * 2 ** Math.max(0, Math.round(Math.log2(width / (pitch * base))));
      for (let c = 0; c < cols; c++) this.letter(s, (c + 0.5) / cols, v, size, keep);
    }
  }

  letter(s: Sheet, u: number, v: number, size: number, keep?: (u: number, v: number, p: THREE.Vector3) => boolean) {
    const p = s.at(u, v);
    if (keep && !keep(u, v, p)) return;
    this.glyph(p, normalAt(s, u, v), size, s.kind, s.tone(u, v), s.delay(u, v), s.stem, v);
  }

  /** The smooth body beneath them. */
  mesh(s: Sheet, across: number, along: number, keep?: (u: number, v: number) => boolean) {
    const base = this.m.pos.length / 3;
    for (let r = 0; r <= along; r++) {
      for (let c = 0; c <= across; c++) {
        const u = c / across, v = r / along;
        const p = s.at(u, v), n = normalAt(s, u, v);
        const pattern = s.pattern?.(u, v) ?? [u * 2 - 1, v];
        this.m.pos.push(p.x, p.y, p.z);
        this.m.nor.push(n.x, n.y, n.z);
        this.m.info.push(0, 0, s.kind, s.tone(u, v));
        this.m.extra.push(s.delay(u, v), s.stem ?? -1, v);
        this.m.pattern.push(...pattern);
        if (r < along && c < across && (!keep || keep((c + 0.5) / across, (r + 0.5) / along))) {
          const k = base + r * (across + 1) + c;
          this.m.index.push(k, k + 1, k + across + 1, k + 1, k + across + 2, k + across + 1);
        }
      }
    }
  }

  build() {
    const geometry = (d: { pos: number[]; nor: number[]; info: number[]; extra: number[] }) => {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(d.pos, 3));
      geo.setAttribute('aNormal', new THREE.Float32BufferAttribute(d.nor, 3));
      geo.setAttribute('aInfo', new THREE.Float32BufferAttribute(d.info, 4));
      geo.setAttribute('aExtra', new THREE.Float32BufferAttribute(d.extra, 3));
      return geo;
    };
    const glyphs = geometry(this.g), surface = geometry(this.m);
    surface.setAttribute('aPattern', new THREE.Float32BufferAttribute(this.m.pattern, 2));
    surface.setIndex(this.m.index);
    return { glyphs, surface, count: this.glyphCount };
  }
}

/** Running length of a curve, sampled at even steps. */
function lengths(steps: number, at: (x: number) => THREE.Vector3) {
  const out = [0];
  for (let i = 1, last = at(0); i <= steps; i++) {
    const p = at(i / steps);
    out.push(out[i - 1] + p.distanceTo(last));
    last = p;
  }
  return out;
}

function normalAt(s: Sheet, u: number, v: number) {
  const e = 2e-3;
  const u0 = Math.max(0, u - e), u1 = Math.min(1, u + e), v0 = Math.max(0, v - e), v1 = Math.min(1, v + e);
  const n = s.at(u1, v).sub(s.at(u0, v)).cross(s.at(u, v1).sub(s.at(u, v0)));
  return n.lengthSq() < 1e-18 ? n.set(0, 0, 1) : n.normalize();
}
