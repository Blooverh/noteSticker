pub mod settings;
pub mod shortcuts;
pub mod tray;
pub mod vault;
pub mod watcher;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;

use notify::RecommendedWatcher;
use tauri::path::BaseDirectory;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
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
    pub always_on_top: bool,
    pub sidebar_collapsed: bool,
    pub editor_font_size: u32,
    window_vaults: HashMap<String, PathBuf>,
    window_watchers: HashMap<String, RecommendedWatcher>,
}

pub struct AppState {
    pub inner: Mutex<AppInner>,
}

fn save_metadata(inner: &AppInner) -> Result<(), String> {
    vault::save_metadata(&inner.metadata_path, &inner.metadata)
}

/// Separator between a sub-window vault's absolute path and the
/// vault-relative path in stored metadata keys. Main-window keys stay
/// legacy plain relative paths (no separator), so existing installs
/// keep working unchanged.
const METADATA_KEY_SEPARATOR: char = '\u{1f}';

/// Resolve the vault for a window label from the per-window registry,
/// falling back to the main (persisted) vault for unknown labels.
fn vault_path_for_label(inner: &AppInner, label: &str) -> PathBuf {
    inner
        .window_vaults
        .get(label)
        .cloned()
        .unwrap_or_else(|| inner.vault_path.clone())
}

/// Stored metadata key for `relative` in the scope of window `label`
/// rooted at `vault`: plain relative path for `main`, otherwise the
/// vault's absolute path, separator, and relative path. The `inner`
/// parameter is kept for signature symmetry with `metadata_view`.
fn stored_metadata_key(_inner: &AppInner, label: &str, vault: &Path, relative: &str) -> String {
    if label == "main" {
        relative.to_string()
    } else {
        format!(
            "{}{}{}",
            vault.to_string_lossy(),
            METADATA_KEY_SEPARATOR,
            relative
        )
    }
}

/// Clone of the global metadata filtered/remapped to plain relative
/// keys for this window's scope: for `main`, keys without the scoped
/// separator; for other windows, keys carrying exactly this vault's
/// prefix (stripped). `last_opened` follows the same scoping.
///
/// Limitation: `last_opened` is a single global slot shared by all
/// windows — whichever window sets it last wins; windows whose scope
/// does not own the stored value simply see `None`.
fn metadata_view(inner: &AppInner, label: &str, vault: &Path) -> Metadata {
    let mut view = inner.metadata.clone();
    view.notes.clear();
    view.last_opened = None;
    if label == "main" {
        for (key, meta) in &inner.metadata.notes {
            if !key.contains(METADATA_KEY_SEPARATOR) {
                view.notes.insert(key.clone(), meta.clone());
            }
        }
        view.last_opened = inner
            .metadata
            .last_opened
            .clone()
            .filter(|key| !key.contains(METADATA_KEY_SEPARATOR));
    } else {
        let prefix = format!("{}{}", vault.to_string_lossy(), METADATA_KEY_SEPARATOR);
        for (key, meta) in &inner.metadata.notes {
            if let Some(relative) = key.strip_prefix(&prefix) {
                view.notes.insert(relative.to_string(), meta.clone());
            }
        }
        view.last_opened = inner.metadata.last_opened.as_ref().and_then(|key| {
            key.strip_prefix(&prefix)
                .map(|relative| relative.to_string())
        });
    }
    view
}

/// Deterministic FNV-1a 64-bit hash as lowercase hex, for stable
/// sub-window labels derived from a target path string.
fn fnv1a64_hex(value: &str) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in value.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{hash:016x}")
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
            always_on_top: inner.always_on_top,
            sidebar_collapsed: inner.sidebar_collapsed,
            editor_font_size: inner.editor_font_size,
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

/// Apply always-on-top to all open webview windows. Shared by the
/// `set_always_on_top` command (which surfaces failure as `Err`) and
/// startup restore in `setup()` (which logs and continues; only the
/// main window exists then).
fn apply_always_on_top_to_all_windows(app: &AppHandle, enabled: bool) -> Result<(), String> {
    let windows = app.webview_windows();
    if windows.is_empty() {
        return Err("no window found".to_string());
    }
    for (label, window) in &windows {
        window
            .set_always_on_top(enabled)
            .map_err(|e| format!("set always on top failed for window {label}: {e}"))?;
    }
    Ok(())
}

// ---------------- Commands ----------------

#[tauri::command]
fn get_settings(
    window: WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<ResolvedSettings, String> {
    let label = window.label().to_string();
    let inner = state.inner.lock().map_err(|e| e.to_string())?;
    Ok(ResolvedSettings {
        vault_path: vault_path_for_label(&inner, &label)
            .to_string_lossy()
            .into_owned(),
        autostart: inner.autostart,
        sidebar_width: inner.sidebar_width,
        // Expose only the resolved value, even if `inner` ever held a bogus id.
        accent_theme: settings::normalize_accent_theme(&inner.accent_theme),
        always_on_top: inner.always_on_top,
        sidebar_collapsed: inner.sidebar_collapsed,
        editor_font_size: settings::normalize_editor_font_size(inner.editor_font_size),
    })
}

/// Repoint `window` at `new_vault` (which must already exist) and
/// persist the resulting state. Shared by `set_vault` and `create_vault`
/// so both follow identical watcher/metadata/settings semantics.
fn apply_vault_path(
    app: &AppHandle,
    window: &WebviewWindow,
    new_vault: PathBuf,
) -> Result<String, String> {
    let label = window.label().to_string();
    let state = app.state::<AppState>();
    // The caller's current vault, captured before repointing so a
    // sub-window can tell whether the shared `last_opened` belongs to
    // its old scope.
    let old_vault = {
        let inner = state.inner.lock().map_err(|e| e.to_string())?;
        vault_path_for_label(&inner, &label)
    };
    // Restart this window's watcher against the new vault (replacing
    // the map entry drops the old watcher). Done outside the lock;
    // a restart failure is non-fatal, mirroring startup.
    let new_watcher = match watcher::start_for_window(app.clone(), &new_vault, &label) {
        Ok(w) => Some(w),
        Err(e) => {
            eprintln!("restart watcher for window {label} failed, continuing without watcher: {e}");
            None
        }
    };
    let mut inner = state.inner.lock().map_err(|e| e.to_string())?;
    inner.window_vaults.insert(label.clone(), new_vault.clone());
    match new_watcher {
        Some(w) => {
            inner.window_watchers.insert(label.clone(), w);
        }
        None => {
            inner.window_watchers.remove(&label);
        }
    }
    if label == "main" {
        // Only the main window repoints the persisted vault.
        inner.vault_path = new_vault.clone();
        inner.metadata.last_opened = None;
    } else if let Some(last_opened) = &inner.metadata.last_opened {
        // Clear the shared `last_opened` only if it is scoped to this
        // window's old vault; another window's value is left alone.
        let old_prefix = format!("{}{}", old_vault.to_string_lossy(), METADATA_KEY_SEPARATOR);
        if last_opened.starts_with(&old_prefix) {
            inner.metadata.last_opened = None;
        }
    }
    let settings = Settings {
        // `inner.vault_path` is the (unchanged for sub-windows) main
        // vault, so the persisted setting is never clobbered by a
        // sub-window's vault.
        vault_path: Some(inner.vault_path.to_string_lossy().into_owned()),
        autostart: inner.autostart,
        sidebar_width: inner.sidebar_width,
        accent_theme: inner.accent_theme.clone(),
        always_on_top: inner.always_on_top,
        sidebar_collapsed: inner.sidebar_collapsed,
        editor_font_size: inner.editor_font_size,
    };
    save_settings_preserving_default(&inner, &settings)?;
    Ok(new_vault.to_string_lossy().into_owned())
}

#[tauri::command]
fn set_vault(app: AppHandle, window: WebviewWindow, path: String) -> Result<String, String> {
    let new_vault = PathBuf::from(&path);
    std::fs::create_dir_all(&new_vault).map_err(|e| format!("create vault: {e}"))?;
    apply_vault_path(&app, &window, new_vault)
}

#[tauri::command]
fn create_vault(
    app: AppHandle,
    window: WebviewWindow,
    parent_path: String,
    name: String,
) -> Result<String, String> {
    let new_vault = settings::create_vault_folder(Path::new(&parent_path), &name)?;
    apply_vault_path(&app, &window, new_vault)
}

#[tauri::command]
fn list_notes(
    window: WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<NoteSummary>, String> {
    let label = window.label().to_string();
    let (vault_path, metadata) = {
        let inner = state.inner.lock().map_err(|e| e.to_string())?;
        let vault_path = vault_path_for_label(&inner, &label);
        let metadata = metadata_view(&inner, &label, &vault_path);
        (vault_path, metadata)
    };
    vault::list_notes(&vault_path, &metadata)
}

#[tauri::command]
fn read_note(
    window: WebviewWindow,
    state: tauri::State<'_, AppState>,
    filename: String,
) -> Result<String, String> {
    let label = window.label().to_string();
    let vault_path = {
        let inner = state.inner.lock().map_err(|e| e.to_string())?;
        vault_path_for_label(&inner, &label)
    };
    vault::read_note(&vault_path, &filename)
}

#[tauri::command]
fn write_note(
    window: WebviewWindow,
    state: tauri::State<'_, AppState>,
    filename: String,
    content: String,
) -> Result<(), String> {
    let label = window.label().to_string();
    let vault_path = {
        let inner = state.inner.lock().map_err(|e| e.to_string())?;
        vault_path_for_label(&inner, &label)
    };
    vault::write_note(&vault_path, &filename, &content)
}

#[tauri::command]
fn create_note(window: WebviewWindow, state: tauri::State<'_, AppState>) -> Result<String, String> {
    let label = window.label().to_string();
    let vault_path = {
        let inner = state.inner.lock().map_err(|e| e.to_string())?;
        vault_path_for_label(&inner, &label)
    };
    let filename = vault::create_note(&vault_path)?;
    {
        let mut inner = state.inner.lock().map_err(|e| e.to_string())?;
        let key = stored_metadata_key(&inner, &label, &vault_path, &filename);
        inner.metadata.last_opened = Some(key);
        let _ = save_metadata(&inner);
    }
    Ok(filename)
}

#[tauri::command]
fn supported_file_types() -> Vec<vault::FileTypeOption> {
    vault::supported_file_types()
}

#[tauri::command]
fn create_file(
    window: WebviewWindow,
    state: tauri::State<'_, AppState>,
    filename: String,
) -> Result<String, String> {
    let label = window.label().to_string();
    let vault_path = {
        let inner = state.inner.lock().map_err(|e| e.to_string())?;
        vault_path_for_label(&inner, &label)
    };
    let created = vault::create_file(&vault_path, &filename)?;
    {
        let mut inner = state.inner.lock().map_err(|e| e.to_string())?;
        let key = stored_metadata_key(&inner, &label, &vault_path, &created);
        inner.metadata.last_opened = Some(key);
        let _ = save_metadata(&inner);
    }
    Ok(created)
}

#[tauri::command]
fn import_note(
    window: WebviewWindow,
    state: tauri::State<'_, AppState>,
    source_path: String,
) -> Result<String, String> {
    let label = window.label().to_string();
    let vault_path = {
        let inner = state.inner.lock().map_err(|e| e.to_string())?;
        vault_path_for_label(&inner, &label)
    };
    let filename = vault::import_note(&vault_path, Path::new(&source_path))?;
    {
        let mut inner = state.inner.lock().map_err(|e| e.to_string())?;
        let key = stored_metadata_key(&inner, &label, &vault_path, &filename);
        inner.metadata.last_opened = Some(key);
        let _ = save_metadata(&inner);
    }
    Ok(filename)
}

#[tauri::command]
fn read_pdf(path: String) -> Result<Vec<u8>, String> {
    vault::read_pdf_file(Path::new(&path))
}

#[tauri::command]
fn delete_note(
    window: WebviewWindow,
    state: tauri::State<'_, AppState>,
    filename: String,
) -> Result<(), String> {
    let label = window.label().to_string();
    let vault_path = {
        let inner = state.inner.lock().map_err(|e| e.to_string())?;
        vault_path_for_label(&inner, &label)
    };
    let safe = vault::validate_relative_note_path(&filename)?;
    vault::delete_note(&vault_path, &safe)?;
    {
        let mut inner = state.inner.lock().map_err(|e| e.to_string())?;
        let key = stored_metadata_key(&inner, &label, &vault_path, &safe);
        inner.metadata.notes.remove(&key);
        if inner.metadata.last_opened.as_deref() == Some(key.as_str()) {
            inner.metadata.last_opened = None;
        }
        save_metadata(&inner)?;
    }
    Ok(())
}

#[tauri::command]
fn rename_note(
    window: WebviewWindow,
    state: tauri::State<'_, AppState>,
    old_filename: String,
    new_filename: String,
) -> Result<String, String> {
    let label = window.label().to_string();
    let vault_path = {
        let inner = state.inner.lock().map_err(|e| e.to_string())?;
        vault_path_for_label(&inner, &label)
    };
    let old_safe = vault::validate_relative_note_path(&old_filename)?;
    let renamed = vault::rename_note(&vault_path, &old_safe, &new_filename)?;
    {
        let mut inner = state.inner.lock().map_err(|e| e.to_string())?;
        let old_key = stored_metadata_key(&inner, &label, &vault_path, &old_safe);
        let new_key = stored_metadata_key(&inner, &label, &vault_path, &renamed);
        if let Some(meta) = inner.metadata.notes.remove(&old_key) {
            inner.metadata.notes.insert(new_key.clone(), meta);
        }
        if inner.metadata.last_opened.as_deref() == Some(old_key.as_str()) {
            inner.metadata.last_opened = Some(new_key);
        }
        save_metadata(&inner)?;
    }
    Ok(renamed)
}

#[tauri::command]
fn reveal_note(
    window: WebviewWindow,
    state: tauri::State<'_, AppState>,
    filename: String,
) -> Result<(), String> {
    let label = window.label().to_string();
    let vault_path = {
        let inner = state.inner.lock().map_err(|e| e.to_string())?;
        vault_path_for_label(&inner, &label)
    };
    let safe = vault::validate_relative_entry_path(&filename)?;
    reveal_path(&vault_path.join(safe), true);
    Ok(())
}

#[tauri::command]
fn open_vault(window: WebviewWindow, state: tauri::State<'_, AppState>) -> Result<(), String> {
    let label = window.label().to_string();
    let vault_path = {
        let inner = state.inner.lock().map_err(|e| e.to_string())?;
        vault_path_for_label(&inner, &label)
    };
    reveal_path(&vault_path, false);
    Ok(())
}

#[tauri::command]
fn set_pinned(
    window: WebviewWindow,
    state: tauri::State<'_, AppState>,
    filename: String,
    pinned: bool,
) -> Result<(), String> {
    let label = window.label().to_string();
    let safe = vault::validate_relative_note_path(&filename)?;
    let mut inner = state.inner.lock().map_err(|e| e.to_string())?;
    let vault_path = vault_path_for_label(&inner, &label);
    let key = stored_metadata_key(&inner, &label, &vault_path, &safe);
    inner.metadata.notes.entry(key).or_default().pinned = pinned;
    save_metadata(&inner)
}

#[tauri::command]
fn get_last_opened(
    window: WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<Option<String>, String> {
    let label = window.label().to_string();
    let (vault_path, view) = {
        let inner = state.inner.lock().map_err(|e| e.to_string())?;
        let vault_path = vault_path_for_label(&inner, &label);
        let view = metadata_view(&inner, &label, &vault_path);
        (vault_path, view)
    };
    Ok(view
        .last_opened
        .filter(|name| vault_path.join(name).exists()))
}

#[tauri::command]
fn set_last_opened(
    window: WebviewWindow,
    state: tauri::State<'_, AppState>,
    filename: String,
) -> Result<(), String> {
    let label = window.label().to_string();
    let safe = vault::validate_relative_note_path(&filename)?;
    let mut inner = state.inner.lock().map_err(|e| e.to_string())?;
    let vault_path = vault_path_for_label(&inner, &label);
    let key = stored_metadata_key(&inner, &label, &vault_path, &safe);
    inner.metadata.last_opened = Some(key);
    save_metadata(&inner)
}

/// Open a new window rooted at the subdirectory `relative_path` of
/// the calling window's vault (the sidebar directory click). Repeated
/// clicks on the same target focus the existing window instead of
/// opening a duplicate.
///
/// `async` because Tauri docs warn that building a window from a
/// synchronous command deadlocks on Windows (WebView2); async
/// commands are the supported path. The frontend `invoke` is
/// unchanged. The state lock is never held across watcher startup or
/// window building.
#[tauri::command]
async fn open_vault_window(
    app: AppHandle,
    window: WebviewWindow,
    relative_path: String,
) -> Result<(), String> {
    let label = window.label().to_string();
    let state = app.state::<AppState>();
    let caller_vault = {
        let inner = state.inner.lock().map_err(|e| e.to_string())?;
        vault_path_for_label(&inner, &label)
    };
    let safe = vault::validate_relative_entry_path(&relative_path)?;
    let mut target = caller_vault;
    for component in safe.split('/').filter(|component| !component.is_empty()) {
        target.push(component);
    }
    match std::fs::metadata(&target) {
        Ok(metadata) if metadata.is_dir() => {}
        _ => return Err(format!("not a directory: {}", target.display())),
    }
    // Stable label for this target path string: repeated clicks must
    // find (and focus) the window already open for it.
    let window_label = format!("vault-{}", fnv1a64_hex(&target.to_string_lossy()));
    if let Some(existing) = app.get_webview_window(&window_label) {
        let _ = existing.show();
        let _ = existing.unminimize();
        let _ = existing.set_focus();
        return Ok(());
    }
    // Snapshot always-on-top and the main window's size (fallback
    // 980x640) for the new window. The size query runs outside the
    // lock; only the flag read is taken under it.
    let (width, height) = app
        .get_webview_window("main")
        .and_then(|main_window| main_window.inner_size().ok())
        .map(|size| (f64::from(size.width), f64::from(size.height)))
        .unwrap_or((980.0, 640.0));
    let always_on_top = {
        let inner = state.inner.lock().map_err(|e| e.to_string())?;
        inner.always_on_top
    };
    // Start this window's watcher outside the lock; failure is
    // non-fatal (the window still opens and lists the vault).
    let new_watcher = match watcher::start_for_window(app.clone(), &target, &window_label) {
        Ok(watcher) => Some(watcher),
        Err(e) => {
            eprintln!(
                "start watcher for window {window_label} failed, continuing without watcher: {e}"
            );
            None
        }
    };
    {
        let mut inner = state.inner.lock().map_err(|e| e.to_string())?;
        inner
            .window_vaults
            .insert(window_label.clone(), target.clone());
        if let Some(watcher) = new_watcher {
            inner.window_watchers.insert(window_label.clone(), watcher);
        }
    }
    let title = target
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| target.display().to_string());
    // Build without holding the lock.
    let new_window = match WebviewWindowBuilder::new(
        &app,
        window_label.clone(),
        WebviewUrl::App("index.html".into()),
    )
    .title(title)
    .inner_size(width, height)
    .build()
    {
        Ok(window) => window,
        Err(e) => {
            // Remove the registry/watcher entries inserted above,
            // dropping the watcher after the lock is released.
            let removed_watcher = match state.inner.lock() {
                Ok(mut inner) => {
                    if inner.window_vaults.get(&window_label) == Some(&target) {
                        inner.window_vaults.remove(&window_label);
                        inner.window_watchers.remove(&window_label)
                    } else {
                        None
                    }
                }
                Err(_) => None,
            };
            drop(removed_watcher);
            return Err(format!("create vault window failed: {e}"));
        }
    };
    if let Err(e) = new_window.set_always_on_top(always_on_top) {
        eprintln!("apply always-on-top to window {window_label} failed, continuing: {e}");
    }
    let _ = new_window.show();
    let _ = new_window.unminimize();
    let _ = new_window.set_focus();
    Ok(())
}

#[tauri::command]
fn apply_autostart(app: AppHandle, enabled: bool) -> Result<(), String> {
    set_autostart(&app, enabled);
    Ok(())
}

#[tauri::command]
fn set_sidebar_width(state: tauri::State<'_, AppState>, width: u32) -> Result<u32, String> {
    let mut inner = state.inner.lock().map_err(|e| e.to_string())?;
    let clamped = width.clamp(200, 520);
    inner.sidebar_width = Some(clamped);
    let settings = Settings {
        vault_path: Some(inner.vault_path.to_string_lossy().into_owned()),
        autostart: inner.autostart,
        sidebar_width: Some(clamped),
        accent_theme: inner.accent_theme.clone(),
        always_on_top: inner.always_on_top,
        sidebar_collapsed: inner.sidebar_collapsed,
        editor_font_size: inner.editor_font_size,
    };
    save_settings_preserving_default(&inner, &settings)?;
    Ok(clamped)
}

#[tauri::command]
fn set_sidebar_collapsed(
    state: tauri::State<'_, AppState>,
    collapsed: bool,
) -> Result<bool, String> {
    let mut inner = state.inner.lock().map_err(|e| e.to_string())?;
    let previous = inner.sidebar_collapsed;
    inner.sidebar_collapsed = collapsed;
    let settings = Settings {
        vault_path: Some(inner.vault_path.to_string_lossy().into_owned()),
        autostart: inner.autostart,
        sidebar_width: inner.sidebar_width,
        accent_theme: inner.accent_theme.clone(),
        always_on_top: inner.always_on_top,
        sidebar_collapsed: collapsed,
        editor_font_size: inner.editor_font_size,
    };
    let result = save_settings_preserving_default(&inner, &settings);
    if result.is_err() {
        inner.sidebar_collapsed = previous;
    }
    result?;
    Ok(collapsed)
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
        always_on_top: inner.always_on_top,
        sidebar_collapsed: inner.sidebar_collapsed,
        editor_font_size: inner.editor_font_size,
    };
    save_settings_preserving_default(&inner, &settings)?;
    Ok(validated)
}

#[tauri::command]
fn set_editor_font_size(state: tauri::State<'_, AppState>, font_size: u32) -> Result<u32, String> {
    let mut inner = state.inner.lock().map_err(|e| e.to_string())?;
    let previous = inner.editor_font_size;
    let clamped = settings::normalize_editor_font_size(font_size);
    inner.editor_font_size = clamped;
    let settings = Settings {
        vault_path: Some(inner.vault_path.to_string_lossy().into_owned()),
        autostart: inner.autostart,
        sidebar_width: inner.sidebar_width,
        accent_theme: inner.accent_theme.clone(),
        always_on_top: inner.always_on_top,
        sidebar_collapsed: inner.sidebar_collapsed,
        editor_font_size: clamped,
    };
    let result = save_settings_preserving_default(&inner, &settings);
    if result.is_err() {
        inner.editor_font_size = previous;
    }
    result?;
    Ok(clamped)
}

#[tauri::command]
fn set_always_on_top(app: AppHandle, enabled: bool) -> Result<bool, String> {
    let state = app.state::<AppState>();
    // Read the current value before touching the window, so a persist
    // failure below can roll state and window back to it.
    let previous = {
        let inner = state.inner.lock().map_err(|e| e.to_string())?;
        inner.always_on_top
    };
    // Apply to the window before mutating any state (mirroring
    // `set_autostart`, which applies the external side-effect first,
    // and `set_accent_theme`, which validates before mutating): if the
    // window cannot be found/applied this returns `Err` with the
    // in-memory and persisted values unchanged. The state lock is not
    // held across the window call.
    apply_always_on_top_to_all_windows(&app, enabled)?;
    // Only on successful window apply: mutate + persist under the lock
    // (mirroring `set_sidebar_width`).
    let save_result = match state.inner.lock() {
        Ok(mut inner) => {
            inner.always_on_top = enabled;
            let settings = Settings {
                vault_path: Some(inner.vault_path.to_string_lossy().into_owned()),
                autostart: inner.autostart,
                sidebar_width: inner.sidebar_width,
                accent_theme: inner.accent_theme.clone(),
                always_on_top: enabled,
                sidebar_collapsed: inner.sidebar_collapsed,
                editor_font_size: inner.editor_font_size,
            };
            let result = save_settings_preserving_default(&inner, &settings);
            if result.is_err() {
                inner.always_on_top = previous;
            }
            result
        }
        Err(e) => Err(e.to_string()),
    };
    if let Err(e) = save_result {
        // The lock is released by here, so this rollback window call is
        // not made while holding it either.
        if let Err(rollback_err) = apply_always_on_top_to_all_windows(&app, previous) {
            eprintln!("rollback always-on-top to {previous} failed: {rollback_err}");
        }
        return Err(e);
    }
    Ok(enabled)
}

// ---------------- App setup ----------------

/// Set the macOS Dock icon from the bundled `icon.icns` bytes, mirroring
/// Tauri's dev-only `RunEvent::Ready` call. macOS 26 draws a legacy flat
/// `.icns` bundle icon on a gray plate; assigning the same ICNS as an
/// `NSImage` at runtime keeps the bundled release `.app` Dock icon
/// matching `tauri dev` (raw yellow note art, no gray plate).
/// Non-fatal: failures log and leave the bundle icon in place.
#[cfg(target_os = "macos")]
fn apply_macos_dock_icon() {
    use objc2::{AllocAnyThread, MainThreadMarker};
    use objc2_app_kit::{NSApplication, NSImage};
    use objc2_foundation::NSData;

    let Some(mtm) = MainThreadMarker::new() else {
        eprintln!("apply dock icon skipped: not on the main thread");
        return;
    };
    // Same ICNS bytes Tauri embeds for dev builds.
    let bytes: &'static [u8] = include_bytes!("../icons/icon.icns");
    let data = NSData::with_bytes(bytes);
    let Some(image) = NSImage::initWithData(NSImage::alloc(), &data) else {
        eprintln!("apply dock icon skipped: icon.icns did not decode as NSImage");
        return;
    };
    let app = NSApplication::sharedApplication(mtm);
    // SAFETY: `sharedApplication` and the main-thread marker guarantee
    // AppKit's main-thread requirement for `setApplicationIconImage:`.
    unsafe { app.setApplicationIconImage(Some(&image)) };
}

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
            // macOS release parity with `tauri dev`: apply the bundled
            // ICNS as the Dock icon so macOS 26 does not wrap the legacy
            // bundle icon on a gray plate. Non-fatal (logs and continues).
            #[cfg(target_os = "macos")]
            apply_macos_dock_icon();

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

            // Apply persisted always-on-top preference (non-fatal on
            // failure, like autostart/tray). `AppInner.always_on_top`
            // below is still initialised from `loaded` regardless.
            if let Err(e) = apply_always_on_top_to_all_windows(app.handle(), loaded.always_on_top) {
                eprintln!("restore always-on-top failed, continuing: {e}");
            }

            let watcher_handle =
                watcher::start_for_window(app.handle().clone(), &vault_path, "main").ok();

            let mut window_vaults = HashMap::new();
            window_vaults.insert("main".to_string(), vault_path.clone());
            let mut window_watchers = HashMap::new();
            if let Some(watcher) = watcher_handle {
                window_watchers.insert("main".to_string(), watcher);
            }

            app.manage(AppState {
                inner: Mutex::new(AppInner {
                    vault_path,
                    settings_path,
                    metadata_path,
                    metadata,
                    autostart: loaded.autostart,
                    sidebar_width: loaded.sidebar_width,
                    accent_theme: settings::resolve_accent_theme(&loaded),
                    always_on_top: loaded.always_on_top,
                    sidebar_collapsed: loaded.sidebar_collapsed,
                    editor_font_size: settings::resolve_editor_font_size(&loaded),
                    window_vaults,
                    window_watchers,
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
            // The main window's close hides to the tray; only the tray
            // Quit (or Cmd+Q) exits. Sub-windows (per-directory vault
            // windows) close and destroy normally instead.
            match event {
                WindowEvent::CloseRequested { api, .. } if window.label() == "main" => {
                    api.prevent_close();
                    let _ = window.hide();
                }
                WindowEvent::Destroyed if window.label() != "main" => {
                    let label = window.label().to_string();
                    // Take this window's watcher out under a short lock,
                    // then drop it (stopping the watch) after the lock
                    // scope has ended.
                    let removed_watcher = {
                        let state = window.app_handle().state::<AppState>();
                        let removed = match state.inner.lock() {
                            Ok(mut inner) => {
                                inner.window_vaults.remove(&label);
                                inner.window_watchers.remove(&label)
                            }
                            Err(_) => None,
                        };
                        removed
                    };
                    drop(removed_watcher);
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_settings,
            set_vault,
            create_vault,
            list_notes,
            read_note,
            write_note,
            create_note,
            supported_file_types,
            create_file,
            import_note,
            read_pdf,
            delete_note,
            rename_note,
            reveal_note,
            open_vault,
            open_vault_window,
            set_pinned,
            get_last_opened,
            set_last_opened,
            apply_autostart,
            set_sidebar_width,
            set_sidebar_collapsed,
            set_accent_theme,
            set_always_on_top,
            set_editor_font_size
        ])
        .run(tauri::generate_context!())
        .expect("error while running NoteSticker");
}
