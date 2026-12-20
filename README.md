# img2ascii

Put an image in, get ASCII art out. Runs locally in your browser—no uploads, no accounts, no backend.

## What it does

- **Input:** Drag and drop, paste (`Cmd/Ctrl+V`), or click to pick a PNG, JPG, WebP, or GIF frame.
- **Modes:** `standard` (66-level ramp), `braille` (2×4 sub-pixel Unicode), `blocks` (Bayer 4×4 halftone), `matrix`, and `edges` (Sobel sculpted relief).
- **Controls:** Scrubbable or editable `cols` (`20–240`) and `contrast` (`0.5–2.5`), `invert` (flips the output pane and PNG export to matte `#0b0b0c` dark void), and `dither`.
- **Export:** `[copy]`, `[download .txt]`, and HiDPI `[download .png]`.

## Stack

- **Engine:** AssemblyScript -> WebAssembly ([engine/ascii.ts](engine/ascii.ts) -> `public/ascii.wasm`) with reusable linear-memory buffers, 1%–99% auto-levels, and 3×3 sharpening.
- **Worker:** Web Worker ([src/worker.ts](src/worker.ts)) keeping the main thread free.
- **UI & CSS:** SolidJS + TypeScript ([src/App.tsx](src/App.tsx)), Vanilla CSS + Open Props + Lightning CSS ([src/styles.css](src/styles.css)), self-hosted `JetBrains Mono`.
- **Tooling:** Vite, Biome, native Node `node:test` ([tests/ascii.test.mjs](tests/ascii.test.mjs)).

## Run locally

```bash
npm install
npm run dev      # compile WASM + start Vite dev server
npm test         # compile WASM + run native node:test suite
npm run lint     # Biome check
npm run build    # static production build to dist/
```

## Design Notes

Built on [Option 1 — Swiss Paper / Editorial Mono](design/option-1-swiss-paper.jpg) with a transparent vector SVG favicon ([public/favicon.svg](public/favicon.svg)). Early visual explorations live in [`design/`](design/).
