//! Integration tests for the global shortcuts service, exercised
//! black-box through the public library API
//! (`notesticker_lib::shortcuts`).

use notesticker_lib::shortcuts::{combo_label, new_note_shortcut, toggle_shortcut};
use tauri_plugin_global_shortcut::{Code, Modifiers, Shortcut};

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
    let other = Shortcut::new(Some(toggle_shortcut().mods), Code::KeyW);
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
