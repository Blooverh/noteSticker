import { describe, expect, it } from "vitest";
import {
  buildNewFileName,
  formatFileTypeLabel,
  normalizeFileTypeExtension,
  parseFileTypeOptions,
  type FileTypeOption,
} from "./fileTypes";

const OPTIONS: FileTypeOption[] = [
  { extension: "md", label: "Markdown" },
  { extension: "txt", label: "Plain text" },
];

describe("normalizeFileTypeExtension", () => {
  it("lowercases and strips leading dots and whitespace", () => {
    expect(normalizeFileTypeExtension("md")).toBe("md");
    expect(normalizeFileTypeExtension(".TXT")).toBe("txt");
    expect(normalizeFileTypeExtension("  .Md  ")).toBe("md");
  });
});

describe("formatFileTypeLabel", () => {
  it("formats label plus extension", () => {
    expect(formatFileTypeLabel({ extension: "md", label: "Markdown" })).toBe(
      "Markdown (.md)",
    );
    expect(formatFileTypeLabel({ extension: "txt", label: "Plain text" })).toBe(
      "Plain text (.txt)",
    );
  });

  it("falls back to the uppercase extension when the label is missing", () => {
    expect(formatFileTypeLabel({ extension: "txt", label: "  " })).toBe(
      "TXT (.txt)",
    );
    expect(formatFileTypeLabel({ extension: ".MD", label: "Markdown" })).toBe(
      "Markdown (.md)",
    );
  });
});

describe("parseFileTypeOptions", () => {
  it("keeps valid options in order and normalizes fields", () => {
    expect(
      parseFileTypeOptions([
        { extension: ".MD", label: " Markdown " },
        { extension: "txt", label: "Plain text" },
      ]),
    ).toEqual([
      { extension: "md", label: "Markdown" },
      { extension: "txt", label: "Plain text" },
    ]);
  });

  it("falls back to the uppercase extension for a missing label", () => {
    expect(parseFileTypeOptions([{ extension: "md" }])).toEqual([
      { extension: "md", label: "MD" },
    ]);
  });

  it("drops malformed, invalid and duplicate entries", () => {
    expect(
      parseFileTypeOptions([
        null,
        "md",
        { extension: "md", label: "Markdown" },
        { extension: "MD", label: "Duplicate" },
        { extension: "t xt", label: "Bad" },
        { extension: "txt", label: 42 },
        { extension: "", label: "Empty" },
      ]),
    ).toEqual([
      { extension: "md", label: "Markdown" },
      { extension: "txt", label: "TXT" },
    ]);
  });

  it("returns an empty list for non-array values", () => {
    expect(parseFileTypeOptions(null)).toEqual([]);
    expect(parseFileTypeOptions("md")).toEqual([]);
    expect(parseFileTypeOptions({ extension: "md", label: "Markdown" })).toEqual([]);
  });
});

describe("buildNewFileName", () => {
  it("appends the lowercase selected extension", () => {
    expect(buildNewFileName("my note", "md", OPTIONS)).toBe("my note.md");
    expect(buildNewFileName("todo", "TXT", OPTIONS)).toBe("todo.txt");
    expect(buildNewFileName("todo", ".txt", OPTIONS)).toBe("todo.txt");
  });

  it("sanitizes illegal characters, control characters and whitespace", () => {
    expect(buildNewFileName('a:b*c?"d', "md", OPTIONS)).toBe("a-b-c--d.md");
    expect(buildNewFileName("a\u0000b\tc\u007fd", "txt", OPTIONS)).toBe("abcd.txt");
    expect(buildNewFileName("  hello   brave\n  world  ", "md", OPTIONS)).toBe(
      "hello brave world.md",
    );
  });

  it("strips directory components", () => {
    expect(buildNewFileName("../evil/name", "md", OPTIONS)).toBe("name.md");
    expect(buildNewFileName("C:\\notes\\todo", "txt", OPTIONS)).toBe("todo.txt");
    expect(buildNewFileName("folder/", "md", OPTIONS)).toBeNull();
  });

  it("trims trailing dots and rejects empty or dot-only stems", () => {
    expect(buildNewFileName("notes...", "md", OPTIONS)).toBe("notes.md");
    expect(buildNewFileName("notes...", "txt", OPTIONS)).toBe("notes.txt");
    expect(buildNewFileName("   ", "md", OPTIONS)).toBeNull();
    expect(buildNewFileName(".", "md", OPTIONS)).toBeNull();
    expect(buildNewFileName("..", "md", OPTIONS)).toBeNull();
    expect(buildNewFileName("...", "txt", OPTIONS)).toBeNull();
    expect(buildNewFileName(".md", "md", OPTIONS)).toBeNull();
    expect(buildNewFileName("..txt", "txt", OPTIONS)).toBeNull();
  });

  it("truncates the stem to 100 characters", () => {
    expect(buildNewFileName("a".repeat(150), "txt", OPTIONS)).toBe(
      `${"a".repeat(100)}.txt`,
    );
    expect(buildNewFileName(`${"a".repeat(150)}.md`, "txt", OPTIONS)).toBe(
      `${"a".repeat(100)}.txt`,
    );
  });

  it("does not double the selected extension (case-insensitive)", () => {
    expect(buildNewFileName("notes.md", "md", OPTIONS)).toBe("notes.md");
    expect(buildNewFileName("notes.MD", "md", OPTIONS)).toBe("notes.md");
    expect(buildNewFileName("notes.txt", "txt", OPTIONS)).toBe("notes.txt");
    expect(buildNewFileName("notes.TxT", "txt", OPTIONS)).toBe("notes.txt");
  });

  it("replaces another known supported extension with the selected one", () => {
    expect(buildNewFileName("notes.md", "txt", OPTIONS)).toBe("notes.txt");
    expect(buildNewFileName("notes.MD", "txt", OPTIONS)).toBe("notes.txt");
    expect(buildNewFileName("notes.txt", "md", OPTIONS)).toBe("notes.md");
  });

  it("leaves unknown extensions as part of the stem", () => {
    expect(buildNewFileName("notes.pdf", "txt", OPTIONS)).toBe("notes.pdf.txt");
    expect(buildNewFileName("notes.md", "txt", [])).toBe("notes.md.txt");
  });

  it("rejects an invalid selected extension", () => {
    expect(buildNewFileName("notes", "", OPTIONS)).toBeNull();
    expect(buildNewFileName("notes", "../md", OPTIONS)).toBeNull();
  });
});
