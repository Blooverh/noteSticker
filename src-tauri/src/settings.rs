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
