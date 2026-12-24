import { describe, expect, it } from "vitest";
import {
  previewRestoreAfterPdfOnOpen,
  shouldRestorePreviewAfterPdf,
  shouldSyncPreviewAfterContentSwap,
} from "./previewRestore";

describe("previewRestoreAfterPdfOnOpen", () => {
  it("remembers full preview when opening a PDF from the no-PDF state", () => {
    expect(
      previewRestoreAfterPdfOnOpen({
        pdfWasOpen: false,
        layout: "preview",
        remembered: false,
      }),
    ).toBe(true);
  });

  it("does not remember preview when opening a PDF from edit mode", () => {
    expect(
      previewRestoreAfterPdfOnOpen({
        pdfWasOpen: false,
        layout: "edit",
        remembered: false,
      }),
    ).toBe(false);
  });

  it("does not remember preview when opening a PDF from split mode", () => {
    expect(
      previewRestoreAfterPdfOnOpen({
        pdfWasOpen: false,
        layout: "split",
        remembered: false,
      }),
    ).toBe(false);
  });

  it("preserves the flag across a PDF-to-PDF replace instead of recapturing from the underlying edit layout", () => {
    expect(
      previewRestoreAfterPdfOnOpen({
        pdfWasOpen: true,
        layout: "edit",
        remembered: true,
      }),
    ).toBe(true);
    expect(
      previewRestoreAfterPdfOnOpen({
        pdfWasOpen: true,
        layout: "edit",
        remembered: false,
      }),
    ).toBe(false);
  });
});

describe("shouldRestorePreviewAfterPdf", () => {
  it("restores only when preview was remembered and a PDF is open", () => {
    expect(shouldRestorePreviewAfterPdf({ remembered: true, pdfOpen: true })).toBe(true);
    expect(shouldRestorePreviewAfterPdf({ remembered: true, pdfOpen: false })).toBe(false);
    expect(shouldRestorePreviewAfterPdf({ remembered: false, pdfOpen: true })).toBe(false);
    expect(shouldRestorePreviewAfterPdf({ remembered: false, pdfOpen: false })).toBe(false);
  });
});

describe("shouldSyncPreviewAfterContentSwap", () => {
  it("syncs the preview pane in preview and split layouts but never paints it in edit layout", () => {
    expect(shouldSyncPreviewAfterContentSwap("preview")).toBe(true);
    expect(shouldSyncPreviewAfterContentSwap("split")).toBe(true);
    expect(shouldSyncPreviewAfterContentSwap("edit")).toBe(false);
  });
});
