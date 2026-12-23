//! Vault storage service: one pure `.md` file per note.
//!
//! Invariants:
//! - File content is exactly what the user typed (no frontmatter).
//! - Writes are atomic (temp file in same dir + fsync + rename).
//! - Filenames are strictly validated (single component, `.md`, no traversal);
//!   existing notes are addressed by validated vault-relative paths so notes
//!   in subdirectories work like root notes. New-note naming stays
//!   single-component.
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
    /// Basename (final path component) for all entries.
    pub filename: String,
    /// Vault-relative path with forward slashes, e.g. `Projects/idea.md`
    /// or `Projects` for a directory.
    pub relative_path: String,
    /// One of `"note"` (.md), `"pdf"` (.pdf), `"file"` (any other file),
    /// or `"directory"`.
    pub kind: String,
    /// Lowercase extension without a dot (e.g. `"md"`, `"pdf"`, `"csv"`,
    /// `"gz"` for `a.tar.gz`); `""` for directories and extensionless files.
    pub extension: String,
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

/// Shared component-safety validation for vault-relative paths.
///
/// Accepts `/` or `\` separators and returns the canonical forward-slash
/// joined path. Rejects empty/whitespace-only paths, absolute paths
/// (leading `/` or `\`, or a drive prefix such as `C:`), and any component
/// that is empty, `.`, `..`, hidden (starts with `.`), whitespace-only, or
/// contains NUL. When `require_md` is set the final component must also be
/// a valid `.md` name (same stem/extension rules as [`validate_filename`]).
fn validate_relative_path(path: &str, require_md: bool) -> Result<String, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("path is empty".into());
    }
    if trimmed.contains('\0') {
        return Err("path must not contain NUL".into());
    }
    if trimmed.starts_with('/') || trimmed.starts_with('\\') {
        return Err("path must be relative".into());
    }
    let bytes = trimmed.as_bytes();
    if bytes.len() >= 2 && bytes[1] == b':' && bytes[0].is_ascii_alphabetic() {
        return Err("path must be relative".into());
    }
    let components: Vec<&str> = trimmed.split(|c| c == '/' || c == '\\').collect();
    for component in &components {
        if component.is_empty() || component.trim().is_empty() {
            return Err("path contains an empty component".into());
        }
        if *component == "." || *component == ".." {
            return Err("path must not contain . or .. components".into());
        }
        if component.starts_with('.') {
            return Err("path must not contain hidden components".into());
        }
        if component.contains('\0') {
            return Err("path must not contain NUL".into());
        }
    }
    if require_md {
        let final_component = components
            .last()
            .copied()
            .ok_or_else(|| "path is empty".to_string())?;
        // Reuse the single-component rules: non-empty (non-whitespace)
        // stem and a `.md` extension (case-insensitive).
        validate_filename(final_component)?;
    }
    Ok(components.join("/"))
}

/// Validate a vault-relative `.md` note path (subdirectories allowed) and
/// return the canonical forward-slash joined path.
pub fn validate_relative_note_path(path: &str) -> Result<String, String> {
    validate_relative_path(path, true)
}

/// Validate a vault-relative entry path (any file, or a directory name)
/// and return the canonical forward-slash joined path.
pub fn validate_relative_entry_path(path: &str) -> Result<String, String> {
    validate_relative_path(path, false)
}

/// Join an already-validated canonical relative path onto the vault,
/// component by component.
fn entry_path(vault: &Path, relative: &str) -> PathBuf {
    let mut path = vault.to_path_buf();
    for component in relative.split('/').filter(|c| !c.is_empty()) {
        path.push(component);
    }
    path
}

fn note_path(vault: &Path, filename: &str) -> Result<PathBuf, String> {
    let safe = validate_relative_note_path(filename)?;
    Ok(entry_path(vault, &safe))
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

/// Title is always the filename stem (filename without its final `.md`
/// extension), or `"Untitled"` if the stem is empty/missing. Content is
/// ignored for title purposes.
pub fn derive_title(_content: &str, filename: &str) -> String {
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
    // Stack of directories to visit: (absolute path, vault-relative path).
    // The vault root itself is visited with an empty relative path and is
    // never emitted as an entry. A read error at the root is fatal (as
    // before); an unreadable subdirectory skips only that subtree.
    let mut stack: Vec<(PathBuf, String)> = vec![(vault.to_path_buf(), String::new())];
    while let Some((dir_path, dir_relative)) = stack.pop() {
        let entries = match fs::read_dir(&dir_path) {
            Ok(entries) => entries,
            Err(e) if dir_relative.is_empty() => {
                return Err(format!("read vault {}: {e}", vault.display()));
            }
            Err(_) => continue,
        };
        let mut subdirs: Vec<(PathBuf, String)> = Vec::new();
        for entry in entries.flatten() {
            // `file_type` does not follow symlinks; symlinks are skipped
            // entirely (neither emitted nor descended into).
            let file_type = match entry.file_type() {
                Ok(file_type) => file_type,
                Err(_) => continue,
            };
            if file_type.is_symlink() {
                continue;
            }
            let filename = entry.file_name().to_string_lossy().into_owned();
            // Skip hidden entries: dotfiles, `.git`, `.obsidian`, and our
            // own in-flight atomic-write temp files. Hidden directories
            // are not descended into, so no visited component is hidden.
            if filename.starts_with('.') {
                continue;
            }
            let path = entry.path();
            let relative_path = if dir_relative.is_empty() {
                filename.clone()
            } else {
                format!("{dir_relative}/{filename}")
            };
            let modified = entry
                .metadata()
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_secs());
            if file_type.is_dir() {
                summaries.push(NoteSummary {
                    title: derive_title("", &filename),
                    snippet: dir_relative.clone(),
                    pinned: false,
                    filename,
                    relative_path: relative_path.clone(),
                    kind: "directory".to_string(),
                    extension: String::new(),
                    modified,
                });
                subdirs.push((path, relative_path));
            } else if file_type.is_file() {
                let extension = path
                    .extension()
                    .map(|e| e.to_string_lossy().to_lowercase())
                    .unwrap_or_default();
                let kind = match extension.as_str() {
                    "md" => "note",
                    "pdf" => "pdf",
                    _ => "file",
                };
                let (title, snippet, pinned) = if kind == "note" {
                    let content = fs::read(&path)
                        .map(|b| String::from_utf8_lossy(&b).into_owned())
                        .unwrap_or_default();
                    let pinned = metadata
                        .notes
                        .get(&relative_path)
                        .map(|m| m.pinned)
                        .unwrap_or(false);
                    (
                        derive_title(&content, &filename),
                        derive_snippet(&content),
                        pinned,
                    )
                } else {
                    (derive_title("", &filename), dir_relative.clone(), false)
                };
                summaries.push(NoteSummary {
                    title,
                    snippet,
                    pinned,
                    filename,
                    relative_path,
                    kind: kind.to_string(),
                    extension,
                    modified,
                });
            }
            // Other entry types (sockets, fifos, ...) are not regular
            // files or directories and are skipped.
        }
        // Push subdirectories in reverse so traversal follows the order
        // in which entries were encountered.
        for subdir in subdirs.into_iter().rev() {
            stack.push(subdir);
        }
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
    let old_safe = validate_relative_note_path(old)?;
    let new_safe = validate_filename(new)?;
    // The destination stays in the same directory as the old note; for a
    // root-level note this is just the new basename.
    let new_relative = match old_safe.rfind('/') {
        Some(idx) => format!("{}/{new_safe}", &old_safe[..idx]),
        None => new_safe,
    };
    if old_safe == new_relative {
        return Ok(new_relative);
    }
    let old_path = entry_path(vault, &old_safe);
    let new_path = entry_path(vault, &new_relative);
    if !old_path.exists() {
        return Err(format!("note not found: {old_safe}"));
    }
    if new_path.exists() {
        return Err(format!("a note named {new_relative} already exists"));
    }
    fs::rename(&old_path, &new_path).map_err(|e| format!("rename note: {e}"))?;
    Ok(new_relative)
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
        fs::write(&source, [0u8; 8]).unwrap();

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

    #[test]
    fn validate_relative_note_path_accepts_and_rejects() {
        assert_eq!(validate_relative_note_path("a/b.md").unwrap(), "a/b.md");
        assert_eq!(validate_relative_note_path("note.md").unwrap(), "note.md");
        assert_eq!(validate_relative_note_path("a\\b.md").unwrap(), "a/b.md");
        assert_eq!(
            validate_relative_note_path("Projects/My note.MD").unwrap(),
            "Projects/My note.MD"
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
            "a/note.txt",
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
        std::os::unix::fs::symlink(outside.path().join("outside.md"), vault.join("linked.md"))
            .unwrap();
        std::os::unix::fs::symlink(outside.path(), vault.join("linked-dir")).unwrap();

        let notes = list_notes(vault, &Metadata::default()).unwrap();
        assert_eq!(notes.len(), 1);
        assert_eq!(notes[0].relative_path, "root.md");
    }
}
