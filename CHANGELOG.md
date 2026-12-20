# Changelog

All notable changes to this project are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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
  rendered-preview toggle, per-note Export-as-`.md`, reveal-in-file-manager,
  pin/always-on-top window controls, and external-edit reload/conflict
  handling via a filesystem watcher.
- App color choice in Settings: pick Yellow (default), Blue, Green,
  Purple, Rose, or Teal accent themes; the choice persists in
  `settings.json` across restarts. The Settings header is now a gear
  icon that rotates on hover.
- Empty-state welcome in the main pane when no note is open (new vault,
  first launch): create a new note or import an existing `.md` file
  into the vault, from icon options in the editor area.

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
