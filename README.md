# img2ascii

put an image in, get ascii out. runs completely in your browser. no uploads, no accounts, no backend.

## what it does

- **input:** drag and drop, paste (`Cmd/Ctrl+V`), or click to pick a PNG, JPG, WebP, or GIF frame.
- **modes:** `standard` (66-level ramp), `braille` (2×4 sub-pixel Unicode), `blocks` (Bayer 4×4 halftone), `matrix`, and `edges` (Sobel sculpted relief).
- **controls:** scrubbable or editable `cols` (`20–240`) and `contrast` (`0.5–2.5`), `invert` (flips the output pane and PNG export to `#0b0b0c` dark void), and `dither`.
- **export:** `[copy]`, `[download .txt]`, and HiDPI `[download .png]`.

## under the hood

- **wasm engine:** [engine/ascii.ts](engine/ascii.ts) compiles via AssemblyScript to `public/ascii.wasm` (~4 KB) with reusable scratch memory, 1%–99% auto-levels, 3×3 unsharp mask, Bayer halftone, and Sobel relief.
- **worker:** [src/worker.ts](src/worker.ts) runs conversion off the main thread with zero-copy buffer transfers.
- **ui & css:** SolidJS + TypeScript ([src/App.tsx](src/App.tsx)), Vanilla CSS + Open Props + Lightning CSS ([src/styles.css](src/styles.css)), self-hosted `JetBrains Mono`.
- **checks:** Biome + native Node `node:test` ([tests/ascii.test.mjs](tests/ascii.test.mjs)) testing the compiled `.wasm` binary directly.

## run locally

```bash
npm install
npm run dev      # compile wasm + vite dev server
npm test         # compile wasm + run native node:test suite
npm run lint     # biome check
npm run build    # static production build to dist/
```

## design

built with the Swiss Paper / Dark Void direction ([design/option-1-swiss-paper.jpg](design/option-1-swiss-paper.jpg)) and a transparent vector SVG favicon ([public/favicon.svg](public/favicon.svg)). earlier visual explorations live in [`design/`](design/).
