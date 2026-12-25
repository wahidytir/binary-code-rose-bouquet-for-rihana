import { createRoot } from 'react-dom/client';
import Overlay from './ui/Overlay';
import './ui/styles.css';

// The glyph atlas and gift tag are drawn to canvas, so the font has to be in
// place first. Never wait long for it: a system monospace is a fine stand-in.
const fonts = Promise.all(['300', '400', '700'].map((w) => document.fonts.load(`${w} 32px "JetBrains Mono"`, '01for')));
const patience = new Promise((resolve) => setTimeout(resolve, 2500));

Promise.race([fonts.catch(() => undefined), patience]).then(() => {
  createRoot(document.getElementById('root')!).render(<Overlay />);
});
