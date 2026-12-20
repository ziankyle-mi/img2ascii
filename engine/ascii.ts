// AssemblyScript WASM engine for img2ascii.
// Uses deterministic linear-memory scratch buffers (zero heap leaks across calls).

const MODE_STANDARD: i32 = 0;
const MODE_BRAILLE: i32 = 1;
const MODE_BLOCKS: i32 = 2;
const MODE_MATRIX: i32 = 3;

const MAX_DIM: i32 = 4096;

// Darkest -> lightest ramps.
const RAMP_STANDARD = "@%#*+=-:. ";
const RAMP_MATRIX = "@#8B&WM%*o+;:,. ";
const RAMP_BLOCKS: StaticArray<u16> = [0x2588, 0x2593, 0x2592, 0x2591, 0x0020];
const BRAILLE_BITS: StaticArray<u8> = [0x01, 0x08, 0x02, 0x10, 0x04, 0x20, 0x40, 0x80];

let gInputPtr: i32 = 0;
let gLumPtr: i32 = 0;
let gOutPtr: i32 = 0;

function align4(n: i32): i32 {
  return (n + 3) & ~3;
}

function ensureMemory(endByte: i32): bool {
  const currentBytes = memory.size() << 16;
  if (endByte <= currentBytes) return true;
  const pagesNeeded = ((endByte - currentBytes) + 65535) >>> 16;
  return memory.grow(pagesNeeded) != -1;
}

/**
 * Reserves linear memory for an RGBA frame of (width x height) and returns
 * the byte offset where the host should copy RGBA pixels. Returns 0 if invalid.
 */
export function prepare(width: i32, height: i32): i32 {
  if (width <= 0 || height <= 0 || width > MAX_DIM || height > MAX_DIM) return 0;

  const pixels = width * height;
  const rgbaBytes = pixels << 2;
  const lumBytes = pixels << 2;
  // Worst case: 3 bytes per char (UTF-8 blocks/braille) + newline per row.
  const outBytes = pixels * 3 + height;

  const base = align4(<i32>__heap_base);
  const lumPtr = align4(base + rgbaBytes);
  const outPtr = align4(lumPtr + lumBytes);
  const endByte = outPtr + outBytes;

  if (!ensureMemory(endByte)) return 0;

  gInputPtr = base;
  gLumPtr = lumPtr;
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

function fillLuminance(pixels: i32, invert: bool): void {
  const inBase = gInputPtr;
  const lumBase = gLumPtr;

  for (let i = 0; i < pixels; i++) {
    const p = inBase + (i << 2);
    const r = <f32>load<u8>(p);
    const g = <f32>load<u8>(p + 1);
    const b = <f32>load<u8>(p + 2);
    const a: f32 = <f32>load<u8>(p + 3) / 255.0;

    // Perceptual luminance blended with chroma floor so vivid hues (like yellow) keep crisp ink density.
    const luma: f32 = <f32>(0.299 * r + 0.587 * g + 0.114 * b);
    const minCh: f32 = Mathf.min(r, Mathf.min(g, b));
    const inkAware: f32 = luma * <f32>0.76 + minCh * <f32>0.24;
    const blended: f32 = inkAware * a + <f32>255.0 * (<f32>1.0 - a);
    // Stretch paper white-point (#F7F6F2 -> 255) and apply gentle gamma for clean tonal contrast.
    const norm: f32 = clamp255(<f32>(((blended - 6.0) * 255.0) / 234.0)) / <f32>255.0;
    const curved: f32 = Mathf.pow(norm, <f32>1.6) * <f32>255.0;
    store<f32>(lumBase + (i << 2), invert ? <f32>255.0 - curved : curved);
  }
}

@inline
function diffuse(lumBase: i32, width: i32, height: i32, x: i32, y: i32, err: f32): void {
  if (x + 1 < width) {
    const idx = (y * width + (x + 1)) << 2;
    store<f32>(lumBase + idx, load<f32>(lumBase + idx) + err * 0.4375);
  }
  if (y + 1 < height) {
    const nextRow = (y + 1) * width;
    if (x > 0) {
      const idx = (nextRow + (x - 1)) << 2;
      store<f32>(lumBase + idx, load<f32>(lumBase + idx) + err * 0.1875);
    }
    const down = (nextRow + x) << 2;
    store<f32>(lumBase + down, load<f32>(lumBase + down) + err * 0.3125);
    if (x + 1 < width) {
      const idx = (nextRow + (x + 1)) << 2;
      store<f32>(lumBase + idx, load<f32>(lumBase + idx) + err * 0.0625);
    }
  }
}

function convertBraille(width: i32, height: i32, dither: bool): i32 {
  const lumBase = gLumPtr;

  // Quantize to 1-bit ink (0) vs paper (255), with optional Floyd-Steinberg dithering.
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

function convertRamp(width: i32, height: i32, mode: i32, dither: bool): i32 {
  const lumBase = gLumPtr;
  const levels =
    mode == MODE_BLOCKS
      ? RAMP_BLOCKS.length
      : mode == MODE_MATRIX
        ? RAMP_MATRIX.length
        : RAMP_STANDARD.length;
  const maxIdx: f32 = <f32>(levels - 1);
  const step: f32 = <f32>255.0 / maxIdx;

  let out = gOutPtr;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const off = (y * width + x) << 2;
      const oldVal = clamp255(load<f32>(lumBase + off));
      const level = <i32>Mathf.round((oldVal * maxIdx) / 255.0);
      const clamped = level < 0 ? 0 : level >= levels ? levels - 1 : level;

      if (dither) {
        const quantized: f32 = <f32>clamped * step;
        diffuse(lumBase, width, height, x, y, oldVal - quantized);
      }

      const cp: i32 =
        mode == MODE_BLOCKS
          ? <i32>unchecked(RAMP_BLOCKS[clamped])
          : mode == MODE_MATRIX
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
 * Converts the RGBA pixels written at prepare()'s pointer into UTF-8 text at outputPtr().
 * Returns output byte length.
 */
export function convert(width: i32, height: i32, mode: i32, invert: i32, dither: i32): i32 {
  if (width <= 0 || height <= 0 || width > MAX_DIM || height > MAX_DIM || gInputPtr == 0) {
    return 0;
  }

  fillLuminance(width * height, invert != 0);

  if (mode == MODE_BRAILLE) {
    if (width < 2 || height < 4) return 0;
    return convertBraille(width, height, dither != 0);
  }
  return convertRamp(width, height, mode, dither != 0);
}
