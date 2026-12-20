//! Background lifecycle: tray/menu-bar icon and its menu.
//!
//! Invariants:
//! - Closing the window hides it to the tray; only tray Quit exits.
//! - Menu: Show/Hide, New Note, Open Vault Folder, Autostart toggle, Quit.

use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem},
    tray::TrayIconBuilder,
    AppHandle, Emitter, Manager,
};

use crate::AppState;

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

pub fn build_tray(app: &AppHandle, autostart_enabled: bool) -> tauri::Result<()> {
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
    TrayIconBuilder::with_id("main")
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
                // Release global hotkeys before exiting so a quit instance
                // cannot linger holding its combos, racing the next launch
                // (dev restart, autostart relaunch) into
                // `ERROR_HOTKEY_ALREADY_REGISTERED`. Process exit would
                // free them too; this makes the quit path deterministic.
                crate::shortcuts::unregister_all(app);
                app.exit(0);
            }
            _ => {}
        })
        .build(app)?;
    Ok(())
}
