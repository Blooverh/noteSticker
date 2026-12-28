//! Integration tests for the vault service, exercised through the
//! public library API exactly as the Tauri commands call it.
//! Always runs against temp dirs - never the real user vault.

use std::fs;

use notesticker_lib::vault::{
    create_file, create_note, delete_note, list_notes, read_note, rename_note,
    supported_file_types, validate_relative_entry_path, validate_relative_note_path, write_note,
    Metadata, NoteMeta,
};
use tempfile::tempdir;

#[test]
fn full_note_lifecycle() {
    let dir = tempdir().unwrap();
    let vault = dir.path();

    let name = create_note(vault).unwrap();
    assert!(name.ends_with(".md"));

    write_note(vault, &name, "# Groceries\n\n- milk\n- eggs\n").unwrap();
    assert_eq!(
        read_note(vault, &name).unwrap(),
        "# Groceries\n\n- milk\n- eggs\n"
    );

    let notes = list_notes(vault, &Metadata::default()).unwrap();
    assert_eq!(notes.len(), 1);
    // Title is always the filename stem, never the "# Groceries" heading.
    assert_eq!(notes[0].title, name.strip_suffix(".md").unwrap());
    assert!(notes[0].snippet.contains("milk"));

    let renamed = rename_note(vault, &name, "Groceries.md").unwrap();
    assert!(!vault.join(&name).exists());
    assert!(vault.join(&renamed).exists());

    delete_note(vault, &renamed).unwrap();
    assert!(list_notes(vault, &Metadata::default()).unwrap().is_empty());
}

#[test]
fn pinned_metadata_flows_into_listing() {
    let dir = tempdir().unwrap();
    let vault = dir.path();
    let a = create_note(vault).unwrap();
    let b = create_note(vault).unwrap();
    write_note(vault, &a, "# A").unwrap();
    write_note(vault, &b, "# B").unwrap();

    let mut meta = Metadata::default();
    meta.notes.insert(
        b.clone(),
        NoteMeta {
            pinned: true,
            color: None,
        },
    );
    let notes = list_notes(vault, &meta).unwrap();
    let pinned: Vec<_> = notes
        .iter()
        .filter(|n| n.pinned)
        .map(|n| n.filename.clone())
        .collect();
    assert_eq!(pinned, vec![b]);
}

#[test]
fn traversal_is_rejected_by_every_entry_point() {
    let dir = tempdir().unwrap();
    let vault = dir.path();
    // Note: `sub/note.md` is no longer bad input - subdirectory notes are
    // addressed by vault-relative path (covered below). Traversal,
    // absolute, hidden, and unsupported-extension relative paths stay
    // rejected.
    for bad in [
        "../outside.md",
        "..\\outside.md",
        "/abs/path.md",
        "C:\\outside.md",
        ".hidden/note.md",
        "sub/note.csv",
    ] {
        assert!(read_note(vault, bad).is_err(), "read {bad}");
        assert!(write_note(vault, bad, "x").is_err(), "write {bad}");
        assert!(delete_note(vault, bad).is_err(), "delete {bad}");
    }
    // Nothing was written outside or inside the vault by the bad calls.
    assert_eq!(fs::read_dir(vault).unwrap().count(), 0);
}

#[test]
fn supported_file_types_are_exposed_to_commands() {
    let options = supported_file_types();
    assert_eq!(options.len(), 2);
    assert_eq!(options[0].extension, "md");
    assert_eq!(options[0].label, "Markdown");
    assert_eq!(options[1].extension, "txt");
    assert_eq!(options[1].label, "Plain text");
    assert_eq!(
        serde_json::to_string(&options).unwrap(),
        r#"[{"extension":"md","label":"Markdown"},{"extension":"txt","label":"Plain text"}]"#
    );
}

#[test]
fn create_file_lifecycle_for_md_and_txt() {
    let dir = tempdir().unwrap();
    let vault = dir.path();

    for name in ["note.md", "todo.txt"] {
        assert_eq!(create_file(vault, name).unwrap(), name);
        assert_eq!(read_note(vault, name).unwrap(), "");
        assert!(vault.join(name).exists());
    }
    // Existing files are never overwritten.
    write_note(vault, "todo.txt", "hello").unwrap();
    let err = create_file(vault, "todo.txt").unwrap_err();
    assert!(err.contains("already exists"), "unexpected: {err}");
    assert_eq!(read_note(vault, "todo.txt").unwrap(), "hello");

    // Unsupported extensions and traversal are rejected.
    assert!(create_file(vault, "data.csv").is_err());
    assert!(create_file(vault, "sub/note.txt").is_err());
    assert!(create_file(vault, "../outside.txt").is_err());

    let notes = list_notes(vault, &Metadata::default()).unwrap();
    let todo = notes
        .iter()
        .find(|n| n.filename == "todo.txt")
        .expect("todo.txt listed");
    assert_eq!(todo.kind, "note");
    assert_eq!(todo.extension, "txt");
    assert_eq!(todo.title, "todo");

    assert_eq!(
        rename_note(vault, "todo.txt", "done.txt").unwrap(),
        "done.txt"
    );
    assert_eq!(read_note(vault, "done.txt").unwrap(), "hello");
    delete_note(vault, "done.txt").unwrap();
    assert!(!vault.join("done.txt").exists());
}

#[test]
fn recursive_listing_includes_subdirs_files_and_skips_hidden() {
    let dir = tempdir().unwrap();
    let vault = dir.path();
    fs::write(vault.join("root.md"), "# Root\n\nroot body").unwrap();
    let projects = vault.join("Projects");
    fs::create_dir_all(projects.join("Nested")).unwrap();
    fs::write(projects.join("idea.md"), "# Idea\n\nidea body").unwrap();
    fs::write(projects.join("todo.txt"), "# Todo\n\ntxt body").unwrap();
    fs::write(projects.join("report.pdf"), b"%PDF-fake").unwrap();
    fs::write(projects.join("data.csv"), "a,b").unwrap();
    fs::write(projects.join("README"), "extensionless").unwrap();
    fs::write(projects.join("Nested").join("deep.pdf"), b"%PDF-deep").unwrap();
    fs::create_dir(vault.join("EmptyDir")).unwrap();
    fs::write(vault.join(".hidden.md"), "hidden").unwrap();
    fs::create_dir_all(vault.join(".hiddenDir")).unwrap();
    fs::write(vault.join(".hiddenDir").join("secret.md"), "secret").unwrap();

    let mut meta = Metadata::default();
    meta.notes.insert(
        "Projects/idea.md".into(),
        NoteMeta {
            pinned: true,
            color: None,
        },
    );

    let notes = list_notes(vault, &meta).unwrap();
    let mut relative_paths: Vec<_> = notes.iter().map(|n| n.relative_path.clone()).collect();
    relative_paths.sort();
    assert_eq!(
        relative_paths,
        vec![
            "EmptyDir",
            "Projects",
            "Projects/Nested",
            "Projects/Nested/deep.pdf",
            "Projects/README",
            "Projects/data.csv",
            "Projects/idea.md",
            "Projects/report.pdf",
            "Projects/todo.txt",
            "root.md",
        ]
    );

    let by_relative = |rel: &str| {
        notes
            .iter()
            .find(|n| n.relative_path == rel)
            .unwrap_or_else(|| panic!("missing entry {rel}"))
    };

    let idea = by_relative("Projects/idea.md");
    assert_eq!(idea.kind, "note");
    assert_eq!(idea.extension, "md");
    assert_eq!(idea.filename, "idea.md");
    assert!(idea.pinned);

    let todo = by_relative("Projects/todo.txt");
    assert_eq!(todo.kind, "note");
    assert_eq!(todo.extension, "txt");
    assert_eq!(todo.filename, "todo.txt");
    assert_eq!(todo.title, "todo");
    assert_eq!(todo.snippet, "txt body");

    let report = by_relative("Projects/report.pdf");
    assert_eq!(report.kind, "pdf");
    assert_eq!(report.extension, "pdf");
    assert_eq!(report.title, "report");
    // Non-note snippet is the parent relative path.
    assert_eq!(report.snippet, "Projects");
    assert!(!report.pinned);

    let csv = by_relative("Projects/data.csv");
    assert_eq!(csv.kind, "file");
    assert_eq!(csv.extension, "csv");

    let readme = by_relative("Projects/README");
    assert_eq!(readme.kind, "file");
    assert_eq!(readme.extension, "");

    let projects_entry = by_relative("Projects");
    assert_eq!(projects_entry.kind, "directory");
    assert_eq!(projects_entry.extension, "");
    assert_eq!(projects_entry.snippet, "");

    assert_eq!(by_relative("EmptyDir").kind, "directory");
}

#[test]
fn subdir_note_roundtrip_rename_and_delete() {
    let dir = tempdir().unwrap();
    let vault = dir.path();

    write_note(vault, "Projects/idea.md", "# Idea\n\nv1").unwrap();
    assert_eq!(
        read_note(vault, "Projects/idea.md").unwrap(),
        "# Idea\n\nv1"
    );
    write_note(vault, "Projects/idea.md", "v2").unwrap();
    assert_eq!(read_note(vault, "Projects/idea.md").unwrap(), "v2");

    let renamed = rename_note(vault, "Projects/idea.md", "Renamed.md").unwrap();
    assert_eq!(renamed, "Projects/Renamed.md");
    assert!(vault.join("Projects").join("Renamed.md").exists());
    assert!(!vault.join("Renamed.md").exists());
    assert_eq!(read_note(vault, "Projects/Renamed.md").unwrap(), "v2");

    // Root rename is unchanged.
    write_note(vault, "root.md", "root body").unwrap();
    assert_eq!(
        rename_note(vault, "root.md", "Root2.md").unwrap(),
        "Root2.md"
    );
    assert!(vault.join("Root2.md").exists());

    delete_note(vault, "Projects/Renamed.md").unwrap();
    assert!(!vault.join("Projects").join("Renamed.md").exists());
}

#[test]
fn relative_path_validators_accept_and_reject() {
    assert_eq!(validate_relative_note_path("a/b.md").unwrap(), "a/b.md");
    assert_eq!(validate_relative_note_path("note.md").unwrap(), "note.md");
    assert_eq!(validate_relative_note_path("a\\b.md").unwrap(), "a/b.md");
    assert_eq!(
        validate_relative_note_path("a/note.txt").unwrap(),
        "a/note.txt"
    );
    for bad in [
        "../evil.md",
        "a/../../evil.md",
        "/abs.md",
        "C:\\evil.md",
        "a//b.md",
        ".hidden/note.md",
        "a/note.csv",
        "a/.md",
        "",
    ] {
        assert!(validate_relative_note_path(bad).is_err(), "{bad}");
    }

    assert_eq!(validate_relative_entry_path("a/b.pdf").unwrap(), "a/b.pdf");
    assert_eq!(validate_relative_entry_path("dir").unwrap(), "dir");
    assert_eq!(validate_relative_entry_path("file").unwrap(), "file");
    for bad in ["../evil", "/abs", "C:\\evil", ".hidden/x", "a//b", ""] {
        assert!(validate_relative_entry_path(bad).is_err(), "{bad}");
    }
}
