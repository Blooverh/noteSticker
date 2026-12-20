/**
 * Pure helpers for the session-only PDF pane.
 *
 * Zoom semantics: a zoom factor of 1 means "100%", i.e. exactly
 * fit-to-pane-width. Factors above/below 1 scale relative to that
 * fit width, so page rendering always derives from the current pane
 * width (`fitWidth * zoomFactor`). Factors are clamped to
 * [PDF_ZOOM_MIN_FACTOR, PDF_ZOOM_MAX_FACTOR] (50%–250% of fit width).
 */

export const PDF_ZOOM_MIN_FACTOR = 0.5;
export const PDF_ZOOM_MAX_FACTOR = 2.5;
export const PDF_ZOOM_DEFAULT_FACTOR = 1;
/** Multiplicative step for zoom +/-: in multiplies by this, out divides. */
export const PDF_ZOOM_STEP_FACTOR = 1.25;

export const PDF_PANE_MIN_PERCENT = 25;
export const PDF_PANE_MAX_PERCENT = 75;
export const PDF_PANE_DEFAULT_PERCENT = 50;

function isByte(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= 255
  );
}

/**
 * Coerce a `read_pdf` result into bytes for pdf.js.
 *
 * The backend contract is `number[]` of raw bytes; an `ArrayBuffer`
 * or a `Uint8Array` are also accepted defensively. Anything else
 * (including arrays with non-byte entries) throws a TypeError.
 *
 * Note: pdf.js transfers ownership of a passed `Uint8Array` to its
 * worker, detaching the caller's buffer. A `number[]` input always
 * produces a fresh array here; `Uint8Array`/`ArrayBuffer` inputs are
 * passed through without copying (the only caller fetches fresh
 * bytes on every open, so detaching is harmless).
 */
export function toPdfBytes(input: unknown): Uint8Array {
  if (input instanceof Uint8Array) {
    return input;
  }
  if (input instanceof ArrayBuffer) {
    return new Uint8Array(input);
  }
  if (Array.isArray(input)) {
    for (const entry of input) {
      if (!isByte(entry)) {
        throw new TypeError(
          "toPdfBytes: expected an array of bytes (integers 0-255)",
        );
      }
    }
    return Uint8Array.from(input as number[]);
  }
  throw new TypeError(
    "toPdfBytes: expected number[], ArrayBuffer, or Uint8Array",
  );
}

/**
 * Basename of a path, handling both Windows (`\`) and POSIX (`/`)
 * separators (the dialog may return either form). Trailing
 * separators are ignored; a path with no usable segment yields "".
 */
export function pdfBasename(path: string): string {
  const segments = path.split(/[\\/]/);
  for (let i = segments.length - 1; i >= 0; i--) {
    if (segments[i] !== "") return segments[i];
  }
  return "";
}

/**
 * Clamp a zoom factor to [50%, 250%] of fit-to-pane-width.
 * Non-finite input falls back to the default (100% = fit width).
 */
export function clampPdfZoom(factor: number): number {
  if (!Number.isFinite(factor)) return PDF_ZOOM_DEFAULT_FACTOR;
  return Math.min(PDF_ZOOM_MAX_FACTOR, Math.max(PDF_ZOOM_MIN_FACTOR, factor));
}

/**
 * Step a zoom factor by one 25% relative step: stepping in multiplies
 * by 1.25, stepping out divides by 1.25 (so in-then-out returns to the
 * starting factor). The result is clamped to [50%, 250%].
 */
export function stepPdfZoom(factor: number, direction: 1 | -1): number {
  const base = clampPdfZoom(factor);
  const next =
    direction > 0 ? base * PDF_ZOOM_STEP_FACTOR : base / PDF_ZOOM_STEP_FACTOR;
  return clampPdfZoom(next);
}

/**
 * Clamp a PDF pane width (percent of the editor area) to [25%, 75%].
 * Non-finite input falls back to the default (50%).
 */
export function clampPdfPanePercent(pct: number): number {
  if (!Number.isFinite(pct)) return PDF_PANE_DEFAULT_PERCENT;
  return Math.min(PDF_PANE_MAX_PERCENT, Math.max(PDF_PANE_MIN_PERCENT, pct));
}
