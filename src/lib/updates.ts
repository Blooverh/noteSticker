// Pure formatting helpers for the in-app updater UI (Settings panel).
// No Tauri imports here so Vitest can cover this module without a DOM
// or a Tauri webview; src/main.ts owns all plugin calls.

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
