/** One supported vault file type returned by the `supported_file_types` command. */
export interface FileTypeOption {
  /** Lowercase extension without a leading dot (e.g. "md", "txt"). */
  extension: string;
  /** Human-readable type name (e.g. "Markdown", "Plain text"). */
  label: string;
}

const VALID_EXTENSION = /^[a-z0-9]+$/;
const MAX_STEM_LENGTH = 100;

/** Normalize a raw extension ("MD", ".txt") to a bare lowercase extension. */
export function normalizeFileTypeExtension(extension: string): string {
  return extension.trim().replace(/^\.+/, "").toLowerCase();
}

/** Format one option for the modal `<select>`: `Markdown (.md)`. */
export function formatFileTypeLabel(option: FileTypeOption): string {
  const extension = normalizeFileTypeExtension(option.extension);
  const label = option.label.trim() || extension.toUpperCase() || "File";
  return extension ? `${label} (.${extension})` : label;
}

/**
 * Validate and normalize the value returned by `supported_file_types`.
 * Malformed entries and duplicate extensions are dropped; order is kept.
 */
export function parseFileTypeOptions(value: unknown): FileTypeOption[] {
  if (!Array.isArray(value)) return [];
  const options: FileTypeOption[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as { extension?: unknown; label?: unknown };
    if (typeof record.extension !== "string") continue;
    const extension = normalizeFileTypeExtension(record.extension);
    if (!VALID_EXTENSION.test(extension) || seen.has(extension)) continue;
    const label =
      typeof record.label === "string" && record.label.trim()
        ? record.label.trim()
        : extension.toUpperCase();
    seen.add(extension);
    options.push({ extension, label });
  }
  return options;
}

/**
 * Build a safe filename for the New file modal from the typed name and the
 * selected extension:
 * - strip directory components and replace illegal Windows/macOS characters
 *   with `-`, remove control characters, collapse whitespace, trim;
 * - trim trailing dots; reject empty / `.` / `..` stems;
 * - strip one trailing known supported extension (the selected one or any
 *   option from the fetched list, case-insensitive) so `notes.md` + txt
 *   becomes `notes.txt` rather than `notes.md.txt`;
 * - truncate the stem to 100 characters, then append `.` + lowercase
 *   extension.
 * Returns null when no usable stem remains.
 */
export function buildNewFileName(
  input: string,
  selectedExtension: string,
  supportedOptions: readonly FileTypeOption[] = [],
): string | null {
  const extension = normalizeFileTypeExtension(selectedExtension);
  if (!VALID_EXTENSION.test(extension)) return null;

  const knownExtensions = new Set<string>([extension]);
  for (const option of supportedOptions) {
    const candidate = normalizeFileTypeExtension(option.extension);
    if (VALID_EXTENSION.test(candidate)) knownExtensions.add(candidate);
  }
  const knownSuffixes = [...knownExtensions]
    .map((ext) => `.${ext}`)
    .sort((a, b) => b.length - a.length);

  let stem = input.split(/[\\/]/).pop() ?? "";
  stem = stem
    .replace(/[<>:"/\\|?*]/g, "-")
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\.+$/, "")
    .trim();

  const lowerStem = stem.toLowerCase();
  const matchedSuffix = knownSuffixes.find((suffix) => lowerStem.endsWith(suffix));
  if (matchedSuffix) {
    stem = stem.slice(0, stem.length - matchedSuffix.length);
  }
  stem = stem.replace(/\.+$/, "").trim();

  if (!stem || stem === "." || stem === "..") return null;
  const truncated = stem
    .slice(0, MAX_STEM_LENGTH)
    .replace(/\.+$/, "")
    .trim();
  if (!truncated || truncated === "." || truncated === "..") return null;
  return `${truncated}.${extension}`;
}
