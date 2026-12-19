import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ACCENT_THEMES,
  debounce,
  deriveTitle,
  filterNotes,
  normalizeAccentTheme,
  sortNotes,
  toSafeFilename,
  wordCount,
  type NoteSummary,
} from "./notes";

const note = (over: Partial<NoteSummary> = {}): NoteSummary => ({
  filename: "a.md",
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

describe("deriveTitle", () => {
  it("prefers the first heading", () => {
    expect(deriveTitle("# Shopping list\n\nmilk", "x.md")).toBe("Shopping list");
  });

  it("falls back to the first non-empty line", () => {
    expect(deriveTitle("\n\n  plain title  \nbody", "x.md")).toBe("plain title");
  });

  it("falls back to the filename stem for empty content", () => {
    expect(deriveTitle("", "2026-01-01-120000.md")).toBe("2026-01-01-120000");
    expect(deriveTitle("   \n", "note.md")).toBe("note");
  });

  it("truncates very long titles", () => {
    const title = deriveTitle("x".repeat(200), "a.md");
    expect(title.length).toBeLessThanOrEqual(80);
    expect(title.endsWith("…")).toBe(true);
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

  it("rejects empty results", () => {
    expect(toSafeFilename("   ")).toBeNull();
    expect(toSafeFilename("..")).toBeNull();
    expect(toSafeFilename("...")).toBeNull();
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
