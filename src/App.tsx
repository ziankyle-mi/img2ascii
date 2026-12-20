import { For, Show, createEffect, createSignal, onCleanup, onMount } from "solid-js";
import {
  COLS_MAX,
  COLS_MIN,
  type LoadedImage,
  MODES,
  type Mode,
  clampCols,
  convertToAscii,
  decodeImage,
  downloadPng,
  downloadTxt,
  releaseImage,
} from "./ascii";

export default function App() {
  const [image, setImage] = createSignal<LoadedImage | null>(null);
  const [mode, setMode] = createSignal<Mode>("braille");
  const [cols, setCols] = createSignal(80);
  const [invert, setInvert] = createSignal(false);
  const [dither, setDither] = createSignal(true);
  const [ascii, setAscii] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [dragging, setDragging] = createSignal(false);
  const [copied, setCopied] = createSignal(false);
  const [fontSize, setFontSize] = createSignal(11);

  let fileInputRef: HTMLInputElement | undefined;
  let outputPaneRef: HTMLElement | undefined;
  let preRef: HTMLPreElement | undefined;
  let copyTimer: number | undefined;
  let activeRun = 0;
  let disposed = false;

  async function loadBlob(blob: Blob, name: string) {
    setError(null);
    try {
      const next = await decodeImage(blob, name);
      if (disposed) {
        releaseImage(next);
        return;
      }
      const prev = image();
      setImage(next);
      releaseImage(prev);
    } catch (err) {
      if (!disposed) setError(err instanceof Error ? err.message : "Could not load image.");
    }
  }

  function fitAsciiFont() {
    const pane = outputPaneRef;
    const pre = preRef;
    if (!pane || !pre || !ascii()) return;

    const current = fontSize();
    const measuredW = pre.scrollWidth;
    const measuredH = pre.scrollHeight;
    if (measuredW <= 0 || measuredH <= 0 || current <= 0) return;

    const padX = pane.clientWidth < 480 ? 32 : 84;
    const padY = pane.clientHeight < 360 ? 28 : 76;
    const availW = Math.max(120, pane.clientWidth - padX);
    const availH = Math.max(100, pane.clientHeight - padY);

    // Scale from actual rendered glyph metrics (handles system Braille fallbacks accurately).
    const scale = Math.min(availW / measuredW, availH / measuredH);
    const fitted = Math.max(4, Math.min(13.5, current * scale));
    const rounded = Math.floor(fitted * 10) / 10;
    if (Math.abs(rounded - current) >= 0.1) setFontSize(rounded);
  }

  // Re-run WASM conversion whenever image or parameters change.
  createEffect(() => {
    const img = image();
    const currentMode = mode();
    const currentCols = cols();
    const currentInvert = invert();
    const currentDither = dither();
    if (!img) return;

    const runId = ++activeRun;
    setBusy(true);

    convertToAscii(img.bitmap, {
      mode: currentMode,
      cols: currentCols,
      invert: currentInvert,
      dither: currentDither,
    })
      .then((text) => {
        if (runId !== activeRun) return;
        setAscii(text);
        setError(null);
        setBusy(false);
        requestAnimationFrame(fitAsciiFont);
      })
      .catch((err) => {
        if (runId !== activeRun) return;
        setBusy(false);
        setError(err instanceof Error ? err.message : "Conversion failed.");
      });
  });

  onMount(() => {
    // Load the built-in studio banana sample so the first render is immediately live.
    fetch(`${import.meta.env.BASE_URL}banana.jpg`)
      .then((res) => (res.ok ? res.blob() : Promise.reject(new Error("Sample missing"))))
      .then((blob) => loadBlob(blob, "banana.jpg"))
      .catch(() => {
        // Stay gracefully in empty drop state if sample is absent.
      });

    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of items) {
        if (item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (file) {
            e.preventDefault();
            void loadBlob(file, file.name || "pasted.png");
            return;
          }
        }
      }
    };

    window.addEventListener("paste", onPaste);

    const observer = new ResizeObserver(fitAsciiFont);
    if (outputPaneRef) observer.observe(outputPaneRef);
    document.fonts?.ready.then(() => {
      if (!disposed) fitAsciiFont();
    });

    onCleanup(() => {
      disposed = true;
      window.removeEventListener("paste", onPaste);
      observer.disconnect();
      if (copyTimer) window.clearTimeout(copyTimer);
      releaseImage(image());
    });
  });

  function onFilePick(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    if (file) void loadBlob(file, file.name);
    input.value = "";
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer?.files?.[0];
    if (file) void loadBlob(file, file.name);
  }

  function onColsInput(e: Event) {
    const raw = (e.currentTarget as HTMLInputElement).valueAsNumber;
    if (Number.isFinite(raw) && raw >= COLS_MIN && raw <= COLS_MAX) {
      setCols(Math.round(raw));
    }
  }

  function onColsBlur(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const clamped = clampCols(input.valueAsNumber);
    setCols(clamped);
    input.value = String(clamped);
  }

  function onColsScrub(e: PointerEvent) {
    e.preventDefault();
    const startX = e.clientX;
    const startCols = cols();
    const target = e.currentTarget as HTMLElement;
    target.setPointerCapture(e.pointerId);

    const onMove = (ev: PointerEvent) => {
      const delta = Math.round((ev.clientX - startX) / 4);
      setCols(clampCols(startCols + delta));
    };
    const onUp = () => {
      target.removeEventListener("pointermove", onMove);
      target.removeEventListener("pointerup", onUp);
      target.removeEventListener("pointercancel", onUp);
    };

    target.addEventListener("pointermove", onMove);
    target.addEventListener("pointerup", onUp);
    target.addEventListener("pointercancel", onUp);
  }

  async function onCopy() {
    const text = ascii();
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      if (copyTimer) window.clearTimeout(copyTimer);
      copyTimer = window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setError("Clipboard blocked by browser permissions. Use download .txt instead.");
    }
  }

  function onModeKeyDown(e: KeyboardEvent, index: number) {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    const next = (index + (e.key === "ArrowRight" ? 1 : -1) + MODES.length) % MODES.length;
    setMode(MODES[next]);
    const buttons = (e.currentTarget as HTMLElement).parentElement?.querySelectorAll("button");
    (buttons?.[next] as HTMLButtonElement | undefined)?.focus();
  }

  const hasOutput = () => ascii().length > 0;
  const sourceName = () => image()?.name ?? "ascii";

  return (
    <div class="shell">
      <header class="topbar">
        <h1 class="brand">img2ascii</h1>
        <nav class="modes" role="tablist" aria-label="Character mode">
          <For each={MODES}>
            {(item, index) => (
              <>
                <Show when={index() > 0}>
                  <span class="dot" aria-hidden="true">
                    ·
                  </span>
                </Show>
                <button
                  type="button"
                  role="tab"
                  class="mode-tab"
                  aria-selected={mode() === item}
                  tabindex={mode() === item ? 0 : -1}
                  onClick={() => setMode(item)}
                  onKeyDown={(e) => onModeKeyDown(e, index())}
                >
                  {item}
                </button>
              </>
            )}
          </For>
        </nav>
      </header>

      <main class="stage">
        <section
          class="pane pane-input"
          classList={{ "is-dragging": dragging() }}
          aria-label="Source image drop zone"
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
          }}
          onDrop={onDrop}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            class="sr-only"
            aria-label="Choose an image file"
            onChange={onFilePick}
          />

          <button
            type="button"
            class="drop-trigger"
            onClick={() => fileInputRef?.click()}
            aria-label={
              image()
                ? `Replace ${image()?.name}. Click, drop, or paste an image.`
                : "Choose, drop, or paste an image."
            }
          >
            <div class="drop-frame">
              <span class="corner tl" aria-hidden="true" />
              <span class="corner tr" aria-hidden="true" />
              <span class="corner bl" aria-hidden="true" />
              <span class="corner br" aria-hidden="true" />

              <Show
                when={image()}
                fallback={
                  <span class="empty-prompt">
                    drop, paste, or click
                    <br />
                    to load an image
                  </span>
                }
              >
                {(img) => (
                  <img
                    class="preview-img"
                    src={img().url}
                    alt={img().name}
                    width={img().width}
                    height={img().height}
                  />
                )}
              </Show>
            </div>

            <Show when={image()}>
              {(img) => (
                <div class="meta">
                  <span class="meta-name">{img().name}</span>
                  <span class="meta-dim">
                    {img().width} × {img().height}
                  </span>
                </div>
              )}
            </Show>

            <Show when={dragging()}>
              <span class="drop-hint">drop to convert</span>
            </Show>
          </button>

          <Show when={error()}>
            {(msg) => (
              <p class="error-note" role="alert">
                {msg()}
              </p>
            )}
          </Show>
        </section>

        <section
          ref={outputPaneRef}
          class="pane pane-output"
          classList={{ "is-busy": busy() }}
          aria-label="ASCII art output"
        >
          <Show
            when={hasOutput()}
            fallback={
              <p class="empty-output">{busy() ? "converting..." : "output appears here"}</p>
            }
          >
            <pre
              ref={preRef}
              class="ascii-art"
              style={{ "font-size": `${fontSize()}px` }}
              aria-label="Generated ASCII art"
            >
              {ascii()}
            </pre>
          </Show>
        </section>
      </main>

      <footer class="bottombar">
        <div class="controls">
          <div class="cols-control">
            <label
              for="cols-input"
              class="cols-label"
              title="Drag left or right to adjust columns"
              onPointerDown={onColsScrub}
            >
              cols
            </label>
            <span class="bracket" aria-hidden="true">
              [
            </span>
            <input
              id="cols-input"
              type="number"
              class="cols-input"
              min={COLS_MIN}
              max={COLS_MAX}
              step={2}
              value={cols()}
              onInput={onColsInput}
              onBlur={onColsBlur}
              aria-label="Output width in columns"
            />
            <span class="bracket" aria-hidden="true">
              ]
            </span>
          </div>

          <button
            type="button"
            class="toggle"
            aria-pressed={invert()}
            onClick={() => setInvert((v) => !v)}
          >
            invert: {invert() ? "on" : "off"}
          </button>

          <button
            type="button"
            class="toggle"
            aria-pressed={dither()}
            onClick={() => setDither((v) => !v)}
          >
            dither: {dither() ? "on" : "off"}
          </button>
        </div>

        <div class="actions">
          <span class="sr-only" aria-live="polite">
            {copied() ? "ASCII copied to clipboard" : ""}
          </span>
          <button type="button" class="action" disabled={!hasOutput()} onClick={onCopy}>
            {copied() ? "[copied]" : "[copy]"}
          </button>
          <button
            type="button"
            class="action"
            disabled={!hasOutput()}
            onClick={() => downloadTxt(ascii(), sourceName())}
          >
            [download .txt]
          </button>
          <button
            type="button"
            class="action"
            disabled={!hasOutput()}
            onClick={() => downloadPng(ascii(), sourceName())}
          >
            [download .png]
          </button>
        </div>
      </footer>
    </div>
  );
}
