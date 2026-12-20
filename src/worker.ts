interface WasmExports {
  memory: WebAssembly.Memory;
  prepare(width: number, height: number): number;
  convert(
    width: number,
    height: number,
    mode: number,
    invert: number,
    dither: number,
    contrast: number,
  ): number;
  outputPtr(): number;
}

export interface ConvertRequest {
  id: number;
  wasmUrl: string;
  width: number;
  height: number;
  rgba: ArrayBuffer;
  mode: number;
  invert: boolean;
  dither: boolean;
  contrast: number;
}

export interface ConvertResponse {
  id: number;
  text?: string;
  error?: string;
}

const decoder = new TextDecoder();
let enginePromise: Promise<WasmExports> | null = null;

function loadEngine(wasmUrl: string): Promise<WasmExports> {
  if (!enginePromise) {
    enginePromise = fetch(wasmUrl)
      .then((res) => {
        if (!res.ok) throw new Error(`Failed to load WASM engine (${res.status})`);
        return res.arrayBuffer();
      })
      .then((buf) =>
        WebAssembly.instantiate(buf, {
          env: {
            abort() {
              throw new Error("WASM engine aborted");
            },
          },
        }),
      )
      .then(({ instance }) => instance.exports as unknown as WasmExports);
  }
  return enginePromise;
}

self.onmessage = async (event: MessageEvent<ConvertRequest>) => {
  const { id, wasmUrl, width, height, rgba, mode, invert, dither, contrast } = event.data;
  try {
    const wasm = await loadEngine(wasmUrl);
    const ptr = wasm.prepare(width, height);
    if (ptr === 0) {
      self.postMessage({
        id,
        error: "Image sample dimensions out of bounds.",
      } satisfies ConvertResponse);
      return;
    }

    new Uint8Array(wasm.memory.buffer, ptr, width * height * 4).set(new Uint8Array(rgba));
    const byteLen = wasm.convert(width, height, mode, invert ? 1 : 0, dither ? 1 : 0, contrast);
    const outPtr = wasm.outputPtr();
    const text = decoder.decode(new Uint8Array(wasm.memory.buffer, outPtr, byteLen));

    self.postMessage({ id, text } satisfies ConvertResponse);
  } catch (err) {
    // Reset failed init so a retry can recover.
    enginePromise = null;
    const message = err instanceof Error ? err.message : "Conversion failed.";
    self.postMessage({ id, error: message } satisfies ConvertResponse);
  }
};
