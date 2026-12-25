import { useCallback, useEffect, useRef, useState } from 'react';
import { MusicBox } from '../audio/musicBox';
import { CLOSING_TEXT, OPENING_TEXT, PALETTE, RECIPIENT_NAME, TIMELINE } from '../config';
import { BinaryBouquetScene } from '../scene/BinaryBouquetScene';
import CodePanel from './CodePanel';

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const LETTERS = [...CLOSING_TEXT];
const NAME_AT = CLOSING_TEXT.lastIndexOf(RECIPIENT_NAME);
const PICTURE = 'A bouquet of nine red roses drawn with the characters 0 and 1';
const isName = (i: number) => NAME_AT >= 0 && i >= NAME_AT && i < NAME_AT + RECIPIENT_NAME.length;

const panelHeight = () => Math.round(Math.min(window.innerHeight * 0.32, 320));

export default function Overlay() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const scene = useRef<BinaryBouquetScene | null>(null);
  const music = useRef<MusicBox | null>(null);
  const top = useRef<HTMLParagraphElement>(null);
  const bottom = useRef<HTMLParagraphElement>(null);
  const status = useRef<HTMLSpanElement>(null);
  const [typed, setTyped] = useState(-1); // -1: nothing yet, not even a cursor
  const [heart, setHeart] = useState(false);
  const [code, setCode] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const arrived = () => document.getElementById('loader')?.classList.add('done');
    let live: BinaryBouquetScene;
    try {
      live = new BinaryBouquetScene(canvas.current!);
    } catch (err) {
      console.error(err);
      arrived();
      setFailed(true);
      setTyped(LETTERS.length);
      setHeart(true);
      return;
    }
    scene.current = live;
    const box = music.current = new MusicBox();
    live.onTap = (across) => box.pluck(across);
    live.onLayout = ({ topY, bottomY }) => {
      if (top.current) top.current.style.top = `${topY.toFixed(1)}px`;
      if (bottom.current) bottom.current.style.top = `${bottomY.toFixed(1)}px`;
    };
    live.onReady = arrived;
    live.onFrame = ({ time, fade, fps, points, opened }) => {
      box.follow(time);
      const show = clamp01((time - 1.5) / 1);
      if (top.current) top.current.style.opacity = String(show * show * (3 - 2 * show) * fade);
      if (bottom.current) bottom.current.style.opacity = String(fade);
      const { typeStart, typeEnd, heartAt } = TIMELINE;
      setTyped(time < typeStart - 0.4 ? -1
        : Math.round(clamp01((time - typeStart) / (typeEnd - typeStart)) * LETTERS.length));
      setHeart(time >= heartAt);
      if (status.current) {
        status.current.textContent = `t=${time.toFixed(2)}s  roses=${opened}/9  glyphs=${points.toLocaleString('en-US')}  fps=${Math.round(fps)}`;
      }
    };
    void live.start();
    return () => { live.dispose(); box.dispose(); scene.current = null; };
  }, []);

  useEffect(() => {
    const apply = () => {
      const h = panelHeight();
      document.documentElement.style.setProperty('--panel', `${h}px`);
      scene.current?.setPanelHeight(code ? h : 0);
    };
    apply();
    window.addEventListener('resize', apply);
    return () => window.removeEventListener('resize', apply);
  }, [code]);

  const replay = useCallback(() => scene.current?.replay(), []);

  return (
    <main
      className={`stage ${failed ? 'failed' : ''} ${code ? 'coding' : ''}`}
      style={{
        '--text': PALETTE.text, '--name': PALETTE.petalOuter, '--name-hi': PALETTE.petalRim,
        '--heart': PALETTE.heart, '--glow': PALETTE.petalMid,
      } as React.CSSProperties}
    >
      <canvas ref={canvas} role="img" aria-label={PICTURE} />
      {failed && <img className="still" src="./bouquet.jpg" alt={PICTURE} />}
      <p ref={top} className="line line-top">{OPENING_TEXT}</p>
      <p ref={bottom} className="line line-bottom">
        <span className="sr-only">{CLOSING_TEXT} ♥</span>
        {typed >= 0 && (
          <span aria-hidden="true" className="typed">
            {LETTERS.map((ch, i) => (
              <span key={i} className={`${isName(i) ? 'name' : ''} ${i < typed ? '' : 'pending'}`}>
                {ch}{i === typed - 1 && !heart && <i className="cursor" />}
              </span>
            ))}
            {typed === 0 && <i className="cursor cursor-start" />}
            <svg className={`heart ${heart ? 'on' : ''}`} viewBox="0 0 24 22" width="1em" height="0.92em">
              <path d="M12 21.500C4.200 15.600 1 11.800 1 7.300 1 3.600 3.700 1 7 1c2.100 0 3.900 1.100 5 3 1.100-1.900 2.900-3 5-3 3.300 0 6 2.600 6 6.300 0 4.500-3.200 8.300-11 14.200z" />
            </svg>
          </span>
        )}
      </p>
      <CodePanel open={code} status={status} />
      {!failed && (
        <nav className="controls" aria-label="Controls">
          <button type="button" onClick={() => setPlaying(music.current!.toggle())} aria-label="Music" title="Music"
            aria-pressed={playing} className={playing ? 'active' : ''}>
            <svg viewBox="0 0 24 24"><path d="M9 17.500V6l10.500-2.200v11.600M9 17.500a2.500 2.500 0 1 1-5 0 2.500 2.500 0 0 1 5 0zM19.500 15.400a2.500 2.500 0 1 1-5 0 2.500 2.500 0 0 1 5 0z" /></svg>
          </button>
          <button type="button" onClick={replay} aria-label="Replay" title="Replay">
            <svg viewBox="0 0 24 24"><path d="M4.500 12a7.500 7.500 0 1 0 2.400-5.500M4.500 4v4.200h4.200" /></svg>
          </button>
          <button type="button" onClick={() => setCode((c) => !c)} aria-label="Code view" title="Code view"
            aria-expanded={code} aria-controls="code-panel" className={code ? 'active' : ''}>
            <svg viewBox="0 0 24 24"><path d="M8.500 7 3.500 12l5 5M15.500 7l5 5-5 5" /></svg>
          </button>
        </nav>
      )}
    </main>
  );
}
