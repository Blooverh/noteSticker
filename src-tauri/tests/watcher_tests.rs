//! Black-box tests for the watcher service via `notesticker_lib::watcher`.
//! Exercised through the public library API exactly as the app calls it.

use std::path::{Path, PathBuf};

use notesticker_lib::watcher::affected_filenames;
use notify::event::{CreateKind, DataChange, EventKind, ModifyKind, RemoveKind};
use notify::Event;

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
