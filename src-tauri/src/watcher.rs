//! Filesystem watcher service: external changes anywhere under the
//! vault (Obsidian, editors, sync tools) are batched and emitted to
//! the owning window's UI as a single `vault-changed` event listing
//! affected entries. Each vault window has its own watcher (see
//! [`start_for_window`]) so events go only to that window, not
//! broadcast to all windows.
//! Entries are identified by vault-relative, forward-slash paths
//! (e.g. `Projects/idea.md`), for files and directories of any type.
//! Hidden entries (any relative component starting with `.`) are
//! ignored, which also covers our own atomic-write temp files.
//!
//! Our own atomic writes (temp + rename) also surface here; the UI
//! compares content and treats identical content as a no-op.

use std::collections::BTreeSet;
use std::path::Path;
use std::sync::mpsc;
use std::time::Duration;

use notify::{Config, Event, RecommendedWatcher, RecursiveMode, Watcher};
use tauri::{AppHandle, Emitter};

const DEBOUNCE: Duration = Duration::from_millis(300);

/// Extract vault-relative paths affected by an event.
///
/// Each event path is stripped of the `vault` prefix; paths outside
/// the vault and the vault root itself are skipped. Any entry with a
/// hidden relative component (starting with `.`, including our atomic
/// temp files) is skipped. All other entries — any extension or none,
/// files and directories alike — are emitted joined with `/`, with no
/// existence check (removed/renamed-away paths must still refresh).
pub fn affected_filenames(vault: &Path, event: &Event) -> Vec<String> {
    let mut names = Vec::new();
    for path in &event.paths {
        collect_relative_path(vault, path, &mut names);
    }
    names.sort();
    names.dedup();
    names
}

fn collect_relative_path(vault: &Path, path: &Path, out: &mut Vec<String>) {
    let Ok(relative) = path.strip_prefix(vault) else {
        return;
    };
    if relative.as_os_str().is_empty() {
        return; // the vault root itself
    }
    let mut parts = Vec::new();
    for component in relative.components() {
        let part = component.as_os_str().to_string_lossy();
        if part.starts_with('.') {
            return; // hidden file/dir (or atomic temp file)
        }
        parts.push(part.into_owned());
    }
    if parts.is_empty() {
        return;
    }
    let joined = parts.join("/");
    if !out.contains(&joined) {
        out.push(joined);
    }
}

/// Start watching `vault` recursively (all subdirectories) for the
/// single window labelled `label`. Returns the watcher; dropping it
/// stops watching. The background thread emits `vault-changed` —
/// via `emit_to` with `label`, so only that window receives it —
/// with vault-relative paths.
pub fn start_for_window(
    app: AppHandle,
    vault: &Path,
    label: &str,
) -> Result<RecommendedWatcher, String> {
    let (tx, rx) = mpsc::channel::<notify::Result<Event>>();
    let mut watcher = RecommendedWatcher::new(
        move |res| {
            let _ = tx.send(res);
        },
        Config::default(),
    )
    .map_err(|e| format!("create watcher: {e}"))?;

    // Ensure the vault exists so watching never fails on first run.
    let _ = std::fs::create_dir_all(vault);
    watcher
        .watch(vault, RecursiveMode::Recursive)
        .map_err(|e| format!("watch vault {}: {e}", vault.display()))?;

    let vault_owned = vault.to_path_buf();
    let label = label.to_owned();
    std::thread::spawn(move || {
        // Block for the first event, then drain for DEBOUNCE collecting names.
        while let Ok(first) = rx.recv() {
            let mut batch: BTreeSet<String> = BTreeSet::new();
            if let Ok(event) = first {
                batch.extend(affected_filenames(&vault_owned, &event));
            }
            loop {
                match rx.recv_timeout(DEBOUNCE) {
                    Ok(Ok(event)) => batch.extend(affected_filenames(&vault_owned, &event)),
                    Ok(Err(_)) => continue,
                    Err(_) => break, // quiet period elapsed or channel closed
                }
            }
            if !batch.is_empty()
                && app
                    .emit_to(
                        label.as_str(),
                        "vault-changed",
                        batch.into_iter().collect::<Vec<_>>(),
                    )
                    .is_err()
            {
                break; // app/window is gone
            }
        }
    });

    Ok(watcher)
}

/// Start watching `vault` for the `"main"` window. Delegates to
/// [`start_for_window`] with label `"main"`; kept so existing
/// callers keep working. Per-window watchers should call
/// `start_for_window` directly with their own window label.
pub fn start(app: AppHandle, vault: &Path) -> Result<RecommendedWatcher, String> {
    start_for_window(app, vault, "main")
}

#[cfg(test)]
mod tests {
    use super::*;
    use notify::event::{CreateKind, DataChange, EventKind, ModifyKind, RemoveKind};
    use std::path::PathBuf;

    fn ev(paths: Vec<PathBuf>) -> Event {
        Event {
            kind: EventKind::Modify(ModifyKind::Data(DataChange::Any)),
            paths,
            ..Default::default()
        }
    }

    #[test]
    fn includes_non_md_files_and_ignores_temp_files() {
        let names = affected_filenames(
            Path::new("vault"),
            &ev(vec![
                PathBuf::from("vault/.note.md.tmp-123"),
                PathBuf::from("vault/readme.txt"),
                PathBuf::from("vault/real.md"),
            ]),
        );
        assert_eq!(names, vec!["readme.txt".to_string(), "real.md".to_string()]);
    }

    #[test]
    fn dedups_and_sorts() {
        let names = affected_filenames(
            Path::new("vault"),
            &ev(vec![
                PathBuf::from("vault/b.md"),
                PathBuf::from("vault/a.md"),
                PathBuf::from("vault/b.md"),
            ]),
        );
        assert_eq!(names, vec!["a.md".to_string(), "b.md".to_string()]);
    }

    #[test]
    fn remove_events_still_report_the_relative_path() {
        let event = Event {
            kind: EventKind::Remove(RemoveKind::File),
            paths: vec![PathBuf::from("vault/gone.md")],
            ..Default::default()
        };
        assert_eq!(
            affected_filenames(Path::new("vault"), &event),
            vec!["gone.md".to_string()]
        );
        let _ = CreateKind::File;
    }

    #[test]
    fn nested_path_reports_relative_forward_slash_path() {
        let names = affected_filenames(
            Path::new("vault"),
            &ev(vec![PathBuf::from("vault/Projects/sub/note.md")]),
        );
        assert_eq!(names, vec!["Projects/sub/note.md".to_string()]);
    }

    #[test]
    fn directory_path_reports_relative_path() {
        let names = affected_filenames(
            Path::new("vault"),
            &ev(vec![PathBuf::from("vault/Projects")]),
        );
        assert_eq!(names, vec!["Projects".to_string()]);
    }

    #[test]
    fn ignores_paths_outside_vault() {
        let names = affected_filenames(Path::new("vault"), &ev(vec![PathBuf::from("other/x.md")]));
        assert!(names.is_empty());
    }

    #[test]
    fn ignores_vault_root_itself() {
        let names = affected_filenames(Path::new("vault"), &ev(vec![PathBuf::from("vault")]));
        assert!(names.is_empty());
    }

    #[test]
    fn ignores_hidden_components() {
        let names = affected_filenames(
            Path::new("vault"),
            &ev(vec![
                PathBuf::from("vault/.obsidian/config.json"),
                PathBuf::from("vault/.hidden.md"),
            ]),
        );
        assert!(names.is_empty());
    }
}
