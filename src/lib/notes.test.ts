import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ACCENT_THEMES,
  collapsedEntryLabels,
  debounce,
  filterNotes,
  normalizeAccentTheme,
  normalizeEditorFontSize,
  sortNotes,
  toSafeFilename,
  wordCount,
  type NoteSummary,
} from "./notes";

const note = (over: Partial<NoteSummary> = {}): NoteSummary => ({
  filename: "a.md",
  relativePath: "a.md",
  kind: "note",
  extension: "md",
  title: "Alpha",
  snippet: "first note",
  modified: 100,
  pinned: false,
  ...over,
});

describe("normalizeAccentTheme", () => {
  it("contains exactly the six supported themes", () => {
    expect([...ACCENT_THEMES]).toEqual(["yellow", "blue", "green", "purple", "rose", "teal"]);
  });

  it("returns each allowlisted theme unchanged", () => {
    for (const theme of ACCENT_THEMES) {
      expect(normalizeAccentTheme(theme)).toBe(theme);
    }
  });

  it("falls back to yellow for unknown or missing values", () => {
    expect(normalizeAccentTheme("orange")).toBe("yellow");
    expect(normalizeAccentTheme("")).toBe("yellow");
    expect(normalizeAccentTheme("Yellow")).toBe("yellow");
    expect(normalizeAccentTheme(undefined)).toBe("yellow");
    expect(normalizeAccentTheme(null)).toBe("yellow");
    expect(normalizeAccentTheme(42)).toBe("yellow");
    expect(normalizeAccentTheme({})).toBe("yellow");
    expect(normalizeAccentTheme(["blue"])).toBe("yellow");
  });
});

describe("normalizeEditorFontSize", () => {
  it("returns in-range sizes unchanged", () => {
    expect(normalizeEditorFontSize(10)).toBe(10);
    expect(normalizeEditorFontSize(15)).toBe(15);
    expect(normalizeEditorFontSize(20)).toBe(20);
  });

  it("clamps out-of-range sizes to 10..20", () => {
    expect(normalizeEditorFontSize(9)).toBe(10);
    expect(normalizeEditorFontSize(21)).toBe(20);
    expect(normalizeEditorFontSize(0)).toBe(10);
  });

  it("rounds fractional sizes", () => {
    expect(normalizeEditorFontSize(14.6)).toBe(15);
  });

  it("falls back to 15 for non-finite or non-number values", () => {
    expect(normalizeEditorFontSize(NaN)).toBe(15);
    expect(normalizeEditorFontSize(undefined)).toBe(15);
    expect(normalizeEditorFontSize("15")).toBe(15);
    expect(normalizeEditorFontSize(null)).toBe(15);
  });
});

describe("sortNotes", () => {
  it("orders pinned first, then newest first", () => {
    const notes = [
      note({ filename: "old.md", modified: 10 }),
      note({ filename: "new.md", modified: 30 }),
      note({ filename: "pinned.md", modified: 1, pinned: true }),
    ];
    expect(sortNotes(notes).map((n) => n.filename)).toEqual([
      "pinned.md",
      "new.md",
      "old.md",
    ]);
  });

  it("does not mutate the input", () => {
    const notes = [note({ modified: 1 }), note({ modified: 2 })];
    sortNotes(notes);
    expect(notes[0].modified).toBe(1);
  });
});

describe("filterNotes", () => {
  const notes = [
    note({ filename: "shopping.md", title: "Shopping", snippet: "milk eggs" }),
    note({ filename: "work.md", title: "Work plan", snippet: "roadmap" }),
  ];

  it("matches title, snippet, and filename case-insensitively", () => {
    expect(filterNotes(notes, "SHOP")).toHaveLength(1);
    expect(filterNotes(notes, "milk")).toHaveLength(1);
    expect(filterNotes(notes, "work.md")).toHaveLength(1);
  });

  it("returns all notes for an empty query", () => {
    expect(filterNotes(notes, "  ")).toHaveLength(2);
  });

  it("matches the vault-relative path, including folder names", () => {
    const entries = [
      note({
        filename: "idea.md",
        relativePath: "Projects/idea.md",
        title: "Idea",
        snippet: "",
      }),
      note({
        filename: "todo.md",
        relativePath: "todo.md",
        title: "Todo",
        snippet: "",
      }),
    ];
    expect(filterNotes(entries, "projects")).toHaveLength(1);
    expect(filterNotes(entries, "Projects/idea")).toHaveLength(1);
    expect(filterNotes(entries, "PROJECTS/IDEA.MD")).toHaveLength(1);
  });

  it("matches by extension alone", () => {
    const entries = [
      note({
        filename: "annual",
        relativePath: "archive/annual",
        kind: "pdf",
        extension: "pdf",
        title: "Annual",
        snippet: "",
      }),
      note({
        filename: "data",
        relativePath: "data",
        kind: "file",
        extension: "csv",
        title: "Data",
        snippet: "",
      }),
    ];
    expect(filterNotes(entries, "pdf").map((n) => n.filename)).toEqual(["annual"]);
    expect(filterNotes(entries, "CSV").map((n) => n.filename)).toEqual(["data"]);
  });
});

describe("collapsedEntryLabels", () => {
  it("counts per prefix in rendered order, interleaved kinds included", () => {
    const entries = [
      note({ relativePath: "a.md", kind: "note", extension: "md" }),
      note({ relativePath: "b.pdf", kind: "pdf", extension: "pdf" }),
      note({ relativePath: "c.csv", kind: "file", extension: "csv" }),
      note({ relativePath: "d.pdf", kind: "pdf", extension: "pdf" }),
      note({ relativePath: "Projects", kind: "directory", extension: "" }),
    ];
    expect(collapsedEntryLabels(entries)).toEqual([
      "MD1",
      "PDF1",
      "CSV1",
      "PDF2",
      "DIR1",
    ]);
  });

  it("increments MD and DIR counters independently", () => {
    const entries = [
      note({ relativePath: "a.md", kind: "note", extension: "md" }),
      note({ relativePath: "x.md", kind: "note", extension: "md" }),
      note({ relativePath: "One", kind: "directory", extension: "" }),
      note({ relativePath: "Two", kind: "directory", extension: "" }),
      note({ relativePath: "y.md", kind: "note", extension: "md" }),
    ];
    expect(collapsedEntryLabels(entries)).toEqual([
      "MD1",
      "MD2",
      "DIR1",
      "DIR2",
      "MD3",
    ]);
  });

  it("uses FILE for extensionless files", () => {
    const entries = [
      note({ relativePath: "LICENSE", kind: "file", extension: "" }),
      note({ relativePath: "README", kind: "file", extension: "" }),
    ];
    expect(collapsedEntryLabels(entries)).toEqual(["FILE1", "FILE2"]);
  });

  it("uses the last-segment extension for tar.gz-style names", () => {
    const entries = [
      note({
        filename: "archive.tar.gz",
        relativePath: "archive.tar.gz",
        kind: "file",
        extension: "gz",
      }),
      note({
        filename: "backup.tar.gz",
        relativePath: "backup.tar.gz",
        kind: "file",
        extension: "gz",
      }),
    ];
    expect(collapsedEntryLabels(entries)).toEqual(["GZ1", "GZ2"]);
  });

  it("sanitizes extensions to uppercase [A-Z0-9] and falls back to FILE", () => {
    const entries = [
      note({ relativePath: "a.a-b", kind: "file", extension: "a-b" }),
      note({ relativePath: "b.!!", kind: "file", extension: "!!" }),
    ];
    expect(collapsedEntryLabels(entries)).toEqual(["AB1", "FILE1"]);
  });

  it("labels .txt notes with TXT and counts per extension prefix", () => {
    const entries = [
      note({ relativePath: "a.md", kind: "note", extension: "md" }),
      note({ relativePath: "b.txt", kind: "note", extension: "txt" }),
      note({ relativePath: "c.txt", kind: "note", extension: "txt" }),
      note({ relativePath: "d.md", kind: "note", extension: "md" }),
      note({ relativePath: "e", kind: "note", extension: "" }),
    ];
    expect(collapsedEntryLabels(entries)).toEqual([
      "MD1",
      "TXT1",
      "TXT2",
      "MD2",
      "MD3",
    ]);
  });

  it("returns an empty array for no entries", () => {
    expect(collapsedEntryLabels([])).toEqual([]);
  });
});

describe("toSafeFilename", () => {
  it("adds .md and strips illegal characters", () => {
    expect(toSafeFilename("my note")).toBe("my note.md");
    expect(toSafeFilename('a:b*c?"d')).toBe("a-b-c--d.md");
    expect(toSafeFilename("already.md")).toBe("already.md");
  });

  it("strips directory components", () => {
    expect(toSafeFilename("../evil/name")).toBe("name.md");
    expect(toSafeFilename("C:\\notes\\todo")).toBe("todo.md");
  });

  it("preserves a non-markdown extension when one is supplied", () => {
    expect(toSafeFilename("todo", "txt")).toBe("todo.txt");
    expect(toSafeFilename("todo.txt", "txt")).toBe("todo.txt");
    expect(toSafeFilename("todo.TXT", ".TXT")).toBe("todo.txt");
    expect(toSafeFilename("my note", "txt")).toBe("my note.txt");
    expect(toSafeFilename("a".repeat(150), "txt")).toBe(`${"a".repeat(100)}.txt`);
  });

  it("rejects empty results", () => {
    expect(toSafeFilename("   ")).toBeNull();
    expect(toSafeFilename("..")).toBeNull();
    expect(toSafeFilename("...")).toBeNull();
    expect(toSafeFilename(".txt", "txt")).toBeNull();
  });
});

describe("wordCount", () => {
  it("counts words and handles empty content", () => {
    expect(wordCount("")).toBe(0);
    expect(wordCount("  hello   brave\nnew world ")).toBe(4);
  });
});

describe("debounce", () => {
  afterEach(() => vi.useRealTimers());

  it("fires once after the quiet period with the latest args", () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    const debounced = debounce(fn, 200);
    debounced("a");
    debounced("b");
    vi.advanceTimersByTime(199);
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(fn).toHaveBeenCalledWith("b");
  });

  it("cancel prevents the pending call", () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    const debounced = debounce(fn, 100);
    debounced();
    debounced.cancel();
    vi.advanceTimersByTime(1000);
    expect(fn).not.toHaveBeenCalled();
  });
});
