import { describe, expect, it } from "vitest";
import { classifyExternalChange } from "./externalChange";

describe("classifyExternalChange", () => {
  it("treats disk === editor as an own echo (existing no-op guard)", () => {
    expect(
      classifyExternalChange({
        diskContent: "B",
        editorContent: "B",
        savedContent: "A",
        wasDirty: true,
      }),
    ).toBe("own-echo");
  });

  it("treats disk === savedContent as our own echo even when typing moved past it", () => {
    // Autosave wrote A (savedContent = A), the user typed B before the
    // watcher's event for that write arrived: disk A, editor B.
    expect(
      classifyExternalChange({
        diskContent: "A",
        editorContent: "B",
        savedContent: "A",
        wasDirty: true,
      }),
    ).toBe("own-echo");
  });

  it("treats a fully clean note whose disk matches saved content as an own echo", () => {
    expect(
      classifyExternalChange({
        diskContent: "A",
        editorContent: "A",
        savedContent: "A",
        wasDirty: false,
      }),
    ).toBe("own-echo");
  });

  it("reloads a genuine external edit into a clean editor", () => {
    expect(
      classifyExternalChange({
        diskContent: "X",
        editorContent: "A",
        savedContent: "A",
        wasDirty: false,
      }),
    ).toBe("reload");
  });

  it("conflicts a genuine external edit against a dirty editor", () => {
    expect(
      classifyExternalChange({
        diskContent: "X",
        editorContent: "B",
        savedContent: "A",
        wasDirty: true,
      }),
    ).toBe("conflict");
  });

  it("conflicts when typing started during the read (wasDirty false, dirty now)", () => {
    expect(
      classifyExternalChange({
        diskContent: "X",
        editorContent: "B",
        savedContent: "A",
        wasDirty: false,
      }),
    ).toBe("conflict");
  });

  it("keeps the wasDirty protection when an in-flight autosave cleaned the editor during the read", () => {
    // Editor was dirty when the read began; the in-flight autosave then
    // completed during the read, so editor === savedContent at decision
    // time. Disk differs from both, so this is a genuine external edit
    // and must still conflict rather than silently reload.
    expect(
      classifyExternalChange({
        diskContent: "X",
        editorContent: "B",
        savedContent: "B",
        wasDirty: true,
      }),
    ).toBe("conflict");
  });

  it("conflicts a genuine external edit when the editor matches saved but was dirty before the read", () => {
    expect(
      classifyExternalChange({
        diskContent: "X",
        editorContent: "A",
        savedContent: "A",
        wasDirty: true,
      }),
    ).toBe("conflict");
  });
});
