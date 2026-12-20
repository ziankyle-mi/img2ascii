import type { ConvertRequest, ConvertResponse } from "./worker";

export const MODES = ["standard", "braille", "blocks", "matrix", "edges"] as const;
export type Mode = (typeof MODES)[number];

export const COLS_MIN = 20;
export const COLS_MAX = 240;
export const CONTRAST_MIN = 0.5;
export const CONTRAST_MAX = 2.5;

export interface ConvertOptions {
  mode: Mode;
  cols: number;
  contrast: number;
  invert: boolean;
  dither: boolean;
}

export interface LoadedImage {
  name: string;
  width: number;
  height: number;
  url: string;
  bitmap: ImageBitmap;
}

const MODE_ID: Record<Mode, number> = {
  standard: 0,
  braille: 1,
  blocks: 2,
  matrix: 3,
  edges: 4,
};

const PAPER_BG = "#f7f6f2";
const INK_FG = "#161614";
const VOID_BG = "#0b0b0c";
const LIGHT_FG = "#eceae3";
// Matches JetBrains Mono 0.6em glyph advance at tight 1.0 line-height.
const CHAR_ASPECT = 0.58;

let worker: Worker | null = null;
let jobSeq = 0;
const pending = new Map<
  number,
  { resolve: (text: string) => void; reject: (err: Error) => void }
>();

// Reused scratch canvas avoids allocating a new DOM node on every slider tick.
let scratchCanvas: HTMLCanvasElement | null = null;

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (event: MessageEvent<ConvertResponse>) => {
      const entry = pending.get(event.data.id);
      if (!entry) return;
      pending.delete(event.data.id);
      if (event.data.error) entry.reject(new Error(event.data.error));
      else entry.resolve(event.data.text ?? "");
    };
    worker.onerror = (event) => {
      const err = new Error(event.message || "ASCII worker failed.");
      for (const entry of pending.values()) entry.reject(err);
      pending.clear();
      worker?.terminate();
      worker = null;
    };
  }
  return worker;
}

export function clampCols(value: number): number {
  if (!Number.isFinite(value)) return 100;
  return Math.max(COLS_MIN, Math.min(COLS_MAX, Math.round(value)));
}

export function clampContrast(value: number): number {
  if (!Number.isFinite(value)) return 1.2;
  return Math.round(Math.max(CONTRAST_MIN, Math.min(CONTRAST_MAX, value)) * 10) / 10;
}

export async function decodeImage(blob: Blob, name: string): Promise<LoadedImage> {
  if (blob.type && !blob.type.startsWith("image/")) {
    throw new Error("Unsupported file. Drop a PNG, JPG, WebP, or GIF image.");
  }
  const url = URL.createObjectURL(blob);
  try {
    const bitmap = await createImageBitmap(blob);
    return {
      name,
      width: bitmap.width,
      height: bitmap.height,
      url,
      bitmap,
    };
  } catch {
    URL.revokeObjectURL(url);
    throw new Error("Could not read image. Try a valid PNG, JPG, WebP, or GIF file.");
  }
}

export function releaseImage(img: LoadedImage | null): void {
  if (!img) return;
  URL.revokeObjectURL(img.url);
  img.bitmap.close();
}

export function convertToAscii(bitmap: ImageBitmap, opts: ConvertOptions): Promise<string> {
  const cols = clampCols(opts.cols);
  const maxRows = opts.mode === "braille" ? 512 : 1024;
  const rows = Math.max(
    1,
    Math.min(maxRows, Math.round(cols * (bitmap.height / bitmap.width) * CHAR_ASPECT)),
  );

  const sampleW = opts.mode === "braille" ? cols * 2 : cols;
  const sampleH = opts.mode === "braille" ? rows * 4 : rows;

  if (!scratchCanvas) scratchCanvas = document.createElement("canvas");
  scratchCanvas.width = sampleW;
  scratchCanvas.height = sampleH;

  const ctx = scratchCanvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return Promise.reject(new Error("Canvas 2D context is unavailable."));

  ctx.fillStyle = PAPER_BG;
  ctx.fillRect(0, 0, sampleW, sampleH);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, 0, 0, sampleW, sampleH);

  const rgba = ctx.getImageData(0, 0, sampleW, sampleH).data.buffer;
  const id = ++jobSeq;
  const wasmUrl = new URL(`${import.meta.env.BASE_URL}ascii.wasm`, window.location.href).href;

  return new Promise<string>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    const req: ConvertRequest = {
      id,
      wasmUrl,
      width: sampleW,
      height: sampleH,
      rgba,
      mode: MODE_ID[opts.mode],
      invert: opts.invert,
      dither: opts.dither,
      contrast: clampContrast(opts.contrast),
    };
    getWorker().postMessage(req, [rgba]);
  });
}

function stemOf(filename: string): string {
  const clean = filename.replace(/\.[^.]+$/, "").replace(/[^a-zA-Z0-9._-]+/g, "_");
  return clean || "ascii";
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadTxt(text: string, sourceName: string): void {
  triggerDownload(
    new Blob([text], { type: "text/plain;charset=utf-8" }),
    `${stemOf(sourceName)}.txt`,
  );
}

export function downloadPng(text: string, sourceName: string, inverted = false): void {
  const lines = text.split("\n");
  const dpr = 2;
  const fontSize = 12;
  const lineHeight = 12;
  const padX = 36;
  const padY = 32;

  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const font = `${fontSize}px "JetBrains Mono", ui-monospace, monospace`;
  ctx.font = font;
  // Measure actual rendered lines so wider fallback glyphs (like Braille) never clip.
  const textW = Math.max(1, ...lines.map((line) => ctx.measureText(line).width));

  const logicalW = Math.ceil(textW + padX * 2);
  const logicalH = Math.ceil(lines.length * lineHeight + padY * 2);

  canvas.width = logicalW * dpr;
  canvas.height = logicalH * dpr;
  ctx.scale(dpr, dpr);

  ctx.fillStyle = inverted ? VOID_BG : PAPER_BG;
  ctx.fillRect(0, 0, logicalW, logicalH);

  ctx.fillStyle = inverted ? LIGHT_FG : INK_FG;
  ctx.font = font;
  ctx.textBaseline = "top";

  for (let i = 0; i < lines.length; i++) {
    ctx.fillText(lines[i], padX, padY + i * lineHeight);
  }

  canvas.toBlob((blob) => {
    if (blob) triggerDownload(blob, `${stemOf(sourceName)}.png`);
  }, "image/png");
}
