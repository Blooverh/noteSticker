//! Vault storage service: one pure text file per note (`.md` or `.txt`).
//!
//! Invariants:
//! - File content is exactly what the user typed (no frontmatter).
//! - Writes are atomic (temp file in same dir + fsync + rename).
//! - Filenames are strictly validated (single component, supported text
//!   extension, no traversal); existing notes are addressed by validated
//!   vault-relative paths so notes in subdirectories work like root notes.
//!   New-note naming stays single-component.
//! - Pinned/last-opened metadata lives in the app-data sidecar `metadata.json`,
//!   never inside the note files.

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
    /// One of `"note"` (supported editable text file: `.md`/`.txt`),
    /// `"pdf"` (`.pdf`), `"file"` (any other file), or `"directory"`.
    pub kind: String,
    /// Lowercase extension without a dot (e.g. `"md"`, `"txt"`, `"pdf"`,
    /// `"csv"`, `"gz"` for `a.tar.gz`); `""` for directories and
    /// extensionless files.
    pub extension: String,
    pub title: String,
    pub snippet: String,
    /// Unix seconds.
    pub modified: Option<u64>,
    pub pinned: bool,
}

/// One selectable editable/readable text file type for the new-file UI.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileTypeOption {
    /// Lowercase extension without a leading dot (e.g. `"md"`).
    pub extension: String,
    /// Human-readable type label (e.g. `"Markdown"`).
    pub label: String,
}

/// Single source of truth for supported editable/readable text file types,
/// ordered as they should appear in the UI. Adding an entry here updates
/// validation, listing, and [`supported_file_types`] together.
pub const SUPPORTED_TEXT_FILE_TYPES: &[(&str, &str)] = &[("md", "Markdown"), ("txt", "Plain text")];

/// Return the supported editable text file types in registry order.
pub fn supported_file_types() -> Vec<FileTypeOption> {
    SUPPORTED_TEXT_FILE_TYPES
        .iter()
        .map(|(extension, label)| FileTypeOption {
            extension: (*extension).to_string(),
            label: (*label).to_string(),
        })
        .collect()
}

/// Whether `ext` (bare extension without a dot) is a supported editable text
/// file extension. Case-insensitive.
pub fn is_supported_text_extension(ext: &str) -> bool {
    SUPPORTED_TEXT_FILE_TYPES
        .iter()
        .any(|(supported, _)| ext.eq_ignore_ascii_case(supported))
}

fn supported_extensions_description() -> String {
    SUPPORTED_TEXT_FILE_TYPES
        .iter()
        .map(|(extension, _)| format!(".{extension}"))
        .collect::<Vec<_>>()
        .join(", ")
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
        Some(ext) if is_supported_text_extension(ext) => Ok(name.to_string()),
        _ => Err(format!(
            "unsupported file type; supported extensions: {}",
            supported_extensions_description()
        )),
    }
}

/// Shared component-safety validation for vault-relative paths.
///
/// Accepts `/` or `\` separators and returns the canonical forward-slash
/// joined path. Rejects empty/whitespace-only paths, absolute paths
/// (leading `/` or `\`, or a drive prefix such as `C:`), and any component
/// that is empty, `.`, `..`, hidden (starts with `.`), whitespace-only, or
/// contains NUL. When `require_note` is set the final component must also be
/// a valid supported text filename (same stem/extension rules as
/// [`validate_filename`]).
fn validate_relative_path(path: &str, require_note: bool) -> Result<String, String> {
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
    let components: Vec<&str> = trimmed.split(['/', '\\']).collect();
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
    if require_note {
        let final_component = components
            .last()
            .copied()
            .ok_or_else(|| "path is empty".to_string())?;
        // Reuse the single-component rules: non-empty (non-whitespace)
        // stem and a supported text extension (case-insensitive).
        validate_filename(final_component)?;
    }
    Ok(components.join("/"))
}

/// Validate a vault-relative note path (supported text file, subdirectories
/// allowed) and return the canonical forward-slash joined path.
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

/// Title is always the filename stem (filename without its final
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
                let kind = if is_supported_text_extension(&extension) {
                    "note"
                } else if extension == "pdf" {
                    "pdf"
                } else {
                    "file"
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

/// Create a new timestamped Markdown quick note. Returns the filename.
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

/// Create a new empty file from a user-supplied filename (which includes its
/// supported text extension). Returns the validated filename. The vault
/// directory is created if needed, and an existing entry is never overwritten:
/// creation fails with a clear error instead.
pub fn create_file(vault: &Path, filename: &str) -> Result<String, String> {
    let safe = validate_filename(filename)?;
    fs::create_dir_all(vault).map_err(|e| format!("create vault {}: {e}", vault.display()))?;
    let path = vault.join(&safe);
    if fs::symlink_metadata(&path).is_ok() {
        return Err(format!("a file named {safe} already exists"));
    }
    write_atomic(&path, "")?;
    Ok(safe)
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
