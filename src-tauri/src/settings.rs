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

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn defaults_autostart_on_and_no_custom_vault() {
        let s = Settings::default();
        assert!(s.autostart);
        assert!(s.vault_path.is_none());
        assert!(!s.always_on_top, "always-on-top defaults to off");
        assert!(!s.sidebar_collapsed, "sidebar defaults to expanded");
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
            always_on_top: true,
            sidebar_collapsed: true,
            editor_font_size: 18,
        };
        save_settings(&path, &settings).unwrap();
        // Serialized under the exact snake_case keys.
        let raw = fs::read_to_string(&path).unwrap();
        assert!(raw.contains("\"accent_theme\""), "saved JSON: {raw}");
        assert!(raw.contains("\"always_on_top\": true"), "saved JSON: {raw}");
        assert!(
            raw.contains("\"sidebar_collapsed\": true"),
            "saved JSON: {raw}"
        );
        assert!(
            raw.contains("\"editor_font_size\": 18"),
            "saved JSON: {raw}"
        );
        let loaded = load_settings(&path);
        assert_eq!(loaded.vault_path.as_deref(), Some("C:\\vaults\\mine"));
        assert!(!loaded.autostart);
        assert_eq!(loaded.sidebar_width, Some(320));
        assert_eq!(loaded.accent_theme, "blue");
        assert!(loaded.always_on_top);
        assert!(loaded.sidebar_collapsed);
        assert_eq!(loaded.editor_font_size, 18);

        fs::write(&path, "not json").unwrap();
        let fallback = load_settings(&path);
        assert!(fallback.autostart);
        assert!(fallback.vault_path.is_none());
        assert_eq!(fallback.accent_theme, "yellow");
        assert!(!fallback.always_on_top);
        assert!(!fallback.sidebar_collapsed);
        assert_eq!(fallback.editor_font_size, 15);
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
    fn old_json_without_always_on_top_loads_as_false() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        // Shape written before the always_on_top field existed.
        fs::write(
            &path,
            r#"{"vault_path":null,"autostart":false,"sidebar_width":280,"accent_theme":"blue"}"#,
        )
        .unwrap();
        let loaded = load_settings(&path);
        assert!(!loaded.always_on_top);
        assert_eq!(loaded.accent_theme, "blue");
        assert!(!loaded.autostart);
        assert_eq!(loaded.sidebar_width, Some(280));
    }

    #[test]
    fn roundtrip_always_on_top_true() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let settings = Settings {
            always_on_top: true,
            ..Settings::default()
        };
        save_settings(&path, &settings).unwrap();
        let raw = fs::read_to_string(&path).unwrap();
        assert!(raw.contains("\"always_on_top\": true"), "saved JSON: {raw}");
        assert!(load_settings(&path).always_on_top);
    }

    #[test]
    fn old_json_without_sidebar_collapsed_loads_as_false() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        // Shape written before the sidebar_collapsed field existed.
        fs::write(
            &path,
            r#"{"vault_path":null,"autostart":false,"sidebar_width":280,"accent_theme":"blue","always_on_top":true}"#,
        )
        .unwrap();
        let loaded = load_settings(&path);
        assert!(!loaded.sidebar_collapsed);
        assert!(loaded.always_on_top);
        assert_eq!(loaded.accent_theme, "blue");
        assert!(!loaded.autostart);
        assert_eq!(loaded.sidebar_width, Some(280));
    }

    #[test]
    fn roundtrip_sidebar_collapsed_true() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let settings = Settings {
            sidebar_collapsed: true,
            ..Settings::default()
        };
        save_settings(&path, &settings).unwrap();
        let raw = fs::read_to_string(&path).unwrap();
        assert!(
            raw.contains("\"sidebar_collapsed\": true"),
            "saved JSON: {raw}"
        );
        assert!(load_settings(&path).sidebar_collapsed);
    }

    #[test]
    fn default_editor_font_size_is_15() {
        assert_eq!(Settings::default().editor_font_size, 15);
        assert_eq!(DEFAULT_EDITOR_FONT_SIZE, 15);
        assert_eq!(default_editor_font_size(), DEFAULT_EDITOR_FONT_SIZE);
    }

    #[test]
    fn roundtrip_editor_font_size() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let settings = Settings {
            editor_font_size: 18,
            ..Settings::default()
        };
        save_settings(&path, &settings).unwrap();
        let raw = fs::read_to_string(&path).unwrap();
        assert!(
            raw.contains("\"editor_font_size\": 18"),
            "saved JSON: {raw}"
        );
        let loaded = load_settings(&path);
        assert_eq!(loaded.editor_font_size, 18);
        assert_eq!(resolve_editor_font_size(&loaded), 18);
    }

    #[test]
    fn old_json_without_editor_font_size_loads_as_15() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        // Shape written before the editor_font_size field existed.
        fs::write(
            &path,
            r#"{"vault_path":null,"autostart":false,"sidebar_width":280,"accent_theme":"blue","always_on_top":true,"sidebar_collapsed":true}"#,
        )
        .unwrap();
        let loaded = load_settings(&path);
        assert_eq!(loaded.editor_font_size, 15);
        assert_eq!(resolve_editor_font_size(&loaded), 15);
    }

    #[test]
    fn out_of_range_editor_font_size_resolves_clamped() {
        for (hand_edited, expected) in [(0, 10), (5, 10), (99, 20)] {
            let settings = Settings {
                editor_font_size: hand_edited,
                ..Settings::default()
            };
            assert_eq!(
                resolve_editor_font_size(&settings),
                expected,
                "input {hand_edited}"
            );
        }
        // Hand-edited out-of-range values on disk also resolve clamped.
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        for (hand_edited, expected) in [(0, 10), (5, 10), (99, 20)] {
            fs::write(&path, format!(r#"{{"editor_font_size":{hand_edited}}}"#)).unwrap();
            let loaded = load_settings(&path);
            assert_eq!(
                resolve_editor_font_size(&loaded),
                expected,
                "input {hand_edited}"
            );
        }
    }

    #[test]
    fn editor_font_size_normalization_boundaries_unchanged() {
        assert_eq!(normalize_editor_font_size(10), 10);
        assert_eq!(normalize_editor_font_size(15), 15);
        assert_eq!(normalize_editor_font_size(20), 20);
        assert_eq!(MIN_EDITOR_FONT_SIZE, 10);
        assert_eq!(MAX_EDITOR_FONT_SIZE, 20);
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
        assert!(!loaded.always_on_top);
        assert!(!loaded.sidebar_collapsed);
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
            always_on_top: false,
            sidebar_collapsed: false,
            editor_font_size: 15,
        };
        let resolved = resolve_vault(&settings);
        assert_eq!(resolved, custom);
        assert!(resolved.is_dir());
    }
}
