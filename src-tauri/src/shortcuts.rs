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

/// Human-readable combo for log messages, e.g. `Ctrl+Alt+M` on Windows
/// and `Cmd+Opt+M` on macOS. Falls back to the raw `HotKey` debug form
/// for any shortcut that is not one of the built-ins.
pub fn combo_label(shortcut: &Shortcut) -> String {
    #[cfg(target_os = "macos")]
    const MOD_LABEL: &str = "Cmd+Opt";
    #[cfg(not(target_os = "macos"))]
    const MOD_LABEL: &str = "Ctrl+Alt";
    if shortcut == &toggle_shortcut() {
        format!("{MOD_LABEL}+N")
    } else if shortcut == &new_note_shortcut() {
        format!("{MOD_LABEL}+M")
    } else {
        format!("{shortcut:?}")
    }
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
///
/// Registration is guarded by `is_registered`, which only reflects
/// shortcuts held by *this* instance (per the plugin docs, a combo held
/// by another app still reports `false`). A failure past that guard is
/// therefore an OS-level conflict (`RegisterHotKey` reporting
/// `ERROR_HOTKEY_ALREADY_REGISTERED` on Windows): some other process —
/// a stray still-running NoteSticker (a previous dev run, the autostart
/// release build whose window was closed to the tray instead of quit
/// via the tray menu, or an older build predating this identifier /
/// single-instance setup, which this instance cannot govern) or an
/// unrelated app — owns the combo.
/// The warning says so explicitly so the user can find and free it,
/// instead of blaming this instance. Each shortcut is attempted
/// independently, so one failure never affects the other.
pub fn register_all(app: &AppHandle) {
    let manager = app.global_shortcut();
    for (label, shortcut) in [
        ("toggle window", toggle_shortcut()),
        ("new note", new_note_shortcut()),
    ] {
        let combo = combo_label(&shortcut);
        if manager.is_registered(shortcut) {
            eprintln!(
                "global shortcut for {label} ({combo}) already registered by this \
                 instance; skipping duplicate registration (non-fatal)"
            );
            continue;
        }
        if let Err(e) = manager.register(shortcut) {
            #[cfg(target_os = "macos")]
            const STRAY_HINT: &str = "check Activity Monitor for stray NoteSticker \
                copies (previous dev run, autostart, or an older build this \
                instance cannot govern); end them";
            #[cfg(target_os = "windows")]
            const STRAY_HINT: &str = "check Task Manager > Details for stray \
                notesticker.exe / NoteSticker.exe copies (previous dev run, \
                autostart, or an older build this instance cannot govern — a \
                logo tray icon with no menu beside the working menu icon \
                points to such a copy); end them";
            #[cfg(not(any(target_os = "windows", target_os = "macos")))]
            const STRAY_HINT: &str = "check for stray NoteSticker processes \
                (previous dev run, autostart, or an older build this instance \
                cannot govern); end them";
            eprintln!(
                "global shortcut for {label} ({combo}) unavailable: {e} — this \
                 instance does not hold it, so another process owns the combo: a \
                 still-running NoteSticker (closing the window only hides it to \
                 the tray — use tray Quit, and {STRAY_HINT}) or another app using \
                 {combo}; end stray copies or free the combo in that app, then \
                 restart NoteSticker; continuing without it (non-fatal, other \
                 shortcut registered independently and unaffected)"
            );
        }
    }
}

/// Best-effort release of every shortcut this instance holds. Called on
/// the tray Quit path so a quitting instance deterministically frees its
/// combos instead of relying solely on process teardown (which would
/// release them anyway). Never fatal: `app.exit` proceeds regardless.
pub fn unregister_all(app: &AppHandle) {
    let manager = app.global_shortcut();
    if let Err(e) = manager.unregister_all() {
        eprintln!(
            "global shortcut unregister on quit failed (process exit will \
             release them anyway): {e}"
        );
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
    fn combo_labels_match_platform_convention() {
        #[cfg(target_os = "macos")]
        assert_eq!(combo_label(&toggle_shortcut()), "Cmd+Opt+N");
        #[cfg(target_os = "macos")]
        assert_eq!(combo_label(&new_note_shortcut()), "Cmd+Opt+M");
        #[cfg(not(target_os = "macos"))]
        assert_eq!(combo_label(&toggle_shortcut()), "Ctrl+Alt+N");
        #[cfg(not(target_os = "macos"))]
        assert_eq!(combo_label(&new_note_shortcut()), "Ctrl+Alt+M");
    }

    #[test]
    fn combo_label_falls_back_to_debug_for_unknown_shortcut() {
        let other = Shortcut::new(Some(MODS), Code::KeyW);
        let label = combo_label(&other);
        assert!(label.contains("KeyW"), "unexpected label: {label}");
        assert_ne!(label, combo_label(&toggle_shortcut()));
        assert_ne!(label, combo_label(&new_note_shortcut()));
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
