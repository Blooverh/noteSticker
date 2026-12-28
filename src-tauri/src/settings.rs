//! Settings service: `settings.json` in the OS app-data dir.
//! The vault path defaults to `~/Documents/NoteSticker`.

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

pub const DEFAULT_ACCENT_THEME: &str = "yellow";

pub const ALLOWED_ACCENT_THEMES: [&str; 6] = ["yellow", "blue", "green", "purple", "rose", "teal"];

pub const DEFAULT_EDITOR_FONT_SIZE: u32 = 15;

pub const MIN_EDITOR_FONT_SIZE: u32 = 10;

pub const MAX_EDITOR_FONT_SIZE: u32 = 20;

/// Maximum length (in characters, after trimming) of a vault folder name.
pub const MAX_VAULT_NAME_CHARS: usize = 100;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Settings {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vault_path: Option<String>,
    #[serde(default = "default_true")]
    pub autostart: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sidebar_width: Option<u32>,
    #[serde(default = "default_accent_theme")]
    pub accent_theme: String,
    #[serde(default)]
    pub always_on_top: bool,
    #[serde(default)]
    pub sidebar_collapsed: bool,
    #[serde(default = "default_editor_font_size")]
    pub editor_font_size: u32,
}

fn default_true() -> bool {
    true
}

fn default_accent_theme() -> String {
    DEFAULT_ACCENT_THEME.to_string()
}

fn default_editor_font_size() -> u32 {
    DEFAULT_EDITOR_FONT_SIZE
}

/// Trim + lowercase `input`; return it if it is in the allowlist,
/// otherwise fall back to the default (`"yellow"`).
pub fn normalize_accent_theme(input: &str) -> String {
    let normalized = input.trim().to_ascii_lowercase();
    if ALLOWED_ACCENT_THEMES.contains(&normalized.as_str()) {
        normalized
    } else {
        DEFAULT_ACCENT_THEME.to_string()
    }
}

/// Strict validation for the `set_accent_theme` command: trim +
/// lowercase, then require membership in the allowlist. Invalid
/// input is an `Err` (no fallback) so callers can reject it
/// without changing any state.
pub fn validate_accent_theme(input: &str) -> Result<String, String> {
    let normalized = input.trim().to_ascii_lowercase();
    if ALLOWED_ACCENT_THEMES.contains(&normalized.as_str()) {
        Ok(normalized)
    } else {
        Err(format!(
            "invalid accent theme {input:?}: expected one of {}",
            ALLOWED_ACCENT_THEMES.join(", ")
        ))
    }
}

/// Resolve the effective accent theme from persisted settings,
/// mirroring [`resolve_vault`]: a hand-edited bogus value resolves
/// to the default instead of propagating.
pub fn resolve_accent_theme(settings: &Settings) -> String {
    normalize_accent_theme(&settings.accent_theme)
}

/// Clamp `input` into the allowed editor font-size range
/// ([`MIN_EDITOR_FONT_SIZE`]..=[`MAX_EDITOR_FONT_SIZE`], px).
pub fn normalize_editor_font_size(input: u32) -> u32 {
    input.clamp(MIN_EDITOR_FONT_SIZE, MAX_EDITOR_FONT_SIZE)
}

/// Resolve the effective editor font size from persisted settings,
/// mirroring [`resolve_accent_theme`]: a hand-edited out-of-range
/// value resolves (clamped) instead of propagating.
pub fn resolve_editor_font_size(settings: &Settings) -> u32 {
    normalize_editor_font_size(settings.editor_font_size)
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            vault_path: None,
            autostart: true,
            sidebar_width: None,
            accent_theme: default_accent_theme(),
            always_on_top: false,
            sidebar_collapsed: false,
            editor_font_size: default_editor_font_size(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedSettings {
    pub vault_path: String,
    pub autostart: bool,
    pub sidebar_width: Option<u32>,
    pub accent_theme: String,
    pub always_on_top: bool,
    pub sidebar_collapsed: bool,
    pub editor_font_size: u32,
}

pub fn home_dir() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        std::env::var_os("USERPROFILE").map(PathBuf::from)
    }
    #[cfg(not(windows))]
    {
        std::env::var_os("HOME").map(PathBuf::from)
    }
}

/// Validate a user-supplied vault folder name (single path component).
/// Trims surrounding whitespace and rejects anything that is empty,
/// a dot component, contains path separators, ASCII/C1 control characters
/// (U+0000-U+001F, U+007F-U+009F), or illegal characters, ends with a dot,
/// or exceeds 100 characters. Returns the trimmed name.
pub fn validate_vault_folder_name(input: &str) -> Result<String, String> {
    let name = input.trim();
    if name.is_empty() {
        return Err("vault name is empty".to_string());
    }
    if name == "." || name == ".." {
        return Err("vault name must not be `.` or `..`".to_string());
    }
    if name.contains('/') || name.contains('\\') {
        return Err("vault name must not contain path separators".to_string());
    }
    if name
        .chars()
        .any(|c| matches!(c, '\u{0000}'..='\u{001f}' | '\u{007f}'..='\u{009f}'))
    {
        return Err("vault name must not contain control characters".to_string());
    }
    if name
        .chars()
        .any(|c| matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*'))
    {
        return Err("vault name contains invalid characters".to_string());
    }
    if name.ends_with('.') {
        return Err("vault name must not end with a dot".to_string());
    }
    if name.chars().count() > MAX_VAULT_NAME_CHARS {
        return Err(format!(
            "vault name is too long (max {MAX_VAULT_NAME_CHARS} characters)"
        ));
    }
    Ok(name.to_string())
}

/// Create a new vault folder `<parent>/<name>` after validating `name`.
/// Refuses to overwrite any existing entry at the target path and never
/// touches anything outside the new folder.
pub fn create_vault_folder(parent: &Path, name: &str) -> Result<PathBuf, String> {
    let validated = validate_vault_folder_name(name)?;
    match fs::metadata(parent) {
        Ok(meta) if meta.is_dir() => {}
        Ok(_) => {
            return Err(format!(
                "vault parent is not a directory: {}",
                parent.display()
            ));
        }
        Err(e) => {
            return Err(format!(
                "vault parent directory does not exist or is inaccessible: {}: {e}",
                parent.display()
            ));
        }
    }
    let target = parent.join(&validated);
    if fs::symlink_metadata(&target).is_ok() {
        return Err(format!("vault folder already exists: {}", target.display()));
    }
    fs::create_dir(&target).map_err(|e| format!("create vault folder: {e}"))?;
    Ok(target)
}

/// Resolve the effective vault dir and ensure it exists.
pub fn resolve_vault(settings: &Settings) -> PathBuf {
    let vault = match settings
        .vault_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(custom) => PathBuf::from(custom),
        None => home_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join("Documents")
            .join("NoteSticker"),
    };
    let _ = fs::create_dir_all(&vault);
    vault
}

pub fn load_settings(path: &Path) -> Settings {
    match fs::read_to_string(path) {
        // Corrupt settings fall back to defaults rather than crashing.
        Ok(raw) => serde_json::from_str(&raw).unwrap_or_default(),
        Err(_) => Settings::default(),
    }
}

pub fn save_settings(path: &Path, settings: &Settings) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("create settings dir: {e}"))?;
    }
    let raw =
        serde_json::to_string_pretty(settings).map_err(|e| format!("serialize settings: {e}"))?;
    crate::vault::write_atomic(path, &raw)
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    #[test]
    fn validate_vault_folder_name_accepts_and_trims() {
        assert_eq!(
            validate_vault_folder_name("NoteSticker").unwrap(),
            "NoteSticker"
        );
        assert_eq!(
            validate_vault_folder_name("  My Vault  ").unwrap(),
            "My Vault"
        );
        assert_eq!(
            validate_vault_folder_name("Café Notes").unwrap(),
            "Café Notes"
        );
        assert_eq!(validate_vault_folder_name("笔记").unwrap(), "笔记");
        assert_eq!(validate_vault_folder_name("a.b").unwrap(), "a.b");
        let hundred = "a".repeat(100);
        assert_eq!(validate_vault_folder_name(&hundred).unwrap(), hundred);
        let hundred_unicode = "笔".repeat(100);
        assert_eq!(
            validate_vault_folder_name(&hundred_unicode).unwrap(),
            hundred_unicode
        );
    }

    #[test]
    fn validate_vault_folder_name_rejects_invalid() {
        for empty in ["", "   ", "\t\n"] {
            let err = validate_vault_folder_name(empty).unwrap_err();
            assert!(err.contains("empty"), "input {empty:?}: {err}");
        }
        for dots in [".", "..", " . ", " .. "] {
            assert!(validate_vault_folder_name(dots).is_err(), "input {dots:?}");
        }
        for sep in ["a/b", "a\\b", "/", "\\"] {
            let err = validate_vault_folder_name(sep).unwrap_err();
            assert!(err.contains("path separators"), "input {sep:?}: {err}");
        }
        assert!(validate_vault_folder_name("a\u{0000}b").is_err());
        for ctrl in [
            '\u{0001}', '\n', '\t', '\u{001f}', '\u{007f}', '\u{0085}', '\u{009f}',
        ] {
            let name = format!("a{ctrl}b");
            let err = validate_vault_folder_name(&name).unwrap_err();
            assert!(err.contains("control"), "input {name:?}: {err}");
        }
        for illegal in ['<', '>', ':', '"', '|', '?', '*'] {
            let name = format!("a{illegal}b");
            let err = validate_vault_folder_name(&name).unwrap_err();
            assert!(err.contains("invalid characters"), "input {name:?}: {err}");
        }
        for trailing in ["Notes.", "a..", "Notes. "] {
            let err = validate_vault_folder_name(trailing).unwrap_err();
            assert!(err.contains("end with a dot"), "input {trailing:?}: {err}");
        }
        let too_long = "a".repeat(101);
        let err = validate_vault_folder_name(&too_long).unwrap_err();
        assert!(err.contains("too long"), "{err}");
        let too_long_unicode = "笔".repeat(101);
        assert!(validate_vault_folder_name(&too_long_unicode).is_err());
    }

    #[test]
    fn create_vault_folder_creates_target() {
        let dir = tempfile::tempdir().unwrap();
        let parent = dir.path();
        let created = create_vault_folder(parent, "  My Notes  ").unwrap();
        assert_eq!(created, parent.join("My Notes"));
        assert!(created.is_dir());
        let unicode = create_vault_folder(parent, "Café 笔记").unwrap();
        assert_eq!(unicode, parent.join("Café 笔记"));
        assert!(unicode.is_dir());
    }

    #[test]
    fn create_vault_folder_rejects_bad_parent() {
        let dir = tempfile::tempdir().unwrap();
        let missing = dir.path().join("does-not-exist");
        let err = create_vault_folder(&missing, "Vault").unwrap_err();
        assert!(err.contains("parent"), "{err}");
        assert!(!missing.exists());

        let parent_file = dir.path().join("a-file");
        fs::write(&parent_file, "keep me").unwrap();
        let err = create_vault_folder(&parent_file, "Vault").unwrap_err();
        assert!(
            err.contains("parent") || err.contains("not a directory"),
            "{err}"
        );
        assert_eq!(fs::read_to_string(&parent_file).unwrap(), "keep me");
    }

    #[test]
    fn create_vault_folder_refuses_existing_target() {
        let dir = tempfile::tempdir().unwrap();
        let parent = dir.path();
        let existing_dir = parent.join("Taken");
        fs::create_dir(&existing_dir).unwrap();
        let marker = existing_dir.join("keep.md");
        fs::write(&marker, "untouched").unwrap();
        let err = create_vault_folder(parent, "Taken").unwrap_err();
        assert!(err.contains("already exists"), "{err}");
        assert!(existing_dir.is_dir());
        assert_eq!(fs::read_to_string(&marker).unwrap(), "untouched");

        let existing_file = parent.join("AFile");
        fs::write(&existing_file, "original").unwrap();
        let err = create_vault_folder(parent, "AFile").unwrap_err();
        assert!(err.contains("already exists"), "{err}");
        assert_eq!(fs::read_to_string(&existing_file).unwrap(), "original");
    }

    #[test]
    fn create_vault_folder_rejects_invalid_names_without_creating() {
        let dir = tempfile::tempdir().unwrap();
        for bad in ["", "  ", ".", "..", "a/b", "a\\b", "bad?name", "trailing."] {
            assert!(
                create_vault_folder(dir.path(), bad).is_err(),
                "input {bad:?}"
            );
        }
        let entries: Vec<_> = fs::read_dir(dir.path()).unwrap().collect();
        assert!(entries.is_empty(), "no entries should have been created");
    }
}
