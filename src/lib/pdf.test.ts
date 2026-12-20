import { describe, expect, it } from "vitest";
import {
  PDF_PANE_DEFAULT_PERCENT,
  PDF_PANE_MAX_PERCENT,
  PDF_PANE_MIN_PERCENT,
  PDF_ZOOM_DEFAULT_FACTOR,
  PDF_ZOOM_MAX_FACTOR,
  PDF_ZOOM_MIN_FACTOR,
  clampPdfPanePercent,
  clampPdfZoom,
  pdfBasename,
  stepPdfZoom,
  toPdfBytes,
} from "./pdf";

describe("toPdfBytes", () => {
  it("converts a number[] of bytes", () => {
    const bytes = toPdfBytes([0, 37, 80, 68, 70, 255]);
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect([...bytes]).toEqual([0, 37, 80, 68, 70, 255]);
  });

  it("accepts an empty number[]", () => {
    expect([...toPdfBytes([])]).toEqual([]);
  });

  it("wraps an ArrayBuffer", () => {
    const buffer = new Uint8Array([1, 2, 3]).buffer;
    const bytes = toPdfBytes(buffer);
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect([...bytes]).toEqual([1, 2, 3]);
  });

  it("passes a Uint8Array through unchanged", () => {
    const input = new Uint8Array([9, 8, 7]);
    const bytes = toPdfBytes(input);
    expect([...bytes]).toEqual([9, 8, 7]);
    expect(bytes).toBe(input);
  });

  it("throws for non-byte inputs", () => {
    expect(() => toPdfBytes(null)).toThrow(TypeError);
    expect(() => toPdfBytes(undefined)).toThrow(TypeError);
    expect(() => toPdfBytes("not-bytes")).toThrow(TypeError);
    expect(() => toPdfBytes(42)).toThrow(TypeError);
    expect(() => toPdfBytes({ 0: 1, length: 1 })).toThrow(TypeError);
    // Other typed arrays are not part of the contract.
    expect(() => toPdfBytes(new Int8Array([1]))).toThrow(TypeError);
  });

  it("throws for arrays with non-byte entries", () => {
    expect(() => toPdfBytes([0, 256])).toThrow(TypeError);
    expect(() => toPdfBytes([-1])).toThrow(TypeError);
    expect(() => toPdfBytes([1.5])).toThrow(TypeError);
    expect(() => toPdfBytes([Number.NaN])).toThrow(TypeError);
    expect(() => toPdfBytes(["1"])).toThrow(TypeError);
    expect(() => toPdfBytes([null])).toThrow(TypeError);
  });
});

describe("pdfBasename", () => {
  it("handles Windows paths", () => {
    expect(pdfBasename("C:\\Users\\diogo\\report.pdf")).toBe("report.pdf");
    expect(pdfBasename("\\\\server\\share\\a b.pdf")).toBe("a b.pdf");
  });

  it("handles POSIX paths", () => {
    expect(pdfBasename("/home/diogo/report.pdf")).toBe("report.pdf");
  });

  it("handles mixed separators", () => {
    expect(pdfBasename("C:\\Users/diogo\\papers/report.pdf")).toBe(
      "report.pdf",
    );
  });

  it("returns a bare filename unchanged", () => {
    expect(pdfBasename("report.pdf")).toBe("report.pdf");
  });

  it("ignores trailing separators", () => {
    expect(pdfBasename("C:\\folder\\")).toBe("folder");
    expect(pdfBasename("/home/diogo/")).toBe("diogo");
  });

  it("returns empty string when there is no usable segment", () => {
    expect(pdfBasename("")).toBe("");
    expect(pdfBasename("/")).toBe("");
    expect(pdfBasename("\\\\")).toBe("");
  });
});

describe("clampPdfZoom", () => {
  it("passes in-range factors through", () => {
    expect(clampPdfZoom(1)).toBe(1);
    expect(clampPdfZoom(0.75)).toBe(0.75);
    expect(clampPdfZoom(2)).toBe(2);
  });

  it("clamps to 50% and 250%", () => {
    expect(PDF_ZOOM_MIN_FACTOR).toBe(0.5);
    expect(PDF_ZOOM_MAX_FACTOR).toBe(2.5);
    expect(clampPdfZoom(0.1)).toBe(0.5);
    expect(clampPdfZoom(0)).toBe(0.5);
    expect(clampPdfZoom(-3)).toBe(0.5);
    expect(clampPdfZoom(10)).toBe(2.5);
  });

  it("falls back to 100% for non-finite input", () => {
    expect(PDF_ZOOM_DEFAULT_FACTOR).toBe(1);
    expect(clampPdfZoom(Number.NaN)).toBe(1);
    expect(clampPdfZoom(Number.POSITIVE_INFINITY)).toBe(1);
    expect(clampPdfZoom(Number.NEGATIVE_INFINITY)).toBe(1);
  });
});

describe("stepPdfZoom", () => {
  it("steps in by 25% relative and out reverses it", () => {
    expect(stepPdfZoom(1, 1)).toBeCloseTo(1.25);
    expect(stepPdfZoom(stepPdfZoom(1, 1), -1)).toBeCloseTo(1);
    expect(stepPdfZoom(1, -1)).toBeCloseTo(0.8);
  });

  it("clamps at the bounds", () => {
    expect(stepPdfZoom(PDF_ZOOM_MAX_FACTOR, 1)).toBe(PDF_ZOOM_MAX_FACTOR);
    expect(stepPdfZoom(2.4, 1)).toBe(PDF_ZOOM_MAX_FACTOR);
    expect(stepPdfZoom(PDF_ZOOM_MIN_FACTOR, -1)).toBe(PDF_ZOOM_MIN_FACTOR);
    expect(stepPdfZoom(0.55, -1)).toBe(PDF_ZOOM_MIN_FACTOR);
  });
});

describe("clampPdfPanePercent", () => {
  it("passes in-range percents through", () => {
    expect(clampPdfPanePercent(50)).toBe(50);
    expect(clampPdfPanePercent(33.5)).toBe(33.5);
  });

  it("clamps to 25% and 75%", () => {
    expect(PDF_PANE_MIN_PERCENT).toBe(25);
    expect(PDF_PANE_MAX_PERCENT).toBe(75);
    expect(clampPdfPanePercent(0)).toBe(25);
    expect(clampPdfPanePercent(24.9)).toBe(25);
    expect(clampPdfPanePercent(100)).toBe(75);
  });

  it("falls back to 50% for non-finite input", () => {
    expect(PDF_PANE_DEFAULT_PERCENT).toBe(50);
    expect(clampPdfPanePercent(Number.NaN)).toBe(50);
    expect(clampPdfPanePercent(Number.POSITIVE_INFINITY)).toBe(50);
  });
});
