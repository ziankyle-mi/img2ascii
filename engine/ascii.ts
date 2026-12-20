// AssemblyScript WASM engine for img2ascii.
// Deterministic linear-memory scratch buffers (zero heap leaks across calls).

const MODE_STANDARD: i32 = 0;
const MODE_BRAILLE: i32 = 1;
const MODE_BLOCKS: i32 = 2;
const MODE_MATRIX: i32 = 3;
const MODE_EDGES: i32 = 4;

const MAX_DIM: i32 = 4096;

// Darkest -> lightest monotonically weighted ramps.
const RAMP_STANDARD = "@%#8B&WM*oahkbdpqwmZO0QLCJUYXzcvunxrjft/|()1{}[]?-_+~<>i!lI;:,\"^'. ";
const RAMP_MATRIX = "@#8BWM0$Xxo*+=-;:,. ";
const RAMP_EDGES = "@%#*+=-:. ";
const RAMP_BLOCKS: StaticArray<u16> = [0x2588, 0x2593, 0x2592, 0x2591, 0x0020];
const BRAILLE_BITS: StaticArray<u8> = [0x01, 0x08, 0x02, 0x10, 0x04, 0x20, 0x40, 0x80];
// 4x4 Bayer matrix normalized to [-0.5, +0.5] for clean halftone block dithering.
const BAYER_4X4: StaticArray<f32> = [
  -0.46875, 0.03125, -0.34375, 0.15625,
  0.28125, -0.21875, 0.40625, -0.09375,
  -0.28125, 0.21875, -0.40625, 0.09375,
  0.46875, -0.03125, 0.34375, -0.15625,
];

let gInputPtr: i32 = 0;
let gLumPtr: i32 = 0;
let gSharpPtr: i32 = 0;
let gHistPtr: i32 = 0;
let gOutPtr: i32 = 0;

function align4(n: i32): i32 {
  return (n + 3) & ~3;
}

function ensureMemory(endByte: i32): bool {
  const currentBytes = memory.size() << 16;
  if (endByte <= currentBytes) return true;
  const pagesNeeded = ((endByte - currentBytes) + 65535) >>> 16;
  return memory.grow(pagesNeeded) !== -1;
}

/**
 * Reserves linear memory for an RGBA frame of (width x height) and returns
 * the byte offset where the host copies RGBA pixels. Returns 0 if invalid.
 */
export function prepare(width: i32, height: i32): i32 {
  if (width <= 0 || height <= 0 || width > MAX_DIM || height > MAX_DIM) return 0;

  const pixels = width * height;
  const rgbaBytes = pixels << 2;
  const lumBytes = pixels << 2;
  const histBytes = 256 << 2;
  const outBytes = pixels * 3 + height;

  const base = align4(<i32>__heap_base);
  const lumPtr = align4(base + rgbaBytes);
  const sharpPtr = align4(lumPtr + lumBytes);
  const histPtr = align4(sharpPtr + lumBytes);
  const outPtr = align4(histPtr + histBytes);
  const endByte = outPtr + outBytes;

  if (!ensureMemory(endByte)) return 0;

  gInputPtr = base;
  gLumPtr = lumPtr;
  gSharpPtr = sharpPtr;
  gHistPtr = histPtr;
  gOutPtr = outPtr;
  return base;
}

export function outputPtr(): i32 {
  return gOutPtr;
}

@inline
function clamp255(v: f32): f32 {
  return v < 0.0 ? 0.0 : v > 255.0 ? 255.0 : v;
}

@inline
function sCurve(norm: f32, contrast: f32): f32 {
  if (contrast <= 0.05) return norm;
  if (norm < 0.5) {
    return <f32>0.5 * Mathf.pow(norm * <f32>2.0, contrast);
  }
  return <f32>1.0 - <f32>0.5 * Mathf.pow((<f32>1.0 - norm) * <f32>2.0, contrast);
}

@inline
function writeUtf8(ptr: i32, cp: i32): i32 {
  if (cp < 0x80) {
    store<u8>(ptr, <u8>cp);
    return ptr + 1;
  }
  store<u8>(ptr, <u8>(0xe0 | (cp >> 12)));
  store<u8>(ptr + 1, <u8>(0x80 | ((cp >> 6) & 0x3f)));
  store<u8>(ptr + 2, <u8>(0x80 | (cp & 0x3f)));
  return ptr + 3;
}

function fillLuminance(width: i32, height: i32, contrast: f32, invert: bool): void {
  const pixels = width * height;
  const inBase = gInputPtr;
  const lumBase = gLumPtr;
  const histBase = gHistPtr;

  for (let b = 0; b < 256; b++) store<i32>(histBase + (b << 2), 0);

  for (let i = 0; i < pixels; i++) {
    const p = inBase + (i << 2);
    const r = <f32>load<u8>(p);
    const g = <f32>load<u8>(p + 1);
    const b = <f32>load<u8>(p + 2);
    const a: f32 = <f32>load<u8>(p + 3) / <f32>255.0;

    // Perceptual luminance blended with chroma floor so vivid hues keep ink weight.
    const luma: f32 = <f32>(0.299 * r + 0.587 * g + 0.114 * b);
    const minCh: f32 = Mathf.min(r, Mathf.min(g, b));
    const inkAware: f32 = luma * <f32>0.8 + minCh * <f32>0.2;
    const blended: f32 = inkAware * a + <f32>255.0 * (<f32>1.0 - a);

    // Keep light studio paper cleanly at 255 and deep shadow void cleanly at 0.
    const clean: f32 =
      blended >= 236.0 ? <f32>255.0 : blended <= 10.0 ? <f32>0.0 : blended;
    store<f32>(lumBase + (i << 2), clean);

    const bin = <i32>clamp255(Mathf.round(clean));
    store<i32>(histBase + (bin << 2), load<i32>(histBase + (bin << 2)) + 1);
  }

  // Percentile auto-levels (1%..99%) stretch real photos to full ink-to-paper range.
  const lowCut = pixels / 100;
  const highCut = pixels - lowCut;
  let acc = 0;
  let lo: f32 = 0.0;
  let hi: f32 = 255.0;
  let foundLo = false;

  for (let b = 0; b < 256; b++) {
    acc += load<i32>(histBase + (b << 2));
    if (!foundLo && acc > lowCut) {
      lo = <f32>b;
      foundLo = true;
    }
    if (acc >= highCut) {
      hi = <f32>b;
      break;
    }
  }

  const useStretch = hi - lo >= 24.0;
  const span: f32 = useStretch ? hi - lo : <f32>255.0;
  const baseLo: f32 = useStretch ? lo : <f32>0.0;

  for (let i = 0; i < pixels; i++) {
    const raw = load<f32>(lumBase + (i << 2));
    const norm = clamp255(((raw - baseLo) * <f32>255.0) / span) / <f32>255.0;
    const curved = sCurve(norm, contrast) * <f32>255.0;
    store<f32>(lumBase + (i << 2), invert ? <f32>255.0 - curved : curved);
  }

  // 3x3 unsharp mask crispens wings, silhouettes, and fine detail before quantization.
  if (width >= 3 && height >= 3) {
    const sharpBase = gSharpPtr;
    const amount: f32 = 0.38;
    for (let y = 0; y < height; y++) {
      const y0 = y > 0 ? y - 1 : 0;
      const y2 = y + 1 < height ? y + 1 : height - 1;
      for (let x = 0; x < width; x++) {
        const x0 = x > 0 ? x - 1 : 0;
        const x2 = x + 1 < width ? x + 1 : width - 1;
        const center = load<f32>(lumBase + ((y * width + x) << 2));
        if (center <= 1.0 || center >= 254.0) {
          store<f32>(sharpBase + ((y * width + x) << 2), center);
          continue;
        }
        const neighbors =
          load<f32>(lumBase + ((y0 * width + x) << 2)) +
          load<f32>(lumBase + ((y2 * width + x) << 2)) +
          load<f32>(lumBase + ((y * width + x0) << 2)) +
          load<f32>(lumBase + ((y * width + x2) << 2));
        const blur = (center * <f32>4.0 + neighbors) * <f32>0.125;
        store<f32>(sharpBase + ((y * width + x) << 2), clamp255(center + (center - blur) * amount));
      }
    }
    for (let i = 0; i < pixels; i++) {
      store<f32>(lumBase + (i << 2), load<f32>(sharpBase + (i << 2)));
    }
  }
}

@inline
function diffuse(lumBase: i32, width: i32, height: i32, x: i32, y: i32, err: f32): void {
  if (x + 1 < width) {
    const idx = (y * width + (x + 1)) << 2;
    store<f32>(lumBase + idx, load<f32>(lumBase + idx) + err * <f32>0.4375);
  }
  if (y + 1 < height) {
    const nextRow = (y + 1) * width;
    if (x > 0) {
      const idx = (nextRow + (x - 1)) << 2;
      store<f32>(lumBase + idx, load<f32>(lumBase + idx) + err * <f32>0.1875);
    }
    const down = (nextRow + x) << 2;
    store<f32>(lumBase + down, load<f32>(lumBase + down) + err * <f32>0.3125);
    if (x + 1 < width) {
      const idx = (nextRow + (x + 1)) << 2;
      store<f32>(lumBase + idx, load<f32>(lumBase + idx) + err * <f32>0.0625);
    }
  }
}

function convertBraille(width: i32, height: i32, dither: bool): i32 {
  const lumBase = gLumPtr;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) << 2;
      const oldVal = clamp255(load<f32>(lumBase + idx));
      const newVal: f32 = oldVal < 128.0 ? 0.0 : 255.0;
      store<f32>(lumBase + idx, newVal);
      if (dither) diffuse(lumBase, width, height, x, y, oldVal - newVal);
    }
  }

  let out = gOutPtr;
  const cols = width >> 1;
  const rows = height >> 2;

  for (let cy = 0; cy < rows; cy++) {
    const py0 = cy << 2;
    for (let cx = 0; cx < cols; cx++) {
      const px0 = cx << 1;
      let mask: i32 = 0;
      for (let dy = 0; dy < 4; dy++) {
        const rowOff = (py0 + dy) * width + px0;
        if (load<f32>(lumBase + (rowOff << 2)) < 128.0) {
          mask |= unchecked(BRAILLE_BITS[dy << 1]);
        }
        if (load<f32>(lumBase + ((rowOff + 1) << 2)) < 128.0) {
          mask |= unchecked(BRAILLE_BITS[(dy << 1) | 1]);
        }
      }
      out = writeUtf8(out, 0x2800 | mask);
    }
    if (cy + 1 < rows) {
      store<u8>(out, 0x0a);
      out++;
    }
  }

  return out - gOutPtr;
}

function convertBlocks(width: i32, height: i32, dither: bool): i32 {
  const lumBase = gLumPtr;
  const levels = RAMP_BLOCKS.length;
  const maxIdx: f32 = <f32>(levels - 1);
  const step: f32 = <f32>255.0 / maxIdx;
  let out = gOutPtr;

  // Ordered Bayer 4x4 halftone yields clean print-like shade planes without random speckling.
  for (let y = 0; y < height; y++) {
    const by = (y & 3) << 2;
    for (let x = 0; x < width; x++) {
      const val = clamp255(load<f32>(lumBase + ((y * width + x) << 2)));
      const offset: f32 =
        dither && val > 1.0 && val < 254.0 ? unchecked(BAYER_4X4[by | (x & 3)]) * step : <f32>0.0;
      const adjusted = clamp255(val + offset);
      const level = <i32>Mathf.round((adjusted * maxIdx) / <f32>255.0);
      const clamped = level < 0 ? 0 : level >= levels ? levels - 1 : level;
      out = writeUtf8(out, <i32>unchecked(RAMP_BLOCKS[clamped]));
    }
    if (y + 1 < height) {
      store<u8>(out, 0x0a);
      out++;
    }
  }

  return out - gOutPtr;
}

function convertEdges(width: i32, height: i32, dither: bool): i32 {
  const lumBase = gLumPtr;
  const sharpBase = gSharpPtr;

  // Sculpt forms with Sobel edge energy blended into tonal relief.
  for (let y = 0; y < height; y++) {
    const y0 = y > 0 ? y - 1 : 0;
    const y2 = y + 1 < height ? y + 1 : height - 1;
    for (let x = 0; x < width; x++) {
      const x0 = x > 0 ? x - 1 : 0;
      const x2 = x + 1 < width ? x + 1 : width - 1;

      const tl = load<f32>(lumBase + ((y0 * width + x0) << 2));
      const t = load<f32>(lumBase + ((y0 * width + x) << 2));
      const tr = load<f32>(lumBase + ((y0 * width + x2) << 2));
      const l = load<f32>(lumBase + ((y * width + x0) << 2));
      const c = load<f32>(lumBase + ((y * width + x) << 2));
      const r = load<f32>(lumBase + ((y * width + x2) << 2));
      const bl = load<f32>(lumBase + ((y2 * width + x0) << 2));
      const b = load<f32>(lumBase + ((y2 * width + x) << 2));
      const br = load<f32>(lumBase + ((y2 * width + x2) << 2));

      const gx = -tl - <f32>2.0 * l - bl + tr + <f32>2.0 * r + br;
      const gy = -tl - <f32>2.0 * t - tr + bl + <f32>2.0 * b + br;
      const edge = clamp255(Mathf.sqrt(gx * gx + gy * gy) * <f32>0.42);

      // Pure background stays untouched void; active forms get sculpted edge relief.
      const sculpted = c >= 250.0 ? <f32>255.0 : clamp255(c * <f32>0.85 - edge * <f32>0.65);
      store<f32>(sharpBase + ((y * width + x) << 2), sculpted);
    }
  }

  const pixels = width * height;
  for (let i = 0; i < pixels; i++) {
    store<f32>(lumBase + (i << 2), load<f32>(sharpBase + (i << 2)));
  }

  return convertRamp(width, height, MODE_EDGES, dither);
}

function convertRamp(width: i32, height: i32, mode: i32, dither: bool): i32 {
  const lumBase = gLumPtr;
  const levels =
    mode === MODE_EDGES
      ? RAMP_EDGES.length
      : mode === MODE_MATRIX
        ? RAMP_MATRIX.length
        : RAMP_STANDARD.length;
  const maxIdx: f32 = <f32>(levels - 1);
  const step: f32 = <f32>255.0 / maxIdx;
  let out = gOutPtr;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const off = (y * width + x) << 2;
      const oldVal = clamp255(load<f32>(lumBase + off));
      const level = <i32>Mathf.round((oldVal * maxIdx) / <f32>255.0);
      const clamped = level < 0 ? 0 : level >= levels ? levels - 1 : level;

      if (dither && oldVal > 1.0 && oldVal < 254.0) {
        const quantized: f32 = <f32>clamped * step;
        diffuse(lumBase, width, height, x, y, oldVal - quantized);
      }

      const cp: i32 =
        mode === MODE_EDGES
          ? RAMP_EDGES.charCodeAt(clamped)
          : mode === MODE_MATRIX
            ? RAMP_MATRIX.charCodeAt(clamped)
            : RAMP_STANDARD.charCodeAt(clamped);
      out = writeUtf8(out, cp);
    }
    if (y + 1 < height) {
      store<u8>(out, 0x0a);
      out++;
    }
  }

  return out - gOutPtr;
}

/**
 * Converts prepared RGBA pixels into UTF-8 text at outputPtr().
 * Returns output byte length.
 */
export function convert(
  width: i32,
  height: i32,
  mode: i32,
  invert: i32,
  dither: i32,
  contrast: f32,
): i32 {
  if (width <= 0 || height <= 0 || width > MAX_DIM || height > MAX_DIM || gInputPtr === 0) {
    return 0;
  }

  const safeContrast: f32 = contrast < 0.4 ? <f32>0.4 : contrast > 3.0 ? <f32>3.0 : contrast;
  fillLuminance(width, height, safeContrast, invert !== 0);

  if (mode === MODE_BRAILLE) {
    if (width < 2 || height < 4) return 0;
    return convertBraille(width, height, dither !== 0);
  }
  if (mode === MODE_BLOCKS) {
    return convertBlocks(width, height, dither !== 0);
  }
  if (mode === MODE_EDGES) {
    return convertEdges(width, height, dither !== 0);
  }
  return convertRamp(width, height, mode, dither !== 0);
}
