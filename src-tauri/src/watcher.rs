//! Filesystem watcher service: external edits to vault `.md` files
//! (Obsidian, editors, sync tools) are batched and emitted to the UI
//! as a single `vault-changed` event listing affected filenames.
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

/// Extract `.md` basenames affected by an event (temp files are ignored).
pub fn affected_filenames(event: &Event) -> Vec<String> {
    let mut names = Vec::new();
    for path in &event.paths {
        collect_md_basename(path, &mut names);
    }
    names.sort();
    names.dedup();
    names
}

fn collect_md_basename(path: &Path, out: &mut Vec<String>) {
    let is_md = path
        .extension()
        .map(|e| e.to_string_lossy().eq_ignore_ascii_case("md"))
        .unwrap_or(false);
    if !is_md {
        return;
    }
    if let Some(name) = path.file_name() {
        let name = name.to_string_lossy().into_owned();
        if !name.starts_with('.') && !out.contains(&name) {
            out.push(name);
        }
    }
}

/// Start watching `vault` (non-recursive). Returns the watcher; dropping
/// it stops watching. The background thread emits `vault-changed`.
pub fn start(app: AppHandle, vault: &Path) -> Result<RecommendedWatcher, String> {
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
        .watch(vault, RecursiveMode::NonRecursive)
        .map_err(|e| format!("watch vault {}: {e}", vault.display()))?;

    std::thread::spawn(move || {
        // Block for the first event, then drain for DEBOUNCE collecting names.
        while let Ok(first) = rx.recv() {
            let mut batch: BTreeSet<String> = BTreeSet::new();
            if let Ok(event) = first {
                batch.extend(affected_filenames(&event));
            }
            loop {
                match rx.recv_timeout(DEBOUNCE) {
                    Ok(Ok(event)) => batch.extend(affected_filenames(&event)),
                    Ok(Err(_)) => continue,
                    Err(_) => break, // quiet period elapsed or channel closed
                }
            }
            if !batch.is_empty()
                && app
                    .emit("vault-changed", batch.into_iter().collect::<Vec<_>>())
                    .is_err()
            {
                break; // app is gone
            }
        }
    });

    Ok(watcher)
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
    fn ignores_temp_and_non_md_files() {
        let names = affected_filenames(&ev(vec![
            PathBuf::from("vault/.note.md.tmp-123"),
            PathBuf::from("vault/readme.txt"),
            PathBuf::from("vault/real.md"),
        ]));
        assert_eq!(names, vec!["real.md".to_string()]);
    }

    #[test]
    fn dedups_and_sorts() {
        let names = affected_filenames(&ev(vec![
            PathBuf::from("vault/b.md"),
            PathBuf::from("vault/a.md"),
            PathBuf::from("vault/b.md"),
        ]));
        assert_eq!(names, vec!["a.md".to_string(), "b.md".to_string()]);
    }

    #[test]
    fn remove_events_still_report_the_filename() {
        let event = Event {
            kind: EventKind::Remove(RemoveKind::File),
            paths: vec![PathBuf::from("vault/gone.md")],
            ..Default::default()
        };
        assert_eq!(affected_filenames(&event), vec!["gone.md".to_string()]);
        let _ = CreateKind::File;
    }
}
