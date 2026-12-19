import { EditorView, basicSetup } from "codemirror";
import { keymap } from "@codemirror/view";
import { indentWithTab } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { markdown } from "@codemirror/lang-markdown";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getVersion } from "@tauri-apps/api/app";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ask, open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";

import {
  debounce,
  deriveTitle,
  filterNotes,
  formatModified,
  normalizeAccentTheme,
  sortNotes,
  toSafeFilename,
  wordCount,
  type AccentTheme,
  type NoteSummary,
  type ResolvedSettings,
} from "./lib/notes";
import { renderPreview } from "./lib/preview";
import {
  downloadProgressText,
  formatUpdateAvailableText,
  formatUpToDateText,
} from "./lib/updates";
import {
  PDF_PANE_DEFAULT_PERCENT,
  PDF_PANE_MAX_PERCENT,
  PDF_PANE_MIN_PERCENT,
  PDF_ZOOM_DEFAULT_FACTOR,
  PDF_ZOOM_MAX_FACTOR,
  PDF_ZOOM_MIN_FACTOR,
  clampPdfPanePercent,
  clampPdfZoom,
  pdfBasename,
  stepPdfZoom,
  toPdfBytes,
} from "./lib/pdf";
// Top-level import is only the worker *URL* (a string); the pdf.js
// library itself is lazy-loaded via dynamic import in loadPdfDocument().
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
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
const checkForUpdatesBtn = el<HTMLButtonElement>("check-for-updates");
const installUpdateBtn = el<HTMLButtonElement>("install-update");
const updateStatusEl = el<HTMLElement>("update-status");
const pinNoteBtn = el<HTMLButtonElement>("pin-note");
const previewToggleBtn = el<HTMLButtonElement>("preview-toggle");
const splitToggleBtn = el<HTMLButtonElement>("split-preview-toggle");
const editorAreaEl = el<HTMLElement>("editor-area");
const emptyStateEl = el<HTMLElement>("empty-state");
const emptyStateTitleEl = el<HTMLElement>("empty-state-title");
const emptyStateMessageEl = el<HTMLElement>("empty-state-message");
const emptyStateErrorEl = el<HTMLElement>("empty-state-error");
const emptyCreateBtn = el<HTMLButtonElement>("empty-create");
const emptyImportBtn = el<HTMLButtonElement>("empty-import");
const emptyPdfBtn = el<HTMLButtonElement>("empty-pdf");
const alwaysOnTopBtn = el<HTMLButtonElement>("always-on-top");
const pdfToggleBtn = el<HTMLButtonElement>("pdf-toggle");
const pdfResizerEl = el<HTMLElement>("pdf-resizer");
const pdfPaneEl = el<HTMLElement>("pdf-pane");
const pdfTitleEl = el<HTMLElement>("pdf-title");
const pdfPageInfoEl = el<HTMLElement>("pdf-page-info");
const pdfZoomOutBtn = el<HTMLButtonElement>("pdf-zoom-out");
const pdfZoomLevelEl = el<HTMLElement>("pdf-zoom-level");
const pdfZoomInBtn = el<HTMLButtonElement>("pdf-zoom-in");
const pdfCloseBtn = el<HTMLButtonElement>("pdf-close");
const pdfStatusEl = el<HTMLElement>("pdf-status");
const pdfScrollEl = el<HTMLElement>("pdf-scroll");
const pdfPagesEl = el<HTMLElement>("pdf-pages");
const sidebarResizer = el<HTMLElement>("sidebar-resizer");
const accentSwatches = document.querySelectorAll<HTMLButtonElement>(".accent-swatch");

let notes: NoteSummary[] = [];
let currentFilename: string | null = null;
let savedContent = "";
type PreviewLayout = "edit" | "preview" | "split";
let previewLayout: PreviewLayout = "edit";
// Bumped whenever a preview render starts or the layout changes, so a
// stale async render can detect it has been superseded and drop itself.
let previewRenderSeq = 0;

// --- Session-only PDF pane state (independent of the open note; never
// persisted, never copied to the vault). ---
type PdfJsModule = typeof import("pdfjs-dist");
type PdfDocument = Awaited<ReturnType<PdfJsModule["getDocument"]>["promise"]>;
type PdfLoadingTask = ReturnType<PdfJsModule["getDocument"]>;
type PdfRenderTask = ReturnType<
  Awaited<ReturnType<PdfDocument["getPage"]>>["render"]
>;
let pdfOpen = false;
let pdfDoc: PdfDocument | null = null;
let pdfLoadingTask: PdfLoadingTask | null = null;
let currentPdfRenderTask: PdfRenderTask | null = null;
// Bumped whenever a PDF render/load starts or the pane closes/replaces,
// mirroring previewRenderSeq, so stale async work drops itself.
let pdfRenderSeq = 0;
// 1 = 100% = exactly fit-to-pane-width; see lib/pdf.ts.
let pdfZoomFactor: number = PDF_ZOOM_DEFAULT_FACTOR;
// Session-only pane width (% of editor area); no backend persistence.
let pdfPanePercent: number = PDF_PANE_DEFAULT_PERCENT;
let pdfJsPromise: Promise<PdfJsModule> | null = null;
// Last PDF-only state applied by syncNotePaneVisibility(), so the helper
// can detect full-width <-> split transitions (which change the pane
// width pages are rendered at) and schedule a re-render exactly once.
let pdfOnlyVisible = false;

let alwaysOnTop = false;
let conflictDiskContent: string | null = null;
// Bumped by decisions that supersede an in-flight save (conflict load,
// note switch, clean external reload, delete, vault change). A save that
// captures the generation before such a decision must not apply its
// savedContent/status bookkeeping when it completes afterwards.
let saveGeneration = 0;
// Serializes write_note calls: at most one flushSave write is in flight,
// later callers wait for it and then re-evaluate against fresh state.
let saveInFlight: Promise<boolean> | null = null;

// Sidebar width bounds mirror the backend clamp in `set_sidebar_width`.
const SIDEBAR_MIN_WIDTH = 180;
const SIDEBAR_MAX_WIDTH = 520;
let sidebarWidth = 262;

let persistedAccentTheme: AccentTheme = "yellow";

// --- In-app updater state (manual check only; no startup auto-check). ---
// Holds the Update announced by the last successful check, so the Install
// button can downloadAndInstall it later. The Rust-side resource is closed
// when a new check supersedes it (see checkForUpdates).
let pendingUpdate: Update | null = null;
let updateCheckInFlight = false;
let updateInstallInFlight = false;

function applyAccentTheme(theme: unknown): AccentTheme {
  const normalized = normalizeAccentTheme(theme);
  document.documentElement.dataset.accentTheme = normalized;
  accentSwatches.forEach((btn) => {
    btn.setAttribute("aria-pressed", String(btn.dataset.accentTheme === normalized));
  });
  return normalized;
}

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

// Live preview re-render while in split mode (debounced). Guarded again
// at fire time in case the layout changed while the timer was pending.
const scheduleSplitPreviewRender = debounce(() => {
  if (previewLayout !== "split") return;
  void refreshPreview();
}, 300);

// Debounced PDF re-render (zoom / resizer / window resize). Guarded at
// fire time in case the pane closed or the doc was replaced meanwhile.
const schedulePdfRender = debounce(() => {
  if (!pdfOpen || !pdfDoc) return;
  void renderPdfPages();
}, 150);

function loadPdfJs(): Promise<PdfJsModule> {
  if (!pdfJsPromise) {
    pdfJsPromise = import("pdfjs-dist")
      .then((mod) => {
        mod.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
        return mod;
      })
      .catch((err) => {
        pdfJsPromise = null; // allow a later retry to re-import
        throw err;
      });
  }
  return pdfJsPromise;
}

function destroyPdfLoadingTask(task: PdfLoadingTask): void {
  void task.destroy().catch(() => undefined);
}

function setPdfStatus(text: string, isError = false): void {
  pdfStatusEl.textContent = text;
  pdfStatusEl.hidden = text === "";
  pdfStatusEl.classList.toggle("pdf-status-error", isError && text !== "");
}

function pdfErrorDetail(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === "string" && err) return err;
  return "";
}

function couldNotOpenPdfMessage(err: unknown): string {
  const detail = pdfErrorDetail(err);
  return detail
    ? `Could not open PDF: ${detail}`
    : "Could not open PDF. The file may be corrupt or not a valid PDF.";
}

function updatePdfZoomUi(): void {
  pdfZoomFactor = clampPdfZoom(pdfZoomFactor);
  pdfZoomLevelEl.textContent = `${Math.round(pdfZoomFactor * 100)}%`;
  pdfZoomOutBtn.disabled = !pdfDoc || pdfZoomFactor <= PDF_ZOOM_MIN_FACTOR;
  pdfZoomInBtn.disabled = !pdfDoc || pdfZoomFactor >= PDF_ZOOM_MAX_FACTOR;
}

function setPdfPanePercent(pct: number): void {
  pdfPanePercent = clampPdfPanePercent(pct);
  editorAreaEl.style.setProperty("--pdf-width", `${pdfPanePercent}%`);
  const rounded = Math.round(pdfPanePercent);
  pdfResizerEl.setAttribute("aria-valuenow", String(rounded));
  pdfResizerEl.setAttribute("aria-valuetext", `${rounded}% of editor width`);
}

// Invalidates any in-flight PDF load/render, cancels the current render
// task and destroys the loaded document. Synchronous state teardown;
// the actual worker destruction settles asynchronously.
function disposePdfDocument(): void {
  pdfRenderSeq++;
  schedulePdfRender.cancel();
  try {
    currentPdfRenderTask?.cancel();
  } catch {
    // Render task already finished/cancelled; nothing to do.
  }
  currentPdfRenderTask = null;
  const task = pdfLoadingTask;
  pdfLoadingTask = null;
  pdfDoc = null;
  if (task) destroyPdfLoadingTask(task);
  pdfPagesEl.textContent = "";
}

// Hides the PDF pane and disposes its document. Deliberately does NOT
// call setPreviewLayout: while the PDF is open the preview layout is
// already "edit", and preview/split toggles close the PDF *before*
// entering their own mode. Keeps closePdf() recursion-free. Closing
// while PDF-only (no note open) returns to the empty state via
// syncNotePaneVisibility().
function closePdf(): void {
  disposePdfDocument();
  pdfOpen = false;
  pdfZoomFactor = PDF_ZOOM_DEFAULT_FACTOR;
  pdfTitleEl.textContent = "";
  pdfTitleEl.title = "";
  pdfPageInfoEl.textContent = "";
  setPdfStatus("");
  pdfPaneEl.hidden = true;
  pdfResizerEl.hidden = true;
  editorAreaEl.classList.remove("with-pdf");
  pdfToggleBtn.setAttribute("aria-pressed", "false");
  updatePdfZoomUi();
  syncNotePaneVisibility();
}

// Renders every page of the current document sequentially into
// #pdf-pages at fit-width × zoomFactor (from page 1's viewport, per
// spec), canvas-only. Seq-guarded like refreshPreview: a superseded
// render drops itself instead of painting over a fresher pane.
async function renderPdfPages(): Promise<void> {
  const doc = pdfDoc;
  if (!doc || !pdfOpen) return;
  const seq = ++pdfRenderSeq;
  try {
    try {
      currentPdfRenderTask?.cancel();
    } catch {
      // Previous task already finished; ignore.
    }
    currentPdfRenderTask = null;
    const previousScrollTop = pdfScrollEl.scrollTop;
    pdfPagesEl.textContent = "";

    const styles = window.getComputedStyle(pdfScrollEl);
    const paddingX =
      (parseFloat(styles.paddingLeft) || 0) +
      (parseFloat(styles.paddingRight) || 0);
    const scrollbarWidth = Math.max(
      0,
      pdfScrollEl.offsetWidth - pdfScrollEl.clientWidth,
    );
    const availableWidth =
      pdfScrollEl.clientWidth - paddingX - scrollbarWidth;
    if (availableWidth <= 0) return;

    const firstPage = await doc.getPage(1);
    if (seq !== pdfRenderSeq || pdfDoc !== doc) return;
    const baseViewport = firstPage.getViewport({ scale: 1 });
    if (!baseViewport.width) return;
    const fitScale = availableWidth / baseViewport.width;
    const cssScale = fitScale * pdfZoomFactor;

    for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber++) {
      if (seq !== pdfRenderSeq || pdfDoc !== doc) return;
      const page =
        pageNumber === 1 ? firstPage : await doc.getPage(pageNumber);
      if (seq !== pdfRenderSeq || pdfDoc !== doc) return;

      const viewport = page.getViewport({ scale: cssScale });
      const canvas = document.createElement("canvas");
      canvas.className = "pdf-page";
      canvas.setAttribute("aria-label", `Page ${pageNumber} of ${doc.numPages}`);
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.max(1, Math.floor(viewport.width * dpr));
      canvas.height = Math.max(1, Math.floor(viewport.height * dpr));
      canvas.style.width = `${viewport.width}px`;
      canvas.style.height = `${viewport.height}px`;
      pdfPagesEl.appendChild(canvas);

      const renderTask = page.render({
        canvas,
        viewport,
        ...(dpr !== 1 ? { transform: [dpr, 0, 0, dpr, 0, 0] } : {}),
      });
      currentPdfRenderTask = renderTask;
      try {
        await renderTask.promise;
      } catch (err) {
        if (seq !== pdfRenderSeq) return; // cancelled/superseded
        throw err;
      } finally {
        if (currentPdfRenderTask === renderTask) currentPdfRenderTask = null;
      }
    }

    if (seq !== pdfRenderSeq || pdfDoc !== doc) return;
    pdfScrollEl.scrollTop = previousScrollTop;
  } catch (err) {
    if (seq !== pdfRenderSeq || !pdfOpen) return;
    console.error("PDF rendering failed", err);
    const detail = pdfErrorDetail(err);
    setPdfStatus(
      detail ? `Could not render PDF: ${detail}` : "Could not render PDF.",
      true,
    );
  }
}

// --- Shared PDF open pipeline (toolbar toggle + empty-state card) ---
// pickPdfFile -> loadPdfDocument -> commitLoadedPdf -> renderPdfPages.
// The two entry points differ only in *when layout changes*: the toolbar
// flow shows the pane (with its in-pane loading/error status) as soon as
// a file is picked, while the empty-state flow changes no layout until
// the document has loaded successfully. The pdf.js work itself lives in
// loadPdfDocument and is never duplicated.

async function pickPdfFile(): Promise<string | null> {
  const selected = await openDialog({
    multiple: false,
    title: "Open PDF",
    filters: [{ name: "PDF", extensions: ["pdf"] }],
  });
  return typeof selected === "string" && selected ? selected : null;
}

type LoadedPdf = { doc: PdfDocument; loadingTask: PdfLoadingTask };

// Loads (but does not commit) a PDF document via read_pdf -> toPdfBytes
// -> getDocument. Returns null when the load was superseded (seq bumped
// by a close/replace) after destroying the partial loading task; throws
// on failure after destroying it. The loading task is kept local (not
// assigned to the pdfLoadingTask global) until commitLoadedPdf stores
// it, so disposing a previous document can never destroy the new one;
// a superseding disposePdfDocument bumps pdfRenderSeq, which the stale
// checks below observe once the in-flight await settles.
async function loadPdfDocument(
  path: string,
  seq: number,
): Promise<LoadedPdf | null> {
  let loadingTask: PdfLoadingTask | null = null;
  try {
    const raw = await invoke<unknown>("read_pdf", { path });
    if (seq !== pdfRenderSeq) return null;
    const data = toPdfBytes(raw);

    const pdfjs = await loadPdfJs();
    if (seq !== pdfRenderSeq) return null;

    loadingTask = pdfjs.getDocument({ data });
    const doc = await loadingTask.promise;
    if (seq !== pdfRenderSeq) {
      destroyPdfLoadingTask(loadingTask);
      return null;
    }
    return { doc, loadingTask };
  } catch (err) {
    if (loadingTask) destroyPdfLoadingTask(loadingTask);
    throw err;
  }
}

// Shows the PDF pane chrome for `path` (toolbar flow: before loading;
// commitLoadedPdf: after a successful load).
function presentPdfPane(path: string): void {
  pdfOpen = true;
  pdfZoomFactor = PDF_ZOOM_DEFAULT_FACTOR;
  pdfTitleEl.textContent = pdfBasename(path);
  pdfTitleEl.title = path;
  pdfPageInfoEl.textContent = "";
  pdfPaneEl.hidden = false;
  pdfResizerEl.hidden = false;
  editorAreaEl.classList.add("with-pdf");
  pdfToggleBtn.setAttribute("aria-pressed", "true");
  updatePdfZoomUi();
}

// Stores a freshly loaded document as the current one: disposes any
// previous document, forces plain edit layout (PDF and preview/split
// are mutually exclusive), presents the pane, and routes note-pane /
// empty-state visibility through syncNotePaneVisibility (which enters
// PDF-only when no note is open). Callers render explicitly right
// after committing, so cancel the debounced re-render the visibility
// sync may have scheduled for the width change.
function commitLoadedPdf(loaded: LoadedPdf, path: string): void {
  disposePdfDocument();
  pdfLoadingTask = loaded.loadingTask;
  pdfDoc = loaded.doc;
  setPreviewLayout("edit");
  presentPdfPane(path);
  pdfPageInfoEl.textContent =
    loaded.doc.numPages === 1 ? "1 page" : `${loaded.doc.numPages} pages`;
  setPdfStatus("");
  updatePdfZoomUi();
  syncNotePaneVisibility();
  schedulePdfRender.cancel();
}

async function openPdf(): Promise<void> {
  // Dialog FIRST: cancelling must be a total no-op (no layout change,
  // no pane churn), so nothing below runs until a file is picked.
  let selected: string | null;
  try {
    selected = await pickPdfFile();
  } catch (err) {
    console.error("Open PDF dialog failed", err);
    return;
  }
  if (!selected) return; // picker cancelled

  // Committed to opening/replacing: force plain edit layout (PDF and
  // preview/split are mutually exclusive), dispose any prior document,
  // and show the pane immediately with its in-pane loading status.
  setPreviewLayout("edit");
  disposePdfDocument();
  presentPdfPane(selected);
  setPdfStatus("Loading PDF…");

  const seq = ++pdfRenderSeq;
  try {
    const loaded = await loadPdfDocument(selected, seq);
    if (!loaded) return; // superseded (pane closed/replaced while loading)
    commitLoadedPdf(loaded, selected);
    await renderPdfPages();
  } catch (err) {
    if (seq !== pdfRenderSeq || !pdfOpen) return;
    console.error("read_pdf / pdf.js failed", err);
    // loadPdfDocument already destroyed the partial loading task.
    pdfDoc = null;
    pdfPagesEl.textContent = "";
    pdfPageInfoEl.textContent = "";
    setPdfStatus(couldNotOpenPdfMessage(err), true);
    updatePdfZoomUi();
    syncNotePaneVisibility();
    // Pane stays open with a working close button; the editor and the
    // note save-status are deliberately untouched.
  }
}

// Empty-state "Open PDF" card: opens a session-only PDF with no note
// open, entering PDF-only mode. Unlike the toolbar flow, NO layout
// changes while loading: cancelling the dialog is a total no-op, and
// any load failure stays on the empty state (pdfOpen stays false) with
// the error shown in the empty-state error area. Only a successful
// load commits the document and enters PDF-only mode.
async function openPdfFromEmptyState(): Promise<void> {
  setEmptyStateError(null);
  let selected: string | null;
  try {
    selected = await pickPdfFile();
  } catch (err) {
    console.error("Open PDF dialog failed", err);
    setEmptyStateError(couldNotOpenPdfMessage(err));
    return;
  }
  if (!selected) return; // picker cancelled: stay on the empty state

  emptyPdfBtn.disabled = true;
  const seq = ++pdfRenderSeq;
  try {
    const loaded = await loadPdfDocument(selected, seq);
    if (!loaded) return; // superseded while loading; layout untouched
    commitLoadedPdf(loaded, selected);
    await renderPdfPages();
  } catch (err) {
    console.error("read_pdf / pdf.js failed", err);
    if (seq !== pdfRenderSeq) return;
    // loadPdfDocument already destroyed the partial loading task/doc;
    // nothing was committed, so stay on the empty state unchanged.
    pdfOpen = false;
    syncNotePaneVisibility();
    // Only surface the error while actually on the empty state (a note
    // opened mid-load puts us elsewhere; stashing the error on the
    // hidden empty state would resurface as stale next time it shows).
    if (currentFilename === null && !pdfOpen) {
      setEmptyStateError(couldNotOpenPdfMessage(err));
    }
  } finally {
    emptyPdfBtn.disabled = false;
  }
}

async function togglePdf(): Promise<void> {
  if (pdfOpen) {
    closePdf();
    return;
  }
  await openPdf();
}

const editorView = new EditorView({
  parent: editorEl,
  state: EditorState.create({
    doc: "",
    extensions: [
      // Tab/Shift-Tab indent inside the editor instead of moving focus
      // out of it; listed first so this keymap takes precedence.
      keymap.of([indentWithTab]),
      basicSetup,
      markdown(),
      EditorView.lineWrapping,
      EditorView.updateListener.of((update) => {
        if (update.docChanged) {
          updateWordCount();
          updateDirtyUi();
          if (previewLayout === "split") scheduleSplitPreviewRender();
          // While a conflict is pending the user must choose first;
          // never schedule a save that would overwrite the disk version.
          if (conflictDiskContent === null) scheduleAutosave();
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

async function flushSave(opts: { force?: boolean } = {}): Promise<boolean> {
  // Serialize: wait out any in-flight write, then re-evaluate against the
  // state as it is now (the user may have typed, switched notes, or a
  // conflict may have been detected/resolved in the meantime).
  while (saveInFlight) {
    await saveInFlight.catch(() => undefined);
  }
  if (!currentFilename) return true;
  // A pending conflict owns the disk version until the user chooses:
  // autosave, Ctrl+S, and the pre-save paths in open/create/rename/export
  // must not preempt that choice by overwriting disk. "Keep mine" is the
  // one path that clears the conflict first and then calls with force.
  // Returning false lets callers that check the result abort (no switch,
  // no rename, no export) instead of silently keeping mine.
  if (conflictDiskContent !== null) return false;
  // `force` (explicit "Keep mine") writes even when editor === savedContent,
  // because disk may hold the external version while savedContent already
  // equals the editor (e.g. an autosave flushed just before detection).
  if (!opts.force && !isDirty()) return true;

  scheduleAutosave.cancel();
  const filename = currentFilename;
  const content = editorContent();
  const generation = saveGeneration;
  setStatus("Saving…");

  const run = (async (): Promise<boolean> => {
    try {
      await invoke("write_note", { filename, content });
    } catch (err) {
      console.error("write_note failed", err);
      if (
        generation === saveGeneration &&
        filename === currentFilename &&
        conflictDiskContent === null
      ) {
        setStatus("Save failed");
      }
      return false;
    }
    // Superseded while writing (conflict load, note switch, clean external
    // reload, delete): the write may have landed on disk, but applying
    // savedContent/status now would clobber the newer decision's state.
    if (
      generation !== saveGeneration ||
      filename !== currentFilename ||
      conflictDiskContent !== null
    ) {
      return false;
    }
    savedContent = content;
    if (editorContent() === content) setStatus("Saved");
    else updateDirtyUi(); // typed further while saving; still unsaved
    await refreshList({ keepSelection: true });
    return true;
  })();

  saveInFlight = run;
  try {
    return await run;
  } finally {
    if (saveInFlight === run) saveInFlight = null;
  }
}

// PDF-only mode is active iff a PDF is open and no note is: the note
// pane then hosts only the PDF pane, full-width (see the `.pdf-only`
// rules in style.css, which hide the toolbar/statusbar/editor/preview/
// resizer). A pending conflict implies a note is open, hence never
// PDF-only, so autosave/conflict handling is unaffected.
function isPdfOnly(): boolean {
  return pdfOpen && currentFilename === null;
}

// Single writer for note-pane / empty-state / PDF-only visibility.
// Invariant: the note pane is shown iff a note is open or a PDF is
// open (`currentFilename !== null || pdfOpen`); the empty state is
// visible exactly when the note pane is hidden. Every caller that
// changes currentFilename or pdfOpen routes through here (refreshList,
// openNote, deleteCurrent, closePdf, commitLoadedPdf, vault-change
// handling via refreshList/openNote, init) instead of assigning
// `notePaneEl.hidden` directly. Entering/leaving PDF-only changes the
// width pages render at, so a transition with a loaded document
// schedules a (debounced, seq-guarded) re-render; commitLoadedPdf
// cancels that schedule because it renders explicitly right after.
function syncNotePaneVisibility(): void {
  const pdfOnly = isPdfOnly();
  const showNotePane = currentFilename !== null || pdfOpen;
  notePaneEl.hidden = !showNotePane;
  notePaneEl.classList.toggle("pdf-only", pdfOnly);
  syncEmptyState();
  if (pdfOnly !== pdfOnlyVisible) {
    pdfOnlyVisible = pdfOnly;
    if (pdfOpen && pdfDoc) schedulePdfRender();
  }
}

// Single writer for the empty state itself. Invariant: the empty state
// is visible exactly when the note pane is hidden (now including
// PDF-only, where the note pane is shown hosting only the PDF). Called
// by syncNotePaneVisibility after it sets `notePaneEl.hidden`. Also
// owns the dynamic copy (empty vault vs. notes-but-none-open) and
// clears any stale import/PDF error whenever the empty state hides.
function syncEmptyState(): void {
  const showEmpty = notePaneEl.hidden;
  emptyStateEl.hidden = !showEmpty;
  if (!showEmpty) {
    setEmptyStateError(null);
    return;
  }
  if (notes.length === 0) {
    emptyStateTitleEl.textContent = "No notes yet";
    emptyStateMessageEl.textContent =
      "Create your first note, import an existing Markdown file into this vault, or open a PDF from your computer to view it for this session.";
  } else {
    emptyStateTitleEl.textContent = "No note open";
    emptyStateMessageEl.textContent =
      "Select a note from the list, or create a new one. You can also import an existing Markdown file or open a PDF from your computer to view it for this session.";
  }
}

function setEmptyStateError(message: string | null): void {
  emptyStateErrorEl.textContent = message ?? "";
  emptyStateErrorEl.hidden = message === null;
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
    syncNotePaneVisibility();
    return;
  }

  syncNotePaneVisibility();
  renderList();

  if (!opts.keepSelection && currentFilename && !notes.some((n) => n.filename === currentFilename)) {
    currentFilename = null;
  }
  if (!opts.keepSelection) syncNotePaneVisibility();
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
  // Switching away with a conflict pending would have to guess: flushing
  // keeps mine over the disk version, skipping the flush loses typing.
  // Block the switch until the user chooses; neither version is lost.
  if (conflictDiskContent !== null) {
    setStatus("Resolve the conflict first");
    return;
  }
  if (currentFilename && isDirty()) {
    const ok = await flushSave();
    if (!ok) return;
  }
  try {
    const content = await invoke<string>("read_note", { filename });
    currentFilename = filename;
    saveGeneration++; // supersede any save still in flight for the old note
    savedContent = content;
    conflictDiskContent = null;
    conflictBanner.hidden = true;
    setEditorContent(content);
    filenameInput.value = filename.replace(/\.md$/i, "");
    syncNotePaneVisibility(); // exiting PDF-only (if any) schedules a PDF re-render
    updatePinButton();
    updateWordCount();
    setStatus("Saved");
    renderList();
    void invoke("set_last_opened", { filename }).catch(() => undefined);
    if (previewLayout !== "preview") editorView.focus();
  } catch (err) {
    console.error("read_note failed", err);
    setStatus("Could not open note");
  }
}

function updatePinButton() {
  const current = notes.find((n) => n.filename === currentFilename);
  const pinned = current?.pinned ?? false;
  pinNoteBtn.setAttribute("aria-pressed", String(pinned));
  pinNoteBtn.setAttribute("aria-label", pinned ? "Unpin note" : "Pin note");
  pinNoteBtn.title = pinned ? "Unpin this note" : "Pin this note to the top of the list";
}

async function createNote(): Promise<void> {
  if (conflictDiskContent !== null) {
    setStatus("Resolve the conflict first");
    return;
  }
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

// Copies a picked .md file into the vault (backend) and opens the copy.
// Always opens the filename RETURNED by import_note — it may have been
// sanitized or deduped (e.g. note-2.md) and differ from the source name.
async function importNote(): Promise<void> {
  setEmptyStateError(null);
  try {
    const selected = await openDialog({
      multiple: false,
      title: "Import Markdown file",
      filters: [{ name: "Markdown", extensions: ["md"] }],
    });
    if (!selected || typeof selected !== "string") return; // picker cancelled
    const filename = await invoke<string>("import_note", { sourcePath: selected });
    currentFilename = null; // force openNote to run, as in createNote
    await refreshList();
    await openNote(filename);
    await refreshList({ keepSelection: true });
  } catch (err) {
    console.error("import_note failed", err);
    const detail =
      typeof err === "string" && err
        ? err
        : err instanceof Error && err.message
          ? err.message
          : "";
    setEmptyStateError(
      detail ? `Import failed: ${detail}` : "Import failed. Please choose a Markdown (.md) file and try again.",
    );
    syncNotePaneVisibility(); // remain in the empty state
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
  saveGeneration++; // supersede any save still in flight for the deleted note
  savedContent = "";
  // The user confirmed deleting this note, conflict and all; clear the
  // banner so it cannot outlive the file (or leak onto the next note).
  conflictDiskContent = null;
  conflictBanner.hidden = true;
  setEditorContent("");
  await refreshList();
  const next = notes[0];
  if (next) await openNote(next.filename);
  else {
    // No note left: back to the empty state, or into PDF-only mode
    // (scheduling a full-width re-render) if a PDF is open.
    syncNotePaneVisibility();
  }
}

async function renameCurrent(): Promise<void> {
  if (!currentFilename) return;
  if (conflictDiskContent !== null) {
    setStatus("Resolve the conflict first");
    return;
  }
  const safe = toSafeFilename(filenameInput.value);
  if (!safe) {
    filenameInput.value = currentFilename.replace(/\.md$/i, "");
    setStatus("Invalid file name");
    return;
  }
  if (safe === currentFilename) return;
  // Abort if the pre-rename flush fails or is suppressed (e.g. a conflict
  // was detected mid-flush); renaming anyway would strand the editor
  // content under the old name while disk holds something else.
  if (isDirty() && !(await flushSave())) return;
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
  if (conflictDiskContent !== null) {
    setStatus("Resolve the conflict first");
    return;
  }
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

// Owns every piece of layout DOM state for the three modes. Any
// in-flight preview render is invalidated (sequence bump) and a pending
// debounced split render is cancelled when leaving split mode.
function setPreviewLayout(mode: PreviewLayout): void {
  previewLayout = mode;
  previewRenderSeq++;
  if (mode !== "split") scheduleSplitPreviewRender.cancel();
  editorEl.hidden = mode === "preview";
  previewEl.hidden = mode === "edit";
  editorAreaEl.classList.toggle("split", mode === "split");
  previewToggleBtn.setAttribute("aria-pressed", String(mode === "preview"));
  previewToggleBtn.setAttribute("aria-label", mode === "preview" ? "Edit" : "Preview");
  splitToggleBtn.setAttribute("aria-pressed", String(mode === "split"));
  splitToggleBtn.setAttribute("aria-label", "Side by side preview");
}

// Renders the current doc into the preview pane. Read-only with respect
// to the editor. A result is dropped if a newer render started or the
// layout changed while it was in flight, so it can never overwrite a
// fresher pane (or resurrect a hidden one) with stale content.
async function refreshPreview(): Promise<void> {
  const seq = ++previewRenderSeq;
  const html = await renderPreview(editorContent());
  if (seq !== previewRenderSeq || previewLayout === "edit") return;
  previewEl.innerHTML = html;
}

async function enterPreviewLayout(mode: "preview" | "split"): Promise<void> {
  setPreviewLayout(mode);
  if (mode === "split") editorView.focus();
  await refreshPreview();
}

// Preview button / Ctrl+P: edit → preview, preview → edit, split → preview.
async function togglePreview(): Promise<void> {
  // PDF and preview/split are mutually exclusive: close the PDF first
  // (closePdf does not touch the preview layout, so no recursion).
  if (pdfOpen) closePdf();
  if (previewLayout === "preview") {
    setPreviewLayout("edit");
    editorView.focus();
  } else {
    await enterPreviewLayout("preview");
  }
}

// Split button: edit → split, preview → split, split → edit.
async function toggleSplitPreview(): Promise<void> {
  if (pdfOpen) closePdf();
  if (previewLayout === "split") {
    setPreviewLayout("edit");
    editorView.focus();
  } else {
    await enterPreviewLayout("split");
  }
}

async function handleExternalChange(filenames: string[]): Promise<void> {
  await refreshList({ keepSelection: true });
  if (!currentFilename || !filenames.includes(currentFilename)) return;
  const filename = currentFilename;
  // Snapshot dirtiness before the read: an autosave already in flight may
  // complete during the read and flip isDirty() to false (it writes mine
  // and sets savedContent = mine). Deciding on the snapshot keeps such an
  // external edit on the conflict path instead of silently reloading over
  // the editor; the banner's click-time re-read then resolves it against
  // whatever is actually on disk.
  const wasDirty = isDirty();

  let disk: string;
  try {
    disk = await invoke<string>("read_note", { filename });
  } catch {
    return; // deleted externally; the refreshed list already reflects it
  }
  if (filename !== currentFilename) return; // switched away while reading
  if (disk === editorContent()) return; // our own write echoed back

  if (!isDirty() && !wasDirty) {
    saveGeneration++; // supersede any save still in flight for this note
    savedContent = disk;
    setEditorContent(disk);
    updateWordCount();
    setStatus("Updated externally");
  } else {
    conflictDiskContent = disk;
    conflictBanner.hidden = false;
    // Stop the pending autosave now; flushSave/the editor listener also
    // refuse to start saves while this is set, so disk keeps the external
    // version until the user clicks "Load disk version" or "Keep mine".
    scheduleAutosave.cancel();
  }
}

function setUpdateStatus(text: string): void {
  updateStatusEl.textContent = text;
}

// Best-effort current app version for status messages: outside the Tauri
// webview (or if the permission is unavailable) this simply yields null
// and the version is omitted rather than failing the whole check.
async function getCurrentAppVersionBestEffort(): Promise<string | null> {
  try {
    return await getVersion();
  } catch {
    return null;
  }
}

async function checkForUpdates(): Promise<void> {
  if (updateCheckInFlight || updateInstallInFlight) return;
  updateCheckInFlight = true;
  checkForUpdatesBtn.disabled = true;
  installUpdateBtn.disabled = true;
  installUpdateBtn.hidden = true;
  setUpdateStatus("Checking for updates…");
  // Supersede any announcement from a previous check: release its
  // Rust-side resource before asking again.
  const previousUpdate = pendingUpdate;
  pendingUpdate = null;
  if (previousUpdate) {
    try {
      await previousUpdate.close();
    } catch (err) {
      console.error("previous update close failed", err);
    }
  }
  try {
    const update = await check();
    if (!update) {
      const currentVersion = await getCurrentAppVersionBestEffort();
      setUpdateStatus(formatUpToDateText(currentVersion));
      return;
    }
    pendingUpdate = update;
    let currentVersion: string | null = update.currentVersion;
    if (!currentVersion?.trim()) {
      currentVersion = await getCurrentAppVersionBestEffort();
    }
    setUpdateStatus(
      formatUpdateAvailableText({ version: update.version, currentVersion }),
    );
    installUpdateBtn.hidden = false;
  } catch (err) {
    console.error("update check failed", err);
    pendingUpdate = null;
    installUpdateBtn.hidden = true;
    setUpdateStatus("Could not check for updates. Try again later.");
  } finally {
    updateCheckInFlight = false;
    checkForUpdatesBtn.disabled = false;
    installUpdateBtn.disabled = pendingUpdate === null;
  }
}

async function installPendingUpdate(): Promise<void> {
  if (updateInstallInFlight || updateCheckInFlight) return;
  const update = pendingUpdate;
  if (!update) return;
  updateInstallInFlight = true;
  checkForUpdatesBtn.disabled = true;
  installUpdateBtn.disabled = true;
  try {
    // Protect user data before anything is downloaded or the app restarts:
    // a pending external-edit conflict owns the disk version until the
    // user chooses, and unsaved typing must reach disk first (the same
    // guards as note switching). Aborting leaves pendingUpdate in place
    // so the user can retry once the note is saved/resolved.
    if (conflictDiskContent !== null) {
      setUpdateStatus("Resolve the conflict first");
      return;
    }
    if (isDirty()) {
      const flushed = await flushSave();
      if (!flushed) {
        setUpdateStatus("Could not save before installing the update.");
        return;
      }
    }
    let downloadedBytes = 0;
    let totalBytes: number | null = null;
    try {
      await update.downloadAndInstall((event) => {
        switch (event.event) {
          case "Started":
            totalBytes = event.data.contentLength ?? null;
            setUpdateStatus(downloadProgressText(downloadedBytes, totalBytes));
            break;
          case "Progress":
            downloadedBytes += event.data.chunkLength;
            setUpdateStatus(downloadProgressText(downloadedBytes, totalBytes));
            break;
          case "Finished":
            setUpdateStatus("Update downloaded. Restarting…");
            break;
        }
      });
      setUpdateStatus("Update downloaded. Restarting…");
      await relaunch();
    } catch (err) {
      console.error("update download/install failed", err);
      setUpdateStatus("Update failed. Try again later.");
    }
  } finally {
    updateInstallInFlight = false;
    checkForUpdatesBtn.disabled = false;
    installUpdateBtn.disabled = pendingUpdate === null;
  }
}

async function loadSettings(): Promise<void> {
  try {
    const settings = await invoke<ResolvedSettings>("get_settings");
    vaultPathEl.textContent = settings.vaultPath;
    vaultPathEl.title = settings.vaultPath;
    autostartToggle.checked = settings.autostart;
    if (settings.sidebarWidth != null) setSidebarWidth(settings.sidebarWidth);
    persistedAccentTheme = applyAccentTheme(settings.accentTheme);
  } catch (err) {
    console.error("get_settings failed", err);
  }
}

async function init(): Promise<void> {
  syncNotePaneVisibility(); // startup: no note/PDF yet, so show the empty state
  el<HTMLButtonElement>("new-note").addEventListener("click", () => void createNote());
  emptyCreateBtn.addEventListener("click", () => {
    setEmptyStateError(null);
    void createNote();
  });
  emptyImportBtn.addEventListener("click", () => void importNote());
  emptyPdfBtn.addEventListener("click", () => void openPdfFromEmptyState());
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

  // Session-only PDF pane width (no backend persistence, unlike the
  // sidebar). Initialise the CSS var + ARIA value from the default.
  setPdfPanePercent(pdfPanePercent);
  updatePdfZoomUi();

  pdfResizerEl.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    pdfResizerEl.setPointerCapture(e.pointerId);
    document.body.classList.add("resizing-pdf");
    const areaWidth = editorAreaEl.clientWidth;
    const startX = e.clientX;
    const startPercent = pdfPanePercent;
    const onMove = (ev: PointerEvent) => {
      if (!areaWidth) return;
      // The PDF pane is on the right: dragging left grows it.
      setPdfPanePercent(
        startPercent - ((ev.clientX - startX) / areaWidth) * 100,
      );
    };
    const onUp = () => {
      document.body.classList.remove("resizing-pdf");
      pdfResizerEl.removeEventListener("pointermove", onMove);
      pdfResizerEl.removeEventListener("pointerup", onUp);
      pdfResizerEl.removeEventListener("pointercancel", onUp);
      // Re-render once at the final width (pages are fit-width based).
      schedulePdfRender();
    };
    pdfResizerEl.addEventListener("pointermove", onMove);
    pdfResizerEl.addEventListener("pointerup", onUp);
    pdfResizerEl.addEventListener("pointercancel", onUp);
  });
  pdfResizerEl.addEventListener("keydown", (e) => {
    let next: number | null = null;
    // aria-valuenow is the PDF pane's own percent: ArrowLeft moves the
    // resizer left, which widens the right-hand PDF pane.
    if (e.key === "ArrowLeft") next = pdfPanePercent + 2;
    else if (e.key === "ArrowRight") next = pdfPanePercent - 2;
    else if (e.key === "Home") next = PDF_PANE_MIN_PERCENT;
    else if (e.key === "End") next = PDF_PANE_MAX_PERCENT;
    if (next === null) return;
    e.preventDefault();
    setPdfPanePercent(next);
    schedulePdfRender();
  });

  pdfToggleBtn.addEventListener("click", () => void togglePdf());
  pdfCloseBtn.addEventListener("click", () => closePdf());
  pdfZoomInBtn.addEventListener("click", () => {
    pdfZoomFactor = stepPdfZoom(pdfZoomFactor, 1);
    updatePdfZoomUi();
    schedulePdfRender();
  });
  pdfZoomOutBtn.addEventListener("click", () => {
    pdfZoomFactor = stepPdfZoom(pdfZoomFactor, -1);
    updatePdfZoomUi();
    schedulePdfRender();
  });

  // Fit-width rendering tracks the pane width, so a window resize
  // while the PDF is open needs a (debounced) re-render.
  window.addEventListener("resize", () => {
    if (pdfOpen && pdfDoc) schedulePdfRender();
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
  splitToggleBtn.addEventListener("click", () => void toggleSplitPreview());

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

  el<HTMLButtonElement>("conflict-reload").addEventListener("click", async () => {
    if (conflictDiskContent === null || !currentFilename) return;
    const filename = currentFilename;
    // Supersede any save that was already in flight when the conflict was
    // detected, and wait for it to settle before re-reading: its write may
    // still land (disk = mine), and the re-read must observe that outcome
    // instead of loading a stale snapshot that diverges from disk.
    saveGeneration++;
    if (saveInFlight) await saveInFlight.catch(() => undefined);
    if (filename !== currentFilename || conflictDiskContent === null) return;

    // Re-read at click time rather than trusting the banner's snapshot:
    // the file may have been edited again while the banner was up, and
    // editor === savedContent === disk must hold before claiming "Saved".
    // If a newer external edit is detected (banner snapshot changes) while
    // a re-read is in flight, loop and re-read again so we load the newest.
    for (;;) {
      if (filename !== currentFilename || conflictDiskContent === null) return;
      const bannerSnapshot: string = conflictDiskContent;
      let disk: string;
      try {
        disk = await invoke<string>("read_note", { filename });
      } catch (err) {
        console.error("read_note failed", err);
        // e.g. deleted externally: never claim Saved for off-disk content.
        // Keep the banner (and "Keep mine" as the way to recreate the file).
        setStatus("Could not load disk version");
        return;
      }
      if (filename !== currentFilename || conflictDiskContent === null) return;
      if (conflictDiskContent !== bannerSnapshot) continue;

      savedContent = disk;
      setEditorContent(disk); // fires the editor listener → reschedules autosave…
      conflictDiskContent = null;
      conflictBanner.hidden = true;
      updateWordCount();
      scheduleAutosave.cancel(); // …so cancel AFTER setting the content
      setStatus("Saved");
      return;
    }
  });
  el<HTMLButtonElement>("conflict-keep").addEventListener("click", async () => {
    if (conflictDiskContent === null) return;
    // Clear the pending state first (this is what lets a save run at all),
    // then force the write: editor may already equal savedContent if an
    // autosave flushed just before the conflict was detected, in which
    // case a plain flushSave() would early-return on !isDirty() and leave
    // the external version on disk. force guarantees mine reaches disk.
    // On failure flushSave sets "Save failed" and the editor stays unsaved.
    conflictDiskContent = null;
    conflictBanner.hidden = true;
    await flushSave({ force: true });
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
      saveGeneration++; // supersede any save still in flight for the old vault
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

  accentSwatches.forEach((btn) => {
    btn.addEventListener("click", async () => {
      const chosen = normalizeAccentTheme(btn.dataset.accentTheme);
      const previousPersisted = persistedAccentTheme;
      applyAccentTheme(chosen);
      try {
        const validated = await invoke<string>("set_accent_theme", { accentTheme: chosen });
        persistedAccentTheme = applyAccentTheme(validated);
      } catch (err) {
        console.error("set_accent_theme failed", err);
        applyAccentTheme(previousPersisted);
      }
    });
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

  // Manual update check only — deliberately no auto-check on startup.
  checkForUpdatesBtn.addEventListener("click", () => void checkForUpdates());
  installUpdateBtn.addEventListener("click", () => void installPendingUpdate());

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
