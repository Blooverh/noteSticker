//! Black-box tests for the vault service, exercised only through the
//! public API in `notesticker_lib::vault`. Always runs against temp
//! dirs - never the real user vault.

use std::fs;

use notesticker_lib::vault::{
    create_file, create_note, delete_note, derive_title, import_note, is_supported_text_extension,
    list_notes, load_metadata, read_note, read_pdf_file, rename_note, save_metadata,
    supported_file_types, validate_filename, validate_relative_entry_path,
    validate_relative_note_path, write_note, Metadata, NoteMeta, MAX_PDF_SIZE_BYTES,
    SUPPORTED_TEXT_FILE_TYPES,
};

fn temp_vault() -> tempfile::TempDir {
    tempfile::tempdir().expect("tempdir")
}

#[test]
fn validate_rejects_traversal_and_unsupported_extensions() {
    assert!(validate_filename("../evil.md").is_err());
    assert!(validate_filename("a/b.md").is_err());
    assert!(validate_filename("a\\b.md").is_err());
    assert!(validate_filename("note.csv").is_err());
    assert!(validate_filename("note.pdf").is_err());
    assert!(validate_filename("note").is_err());
    assert!(validate_filename("").is_err());
    assert!(validate_filename(".md").is_err());
    assert_eq!(validate_filename("ok note.md").unwrap(), "ok note.md");
    assert_eq!(validate_filename("UPPER.MD").unwrap(), "UPPER.MD");
    assert_eq!(validate_filename("note.txt").unwrap(), "note.txt");
    assert_eq!(validate_filename("NOTE.TXT").unwrap(), "NOTE.TXT");
    assert_eq!(validate_filename("  spaced.txt  ").unwrap(), "spaced.txt");

    let err = validate_filename("note.csv").unwrap_err();
    assert!(err.contains("unsupported file type"), "unexpected: {err}");
    assert!(
        err.contains(".md") && err.contains(".txt"),
        "error should list supported extensions: {err}"
    );
}

#[test]
fn supported_file_types_registry_is_ordered_and_serializable() {
    let options = supported_file_types();
    let extensions: Vec<_> = options.iter().map(|o| o.extension.as_str()).collect();
    let labels: Vec<_> = options.iter().map(|o| o.label.as_str()).collect();
    assert_eq!(extensions, vec!["md", "txt"]);
    assert_eq!(labels, vec!["Markdown", "Plain text"]);

    // The runtime list is derived from the single registry constant.
    let from_const: Vec<_> = SUPPORTED_TEXT_FILE_TYPES
        .iter()
        .map(|(ext, label)| (ext.to_string(), label.to_string()))
        .collect();
    let from_options: Vec<_> = options
        .iter()
        .map(|o| (o.extension.clone(), o.label.clone()))
        .collect();
    assert_eq!(from_options, from_const);

    assert_eq!(
        serde_json::to_string(&options).unwrap(),
        r#"[{"extension":"md","label":"Markdown"},{"extension":"txt","label":"Plain text"}]"#
    );

    for supported in ["md", "MD", "Md", "txt", "TXT", "Txt"] {
        assert!(is_supported_text_extension(supported), "{supported}");
    }
    for unsupported in ["pdf", "csv", "", "markdown", "text"] {
        assert!(!is_supported_text_extension(unsupported), "{unsupported}");
    }
}

#[test]
fn create_list_read_roundtrip() {
    let dir = temp_vault();
    let name = create_note(dir.path()).unwrap();
    write_note(dir.path(), &name, "# Shopping\n\nmilk\n").unwrap();
    assert_eq!(
        read_note(dir.path(), &name).unwrap(),
        "# Shopping\n\nmilk\n"
    );

    let notes = list_notes(dir.path(), &Metadata::default()).unwrap();
    assert_eq!(notes.len(), 1);
    // Title is always the filename stem, never the "# Shopping" heading.
    assert_eq!(notes[0].title, name.strip_suffix(".md").unwrap());
    assert_eq!(notes[0].snippet, "milk");
}

#[test]
fn title_is_always_filename_stem_ignoring_content() {
    // Plain first line.
    assert_eq!(derive_title("plain title\nbody", "x.md"), "x");
    // Empty content.
    assert_eq!(
        derive_title("", "2026-01-01-120000.md"),
        "2026-01-01-120000"
    );
    // Deep heading after blank lines.
    assert_eq!(derive_title("\n\n## Deep heading\n", "x.md"), "x");
    // Heading content is ignored: the stem wins.
    assert_eq!(derive_title("# Heading", "plain.md"), "plain");
    // Missing stem falls back to "Untitled".
    assert_eq!(derive_title("# Heading", ""), "Untitled");
}

#[test]
fn rename_and_delete() {
    let dir = temp_vault();
    let name = create_note(dir.path()).unwrap();
    let renamed = rename_note(dir.path(), &name, "My note.md").unwrap();
    assert_eq!(renamed, "My note.md");
    assert!(dir.path().join("My note.md").exists());
    // Renaming onto an existing file is refused.
    let other = create_note(dir.path()).unwrap();
    assert!(rename_note(dir.path(), &other, "My note.md").is_err());
    delete_note(dir.path(), "My note.md").unwrap();
    assert!(!dir.path().join("My note.md").exists());
}

#[test]
fn create_file_creates_empty_supported_files_and_refuses_overwrite() {
    let dir = temp_vault();
    let vault = dir.path().join("new-vault");

    // The vault directory is created if needed.
    assert_eq!(create_file(&vault, "note.md").unwrap(), "note.md");
    assert_eq!(read_note(&vault, "note.md").unwrap(), "");
    assert_eq!(create_file(&vault, "todo.txt").unwrap(), "todo.txt");
    assert_eq!(read_note(&vault, "todo.txt").unwrap(), "");
    assert!(vault.join("note.md").exists());
    assert!(vault.join("todo.txt").exists());

    // Existing files are never overwritten.
    write_note(&vault, "todo.txt", "keep me").unwrap();
    let err = create_file(&vault, "todo.txt").unwrap_err();
    assert!(err.contains("already exists"), "unexpected: {err}");
    assert_eq!(read_note(&vault, "todo.txt").unwrap(), "keep me");

    write_note(&vault, "taken.txt", "keep").unwrap();
    let err = create_file(&vault, "taken.txt").unwrap_err();
    assert_eq!(err, "a file named taken.txt already exists");

    // No atomic-write temp files are left behind.
    let mut names: Vec<_> = fs::read_dir(&vault)
        .unwrap()
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    assert_eq!(names, vec!["note.md", "taken.txt", "todo.txt"]);
}

#[test]
fn create_file_rejects_unsupported_and_unsafe_names() {
    let dir = temp_vault();
    let vault = dir.path();
    for bad in [
        "note.csv",
        "note.pdf",
        "note",
        "sub/note.txt",
        "../evil.txt",
        "a\\b.txt",
        ".txt",
        "",
    ] {
        assert!(
            create_file(vault, bad).is_err(),
            "expected rejection: {bad:?}"
        );
    }
    assert_eq!(fs::read_dir(vault).unwrap().count(), 0);
}

#[test]
fn txt_note_roundtrip_list_rename_delete() {
    let dir = temp_vault();
    let vault = dir.path();

    write_note(vault, "Projects\\todo.txt", "buy milk\n").unwrap();
    assert_eq!(read_note(vault, "Projects/todo.txt").unwrap(), "buy milk\n");
    write_note(vault, "Projects/todo.txt", "buy eggs\n").unwrap();
    assert_eq!(read_note(vault, "Projects/todo.txt").unwrap(), "buy eggs\n");

    let mut meta = Metadata::default();
    meta.notes.insert(
        "Projects/todo.txt".into(),
        NoteMeta {
            pinned: true,
            color: None,
        },
    );
    let notes = list_notes(vault, &meta).unwrap();
    let txt = notes
        .iter()
        .find(|n| n.relative_path == "Projects/todo.txt")
        .expect("txt note listed");
    assert_eq!(txt.kind, "note");
    assert_eq!(txt.extension, "txt");
    assert_eq!(txt.filename, "todo.txt");
    assert_eq!(txt.title, "todo");
    assert_eq!(txt.snippet, "buy eggs");
    assert!(txt.pinned, "pinned lookup is by relative path");

    let renamed = rename_note(vault, "Projects/todo.txt", "Done.TXT").unwrap();
    assert_eq!(renamed, "Projects/Done.TXT");
    assert!(vault.join("Projects").join("Done.TXT").exists());
    assert!(!vault.join("Projects").join("todo.txt").exists());
    assert_eq!(read_note(vault, "Projects/Done.TXT").unwrap(), "buy eggs\n");

    delete_note(vault, "Projects/Done.TXT").unwrap();
    assert!(!vault.join("Projects").join("Done.TXT").exists());
}

#[test]
fn atomic_write_leaves_no_temp_files() {
    let dir = temp_vault();
    let name = create_note(dir.path()).unwrap();
    for i in 0..5 {
        write_note(dir.path(), &name, &format!("version {i}")).unwrap();
    }
    let names: Vec<_> = fs::read_dir(dir.path())
        .unwrap()
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    assert_eq!(names, vec![name.clone()]);
    assert_eq!(read_note(dir.path(), &name).unwrap(), "version 4");
}

#[test]
fn import_copies_content_and_leaves_source_unchanged() {
    let vault_dir = temp_vault();
    // Vault directory does not exist yet: import creates it.
    let vault = vault_dir.path().join("new-vault");
    let external = temp_vault();
    let source = external.path().join("My Note.md");
    fs::write(&source, "# Imported\n\nbody").unwrap();
    let before = fs::read(&source).unwrap();

    let filename = import_note(&vault, &source).unwrap();
    assert_eq!(filename, "My Note.md");
    assert_eq!(validate_filename(&filename).unwrap(), filename);
    assert_eq!(read_note(&vault, &filename).unwrap(), "# Imported\n\nbody");
    assert_eq!(fs::read(&source).unwrap(), before);
    assert_eq!(fs::read_to_string(&source).unwrap(), "# Imported\n\nbody");
}

#[test]
fn import_accepts_uppercase_extension_and_normalizes_md() {
    let vault_dir = temp_vault();
    let external = temp_vault();
    let source = external.path().join("UPPER.MD");
    fs::write(&source, "upper content").unwrap();

    let filename = import_note(vault_dir.path(), &source).unwrap();
    assert_eq!(filename, "UPPER.md");
    assert_eq!(
        read_note(vault_dir.path(), &filename).unwrap(),
        "upper content"
    );
    assert_eq!(fs::read_to_string(&source).unwrap(), "upper content");
}

#[test]
fn import_never_overwrites_and_dedupes() {
    let vault = temp_vault();
    write_note(vault.path(), "note.md", "original").unwrap();
    let external = temp_vault();
    let source = external.path().join("note.md");
    fs::write(&source, "imported").unwrap();
    let before = fs::read(&source).unwrap();

    let first = import_note(vault.path(), &source).unwrap();
    assert_eq!(first, "note-2.md");
    assert_eq!(read_note(vault.path(), "note.md").unwrap(), "original");
    assert_eq!(read_note(vault.path(), &first).unwrap(), "imported");

    // Importing the same source again dedupes instead of overwriting.
    let second = import_note(vault.path(), &source).unwrap();
    assert_eq!(second, "note-3.md");
    assert_eq!(read_note(vault.path(), "note.md").unwrap(), "original");
    assert_eq!(read_note(vault.path(), &first).unwrap(), "imported");
    assert_eq!(read_note(vault.path(), &second).unwrap(), "imported");
    assert_eq!(fs::read(&source).unwrap(), before);
}

#[test]
fn import_rejects_non_md_missing_and_directory_sources() {
    let vault = temp_vault();
    let external = temp_vault();

    let txt = external.path().join("notes.txt");
    fs::write(&txt, "not markdown").unwrap();
    assert!(import_note(vault.path(), &txt).is_err());

    let missing = external.path().join("missing.md");
    assert!(import_note(vault.path(), &missing).is_err());

    let dir_source = external.path().join("folder.md");
    fs::create_dir(&dir_source).unwrap();
    assert!(import_note(vault.path(), &dir_source).is_err());

    assert!(list_notes(vault.path(), &Metadata::default())
        .unwrap()
        .is_empty());
}

#[test]
fn import_sanitizes_unsafe_stem_characters() {
    // Some platforms (Windows) forbid creating a source file whose stem
    // contains e.g. `:`/`?` at all. Where the OS allows the file,
    // importing it must land under a `validate_filename`-legal name.
    let vault = temp_vault();
    let external = temp_vault();
    let source = external.path().join("a:b?c.md");
    if fs::write(&source, "unsafe stem").is_ok() {
        let filename = import_note(vault.path(), &source).unwrap();
        assert_eq!(validate_filename(&filename).unwrap(), filename);
        assert!(!filename.chars().any(|c| ":?*\"<>|/\\".contains(c)));
        assert_eq!(read_note(vault.path(), &filename).unwrap(), "unsafe stem");
        assert_eq!(fs::read_to_string(&source).unwrap(), "unsafe stem");
    }

    // Truncation through the public API: a 150-char stem imports under
    // a filename whose stem is truncated to 100 chars.
    let long_source = external.path().join(format!("{}.md", "x".repeat(150)));
    fs::write(&long_source, "long stem").unwrap();
    let filename = import_note(vault.path(), &long_source).unwrap();
    let stem = filename.strip_suffix(".md").unwrap();
    assert_eq!(stem.chars().count(), 100);
}

#[test]
fn read_pdf_returns_exact_binary_bytes_and_leaves_source_unchanged() {
    let external = temp_vault();
    let source = external.path().join("doc.pdf");
    // Non-UTF8 binary content, including NUL and invalid sequences.
    let bytes: Vec<u8> = vec![
        0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x00, 0xff, 0xfe, 0x80, 0x81,
    ];
    fs::write(&source, &bytes).unwrap();

    assert_eq!(read_pdf_file(&source).unwrap(), bytes);
    assert_eq!(fs::read(&source).unwrap(), bytes);
}

#[test]
fn read_pdf_accepts_uppercase_extension() {
    let external = temp_vault();
    let source = external.path().join("DOC.PDF");
    fs::write(&source, b"%PDF-upper").unwrap();

    assert_eq!(read_pdf_file(&source).unwrap(), b"%PDF-upper");
}

#[test]
fn read_pdf_rejects_non_pdf_extension() {
    let external = temp_vault();
    let source = external.path().join("notes.txt");
    fs::write(&source, "not a pdf").unwrap();

    let err = read_pdf_file(&source).unwrap_err();
    assert_eq!(err, "only .pdf files can be opened");
}

#[test]
fn read_pdf_rejects_missing_file() {
    let external = temp_vault();
    let source = external.path().join("missing.pdf");

    assert!(read_pdf_file(&source).is_err());
}

#[test]
fn read_pdf_rejects_directory_named_pdf() {
    let external = temp_vault();
    let source = external.path().join("folder.pdf");
    fs::create_dir(&source).unwrap();

    assert!(read_pdf_file(&source).is_err());
}

#[test]
fn read_pdf_size_limit_rejects_oversized_without_huge_fixture() {
    assert_eq!(MAX_PDF_SIZE_BYTES, 100 * 1024 * 1024);
    let external = temp_vault();
    let source = external.path().join("big.pdf");
    let file = fs::File::create(&source).unwrap();
    file.set_len(MAX_PDF_SIZE_BYTES + 1).unwrap();
    drop(file);

    // Production checks the metadata length before reading, so the
    // oversized file is rejected without reading 100 MiB into memory.
    let err = read_pdf_file(&source).unwrap_err();
    assert!(err.contains("limit"), "unexpected error: {err}");
}

#[test]
fn metadata_roundtrip_and_corrupt_fallback() {
    let dir = temp_vault();
    let path = dir.path().join("metadata.json");
    let mut meta = Metadata {
        last_opened: Some("a.md".into()),
        ..Default::default()
    };
    meta.notes.insert(
        "a.md".into(),
        NoteMeta {
            pinned: true,
            color: None,
        },
    );
    save_metadata(&path, &meta).unwrap();
    let loaded = load_metadata(&path);
    assert_eq!(loaded.last_opened.as_deref(), Some("a.md"));
    assert!(loaded.notes["a.md"].pinned);

    fs::write(&path, "{not json").unwrap();
    assert_eq!(load_metadata(&path).last_opened, None);
}

#[test]
fn validate_relative_note_path_accepts_and_rejects() {
    assert_eq!(validate_relative_note_path("a/b.md").unwrap(), "a/b.md");
    assert_eq!(validate_relative_note_path("note.md").unwrap(), "note.md");
    assert_eq!(validate_relative_note_path("a\\b.md").unwrap(), "a/b.md");
    assert_eq!(
        validate_relative_note_path("Projects/My note.MD").unwrap(),
        "Projects/My note.MD"
    );
    assert_eq!(
        validate_relative_note_path("a/note.txt").unwrap(),
        "a/note.txt"
    );
    assert_eq!(
        validate_relative_note_path("Projects/Todo.TXT").unwrap(),
        "Projects/Todo.TXT"
    );
    for bad in [
        "../evil.md",
        "a/../../evil.md",
        "/abs.md",
        "\\abs.md",
        "C:\\evil.md",
        "C:/evil.md",
        "C:evil.md",
        "a//b.md",
        ".hidden/note.md",
        "a/note.csv",
        "a/note.pdf",
        "a/note",
        "a/.md",
        "",
        "   ",
        "a/b.md/",
        "./note.md",
        "a/./b.md",
        "a/../b.md",
        "a/.hidden.md",
        ".md",
        "a\\..\\evil.md",
    ] {
        assert!(
            validate_relative_note_path(bad).is_err(),
            "expected rejection: {bad:?}"
        );
    }
    // NUL anywhere is rejected.
    assert!(validate_relative_note_path("a/b\u{0}.md").is_err());
}

#[test]
fn validate_relative_entry_path_accepts_and_rejects() {
    assert_eq!(validate_relative_entry_path("a/b.pdf").unwrap(), "a/b.pdf");
    assert_eq!(validate_relative_entry_path("dir").unwrap(), "dir");
    assert_eq!(validate_relative_entry_path("file").unwrap(), "file");
    assert_eq!(
        validate_relative_entry_path("a\\b\\c.csv").unwrap(),
        "a/b/c.csv"
    );
    assert_eq!(
        validate_relative_entry_path("Projects/archive.tar.gz").unwrap(),
        "Projects/archive.tar.gz"
    );
    for bad in [
        "../evil.md",
        "a/../../evil",
        "/abs",
        "\\abs",
        "C:\\evil",
        "C:/evil",
        ".hidden/note.md",
        "a/.hidden",
        "a//b",
        "",
        "   ",
        "..",
        ".",
        "a/b/",
    ] {
        assert!(
            validate_relative_entry_path(bad).is_err(),
            "expected rejection: {bad:?}"
        );
    }
    assert!(validate_relative_entry_path("a/b\u{0}.pdf").is_err());
}

#[test]
fn recursive_listing_includes_dirs_files_and_skips_hidden() {
    let vault_dir = temp_vault();
    let vault = vault_dir.path();
    fs::write(vault.join("root.md"), "# Root\n\nroot body").unwrap();
    let projects = vault.join("Projects");
    let nested = projects.join("Nested");
    fs::create_dir_all(&nested).unwrap();
    fs::write(projects.join("idea.md"), "# Idea\n\nidea body").unwrap();
    fs::write(projects.join("todo.txt"), "# Todo\n\ntxt body").unwrap();
    fs::write(projects.join("report.pdf"), b"%PDF-fake").unwrap();
    fs::write(projects.join("data.csv"), "a,b").unwrap();
    fs::write(projects.join("README"), "extensionless").unwrap();
    fs::write(projects.join("archive.tar.gz"), b"gz").unwrap();
    fs::write(nested.join("deep.pdf"), b"%PDF-deep").unwrap();
    fs::create_dir(vault.join("EmptyDir")).unwrap();
    // Hidden entries (file, dir subtree, in-flight temp-style name).
    fs::write(vault.join(".hidden.md"), "hidden").unwrap();
    fs::create_dir_all(vault.join(".hiddenDir")).unwrap();
    fs::write(vault.join(".hiddenDir").join("secret.md"), "secret").unwrap();
    fs::write(projects.join(".hiddenFile.md"), "hidden").unwrap();
    fs::write(vault.join(".root.md.tmp-1-1"), "temp").unwrap();

    let mut meta = Metadata::default();
    meta.notes.insert(
        "Projects/idea.md".into(),
        NoteMeta {
            pinned: true,
            color: None,
        },
    );
    meta.notes.insert(
        "root.md".into(),
        NoteMeta {
            pinned: false,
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
            "Projects/archive.tar.gz",
            "Projects/data.csv",
            "Projects/idea.md",
            "Projects/report.pdf",
            "Projects/todo.txt",
            "root.md",
        ]
    );
    assert!(!relative_paths
        .iter()
        .any(|p| p.split('/').any(|c| c.starts_with('.'))));

    let by_relative = |rel: &str| {
        notes
            .iter()
            .find(|n| n.relative_path == rel)
            .unwrap_or_else(|| panic!("missing entry {rel}"))
    };

    let root = by_relative("root.md");
    assert_eq!(root.kind, "note");
    assert_eq!(root.extension, "md");
    assert_eq!(root.filename, "root.md");
    assert_eq!(root.title, "root");
    assert_eq!(root.snippet, "root body");
    assert!(!root.pinned);

    let idea = by_relative("Projects/idea.md");
    assert_eq!(idea.kind, "note");
    assert_eq!(idea.extension, "md");
    assert_eq!(idea.filename, "idea.md");
    assert_eq!(idea.title, "idea");
    assert_eq!(idea.snippet, "idea body");
    assert!(idea.pinned, "pinned lookup is by relative path");

    let todo = by_relative("Projects/todo.txt");
    assert_eq!(todo.kind, "note");
    assert_eq!(todo.extension, "txt");
    assert_eq!(todo.filename, "todo.txt");
    assert_eq!(todo.title, "todo");
    assert_eq!(todo.snippet, "txt body");
    assert!(!todo.pinned);

    let report = by_relative("Projects/report.pdf");
    assert_eq!(report.kind, "pdf");
    assert_eq!(report.extension, "pdf");
    assert_eq!(report.filename, "report.pdf");
    assert_eq!(report.title, "report");
    assert_eq!(report.snippet, "Projects");
    assert!(!report.pinned);

    let csv = by_relative("Projects/data.csv");
    assert_eq!(csv.kind, "file");
    assert_eq!(csv.extension, "csv");
    assert_eq!(csv.title, "data");
    assert_eq!(csv.snippet, "Projects");

    let readme = by_relative("Projects/README");
    assert_eq!(readme.kind, "file");
    assert_eq!(readme.extension, "");
    assert_eq!(readme.title, "README");
    assert_eq!(readme.snippet, "Projects");

    let archive = by_relative("Projects/archive.tar.gz");
    assert_eq!(archive.kind, "file");
    assert_eq!(archive.extension, "gz");
    assert_eq!(archive.filename, "archive.tar.gz");
    assert_eq!(archive.title, "archive.tar");

    let deep = by_relative("Projects/Nested/deep.pdf");
    assert_eq!(deep.kind, "pdf");
    assert_eq!(deep.filename, "deep.pdf");
    assert_eq!(deep.snippet, "Projects/Nested");

    let projects_entry = by_relative("Projects");
    assert_eq!(projects_entry.kind, "directory");
    assert_eq!(projects_entry.extension, "");
    assert_eq!(projects_entry.filename, "Projects");
    assert_eq!(projects_entry.title, "Projects");
    assert_eq!(projects_entry.snippet, "");
    assert!(!projects_entry.pinned);

    let nested_entry = by_relative("Projects/Nested");
    assert_eq!(nested_entry.kind, "directory");
    assert_eq!(nested_entry.filename, "Nested");
    assert_eq!(nested_entry.snippet, "Projects");

    let empty = by_relative("EmptyDir");
    assert_eq!(empty.kind, "directory");
    assert_eq!(empty.title, "EmptyDir");
    assert_eq!(empty.snippet, "");

    // The vault root itself is never emitted.
    assert!(notes.iter().all(|n| !n.relative_path.is_empty()));
}

#[test]
fn subdir_note_roundtrip_rename_and_delete() {
    let vault_dir = temp_vault();
    let vault = vault_dir.path();

    // Write creates the parent directory; backslash separators work.
    write_note(vault, "Projects\\idea.md", "# Idea\n\nv1").unwrap();
    assert_eq!(
        read_note(vault, "Projects/idea.md").unwrap(),
        "# Idea\n\nv1"
    );
    // Atomic overwrite in place, leaving no temp files behind.
    write_note(vault, "Projects/idea.md", "v2").unwrap();
    assert_eq!(read_note(vault, "Projects/idea.md").unwrap(), "v2");
    let names: Vec<_> = fs::read_dir(vault.join("Projects"))
        .unwrap()
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    assert_eq!(names, vec!["idea.md"]);

    // Rename stays in the same directory and returns the relative path.
    let renamed = rename_note(vault, "Projects/idea.md", "Renamed.md").unwrap();
    assert_eq!(renamed, "Projects/Renamed.md");
    assert!(vault.join("Projects").join("Renamed.md").exists());
    assert!(!vault.join("Renamed.md").exists());
    assert_eq!(read_note(vault, "Projects/Renamed.md").unwrap(), "v2");

    // No-op rename when the destination is the old path.
    assert_eq!(
        rename_note(vault, "Projects/Renamed.md", "Renamed.md").unwrap(),
        "Projects/Renamed.md"
    );

    // Renaming onto an existing sibling is refused.
    write_note(vault, "Projects/Other.md", "other").unwrap();
    assert!(rename_note(vault, "Projects/Renamed.md", "Other.md").is_err());

    // Missing-note errors report the relative path.
    let err = rename_note(vault, "Projects/missing.md", "New.md").unwrap_err();
    assert!(err.contains("Projects/missing.md"), "unexpected: {err}");

    // Root rename is unchanged: basename in, basename out.
    write_note(vault, "root.md", "root body").unwrap();
    assert_eq!(
        rename_note(vault, "root.md", "Root2.md").unwrap(),
        "Root2.md"
    );
    assert!(vault.join("Root2.md").exists());

    // Delete works through the relative path.
    delete_note(vault, "Projects/Renamed.md").unwrap();
    assert!(!vault.join("Projects").join("Renamed.md").exists());
}

#[cfg(unix)]
#[test]
fn recursive_listing_skips_symlinks() {
    let vault_dir = temp_vault();
    let vault = vault_dir.path();
    fs::write(vault.join("root.md"), "body").unwrap();
    let outside = temp_vault();
    fs::write(outside.path().join("outside.md"), "outside").unwrap();
    std::os::unix::fs::symlink(outside.path().join("outside.md"), vault.join("linked.md")).unwrap();
    std::os::unix::fs::symlink(outside.path(), vault.join("linked-dir")).unwrap();

    let notes = list_notes(vault, &Metadata::default()).unwrap();
    assert_eq!(notes.len(), 1);
    assert_eq!(notes[0].relative_path, "root.md");
}
