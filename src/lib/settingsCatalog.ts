// Pure catalog + command-reference data for the Advanced Options modal.
// No DOM or Tauri imports here so Vitest can cover it without a webview;
// src/main.ts renders the category tabs and command lists from these
// definitions. Adding a future category is a matter of appending an entry
// here and a matching [data-settings-pane] section in index.html.

export type SettingsCategoryId =
  | "appearance"
  | "vault"
  | "window"
  | "commands"
  | "updates"
  | "about";

export type SettingsCategoryIcon =
  | "appearance"
  | "vault"
  | "window"
  | "commands"
  | "updates"
  | "about";

export interface SettingsCategory {
  id: SettingsCategoryId;
  /** Sidebar label shown in the Advanced Options dialog. */
  label: string;
  /** Icon key resolved to inline SVG markup by the UI layer. */
  icon: SettingsCategoryIcon;
}

export const SETTINGS_CATEGORIES: readonly SettingsCategory[] = [
  { id: "appearance", label: "Appearance", icon: "appearance" },
  { id: "vault", label: "Vault & Storage", icon: "vault" },
  { id: "window", label: "Window & Startup", icon: "window" },
  { id: "commands", label: "Commands", icon: "commands" },
  { id: "updates", label: "Updates", icon: "updates" },
  { id: "about", label: "About", icon: "about" },
];

export const DEFAULT_SETTINGS_CATEGORY: SettingsCategoryId = "appearance";

/**
 * Keyboard navigation for the category sidebar (vertical tab pattern).
 * Returns the next category index for Arrow/Home/End keys, or null when the
 * key is not a category-navigation key (Enter/Space/Tab fall through).
 */
export function resolveCategoryNavigation(
  currentIndex: number,
  key: string,
  count: number,
): number | null {
  if (count <= 0) return null;
  const index = ((currentIndex % count) + count) % count;
  switch (key) {
    case "ArrowDown":
    case "ArrowRight":
      return (index + 1) % count;
    case "ArrowUp":
    case "ArrowLeft":
      return (index - 1 + count) % count;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}

export type ShortcutPlatform = "macos" | "other";

export interface CommandItem {
  /** Keycaps in a chord, in display order. Empty for actions without a shortcut (e.g. tray menu items). */
  keys: readonly string[];
  label: string;
  description?: string;
}

export interface CommandGroup {
  id: string;
  title: string;
  description?: string;
  commands: readonly CommandItem[];
}

/**
 * Reference data for the Commands category. Every entry mirrors an
 * implemented binding/action: in-app shortcuts from src/main.ts, global
 * shortcuts from src-tauri/src/shortcuts.rs, and tray items from
 * src-tauri/src/tray.rs. Update this list when bindings change.
 */
export function resolveCommandGroups(platform: ShortcutPlatform): CommandGroup[] {
  const globalMods = platform === "macos" ? ["Cmd", "Opt"] : ["Ctrl", "Alt"];
  return [
    {
      id: "editor",
      title: "Notes & editor",
      description: "In-app shortcuts. Ctrl on Windows and Linux, Cmd on macOS.",
      commands: [
        {
          keys: ["Ctrl/Cmd", "P"],
          label: "Toggle preview",
          description: "Switch between the raw Markdown editor and the rendered preview.",
        },
        {
          keys: ["Ctrl/Cmd", "S"],
          label: "Save now",
          description:
            "Save the current note immediately. Notes also autosave shortly after you stop typing.",
        },
        {
          keys: ["Ctrl/Cmd", "N"],
          label: "New note",
          description: "Create a new note right away.",
        },
        {
          keys: ["Ctrl/Cmd", "L"],
          label: "Select line / toggle checkbox",
          description:
            "Select the current line, or toggle the task checkbox on it. Works while the editor is focused.",
        },
        {
          keys: ["Tab"],
          label: "Indent",
          description: "Indents inside the editor instead of moving focus.",
        },
        {
          keys: ["Enter"],
          label: "Rename note",
          description: "In the note name field, confirms the new name.",
        },
      ],
    },
    {
      id: "global",
      title: "Global shortcuts",
      description: "Work from anywhere, even while NoteSticker is hidden.",
      commands: [
        {
          keys: [...globalMods, "N"],
          label: "Show / hide NoteSticker",
        },
        {
          keys: [...globalMods, "M"],
          label: "New note",
          description: "Shows NoteSticker and creates a new note.",
        },
      ],
    },
    {
      id: "tray",
      title: "Tray menu",
      description: "Actions in the tray / menu-bar icon menu.",
      commands: [
        { keys: [], label: "Show / Hide NoteSticker" },
        { keys: [], label: "New Note" },
        { keys: [], label: "Open Vault Folder" },
        {
          keys: [],
          label: "Launch at Login",
          description: "Toggle whether NoteSticker starts when you sign in.",
        },
        { keys: [], label: "Quit NoteSticker" },
      ],
    },
    {
      id: "dialogs",
      title: "Dialogs",
      commands: [
        {
          keys: ["Esc"],
          label: "Close dialog",
          description: "Closes the open dialog (for example New file or Advanced Options).",
        },
        {
          keys: ["Tab"],
          label: "Move focus",
          description:
            "Focus stays inside the open dialog (use Shift+Tab to move backward).",
        },
      ],
    },
  ];
}
