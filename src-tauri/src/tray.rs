//! Background lifecycle: tray/menu-bar icon and its menu.
//!
//! Invariants:
//! - Closing the window hides it to the tray; only tray Quit exits.
//! - Menu: Show/Hide, New Note, Open Vault Folder, Autostart toggle, Quit.

use std::path::{Path, PathBuf};

use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem},
    tray::TrayIconBuilder,
    AppHandle, Emitter, Manager,
};

use crate::AppState;

/// Id of the one tray icon this process owns. Tauri auto-creates a tray
/// icon from the `app.trayIcon` config in `tauri.conf.json` during
/// `Builder::build` — before plugin init and before `setup` — and that
/// config tray's id defaults to `"main"`. Building our menu tray under
/// the same id without removing the config one yields *two* native icons
/// from a single process (Tauri's tray `build` never deduplicates by id):
/// the config logo icon with no menu/tooltip, plus ours. See
/// `remove_existing_tray_icons`.
pub const TRAY_ID: &str = "main";

pub const MENU_SHOW: &str = "show_toggle";
pub const MENU_NEW: &str = "new_note";
pub const MENU_OPEN_VAULT: &str = "open_vault";
pub const MENU_AUTOSTART: &str = "autostart_toggle";
pub const MENU_QUIT: &str = "quit";

pub fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.set_focus();
    }
}

pub fn toggle_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let visible = window.is_visible().unwrap_or(false);
        if visible {
            let _ = window.hide();
        } else {
            let _ = window.show();
            let _ = window.set_focus();
        }
    }
}

/// One-line identity of the running instance for startup logs, so dev
/// output can be matched against Task Manager entries (exe path + PID)
/// when diagnosing duplicate-tray-icon / hotkey-conflict reports.
pub fn instance_label(exe: &Path, pid: u32) -> String {
    format!("exe={} pid={pid}", exe.display())
}

/// Remove every tray icon registered under `TRAY_ID` (the Tauri
/// config-created icon and/or a previously built one), dropping each
/// returned handle so the native icon is actually removed. Idempotent:
/// a no-op when no such tray icon exists.
fn remove_existing_tray_icons(app: &AppHandle) {
    while app.tray_by_id(TRAY_ID).is_some() {
        drop(app.remove_tray_by_id(TRAY_ID));
    }
}

pub fn build_tray(app: &AppHandle, autostart_enabled: bool) -> tauri::Result<()> {
    let exe = std::env::current_exe().unwrap_or_else(|_| PathBuf::from("<unknown>"));
    eprintln!(
        "NoteSticker instance starting: {}",
        instance_label(&exe, std::process::id())
    );
    // Remove the config-created "main" tray icon (if present) so this
    // process ends up with exactly one tray icon: the menu-bearing one
    // built below. Without this, Tauri keeps both native icons.
    remove_existing_tray_icons(app);
    let show = MenuItem::with_id(
        app,
        MENU_SHOW,
        "Show / Hide NoteSticker",
        true,
        None::<&str>,
    )?;
    let new_note = MenuItem::with_id(app, MENU_NEW, "New Note", true, None::<&str>)?;
    let open_vault = MenuItem::with_id(
        app,
        MENU_OPEN_VAULT,
        "Open Vault Folder",
        true,
        None::<&str>,
    )?;
    let autostart = CheckMenuItem::with_id(
        app,
        MENU_AUTOSTART,
        "Launch at Login",
        true,
        autostart_enabled,
        None::<&str>,
    )?;
    let quit = MenuItem::with_id(app, MENU_QUIT, "Quit NoteSticker", true, None::<&str>)?;

    let menu = Menu::with_items(app, &[&show, &new_note, &open_vault, &autostart, &quit])?;

    let autostart_item = autostart.clone();
    let mut tray_builder = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("NoteSticker")
        .menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(move |app, event| match event.id.as_ref() {
            MENU_SHOW => toggle_main_window(app),
            MENU_NEW => {
                show_main_window(app);
                let _ = app.emit_to("main", "new-note-requested", ());
            }
            MENU_OPEN_VAULT => {
                let vault_path = {
                    let state = app.state::<AppState>();
                    let lock_result = state.inner.lock();
                    lock_result.ok().map(|inner| inner.vault_path.clone())
                };
                if let Some(path) = vault_path {
                    crate::reveal_path(&path, false);
                }
            }
            MENU_AUTOSTART => {
                let next = !autostart_item.is_checked().unwrap_or(false);
                let _ = autostart_item.set_checked(next);
                crate::set_autostart(app, next);
            }
            MENU_QUIT => {
                // Remove our tray icon explicitly so no stale/ghost icon
                // is left behind in the tray overflow after quitting.
                remove_existing_tray_icons(app);
                // Release global hotkeys before exiting so a quit instance
                // cannot linger holding its combos, racing the next launch
                // (dev restart, autostart relaunch) into
                // `ERROR_HOTKEY_ALREADY_REGISTERED`. Process exit would
                // free them too; this makes the quit path deterministic.
                crate::shortcuts::unregister_all(app);
                app.exit(0);
            }
            _ => {}
        });
    // Give the tray a real icon. Without `.icon(...)` the tray-icon crate
    // creates a blank/transparent native icon (clickable, with menu, but
    // invisible) — confusingly paired with the config logo icon. Use the
    // embedded default window icon (from the bundle icons at compile
    // time, independent of the process cwd in dev runs).
    if let Some(icon) = app.default_window_icon() {
        #[cfg(target_os = "macos")]
        {
            tray_builder = tray_builder.icon_templated(icon.clone());
        }
        #[cfg(not(target_os = "macos"))]
        {
            tray_builder = tray_builder.icon(icon.clone());
        }
    } else {
        eprintln!("NoteSticker tray: no default window icon available; tray icon will be blank");
    }
    tray_builder.build(app)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn instance_label_includes_exe_and_pid() {
        let label = instance_label(Path::new("notesticker"), 4242);
        assert!(label.contains("notesticker"), "unexpected label: {label}");
        assert!(label.contains("pid=4242"), "unexpected label: {label}");
    }

    #[test]
    fn tray_id_is_main() {
        // Must stay "main": that is the id Tauri assigns to the
        // config-created tray icon when tauri.conf.json sets no tray id,
        // and remove_existing_tray_icons relies on matching it.
        assert_eq!(TRAY_ID, "main");
    }
}
