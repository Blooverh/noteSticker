//! Settings service: `settings.json` in the OS app-data dir.
//! The vault path defaults to `~/Documents/NoteSticker`.

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

pub const DEFAULT_ACCENT_THEME: &str = "yellow";

pub const ALLOWED_ACCENT_THEMES: [&str; 6] = ["yellow", "blue", "green", "purple", "rose", "teal"];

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
}

fn default_true() -> bool {
    true
}

fn default_accent_theme() -> String {
    DEFAULT_ACCENT_THEME.to_string()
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

impl Default for Settings {
    fn default() -> Self {
        Self {
            vault_path: None,
            autostart: true,
            sidebar_width: None,
            accent_theme: default_accent_theme(),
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn defaults_autostart_on_and_no_custom_vault() {
        let s = Settings::default();
        assert!(s.autostart);
        assert!(s.vault_path.is_none());
    }

    #[test]
    fn default_accent_theme_is_yellow() {
        assert_eq!(Settings::default().accent_theme, "yellow");
        assert_eq!(default_accent_theme(), DEFAULT_ACCENT_THEME);
    }

    #[test]
    fn roundtrip_and_corrupt_fallback() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let settings = Settings {
            vault_path: Some("C:\\vaults\\mine".into()),
            autostart: false,
            sidebar_width: Some(320),
            accent_theme: "blue".into(),
        };
        save_settings(&path, &settings).unwrap();
        // Serialized under the exact snake_case key.
        let raw = fs::read_to_string(&path).unwrap();
        assert!(raw.contains("\"accent_theme\""), "saved JSON: {raw}");
        let loaded = load_settings(&path);
        assert_eq!(loaded.vault_path.as_deref(), Some("C:\\vaults\\mine"));
        assert!(!loaded.autostart);
        assert_eq!(loaded.sidebar_width, Some(320));
        assert_eq!(loaded.accent_theme, "blue");

        fs::write(&path, "not json").unwrap();
        let fallback = load_settings(&path);
        assert!(fallback.autostart);
        assert!(fallback.vault_path.is_none());
        assert_eq!(fallback.accent_theme, "yellow");
    }

    #[test]
    fn roundtrip_non_default_accent_theme() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let settings = Settings {
            accent_theme: "purple".into(),
            ..Settings::default()
        };
        save_settings(&path, &settings).unwrap();
        let loaded = load_settings(&path);
        assert_eq!(loaded.accent_theme, "purple");
        assert_eq!(resolve_accent_theme(&loaded), "purple");
    }

    #[test]
    fn old_json_without_accent_theme_loads_as_yellow() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        // Shape written before the accent_theme field existed.
        fs::write(
            &path,
            r#"{"vault_path":null,"autostart":false,"sidebar_width":280}"#,
        )
        .unwrap();
        let loaded = load_settings(&path);
        assert_eq!(loaded.accent_theme, "yellow");
        assert_eq!(resolve_accent_theme(&loaded), "yellow");
        assert!(!loaded.autostart);
        assert_eq!(loaded.sidebar_width, Some(280));
    }

    #[test]
    fn bogus_accent_theme_normalizes_and_resolves_to_yellow() {
        for bogus in ["red", "", "  ", "orange", "yellowish"] {
            assert_eq!(normalize_accent_theme(bogus), "yellow", "input {bogus:?}");
            let settings = Settings {
                accent_theme: bogus.into(),
                ..Settings::default()
            };
            assert_eq!(resolve_accent_theme(&settings), "yellow");
        }
        // Hand-edited bogus value on disk also resolves to yellow.
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        fs::write(&path, r#"{"accent_theme":"red"}"#).unwrap();
        let loaded = load_settings(&path);
        assert_eq!(resolve_accent_theme(&loaded), "yellow");
    }

    #[test]
    fn accent_theme_normalization_trims_and_lowercases() {
        assert_eq!(normalize_accent_theme(" BLUE "), "blue");
        assert_eq!(normalize_accent_theme("Teal"), "teal");
        for allowed in ALLOWED_ACCENT_THEMES {
            assert_eq!(normalize_accent_theme(allowed), allowed);
        }
    }

    #[test]
    fn validate_accent_theme_accepts_allowlist_and_rejects_bogus() {
        for allowed in ALLOWED_ACCENT_THEMES {
            assert_eq!(validate_accent_theme(allowed).unwrap(), allowed);
        }
        assert_eq!(validate_accent_theme(" Purple ").unwrap(), "purple");
        for bogus in ["red", "", "   ", "blue2"] {
            assert!(validate_accent_theme(bogus).is_err(), "input {bogus:?}");
        }
    }

    #[test]
    fn missing_file_gives_defaults() {
        let dir = tempfile::tempdir().unwrap();
        let loaded = load_settings(&dir.path().join("absent.json"));
        assert!(loaded.autostart);
        assert_eq!(loaded.accent_theme, "yellow");
    }

    #[test]
    fn custom_vault_path_is_resolved_and_created() {
        let dir = tempfile::tempdir().unwrap();
        let custom = dir.path().join("my-vault");
        let settings = Settings {
            vault_path: Some(custom.to_string_lossy().into_owned()),
            autostart: true,
            sidebar_width: None,
            accent_theme: "yellow".into(),
        };
        let resolved = resolve_vault(&settings);
        assert_eq!(resolved, custom);
        assert!(resolved.is_dir());
    }
}
