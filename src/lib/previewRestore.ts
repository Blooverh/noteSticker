/**
 * Pure decisions for keeping the rendered preview in step with the
 * editor when content changes programmatically (note switches and
 * clean external reloads) and when a PDF temporarily replaces the
 * full-preview layout.
 *
 * The PDF rule is deliberately separate from the preview layout
 * itself: while a PDF is open the underlying layout stays "edit"
 * (PDF and preview/split are mutually exclusive), so a boolean
 * "remembered" flag records that full preview was active when the
 * PDF was opened from the no-PDF state. Opening another PDF while
 * one is already open must preserve that flag, never recapture it
 * from the underlying "edit" layout.
 */
export type PreviewLayoutMode = "edit" | "preview" | "split";

/**
 * The remembered-restore flag to store when a PDF open begins.
 * Captured only when opening from the no-PDF state: full preview
 * remembers `true`; edit and split remember `false`. A PDF→PDF
 * replace (a PDF is already open) preserves the existing flag.
 */
export function previewRestoreAfterPdfOnOpen(input: {
  pdfWasOpen: boolean;
  layout: PreviewLayoutMode;
  remembered: boolean;
}): boolean {
  if (input.pdfWasOpen) return input.remembered;
  return input.layout === "preview";
}

/**
 * Whether opening a note should close the PDF and restore full
 * preview. Both the remembered flag and an actually-open PDF are
 * required, so a stale flag can never resurrect preview on its own
 * (manual PDF closes clear the flag; see `closePdf` in main.ts).
 */
export function shouldRestorePreviewAfterPdf(input: {
  remembered: boolean;
  pdfOpen: boolean;
}): boolean {
  return input.remembered && input.pdfOpen;
}

/**
 * Whether a programmatic editor-content swap must re-render the
 * preview pane immediately. Full preview gets no re-render from the
 * editor change listener (only split is debounced there), so both
 * non-edit layouts sync here; edit mode never paints preview.
 */
export function shouldSyncPreviewAfterContentSwap(
  layout: PreviewLayoutMode,
): boolean {
  return layout !== "edit";
}
