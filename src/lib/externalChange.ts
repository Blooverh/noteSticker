export type ExternalChangeAction = "own-echo" | "reload" | "conflict";

export interface ExternalChangeInput {
  /** Content just read from disk for the open note. */
  diskContent: string;
  /** Current editor content at decision time (after the read). */
  editorContent: string;
  /** Last content we loaded or wrote, at decision time. */
  savedContent: string;
  /**
   * Whether the editor was dirty before the disk read started. Consulted
   * only for genuine external edits (see below).
   */
  wasDirty: boolean;
}

/**
 * Discriminate a `vault-changed` read for the currently open note.
 *
 * - "own-echo": disk is content we already know about — either it equals
 *   the current editor content, or it equals `savedContent` (the last
 *   content we loaded or wrote). The second case is the common autosave
 *   race: our write of A lands, the user keeps typing B, and only then
 *   does the watcher's event for that write arrive with disk === A while
 *   the editor has already moved on to B. That is our own write echoing
 *   back, not an external edit, however dirty the editor now is; the
 *   pending autosave for B must be left alone to run.
 * - "reload": a genuine external edit (disk differs from both
 *   `savedContent` and the editor) arrived while the editor was clean —
 *   clean before the read (`wasDirty`) and still clean at decision time —
 *   so disk can be loaded straight into the editor.
 * - "conflict": a genuine external edit collided with typing. The
 *   `wasDirty` snapshot is what keeps an external edit that arrived
 *   while an autosave was in flight on this path: that autosave can
 *   complete during the read, updating `savedContent` and flipping
 *   `isDirty()` to false, but the editor was dirty when the read began,
 *   so silently reloading would clobber the user's note. The caller
 *   shows the conflict banner instead, and its click-time re-read
 *   resolves against whatever is actually on disk by then.
 */
export function classifyExternalChange(
  input: ExternalChangeInput,
): ExternalChangeAction {
  const { diskContent, editorContent, savedContent, wasDirty } = input;
  if (diskContent === editorContent || diskContent === savedContent) {
    return "own-echo";
  }
  const isDirty = editorContent !== savedContent;
  if (!isDirty && !wasDirty) return "reload";
  return "conflict";
}
