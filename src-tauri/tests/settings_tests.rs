//! Black-box integration tests for the settings service, exercised
//! through the public library API (`notesticker_lib::settings`).
//! Always runs against temp dirs - never the real app-data dir or vault.

use std::fs;

use notesticker_lib::settings::{
    load_settings, normalize_accent_theme, normalize_editor_font_size, resolve_accent_theme,
    resolve_editor_font_size, resolve_vault, save_settings, validate_accent_theme, Settings,
    ALLOWED_ACCENT_THEMES, DEFAULT_ACCENT_THEME, DEFAULT_EDITOR_FONT_SIZE, MAX_EDITOR_FONT_SIZE,
    MIN_EDITOR_FONT_SIZE,
};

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
    assert_eq!(DEFAULT_ACCENT_THEME, "yellow");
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
