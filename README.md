# NoteSticker

A cross-platform (Windows + macOS) quick-note app that lives in your system
tray / menu bar like Windows 11 Sticky Notes — one small window, always a
shortcut away — but every note is a plain **Markdown `.md` file** on disk
that you can export, sync, or open in Obsidian/VS Code.

Built with [Tauri v2](https://v2.tauri.app/) (Rust backend + TypeScript
frontend). Notes live in `~/Documents/NoteSticker/` (auto-created), one
`.md` file per note, containing exactly what you typed — no proprietary
format, no frontmatter.

## Features

- **Background resident**: tray/menu-bar icon, launches at login
  (toggleable), closing the window hides it to the tray instead of quitting
- **Global shortcuts**: show/hide window and create a note from anywhere —
  `Ctrl+Alt+N` / `Ctrl+Alt+M` (Windows), `Cmd+Opt+N` / `Cmd+Opt+M` (macOS)
- **Raw Markdown editing** with a live rendered-preview toggle
- **Autosave** (debounced, atomic writes) with a Saving/Saved indicator
- **One-click Export** of any note as a `.md` file via a native Save-As dialog
- **External-edit aware**: edits a note in Obsidian/VS Code while it's open
  and NoteSticker reloads it (or asks, if you have unsaved typing)
- Pin window always-on-top, pin favourite notes, instant search filter
- Works with iCloud Drive / OneDrive / any Git repo pointed at the vault folder

## Development

Prerequisites: [Node 22](https://nodejs.org), [Rust (stable)](https://rustup.rs),
plus the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/)
for your OS (WebView2 on Windows is preinstalled on Windows 11).

```bash
npm install
npm run tauri dev      # run the app in dev mode
npm run tauri build    # build installers for your OS
```

On Windows PowerShell, if `npm` is blocked by the script execution policy,
use `npm.cmd` instead.

### Tests and quality gates

```bash
npm test                    # frontend unit tests (Vitest)
npm run typecheck           # TypeScript check
cargo test --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo fmt --check --manifest-path src-tauri/Cargo.toml
```

Rust tests always run against temporary vault folders — they never touch
your real notes. GUI/OS behaviour (tray, shortcuts, autostart) is covered
by the manual smoke checklist in `.github/pull_request_template.md`.

## Contributing workflow

GitHub Flow with a protected `main`:

1. Branch from `main`: `feature/<change>`, `fix/<change>`, `chore/<change>`
2. Conventional Commits (`feat:`, `fix:`, `chore:`, `test:`)
3. Open a PR — CI must pass (frontend + Rust tests on Windows & macOS,
   rustfmt, clippy). Complete the manual smoke checklist.
4. Squash-merge, delete the branch.

### Releases

A release PR bumps the version in `package.json`, `src-tauri/Cargo.toml`,
and `src-tauri/tauri.conf.json` (all three must match — SemVer), moves
`CHANGELOG.md`'s *Unreleased* entries under the new version, then:

```bash
git tag -a v1.0.0 -m v1.0.0
git push origin v1.0.0
```

Pushing the tag triggers `.github/workflows/release.yml`, which builds the
Windows and macOS installers and opens a **draft** GitHub Release for review.
Builds are unsigned until signing certificates are configured.

## Per-service AI agents

This repo ships one committed starter agent,
[`.opencode/agents/starter.md`](.opencode/agents/starter.md). Copy it to
`.opencode/agents/<service>.md`, keep one service skeleton, and fill in
that service's owned paths, rules, and tests to get your own agent:

```bash
cp .opencode/agents/starter.md .opencode/agents/vault-storage.md
```

Everything in `.opencode/agents/` is gitignored **except** `starter.md`,
so your personalised agents stay local and never enter git history.
