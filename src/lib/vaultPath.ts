/**
 * Short display form for the vault directory shown in Settings: only the
 * current directory and its parent (e.g. `Documents\NoteSticker` for a
 * vault at `C:\Users\user\Documents\NoteSticker`).
 *
 * This is display-only — the full resolved vault path remains stored
 * backend-side and in the element's `title` tooltip.
 *
 * Rules:
 * - Split on both `/` and `\`, ignoring empty segments (so trailing
 *   separators are dropped: `...\NoteSticker\` -> `Documents\NoteSticker`).
 * - Return the last (up to) two segments joined by `\` when the input
 *   contains a backslash, otherwise `/`. Segment text is unchanged:
 *   no case folding, no `~` substitution, no ellipsis prefix.
 * - Root-only inputs return the root itself (`C:\`, `/`).
 * - Empty or whitespace-only input returns `""` (defensive; the backend
 *   always returns a resolved path).
 */
export function formatVaultDisplayPath(path: string): string {
  const trimmed = path.trim();
  if (!trimmed) return "";

  const separator = trimmed.includes("\\") ? "\\" : "/";
  const segments = trimmed
    .split(/[\\/]/)
    .filter((segment) => segment.length > 0);

  // Separator-only input (`\`, `/`) is a root itself.
  if (segments.length === 0) return separator;

  // Drive root (`C:\`, `C:/`): a single `X:` segment followed by a
  // separator in the input. `C:` on its own is left unchanged below.
  if (segments.length === 1 && /^[A-Za-z]:$/.test(segments[0]) && /[\\/]$/.test(trimmed)) {
    return `${segments[0]}${separator}`;
  }

  return segments.slice(-2).join(separator);
}

/**
 * Validate and normalize a user-entered folder name for a new vault.
 *
 * Mirrors the backend `create_vault` rules exactly: trim surrounding
 * whitespace, then reject
 * - empty names,
 * - `.` and `..`,
 * - path separators (`/`, `\`),
 * - NUL and other control characters,
 * - Windows-reserved characters `< > : " | ? *`,
 * - names ending with a dot,
 * - names longer than 100 characters.
 *
 * Returns the trimmed folder name, or null when invalid.
 */
export function normalizeVaultFolderName(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (trimmed === "." || trimmed === "..") return null;
  if (trimmed.endsWith(".")) return null;
  if (/[\/\\<>:"|?*\u0000-\u001f\u007f-\u009f]/.test(trimmed)) return null;
  if (Array.from(trimmed).length > 100) return null;
  return trimmed;
}
