pub mod settings;
pub mod shortcuts;
pub mod tray;
pub mod vault;
pub mod watcher;

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;

use notify::RecommendedWatcher;
use tauri::path::BaseDirectory;
use tauri::{AppHandle, Manager, WindowEvent};
use tauri_plugin_autostart::ManagerExt;

use settings::{ResolvedSettings, Settings};
use vault::{Metadata, NoteSummary};

pub struct AppInner {
    pub vault_path: PathBuf,
    pub settings_path: PathBuf,
    pub metadata_path: PathBuf,
    pub metadata: Metadata,
    pub autostart: bool,
    pub sidebar_width: Option<u32>,
    pub accent_theme: String,
    watcher: Option<RecommendedWatcher>,
}

pub struct AppState {
    pub inner: Mutex<AppInner>,
}

fn save_metadata(inner: &AppInner) -> Result<(), String> {
    vault::save_metadata(&inner.metadata_path, &inner.metadata)
}

/// Open a path in the OS file manager (selecting the file when `select`).
pub fn reveal_path(path: &std::path::Path, select: bool) {
    #[cfg(target_os = "windows")]
    {
        let arg = if select {
            format!("/select,{}", path.display())
        } else {
            path.display().to_string()
        };
        let _ = Command::new("explorer").arg(arg).spawn();
    }
    #[cfg(target_os = "macos")]
    {
        let mut cmd = Command::new("open");
        if select {
            cmd.arg("-R");
        } else {
            cmd.arg("-a").arg("Finder");
        }
        let _ = cmd.arg(path).spawn();
    }
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        let target = if select {
            path.parent().unwrap_or(path)
        } else {
            path
        };
        let _ = Command::new("xdg-open").arg(target).spawn();
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
    {
        let _ = (path, select);
    }
}

/// Apply autostart state: OS registration + persisted setting.
pub fn set_autostart(app: &AppHandle, enabled: bool) {
    let result = if enabled {
        app.autolaunch().enable()
    } else {
        app.autolaunch().disable()
    };
    if let Err(e) = result {
        eprintln!("autostart toggle failed: {e}");
        return;
    }
    let state = app.state::<AppState>();
    let lock_result = state.inner.lock();
    if let Ok(mut inner) = lock_result {
        inner.autostart = enabled;
        let settings = Settings {
            vault_path: Some(inner.vault_path.to_string_lossy().into_owned()),
            autostart: enabled,
            sidebar_width: inner.sidebar_width,
            accent_theme: inner.accent_theme.clone(),
        };
        let _ = save_settings_preserving_default(&inner, &settings);
    }
}

fn save_settings_preserving_default(inner: &AppInner, settings: &Settings) -> Result<(), String> {
    // If the current vault equals the default location, store `null`
    // so the setting remains the portable default.
    let default_vault = settings::resolve_vault(&Settings::default());
    let mut to_save = settings.clone();
    if inner.vault_path == default_vault {
        to_save.vault_path = None;
    }
    settings::save_settings(&inner.settings_path, &to_save)
}

// ---------------- Commands ----------------

#[tauri::command]
fn get_settings(state: tauri::State<'_, AppState>) -> Result<ResolvedSettings, String> {
    let inner = state.inner.lock().map_err(|e| e.to_string())?;
    Ok(ResolvedSettings {
        vault_path: inner.vault_path.to_string_lossy().into_owned(),
        autostart: inner.autostart,
        sidebar_width: inner.sidebar_width,
        // Expose only the resolved value, even if `inner` ever held a bogus id.
        accent_theme: settings::normalize_accent_theme(&inner.accent_theme),
    })
}

#[tauri::command]
fn set_vault(app: AppHandle, path: String) -> Result<String, String> {
    let new_vault = PathBuf::from(&path);
    std::fs::create_dir_all(&new_vault).map_err(|e| format!("create vault: {e}"))?;
    let state = app.state::<AppState>();
    let mut inner = state.inner.lock().map_err(|e| e.to_string())?;
    inner.vault_path = new_vault.clone();
    inner.metadata.last_opened = None;
    // Restart the watcher against the new vault (dropping stops the old one).
    if let Ok(w) = watcher::start(app.clone(), &new_vault) {
        inner.watcher = Some(w);
    }
    let settings = Settings {
        vault_path: Some(new_vault.to_string_lossy().into_owned()),
        autostart: inner.autostart,
        sidebar_width: inner.sidebar_width,
        accent_theme: inner.accent_theme.clone(),
    };
    save_settings_preserving_default(&inner, &settings)?;
    Ok(new_vault.to_string_lossy().into_owned())
}

#[tauri::command]
fn list_notes(state: tauri::State<'_, AppState>) -> Result<Vec<NoteSummary>, String> {
    let inner = state.inner.lock().map_err(|e| e.to_string())?;
    vault::list_notes(&inner.vault_path, &inner.metadata)
}

#[tauri::command]
fn read_note(state: tauri::State<'_, AppState>, filename: String) -> Result<String, String> {
    let inner = state.inner.lock().map_err(|e| e.to_string())?;
    vault::read_note(&inner.vault_path, &filename)
}

#[tauri::command]
fn write_note(
    state: tauri::State<'_, AppState>,
    filename: String,
    content: String,
) -> Result<(), String> {
    let inner = state.inner.lock().map_err(|e| e.to_string())?;
    vault::write_note(&inner.vault_path, &filename, &content)
}

#[tauri::command]
fn create_note(state: tauri::State<'_, AppState>) -> Result<String, String> {
    let mut inner = state.inner.lock().map_err(|e| e.to_string())?;
    let vault_path = inner.vault_path.clone();
    let filename = vault::create_note(&vault_path)?;
    inner.metadata.last_opened = Some(filename.clone());
    let _ = save_metadata(&inner);
    Ok(filename)
}

#[tauri::command]
fn import_note(state: tauri::State<'_, AppState>, source_path: String) -> Result<String, String> {
    let mut inner = state.inner.lock().map_err(|e| e.to_string())?;
    let vault_path = inner.vault_path.clone();
    let filename = vault::import_note(&vault_path, Path::new(&source_path))?;
    inner.metadata.last_opened = Some(filename.clone());
    let _ = save_metadata(&inner);
    Ok(filename)
}

#[tauri::command]
fn read_pdf(path: String) -> Result<Vec<u8>, String> {
    vault::read_pdf_file(Path::new(&path))
}

#[tauri::command]
fn delete_note(state: tauri::State<'_, AppState>, filename: String) -> Result<(), String> {
    let mut inner = state.inner.lock().map_err(|e| e.to_string())?;
    vault::delete_note(&inner.vault_path, &filename)?;
    inner.metadata.notes.remove(&filename);
    if inner.metadata.last_opened.as_deref() == Some(filename.as_str()) {
        inner.metadata.last_opened = None;
    }
    save_metadata(&inner)?;
    Ok(())
}

#[tauri::command]
fn rename_note(
    state: tauri::State<'_, AppState>,
    old_filename: String,
    new_filename: String,
) -> Result<String, String> {
    let mut inner = state.inner.lock().map_err(|e| e.to_string())?;
    let renamed = vault::rename_note(&inner.vault_path, &old_filename, &new_filename)?;
    if let Some(meta) = inner.metadata.notes.remove(&old_filename) {
        inner.metadata.notes.insert(renamed.clone(), meta);
    }
    if inner.metadata.last_opened.as_deref() == Some(old_filename.as_str()) {
        inner.metadata.last_opened = Some(renamed.clone());
    }
    save_metadata(&inner)?;
    Ok(renamed)
}

#[tauri::command]
fn export_note(
    state: tauri::State<'_, AppState>,
    filename: String,
    dest_path: String,
) -> Result<(), String> {
    let inner = state.inner.lock().map_err(|e| e.to_string())?;
    vault::export_note(&inner.vault_path, &filename, &PathBuf::from(dest_path))
}

#[tauri::command]
fn reveal_note(state: tauri::State<'_, AppState>, filename: String) -> Result<(), String> {
    let inner = state.inner.lock().map_err(|e| e.to_string())?;
    let safe = vault::validate_filename(&filename)?;
    reveal_path(&inner.vault_path.join(safe), true);
    Ok(())
}

#[tauri::command]
fn open_vault(state: tauri::State<'_, AppState>) -> Result<(), String> {
    let inner = state.inner.lock().map_err(|e| e.to_string())?;
    reveal_path(&inner.vault_path.clone(), false);
    Ok(())
}

#[tauri::command]
fn set_pinned(
    state: tauri::State<'_, AppState>,
    filename: String,
    pinned: bool,
) -> Result<(), String> {
    let mut inner = state.inner.lock().map_err(|e| e.to_string())?;
    let safe = vault::validate_filename(&filename)?;
    inner.metadata.notes.entry(safe).or_default().pinned = pinned;
    save_metadata(&inner)
}

#[tauri::command]
fn get_last_opened(state: tauri::State<'_, AppState>) -> Result<Option<String>, String> {
    let inner = state.inner.lock().map_err(|e| e.to_string())?;
    Ok(inner
        .metadata
        .last_opened
        .clone()
        .filter(|name| inner.vault_path.join(name).exists()))
}

#[tauri::command]
fn set_last_opened(state: tauri::State<'_, AppState>, filename: String) -> Result<(), String> {
    let mut inner = state.inner.lock().map_err(|e| e.to_string())?;
    let safe = vault::validate_filename(&filename)?;
    inner.metadata.last_opened = Some(safe);
    save_metadata(&inner)
}

#[tauri::command]
fn apply_autostart(app: AppHandle, enabled: bool) -> Result<(), String> {
    set_autostart(&app, enabled);
    Ok(())
}

#[tauri::command]
fn set_sidebar_width(state: tauri::State<'_, AppState>, width: u32) -> Result<u32, String> {
    let mut inner = state.inner.lock().map_err(|e| e.to_string())?;
    let clamped = width.clamp(180, 520);
    inner.sidebar_width = Some(clamped);
    let settings = Settings {
        vault_path: Some(inner.vault_path.to_string_lossy().into_owned()),
        autostart: inner.autostart,
        sidebar_width: Some(clamped),
        accent_theme: inner.accent_theme.clone(),
    };
    save_settings_preserving_default(&inner, &settings)?;
    Ok(clamped)
}

#[tauri::command]
fn set_accent_theme(
    state: tauri::State<'_, AppState>,
    accent_theme: String,
) -> Result<String, String> {
    // Validate before touching any state: invalid input is an `Err`
    // and leaves the persisted value unchanged.
    let validated = settings::validate_accent_theme(&accent_theme)?;
    let mut inner = state.inner.lock().map_err(|e| e.to_string())?;
    inner.accent_theme = validated.clone();
    let settings = Settings {
        vault_path: Some(inner.vault_path.to_string_lossy().into_owned()),
        autostart: inner.autostart,
        sidebar_width: inner.sidebar_width,
        accent_theme: validated.clone(),
    };
    save_settings_preserving_default(&inner, &settings)?;
    Ok(validated)
}

// ---------------- App setup ----------------

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            tray::show_main_window(app);
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(shortcuts::plugin())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec![]),
        ))
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .setup(|app| {
            // Tauri panics in its Ready handler on any setup() Err, so
            // app-data failures must degrade to a temp-dir fallback
            // (log-and-continue, like tray/watcher/shortcuts below)
            // rather than aborting launch.
            let fallback_dir = std::env::temp_dir().join("com.blooverh.notesticker");
            let mut app_data_dir = match app.path().resolve(".", BaseDirectory::AppData) {
                Ok(dir) => dir,
                Err(e) => {
                    eprintln!(
                        "resolve app data dir failed, falling back to {}: {e}",
                        fallback_dir.display()
                    );
                    fallback_dir.clone()
                }
            };
            if let Err(e) = std::fs::create_dir_all(&app_data_dir) {
                eprintln!(
                    "create app data dir {} failed, falling back to {}: {e}",
                    app_data_dir.display(),
                    fallback_dir.display()
                );
                app_data_dir = fallback_dir;
                if let Err(e) = std::fs::create_dir_all(&app_data_dir) {
                    eprintln!(
                        "create fallback app data dir {} failed: {e}",
                        app_data_dir.display()
                    );
                }
            }

            let settings_path = app_data_dir.join("settings.json");
            let metadata_path = app_data_dir.join("metadata.json");

            let loaded = settings::load_settings(&settings_path);
            let vault_path = settings::resolve_vault(&loaded);
            let metadata = vault::load_metadata(&metadata_path);

            // Apply persisted autostart preference (non-fatal on failure).
            if loaded.autostart {
                let _ = app.autolaunch().enable();
            } else {
                let _ = app.autolaunch().disable();
            }

            let watcher_handle = watcher::start(app.handle().clone(), &vault_path).ok();

            app.manage(AppState {
                inner: Mutex::new(AppInner {
                    vault_path,
                    settings_path,
                    metadata_path,
                    metadata,
                    autostart: loaded.autostart,
                    sidebar_width: loaded.sidebar_width,
                    accent_theme: settings::resolve_accent_theme(&loaded),
                    watcher: watcher_handle,
                }),
            });

            // Tray failure is non-fatal (mirrors shortcuts/watcher above):
            // a menu/template-icon error must not abort startup, leaving at
            // least the window and global shortcuts usable without a tray.
            if let Err(e) = tray::build_tray(app.handle(), loaded.autostart) {
                eprintln!("tray setup failed, continuing without tray: {e}");
            }
            shortcuts::register_all(app.handle());
            Ok(())
        })
        .on_window_event(|window, event| {
            // Close hides to the tray; only the tray Quit (or Cmd+Q) exits.
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_settings,
            set_vault,
            list_notes,
            read_note,
            write_note,
            create_note,
            import_note,
            read_pdf,
            delete_note,
            rename_note,
            export_note,
            reveal_note,
            open_vault,
            set_pinned,
            get_last_opened,
            set_last_opened,
            apply_autostart,
            set_sidebar_width,
            set_accent_theme
        ])
        .run(tauri::generate_context!())
        .expect("error while running NoteSticker");
}
