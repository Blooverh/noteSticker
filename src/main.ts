import { EditorView, basicSetup } from "codemirror";
import { EditorState } from "@codemirror/state";
import { markdown } from "@codemirror/lang-markdown";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ask, open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";

import {
  debounce,
  deriveTitle,
  filterNotes,
  formatModified,
  sortNotes,
  toSafeFilename,
  wordCount,
  type NoteSummary,
  type ResolvedSettings,
} from "./lib/notes";
import { renderPreview } from "./lib/preview";
import "./style.css";

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element #${id}`);
  return node as T;
}

const searchEl = el<HTMLInputElement>("search");
const noteListEl = el<HTMLElement>("note-list");
const notePaneEl = el<HTMLElement>("note-pane");
const filenameInput = el<HTMLInputElement>("filename-input");
const saveStatusEl = el<HTMLElement>("save-status");
const previewEl = el<HTMLElement>("preview");
const editorEl = el<HTMLElement>("editor");
const conflictBanner = el<HTMLElement>("conflict-banner");
const wordCountEl = el<HTMLElement>("word-count");
const vaultPathEl = el<HTMLElement>("vault-path");
const autostartToggle = el<HTMLInputElement>("autostart-toggle");
const pinNoteBtn = el<HTMLButtonElement>("pin-note");
const previewToggleBtn = el<HTMLButtonElement>("preview-toggle");
const alwaysOnTopBtn = el<HTMLButtonElement>("always-on-top");
const sidebarResizer = el<HTMLElement>("sidebar-resizer");

let notes: NoteSummary[] = [];
let currentFilename: string | null = null;
let savedContent = "";
let previewMode = false;
let alwaysOnTop = false;
let conflictDiskContent: string | null = null;

// Sidebar width bounds mirror the backend clamp in `set_sidebar_width`.
const SIDEBAR_MIN_WIDTH = 180;
const SIDEBAR_MAX_WIDTH = 520;
let sidebarWidth = 262;

function setSidebarWidth(width: number): void {
  sidebarWidth = Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, Math.round(width)));
  document.documentElement.style.setProperty("--sidebar-width", `${sidebarWidth}px`);
  sidebarResizer.setAttribute("aria-valuenow", String(sidebarWidth));
}

const scheduleSidebarWidthSave = debounce(() => {
  void invoke("set_sidebar_width", { width: sidebarWidth }).catch((err) =>
    console.error("set_sidebar_width failed", err),
  );
}, 400);

const editorView = new EditorView({
  parent: editorEl,
  state: EditorState.create({
    doc: "",
    extensions: [
      basicSetup,
      markdown(),
      EditorView.lineWrapping,
      EditorView.updateListener.of((update) => {
        if (update.docChanged) {
          updateWordCount();
          updateDirtyUi();
          scheduleAutosave();
        }
      }),
    ],
  }),
});

const editorContent = () => editorView.state.doc.toString();
const isDirty = () => editorContent() !== savedContent;

function setEditorContent(text: string) {
  editorView.dispatch({
    changes: { from: 0, to: editorView.state.doc.length, insert: text },
  });
}

function setStatus(text: string) {
  saveStatusEl.textContent = text;
}

function updateWordCount() {
  wordCountEl.textContent = `${wordCount(editorContent())} words`;
}

function updateDirtyUi() {
  if (!currentFilename) return;
  setStatus(isDirty() ? "Unsaved changes" : "Saved");
}

const scheduleAutosave = debounce(() => void flushSave(), 400);

async function flushSave(): Promise<boolean> {
  if (!currentFilename || !isDirty()) return true;
  scheduleAutosave.cancel();
  const filename = currentFilename;
  const content = editorContent();
  setStatus("Saving…");
  try {
    await invoke("write_note", { filename, content });
    savedContent = content;
    setStatus("Saved");
    await refreshList({ keepSelection: true });
    return true;
  } catch (err) {
    setStatus("Save failed");
    console.error("write_note failed", err);
    return false;
  }
}

async function refreshList(opts: { keepSelection?: boolean } = {}): Promise<void> {
  try {
    const fresh = await invoke<NoteSummary[]>("list_notes");
    notes = sortNotes(fresh);
  } catch (err) {
    console.error("list_notes failed", err);
    noteListEl.textContent = "";
    const msg = document.createElement("div");
    msg.className = "list-empty";
    msg.textContent = "Could not read the vault folder.";
    noteListEl.appendChild(msg);
    return;
  }

  const hasNotes = notes.length > 0;
  notePaneEl.hidden = !hasNotes || currentFilename === null;
  renderList();

  if (!opts.keepSelection && currentFilename && !notes.some((n) => n.filename === currentFilename)) {
    currentFilename = null;
  }
  if (!opts.keepSelection) notePaneEl.hidden = !hasNotes || currentFilename === null;
}

function renderList() {
  const query = searchEl.value;
  const visible = filterNotes(notes, query);
  noteListEl.textContent = "";

  if (visible.length === 0) {
    const msg = document.createElement("div");
    msg.className = "list-empty";
    msg.textContent = notes.length === 0 ? "No notes yet." : "No notes match your search.";
    noteListEl.appendChild(msg);
    return;
  }

  for (const note of visible) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `note-item${note.filename === currentFilename ? " active" : ""}`;

    const title = document.createElement("span");
    title.className = "note-title";
    title.textContent = note.title;

    const snippet = document.createElement("span");
    snippet.className = "note-snippet";
    snippet.textContent = note.snippet;

    const meta = document.createElement("span");
    meta.className = "note-meta";
    const date = document.createElement("span");
    date.textContent = formatModified(note.modified);
    meta.appendChild(date);
    if (note.pinned) {
      const badge = document.createElement("span");
      badge.className = "pinned-badge";
      badge.textContent = "Pinned";
      meta.appendChild(badge);
    }

    btn.append(title, snippet, meta);
    btn.addEventListener("click", () => void openNote(note.filename));
    noteListEl.appendChild(btn);
  }
}

async function openNote(filename: string): Promise<void> {
  if (filename === currentFilename) return;
  if (currentFilename && isDirty()) {
    const ok = await flushSave();
    if (!ok) return;
  }
  try {
    const content = await invoke<string>("read_note", { filename });
    currentFilename = filename;
    savedContent = content;
    conflictDiskContent = null;
    conflictBanner.hidden = true;
    setEditorContent(content);
    filenameInput.value = filename.replace(/\.md$/i, "");
    notePaneEl.hidden = false;
    updatePinButton();
    updateWordCount();
    setStatus("Saved");
    renderList();
    void invoke("set_last_opened", { filename }).catch(() => undefined);
    if (!previewMode) editorView.focus();
  } catch (err) {
    console.error("read_note failed", err);
    setStatus("Could not open note");
  }
}

function updatePinButton() {
  const current = notes.find((n) => n.filename === currentFilename);
  const pinned = current?.pinned ?? false;
  pinNoteBtn.setAttribute("aria-pressed", String(pinned));
  pinNoteBtn.textContent = pinned ? "Unpin note" : "Pin note";
}

async function createNote(): Promise<void> {
  if (currentFilename && isDirty() && !(await flushSave())) return;
  try {
    const filename = await invoke<string>("create_note");
    currentFilename = null; // force openNote to run for the new file
    await refreshList();
    await openNote(filename);
    await refreshList({ keepSelection: true });
    editorView.focus();
  } catch (err) {
    console.error("create_note failed", err);
    setStatus("Could not create note");
  }
}

async function deleteCurrent(): Promise<void> {
  if (!currentFilename) return;
  const confirmed = await ask(`Delete "${currentFilename}"? This cannot be undone.`, {
    title: "Delete note",
    kind: "warning",
  });
  if (!confirmed) return;
  scheduleAutosave.cancel();
  const filename = currentFilename;
  try {
    await invoke("delete_note", { filename });
  } catch (err) {
    console.error("delete_note failed", err);
    setStatus("Delete failed");
    return;
  }
  currentFilename = null;
  savedContent = "";
  setEditorContent("");
  await refreshList();
  const next = notes[0];
  if (next) await openNote(next.filename);
  else notePaneEl.hidden = true;
}

async function renameCurrent(): Promise<void> {
  if (!currentFilename) return;
  const safe = toSafeFilename(filenameInput.value);
  if (!safe) {
    filenameInput.value = currentFilename.replace(/\.md$/i, "");
    setStatus("Invalid file name");
    return;
  }
  if (safe === currentFilename) return;
  if (isDirty()) await flushSave();
  try {
    const newFilename = await invoke<string>("rename_note", {
      oldFilename: currentFilename,
      newFilename: safe,
    });
    savedContent = editorContent();
    currentFilename = null;
    await refreshList();
    await openNote(newFilename);
  } catch (err) {
    console.error("rename_note failed", err);
    setStatus(err instanceof Error ? err.message : "Rename failed");
    filenameInput.value = currentFilename?.replace(/\.md$/i, "") ?? "";
  }
}

async function exportCurrent(): Promise<void> {
  if (!currentFilename) return;
  if (!(await flushSave())) return;
  const stem = deriveTitle(editorContent(), currentFilename).replace(/[<>:"/\\|?*]/g, "-");
  const dest = await saveDialog({
    title: "Export note as Markdown",
    defaultPath: `${stem || "note"}.md`,
    filters: [{ name: "Markdown", extensions: ["md"] }],
  });
  if (!dest) return;
  try {
    await invoke("export_note", { filename: currentFilename, destPath: dest });
    setStatus("Exported");
  } catch (err) {
    console.error("export_note failed", err);
    setStatus("Export failed");
  }
}

async function togglePreview(): Promise<void> {
  previewMode = !previewMode;
  previewToggleBtn.setAttribute("aria-pressed", String(previewMode));
  previewToggleBtn.textContent = previewMode ? "Edit" : "Preview";
  if (previewMode) {
    previewEl.innerHTML = await renderPreview(editorContent());
    previewEl.hidden = false;
    editorEl.hidden = true;
  } else {
    previewEl.hidden = true;
    editorEl.hidden = false;
    editorView.focus();
  }
}

async function handleExternalChange(filenames: string[]): Promise<void> {
  await refreshList({ keepSelection: true });
  if (!currentFilename || !filenames.includes(currentFilename)) return;

  let disk: string;
  try {
    disk = await invoke<string>("read_note", { filename: currentFilename });
  } catch {
    return; // deleted externally; the refreshed list already reflects it
  }
  if (disk === editorContent()) return; // our own write echoed back

  if (!isDirty()) {
    savedContent = disk;
    setEditorContent(disk);
    updateWordCount();
    setStatus("Updated externally");
  } else {
    conflictDiskContent = disk;
    conflictBanner.hidden = false;
  }
}

async function loadSettings(): Promise<void> {
  try {
    const settings = await invoke<ResolvedSettings>("get_settings");
    vaultPathEl.textContent = settings.vaultPath;
    vaultPathEl.title = settings.vaultPath;
    autostartToggle.checked = settings.autostart;
    if (settings.sidebarWidth != null) setSidebarWidth(settings.sidebarWidth);
  } catch (err) {
    console.error("get_settings failed", err);
  }
}

async function init(): Promise<void> {
  el<HTMLButtonElement>("new-note").addEventListener("click", () => void createNote());
  searchEl.addEventListener("input", renderList);

  sidebarResizer.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    sidebarResizer.setPointerCapture(e.pointerId);
    document.body.classList.add("resizing-sidebar");
    const startX = e.clientX;
    const startWidth = sidebarWidth;
    const onMove = (ev: PointerEvent) => {
      setSidebarWidth(startWidth + ev.clientX - startX);
      scheduleSidebarWidthSave();
    };
    const onUp = () => {
      document.body.classList.remove("resizing-sidebar");
      sidebarResizer.removeEventListener("pointermove", onMove);
      sidebarResizer.removeEventListener("pointerup", onUp);
      sidebarResizer.removeEventListener("pointercancel", onUp);
    };
    sidebarResizer.addEventListener("pointermove", onMove);
    sidebarResizer.addEventListener("pointerup", onUp);
    sidebarResizer.addEventListener("pointercancel", onUp);
  });
  sidebarResizer.addEventListener("keydown", (e) => {
    let next: number | null = null;
    if (e.key === "ArrowLeft") next = sidebarWidth - 16;
    else if (e.key === "ArrowRight") next = sidebarWidth + 16;
    else if (e.key === "Home") next = SIDEBAR_MIN_WIDTH;
    else if (e.key === "End") next = SIDEBAR_MAX_WIDTH;
    if (next === null) return;
    e.preventDefault();
    setSidebarWidth(next);
    scheduleSidebarWidthSave();
  });

  filenameInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void renameCurrent();
    }
  });
  filenameInput.addEventListener("change", () => void renameCurrent());

  pinNoteBtn.addEventListener("click", async () => {
    if (!currentFilename) return;
    const current = notes.find((n) => n.filename === currentFilename);
    try {
      await invoke("set_pinned", { filename: currentFilename, pinned: !(current?.pinned ?? false) });
      await refreshList({ keepSelection: true });
      updatePinButton();
    } catch (err) {
      console.error("set_pinned failed", err);
    }
  });

  previewToggleBtn.addEventListener("click", () => void togglePreview());

  alwaysOnTopBtn.addEventListener("click", async () => {
    alwaysOnTop = !alwaysOnTop;
    alwaysOnTopBtn.setAttribute("aria-pressed", String(alwaysOnTop));
    try {
      await getCurrentWindow().setAlwaysOnTop(alwaysOnTop);
    } catch (err) {
      console.error("setAlwaysOnTop failed", err);
    }
  });

  el<HTMLButtonElement>("export-note").addEventListener("click", () => void exportCurrent());
  el<HTMLButtonElement>("reveal-note").addEventListener("click", () => {
    if (currentFilename) void invoke("reveal_note", { filename: currentFilename }).catch(() => undefined);
  });
  el<HTMLButtonElement>("delete-note").addEventListener("click", () => void deleteCurrent());

  el<HTMLButtonElement>("conflict-reload").addEventListener("click", () => {
    if (conflictDiskContent === null) return;
    savedContent = conflictDiskContent;
    setEditorContent(conflictDiskContent);
    conflictDiskContent = null;
    conflictBanner.hidden = true;
    updateWordCount();
    scheduleAutosave.cancel();
    setStatus("Saved");
  });
  el<HTMLButtonElement>("conflict-keep").addEventListener("click", () => {
    conflictDiskContent = null;
    conflictBanner.hidden = true;
    void flushSave(); // editor still differs from savedContent → writes over disk version
  });

  el<HTMLButtonElement>("open-vault").addEventListener("click", () => {
    void invoke("open_vault").catch(() => undefined);
  });

  el<HTMLButtonElement>("change-vault").addEventListener("click", async () => {
    const selected = await openDialog({ directory: true, multiple: false, title: "Choose vault folder" });
    if (!selected || typeof selected !== "string") return;
    try {
      const resolved = await invoke<string>("set_vault", { path: selected });
      vaultPathEl.textContent = resolved;
      vaultPathEl.title = resolved;
      currentFilename = null;
      conflictDiskContent = null;
      conflictBanner.hidden = true;
      await refreshList();
      const first = notes[0];
      if (first) await openNote(first.filename);
    } catch (err) {
      console.error("set_vault failed", err);
      setStatus("Could not change vault folder");
    }
  });

  autostartToggle.addEventListener("change", async () => {
    const enabled = autostartToggle.checked;
    try {
      await invoke("apply_autostart", { enabled });
      setStatus(enabled ? "Will launch at login" : "Launch at login off");
    } catch (err) {
      console.error("apply_autostart failed", err);
      autostartToggle.checked = !enabled;
    }
  });

  document.addEventListener("keydown", (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (!mod) return;
    const key = e.key.toLowerCase();
    if (key === "p") {
      e.preventDefault();
      void togglePreview();
    } else if (key === "s") {
      e.preventDefault();
      void flushSave();
    } else if (key === "n") {
      e.preventDefault();
      void createNote();
    }
  });

  await listen<string[]>("vault-changed", (event) => {
    void handleExternalChange(event.payload);
  });
  await listen("new-note-requested", () => {
    void createNote();
  });

  await loadSettings();
  await refreshList();

  let initial: string | undefined;
  try {
    const lastOpened = await invoke<string | null>("get_last_opened");
    if (lastOpened && notes.some((n) => n.filename === lastOpened)) {
      initial = lastOpened;
    }
  } catch {
    // fall through to the most recent note
  }
  initial ??= notes[0]?.filename;
  if (initial) await openNote(initial);
}

void init().catch((err) => console.error("startup failed", err));
