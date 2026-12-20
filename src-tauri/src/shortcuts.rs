//! Global shortcuts (work from anywhere, even when the app is hidden):
//! - Toggle window: Ctrl+Alt+N (Windows) / Cmd+Opt+N (macOS)
//! - New note:      Ctrl+Alt+M (Windows) / Cmd+Opt+M (macOS)
//!
//! Registration failure (another app owns the combo) is non-fatal.

use tauri::{AppHandle, Emitter};
use tauri_plugin_global_shortcut::{
    Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutEvent, ShortcutState,
};

#[cfg(target_os = "macos")]
const MODS: Modifiers = Modifiers::META.union(Modifiers::ALT);
#[cfg(not(target_os = "macos"))]
const MODS: Modifiers = Modifiers::CONTROL.union(Modifiers::ALT);

pub fn toggle_shortcut() -> Shortcut {
    Shortcut::new(Some(MODS), Code::KeyN)
}

pub fn new_note_shortcut() -> Shortcut {
    Shortcut::new(Some(MODS), Code::KeyM)
}

fn handle(app: &AppHandle, shortcut: &Shortcut, event: ShortcutEvent) {
    if event.state() != ShortcutState::Pressed {
        return;
    }
    if shortcut == &toggle_shortcut() {
        crate::tray::toggle_main_window(app);
    } else if shortcut == &new_note_shortcut() {
        crate::tray::show_main_window(app);
        let _ = app.emit_to("main", "new-note-requested", ());
    }
}

pub fn plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    // NOTE: shortcuts are registered manually in `register_all`, NOT via
    // `with_shortcuts`: the plugin's setup aborts app startup if any
    // shortcut is already taken system-wide by another app. The plan
    // requires per-shortcut failures to be non-fatal.
    tauri_plugin_global_shortcut::Builder::new()
        .with_handler(handle)
        .build()
}

/// Register each built-in shortcut individually; a taken combo is logged
/// and skipped, never fatal.
pub fn register_all(app: &AppHandle) {
    let manager = app.global_shortcut();
    for (label, shortcut) in [
        ("toggle window", toggle_shortcut()),
        ("new note", new_note_shortcut()),
    ] {
        if let Err(e) = manager.register(shortcut) {
            eprintln!("global shortcut for {label} unavailable: {e} — combo already in use by another app or a running NoteSticker instance (hidden in tray / previous dev run / autostart); continuing without it (non-fatal, other shortcut unaffected)");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shortcuts_are_distinct() {
        assert_ne!(toggle_shortcut(), new_note_shortcut());
        assert_eq!(toggle_shortcut().key, Code::KeyN);
        assert_eq!(new_note_shortcut().key, Code::KeyM);
    }

    #[test]
    fn modifiers_match_platform_convention() {
        // HotKey::new normalizes META to SUPER, so the stored mods on
        // macOS contain SUPER (the Command key), not META.
        #[cfg(target_os = "macos")]
        assert!(toggle_shortcut().mods.contains(Modifiers::SUPER));
        #[cfg(not(target_os = "macos"))]
        assert!(toggle_shortcut().mods.contains(Modifiers::CONTROL));
        assert!(toggle_shortcut().mods.contains(Modifiers::ALT));
    }
}
