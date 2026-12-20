# img2ascii

so uhm you put img here and it turns to ascii.. thats basically it.

Drop, paste, or pick an image — get clean ASCII art locally in your browser, copy it, or download it as `.txt` or `.png`. Zero uploads, zero backend.

## What it does

- **Drag & drop / paste / click** any image (PNG, JPG, WebP, GIF frame)
- **50/50 split stage** — original image on the left, live ASCII output on the right
- **5 modes** — `standard`, `braille` (2×4 sub-pixel Unicode), `blocks` (Bayer 4×4 halftone), `matrix`, `edges` (Sobel sculpted relief)
- **Inline controls** — scrubbable/editable `cols` (20–240), `contrast` (0.5–2.5), `invert` (flips output + PNG export to dark canvas), `dither`
- **Export** — `[copy]`, `[download .txt]`, `[download .png]`

## Stack (niche & spread out)

| Layer | Choice | Why |
| :--- | :--- | :--- |
| **ASCII Engine** | **AssemblyScript → WebAssembly** (`engine/ascii.ts` → `public/ascii.wasm`) | ~2 KB compiled `.wasm` binary with deterministic scratch memory (zero heap leaks) |
| **Concurrency** | **Web Worker** (`src/worker.ts`) | Keeps the UI responsive while converting high-res images |
| **Frontend UI** | **SolidJS + TypeScript** (`src/App.tsx`) | Fine-grained signals, no virtual DOM, tiny bundle |
| **Styling** | **Vanilla CSS + Open Props + Lightning CSS** (`src/styles.css`) | Zero Tailwind, native nesting, warm Swiss Paper monochrome tokens |
| **Font** | **Self-hosted JetBrains Mono** (`public/fonts/`) | Zero third-party font requests |
| **Lint & Format** | **Biome** | One fast Rust tool instead of ESLint + Prettier |
| **Tests** | **Node native `node:test`** (`tests/ascii.test.mjs`) | Tests the compiled `.wasm` binary directly with zero extra test dependencies |
| **Deploy** | **Cloudflare Pages** | Static `dist/` build, 100% client-side |

## Run locally

```bash
npm install
npm run dev      # compiles WASM + starts Vite dev server
npm test         # compiles WASM + runs native node:test suite
npm run lint     # Biome check
npm run build    # production build to dist/
```

## Visual Direction

Built on [Option 1 — Swiss Paper / Editorial Mono](design/option-1-swiss-paper.jpg) (concepts archived in [`design/`](design/)).
