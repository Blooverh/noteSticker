//! Settings service: `settings.json` in the OS app-data dir.
//! The vault path defaults to `~/Documents/NoteSticker`.

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Settings {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vault_path: Option<String>,
    #[serde(default = "default_true")]
    pub autostart: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sidebar_width: Option<u32>,
}

fn default_true() -> bool {
    true
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            vault_path: None,
            autostart: true,
            sidebar_width: None,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedSettings {
    pub vault_path: String,
    pub autostart: bool,
    pub sidebar_width: Option<u32>,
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
    fn roundtrip_and_corrupt_fallback() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let settings = Settings {
            vault_path: Some("C:\\vaults\\mine".into()),
            autostart: false,
            sidebar_width: Some(320),
        };
        save_settings(&path, &settings).unwrap();
        let loaded = load_settings(&path);
        assert_eq!(loaded.vault_path.as_deref(), Some("C:\\vaults\\mine"));
        assert!(!loaded.autostart);
        assert_eq!(loaded.sidebar_width, Some(320));

        fs::write(&path, "not json").unwrap();
        let fallback = load_settings(&path);
        assert!(fallback.autostart);
        assert!(fallback.vault_path.is_none());
    }

    #[test]
    fn missing_file_gives_defaults() {
        let dir = tempfile::tempdir().unwrap();
        let loaded = load_settings(&dir.path().join("absent.json"));
        assert!(loaded.autostart);
    }

    #[test]
    fn custom_vault_path_is_resolved_and_created() {
        let dir = tempfile::tempdir().unwrap();
        let custom = dir.path().join("my-vault");
        let settings = Settings {
            vault_path: Some(custom.to_string_lossy().into_owned()),
            autostart: true,
            sidebar_width: None,
        };
        let resolved = resolve_vault(&settings);
        assert_eq!(resolved, custom);
        assert!(resolved.is_dir());
    }
}
