/**
 * Pure line logic for the editor's Ctrl/Cmd+L command (see the thin
 * CodeMirror keymap in `src/main.ts`). Kept DOM-free so Vitest can cover
 * the checkbox rule without an editor.
 *
 * A line is a toggleable GFM task-list item when, anchored at line start:
 *
 *   optional indentation (` ` / `\t`),
 *   a list marker (`-`, `*`, `+`, or ordered `\d+[.)]`),
 *   one or more spaces/tabs,
 *   `[ ]`, `[x]`, or `[X]`,
 *   followed by a space/tab or end-of-line.
 *
 * Anything else — a plain bullet, a mid-line `[ ]`, a bare `[ ]` with no
 * list marker, `- []`, `- [o]`, or `- [ ]foo` (no whitespace/EOL after
 * `]`) — is not a checkbox line and falls back to select-line.
 */
export interface TaskCheckbox {
  /**
   * Offset of the inner checkbox character within the line text (the
   * character between `[` and `]`). The CodeMirror command dispatches a
   * one-character change at `line.from + innerOffset`.
   */
  innerOffset: number;
  /** True for `[x]` / `[X]`, false for `[ ]`. */
  checked: boolean;
  /** Character that replaces the inner character on toggle: `" "` -> `"x"`, `"x"`/`"X"` -> `" "`. */
  toggledChar: " " | "x";
}

// The match ends at `]`, so the inner character is a fixed offset from
// the end of the match regardless of indentation/marker width.
const TASK_CHECKBOX_RE =
  /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+\[([ xX])\](?=[ \t]|$)/;

/**
 * Detect a GFM task-list checkbox at the start of `lineText` (a single
 * line, without its newline). Returns the inner-character offset and
 * checked state, or `null` when the line is not a checkbox line.
 */
export function detectCheckbox(lineText: string): TaskCheckbox | null {
  const match = TASK_CHECKBOX_RE.exec(lineText);
  if (!match) return null;
  const checked = match[1] === "x" || match[1] === "X";
  return {
    innerOffset: match[0].length - 2,
    checked,
    toggledChar: checked ? " " : "x",
  };
}

/**
 * Return `lineText` with its task checkbox toggled (only the single
 * inner character changes; indentation, marker, spacing, and item text
 * are preserved byte-for-byte), or `null` when the line is not a
 * checkbox line.
 */
export function toggleCheckboxLine(lineText: string): string | null {
  const checkbox = detectCheckbox(lineText);
  if (!checkbox) return null;
  return (
    lineText.slice(0, checkbox.innerOffset) +
    checkbox.toggledChar +
    lineText.slice(checkbox.innerOffset + 1)
  );
}

/**
 * A task-list checkbox found while scanning a whole Markdown document
 * (for mapping a rendered preview checkbox back to the source). Kept
 * separate from `TaskCheckbox` above: its offset is absolute in the
 * document rather than relative to a line, and `detectCheckbox` (the
 * editor keymap rule) is intentionally unchanged.
 */
export interface FoundTaskCheckbox {
  /**
   * Absolute offset of the inner checkbox character within the whole
   * document (the character between `[` and `]`), suitable for a
   * one-character dispatch into the editor document.
   */
  offset: number;
  /** True for `[x]` / `[X]`, false for `[ ]`. */
  checked: boolean;
  /** Character that replaces the inner character on toggle: `" "` -> `"x"`, `"x"`/`"X"` -> `" "`. */
  toggledChar: " " | "x";
}

// `TASK_CHECKBOX_RE` plus optional blockquote prefixes (`>`, `>>`,
// `> >`, with optional spaces), since marked renders blockquoted task
// lists as checkboxes too. Everything else (indentation, `-`/`*`/`+`
// or ordered `\d+[.)]` markers, `[ ]`/`[x]`/`[X]` followed by
// space/tab/EOL) is the same rule `detectCheckbox` covers.
const SOURCE_TASK_CHECKBOX_RE =
  /^(?:[ \t]*>[ \t]?)*[ \t]*(?:[-*+]|\d+[.)])[ \t]+\[([ xX])\](?=[ \t]|$)/;

const BLOCKQUOTE_PREFIX_RE = /^[ \t]{0,3}>[ \t]?/;
const FENCE_RE = /^[ \t]*(`{3,}|~{3,})(.*)$/;

interface FenceLine {
  marker: "`" | "~";
  length: number;
  /** Text after the fence run (the info string on an opening fence). */
  rest: string;
}

/**
 * If `lineText` is a fenced-code-block delimiter line (``` or ~~~,
 * optionally blockquote-prefixed), return its fence run. Indentation
 * before the run is tolerated at any width so fences nested inside
 * list items are recognised too.
 */
function fenceAt(lineText: string): FenceLine | null {
  let rest = lineText;
  let prefix = BLOCKQUOTE_PREFIX_RE.exec(rest);
  while (prefix) {
    rest = rest.slice(prefix[0].length);
    prefix = BLOCKQUOTE_PREFIX_RE.exec(rest);
  }
  const match = FENCE_RE.exec(rest);
  if (!match) return null;
  const run = match[1];
  return {
    marker: run.startsWith("~") ? "~" : "`",
    length: run.length,
    rest: match[2],
  };
}

/**
 * Enumerate every GFM task-list checkbox in `markdown`, in source
 * order, with absolute inner-character offsets. Covers everything
 * `detectCheckbox` covers, plus blockquote-prefixed task lines.
 * Lines inside fenced code blocks (``` / ~~~ fences, including
 * blockquoted fences) are skipped, so example tasks in code are not
 * counted. This is a pure line scan — it does not fully parse
 * Markdown — so callers must still validate any single mapping
 * before acting on it (see the preview click handler in main.ts).
 */
export function findTaskCheckboxes(markdown: string): FoundTaskCheckbox[] {
  const found: FoundTaskCheckbox[] = [];
  let fence: { marker: "`" | "~"; length: number } | null = null;
  let lineStart = 0;
  while (lineStart <= markdown.length) {
    let lineEnd = lineStart;
    while (
      lineEnd < markdown.length &&
      markdown[lineEnd] !== "\n" &&
      markdown[lineEnd] !== "\r"
    ) {
      lineEnd++;
    }
    const lineText = markdown.slice(lineStart, lineEnd);
    const fenceLine = fenceAt(lineText);

    if (fence) {
      // Inside a fence: only a closing fence (same character, at
      // least as long, nothing after it but whitespace) ends it.
      if (
        fenceLine &&
        fenceLine.marker === fence.marker &&
        fenceLine.length >= fence.length &&
        /^[ \t]*$/.test(fenceLine.rest)
      ) {
        fence = null;
      }
    } else if (
      fenceLine &&
      // A backtick fence's info string may not contain backticks;
      // such a line is ordinary text, not a fence.
      !(fenceLine.marker === "`" && fenceLine.rest.includes("`"))
    ) {
      fence = { marker: fenceLine.marker, length: fenceLine.length };
    } else {
      const match = SOURCE_TASK_CHECKBOX_RE.exec(lineText);
      if (match) {
        const checked = match[1] === "x" || match[1] === "X";
        found.push({
          offset: lineStart + match[0].length - 2,
          checked,
          toggledChar: checked ? " " : "x",
        });
      }
    }

    if (lineEnd >= markdown.length) break;
    // Skip the line terminator (`\n`, `\r`, or `\r\n`).
    lineStart =
      lineEnd +
      (markdown[lineEnd] === "\r" && markdown[lineEnd + 1] === "\n" ? 2 : 1);
  }
  return found;
}
