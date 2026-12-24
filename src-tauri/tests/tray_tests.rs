//! Integration tests for the tray service, exercised black-box through
//! the public library API (`notesticker_lib::tray`).

use std::path::Path;

use notesticker_lib::tray::{instance_label, TRAY_ID};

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
