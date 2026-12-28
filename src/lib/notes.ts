export type NoteEntryKind = "note" | "pdf" | "file" | "directory";

export interface NoteSummary {
  filename: string;
  /** Forward-slash vault-relative path; unique identity for every entry. */
  relativePath: string;
  kind: NoteEntryKind;
  /** Lowercase extension without a dot; "" for directories/extensionless files. */
  extension: string;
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

export const EDITOR_FONT_SIZE_MIN = 10;
export const EDITOR_FONT_SIZE_MAX = 20;
export const DEFAULT_EDITOR_FONT_SIZE = 15;

/** Mirror of the backend clamp for `editor_font_size`; the backend is the
 *  authority on persist, this only sanitizes hand-edited/absent values. */
export function normalizeEditorFontSize(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return DEFAULT_EDITOR_FONT_SIZE;
  }
  return Math.min(
    EDITOR_FONT_SIZE_MAX,
    Math.max(EDITOR_FONT_SIZE_MIN, Math.round(value)),
  );
}

export interface ResolvedSettings {
  vaultPath: string;
  autostart: boolean;
  alwaysOnTop: boolean;
  sidebarWidth: number | null;
  sidebarCollapsed: boolean;
  accentTheme: string;
  editorFontSize: number;
}

/** Pinned first, then most recently modified first. Stable for equal keys. */
export function sortNotes(notes: NoteSummary[]): NoteSummary[] {
  return [...notes].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return (b.modified ?? 0) - (a.modified ?? 0);
  });
}

/** Case-insensitive substring match across title, snippet, filename,
 *  vault-relative path, and extension. */
export function filterNotes(notes: NoteSummary[], query: string): NoteSummary[] {
  const q = query.trim().toLowerCase();
  if (!q) return notes;
  return notes.filter(
    (n) =>
      n.title.toLowerCase().includes(q) ||
      n.snippet.toLowerCase().includes(q) ||
      n.filename.toLowerCase().includes(q) ||
      (n.relativePath ?? "").toLowerCase().includes(q) ||
      (n.extension ?? "").toLowerCase().includes(q),
  );
}

/**
 * Collapsed-rail labels, index-aligned with the input order: per-prefix
 * counters incremented in rendered order (e.g. [md, pdf, csv, pdf, dir]
 * -> [MD1, PDF1, CSV1, PDF2, DIR1]). Prefix is DIR for directories, the
 * sanitized uppercase note extension for notes (MD for .md, TXT for
 * .txt; MD when the extension is missing), PDF for PDFs, otherwise the
 * sanitized uppercase extension ([A-Z0-9] only) or FILE when there is
 * none.
 */
export function collapsedEntryLabels(entries: NoteSummary[]): string[] {
  const counters = new Map<string, number>();
  return entries.map((entry) => {
    const sanitized = (entry.extension ?? "")
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, "");
    let prefix: string;
    if (entry.kind === "directory") {
      prefix = "DIR";
    } else if (entry.kind === "note") {
      prefix = sanitized || "MD";
    } else if (entry.kind === "pdf") {
      prefix = "PDF";
    } else {
      prefix = sanitized || "FILE";
    }
    const next = (counters.get(prefix) ?? 0) + 1;
    counters.set(prefix, next);
    return `${prefix}${next}`;
  });
}

/**
 * Turn a user-typed name (with or without the selected extension) into a
 * safe filename: strips directory components and characters illegal on
 * Windows/macOS, then appends the chosen extension (default `.md`).
 * Returns null when nothing usable remains.
 */
export function toSafeFilename(input: string, extension = "md"): string | null {
  const rawExtension = extension.trim().replace(/^\.+/, "").toLowerCase();
  const ext = /^[a-z0-9]+$/.test(rawExtension) ? rawExtension : "md";
  let base = input
    .split(/[\\/]/)
    .pop()
    ?.replace(/[<>:"/\\|?*]/g, "-")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\.+$/, "")
    .trim();
  if (!base) return null;
  const suffix = `.${ext}`;
  if (base.toLowerCase().endsWith(suffix)) {
    base = base.slice(0, base.length - suffix.length);
  }
  base = base.replace(/\.+$/, "").trim();
  if (!base || base === "." || base === "..") return null;
  return `${base.slice(0, 100)}.${ext}`;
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
