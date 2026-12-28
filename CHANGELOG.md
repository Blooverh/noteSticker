# Changelog

All notable changes to this project are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.1.2] - 2026-12-28

### Added

- Repository foundation: protected-`main` GitHub Flow workflow,
  CI (frontend tests, Rust tests on Windows/macOS, fmt/clippy gates),
  tag-triggered release pipeline, starter AI agent template.
- Tauri v2 desktop app (Windows + macOS) that lives in the tray/menu bar:
  launches at login, closing the window hides it to the tray, and global
  shortcuts (`Ctrl+Alt+N`/`M`, `Cmd+Opt+N`/`M`) summon it from anywhere.
- Notes as plain Markdown files in `~/Documents/NoteSticker/` (one `.md`
  per note, no frontmatter), with a single-window UI: search, pinned
  notes, raw-Markdown CodeMirror editor, debounced atomic autosave,
  rendered-preview toggle, reveal-in-file-manager,
  pin/always-on-top window controls, and external-edit reload/conflict
  handling via a filesystem watcher.
- App color choice in Settings: pick Yellow (default), Blue, Green,
  Purple, Rose, or Teal accent themes; the choice persists in
  `settings.json` across restarts. The Settings header is now a gear
  icon that rotates on hover.
- Empty-state welcome in the main pane when no note is open (new vault,
  first launch): create a new note or import an existing `.md` file
  into the vault, from icon options in the editor area.
- New File support: the sidebar "New Note" button is now "New file" and
  opens a modal to type a file name and pick a supported file type
  (initially Markdown `.md` and plain text `.txt`); `.txt` files are
  supported for creating, reading, editing, renaming, listing, and
  pinning alongside `.md`, driven by a shared supported-file-types
  registry (Tauri commands `supported_file_types`, `create_file`) so
  future formats extend the dropdown automatically.
- Create new vault: a "Create new vault…" button in Settings and
  Advanced Options → Vault & Storage opens a folder picker for the
  parent/main directory, prompts for the vault folder name (default
  `NoteSticker`), creates the new folder inside that parent without
  overwriting existing entries, and switches NoteSticker to it (shared
  vault-switch behavior with Change folder).
- Advanced Options modal: opened from the Settings panel and the editor
  statusbar "Commands" link, with a category sidebar (Appearance,
  Vault & Storage, Window & Startup, Commands, Updates, About) that
  consolidates every setting and shortcut reference; its controls stay
  in sync with the quick settings panel, and the structure is
  extensible for future settings.
- Startup update notification: a silent update check runs on launch;
  when a newer version is available, a lower-right corner notification
  offers Download & Install or Later (nothing is shown when up to date
  or offline).
- macOS menu-bar tray icon now uses a dedicated template icon showing
  the note's three horizontal lines, and the bundled macOS app Dock
  icon matches dev rendering (raw note art instead of the macOS 26
  legacy gray plate).

### Changed

- Sidebar cards now show a file-extension badge for every entry
  (MD/PDF/CSV/DIR/FILE…) instead of the description snippet line.
- Sidebar quick settings trimmed: the Vault folder block and
  global-shortcuts hint are removed from the panel (still available in
  Advanced Options → Vault & Storage / Commands).
- Settings gear button hit area confined to the icon, and its rotation
  animation plays on both expand and collapse.
- When the sidebar is collapsed, clicking the settings gear now opens
  the Advanced Options modal instead of expanding the sidebar and the
  inline Settings panel.

### Fixed

- Sidebar quick-settings and Advanced Options update and vault controls
  stay in sync across both surfaces.
- Removed the maintainer's personal username from frontend test fixture paths and a source comment (replaced with a generic placeholder); no behaviour change.

## [1.1.1] - 2026-12-24

### Added

- Collapsible persisted sidebar: an 80px rail (magnifier search icon,
  boxed `+`, typed `MD1`/`PDF2`/`CSV1`/`DIR1` labels, gear that expands
  to Settings) with a `«`/`»` toggle, a scoped toggle animation that
  respects reduced motion, and the collapsed/expanded state persisted
  across restarts.
- Recursive all-files vault listing with per-directory NoteSticker
  vault windows: the vault is listed recursively (relative path, kind,
  and extension per entry; hidden files and symlinks skipped), notes in
  subdirectories are opened by relative path (rename in place), each
  window watches its directory tree recursively, and clicking a
  directory opens a new vault window for it (`open_vault_window`
  dedupes/focuses an already-open directory, subwindows are destroyed
  on close while the main window hides to the tray, and sidecar
  metadata is scoped per window — with a single shared `last_opened`
  slot as a known limitation). Click routing: notes open in the
  editor, PDFs in the PDF pane, directories in a new vault window, and
  other files in a "cannot open these files" pane.
- Editor command `Ctrl/Cmd+L`: selects the current line, or toggles
  the GFM task checkbox when the cursor is on a checkbox line.
- Clickable preview task checkboxes: toggling a checkbox in the
  rendered preview writes the change back to the Markdown source.
- Preview heading folds: `+/-` toggles collapse preview sections at
  headings, with `+/-` fold glyphs in the editor.
- Editor font-size setting: a persisted 10–20px slider setting with
  live preview (rolled back if saving fails), applied to both the
  editor and the preview.
- Persisted always-on-top setting: toggled from the header button or
  the Settings toggle, kept in sync, and restored at startup.

### Fixed

- Autosave no longer raises false conflicts from its own writes: an
  own-write echo discriminator stops the app's own saves from appearing
  as external conflicts while typing (previously `Ctrl/Cmd+S` and
  autosave could be silently blocked). Pressing `Ctrl+S` during a
  genuine conflict now prompts to resolve the conflict first.
- macOS settings-panel animation on WebKit: the settings panel now
  animates on WKWebView, with a WAAPI fallback where
  `interpolate-size` is unsupported.
- Preview pane now follows note switches in preview and split modes
  (it previously stayed stuck showing the previous note in full
  preview); full preview is remembered when a PDF is opened from
  preview and restored when a note is opened next. Edit-mode
  PDF-beside-note behavior is unchanged.

### Changed

- Expanded project scope: NoteSticker is primarily the author's own
  personal, Obsidian-style app — plain `.md` notes in the vault,
  tailored to the author's own needs and workflow rather than built
  as a generic product for other developers. It is expanding beyond
  notes within that personal workspace: already shipped, the
  session-only PDF viewer (released in 1.1.0); recorded as planned
  roadmap items, not yet implemented, a terminal multiplexer and a
  CSV viewer.
- Conflict banner buttons renamed to "Save Current" and
  "Discard Current & Load Disk Version" to say what each action does.
- Sidebar minimum width raised from 180px to 200px.
- Note titles are now filename stems.
- Settings vault path shows only the parent and current folder names,
  with the full path in the tooltip.
- A red pin icon replaces the "Pinned" text badge on pinned notes.
- Rust tests moved out of `src-tauri/src/` into
  `src-tauri/tests/<module>_tests.rs`, exercised black-box through the
  public library API; no user-visible or behaviour change.

### Removed

- Removed the per-note Export-as-`.md` button, its save dialog flow, and the backend `export_note` command. Notes remain plain `.md` files in the vault and can still be copied/moved manually; importing a `.md` into the vault is unaffected.

## [1.1.0] - 2026-12-20

### Added

- Session-only PDF viewer: open any .pdf from disk via a new toolbar button and read it in a resizable pane beside the editor (fit-to-width with 50%–250% zoom, scrolling pages, powered by pdf.js). PDFs are never copied into the vault, linked to a note, or remembered across restarts, and are capped at 100 MiB.
- Open PDF from the empty state: the welcome panel shown when no note is open now has an "Open PDF" option that opens a PDF from disk full-width for the session (PDF-only mode); opening or creating a note moves the same PDF beside the editor.

### Fixed

- Global-shortcut conflicts are now reported accurately: if a combo
  (e.g. `Ctrl+Alt+M`) is already in use, the warning names the combo and
  no longer blames a second NoteSticker instance — it explains that
  closing the window only hides to the tray (use tray Quit to fully
  exit) and how to find stray copies holding the combo. Tray Quit now
  explicitly releases global hotkeys before exiting.
- Fixed duplicate Windows tray icons: config and in-app trays used to show
  two icons from one process. Now exactly one tray icon (app icon + menu) is
  shown and removed explicitly on Quit; startup logs exe path + PID for
  Task Manager matching, and shortcut-conflict warnings flag older-build/stray copies.

## [1.0.3] - 2026-12-20

### Fixed

- macOS release builds are now ad-hoc code-signed, so downloaded builds
  no longer fail to open with "damaged and can't be opened"; the release
  workflow verifies the bundle signature on macOS runners. Builds remain
  unsigned/not notarized, so Gatekeeper may still ask before first launch.
- macOS launch no longer aborts if the app-data directory cannot be
  resolved or created; setup falls back to a temp directory.
- Clarified the dev/log warning when a global shortcut combo (e.g.
  `Ctrl+Alt+M`) is already registered by another app or a running
  NoteSticker instance; registration remains non-fatal and the other
  shortcut is unaffected.
- Internal: synced `package-lock.json` root version with `package.json`
  so the lockfile no longer reports a stale version (PR #20).

## [1.0.2] - 2026-12-19

### Added

- In-app updates: a Settings "Check for updates" button checks for a new
  signed release via the Tauri updater (GitHub Releases `latest.json`),
  shows download progress/status in Settings, then installs the update and
  relaunches the app — saving/resolving note conflicts first, so no edits are lost.
