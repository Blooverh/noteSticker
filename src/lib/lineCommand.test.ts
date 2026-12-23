import { describe, expect, it } from "vitest";
import {
  detectCheckbox,
  findTaskCheckboxes,
  toggleCheckboxLine,
} from "./lineCommand";

describe("detectCheckbox / toggleCheckboxLine", () => {
  it("checks an unchecked `- [ ]` item", () => {
    expect(detectCheckbox("- [ ] task")).toEqual({
      innerOffset: 3,
      checked: false,
      toggledChar: "x",
    });
    expect(toggleCheckboxLine("- [ ] task")).toBe("- [x] task");
  });

  it("unchecks a `- [x]` item", () => {
    expect(detectCheckbox("- [x] task")).toEqual({
      innerOffset: 3,
      checked: true,
      toggledChar: " ",
    });
    expect(toggleCheckboxLine("- [x] task")).toBe("- [ ] task");
  });

  it("unchecks an uppercase `- [X]` item", () => {
    expect(detectCheckbox("- [X] task")?.checked).toBe(true);
    expect(toggleCheckboxLine("- [X] task")).toBe("- [ ] task");
  });

  it("toggles back and forth on repeated presses (round-trip)", () => {
    const once = toggleCheckboxLine("- [ ] task");
    expect(once).toBe("- [x] task");
    expect(once === null ? null : toggleCheckboxLine(once)).toBe("- [ ] task");
  });

  it("detects indented nested items and reports the inner offset", () => {
    expect(detectCheckbox("  * [ ] nested")).toEqual({
      innerOffset: 5,
      checked: false,
      toggledChar: "x",
    });
    expect(toggleCheckboxLine("  * [ ] nested")).toBe("  * [x] nested");
    expect(toggleCheckboxLine("\t- [x] nested")).toBe("\t- [ ] nested");
  });

  it("supports the `+` bullet marker", () => {
    expect(toggleCheckboxLine("+ [ ] task")).toBe("+ [x] task");
  });

  it("supports ordered markers with `.` and `)`", () => {
    expect(toggleCheckboxLine("1. [ ] task")).toBe("1. [x] task");
    expect(toggleCheckboxLine("2) [x] task")).toBe("2) [ ] task");
    expect(toggleCheckboxLine("12. [X] task")).toBe("12. [ ] task");
  });

  it("toggles a checkbox at end-of-line", () => {
    expect(toggleCheckboxLine("- [ ]")).toBe("- [x]");
    expect(toggleCheckboxLine("1. [x]")).toBe("1. [ ]");
  });

  it("preserves indentation, marker, spacing, and item text byte-for-byte", () => {
    expect(toggleCheckboxLine("  -   [ ]   spaced  task  ")).toBe(
      "  -   [x]   spaced  task  ",
    );
    expect(toggleCheckboxLine("- [ ]\ttask")).toBe("- [x]\ttask");
  });

  it("does not toggle a plain bullet without brackets", () => {
    expect(detectCheckbox("- task")).toBeNull();
    expect(toggleCheckboxLine("- task")).toBeNull();
  });

  it("does not toggle a mid-line `[ ]`", () => {
    expect(detectCheckbox("some [ ] text")).toBeNull();
    expect(toggleCheckboxLine("some [ ] text")).toBeNull();
    expect(toggleCheckboxLine("- some [ ] text")).toBeNull();
  });

  it("does not toggle a bare `[ ]` with no list marker", () => {
    expect(detectCheckbox("[ ] task")).toBeNull();
    expect(toggleCheckboxLine("[ ] task")).toBeNull();
  });

  it("does not toggle `- []` or `- [o]`", () => {
    expect(detectCheckbox("- [] task")).toBeNull();
    expect(detectCheckbox("- [o] task")).toBeNull();
    expect(toggleCheckboxLine("- [] task")).toBeNull();
    expect(toggleCheckboxLine("- [o] task")).toBeNull();
  });

  it("does not toggle `- [ ]foo` (no whitespace/EOL after `]`)", () => {
    expect(detectCheckbox("- [ ]foo")).toBeNull();
    expect(toggleCheckboxLine("- [ ]foo")).toBeNull();
    expect(toggleCheckboxLine("1. [ ]foo")).toBeNull();
  });

  it("does not toggle plain text or an empty line", () => {
    expect(detectCheckbox("just some text")).toBeNull();
    expect(detectCheckbox("")).toBeNull();
    expect(toggleCheckboxLine("")).toBeNull();
  });
});

describe("findTaskCheckboxes", () => {
  it("finds simple `- [ ]`/`- [x]`/`- [X]` items with absolute offsets and states", () => {
    const markdown = "- [ ] a\n- [x] b\n- [X] c";
    const found = findTaskCheckboxes(markdown);
    expect(found).toEqual([
      { offset: 3, checked: false, toggledChar: "x" },
      { offset: 11, checked: true, toggledChar: " " },
      { offset: 19, checked: true, toggledChar: " " },
    ]);
    // Each offset points at the inner character it claims to describe.
    expect(found.map((f) => markdown[f.offset])).toEqual([" ", "x", "X"]);
  });

  it("handles CRLF line endings without shifting offsets", () => {
    const markdown = "- [ ] a\r\n- [x] b";
    expect(findTaskCheckboxes(markdown)).toEqual([
      { offset: 3, checked: false, toggledChar: "x" },
      { offset: 12, checked: true, toggledChar: " " },
    ]);
  });

  it("finds indented nested and ordered items", () => {
    const markdown = "  * [ ] nested\n1. [x] ordered\n2) [ ] paren";
    const found = findTaskCheckboxes(markdown);
    expect(found).toEqual([
      { offset: 5, checked: false, toggledChar: "x" },
      { offset: 19, checked: true, toggledChar: " " },
      { offset: 34, checked: false, toggledChar: "x" },
    ]);
    expect(found.map((f) => markdown[f.offset])).toEqual([" ", "x", " "]);
  });

  it("finds blockquote-prefixed items, including nested quotes", () => {
    const markdown =
      "> - [ ] quoted\n>> - [x] nested quote\n> > - [X] spaced";
    const found = findTaskCheckboxes(markdown);
    expect(found).toEqual([
      { offset: 5, checked: false, toggledChar: "x" },
      { offset: 21, checked: true, toggledChar: " " },
      { offset: 44, checked: true, toggledChar: " " },
    ]);
    expect(found.map((f) => markdown[f.offset])).toEqual([" ", "x", "X"]);
  });

  it("excludes tasks inside ``` fences but finds tasks before and after", () => {
    const markdown =
      "- [ ] before\n```\n- [ ] in fence\n- [x] also in fence\n```\n- [x] after";
    expect(findTaskCheckboxes(markdown)).toEqual([
      { offset: 3, checked: false, toggledChar: "x" },
      { offset: 59, checked: true, toggledChar: " " },
    ]);
  });

  it("excludes tasks inside ~~~ fences", () => {
    const markdown = "~~~\n- [ ] hidden\n~~~\n- [ ] shown";
    expect(findTaskCheckboxes(markdown)).toEqual([
      { offset: 24, checked: false, toggledChar: "x" },
    ]);
  });

  it("excludes non-task lines", () => {
    const markdown =
      "just text [ ]\n- plain bullet\n[ ] bare\n- [o] no\n- [ ]foo\n- [ ] real";
    expect(findTaskCheckboxes(markdown)).toEqual([
      { offset: 59, checked: false, toggledChar: "x" },
    ]);
  });

  it("returns an empty list when there are no task checkboxes", () => {
    expect(findTaskCheckboxes("")).toEqual([]);
    expect(findTaskCheckboxes("plain text\n- bullet\n")).toEqual([]);
  });
});
