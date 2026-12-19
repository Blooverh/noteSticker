export interface NoteSummary {
  filename: string;
  title: string;
  snippet: string;
  /** Unix seconds, or null if unavailable. */
  modified: number | null;
  pinned: boolean;
}

export const ACCENT_THEMES = ["yellow", "blue", "green", "purple", "rose", "teal"] as const;

export type AccentTheme = (typeof ACCENT_THEMES)[number];

/** Map any incoming value onto a known accent theme; unknown/missing → "yellow". */
export function normalizeAccentTheme(value: unknown): AccentTheme {
  return typeof value === "string" && (ACCENT_THEMES as readonly string[]).includes(value)
    ? (value as AccentTheme)
    : "yellow";
}

export interface ResolvedSettings {
  vaultPath: string;
  autostart: boolean;
  sidebarWidth: number | null;
  accentTheme: string;
}

/** Display title: first heading, else first non-empty line, else filename stem. */
export function deriveTitle(content: string, filename: string): string {
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const heading = line.replace(/^#{1,6}\s+/, "");
    return truncate(heading, 80);
  }
  return filename.replace(/\.md$/i, "") || "Untitled";
}

export function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Pinned first, then most recently modified first. Stable for equal keys. */
export function sortNotes(notes: NoteSummary[]): NoteSummary[] {
  return [...notes].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return (b.modified ?? 0) - (a.modified ?? 0);
  });
}

/** Case-insensitive substring match across title, snippet, and filename. */
export function filterNotes(notes: NoteSummary[], query: string): NoteSummary[] {
  const q = query.trim().toLowerCase();
  if (!q) return notes;
  return notes.filter(
    (n) =>
      n.title.toLowerCase().includes(q) ||
      n.snippet.toLowerCase().includes(q) ||
      n.filename.toLowerCase().includes(q),
  );
}

/**
 * Turn a user-typed name (with or without `.md`) into a safe filename:
 * strips directory components and characters illegal on Windows/macOS.
 * Returns null when nothing usable remains.
 */
export function toSafeFilename(input: string): string | null {
  const base = input
    .split(/[\\/]/)
    .pop()
    ?.replace(/\.md$/i, "")
    .replace(/[<>:"/\\|?*]/g, "-")
    .replace(/[\u0000-\u001f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\.+$/, "")
    .trim();
  if (!base || base === "." || base === "..") return null;
  return `${base.slice(0, 100)}.md`;
}

export function wordCount(content: string): number {
  const trimmed = content.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

export interface Debounced<A extends unknown[]> {
  (...args: A): void;
  cancel(): void;
}

/** Trailing-edge debounce. `flush` semantics are handled by callers via cancel. */
export function debounce<A extends unknown[]>(
  fn: (...args: A) => void,
  ms: number,
): Debounced<A> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const debounced = ((...args: A) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      fn(...args);
    }, ms);
  }) as Debounced<A>;
  debounced.cancel = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
  };
  return debounced;
}

export function formatModified(modified: number | null): string {
  if (modified === null) return "";
  const date = new Date(modified * 1000);
  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}
