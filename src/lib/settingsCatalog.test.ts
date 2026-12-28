import { describe, expect, it } from "vitest";
import {
  DEFAULT_SETTINGS_CATEGORY,
  SETTINGS_CATEGORIES,
  resolveCategoryNavigation,
  resolveCommandGroups,
} from "./settingsCatalog";

describe("SETTINGS_CATEGORIES", () => {
  it("covers every Advanced Options category in a stable order", () => {
    expect(SETTINGS_CATEGORIES.map((category) => category.id)).toEqual([
      "appearance",
      "vault",
      "window",
      "commands",
      "updates",
      "about",
    ]);
  });

  it("has unique ids, non-empty labels, and an icon for every category", () => {
    const ids = SETTINGS_CATEGORIES.map((category) => category.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const category of SETTINGS_CATEGORIES) {
      expect(category.label.trim().length).toBeGreaterThan(0);
      expect(category.icon).toBe(category.id);
    }
  });

  it("defaults to a category that exists in the catalog", () => {
    expect(
      SETTINGS_CATEGORIES.some((category) => category.id === DEFAULT_SETTINGS_CATEGORY),
    ).toBe(true);
  });
});

describe("resolveCategoryNavigation", () => {
  it("cycles forward and backward with arrow keys", () => {
    expect(resolveCategoryNavigation(0, "ArrowDown", 6)).toBe(1);
    expect(resolveCategoryNavigation(0, "ArrowRight", 6)).toBe(1);
    expect(resolveCategoryNavigation(5, "ArrowDown", 6)).toBe(0);
    expect(resolveCategoryNavigation(0, "ArrowUp", 6)).toBe(5);
    expect(resolveCategoryNavigation(3, "ArrowLeft", 6)).toBe(2);
  });

  it("jumps to the first and last category with Home/End", () => {
    expect(resolveCategoryNavigation(4, "Home", 6)).toBe(0);
    expect(resolveCategoryNavigation(1, "End", 6)).toBe(5);
  });

  it("ignores non-navigation keys and empty lists", () => {
    expect(resolveCategoryNavigation(0, "Tab", 6)).toBeNull();
    expect(resolveCategoryNavigation(0, "Enter", 6)).toBeNull();
    expect(resolveCategoryNavigation(0, "ArrowDown", 0)).toBeNull();
  });
});

describe("resolveCommandGroups", () => {
  it("lists the implemented in-app shortcuts", () => {
    const editor = resolveCommandGroups("other").find((group) => group.id === "editor");
    expect(editor).toBeDefined();
    const keys = editor?.commands.map((command) => command.keys.join("+"));
    expect(keys).toEqual(
      expect.arrayContaining(["Ctrl/Cmd+P", "Ctrl/Cmd+S", "Ctrl/Cmd+N", "Ctrl/Cmd+L"]),
    );
  });

  it("uses platform-specific global shortcuts (Ctrl+Alt vs Cmd+Opt)", () => {
    const windows = resolveCommandGroups("other").find((group) => group.id === "global");
    const mac = resolveCommandGroups("macos").find((group) => group.id === "global");
    expect(windows?.commands.map((command) => command.keys.join("+"))).toEqual([
      "Ctrl+Alt+N",
      "Ctrl+Alt+M",
    ]);
    expect(mac?.commands.map((command) => command.keys.join("+"))).toEqual([
      "Cmd+Opt+N",
      "Cmd+Opt+M",
    ]);
  });

  it("mirrors the tray menu items", () => {
    const tray = resolveCommandGroups("other").find((group) => group.id === "tray");
    expect(tray?.commands.map((command) => command.label)).toEqual([
      "Show / Hide NoteSticker",
      "New Note",
      "Open Vault Folder",
      "Launch at Login",
      "Quit NoteSticker",
    ]);
  });

  it("gives every group an id, title, and at least one command", () => {
    for (const group of resolveCommandGroups("other")) {
      expect(group.id.trim().length).toBeGreaterThan(0);
      expect(group.title.trim().length).toBeGreaterThan(0);
      expect(group.commands.length).toBeGreaterThan(0);
      for (const command of group.commands) {
        expect(command.label.trim().length).toBeGreaterThan(0);
      }
    }
  });
});
