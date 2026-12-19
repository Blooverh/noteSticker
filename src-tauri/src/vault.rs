//! Vault storage service: one pure `.md` file per note.
//!
//! Invariants:
//! - File content is exactly what the user typed (no frontmatter).
//! - Writes are atomic (temp file in same dir + fsync + rename).
//! - Filenames are strictly validated (single component, `.md`, no traversal).
//! - Pinned/last-opened metadata lives in the app-data sidecar `metadata.json`,
//!   never inside the `.md` files.

use std::collections::BTreeMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct NoteMeta {
    #[serde(default)]
    pub pinned: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Metadata {
    #[serde(default)]
    pub last_opened: Option<String>,
    #[serde(default)]
    pub notes: BTreeMap<String, NoteMeta>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteSummary {
    pub filename: String,
    pub title: String,
    pub snippet: String,
    /// Unix seconds.
    pub modified: Option<u64>,
    pub pinned: bool,
}

pub fn load_metadata(path: &Path) -> Metadata {
    match fs::read_to_string(path) {
        Ok(raw) => serde_json::from_str(&raw).unwrap_or_default(),
        Err(_) => Metadata::default(),
    }
}

pub fn save_metadata(path: &Path, metadata: &Metadata) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("create metadata dir: {e}"))?;
    }
    let raw =
        serde_json::to_string_pretty(metadata).map_err(|e| format!("serialize metadata: {e}"))?;
    write_atomic(path, &raw)
}

/// Validate a user-supplied note filename and return it unchanged if safe.
pub fn validate_filename(name: &str) -> Result<String, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("file name is empty".into());
    }
    if name.contains('/') || name.contains('\\') || name.contains('\0') {
        return Err("file name must not contain path separators".into());
    }
    let path = Path::new(name);
    if path.components().count() != 1
        || path.file_name().map(|n| n.to_string_lossy().into_owned()) != Some(name.to_string())
    {
        return Err("file name must be a single path component".into());
    }
    let stem = path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    if stem.is_empty() || stem == "." || stem == ".." || stem.trim().is_empty() {
        return Err("file name stem is invalid".into());
    }
    match path.extension().and_then(|e| e.to_str()) {
        Some(ext) if ext.eq_ignore_ascii_case("md") => Ok(name.to_string()),
        _ => Err("only .md files are supported".into()),
    }
}

fn note_path(vault: &Path, filename: &str) -> Result<PathBuf, String> {
    let safe = validate_filename(filename)?;
    Ok(vault.join(safe))
}

/// Atomic write: temp file in the same directory, fsync, then rename over.
pub fn write_atomic(path: &Path, content: &str) -> Result<(), String> {
    let dir = path
        .parent()
        .ok_or_else(|| "path has no parent directory".to_string())?;
    fs::create_dir_all(dir).map_err(|e| format!("create directory {}: {e}", dir.display()))?;
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or_default();
    let tmp_name = format!(
        ".{}.tmp-{}-{stamp}",
        path.file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| "note".into()),
        std::process::id()
    );
    let tmp_path = dir.join(tmp_name);
    {
        let mut file = fs::File::create(&tmp_path).map_err(|e| format!("create temp file: {e}"))?;
        file.write_all(content.as_bytes())
            .map_err(|e| format!("write temp file: {e}"))?;
        file.sync_all()
            .map_err(|e| format!("sync temp file: {e}"))?;
    }
    fs::rename(&tmp_path, path).map_err(|e| {
        let _ = fs::remove_file(&tmp_path);
        format!("rename temp file into place: {e}")
    })
}

pub fn derive_title(content: &str, filename: &str) -> String {
    for raw in content.lines() {
        let line = raw.trim();
        if line.is_empty() {
            continue;
        }
        let heading = line.trim_start_matches('#').trim();
        let title: String = heading.chars().take(80).collect();
        return if heading.len() > 80 {
            format!("{title}…")
        } else if title.is_empty() {
            "Untitled".to_string()
        } else {
            title
        };
    }
    Path::new(filename)
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Untitled".to_string())
}

pub fn derive_snippet(content: &str) -> String {
    let mut lines = content
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('#'));
    let joined = lines.by_ref().take(2).collect::<Vec<_>>().join(" ");
    let snippet: String = joined.chars().take(120).collect();
    if joined.len() > 120 {
        format!("{snippet}…")
    } else {
        snippet
    }
}

pub fn list_notes(vault: &Path, metadata: &Metadata) -> Result<Vec<NoteSummary>, String> {
    fs::create_dir_all(vault).map_err(|e| format!("create vault {}: {e}", vault.display()))?;
    let mut summaries = Vec::new();
    let entries =
        fs::read_dir(vault).map_err(|e| format!("read vault {}: {e}", vault.display()))?;
    for entry in entries.flatten() {
        let path = entry.path();
        let is_md = path
            .extension()
            .map(|e| e.to_string_lossy().eq_ignore_ascii_case("md"))
            .unwrap_or(false);
        if !is_md {
            continue;
        }
        let filename = match path.file_name() {
            Some(n) => n.to_string_lossy().into_owned(),
            None => continue,
        };
        // Skip our own in-flight atomic-write temp files.
        if filename.starts_with('.') {
            continue;
        }
        let content = fs::read(&path)
            .map(|b| String::from_utf8_lossy(&b).into_owned())
            .unwrap_or_default();
        let modified = entry
            .metadata()
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs());
        summaries.push(NoteSummary {
            title: derive_title(&content, &filename),
            snippet: derive_snippet(&content),
            pinned: metadata
                .notes
                .get(&filename)
                .map(|m| m.pinned)
                .unwrap_or(false),
            filename,
            modified,
        });
    }
    Ok(summaries)
}

pub fn read_note(vault: &Path, filename: &str) -> Result<String, String> {
    let path = note_path(vault, filename)?;
    let bytes = fs::read(&path).map_err(|e| format!("read {}: {e}", path.display()))?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

pub fn write_note(vault: &Path, filename: &str, content: &str) -> Result<(), String> {
    let path = note_path(vault, filename)?;
    write_atomic(&path, content)
}

/// Create a new note with a timestamp filename. Returns the filename.
pub fn create_note(vault: &Path) -> Result<String, String> {
    fs::create_dir_all(vault).map_err(|e| format!("create vault: {e}"))?;
    let base = chrono::Local::now().format("%Y-%m-%d-%H%M%S").to_string();
    let mut filename = format!("{base}.md");
    let mut n = 2;
    while vault.join(&filename).exists() {
        filename = format!("{base}-{n}.md");
        n += 1;
    }
    write_atomic(&vault.join(&filename), "# Untitled\n\n")?;
    Ok(filename)
}

/// Sanitize an imported file's stem the way the frontend `toSafeFilename`
/// does: illegal filename characters and control characters become `-`,
/// whitespace runs collapse to a single space, trailing dots are trimmed,
/// and the stem is truncated to 100 characters.
fn sanitize_import_stem(stem: &str) -> Result<String, String> {
    let replaced: String = stem
        .chars()
        .map(|c| {
            if matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') || c.is_control() {
                '-'
            } else {
                c
            }
        })
        .collect();
    let collapsed = replaced.split_whitespace().collect::<Vec<_>>().join(" ");
    // Trim trailing dots and whitespace in any combination (e.g. "name. .").
    let mut trimmed = collapsed.as_str();
    while let Some(c) = trimmed.chars().last() {
        if c == '.' || c.is_whitespace() {
            trimmed = &trimmed[..trimmed.len() - c.len_utf8()];
        } else {
            break;
        }
    }
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        return Err("imported file name has no usable stem".into());
    }
    let mut truncated: String = trimmed.chars().take(100).collect();
    while let Some(c) = truncated.chars().last() {
        if c == '.' || c.is_whitespace() {
            truncated.pop();
        } else {
            break;
        }
    }
    if truncated.is_empty() || truncated == "." || truncated == ".." {
        return Err("imported file name has no usable stem".into());
    }
    Ok(truncated)
}

/// Import an existing `.md` file from anywhere on disk by copying it into
/// the vault as a new note. The source file is only read, never modified,
/// moved, or deleted. The destination name is derived from the source stem
/// (sanitized, extension normalized to lowercase `.md`) and deduped like
/// [`create_note`] so an existing vault note is never overwritten.
/// Returns the vault filename created.
pub fn import_note(vault: &Path, source_path: &Path) -> Result<String, String> {
    let metadata = fs::metadata(source_path)
        .map_err(|e| format!("import source {}: {e}", source_path.display()))?;
    if !metadata.is_file() {
        return Err(format!(
            "import source {} is not a file",
            source_path.display()
        ));
    }
    match source_path.extension().and_then(|e| e.to_str()) {
        Some(ext) if ext.eq_ignore_ascii_case("md") => {}
        _ => return Err("only .md files can be imported".into()),
    }
    let bytes = fs::read(source_path)
        .map_err(|e| format!("read import source {}: {e}", source_path.display()))?;
    let content = String::from_utf8_lossy(&bytes).into_owned();
    let raw_stem = source_path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    let stem = sanitize_import_stem(&raw_stem)?;
    fs::create_dir_all(vault).map_err(|e| format!("create vault: {e}"))?;
    let mut filename = validate_filename(&format!("{stem}.md"))?;
    let mut n = 2;
    while vault.join(&filename).exists() {
        filename = validate_filename(&format!("{stem}-{n}.md"))?;
        n += 1;
    }
    write_note(vault, &filename, &content)?;
    Ok(filename)
}

/// Maximum size of a PDF that can be opened in the session-only viewer.
pub const MAX_PDF_SIZE_BYTES: u64 = 100 * 1024 * 1024;

/// Read a `.pdf` file from anywhere on disk and return its bytes verbatim
/// for session-only rendering (e.g. pdf.js beside the editor). The source
/// file is only read, never modified, moved, copied into the vault, or
/// deleted, and no per-note link is persisted.
pub fn read_pdf_file(source_path: &Path) -> Result<Vec<u8>, String> {
    read_pdf_file_with_limit(source_path, MAX_PDF_SIZE_BYTES)
}

/// Implementation of [`read_pdf_file`] with an explicit size limit, so the
/// cap logic can be unit-tested with a small limit instead of a 100 MiB
/// fixture.
fn read_pdf_file_with_limit(source_path: &Path, max_bytes: u64) -> Result<Vec<u8>, String> {
    match source_path.extension().and_then(|e| e.to_str()) {
        Some(ext) if ext.eq_ignore_ascii_case("pdf") => {}
        _ => return Err("only .pdf files can be opened".into()),
    }
    let metadata = fs::metadata(source_path)
        .map_err(|e| format!("read pdf {}: {e}", source_path.display()))?;
    if !metadata.is_file() {
        return Err(format!(
            "pdf source {} is not a file",
            source_path.display()
        ));
    }
    if metadata.len() > max_bytes {
        return Err(format!(
            "pdf {} exceeds the size limit of {max_bytes} bytes ({} bytes)",
            source_path.display(),
            metadata.len()
        ));
    }
    fs::read(source_path).map_err(|e| format!("read {}: {e}", source_path.display()))
}

pub fn delete_note(vault: &Path, filename: &str) -> Result<(), String> {
    let path = note_path(vault, filename)?;
    match fs::remove_file(&path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("delete {}: {e}", path.display())),
    }
}

pub fn rename_note(vault: &Path, old: &str, new: &str) -> Result<String, String> {
    let old_safe = validate_filename(old)?;
    let new_safe = validate_filename(new)?;
    if old_safe == new_safe {
        return Ok(new_safe);
    }
    let old_path = vault.join(&old_safe);
    let new_path = vault.join(&new_safe);
    if !old_path.exists() {
        return Err(format!("note not found: {old_safe}"));
    }
    if new_path.exists() {
        return Err(format!("a note named {new_safe} already exists"));
    }
    fs::rename(&old_path, &new_path).map_err(|e| format!("rename note: {e}"))?;
    Ok(new_safe)
}

/// Copy a note's content to a user-chosen destination (Export).
pub fn export_note(vault: &Path, filename: &str, dest: &Path) -> Result<(), String> {
    let content = read_note(vault, filename)?;
    fs::write(dest, content).map_err(|e| format!("write export {}: {e}", dest.display()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn temp_vault() -> tempfile::TempDir {
        tempfile::tempdir().expect("tempdir")
    }

    #[test]
    fn validate_rejects_traversal_and_non_md() {
        assert!(validate_filename("../evil.md").is_err());
        assert!(validate_filename("a/b.md").is_err());
        assert!(validate_filename("a\\b.md").is_err());
        assert!(validate_filename("note.txt").is_err());
        assert!(validate_filename("").is_err());
        assert!(validate_filename(".md").is_err());
        assert_eq!(validate_filename("ok note.md").unwrap(), "ok note.md");
        assert_eq!(validate_filename("UPPER.MD").unwrap(), "UPPER.MD");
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
        assert_eq!(notes[0].title, "Shopping");
        assert_eq!(notes[0].snippet, "milk");
    }

    #[test]
    fn title_falls_back_to_first_line_then_filename() {
        assert_eq!(derive_title("plain title\nbody", "x.md"), "plain title");
        assert_eq!(
            derive_title("", "2026-01-01-120000.md"),
            "2026-01-01-120000"
        );
        assert_eq!(
            derive_title("\n\n## Deep heading\n", "x.md"),
            "Deep heading"
        );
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
    fn export_copies_exact_content() {
        let dir = temp_vault();
        let name = create_note(dir.path()).unwrap();
        write_note(dir.path(), &name, "# Exact\ncontent kept").unwrap();
        let dest_dir = temp_vault();
        let dest = dest_dir.path().join("exported.md");
        export_note(dir.path(), &name, &dest).unwrap();
        assert_eq!(fs::read_to_string(&dest).unwrap(), "# Exact\ncontent kept");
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
        assert_eq!(
            sanitize_import_stem("a:b?c*d\"e<f>g|h/i\\j").unwrap(),
            "a-b-c-d-e-f-g-h-i-j"
        );
        // Control characters become `-` (per the import sanitize rules).
        assert_eq!(sanitize_import_stem("a\u{0001}b\tc").unwrap(), "a-b-c");
        assert_eq!(
            sanitize_import_stem("  spaced   name...  ").unwrap(),
            "spaced name"
        );
        assert!(sanitize_import_stem("...").is_err());
        assert!(sanitize_import_stem("   ").is_err());
        assert_eq!(
            sanitize_import_stem(&"x".repeat(150))
                .unwrap()
                .chars()
                .count(),
            100
        );

        // Some platforms (Windows) forbid creating a source file whose stem
        // contains e.g. `:`/`?` at all; the helper assertions above cover
        // sanitization there. Where the OS allows the file, importing it
        // must land under a `validate_filename`-legal name.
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
        // Exercise the cap logic through the seam with a tiny limit rather
        // than creating a 100 MiB fixture.
        assert_eq!(MAX_PDF_SIZE_BYTES, 100 * 1024 * 1024);
        let external = temp_vault();
        let source = external.path().join("big.pdf");
        fs::write(&source, &[0u8; 8]).unwrap();

        // Exactly at the limit is accepted; over the limit is rejected
        // before reading, with the limit mentioned in the error.
        assert_eq!(read_pdf_file_with_limit(&source, 8).unwrap(), vec![0u8; 8]);
        let err = read_pdf_file_with_limit(&source, 4).unwrap_err();
        assert!(err.contains("limit"), "unexpected error: {err}");
        assert!(err.contains('4'), "unexpected error: {err}");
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
}
