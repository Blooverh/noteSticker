// Pure formatting/state helpers for the in-app updater UI (Settings panel,
// Advanced Options modal, and the lower-right startup update notification).
// No Tauri imports here so Vitest can cover this module without a DOM or a
// Tauri webview; src/main.ts owns all plugin calls.

/**
 * Human-readable download progress for the update status line.
 *
 * When the total size is known (and positive) this reports an integer
 * percentage clamped to 0-100, e.g. "Downloading… 42%". When the total
 * is unknown, zero, or missing it falls back to a plain "Downloading…".
 */
export function downloadProgressText(
  downloadedBytes: number,
  totalBytes: number | null | undefined,
): string {
  if (totalBytes == null || !Number.isFinite(totalBytes) || totalBytes <= 0) {
    return "Downloading…";
  }
  const rawPercent = (downloadedBytes / totalBytes) * 100;
  const percent = Number.isFinite(rawPercent)
    ? Math.min(100, Math.max(0, Math.floor(rawPercent)))
    : 0;
  return `Downloading… ${percent}%`;
}

function normalizeVersion(version: string | null | undefined): string | null {
  if (version == null) return null;
  const trimmed = version.trim();
  return trimmed ? trimmed : null;
}

/** "You're up to date." plus the current version when one is known. */
export function formatUpToDateText(
  currentVersion: string | null | undefined,
): string {
  const version = normalizeVersion(currentVersion);
  return version ? `You're up to date. (version ${version})` : "You're up to date.";
}

/** Message announcing an available update, with the current version if known. */
export function formatUpdateAvailableText(info: {
  version: string;
  currentVersion?: string | null;
}): string {
  const version = normalizeVersion(info.version);
  const currentVersion = normalizeVersion(info.currentVersion);
  const label = version ? `Update available: ${version}` : "Update available";
  return currentVersion ? `${label} (current: ${currentVersion})` : label;
}

/**
 * Body copy for the lower-right update notification. Names the available
 * version (and the current one when known), degrading gracefully when
 * either version string is missing or blank.
 */
export function formatUpdateNotificationMessage(info: {
  version?: string | null;
  currentVersion?: string | null;
}): string {
  const version = normalizeVersion(info.version);
  const currentVersion = normalizeVersion(info.currentVersion);
  if (version && currentVersion) {
    return `Version ${version} is available to download. You're on version ${currentVersion}.`;
  }
  if (version) {
    return `Version ${version} is available to download.`;
  }
  if (currentVersion) {
    return `A new version is available to download. You're on version ${currentVersion}.`;
  }
  return "A new version is available to download.";
}

export interface UpdateNotificationState {
  /** True while an updater `Update` is held for later install. */
  hasPendingUpdate: boolean;
  /** True only once the silent startup check has discovered an update. */
  announcedByStartup: boolean;
  /** True once the user dismissed it for this session ("Later"/close/Esc). */
  dismissed: boolean;
}

/**
 * Whether the lower-right update notification should be visible.
 * Deliberately only true for an update announced by the startup check
 * (manual checks keep using the Settings/Advanced Options controls),
 * while an update is still pending, and before the user dismisses it.
 */
export function shouldShowUpdateNotification(
  state: UpdateNotificationState,
): boolean {
  return state.hasPendingUpdate && state.announcedByStartup && !state.dismissed;
}
