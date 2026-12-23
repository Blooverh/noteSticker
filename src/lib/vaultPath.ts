/**
 * Short display form for the vault directory shown in Settings: only the
 * current directory and its parent (e.g. `Documents\NoteSticker` for a
 * vault at `C:\Users\diogo\Documents\NoteSticker`).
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
