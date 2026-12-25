import { useEffect, useRef, useState } from 'react';
import type { Token } from './highlight';

const LINE = 18; // px, matches .code-line
const SPEED = 26; // px per second

interface Props { open: boolean; status: React.RefObject<HTMLSpanElement | null> }

/** Endless, virtualised scroll through the real rendering code. */
export default function CodePanel({ open, status }: Props) {
  const view = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const [first, setFirst] = useState(0);
  const [rows, setRows] = useState(16);
  const [lines, setLines] = useState<Token[][]>([]);
  const offset = useRef(0);

  // The source only travels once somebody asks to see it.
  useEffect(() => {
    if (open && !lines.length) void import('./highlight').then((m) => setLines(m.CODE_LINES));
  }, [open, lines.length]);

  useEffect(() => {
    if (!open || !view.current) return;
    const el = view.current;
    const measure = () => setRows(Math.ceil(el.clientHeight / LINE) + 2);
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    let raf = 0, last = performance.now();
    const step = (now: number) => {
      offset.current += (Math.min(Math.max(now - last, 0), 100) / 1000) * SPEED;
      last = now;
      setFirst(Math.floor(offset.current / LINE));
      if (strip.current) strip.current.style.transform = `translate3d(0,${-(offset.current % LINE)}px,0)`;
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); };
  }, [open]);

  return (
    <section className={`panel ${open ? 'open' : ''}`} aria-label="Code view" aria-hidden={!open} id="code-panel">
      <div className="panel-bar"><span>binary-bouquet</span><span ref={status} className="panel-status" /></div>
      <div className="code" ref={view} aria-hidden="true">
        <div ref={strip}>
          {open && lines.length > 0 && Array.from({ length: rows }, (_, i) => {
            const n = (first + i) % lines.length;
            return (
              <div className="code-line" key={first + i}>
                <span className="ln">{n + 1}</span>
                {lines[n].map(([cls, text], k) => <span key={k} className={cls || undefined}>{text}</span>)}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
