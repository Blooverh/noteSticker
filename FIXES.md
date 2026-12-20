# Fixes to make / to revisit

This file tracks known app fixes/issues to revisit. Add entries when
discovered, remove/update when fixed.

## Open

### Ctrl+Alt+M global shortcut blocked by an unidentified external app (Windows)

- Status: Unresolved — diagnosed as external, holder not yet identified. (Date context: 2026-12-20.)
- Symptoms: At every dev startup the log shows `NoteSticker instance
  starting: exe=…\src-tauri\target\debug\notesticker.exe pid=<pid>` then
  `global shortcut for new note (Ctrl+Alt+M) unavailable: HotKey already
  registered: HotKey { mods: Modifiers(ALT | CONTROL), key: KeyM, id: 589855 }
  — this instance does not hold it, so another process owns the combo…`.
  Ctrl+Alt+N (toggle) registers and works; pressing Ctrl+Alt+M creates no
  note and visibly does nothing elsewhere.
- Evidence: Task Manager shows only the one dev NoteSticker process (the
  logged PID), release app not opened; same-identifier second instances
  cannot coexist (single-instance mutex). Windows provides no API for an
  app to identify the RegisterHotKey holder's process.
- Eliminated by user end-one-by-one testing (no change): Discord, NVIDIA
  App Overlay front-end, Steam front-end, MSI Center (DCv2). Caveat: helper
  components of those stacks may have survived (e.g. nvsphelper64,
  MSI.TerminalServer).
- Snapshot findings: no AutoHotkey/PowerToys/ShareX/OBS/Voicemeeter/G HUB/
  Razer/iCUE/SteelSeries/TeamSpeak present; MSI Afterburner and Gigabyte
  task components initially seen not running, but a later deep snapshot
  found Gigabyte components RUNNING in the user session (RGBFusion,
  GraphicsCardEngine, RPMDaemon, ApCent — paths unreadable, attribution
  inferred), plus MSI.TerminalServer and nvsphelper64.
- Impact: New-note global shortcut unavailable on this machine (non-fatal;
  app otherwise works). Warning text (PR #22) and startup exe/PID log
  (duplicate-tray fix) already help diagnose.
- Next steps to revisit: (1) End-test round 2: Gigabyte quartet (RGBFusion
  + GraphicsCardEngine + RPMDaemon + ApCent) together, then
  MSI.TerminalServer + DCv2 together, then nvsphelper64 + NVIDIA Overlay
  processes — relaunch dev after each and check the warning; (2) if none
  clears, clean-boot bisect (disable non-Microsoft services/startup,
  reboot) to split third-party vs Windows component/driver; (3) if holder
  is a Windows component or cannot be freed, product decision needed:
  change the new-note combo or make shortcuts configurable in Settings
  (do not change silently).
- Revisit when: holder identified/freed, clean-boot result known, or combo
  strategy decided.
