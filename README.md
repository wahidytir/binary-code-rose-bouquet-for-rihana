# Binary bouquet

Nine red roses made of 0s and 1s, rendered live in the browser with Three.js.

**[See it live](https://wahidytir.github.io/binary-code-rose-bouquet-for-rihana/)**

![Nine red roses made of the digits 0 and 1](public/og.jpg)

Touch the flowers and the digits turn into hearts. Tap the note for a music box that plays along.

## Make it yours

Change the name, the tag, both lines of text or the theme in [`src/config.ts`](src/config.ts).
The title and description that chat apps show are in [`index.html`](index.html).

```bash
npm install
npm run dev      # local preview; ?t=6.5 holds a moment, ?from=12 plays on from one
npm run build    # static site in dist/
```

Every push to `main` deploys to GitHub Pages (Settings > Pages > Source: GitHub Actions).

## How it works

- [`roseGenerator.ts`](src/geometry/roseGenerator.ts): a rose is a golden-angle spiral of petals that hinge and unroll on the GPU
- [`bouquetGenerator.ts`](src/geometry/bouquetGenerator.ts): paper, silk bow, stems, leaves, baby's breath and drifting petals
- [`glyphShader.ts`](src/shaders/glyphShader.ts): lays each of about 36,000 characters into its surface, upright and in perspective
- [`light.ts`](src/shaders/light.ts): velvet shading with real shadows and occlusion baked at start-up
- [`musicBox.ts`](src/audio/musicBox.ts): a small waltz, composed for the bouquet and synthesised live
- [`BinaryBouquetScene.ts`](src/scene/BinaryBouquetScene.ts): the 15-second story, and the loop that never ends
