## What changed
<!--
- What changed and why?
- Key files / areas touched?
- How was it verified? (tests run, smoke checks)
- Follow-ups or risks, if any?
-->



## Type

- [ ] feat (new feature → minor bump)
- [ ] fix (bug fix → patch bump)
- [ ] chore / ci / docs / test (no user-visible change)

## Automated checks

- [ ] `cargo test` passes (via CI, Windows + macOS)
- [ ] `npm test` and `npm run typecheck` pass
- [ ] `cargo fmt --check` clean

## Manual smoke test (GUI/OS behaviour can't be unit-tested)

- [ ] Windows: window shows/hides from tray, close hides instead of quitting
- [ ] Windows: `Ctrl+Alt+N` toggles, `Ctrl+Alt+M` creates a note
- [ ] Windows: autostart at login works, toggle in Settings works
- [ ] macOS: menu-bar icon behaviour matches the above (`Cmd+Opt+N/M`)
- [ ] Create → type → autosave → reopen: content persists
- [ ] Export `.md` to a folder with spaces in the path
- [ ] Edit a note externally (editor/Obsidian): reload or conflict prompt appears

## Changelog

- [ ] Entry added under `Unreleased` in `CHANGELOG.md` (or "no user-visible change")
