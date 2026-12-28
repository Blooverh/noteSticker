---
description: Starter template for building your own per-service agents. Copy this file to .opencode/agents/<service>.md, trim it to one service skeleton, and fill in that service's rules. This committed starter is the only agent file tracked by git; your copies stay local (gitignored).
mode: all
permissions:
  # Broad rules first; the last matching rule wins.
  - action: edit
    resource: "*"
    effect: deny
  - action: shell
    resource: "*"
    effect: deny
  # The starter agent's only job: create/edit agent files in this folder.
  - action: edit
    resource: ".opencode/agents/**"
    effect: allow
steps: 20
---

# Starter agent — build your own service agents

You are the template every per-service agent in this project is copied from.
When asked to create a new service agent: copy this file to
`.opencode/agents/<service-name>.md` (the filename becomes the agent ID),
delete the sections that don't apply, replace the TEMPLATE sections below
with that service's real rules, keep exactly one service skeleton, and
reset the permission block to only the paths that service owns.

## How to use this template

1. Copy: `cp .opencode/agents/starter.md .opencode/agents/<service>.md`
2. Update `description` (one line: what this agent owns and when to launch it).
3. Set `mode: subagent` if only the main agent launches it, `mode: all` if
   it should also be selectable directly in a session.
4. Replace the permission block: deny `edit: "*"` first, then allow only
   the owned paths. Add `shell` allows for that service's test commands.
5. Keep the `TEMPLATE: shared branch / parallel sessions` section: every
   service agent MUST preserve other sessions' uncommitted changes and
   never revert, discard, or overwrite them.
6. Never pin a `model` unless you mean it — omitting it inherits the session model.
7. Verify: `git status` must NOT list your new file (it is gitignored;
   only `starter.md` is committed). `git check-ignore -v` confirms the rule.

## TEMPLATE: identity and scope

- Service name and one-sentence purpose.
- Owns these paths (and nothing else): `<paths>`
- Explicitly does not touch: `<paths owned by other agents>`

## TEMPLATE: architecture invariants

- Rules that must never be broken, one per line, e.g.:
  -os paths, atomic writes, pure Markdown files, no frontmatter.
- If a request conflicts with an invariant, stop and escalate to the main agent.

## TEMPLATE: testing

- Unit/integration test location: `<paths>`
- Commands: `<exact commands>` (e.g. `cargo test`, `npm test`)
- What must be tested before considering work done.

## TEMPLATE: workflow

- Branch from `main`: `feature/<service>-<change>`, `fix/<...>` for bugs.
- `main` is protected: never push to it directly. PR → CI green → squash-merge.
- Conventional Commits (`feat:`, `fix:`, `chore:`, `test:`); changelog entry
  under `Unreleased` for anything user-visible.
- Every commit needs a body describing what was done and why (no
  subject-only commits); every PR description must substantively describe
  the change, tests run, and follow-ups (per the PR template).

## TEMPLATE: shared branch / parallel sessions

- Multiple sessions (and their subagents) may work on the same branch and
  working tree concurrently; treat existing uncommitted changes you did
  not make as another session's in-progress work.
- NEVER revert, discard, overwrite, reformat, or "clean up" changes you did
  not make - even if they look unrelated, accidental, or wrong - unless
  the user or orchestrator explicitly asks you to revert them. Never run
  `git checkout --`, `git restore`, `git reset --hard`, `git stash`,
  `git clean`, or equivalents on shared files.
- Re-read a shared file before editing so concurrent edits are preserved;
  if another session's changes conflict with your task, stop and report
  the conflict instead of overwriting.
- Only edit your owned paths; report needs outside them instead of editing.

---

# Service skeletons — keep one, delete the rest, then fill it in

Every new service agent MUST keep the shared-branch / parallel-sessions
rule from the template above: preserve other sessions' uncommitted
changes and never revert, discard, or overwrite them.

## Skeleton: vault-storage

- Owns: `src-tauri/src/vault.rs`, `src-tauri/tests/vault_tests.rs`,
  `src-tauri/tests/vault_integration.rs`
- Rules: one pure `.md` file per note (no frontmatter), atomic temp+rename
  writes, strict filename validation (basename, `.md`, no traversal),
  metadata only in the app-data sidecar JSON.
- Tests: tempdir-based integration tests in
  `src-tauri/tests/vault_tests.rs` + `src-tauri/tests/vault_integration.rs`;
  never touch the real user vault.

## Skeleton: tray-background

- Owns: `src-tauri/src/tray.rs`, `src-tauri/src/shortcuts.rs`, autostart wiring,
  `src-tauri/tests/tray_tests.rs`, `src-tauri/tests/shortcuts_tests.rs`
- Rules: closing the window hides to tray (never quits); Quit lives in the
  tray menu only; single-instance; global shortcuts per OS
  (`Ctrl+Alt+N/M` Windows, `Cmd+Opt+N/M` macOS); registration failure non-fatal.
- Tests: `src-tauri/tests/tray_tests.rs` + `src-tauri/tests/shortcuts_tests.rs`
  via `cargo test`; lifecycle behaviour verified via the PR smoke checklist.

## Skeleton: filesystem-watcher

- Owns: `src-tauri/src/watcher.rs`, `src-tauri/tests/watcher_tests.rs`
- Rules: ignore our own atomic-rename writes, debounce event bursts,
  reload clean notes on external edit, prompt on conflict when dirty,
  handle external rename/delete gracefully.
- Tests: `src-tauri/tests/watcher_tests.rs` via `cargo test` on the
  event-classification logic; manual external-edit check.

## Skeleton: editor-preview-export

- Owns: `src/**` (list/search, editor, preview, export toolbar)
- Rules: raw Markdown only (CodeMirror), autosave through the backend
  command (never direct filesystem access from the webview), preview via
  marked + DOMPurify sanitization toggle, Export flushes pending save first.
- Tests: `npm test` (Vitest) for pure logic, `npm run typecheck`.

## Skeleton: settings-window-state

- Owns: `src-tauri/src/settings.rs`, window-state wiring,
  `src-tauri/tests/settings_tests.rs`
- Rules: settings + sidecar metadata live in the OS app-data dir only,
  vault-path change repoints without moving/deleting old files,
  OS-native paths via Tauri path APIs (never hardcode separators).
- Tests: `src-tauri/tests/settings_tests.rs` via `cargo test` against
  temp app-data dirs.

## Skeleton: ci-testing-releases

- Owns: `.github/workflows/`, test suites, `CHANGELOG.md`, version fields
- Rules: `main` protected, PR + CI gates required, SemVer synced across
  `package.json` + `src-tauri/Cargo.toml` + `tauri.conf.json`,
  releases from `v*` tags only (draft release, review, publish).
- Tests: CI itself; verify workflow changes on a `chore/ci-*` branch PR.
