import { CLOSING_TEXT, TIMELINE } from '../config';

/**
 * A little music box, played live: nothing is recorded or downloaded. It keeps
 * the scene's time, so every rose opens on a note and the heart lands on the
 * home chord. Silent until somebody asks for it.
 */

const BEAT = TIMELINE.bloomGap; // one rose per beat, three beats to a bar
const BAR = BEAT * 3;
const START = TIMELINE.firstBloom - BAR;

export interface Note {
  at: number; // scene time, seconds
  voice: 'bell' | 'pad' | 'heart' | 'key';
  pitch: number; // MIDI number
  level: number;
}

/** chord: held softly. run: six quavers below. tune: [beat, pitch] on top. */
interface Bar { chord: number[]; run: number[]; tune: [beat: number, pitch: number][] }

const OPENING: Bar[] = [
  { chord: [50, 57, 66], run: [50, 57, 62, 66, 69, 74], tune: [] }, // one rose
  { chord: [50, 57, 66], run: [50, 57, 62, 66, 62, 57], tune: [[0, 69], [1, 71], [2, 74]] }, // the others open
  { chord: [47, 54, 62], run: [47, 54, 59, 62, 59, 54], tune: [[0, 78], [1, 76], [2, 74]] },
  { chord: [43, 50, 59, 66], run: [43, 50, 59, 62, 59, 50], tune: [[0, 83], [1, 81], [2, 78]] },
  { chord: [45, 52, 62], run: [45, 52, 57, 62, 61, 57], tune: [[0, 76], [2, 73]] }, // the words
  { chord: [50, 57, 66, 69], run: [38, 50, 57, 62, 66, 69], tune: [[0, 74], [0, 78], [0, 81]] }, // the heart
];

const FOREVER: Bar[] = [
  { chord: [47, 54, 62], run: [47, 54, 59, 62, 59, 54], tune: [[0, 78], [2, 81]] },
  { chord: [43, 50, 59, 66], run: [43, 50, 59, 62, 59, 50], tune: [[0, 83], [1.5, 81], [2, 78]] },
  { chord: [42, 50, 57], run: [42, 50, 57, 62, 57, 50], tune: [[0, 81]] },
  { chord: [45, 52, 62], run: [45, 52, 57, 62, 61, 57], tune: [[0, 76], [1, 78], [2, 76]] },
  { chord: [47, 54, 62], run: [47, 54, 59, 62, 66, 62], tune: [[0, 74], [1, 78], [2, 83]] },
  { chord: [43, 50, 59, 66], run: [43, 50, 59, 62, 59, 50], tune: [[0, 86], [2, 83]] },
  { chord: [45, 52, 61], run: [40, 52, 59, 45, 57, 61], tune: [[0, 81], [1, 79], [2, 76]] },
  { chord: [50, 57, 66], run: [38, 50, 57, 62, 66, 69], tune: [[0, 78], [1.5, 74]] },
];

const chance = (n: number) => {
  const x = Math.sin(n * 127.1 + 11.7) * 43758.5453;
  return x - Math.floor(x);
};

function barNotes(k: number): Note[] {
  const from = START + k * BAR;
  const lap = Math.floor((k - OPENING.length) / FOREVER.length);
  const bar = k < OPENING.length ? OPENING[k] : FOREVER[(k - OPENING.length) % FOREVER.length];
  const notes: Note[] = bar.chord.map((pitch) => ({ at: from, voice: 'pad', pitch, level: 1 }));
  bar.run.forEach((pitch, i) => {
    notes.push({ at: from + (i * BEAT) / 2, voice: 'bell', pitch, level: 0.26 + 0.08 * chance(k * 6 + i) - (i % 2) * 0.05 });
  });
  bar.tune.forEach(([beat, pitch], i) => {
    const at = from + beat * BEAT;
    // Every other time round, the tune thins out and moves up an octave.
    if (lap % 2 === 1 && chance(k * 3 + i) < 0.4) return;
    const up = lap % 2 === 1 && pitch < 80 ? 12 : 0;
    notes.push({ at, voice: 'bell', pitch: pitch + up, level: (0.62 - i * 0.06) * (up ? 0.6 : 1) });
    // A rose opens with a quick upward ripple into its note.
    if (k > 0 && k < 4 && at < TIMELINE.firstBloom + 7.5 * BEAT) {
      [12, 8, 5].forEach((down, g) => {
        const near = [...bar.chord, ...bar.chord.map((c) => c + 12), ...bar.chord.map((c) => c + 24)]
          .reduce((a, b) => (Math.abs(b - pitch + down) < Math.abs(a - pitch + down) ? b : a));
        notes.push({ at: at - 0.21 + g * 0.07, voice: 'bell', pitch: near, level: 0.13 + g * 0.05 });
      });
    }
  });
  return notes;
}

/** Everything that sounds from a (included) to b (excluded). */
export function notesBetween(a: number, b: number): Note[] {
  const notes: Note[] = [];
  for (let k = Math.max(0, Math.floor((a - START) / BAR)); START + k * BAR < b + 0.3; k++) notes.push(...barNotes(k));
  const { typeStart, typeEnd, heartAt, heartbeat } = TIMELINE;
  if (b > typeStart && a < typeEnd + 1) {
    const letters = [...CLOSING_TEXT];
    letters.forEach((ch, i) => {
      if (ch !== ' ') notes.push({ at: typeStart + ((i + 0.5) / letters.length) * (typeEnd - typeStart), voice: 'key', pitch: i, level: 1 });
    });
  }
  for (let i = Math.max(0, Math.floor((a - heartAt) / heartbeat)); heartAt + i * heartbeat < b; i++) {
    const at = heartAt + i * heartbeat;
    notes.push({ at, voice: 'heart', pitch: 34, level: 1 }, { at: at + 0.33, voice: 'heart', pitch: 37, level: 0.62 });
  }
  return notes.filter((n) => n.at >= a && n.at < b);
}

/** The instrument itself: struck tines, a soft pad, and a warm room around them. */
export class Instrument {
  readonly volume: GainNode;
  private bus!: GainNode;
  private room: ConvolverNode;

  constructor(private ctx: BaseAudioContext) {
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -9;
    limiter.ratio.value = 12;
    limiter.attack.value = 0.004;
    limiter.connect(ctx.destination);
    this.volume = ctx.createGain();
    this.volume.connect(limiter);
    this.room = ctx.createConvolver();
    this.room.buffer = this.makeRoom(2.8);
    const wet = ctx.createGain();
    wet.gain.value = 0.55;
    this.room.connect(wet).connect(this.volume);
    this.hush(0);
  }

  /** Fades whatever is ringing, and starts afresh. */
  hush(seconds = 0.3) {
    const old = this.bus as GainNode | undefined;
    old?.gain.setTargetAtTime(0, this.ctx.currentTime, seconds / 3);
    this.bus = this.ctx.createGain();
    this.bus.gain.value = 1.45;
    this.bus.connect(this.volume);
    this.bus.connect(this.room);
  }

  play({ voice, pitch, level }: Note, when: number) {
    const f = 440 * 2 ** ((pitch - 69) / 12);
    const t = Math.max(when, this.ctx.currentTime);
    if (voice === 'bell') {
      const pan = this.ctx.createStereoPanner();
      pan.pan.value = Math.max(-0.5, Math.min(0.5, (pitch - 66) / 44));
      pan.connect(this.bus);
      const ring = Math.min(3.2, 2.6 * 2 ** ((62 - pitch) / 24)); // low tines ring longer
      const warm = Math.min(1, 520 / f + 0.35); // and high ones are gentler
      for (const [ratio, gain, length] of [[1, 1, 1], [2.001, 0.24, 0.5], [3.004, 0.10, 0.3], [5.43, 0.045, 0.07]]) {
        this.tone(f * ratio, 'sine', 0.17 * level * gain * warm, t, 0.004, ring * length, pan);
      }
    } else if (voice === 'pad') {
      const soft = this.ctx.createBiquadFilter();
      soft.type = 'lowpass';
      soft.frequency.value = 620;
      soft.connect(this.bus);
      for (const detune of [-4, 5]) {
        const { osc, amp } = this.source(f, 'triangle', t, BAR + 2.2, soft);
        osc.detune.value = detune;
        amp.gain.setValueAtTime(0, t);
        amp.gain.linearRampToValueAtTime(0.016 * level, t + 1.1);
        amp.gain.setValueAtTime(0.016 * level, t + BAR - 0.4);
        amp.gain.linearRampToValueAtTime(0, t + BAR + 2);
      }
    } else if (voice === 'heart') {
      const { osc, amp } = this.source(f * 1.9, 'sine', t, 0.5, this.volume); // close and dry, not in the room
      osc.frequency.setValueAtTime(f * 1.9, t);
      osc.frequency.exponentialRampToValueAtTime(f, t + 0.09); // a skin, not a note
      amp.gain.setValueAtTime(0, t);
      amp.gain.linearRampToValueAtTime(0.19 * level, t + 0.018);
      amp.gain.exponentialRampToValueAtTime(3e-4, t + 0.42);
    } else {
      this.tone(1900 + 260 * chance(pitch), 'triangle', 0.007 * level, t, 0.001, 0.03, this.bus);
    }
  }

  private tone(f: number, type: OscillatorType, level: number, t: number, attack: number, decay: number, to: AudioNode) {
    const { amp } = this.source(f, type, t, attack + decay + 0.02, to);
    amp.gain.setValueAtTime(0, t);
    amp.gain.linearRampToValueAtTime(level, t + attack);
    amp.gain.exponentialRampToValueAtTime(level * 1e-3, t + attack + decay);
  }

  private source(f: number, type: OscillatorType, t: number, length: number, to: AudioNode) {
    const osc = this.ctx.createOscillator(), amp = this.ctx.createGain();
    osc.type = type;
    osc.frequency.value = f;
    osc.connect(amp).connect(to);
    osc.start(t);
    osc.stop(t + length);
    osc.onended = () => amp.disconnect();
    return { osc, amp };
  }

  /** An impulse response from nothing: noise that fades and darkens. */
  private makeRoom(seconds: number) {
    const rate = this.ctx.sampleRate, length = Math.round(seconds * rate);
    const buffer = this.ctx.createBuffer(2, length, rate);
    for (let c = 0; c < 2; c++) {
      const data = buffer.getChannelData(c);
      for (let i = 0, low = 0, seed = 7 + c * 991; i < length; i++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
        const x = i / length;
        low += (seed / 2 ** 31 - low) * (0.42 - 0.36 * x);
        data[i] = low * (1 - x) ** 3.4 * Math.min(1, i / (0.012 * rate));
      }
    }
    return buffer;
  }
}

/** Plays the score along with the scene's clock. */
export class MusicBox {
  private ctx: AudioContext | null = null;
  private box: Instrument | null = null;
  private on = false;
  private last = 0; // scene time of the previous frame
  private done = 0; // notes up to here are on their way
  private offset: number | null = null; // audio clock minus scene clock

  /** Call from a tap or click: browsers only allow sound after one. */
  toggle() {
    this.on = !this.on;
    if (!this.ctx) {
      this.ctx = new AudioContext();
      this.box = new Instrument(this.ctx);
      this.box.volume.gain.value = 0;
    }
    void this.ctx.resume();
    this.box!.volume.gain.setTargetAtTime(this.on ? 1 : 0, this.ctx.currentTime, this.on ? 0.12 : 0.15);
    if (!this.on) setTimeout(() => !this.on && void this.ctx?.suspend(), 900); // let the phone rest
    this.offset = null;
    this.done = 0;
    return this.on;
  }

  /** Once per frame, with the scene's time. */
  follow(time: number) {
    const { ctx, box } = this;
    if (time < this.last - 0.05) { // a replay
      box?.hush();
      this.done = 0;
      this.offset = null;
    }
    this.last = time;
    if (!ctx || !box || !this.on || ctx.state !== 'running') return;
    // Frames jitter and the audio clock moves in steps, so follow their average.
    const offset = ctx.currentTime - time;
    this.offset = this.offset === null || Math.abs(offset - this.offset) > 0.1 ? offset : this.offset + (offset - this.offset) * 0.05;
    const lag = Math.min(0.15, ctx.outputLatency || ctx.baseLatency || 0); // sound leaves the speaker later
    const from = Math.max(this.done, time), to = time + 0.3;
    if (to <= from) return;
    for (const note of notesBetween(from, to)) box.play(note, note.at + this.offset - lag);
    this.done = to;
  }

  /** A single tine for a touch: low on the left, high on the right. */
  pluck(across: number) {
    if (!this.on || !this.ctx || !this.box) return;
    const scale = [62, 64, 66, 69, 71, 74, 76, 78, 81, 83, 86];
    const pitch = scale[Math.min(scale.length - 1, Math.max(0, Math.floor(across * scale.length)))];
    this.box.play({ at: 0, voice: 'bell', pitch, level: 0.5 }, this.ctx.currentTime);
  }

  dispose() {
    void this.ctx?.close();
  }
}
