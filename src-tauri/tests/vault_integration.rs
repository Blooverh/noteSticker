//! Integration tests for the vault service, exercised through the
//! public library API exactly as the Tauri commands call it.
//! Always runs against temp dirs - never the real user vault.

use std::fs;

use notesticker_lib::vault::{
    create_note, delete_note, export_note, list_notes, read_note, rename_note, write_note,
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
    assert_eq!(notes[0].title, "Groceries");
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
    for bad in [
        "../outside.md",
        "..\\outside.md",
        "/abs/path.md",
        "sub/note.md",
    ] {
        assert!(read_note(vault, bad).is_err(), "read {bad}");
        assert!(write_note(vault, bad, "x").is_err(), "write {bad}");
        assert!(delete_note(vault, bad).is_err(), "delete {bad}");
    }
    // Nothing was written outside or inside the vault by the bad calls.
    assert_eq!(fs::read_dir(vault).unwrap().count(), 0);
}

#[test]
fn export_writes_a_standalone_copy() {
    let dir = tempdir().unwrap();
    let vault = dir.path();
    let name = create_note(vault).unwrap();
    write_note(vault, &name, "# Export me\n\nbody").unwrap();

    let out_dir = tempdir().unwrap();
    let dest = out_dir.path().join("exported file.md");
    export_note(vault, &name, &dest).unwrap();
    assert_eq!(fs::read_to_string(&dest).unwrap(), "# Export me\n\nbody");
    // The vault note is untouched by export.
    assert_eq!(read_note(vault, &name).unwrap(), "# Export me\n\nbody");
}
