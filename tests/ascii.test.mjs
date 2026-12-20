import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const MODE = { standard: 0, braille: 1, blocks: 2, matrix: 3, edges: 4 };

async function loadEngine() {
  const bytes = await readFile(new URL("../public/ascii.wasm", import.meta.url));
  const { instance } = await WebAssembly.instantiate(bytes, {
    env: {
      abort() {
        throw new Error("WASM abort");
      },
    },
  });
  return instance.exports;
}

function render(
  wasm,
  width,
  height,
  rgba,
  { mode = MODE.standard, invert = 0, dither = 0, contrast = 1.2 } = {},
) {
  const ptr = wasm.prepare(width, height);
  assert.ok(ptr > 0, "prepare should return a valid pointer");
  new Uint8Array(wasm.memory.buffer, ptr, width * height * 4).set(rgba);
  const len = wasm.convert(width, height, mode, invert, dither, contrast);
  const outPtr = wasm.outputPtr();
  return new TextDecoder().decode(new Uint8Array(wasm.memory.buffer, outPtr, len));
}

function solidFrame(width, height, r, g, b, a = 255) {
  const buf = new Uint8Array(width * height * 4);
  for (let i = 0; i < buf.length; i += 4) {
    buf[i] = r;
    buf[i + 1] = g;
    buf[i + 2] = b;
    buf[i + 3] = a;
  }
  return buf;
}

test("rejects zero and oversized dimensions", async () => {
  const wasm = await loadEngine();
  assert.equal(wasm.prepare(0, 10), 0);
  assert.equal(wasm.prepare(-4, 10), 0);
  assert.equal(wasm.prepare(5000, 10), 0);
});

test("maps black, white, transparent, and inverted pixels in standard mode", async () => {
  const wasm = await loadEngine();
  assert.equal(render(wasm, 3, 2, solidFrame(3, 2, 0, 0, 0)), "@@@\n@@@");
  assert.equal(render(wasm, 3, 2, solidFrame(3, 2, 247, 246, 242)), "   \n   ");
  assert.equal(render(wasm, 2, 1, solidFrame(2, 1, 0, 0, 0, 0)), "  ");
  assert.equal(render(wasm, 2, 1, solidFrame(2, 1, 0, 0, 0), { invert: 1 }), "  ");
  assert.equal(render(wasm, 2, 1, solidFrame(2, 1, 255, 255, 255), { invert: 1 }), "@@");
});

test("packs 2x4 braille dots in exact Unicode bit order", async () => {
  const wasm = await loadEngine();
  // Full black 2x4 cell -> U+28FF (all 8 dots on).
  assert.equal(render(wasm, 2, 4, solidFrame(2, 4, 0, 0, 0), { mode: MODE.braille }), "\u28ff");
  // Light paper 2x4 cell -> U+2800 (empty braille, no stray dots even with dither on).
  assert.equal(
    render(wasm, 2, 4, solidFrame(2, 4, 247, 246, 242), { mode: MODE.braille, dither: 1 }),
    "\u2800",
  );
  // Single top-left dot + bottom-right dot -> 0x01 | 0x80 = U+2881.
  const frame = solidFrame(2, 4, 255, 255, 255);
  frame.set([0, 0, 0, 255], 0); // (0, 0) -> 0x01
  frame.set([0, 0, 0, 255], (3 * 2 + 1) * 4); // (1, 3) -> 0x80
  assert.equal(render(wasm, 2, 4, frame, { mode: MODE.braille }), "\u2881");

  // Saturated bright yellow (e.g. ripe banana) still renders visible ink dots, not blank paper.
  const yellow = render(wasm, 8, 8, solidFrame(8, 8, 240, 200, 40), {
    mode: MODE.braille,
    dither: 1,
  });
  assert.ok([...yellow].some((ch) => ch !== "\u2800" && ch !== "\n"));
});

test("supports blocks halftone, auto-levels stretch, and reuses memory safely", async () => {
  const wasm = await loadEngine();
  assert.equal(render(wasm, 2, 1, solidFrame(2, 1, 0, 0, 0), { mode: MODE.blocks }), "██");
  assert.equal(render(wasm, 2, 1, solidFrame(2, 1, 0, 0, 0), { mode: MODE.matrix }), "@@");

  // Low-contrast gradient (60..190) stretches to full solid ink -> blank paper in blocks mode.
  const grad = new Uint8Array(16 * 4 * 4);
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 16; x++) {
      const v = Math.round(60 + (x / 15) * 130);
      const off = (y * 16 + x) * 4;
      grad[off] = v;
      grad[off + 1] = v;
      grad[off + 2] = v;
      grad[off + 3] = 255;
    }
  }
  const blockOut = render(wasm, 16, 4, grad, { mode: MODE.blocks, dither: 1 });
  assert.ok(
    blockOut.includes("█") && blockOut.includes(" "),
    "auto-levels should hit full black and paper",
  );

  // Edges mode sculpts a bright shape on dark void when inverted without background noise.
  const box = solidFrame(8, 8, 0, 0, 0);
  for (let y = 2; y < 6; y++) {
    for (let x = 2; x < 6; x++) {
      box.set([255, 255, 255, 255], (y * 8 + x) * 4);
    }
  }
  const edgeOut = render(wasm, 8, 8, box, { mode: MODE.edges, invert: 1, dither: 0 });
  const edgeLines = edgeOut.split("\n");
  assert.equal(edgeLines[0], "        ", "dark background stays clean empty void");
  assert.ok(
    edgeLines[2].includes("@") || edgeLines[2].includes("%"),
    "lit shape edge sculpts densely",
  );

  const startPages = wasm.memory.buffer.byteLength;
  for (let i = 0; i < 50; i++) {
    const out = render(wasm, 60, 40, solidFrame(60, 40, 120, 120, 120), {
      mode: MODE.braille,
      dither: 1,
    });
    assert.equal(out.split("\n").length, 10);
  }
  assert.equal(wasm.memory.buffer.byteLength, startPages, "repeated runs must not leak memory");
});
