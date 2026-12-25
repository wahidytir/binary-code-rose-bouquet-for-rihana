// ---------------------------------------------------------------------------
// Everything you might want to personalise lives here.
// ---------------------------------------------------------------------------
export const RECIPIENT_NAME = 'Rihana'; // glows inside the closing line
export const TAG_TEXT = 'for rihana'; // on the hanging gift tag
export const OPENING_TEXT = "Real flowers die. These don't.";
export const CLOSING_TEXT = 'Yours, forever, Rihana'; // a heart follows it
export const THEME: ThemeName = 'red'; // 'red' | 'pink' | 'white'

export type ThemeName = 'red' | 'pink' | 'white';

export interface Theme {
  petalShadow: string;
  petalCore: string;
  petalMid: string;
  petalOuter: string;
  petalRim: string;
  aura: [r: number, g: number, b: number, alpha: number]; // 0-255, alpha 0-1
  heart: string;
}

export const THEMES: Record<ThemeName, Theme> = {
  red: {
    petalShadow: '#4C0412',
    petalCore: '#CE0C24',
    petalMid: '#F43646',
    petalOuter: '#FF7688',
    petalRim: '#FFD4DA',
    aura: [140, 8, 28, 0.22],
    heart: '#F0263F',
  },
  pink: {
    petalShadow: '#7C0638',
    petalCore: '#FF1E70',
    petalMid: '#FF7EB3',
    petalOuter: '#FFD1E3',
    petalRim: '#FFF0F6',
    aura: [140, 20, 80, 0.22],
    heart: '#FF2A7E',
  },
  white: {
    petalShadow: '#5A5054',
    petalCore: '#E0D2DA',
    petalMid: '#F6EEF3',
    petalOuter: '#FFFAFC',
    petalRim: '#FFFFFF',
    aura: [110, 96, 104, 0.2],
    heart: '#F6E0EA',
  },
};

export const PALETTE = {
  ...THEMES[THEME],
  stemDark: '#193822',
  stemLight: '#4E8E5B',
  breathTip: '#8FC49A',
  paper: ['#5E585A', '#CFC8C4', '#EFEAE6'],
  ribbon: ['#D8D0C8', '#FFF8F2'],
  text: '#EAE2E4',
} as const;

/**
 * Timeline, in seconds. After `end` the bouquet simply keeps living. From the
 * first bloom on, everything falls on the music's beat of `bloomGap`.
 */
export const TIMELINE = {
  pullStart: 1.2,
  pullEnd: 2.5,
  firstBloom: 2.5,
  bloomGap: 0.9,
  bloomLength: 1.7,
  pulseStart: 10.5,
  typeStart: 10.8,
  typeEnd: 13.1,
  heartAt: 13.3,
  heartbeat: 5.4, // between two heartbeats
  loopStart: 14.9, // light climbs a stem again, one every `loopGap`
  loopGap: 2.7,
  end: 15,
} as const;
