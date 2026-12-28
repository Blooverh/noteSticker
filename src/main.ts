import { EditorView, basicSetup } from "codemirror";
import { keymap } from "@codemirror/view";
import { indentWithTab } from "@codemirror/commands";
import { EditorSelection, EditorState } from "@codemirror/state";
import { markdown } from "@codemirror/lang-markdown";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getVersion } from "@tauri-apps/api/app";
import { ask, open as openDialog } from "@tauri-apps/plugin-dialog";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";

import {
  collapsedEntryLabels,
  debounce,
  filterNotes,
  formatModified,
  normalizeAccentTheme,
  normalizeEditorFontSize,
  sortNotes,
  toSafeFilename,
  wordCount,
  type AccentTheme,
  type NoteSummary,
  type ResolvedSettings,
} from "./lib/notes";
import {
  buildNewFileName,
  formatFileTypeLabel,
  parseFileTypeOptions,
  type FileTypeOption,
} from "./lib/fileTypes";
import { renderPreview } from "./lib/preview";
import {
  previewRestoreAfterPdfOnOpen,
  shouldRestorePreviewAfterPdf,
  shouldSyncPreviewAfterContentSwap,
  type PreviewLayoutMode,
} from "./lib/previewRestore";
import { classifyExternalChange } from "./lib/externalChange";
import { detectCheckbox, findTaskCheckboxes } from "./lib/lineCommand";
import {
  formatVaultDisplayPath,
  normalizeVaultFolderName,
} from "./lib/vaultPath";
import {
  downloadProgressText,
  formatUpdateAvailableText,
  formatUpdateNotificationMessage,
  formatUpToDateText,
  shouldShowUpdateNotification,
} from "./lib/updates";
import {
  DEFAULT_SETTINGS_CATEGORY,
  SETTINGS_CATEGORIES,
  resolveCategoryNavigation,
  resolveCommandGroups,
  type SettingsCategoryIcon,
  type SettingsCategoryId,
  type ShortcutPlatform,
} from "./lib/settingsCatalog";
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
// Shared controls exist twice: once in the settings panel and once in
// the Advanced Options modal. They are wired and synced through classes
// (never duplicated ids) so both copies always mirror each other.
const vaultPathEls = Array.from(document.querySelectorAll<HTMLElement>(".vault-path"));
const autostartToggles = Array.from(
  document.querySelectorAll<HTMLInputElement>(".autostart-toggle"),
);
const alwaysOnTopToggles = Array.from(
  document.querySelectorAll<HTMLInputElement>(".always-on-top-toggle"),
);
const checkForUpdatesBtns = Array.from(
  document.querySelectorAll<HTMLButtonElement>(".check-for-updates-btn"),
);
const installUpdateBtns = Array.from(
  document.querySelectorAll<HTMLButtonElement>(".install-update-btn"),
);
const updateStatusEls = Array.from(document.querySelectorAll<HTMLElement>(".update-status"));
const createVaultBtns = Array.from(
  document.querySelectorAll<HTMLButtonElement>(".create-vault-btn"),
);
const updateNotificationEl = el<HTMLElement>("update-notification");
const updateNotificationMessageEl = el<HTMLElement>("update-notification-message");
const updateNotificationStatusEl = el<HTMLElement>("update-notification-status");
const updateNotificationInstallBtn = el<HTMLButtonElement>("update-notification-install");
const updateNotificationDismissBtn = el<HTMLButtonElement>("update-notification-dismiss");
const updateNotificationCloseBtn = el<HTMLButtonElement>("update-notification-close");
const pinNoteBtn = el<HTMLButtonElement>("pin-note");
const previewToggleBtn = el<HTMLButtonElement>("preview-toggle");
const splitToggleBtn = el<HTMLButtonElement>("split-preview-toggle");
const editorAreaEl = el<HTMLElement>("editor-area");
const emptyStateEl = el<HTMLElement>("empty-state");
const emptyStateTitleEl = el<HTMLElement>("empty-state-title");
const emptyStateMessageEl = el<HTMLElement>("empty-state-message");
const emptyStateErrorEl = el<HTMLElement>("empty-state-error");
const unsupportedStateEl = el<HTMLElement>("unsupported-state");
const unsupportedStateMessageEl = el<HTMLElement>("unsupported-state-message");
const emptyCreateBtn = el<HTMLButtonElement>("empty-create");
const emptyImportBtn = el<HTMLButtonElement>("empty-import");
const emptyPdfBtn = el<HTMLButtonElement>("empty-pdf");
const newNoteBtn = el<HTMLButtonElement>("new-note");
const newFileModal = el<HTMLElement>("new-file-modal");
const newFileForm = el<HTMLFormElement>("new-file-form");
const newFileNameInput = el<HTMLInputElement>("new-file-name");
const newFileTypeSelect = el<HTMLSelectElement>("new-file-type");
const newFileErrorEl = el<HTMLElement>("new-file-error");
const newFileCancelBtn = el<HTMLButtonElement>("new-file-cancel");
const newFileCreateBtn = el<HTMLButtonElement>("new-file-create");
const newVaultModal = el<HTMLElement>("new-vault-modal");
const newVaultForm = el<HTMLFormElement>("new-vault-form");
const newVaultParentPathEl = el<HTMLElement>("new-vault-parent-path");
const newVaultNameInput = el<HTMLInputElement>("new-vault-name");
const newVaultErrorEl = el<HTMLElement>("new-vault-error");
const newVaultCancelBtn = el<HTMLButtonElement>("new-vault-cancel");
const newVaultCreateBtn = el<HTMLButtonElement>("new-vault-create");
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
const sidebarToggleBtn = el<HTMLButtonElement>("sidebar-toggle");
const searchToggleBtn = el<HTMLButtonElement>("search-toggle");
const settingsPanel = el<HTMLDetailsElement>("settings-panel");
const accentSwatches = document.querySelectorAll<HTMLButtonElement>(".accent-swatch");
const editorFontSizeSliders = Array.from(
  document.querySelectorAll<HTMLInputElement>(".editor-font-size-slider"),
);
const editorFontSizeValueEls = Array.from(
  document.querySelectorAll<HTMLElement>(".editor-font-size-value"),
);
const advancedOptionsOpenBtn = el<HTMLButtonElement>("advanced-options-open");
const advancedOptionsModal = el<HTMLElement>("advanced-options-modal");
const advancedOptionsCloseBtn = el<HTMLButtonElement>("advanced-options-close");
const settingsCategoryNav = el<HTMLElement>("advanced-options-nav");
const settingsContentEl = el<HTMLElement>("advanced-options-content");
const settingsPanes = Array.from(
  document.querySelectorAll<HTMLElement>("[data-settings-pane]"),
);
const commandGroupsEl = el<HTMLElement>("advanced-commands-groups");
const aboutVersionEl = el<HTMLElement>("advanced-about-version");
const statusbarCommandsLink = el<HTMLAnchorElement>("statusbar-commands-link");

let notes: NoteSummary[] = [];
// Vault-RELATIVE path (forward slashes) of the open note — the unique
// entry identity (`relativePath`), NOT merely the basename. For root
// notes it equals the basename, so root behaviour is unchanged. Despite
// the name, every backend invoke below receives this relative path in
// its existing `filename`/`oldFilename` argument.
let currentFilename: string | null = null;
// Full absolute vault path of THIS window (from get_settings / the
// resolved set_vault return), retained verbatim — never read back from
// the shortened .vault-path display text in Advanced Options. Used only
// to build absolute paths for sidebar PDFs.
let currentVaultPath = "";
// Unsupported-file pane state: vault-relative path + basename of the
// clicked `file` entry while its pane is showing. Visibility itself is
// owned by syncNotePaneVisibility(); the note/PDF underneath stay loaded.
let unsupportedRelativePath: string | null = null;
let unsupportedFileName: string | null = null;
let savedContent = "";
type PreviewLayout = PreviewLayoutMode;
let previewLayout: PreviewLayout = "edit";
// Bumped whenever a preview render starts or the layout changes, so a
// stale async render can detect it has been superseded and drop itself.
let previewRenderSeq = 0;
// Remembered-restore flag, deliberately separate from previewLayout:
// while a PDF is open the underlying layout stays "edit" (PDF and
// preview/split are mutually exclusive), but a PDF opened from full
// preview sets this so that opening a note next closes the PDF and
// restores full preview. It is captured only when a PDF opens from
// the no-PDF state (see previewRestoreAfterPdfOnOpen), cleared by
// every closePdf() (manual closes and preview/split toggles alike),
// and consumed only in openNote(), which captures it *before*
// calling closePdf(). closePdf() itself never restores the layout.
let restorePreviewAfterPdf = false;
// Bumped on every openNote() entry, mirroring previewRenderSeq /
// pdfRenderSeq, so a superseded note switch (e.g. rapid A→B→C
// sidebar clicks whose reads settle out of order) can detect that a
// fresher open has taken over and drop itself instead of painting
// stale content or a stale preview restore over it.
let openNoteSeq = 0;

// Selector for GFM task-list checkboxes in the rendered preview, and
// the checked state each such checkbox had when it was rendered (or
// was last successfully toggled through the preview), keyed by DOM
// node. The click handler compares the source against this recorded
// state rather than `input.checked` at click time: browsers flip a
// checkbox's `checked` as part of click activation, so the value seen
// inside a click handler is the post-activation one, not the rendered
// one. Recording it at render time (and updating it after a
// successful toggle, before the debounced/full re-render replaces
// the node) keeps rapid successive clicks on the same node valid.
const PREVIEW_TASK_CHECKBOX_SELECTOR = 'li input[type="checkbox"]';
const previewCheckboxChecked = new WeakMap<HTMLInputElement, boolean>();

// Session-only preview heading folds, independent of the editor's
// CodeMirror folds. Keys are deterministic across preview re-renders
// for unchanged headings (see collectPreviewHeadings), so a folded
// section stays folded while typing in split view; editing a
// heading's text changes its key and it may lose its fold state.
const previewFoldedKeys = new Set<string>();
const PREVIEW_FOLD_TOGGLE_SELECTOR = ".preview-fold-toggle";
const PREVIEW_FOLD_HIDDEN_CLASS = "preview-fold-hidden";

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
let autostartEnabled = false;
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
const SIDEBAR_MIN_WIDTH = 200;
const SIDEBAR_MAX_WIDTH = 520;
let sidebarWidth = 262;
// Collapsed-rail state (persisted via `set_sidebar_collapsed`). The
// persisted expanded width above is untouched by collapsing.
let sidebarCollapsed = false;

let persistedAccentTheme: AccentTheme = "yellow";
let persistedEditorFontSize = 15;
// Guards the slider's `change` handler against overlapping persists:
// a change arriving while a persist is in flight is ignored (the
// `input` handler has already shown it live, and the in-flight
// completion re-applies the backend value); sequential changes after
// completion persist normally.
let editorFontSizePersistInFlight = false;

// --- New file modal state ---
// Supported types are fetched lazily on first open and cached; failed
// fetches are not cached so the next open retries.
let supportedFileTypes: FileTypeOption[] | null = null;
let supportedFileTypesRequest: Promise<FileTypeOption[]> | null = null;
let newFileModalSeq = 0;
let newFileSubmitting = false;
let newFileModalOpener: HTMLElement | null = null;

// --- Create new vault modal state ---
let newVaultModalSeq = 0;
let newVaultSubmitting = false;
let newVaultModalOpener: HTMLElement | null = null;
let newVaultParentPath = "";
let newVaultPickerOpen = false;

// --- In-app updater state (manual checks + silent startup check). ---
// Holds the Update announced by the last successful check, so the Install
// buttons can downloadAndInstall it later. The Rust-side resource is closed
// when a new check supersedes it (see runUpdateCheck).
let pendingUpdate: Update | null = null;
let updateCheckInFlight = false;
let updateInstallInFlight = false;
// Session-level state for the lower-right update notification.
// `offered` latches only when the silent startup check finds an available
// update (manual checks never raise the notification); `dismissed` hides
// it for the rest of the session without clearing pendingUpdate, so the
// Settings / Advanced Options Install buttons keep working.
let updateNotificationOffered = false;
let updateNotificationDismissed = false;

/** Basename of a vault-relative path (forward slashes; backslashes tolerated). */
function entryBasename(relativePath: string): string {
  return relativePath.split(/[\\/]/).pop() ?? relativePath;
}

/** Lowercase extension of a note path without the dot; defaults to "md". */
function noteExtensionFromRelativePath(relativePath: string): string {
  const base = entryBasename(relativePath);
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return "md";
  const extension = base.slice(dot + 1).toLowerCase();
  return /^[a-z0-9]+$/.test(extension) ? extension : "md";
}

/** Basename without its actual trailing extension — the rename input shows only this stem. */
function noteStemFromRelativePath(relativePath: string): string {
  const base = entryBasename(relativePath);
  const suffix = `.${noteExtensionFromRelativePath(relativePath)}`;
  return base.toLowerCase().endsWith(suffix)
    ? base.slice(0, -suffix.length)
    : base;
}

/** Absolute path for a vault entry: current vault (trailing separators
 *  trimmed) + "/" + relative path. Falls back to the relative path alone
 *  if the vault path has not been loaded yet. */
function joinVaultRelativePath(relativePath: string): string {
  const base = currentVaultPath.replace(/[\\/]+$/, "");
  return base ? `${base}/${relativePath}` : relativePath;
}

/** First note-kind entry in list order (pinned-first sorted), if any. */
function firstNoteEntry(entries: NoteSummary[]): NoteSummary | undefined {
  return entries.find((n) => n.kind === "note");
}

function applyAccentTheme(theme: unknown): AccentTheme {
  const normalized = normalizeAccentTheme(theme);
  document.documentElement.dataset.accentTheme = normalized;
  accentSwatches.forEach((btn) => {
    btn.setAttribute("aria-pressed", String(btn.dataset.accentTheme === normalized));
  });
  return normalized;
}

// Single writer for the editor/preview font size: the CSS variable
// (--editor-font-size, consumed by both the CodeMirror editor and the
// preview), the slider position, and the value label all move together.
function applyEditorFontSize(size: unknown): number {
  const normalized = normalizeEditorFontSize(size);
  document.documentElement.style.setProperty("--editor-font-size", `${normalized}px`);
  editorFontSizeSliders.forEach((slider) => {
    slider.value = String(normalized);
  });
  editorFontSizeValueEls.forEach((label) => {
    label.textContent = `${normalized}px`;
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
// syncNotePaneVisibility(). Every close clears the remembered
// preview-restore flag (manual pane/toolbar closes land in edit
// layout on the current note; toggle-initiated closes consume it the
// same way, so no double-restore can follow). The one caller that
// must restore preview — openNote — captures the flag before calling
// closePdf() and restores explicitly afterwards.
function closePdf(): void {
  disposePdfDocument();
  pdfOpen = false;
  restorePreviewAfterPdf = false;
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
// commitLoadedPdf: after a successful load). Presenting the pane clears
// any unsupported-file pane showing over it; callers route the resulting
// visibility through syncNotePaneVisibility().
function presentPdfPane(path: string): void {
  clearUnsupportedFile();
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

// Shared path-based PDF loader (toolbar flow after the dialog picks a
// file, and sidebar PDF clicks with a vault-absolute path): force plain
// edit layout (PDF and preview/split are mutually exclusive), dispose
// any prior document, and show the pane immediately with its in-pane
// loading status. Presenting clears any unsupported-file pane and, via
// syncNotePaneVisibility(), shows the note pane — beside the open note
// if there is one, or PDF-only if not — without closing/switching the
// current note. On failure the pane stays open with its status error,
// exactly as the toolbar flow has always behaved. Opening from full
// preview (and only from the no-PDF state) remembers that preview —
// the PDF then sits in the underlying "edit" layout in place of the
// hidden markdown preview, and opening a note restores it; a
// PDF→PDF replace preserves the flag instead of recapturing it.
// The toolbar dialog flow reaches here only after a file is picked,
// so cancelling that dialog still sets no flag and changes nothing.
async function openPdfFromPath(path: string): Promise<void> {
  restorePreviewAfterPdf = previewRestoreAfterPdfOnOpen({
    pdfWasOpen: pdfOpen,
    layout: previewLayout,
    remembered: restorePreviewAfterPdf,
  });
  setPreviewLayout("edit");
  disposePdfDocument();
  presentPdfPane(path);
  syncNotePaneVisibility();
  setPdfStatus("Loading PDF…");

  const seq = ++pdfRenderSeq;
  try {
    const loaded = await loadPdfDocument(path, seq);
    if (!loaded) return; // superseded (pane closed/replaced while loading)
    commitLoadedPdf(loaded, path);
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
  await openPdfFromPath(selected);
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

/**
 * Ctrl/Cmd+L (`Mod-l`) inside the editor, acting on the line containing
 * the main selection head:
 *
 * - GFM task-list checkbox line: toggle only the inner character (` ` ->
 *   `x`, `x`/`X` -> ` `) via a one-character dispatch, so undo works and
 *   the update listener marks the note dirty/autosaves as for any edit
 *   (during a pending conflict it likewise refuses to schedule the save).
 *   The current selection is carried through unchanged.
 * - Any other line: select the whole line (anchor at line start, head at
 *   line end, newline excluded); focus stays in the editor.
 *
 * Repeated presses on a checkbox line toggle back and forth. Multi-line
 * selections act on the head's line only.
 */
function selectLineOrToggleCheckbox(view: EditorView): boolean {
  const { state } = view;
  const line = state.doc.lineAt(state.selection.main.head);
  const checkbox = detectCheckbox(line.text);
  if (checkbox) {
    const from = line.from + checkbox.innerOffset;
    view.dispatch({
      changes: { from, to: from + 1, insert: checkbox.toggledChar },
      selection: state.selection,
    });
    return true;
  }
  view.dispatch({
    selection: EditorSelection.range(line.from, line.to),
  });
  return true;
}

const editorView = new EditorView({
  parent: editorEl,
  state: EditorState.create({
    doc: "",
    extensions: [
      // Tab/Shift-Tab indent inside the editor instead of moving focus
      // out of it; listed first so this keymap takes precedence.
      keymap.of([indentWithTab]),
      // Ctrl/Cmd+L: select the current line, or toggle its checkbox.
      // Editor-scoped keymap (fires only with editor focus, never from
      // search/settings inputs), listed before basicSetup so it takes
      // precedence over basicSetup's bindings.
      keymap.of([{ key: "Mod-l", run: selectLineOrToggleCheckbox }]),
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

// Swap editor fold markers to user-requested +/- glyphs: "-"
// when expanded (click to collapse), "+" when folded (click to
// expand). CodeMirror renders chevrons (earlier builds of this
// helper swapped in triangles), but the open chevron's ink sits
// high in its em box, so optically offsetting it proved unreliable;
// plus/minus ink is centred on the math axis (~0.25em above
// baseline), the same alignment band that worked before, so "+/-"
// align with the existing baseline-strut rules by construction, no
// offset needed. The cm-fold-open/cm-fold-closed classes are kept
// (harmless, may aid debugging); no CSS rule consumes them now.
// CodeMirror recreates gutter markers as the viewport scrolls/edits,
// so a MutationObserver on childList additions (attributes off, so
// our own class changes cannot retrigger it) tags each new marker.
// Loop safety: textContent is written only when it differs from the
// canonical "+/-" glyph; the resulting text-node addition is
// ignored by the callback (non-Element nodes), and class changes
// are made only when the tag is not already correct.
function tagEditorFoldMarker(span: Element): void {
  const text = span.textContent;
  const isOpen = text === "⌄" || text === "▾" || text === "-";
  const isClosed = text === "›" || text === "▸" || text === "+";
  if (!isOpen && !isClosed) return;
  const canonical = isOpen ? "-" : "+";
  if (text !== canonical) span.textContent = canonical;
  const ownClass = isOpen ? "cm-fold-open" : "cm-fold-closed";
  const otherClass = isOpen ? "cm-fold-closed" : "cm-fold-open";
  if (!span.classList.contains(ownClass)) span.classList.add(ownClass);
  if (span.classList.contains(otherClass)) span.classList.remove(otherClass);
}

function tagEditorFoldMarkersIn(root: Node): void {
  if (!(root instanceof Element)) return;
  if (root.matches(".cm-foldGutter span")) tagEditorFoldMarker(root);
  root
    .querySelectorAll(".cm-foldGutter span")
    .forEach((span) => tagEditorFoldMarker(span));
}

editorView.dom
  .querySelectorAll(".cm-foldGutter span")
  .forEach((span) => tagEditorFoldMarker(span));
// Unnamed: the observer lives as long as it observes editorView.dom
// (the editor's lifetime), and needs no disconnect.
new MutationObserver((mutations) => {
  for (const mutation of mutations) {
    mutation.addedNodes.forEach((node) => tagEditorFoldMarkersIn(node));
  }
}).observe(editorView.dom, {
  childList: true,
  subtree: true,
  attributes: false,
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
  // autosave, Ctrl+S, and the pre-save paths in open/create/rename
  // must not preempt that choice by overwriting disk. "Save Current" is the
  // one path that clears the conflict first and then calls with force.
  // Returning false lets callers that check the result abort (no switch,
  // no rename) instead of silently saving current over disk.
  // The status makes the block visible rather than a silent no-op (e.g.
  // Ctrl+S pressed during a genuine conflict).
  if (conflictDiskContent !== null) {
    setStatus("Resolve the conflict first");
    return false;
  }
  // `force` (explicit "Save Current") writes even when editor === savedContent,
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

// Clears the unsupported-file pane state (visibility itself follows via
// syncNotePaneVisibility, which every caller routes through).
function clearUnsupportedFile(): void {
  unsupportedRelativePath = null;
  unsupportedFileName = null;
}

// Shows the unsupported-file pane for a clicked `file` entry. The open
// note/PDF underneath are deliberately NOT unloaded (currentFilename and
// pdfOpen are untouched), so returning to them is instant.
function showUnsupportedEntry(entry: NoteSummary): void {
  unsupportedRelativePath = entry.relativePath;
  unsupportedFileName = entryBasename(entry.relativePath);
  syncNotePaneVisibility();
}

// Single writer for note-pane / unsupported-pane / empty-state /
// PDF-only visibility. Invariants: the unsupported pane, when showing,
// replaces BOTH the note pane and the empty state; otherwise the note
// pane is shown iff a note is open or a PDF is open
// (`currentFilename !== null || pdfOpen`); the empty state is visible
// exactly when both the note pane and the unsupported pane are hidden.
// Every caller that changes currentFilename, pdfOpen, or the
// unsupported state routes through here (refreshList, openNote,
// deleteCurrent, closePdf, commitLoadedPdf, vault-change handling via
// refreshList/openNote, init) instead of assigning `hidden` directly.
// Entering/leaving PDF-only changes the width pages render at, so a
// transition with a loaded document schedules a (debounced,
// seq-guarded) re-render; commitLoadedPdf cancels that schedule
// because it renders explicitly right after.
function syncNotePaneVisibility(): void {
  const pdfOnly = isPdfOnly();
  const showUnsupported = unsupportedRelativePath !== null;
  const showNotePane =
    !showUnsupported && (currentFilename !== null || pdfOpen);
  notePaneEl.hidden = !showNotePane;
  unsupportedStateEl.hidden = !showUnsupported;
  if (showUnsupported) {
    const name =
      unsupportedFileName ??
      entryBasename(unsupportedRelativePath as string);
    unsupportedStateMessageEl.textContent = `${name} — NoteSticker cannot open these files.`;
  }
  notePaneEl.classList.toggle("pdf-only", pdfOnly);
  syncEmptyState();
  if (pdfOnly !== pdfOnlyVisible) {
    pdfOnlyVisible = pdfOnly;
    if (pdfOpen && pdfDoc) schedulePdfRender();
  }
}

// Single writer for the empty state itself. Invariant: the empty state
// is visible exactly when BOTH the note pane and the unsupported pane
// are hidden (including PDF-only, where the note pane is shown hosting
// only the PDF, and unsupported-showing, where the unsupported pane
// replaces both). Called by syncNotePaneVisibility after it sets
// `notePaneEl.hidden` / `unsupportedStateEl.hidden`. Also owns the
// dynamic copy (empty vault vs. notes-but-none-open) and clears any
// stale import/PDF error whenever the empty state hides.
function syncEmptyState(): void {
  const showEmpty = notePaneEl.hidden && unsupportedStateEl.hidden;
  emptyStateEl.hidden = !showEmpty;
  if (!showEmpty) {
    setEmptyStateError(null);
    return;
  }
  if (notes.length === 0) {
    emptyStateTitleEl.textContent = "No notes yet";
    emptyStateMessageEl.textContent =
      "Create your first file, import an existing Markdown file into this vault, or open a PDF from your computer to view it for this session.";
  } else {
    emptyStateTitleEl.textContent = "No note open";
    emptyStateMessageEl.textContent =
      "Select a file from the list, or create a new one. You can also import an existing Markdown file or open a PDF from your computer to view it for this session.";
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
    // If the unsupported entry vanished from the vault (deleted/moved
    // externally, or a different vault), its pane has nothing to show.
    if (
      unsupportedRelativePath !== null &&
      !notes.some((n) => n.relativePath === unsupportedRelativePath)
    ) {
      clearUnsupportedFile();
    }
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

  if (!opts.keepSelection && currentFilename && !notes.some((n) => n.relativePath === currentFilename)) {
    currentFilename = null;
  }
  if (!opts.keepSelection) syncNotePaneVisibility();
}

/** Small meta badge shown for every entry: MD for notes, DIR for
 *  directories, PDF for PDFs, otherwise the sanitized uppercase
 *  extension or FILE when extensionless. */
function entryTypeBadgeLabel(entry: NoteSummary): string {
  if (entry.kind === "note") return "MD";
  if (entry.kind === "directory") return "DIR";
  const sanitized = (entry.extension ?? "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
  return sanitized || "FILE";
}

// Single click dispatch per sidebar card, routed on entry kind. Notes go
// through the normal openNote guards; PDFs open by absolute vault path
// without closing/switching the current note; directories open a new
// window for that subdir as vault (pane unchanged on failure); any
// other file shows the unsupported pane over the untouched note/PDF.
async function handleEntryClick(entry: NoteSummary): Promise<void> {
  switch (entry.kind) {
    case "note":
      await openNote(entry.relativePath);
      return;
    case "pdf":
      await openPdfFromPath(joinVaultRelativePath(entry.relativePath));
      return;
    case "directory":
      try {
        await invoke("open_vault_window", { relativePath: entry.relativePath });
      } catch (err) {
        console.error("open_vault_window failed", err);
        if (currentFilename) setStatus("Could not open folder");
      }
      return;
    default:
      showUnsupportedEntry(entry);
      return;
  }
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

  const labels = collapsedEntryLabels(visible);
  for (const [index, entry] of visible.entries()) {
    const btn = document.createElement("button");
    btn.type = "button";
    const isActive = entry.kind === "note" && entry.relativePath === currentFilename;
    const isPinned = entry.kind === "note" && entry.pinned;
    btn.className = `note-item${isActive ? " active" : ""}${isPinned ? " pinned" : ""}`;
    btn.dataset.collapsedLabel = labels[index] ?? "";
    btn.dataset.kind = entry.kind;
    // Full vault-relative path identifies every entry (tooltip +
    // accessible name), in expanded cards and as the collapsed hover.
    btn.title = entry.relativePath;
    btn.setAttribute("aria-label", entry.relativePath);

    const title = document.createElement("span");
    title.className = "note-title";
    title.textContent = entry.title;

    const meta = document.createElement("span");
    meta.className = "note-meta";
    const date = document.createElement("span");
    date.textContent = formatModified(entry.modified);
    meta.appendChild(date);
    const badge = document.createElement("span");
    badge.className = "entry-type-badge";
    badge.textContent = entryTypeBadgeLabel(entry);
    meta.appendChild(badge);
    if (isPinned) {
      const icon = document.createElement("span");
      icon.className = "pinned-icon";
      icon.title = "Pinned";
      icon.setAttribute("role", "img");
      icon.setAttribute("aria-label", "Pinned");
      // Static pin glyph (same paths as the toolbar pin button in
      // index.html); built with createElementNS so no note data ever
      // enters the markup as HTML. Colour comes from .pinned-icon CSS
      // via stroke="currentColor", as with the other toolbar icons.
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("xmlns", "http://www.w3.org/2000/svg");
      svg.setAttribute("width", "14");
      svg.setAttribute("height", "14");
      svg.setAttribute("viewBox", "0 0 24 24");
      svg.setAttribute("fill", "none");
      svg.setAttribute("stroke", "currentColor");
      svg.setAttribute("stroke-width", "2");
      svg.setAttribute("stroke-linecap", "round");
      svg.setAttribute("stroke-linejoin", "round");
      svg.setAttribute("aria-hidden", "true");
      svg.setAttribute("focusable", "false");
      svg.classList.add("pinned-pin");
      for (const d of [
        "M12 17v5",
        "M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1z",
      ]) {
        const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
        path.setAttribute("d", d);
        svg.appendChild(path);
      }
      icon.appendChild(svg);
      meta.appendChild(icon);
    }

    btn.append(title);
    btn.append(meta);
    btn.addEventListener("click", () => void handleEntryClick(entry));
    noteListEl.appendChild(btn);
  }
}

async function openNote(relativePath: string): Promise<void> {
  // Every entry supersedes any still-in-flight earlier open: after each
  // await below, a stale sequence means a fresher click owns the
  // editor/preview now and this call must not paint (or restore) over it.
  const openSeq = ++openNoteSeq;
  if (relativePath === currentFilename) {
    // Already open underneath: if the unsupported pane is showing over
    // it, simply clear that pane and reveal the note — no reload, no
    // dirty-flush, editor remains exactly as it was.
    const hadUnsupportedFile = unsupportedRelativePath !== null;
    if (hadUnsupportedFile) clearUnsupportedFile();
    // Clicking the current note while a PDF opened from full preview
    // covers it returns to that note's preview: capture the remembered
    // flag first (closePdf clears it), close the PDF — which also
    // bumps pdfRenderSeq, superseding any in-flight PDF load — then
    // re-enter full preview, re-rendering the still-loaded note. A PDF
    // opened from edit/split has no flag set, so this path stays a
    // no-op beside the PDF exactly as before.
    if (shouldRestorePreviewAfterPdf({ remembered: restorePreviewAfterPdf, pdfOpen })) {
      closePdf();
      await enterPreviewLayout("preview");
      return;
    }
    if (hadUnsupportedFile) {
      syncNotePaneVisibility();
      if (previewLayout !== "preview") editorView.focus();
    }
    return;
  }
  // Switching away with a conflict pending would have to guess: flushing
  // keeps mine over the disk version, skipping the flush loses typing.
  // Block the switch until the user chooses; neither version is lost.
  // (Blocked here, the PDF and its remembered-preview flag stay put:
  // nothing below — including the restore — has run yet.)
  if (conflictDiskContent !== null) {
    setStatus("Resolve the conflict first");
    return;
  }
  if (currentFilename && isDirty()) {
    const ok = await flushSave();
    if (!ok || openSeq !== openNoteSeq) return;
  }
  try {
    const content = await invoke<string>("read_note", { filename: relativePath });
    if (openSeq !== openNoteSeq) return; // superseded while reading
    // Capture the preview-restore decision only now, at commit time:
    // a manual PDF close during the flush/read above cleared the flag
    // (no restore), while a PDF→PDF replace preserved it. Blocked or
    // failed opens above never reach here, so the PDF stays open.
    const restorePreview = shouldRestorePreviewAfterPdf({
      remembered: restorePreviewAfterPdf,
      pdfOpen,
    });
    currentFilename = relativePath;
    clearUnsupportedFile();
    saveGeneration++; // supersede any save still in flight for the old note
    savedContent = content;
    conflictDiskContent = null;
    conflictBanner.hidden = true;
    // Consumes the remembered flag (closePdf clears it) and supersedes
    // any in-flight PDF load via pdfRenderSeq. Synchronous with the
    // setEditorContent below, so no intermediate layout ever paints.
    // Without the flag the PDF is untouched and the new note simply
    // loads beside it, exactly as opening from edit mode always did.
    if (restorePreview) closePdf();
    setEditorContent(content);
    filenameInput.value = noteStemFromRelativePath(relativePath);
    syncNotePaneVisibility(); // exiting PDF-only (if any) schedules a PDF re-render
    updatePinButton();
    updateWordCount();
    setStatus("Saved");
    renderList();
    void invoke("set_last_opened", { filename: relativePath }).catch(() => undefined);
    // The preview pane must follow the swap in every non-edit layout:
    // full preview re-renders the new note (the editor listener alone
    // never re-renders there), split renders it now instead of leaving
    // the previous note up until the debounce fires, and a restored
    // preview re-enters full-preview layout first (its underlying
    // layout was "edit" under the PDF, which refreshPreview alone
    // would refuse to paint). Edit mode paints nothing, as before.
    if (restorePreview) {
      await enterPreviewLayout("preview");
    } else {
      await syncPreviewAfterContentSwap();
    }
    if (openSeq !== openNoteSeq) return; // superseded while rendering
    if (previewLayout !== "preview") editorView.focus();
  } catch (err) {
    console.error("read_note failed", err);
    setStatus("Could not open note");
  }
}

function updatePinButton() {
  const current = notes.find((n) => n.relativePath === currentFilename);
  const pinned = current?.pinned ?? false;
  pinNoteBtn.setAttribute("aria-pressed", String(pinned));
  pinNoteBtn.setAttribute("aria-label", pinned ? "Unpin note" : "Pin note");
  pinNoteBtn.title = pinned ? "Unpin this note" : "Pin this note to the top of the list";
}

// --- New file modal flow ---

function errorDetailText(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === "string" && err) return err;
  return "";
}

function setNewFileError(message: string | null): void {
  newFileErrorEl.textContent = message ?? "";
  newFileErrorEl.hidden = message === null;
}

function setNewFileBusy(busy: boolean): void {
  newFileSubmitting = busy;
  newFileCreateBtn.disabled =
    busy || supportedFileTypes === null || supportedFileTypes.length === 0;
  newFileCancelBtn.disabled = busy;
  newFileCreateBtn.textContent = busy ? "Creating…" : "Create";
}

function resetNewFileForm(): void {
  newFileSubmitting = false;
  newFileNameInput.value = "";
  newFileTypeSelect.textContent = "";
  newFileTypeSelect.disabled = true;
  newFileCancelBtn.disabled = false;
  newFileCreateBtn.disabled = true;
  newFileCreateBtn.textContent = "Create";
  setNewFileError(null);
}

function populateFileTypeSelect(options: FileTypeOption[]): void {
  newFileTypeSelect.textContent = "";
  for (const option of options) {
    const opt = document.createElement("option");
    opt.value = option.extension;
    opt.textContent = formatFileTypeLabel(option);
    newFileTypeSelect.appendChild(opt);
  }
  newFileTypeSelect.disabled = options.length === 0;
  if (options.length > 0) newFileTypeSelect.value = options[0].extension;
  setNewFileBusy(false);
  setNewFileError(null);
}

function loadSupportedFileTypes(): Promise<FileTypeOption[]> {
  if (!supportedFileTypesRequest) {
    supportedFileTypesRequest = invoke<unknown>("supported_file_types")
      .then((result) => {
        const options = parseFileTypeOptions(result);
        if (options.length === 0) {
          throw new Error("No supported file types are available.");
        }
        supportedFileTypes = options;
        return options;
      })
      .finally(() => {
        supportedFileTypesRequest = null;
      });
  }
  return supportedFileTypesRequest;
}

function isVisibleElement(element: HTMLElement | null): element is HTMLElement {
  return (
    element !== null &&
    element.isConnected &&
    !element.closest("[hidden]") &&
    element.getClientRects().length > 0
  );
}

function restoreFocusAfterModal(opener: HTMLElement | null): void {
  if (isVisibleElement(opener)) {
    opener.focus();
    return;
  }
  if (!notePaneEl.hidden && previewLayout !== "preview") {
    editorView.focus();
    return;
  }
  newNoteBtn.focus();
}

async function openNewFileModal(opener?: HTMLElement): Promise<void> {
  if (conflictDiskContent !== null) {
    setStatus("Resolve the conflict first");
    return;
  }
  if (!advancedOptionsModal.hidden) return;
  if (!newFileModal.hidden) return;
  const active = document.activeElement;
  newFileModalOpener =
    opener ?? (active instanceof HTMLElement ? active : null);
  newFileModalSeq++;
  const seq = newFileModalSeq;
  resetNewFileForm();
  newFileModal.hidden = false;
  newFileNameInput.focus();
  if (supportedFileTypes) {
    populateFileTypeSelect(supportedFileTypes);
    return;
  }
  try {
    const options = await loadSupportedFileTypes();
    if (newFileModal.hidden || seq !== newFileModalSeq) return;
    populateFileTypeSelect(options);
  } catch (err) {
    console.error("supported_file_types failed", err);
    if (newFileModal.hidden || seq !== newFileModalSeq) return;
    const detail = errorDetailText(err);
    setNewFileError(
      detail ? `Could not load file types: ${detail}` : "Could not load file types.",
    );
    newFileTypeSelect.disabled = true;
    newFileCreateBtn.disabled = true;
  }
}

function closeNewFileModal(opts: { restoreFocus?: boolean } = {}): void {
  if (newFileModal.hidden) return;
  newFileModal.hidden = true;
  newFileModalSeq++;
  resetNewFileForm();
  const opener = newFileModalOpener;
  newFileModalOpener = null;
  if (opts.restoreFocus !== false) restoreFocusAfterModal(opener);
}

function trapNewFileModalFocus(event: KeyboardEvent): void {
  const focusable = Array.from(
    newFileModal.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  ).filter(isVisibleElement);
  if (focusable.length === 0) {
    event.preventDefault();
    return;
  }
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  const active = document.activeElement;
  const inside = active instanceof Node && newFileModal.contains(active);
  if (event.shiftKey) {
    if (!inside || active === first) {
      event.preventDefault();
      last.focus();
    }
  } else if (!inside || active === last) {
    event.preventDefault();
    first.focus();
  }
}

async function submitNewFileModal(): Promise<void> {
  if (newFileModal.hidden || newFileSubmitting) return;
  if (conflictDiskContent !== null) {
    setNewFileError("Resolve the conflict first");
    setStatus("Resolve the conflict first");
    return;
  }
  const options = supportedFileTypes;
  const extension = newFileTypeSelect.value;
  if (!options || !extension || newFileTypeSelect.disabled) {
    setNewFileError("File types are not available. Close and reopen this dialog.");
    return;
  }
  const safeName = buildNewFileName(newFileNameInput.value, extension, options);
  if (!safeName) {
    setNewFileError("Enter a valid file name.");
    newFileNameInput.focus();
    return;
  }
  setNewFileError(null);
  const seq = newFileModalSeq;
  setNewFileBusy(true);
  if (currentFilename && isDirty()) {
    const saved = await flushSave();
    if (newFileModal.hidden || seq !== newFileModalSeq) return;
    if (!saved) {
      setNewFileBusy(false);
      setNewFileError(
        conflictDiskContent !== null
          ? "Resolve the conflict first"
          : "Could not save the current note. Try again.",
      );
      return;
    }
  }
  if (conflictDiskContent !== null) {
    setNewFileBusy(false);
    setNewFileError("Resolve the conflict first");
    return;
  }
  let relativePath: string;
  try {
    relativePath = await invoke<string>("create_file", { filename: safeName });
  } catch (err) {
    console.error("create_file failed", err);
    setNewFileBusy(false);
    const detail = errorDetailText(err);
    setNewFileError(detail || "Could not create file.");
    return;
  }
  const opener = newFileModalOpener;
  newFileSubmitting = false;
  closeNewFileModal({ restoreFocus: false });
  clearUnsupportedFile();
  currentFilename = null; // force openNote to run for the new file
  await refreshList();
  await openNote(relativePath);
  await refreshList({ keepSelection: true });
  // openNote already synced/restored the preview for the new note;
  // only steal editor focus when the editor is actually showing.
  if (previewLayout !== "preview") editorView.focus();
  else restoreFocusAfterModal(opener);
}

// --- Create new vault modal flow ---

function setNewVaultError(message: string | null): void {
  newVaultErrorEl.textContent = message ?? "";
  newVaultErrorEl.hidden = message === null;
}

function setNewVaultBusy(busy: boolean): void {
  newVaultSubmitting = busy;
  newVaultNameInput.disabled = busy;
  newVaultCreateBtn.disabled = busy;
  newVaultCancelBtn.disabled = busy;
  newVaultCreateBtn.textContent = busy ? "Creating…" : "Create";
}

function restoreFocusAfterNewVaultModal(opener: HTMLElement | null): void {
  if (isVisibleElement(opener)) {
    opener.focus();
    return;
  }
  if (!advancedOptionsModal.hidden) {
    focusAdvancedOptionsDialog();
    return;
  }
  restoreFocusAfterModal(opener);
}

function openNewVaultModal(parentPath: string, opener?: HTMLElement): void {
  if (!newVaultModal.hidden) return;
  const active = document.activeElement;
  newVaultModalOpener =
    opener ?? (active instanceof HTMLElement ? active : null);
  newVaultParentPath = parentPath;
  newVaultModalSeq++;
  newVaultSubmitting = false;
  newVaultNameInput.value = "NoteSticker";
  newVaultNameInput.disabled = false;
  newVaultCreateBtn.disabled = false;
  newVaultCancelBtn.disabled = false;
  newVaultCreateBtn.textContent = "Create";
  setNewVaultError(null);
  newVaultParentPathEl.textContent = parentPath;
  newVaultParentPathEl.title = parentPath;
  newVaultModal.hidden = false;
  newVaultNameInput.focus();
  newVaultNameInput.select();
}

function closeNewVaultModal(opts: { restoreFocus?: boolean } = {}): void {
  if (newVaultModal.hidden) return;
  newVaultModal.hidden = true;
  newVaultModalSeq++;
  newVaultSubmitting = false;
  newVaultParentPath = "";
  const opener = newVaultModalOpener;
  newVaultModalOpener = null;
  if (opts.restoreFocus !== false) restoreFocusAfterNewVaultModal(opener);
}

function trapNewVaultModalFocus(event: KeyboardEvent): void {
  const focusable = Array.from(
    newVaultModal.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  ).filter(isVisibleElement);
  if (focusable.length === 0) {
    event.preventDefault();
    return;
  }
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  const active = document.activeElement;
  const inside = active instanceof Node && newVaultModal.contains(active);
  if (event.shiftKey) {
    if (!inside || active === first) {
      event.preventDefault();
      last.focus();
    }
  } else if (!inside || active === last) {
    event.preventDefault();
    first.focus();
  }
}

async function startCreateVaultFlow(opener: HTMLElement): Promise<void> {
  if (newVaultPickerOpen || !newVaultModal.hidden) return;
  newVaultPickerOpen = true;
  let selected: unknown;
  try {
    selected = await openDialog({
      directory: true,
      multiple: false,
      title: "Choose a folder for your new vault",
    });
  } catch (err) {
    console.error("Choose new vault folder dialog failed", err);
    newVaultPickerOpen = false;
    setStatus("Could not open folder picker");
    return;
  }
  newVaultPickerOpen = false;
  if (typeof selected !== "string" || !selected) return; // picker cancelled
  openNewVaultModal(selected, opener);
}

async function submitNewVaultModal(): Promise<void> {
  if (newVaultModal.hidden || newVaultSubmitting) return;
  const parentPath = newVaultParentPath;
  if (!parentPath) return;
  const name = normalizeVaultFolderName(newVaultNameInput.value);
  if (name === null) {
    setNewVaultError(
      "Enter a valid folder name (no slashes, reserved characters, or trailing dots; 100 characters max).",
    );
    newVaultNameInput.focus();
    newVaultNameInput.select();
    return;
  }
  setNewVaultError(null);
  const seq = newVaultModalSeq;
  setNewVaultBusy(true);
  let resolved: string;
  try {
    resolved = await invoke<string>("create_vault", { parentPath, name });
  } catch (err) {
    console.error("create_vault failed", err);
    if (newVaultModal.hidden || seq !== newVaultModalSeq) return;
    setNewVaultBusy(false);
    const detail = errorDetailText(err);
    setNewVaultError(detail || "Could not create vault.");
    newVaultNameInput.focus();
    return;
  }
  if (newVaultModal.hidden || seq !== newVaultModalSeq) return;
  const opener = newVaultModalOpener;
  closeNewVaultModal({ restoreFocus: false });
  await applyVaultSwitch(resolved);
  setStatus("New vault created");
  if (advancedOptionsModal.hidden) restoreFocusAfterNewVaultModal(opener);
}

// --- Advanced Options modal ---
// Organizes every existing setting plus a read-only commands reference
// in one dialog. The category sidebar is generated from the pure catalog
// in src/lib/settingsCatalog.ts; each category's pane lives in index.html
// with a matching [data-settings-pane] attribute. Controls inside the
// modal are real controls wired to the same single-writer apply/render
// helpers as the inline settings panel (see the shared-class refs above).

const SETTINGS_CATEGORY_ICONS: Record<SettingsCategoryIcon, string> = {
  appearance:
    '<circle cx="13.5" cy="6.5" r=".5" fill="currentColor"/><circle cx="17.5" cy="10.5" r=".5" fill="currentColor"/><circle cx="8.5" cy="7.5" r=".5" fill="currentColor"/><circle cx="6.5" cy="12.5" r=".5" fill="currentColor"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z"/>',
  vault:
    '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
  window:
    '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M3 9h18"/><path d="M9 21V9"/>',
  commands:
    '<rect width="20" height="16" x="2" y="4" rx="2"/><path d="M6 8h.01"/><path d="M10 8h.01"/><path d="M14 8h.01"/><path d="M18 8h.01"/><path d="M8 12h.01"/><path d="M12 12h.01"/><path d="M16 12h.01"/><path d="M7 16h10"/>',
  updates:
    '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
  about:
    '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
};

let settingsTabs: HTMLButtonElement[] = [];
let activeSettingsCategory: SettingsCategoryId = DEFAULT_SETTINGS_CATEGORY;
let advancedOptionsOpener: HTMLElement | null = null;
let aboutVersionLoaded = false;
let aboutVersionLoading = false;

function detectShortcutPlatform(): ShortcutPlatform {
  const platform = `${navigator.platform ?? ""} ${navigator.userAgent ?? ""}`;
  return /mac/i.test(platform) ? "macos" : "other";
}

function createSettingsCategoryIcon(icon: SettingsCategoryIcon): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  svg.setAttribute("width", "16");
  svg.setAttribute("height", "16");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  svg.classList.add("advanced-options-tab-icon");
  // Static, trusted icon markup from the constant map above (never user input).
  svg.innerHTML = SETTINGS_CATEGORY_ICONS[icon];
  return svg;
}

function buildSettingsCategoryTabs(): void {
  settingsCategoryNav.textContent = "";
  settingsTabs = [];
  for (const category of SETTINGS_CATEGORIES) {
    const tab = document.createElement("button");
    tab.type = "button";
    tab.id = `advanced-tab-${category.id}`;
    tab.className = "advanced-options-tab";
    tab.dataset.settingsCategory = category.id;
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-selected", "false");
    tab.setAttribute("aria-controls", `advanced-pane-${category.id}`);
    tab.tabIndex = -1;
    tab.appendChild(createSettingsCategoryIcon(category.icon));
    const label = document.createElement("span");
    label.className = "advanced-options-tab-label";
    label.textContent = category.label;
    tab.appendChild(label);
    tab.addEventListener("click", () => selectSettingsCategory(category.id));
    settingsCategoryNav.appendChild(tab);
    settingsTabs.push(tab);
  }
}

function selectSettingsCategory(
  id: SettingsCategoryId,
  opts: { focusTab?: boolean } = {},
): void {
  activeSettingsCategory = id;
  for (const tab of settingsTabs) {
    const selected = tab.dataset.settingsCategory === id;
    tab.setAttribute("aria-selected", String(selected));
    tab.tabIndex = selected ? 0 : -1;
    if (selected && opts.focusTab === true) tab.focus();
  }
  for (const pane of settingsPanes) {
    pane.hidden = pane.dataset.settingsPane !== id;
  }
  settingsContentEl.scrollTop = 0;
}

function focusAdvancedOptionsDialog(): void {
  const activeTab =
    settingsTabs.find((tab) => tab.dataset.settingsCategory === activeSettingsCategory) ??
    settingsTabs[0];
  if (activeTab) activeTab.focus();
  else advancedOptionsCloseBtn.focus();
}

function openAdvancedOptionsModal(
  opener?: HTMLElement,
  categoryId?: SettingsCategoryId,
): void {
  if (!newFileModal.hidden) return;
  if (!advancedOptionsModal.hidden) return;
  const active = document.activeElement;
  advancedOptionsOpener = opener ?? (active instanceof HTMLElement ? active : null);
  advancedOptionsModal.hidden = false;
  // Callers can target a specific category (e.g. the statusbar Commands
  // link); without one, keep the last-selected category as before.
  selectSettingsCategory(categoryId ?? activeSettingsCategory);
  void loadAboutVersion();
  focusAdvancedOptionsDialog();
}

function closeAdvancedOptionsModal(opts: { restoreFocus?: boolean } = {}): void {
  if (advancedOptionsModal.hidden) return;
  advancedOptionsModal.hidden = true;
  const opener = advancedOptionsOpener;
  advancedOptionsOpener = null;
  if (opts.restoreFocus !== false) restoreFocusAfterModal(opener);
}

function isTabbableElement(element: HTMLElement): boolean {
  if (!isVisibleElement(element)) return false;
  if (element.tabIndex < 0) return false;
  if (
    (element instanceof HTMLButtonElement ||
      element instanceof HTMLInputElement ||
      element instanceof HTMLSelectElement ||
      element instanceof HTMLTextAreaElement) &&
    element.disabled
  ) {
    return false;
  }
  return true;
}

function trapAdvancedOptionsFocus(event: KeyboardEvent): void {
  // Roving tabindex on the category tabs means plain querySelector order
  // would include tabindex="-1" tabs; filter by actual tabbability so the
  // trap wraps correctly even for panes without their own controls.
  const focusable = Array.from(
    advancedOptionsModal.querySelectorAll<HTMLElement>(
      "button, input, select, textarea, a[href], [tabindex]",
    ),
  ).filter(isTabbableElement);
  if (focusable.length === 0) {
    event.preventDefault();
    return;
  }
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  const active = document.activeElement;
  const inside = active instanceof Node && advancedOptionsModal.contains(active);
  if (event.shiftKey) {
    if (!inside || active === first) {
      event.preventDefault();
      last.focus();
    }
  } else if (!inside || active === last) {
    event.preventDefault();
    first.focus();
  }
}

function renderCommandReference(): void {
  commandGroupsEl.textContent = "";
  const groups = resolveCommandGroups(detectShortcutPlatform());
  for (const group of groups) {
    const groupEl = document.createElement("section");
    groupEl.className = "command-group";

    const heading = document.createElement("h4");
    heading.className = "command-group-title";
    heading.textContent = group.title;
    groupEl.appendChild(heading);

    if (group.description) {
      const description = document.createElement("p");
      description.className = "hint command-group-description";
      description.textContent = group.description;
      groupEl.appendChild(description);
    }

    const list = document.createElement("ul");
    list.className = "command-list";
    for (const command of group.commands) {
      const item = document.createElement("li");
      item.className = "command-item";

      const copy = document.createElement("div");
      copy.className = "command-copy";
      const label = document.createElement("span");
      label.className = "command-label";
      label.textContent = command.label;
      copy.appendChild(label);
      if (command.description) {
        const description = document.createElement("span");
        description.className = "command-description";
        description.textContent = command.description;
        copy.appendChild(description);
      }
      item.appendChild(copy);

      if (command.keys.length > 0) {
        const keys = document.createElement("span");
        keys.className = "command-keys";
        command.keys.forEach((keyLabel, index) => {
          if (index > 0) {
            const separator = document.createElement("span");
            separator.className = "command-key-separator";
            separator.setAttribute("aria-hidden", "true");
            separator.textContent = "+";
            keys.appendChild(separator);
          }
          const kbd = document.createElement("kbd");
          kbd.textContent = keyLabel;
          keys.appendChild(kbd);
        });
        item.appendChild(keys);
      }

      list.appendChild(item);
    }
    groupEl.appendChild(list);
    commandGroupsEl.appendChild(groupEl);
  }
}

async function loadAboutVersion(): Promise<void> {
  if (aboutVersionLoaded || aboutVersionLoading) return;
  aboutVersionLoading = true;
  try {
    const version = await getCurrentAppVersionBestEffort();
    if (version) {
      aboutVersionLoaded = true;
      aboutVersionEl.textContent = `Version ${version}`;
    } else {
      aboutVersionEl.textContent = "Version unavailable";
    }
  } finally {
    aboutVersionLoading = false;
  }
}

function initAdvancedOptionsModal(): void {
  buildSettingsCategoryTabs();
  renderCommandReference();
  selectSettingsCategory(activeSettingsCategory);

  advancedOptionsOpenBtn.addEventListener("click", () =>
    openAdvancedOptionsModal(advancedOptionsOpenBtn),
  );
  advancedOptionsCloseBtn.addEventListener("click", () => closeAdvancedOptionsModal());
  advancedOptionsModal.addEventListener("click", (e) => {
    if (e.target === advancedOptionsModal) closeAdvancedOptionsModal();
  });
  settingsCategoryNav.addEventListener("keydown", (e) => {
    const target =
      e.target instanceof Element
        ? e.target.closest<HTMLButtonElement>(".advanced-options-tab")
        : null;
    if (!target) return;
    const currentIndex = settingsTabs.indexOf(target);
    if (currentIndex < 0) return;
    const nextIndex = resolveCategoryNavigation(currentIndex, e.key, settingsTabs.length);
    if (nextIndex === null) return;
    e.preventDefault();
    const nextTab = settingsTabs[nextIndex];
    const nextCategory = SETTINGS_CATEGORIES.find(
      (category) => category.id === nextTab.dataset.settingsCategory,
    );
    if (!nextCategory) return;
    selectSettingsCategory(nextCategory.id, { focusTab: true });
  });
}

async function createNote(): Promise<void> {
  if (conflictDiskContent !== null) {
    setStatus("Resolve the conflict first");
    return;
  }
  if (currentFilename && isDirty() && !(await flushSave())) return;
  try {
    // Returned root basename is also its vault-relative path.
    const relativePath = await invoke<string>("create_note");
    clearUnsupportedFile();
    currentFilename = null; // force openNote to run for the new file
    await refreshList();
    await openNote(relativePath);
    await refreshList({ keepSelection: true });
    // openNote already synced/restored the preview for the new note;
    // only steal editor focus when the editor is actually showing.
    if (previewLayout !== "preview") editorView.focus();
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
    // Returned root basename is also its vault-relative path.
    const relativePath = await invoke<string>("import_note", { sourcePath: selected });
    currentFilename = null; // force openNote to run, as in createNote
    await refreshList();
    await openNote(relativePath);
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
  clearUnsupportedFile();
  saveGeneration++; // supersede any save still in flight for the deleted note
  savedContent = "";
  // The user confirmed deleting this note, conflict and all; clear the
  // banner so it cannot outlive the file (or leak onto the next note).
  conflictDiskContent = null;
  conflictBanner.hidden = true;
  setEditorContent("");
  // The deleted note must not linger in the preview pane while the
  // list refreshes / the next note opens (openNote re-syncs it then,
  // and previewRenderSeq drops this render if that happens first);
  // with no next note this leaves the pane showing the empty editor.
  void syncPreviewAfterContentSwap();
  await refreshList();
  const next = firstNoteEntry(notes);
  if (next) await openNote(next.relativePath);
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
  const safe = toSafeFilename(
    filenameInput.value,
    noteExtensionFromRelativePath(currentFilename),
  );
  if (!safe) {
    filenameInput.value = noteStemFromRelativePath(currentFilename);
    setStatus("Invalid file name");
    return;
  }
  // `safe` is a bare basename; compare against the current basename so
  // an unchanged subdirectory note (Projects/idea.md vs idea.md) is a no-op.
  if (safe === entryBasename(currentFilename)) return;
  // Abort if the pre-rename flush fails or is suppressed (e.g. a conflict
  // was detected mid-flush); renaming anyway would strand the editor
  // content under the old name while disk holds something else.
  if (isDirty() && !(await flushSave())) return;
  try {
    // Backend takes the old vault-relative path and a bare new basename,
    // and returns the new vault-relative path.
    const newRelativePath = await invoke<string>("rename_note", {
      oldFilename: currentFilename,
      newFilename: safe,
    });
    savedContent = editorContent();
    currentFilename = null;
    await refreshList();
    await openNote(newRelativePath);
  } catch (err) {
    console.error("rename_note failed", err);
    setStatus(err instanceof Error ? err.message : "Rename failed");
    filenameInput.value = currentFilename ? noteStemFromRelativePath(currentFilename) : "";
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
  // Marked renders task checkboxes disabled. Enable them in the
  // already-sanitized DOM (renderPreview/DOMPurify above is untouched)
  // so they are clickable and focusable, and record each one's
  // rendered checked state for the click handler's safety checks.
  previewEl
    .querySelectorAll<HTMLInputElement>(PREVIEW_TASK_CHECKBOX_SELECTOR)
    .forEach((checkbox) => {
      checkbox.disabled = false;
      checkbox.removeAttribute("disabled");
      previewCheckboxChecked.set(checkbox, checkbox.checked);
    });
  // Insert preview heading fold toggles into the already-sanitized
  // DOM (DOM APIs only in syncPreviewHeadingFolds) and re-apply any
  // folded sections, so fold state survives every re-render.
  syncPreviewHeadingFolds();
}

// Re-renders the preview after the editor content was swapped
// programmatically (note switch, delete-clear, clean external
// reload, conflict discard-load). setEditorContent() fires the
// editor listener like a typed edit, but that listener only
// schedules a debounced re-render in split mode; in full preview
// mode nothing re-rendered on doc change, so the pane kept showing
// the previous note. Syncing here makes the pane follow every swap
// immediately in both non-edit layouts (cancelling the pending
// split debounce so it does not paint twice) and is a no-op in edit
// mode. refreshPreview's sequence guard drops superseded renders,
// so rapid A→B→C swaps only ever paint the last note.
async function syncPreviewAfterContentSwap(): Promise<void> {
  if (!shouldSyncPreviewAfterContentSwap(previewLayout)) return;
  scheduleSplitPreviewRender.cancel();
  await refreshPreview();
}

type PreviewHeadingInfo = {
  heading: HTMLElement;
  level: number;
  key: string;
  sectionElements: Element[];
};

function previewHeadingLevel(element: Element): number | null {
  const match = /^H([1-6])$/.exec(element.tagName);
  return match ? Number(match[1]) : null;
}

function previewHeadingText(heading: Element): string {
  // Once a toggle has been inserted the heading text lives in the
  // wrapper span, so reading it there keeps the button glyph out of
  // the fold key; before insertion this is just the heading's text.
  const textSpan = heading.querySelector(":scope > .preview-heading-text");
  return (textSpan?.textContent ?? heading.textContent ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function collectPreviewHeadings(children: Element[]): PreviewHeadingInfo[] {
  const headings: PreviewHeadingInfo[] = [];
  const occurrenceByBase = new Map<string, number>();
  children.forEach((child, index) => {
    const level = previewHeadingLevel(child);
    if (level === null) return;
    const base = `${level}:${previewHeadingText(child)}`;
    const occurrence = occurrenceByBase.get(base) ?? 0;
    occurrenceByBase.set(base, occurrence + 1);
    const key = `${base}:${occurrence}`;
    const sectionElements: Element[] = [];
    for (let i = index + 1; i < children.length; i++) {
      const sibling = children[i];
      if (!sibling) break;
      const siblingLevel = previewHeadingLevel(sibling);
      if (siblingLevel !== null && siblingLevel <= level) break;
      sectionElements.push(sibling);
    }
    headings.push({ heading: child as HTMLElement, level, key, sectionElements });
  });
  return headings;
}

/**
 * (Re)builds preview heading fold toggles and recomputes section
 * visibility from scratch from previewFoldedKeys: every top-level
 * element first has the fold-hidden marker cleared, then each folded
 * heading hides its whole section. Recomputing (rather than toggling
 * classes per click) is what keeps nested folds independent — a
 * deeper heading inside a folded section keeps its own key, so it
 * stays folded when its parent re-expands. Called after every
 * preview render (fresh DOM, buttons re-inserted) and on every fold
 * toggle (same DOM, glyph/aria refreshed). Idempotent: the text
 * wrapper span is created once and an existing toggle is reused.
 * All heading content is already sanitized at this point; nodes are
 * only moved via DOM APIs, never re-serialized through innerHTML.
 * Hidden elements stay in the DOM, so the preview task-checkbox
 * ordinal mapping over all rendered checkboxes is unchanged.
 */
function syncPreviewHeadingFolds(): void {
  const children = Array.from(previewEl.children);
  const headings = collectPreviewHeadings(children);

  for (const info of headings) {
    const { heading, key, sectionElements } = info;
    let textSpan = heading.querySelector<HTMLSpanElement>(
      ":scope > .preview-heading-text",
    );
    if (!textSpan) {
      const created = document.createElement("span");
      created.className = "preview-heading-text";
      Array.from(heading.childNodes).forEach((node) => {
        if (
          node instanceof Element &&
          node.classList.contains("preview-fold-toggle")
        ) {
          return;
        }
        created.appendChild(node);
      });
      heading.appendChild(created);
      textSpan = created;
    }

    let toggle = heading.querySelector<HTMLButtonElement>(
      ":scope > .preview-fold-toggle",
    );
    if (sectionElements.length === 0) {
      toggle?.remove();
      continue;
    }
    if (!toggle) {
      toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "preview-fold-toggle";
      heading.insertBefore(toggle, textSpan);
    }
    const folded = previewFoldedKeys.has(key);
    toggle.dataset.previewFoldKey = key;
    toggle.textContent = folded ? "+" : "-";
    toggle.setAttribute("aria-expanded", String(!folded));
    toggle.setAttribute(
      "aria-label",
      folded ? "Expand section" : "Collapse section",
    );
  }

  children.forEach((child) => child.classList.remove(PREVIEW_FOLD_HIDDEN_CLASS));
  for (const info of headings) {
    if (!previewFoldedKeys.has(info.key)) continue;
    info.sectionElements.forEach((element) =>
      element.classList.add(PREVIEW_FOLD_HIDDEN_CLASS),
    );
  }
}

/**
 * Delegated click handler for preview heading fold toggles,
 * registered once on the persistent previewEl in init() next to the
 * task-checkbox handler, so it survives innerHTML re-renders. Only
 * clicks inside a .preview-fold-toggle are handled; every other
 * click (links, text selection, task checkboxes) falls through
 * untouched — checkbox targets never match the toggle selector, and
 * neither handler calls stopPropagation, so the two never interfere.
 */
function handlePreviewFoldToggleClick(event: MouseEvent): void {
  const target = event.target;
  if (!(target instanceof Element)) return;
  const button = target.closest<HTMLButtonElement>(PREVIEW_FOLD_TOGGLE_SELECTOR);
  if (!button || !previewEl.contains(button)) return;
  const key = button.dataset.previewFoldKey;
  if (!key) return;
  event.preventDefault();
  if (previewFoldedKeys.has(key)) {
    previewFoldedKeys.delete(key);
  } else {
    previewFoldedKeys.add(key);
  }
  syncPreviewHeadingFolds();
}

/**
 * Single delegated click handler for preview task checkboxes,
 * registered once on the persistent `previewEl` in init(), so it
 * survives `innerHTML` re-renders. Clicks anywhere else in the
 * preview (links, text selection, copy) are untouched.
 *
 * A checkbox click is mapped back to the source by ordinal position:
 * the clicked box is the nth rendered task checkbox, the editor
 * document is scanned with findTaskCheckboxes(), and the toggle is
 * dispatched only when the counts match, the nth source checkbox's
 * checked state equals the state this DOM node was rendered with,
 * and the source character at the computed offset is the expected
 * space/x/X. On any mismatch nothing is edited and the refusal is
 * logged — never guess at a mapping (that would corrupt the note).
 *
 * The toggle itself is the same one-character dispatch Ctrl/Cmd+L
 * makes at the absolute source offset, selection carried through
 * unchanged, so undo, dirty marking, autosave, and the existing
 * pending-conflict autosave refusal all behave exactly as for a
 * typed edit. `click` only is handled (never `change` too), and
 * `preventDefault()` stops the browser toggling the DOM box behind
 * our back — the source dispatch + re-render is the only change.
 * Because enabled checkboxes are focusable, Space activation (which
 * fires a click) reaches this same handler with no extra code.
 */
function handlePreviewCheckboxClick(event: MouseEvent): void {
  const input = event.target;
  if (!(input instanceof HTMLInputElement)) return;
  if (input.type !== "checkbox") return;
  if (!input.matches(PREVIEW_TASK_CHECKBOX_SELECTOR)) return;

  event.preventDefault();

  const refuse = (reason: string): void => {
    console.error(`Preview checkbox toggle refused: ${reason}`);
  };

  const rendered = previewEl.querySelectorAll<HTMLInputElement>(
    PREVIEW_TASK_CHECKBOX_SELECTOR,
  );
  let index = -1;
  rendered.forEach((checkbox, i) => {
    if (checkbox === input) index = i;
  });
  if (index < 0) {
    refuse("clicked checkbox is not among the preview task checkboxes");
    return;
  }

  const markdown = editorContent();
  const source = findTaskCheckboxes(markdown);
  if (rendered.length !== source.length) {
    refuse(
      `preview has ${rendered.length} task checkbox(es) but the source has ${source.length}`,
    );
    return;
  }

  const task = source[index];
  if (!task) {
    refuse(`no source task checkbox at preview index ${index}`);
    return;
  }

  const renderedChecked = previewCheckboxChecked.get(input);
  if (renderedChecked === undefined) {
    refuse("no rendered checked state recorded for the clicked checkbox");
    return;
  }
  if (task.checked !== renderedChecked) {
    refuse(
      `source checkbox ${index} is ${task.checked ? "checked" : "unchecked"} ` +
        `but the preview rendered it ${renderedChecked ? "checked" : "unchecked"} (preview may be stale)`,
    );
    return;
  }

  const sourceChar = markdown[task.offset];
  const charMatches = task.checked
    ? sourceChar === "x" || sourceChar === "X"
    : sourceChar === " ";
  if (!charMatches) {
    refuse(
      `source character at offset ${task.offset} is ${JSON.stringify(sourceChar)}, ` +
        `expected ${task.checked ? '"x" or "X"' : '" "'}`,
    );
    return;
  }

  editorView.dispatch({
    changes: { from: task.offset, to: task.offset + 1, insert: task.toggledChar },
    selection: editorView.state.selection,
  });

  // Reflect the new source state on this DOM node immediately: in
  // split mode its re-render is debounced (~300ms), and the recorded
  // state lets a rapid follow-up click on the same node validate
  // against the toggled source instead of the stale render. In full
  // preview mode nothing re-renders on docChanged, so refresh
  // explicitly (the previewRenderSeq guard drops stale renders).
  const newChecked = !task.checked;
  input.checked = newChecked;
  previewCheckboxChecked.set(input, newChecked);
  if (previewLayout === "preview") void refreshPreview();
}

async function enterPreviewLayout(mode: "preview" | "split"): Promise<void> {
  setPreviewLayout(mode);
  if (mode === "split") editorView.focus();
  await refreshPreview();
}

// Preview button / Ctrl+P: edit → preview, preview → edit, split → preview.
async function togglePreview(): Promise<void> {
  // PDF and preview/split are mutually exclusive: close the PDF first
  // (closePdf does not touch the preview layout, so no recursion, and
  // it clears any remembered preview-restore flag, so entering the
  // mode below explicitly can never double-restore).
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
  // As in togglePreview: closing the PDF first clears any remembered
  // preview-restore flag, so the explicit mode entry below is the
  // only layout change (no double-restore).
  if (pdfOpen) closePdf();
  if (previewLayout === "split") {
    setPreviewLayout("edit");
    editorView.focus();
  } else {
    await enterPreviewLayout("split");
  }
}

// `relativePaths` are vault-relative paths for every entry kind (the
// watcher is recursive); the open note is compared by its relative
// identity, so subdirectory notes reload/conflict exactly like root
// ones — including while the unsupported pane covers the editor.
async function handleExternalChange(relativePaths: string[]): Promise<void> {
  await refreshList({ keepSelection: true });
  if (!currentFilename || !relativePaths.includes(currentFilename)) return;
  const relativePath = currentFilename;
  // Snapshot dirtiness before the read. The snapshot is consulted only
  // for a *genuine* external edit (disk differs from both savedContent
  // and the editor): an autosave already in flight may complete during
  // the read and flip isDirty() to false (it writes the editor content
  // and sets savedContent to it), but deciding on the snapshot keeps
  // such a genuine external edit on the conflict path instead of
  // silently reloading over the editor; the banner's click-time re-read
  // then resolves it against whatever is actually on disk. The snapshot
  // must not, however, turn our own echoed write into a conflict —
  // classifyExternalChange checks disk against savedContent (evaluated
  // here, after the read, so a write completing during the read counts)
  // before wasDirty is ever consulted.
  const wasDirty = isDirty();

  let disk: string;
  try {
    disk = await invoke<string>("read_note", { filename: relativePath });
  } catch {
    return; // deleted externally; the refreshed list already reflects it
  }
  if (relativePath !== currentFilename) return; // switched away while reading

  const action = classifyExternalChange({
    diskContent: disk,
    editorContent: editorContent(),
    savedContent,
    wasDirty,
  });
  // Own echo: disk equals the editor content, or equals savedContent —
  // the last content we wrote/loaded (e.g. an autosave of A landed, the
  // user has since typed B, and the watcher's event for A arrives now).
  // Do nothing at all: no banner, and crucially do not cancel the
  // pending autosave for B or gate later saves behind a phantom conflict.
  if (action === "own-echo") return;

  if (action === "reload") {
    saveGeneration++; // supersede any save still in flight for this note
    savedContent = disk;
    setEditorContent(disk);
    updateWordCount();
    setStatus("Updated externally");
    // Full preview gets no re-render from the editor listener, so the
    // pane would keep showing the pre-reload content; sync it now
    // (split syncs immediately too, edit is a no-op, and under a PDF
    // the underlying layout is "edit" so nothing paints until a
    // later note-open restores preview and renders fresh then).
    void syncPreviewAfterContentSwap();
  } else {
    conflictDiskContent = disk;
    conflictBanner.hidden = false;
    // Stop the pending autosave now; flushSave/the editor listener also
    // refuse to start saves while this is set, so disk keeps the external
    // version until the user clicks "Discard Current & Load Disk Version"
    // or "Save Current".
    scheduleAutosave.cancel();
  }
}

function setUpdateStatus(text: string): void {
  updateStatusEls.forEach((statusEl) => {
    statusEl.textContent = text;
  });
}

// Install progress/errors update both the Settings/Advanced Options
// status lines and the notification's own status line (when the install
// was started from the notification it is already visible; when started
// from Settings the hidden line just stays in sync for a later re-show).
function setUpdateInstallStatus(text: string): void {
  setUpdateStatus(text);
  updateNotificationStatusEl.textContent = text;
}

// Mirrors the updater state onto every copy of the update controls
// (inline settings panel + Advanced Options modal) and onto the
// lower-right startup notification: Check buttons disable while a
// check/install is running, Install buttons are shown only while an
// update is pending and enabled only when idle, and the notification is
// visible only for a pending update announced by the startup check that
// the user has not dismissed.
function syncUpdateUi(): void {
  const busy = updateCheckInFlight || updateInstallInFlight;
  const hasPending = pendingUpdate !== null;
  checkForUpdatesBtns.forEach((btn) => {
    btn.disabled = busy;
  });
  installUpdateBtns.forEach((btn) => {
    btn.hidden = !hasPending;
    btn.disabled = busy || !hasPending;
  });
  const showNotification = shouldShowUpdateNotification({
    hasPendingUpdate: hasPending,
    announcedByStartup: updateNotificationOffered,
    dismissed: updateNotificationDismissed,
  });
  updateNotificationEl.hidden = !showNotification;
  updateNotificationInstallBtn.disabled = busy || !hasPending;
  updateNotificationInstallBtn.textContent = updateInstallInFlight
    ? "Installing…"
    : "Download & Install";
}

// "Later"/close/Escape: hide the notification for the rest of this
// session without clearing pendingUpdate (Settings / Advanced Options
// keep offering the install). Session-level, so syncs never re-show it.
function dismissUpdateNotification(): void {
  if (updateNotificationDismissed) return;
  updateNotificationDismissed = true;
  syncUpdateUi();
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

type UpdateCheckMode = "manual" | "startup";

// Shared update-check flow for manual checks and the silent startup
// check. Both share pendingUpdate / the in-flight guards / syncUpdateUi,
// so overlapping checks or installs never race. "startup" suppresses
// every message until an update is actually available (no "Checking…",
// no up-to-date/error text); "manual" narrates the full flow as before.
async function runUpdateCheck(mode: UpdateCheckMode): Promise<void> {
  if (updateCheckInFlight || updateInstallInFlight) return;
  updateCheckInFlight = true;
  // Supersede any announcement from a previous check: release its
  // Rust-side resource before asking again.
  const previousUpdate = pendingUpdate;
  pendingUpdate = null;
  syncUpdateUi();
  if (mode === "manual") {
    setUpdateStatus("Checking for updates…");
  }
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
      if (mode === "manual") {
        const currentVersion = await getCurrentAppVersionBestEffort();
        setUpdateStatus(formatUpToDateText(currentVersion));
      }
      return;
    }
    pendingUpdate = update;
    if (mode === "startup") {
      updateNotificationOffered = true;
    }
    let currentVersion: string | null = update.currentVersion;
    if (!currentVersion?.trim()) {
      currentVersion = await getCurrentAppVersionBestEffort();
    }
    updateNotificationMessageEl.textContent = formatUpdateNotificationMessage({
      version: update.version,
      currentVersion,
    });
    updateNotificationStatusEl.textContent = "";
    setUpdateStatus(
      formatUpdateAvailableText({ version: update.version, currentVersion }),
    );
    syncUpdateUi();
  } catch (err) {
    console.error("update check failed", err);
    pendingUpdate = null;
    syncUpdateUi();
    if (mode === "manual") {
      setUpdateStatus("Could not check for updates. Try again later.");
    }
  } finally {
    updateCheckInFlight = false;
    syncUpdateUi();
  }
}

async function checkForUpdates(): Promise<void> {
  await runUpdateCheck("manual");
}

// Silent startup check: deferred with a zero-delay timer after init()
// finishes loading settings/list/initial note, so it never delays
// startup. Only an available update surfaces anything (the lower-right
// notification + Settings/Advanced Options install controls); no-update
// and offline/error outcomes stay silent (errors go to console only).
function checkForUpdatesOnStartup(): void {
  window.setTimeout(() => {
    void runUpdateCheck("startup");
  }, 0);
}

async function installPendingUpdate(): Promise<void> {
  if (updateInstallInFlight || updateCheckInFlight) return;
  const update = pendingUpdate;
  if (!update) return;
  updateInstallInFlight = true;
  syncUpdateUi();
  try {
    // Protect user data before anything is downloaded or the app restarts:
    // a pending external-edit conflict owns the disk version until the
    // user chooses, and unsaved typing must reach disk first (the same
    // guards as note switching). Aborting leaves pendingUpdate in place
    // so the user can retry once the note is saved/resolved.
    if (conflictDiskContent !== null) {
      setUpdateInstallStatus("Resolve the conflict first");
      return;
    }
    if (isDirty()) {
      const flushed = await flushSave();
      if (!flushed) {
        setUpdateInstallStatus("Could not save before installing the update.");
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
            setUpdateInstallStatus(downloadProgressText(downloadedBytes, totalBytes));
            break;
          case "Progress":
            downloadedBytes += event.data.chunkLength;
            setUpdateInstallStatus(downloadProgressText(downloadedBytes, totalBytes));
            break;
          case "Finished":
            setUpdateInstallStatus("Update downloaded. Restarting…");
            break;
        }
      });
      setUpdateInstallStatus("Update downloaded. Restarting…");
      await relaunch();
    } catch (err) {
      console.error("update download/install failed", err);
      setUpdateInstallStatus("Update failed. Try again later.");
    }
  } finally {
    updateInstallInFlight = false;
    syncUpdateUi();
  }
}

// Single writer for the always-on-top state shared by the header
// button and every Settings checkbox (inline panel + Advanced Options):
// local var, header aria-pressed, and all checkboxes move together, only
// here.
function syncAlwaysOnTopUi(enabled: boolean): void {
  alwaysOnTop = enabled;
  alwaysOnTopBtn.setAttribute("aria-pressed", String(enabled));
  alwaysOnTopToggles.forEach((toggle) => {
    toggle.checked = enabled;
  });
}

// Shared apply path for BOTH controls. The backend command applies the
// window state and persists it, rolling back on error, so nothing is
// flipped optimistically: only a successful result syncs the UI (from
// the value the backend returns). On failure both controls are put
// back to the previous value, so they can never desync.
async function applyAlwaysOnTop(enabled: boolean): Promise<void> {
  const previous = alwaysOnTop;
  try {
    const applied = await invoke<boolean>("set_always_on_top", { enabled });
    syncAlwaysOnTopUi(applied === true);
    setStatus(applied === true ? "Always on top on" : "Always on top off");
  } catch (err) {
    console.error("set_always_on_top failed", err);
    syncAlwaysOnTopUi(previous);
    setStatus("Could not change always-on-top setting");
  }
}

// Single writer for the launch-at-login state shared by the inline
// Settings checkbox and the Advanced Options checkbox: local var and
// every mirror checkbox move together, only here.
function syncAutostartUi(enabled: boolean): void {
  autostartEnabled = enabled;
  autostartToggles.forEach((toggle) => {
    toggle.checked = enabled;
  });
}

// Shared apply path for both autostart checkboxes: persist through the
// backend, sync every mirror to the confirmed value on success, and roll
// all mirrors back to the previous value on failure.
async function applyAutostart(enabled: boolean): Promise<void> {
  const previous = autostartEnabled;
  try {
    await invoke("apply_autostart", { enabled });
    syncAutostartUi(enabled);
    setStatus(enabled ? "Will launch at login" : "Launch at login off");
  } catch (err) {
    console.error("apply_autostart failed", err);
    syncAutostartUi(previous);
  }
}

// Single writer for the sidebar collapsed state: local var, the
// `sidebar-collapsed` body class (same pattern as `resizing-sidebar`),
// and the toggle button's aria-expanded/label all move together here.
//
// Toggle animation: the width transition itself lives in style.css but
// is scoped to `body.sidebar-animating` ONLY, so the drag resizer
// (which rewrites --sidebar-width on every pointermove) never lags
// behind a permanent transition. With `animate`, the class is added
// BEFORE `sidebar-collapsed` flips so the transition applies to this
// change, and removed by a 240ms timeout (CSS transition is 220ms) so
// it can never stick. Re-toggling mid-animation clears the previous
// timer and schedules a fresh one: coverage extends to 240ms after the
// LAST toggle, the class is removed exactly once, and the CSS
// transition retargets smoothly from the current interpolated width.
// The collapsed/expanded content still flips at animation start (rail
// boxes while shrinking, expanded content while growing) — accepted
// simple behaviour, no FLIP/crossfade. `animate:false` (the default)
// touches neither the class nor the timer, so a failure resync riding
// on a previous toggle's still-running animation leaves that timer to
// expire and remove the class — never stranded. Reduced motion skips
// the class entirely here (and style.css nulls the transition under
// `prefers-reduced-motion` as belt-and-braces), so the toggle still
// completes instantly to the correct state.
const SIDEBAR_ANIMATING_CLASS_MS = 240;
let sidebarAnimatingTimer: ReturnType<typeof setTimeout> | null = null;

function syncSidebarCollapsedUi(
  collapsed: boolean,
  opts?: { animate?: boolean },
): void {
  if (opts?.animate === true && !prefersReducedMotion()) {
    if (sidebarAnimatingTimer !== null) {
      clearTimeout(sidebarAnimatingTimer);
      sidebarAnimatingTimer = null;
    }
    document.body.classList.add("sidebar-animating");
    sidebarAnimatingTimer = setTimeout(() => {
      sidebarAnimatingTimer = null;
      document.body.classList.remove("sidebar-animating");
    }, SIDEBAR_ANIMATING_CLASS_MS);
  }
  sidebarCollapsed = collapsed;
  document.body.classList.toggle("sidebar-collapsed", collapsed);
  sidebarToggleBtn.setAttribute("aria-expanded", String(!collapsed));
  const label = collapsed ? "Expand sidebar" : "Collapse sidebar";
  sidebarToggleBtn.setAttribute("aria-label", label);
  sidebarToggleBtn.title = label;
}

// Mirrors applyAlwaysOnTop: the backend command persists the value and
// rolls back on error, so nothing is flipped optimistically — only a
// successful result syncs the UI (from the returned value). On failure
// the UI is put back to the previous state, so it can never desync.
// Returns true when the backend applied the request.
async function applySidebarCollapsed(collapsed: boolean): Promise<boolean> {
  const previous = sidebarCollapsed;
  try {
    const applied = await invoke<boolean>("set_sidebar_collapsed", { collapsed });
    // User-initiated toggle: animate the success sync (the class is
    // added before the collapsed flip inside syncSidebarCollapsedUi).
    syncSidebarCollapsedUi(applied === true, { animate: true });
    return true;
  } catch (err) {
    console.error("set_sidebar_collapsed failed", err);
    // Failure resync must not START a new animation: animate:false
    // leaves any previous toggle's animating class/timer untouched,
    // and that timer still expires and removes the class.
    syncSidebarCollapsedUi(previous, { animate: false });
    return false;
  }
}

// --- Settings panel height animation fallback (WebKit/WKWebView) ---
// Chromium (incl. WebView2 on Windows) animates the panel purely in
// CSS: `#settings-panel::details-content { height: 0 -> auto }` with
// `interpolate-size: allow-keywords` making the `auto` endpoint
// interpolable. WKWebView recognises `::details-content` (which is
// why the `@supports selector(::details-content)` block in style.css
// suppresses the old open-only `.settings-body` keyframe fallback
// there) but does not support `interpolate-size: allow-keywords`, so
// height has no interpolable endpoint and snaps instantly in both
// directions. The fallback below therefore runs ONLY when that exact
// feature is unsupported: it animates `.settings-body`'s height with
// WAAPI (~300ms ease both ways, keeping `open` set until a close
// finishes so native details does not hide the content instantly),
// while engines with `interpolate-size` keep the untouched native
// CSS path — the summary handler branches on
// `settingsJsHeightFallback` so the two never double-animate.
const SETTINGS_HEIGHT_ANIMATION_MS = 300;
const settingsBodyEl = settingsPanel.querySelector<HTMLElement>(".settings-body");
let settingsJsHeightFallback = false;
// Last requested end state. Authoritative while an animation runs,
// because `open` deliberately stays true throughout a closing
// animation (see setSettingsOpenAnimated); when idle, callers read
// `settingsPanel.open` directly instead.
let settingsTargetOpen = settingsPanel.open;
let settingsHeightAnimation: Animation | null = null;
// Bumped whenever an animation is superseded/finalised, so a stale
// onfinish/oncancel from an interrupted animation can never clear
// the inline height or flip `open` for its replacement.
let settingsHeightAnimationSeq = 0;

function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

function supportsInterpolateSizeAllowKeywords(): boolean {
  // Each syntax in its own try/catch: an engine may throw on the
  // (property, value) form while accepting the condition-text form.
  const check = (query: () => boolean): boolean => {
    try {
      return query();
    } catch {
      return false;
    }
  };
  return (
    check(() => CSS.supports("interpolate-size", "allow-keywords")) ||
    check(() => CSS.supports("interpolate-size: allow-keywords"))
  );
}

function clearSettingsBodyHeightConstraint(): void {
  if (!settingsBodyEl) return;
  settingsBodyEl.style.height = "";
  settingsBodyEl.style.overflow = "";
}

// While a fallback close is animating, `open` is still set, so the
// `[open]` gear-rotation rule would keep the gear rotated until the
// very end. Reflect the toggle *intent* instead (style.css zeroes
// the transform under this class), matching the native path where
// the gear un-rotates concurrently with the height animation. Scoped
// to a running animation: keyed on intent alone it would linger
// while the panel sits closed and suppress the gear's hover/focus
// rotation there.
function syncSettingsClosingClass(): void {
  settingsPanel.classList.toggle(
    "settings-js-closing",
    settingsJsHeightFallback && !settingsTargetOpen && settingsHeightAnimation !== null,
  );
}

// Land directly on the last requested state: drop the animation and
// its inline height/overflow constraint, then apply `open`. Used for
// reduced-motion toggles and to un-clip after a mid-animation resize
// (panel content height may have changed under the animation).
function setSettingsOpenInstant(open: boolean): void {
  const animation = settingsHeightAnimation;
  settingsHeightAnimation = null;
  settingsHeightAnimationSeq += 1;
  if (animation) {
    try {
      animation.cancel();
    } catch {
      // Already finished/cancelled; finalising below is enough.
    }
  }
  clearSettingsBodyHeightConstraint();
  settingsTargetOpen = open;
  settingsPanel.open = open;
  syncSettingsClosingClass();
}

function cancelSettingsHeightAnimationToFinal(): void {
  setSettingsOpenInstant(settingsTargetOpen);
}

function setSettingsOpenAnimated(open: boolean): void {
  // Engines with the CSS path never reach here from the summary
  // handler; keep a plain assignment as a safe default regardless.
  if (!settingsJsHeightFallback) {
    settingsTargetOpen = open;
    settingsPanel.open = open;
    return;
  }
  if (!settingsBodyEl || prefersReducedMotion()) {
    setSettingsOpenInstant(open);
    return;
  }

  const interrupting = settingsHeightAnimation !== null;
  if (interrupting ? settingsTargetOpen === open : settingsPanel.open === open) {
    // Already settled at / heading to the requested state (e.g. the
    // collapsed-rail gear re-asserting `open` on an open panel, whose
    // body the sidebar expansion has just revealed again).
    settingsTargetOpen = open;
    syncSettingsClosingClass();
    return;
  }
  settingsTargetOpen = open;
  syncSettingsClosingClass();

  let fromHeight: number;
  let naturalHeight: number;
  if (interrupting) {
    // Reverse from wherever the interrupted animation currently is;
    // scrollHeight still reports the full content height while the
    // body is clipped by the running animation/inline height.
    fromHeight = settingsBodyEl.getBoundingClientRect().height;
    naturalHeight = settingsBodyEl.scrollHeight;
  } else if (open) {
    // Reveal synchronously so scrollHeight is measurable, then pin
    // the body to 0px below — all in this task, before any paint, so
    // there is no flash of the fully-open panel.
    settingsPanel.open = true;
    naturalHeight = settingsBodyEl.scrollHeight;
    fromHeight = 0;
  } else {
    fromHeight = settingsBodyEl.getBoundingClientRect().height;
    naturalHeight = settingsBodyEl.scrollHeight;
  }
  const toHeight = open ? naturalHeight : 0;
  if (!Number.isFinite(naturalHeight) || naturalHeight <= 0 || fromHeight === toHeight) {
    setSettingsOpenInstant(open);
    return;
  }

  const previousAnimation = settingsHeightAnimation;
  settingsHeightAnimationSeq += 1;
  const seq = settingsHeightAnimationSeq;
  if (previousAnimation) {
    try {
      previousAnimation.cancel();
    } catch {
      // Superseded below either way.
    }
  }

  settingsBodyEl.style.height = `${fromHeight}px`;
  settingsBodyEl.style.overflow = "hidden";
  let animation: Animation;
  try {
    animation = settingsBodyEl.animate(
      [{ height: `${fromHeight}px` }, { height: `${toHeight}px` }],
      {
        // Scale by distance travelled so reversing mid-animation
        // keeps the same speed instead of restarting a full 300ms.
        duration: Math.max(
          1,
          Math.round(
            (SETTINGS_HEIGHT_ANIMATION_MS * Math.abs(toHeight - fromHeight)) /
              naturalHeight,
          ),
        ),
        easing: "ease",
        fill: "forwards",
      },
    );
  } catch (err) {
    console.error("settings height animation failed", err);
    setSettingsOpenInstant(open);
    return;
  }
  settingsHeightAnimation = animation;
  syncSettingsClosingClass();

  // Shared by finish and external cancel (e.g. the body becoming
  // display:none). Our own cancel() calls bump the sequence first,
  // so they cannot re-enter here. Clearing the inline constraint
  // and applying the final `open` in the same task means a close
  // never flashes the full-height body for a frame.
  const finalize = () => {
    if (seq !== settingsHeightAnimationSeq || settingsHeightAnimation !== animation) return;
    settingsHeightAnimation = null;
    settingsHeightAnimationSeq += 1;
    try {
      animation.cancel();
    } catch {
      // Already finished; clearing below is enough.
    }
    clearSettingsBodyHeightConstraint();
    settingsTargetOpen = open;
    settingsPanel.open = open;
    syncSettingsClosingClass();
  };
  animation.onfinish = finalize;
  animation.oncancel = finalize;
}

function toggleSettingsOpenAnimated(): void {
  const currentIntent = settingsHeightAnimation ? settingsTargetOpen : settingsPanel.open;
  setSettingsOpenAnimated(!currentIntent);
}

// One-time activation, called from init() before the summary handler
// is registered. On engines WITH `interpolate-size: allow-keywords`
// (Windows WebView2/Chromium) this is a no-op and the handler keeps
// the native details/CSS behaviour exactly as before.
function initSettingsHeightFallback(): void {
  if (supportsInterpolateSizeAllowKeywords()) return;
  if (!settingsBodyEl || typeof settingsBodyEl.animate !== "function") return;
  settingsJsHeightFallback = true;
  settingsPanel.classList.add("settings-js-height-fallback");
  settingsTargetOpen = settingsPanel.open;
  syncSettingsClosingClass();

  // A resize mid-animation can change the panel's natural height
  // (e.g. the vault path wraps) out from under the fixed-px inline
  // height, leaving it clipped — jump to the final state instead.
  window.addEventListener("resize", () => {
    if (settingsHeightAnimation) cancelSettingsHeightAnimationToFinal();
  });

  // Turning reduced motion on mid-animation likewise lands on the
  // final state immediately instead of finishing the animation.
  try {
    const motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onMotionChange = () => {
      if (motionQuery.matches && settingsHeightAnimation) {
        cancelSettingsHeightAnimationToFinal();
      }
    };
    if (typeof motionQuery.addEventListener === "function") {
      motionQuery.addEventListener("change", onMotionChange);
    } else {
      // Older WebKit only has the deprecated MediaQueryList.addListener.
      (motionQuery as MediaQueryList & {
        addListener?: (listener: () => void) => void;
      }).addListener?.(onMotionChange);
    }
  } catch {
    // Motion-change tracking is best-effort; toggles still check
    // prefersReducedMotion() live at click time.
  }
}

// Single writer for the vault-path display in Advanced Options (the
// only remaining .vault-path mirror now that the sidebar quick settings
// no longer show the vault folder): the shortened display text and the
// full-path tooltip update together. currentVaultPath is updated by
// callers as before.
function syncVaultPathUi(path: string): void {
  const display = formatVaultDisplayPath(path);
  vaultPathEls.forEach((pathEl) => {
    pathEl.textContent = display;
    pathEl.title = path;
  });
}

function openVaultFolder(): void {
  void invoke("open_vault").catch(() => undefined);
}

// Shared post-switch UI state for both "Change folder…" (set_vault)
// and "Create new vault…" (create_vault): retain the resolved absolute
// path, clear per-note/conflict state from the old vault, reload the
// list, open the first note if any, and keep keyboard focus inside
// Advanced Options when the switch started there.
async function applyVaultSwitch(resolved: string): Promise<void> {
  // Retain the full resolved absolute path for sidebar PDFs; every
  // .vault-path mirror shows only the shortened display form.
  currentVaultPath = resolved;
  syncVaultPathUi(resolved);
  currentFilename = null;
  // The unsupported pane referred to the OLD vault; clear it
  // explicitly rather than relying on refreshList's stale-entry
  // cleanup (a same-named relative path may exist in the new vault).
  clearUnsupportedFile();
  saveGeneration++; // supersede any save still in flight for the old vault
  conflictDiskContent = null;
  conflictBanner.hidden = true;
  await refreshList();
  const first = firstNoteEntry(notes);
  if (first) await openNote(first.relativePath);
  // openNote focuses the editor; keep keyboard focus inside the dialog
  // when the vault change was started from Advanced Options.
  if (!advancedOptionsModal.hidden) focusAdvancedOptionsDialog();
}

async function changeVaultFolder(): Promise<void> {
  const selected = await openDialog({ directory: true, multiple: false, title: "Choose vault folder" });
  if (!selected || typeof selected !== "string") return;
  try {
    const resolved = await invoke<string>("set_vault", { path: selected });
    await applyVaultSwitch(resolved);
  } catch (err) {
    console.error("set_vault failed", err);
    setStatus("Could not change vault folder");
  }
}

async function loadSettings(): Promise<void> {
  try {
    const settings = await invoke<ResolvedSettings>("get_settings");
    // Retain the full absolute path for building sidebar PDF paths;
    // every .vault-path mirror only ever shows the shortened display form.
    currentVaultPath = settings.vaultPath;
    syncVaultPathUi(settings.vaultPath);
    syncAutostartUi(settings.autostart === true);
    syncAlwaysOnTopUi(settings.alwaysOnTop === true);
    // Startup restore: animate:false so the persisted state appears
    // instantly on launch instead of sliding in.
    syncSidebarCollapsedUi(settings.sidebarCollapsed === true, { animate: false });
    if (settings.sidebarWidth != null) setSidebarWidth(settings.sidebarWidth);
    persistedAccentTheme = applyAccentTheme(settings.accentTheme);
    persistedEditorFontSize = applyEditorFontSize(settings.editorFontSize);
  } catch (err) {
    console.error("get_settings failed", err);
  }
}

async function init(): Promise<void> {
  syncNotePaneVisibility(); // startup: no note/PDF yet, so show the empty state
  initAdvancedOptionsModal();
  statusbarCommandsLink.addEventListener("click", (e) => {
    e.preventDefault();
    openAdvancedOptionsModal(statusbarCommandsLink, "commands");
  });
  newNoteBtn.addEventListener("click", () => void openNewFileModal(newNoteBtn));
  emptyCreateBtn.addEventListener("click", () => {
    setEmptyStateError(null);
    void openNewFileModal(emptyCreateBtn);
  });
  emptyImportBtn.addEventListener("click", () => void importNote());
  emptyPdfBtn.addEventListener("click", () => void openPdfFromEmptyState());
  newFileForm.addEventListener("submit", (e) => {
    e.preventDefault();
    void submitNewFileModal();
  });
  newFileCancelBtn.addEventListener("click", () => {
    if (!newFileSubmitting) closeNewFileModal();
  });
  newFileModal.addEventListener("click", (e) => {
    if (e.target === newFileModal && !newFileSubmitting) closeNewFileModal();
  });
  newVaultForm.addEventListener("submit", (e) => {
    e.preventDefault();
    void submitNewVaultModal();
  });
  newVaultCancelBtn.addEventListener("click", () => {
    if (!newVaultSubmitting) closeNewVaultModal();
  });
  newVaultModal.addEventListener("click", (e) => {
    if (e.target === newVaultModal && !newVaultSubmitting) closeNewVaultModal();
  });
  searchEl.addEventListener("input", renderList);

  sidebarToggleBtn.addEventListener("click", () => {
    void applySidebarCollapsed(!sidebarCollapsed);
  });

  // Collapsed-rail magnifier: expand the sidebar, then focus the
  // search input (only when the expand actually took effect).
  searchToggleBtn.addEventListener("click", async () => {
    const applied = await applySidebarCollapsed(false);
    if (applied && !sidebarCollapsed) searchEl.focus();
  });

  // Settings gear: one coherent click path (mouse and keyboard
  // Enter/Space on the summary both surface as click). When the sidebar
  // is collapsed, the summary opens the Advanced Options modal instead:
  // the sidebar stays collapsed and the inline details.open state is
  // left untouched (the body is hidden in the rail). Expanded, engines
  // with `interpolate-size` keep the exact previous behaviour — native
  // details toggling drives the CSS height animation; fallback engines
  // (no `interpolate-size`) preventDefault so native toggling cannot
  // double-toggle against the JS animation, and toggle via the WAAPI
  // helper instead.
  initSettingsHeightFallback();
  const settingsSummary = settingsPanel.querySelector("summary");
  settingsSummary?.addEventListener("click", (e) => {
    if (sidebarCollapsed) {
      e.preventDefault();
      if (settingsSummary) openAdvancedOptionsModal(settingsSummary);
      return;
    }
    if (!settingsJsHeightFallback) return;
    e.preventDefault();
    toggleSettingsOpenAnimated();
  });

  sidebarResizer.addEventListener("pointerdown", (e) => {
    if (sidebarCollapsed) return;
    if (e.button !== 0) return;
    e.preventDefault();
    sidebarResizer.setPointerCapture(e.pointerId);
    document.body.classList.add("resizing-sidebar");
    const startX = e.clientX;
    const startWidth = sidebarWidth;
    const onMove = (ev: PointerEvent) => {
      if (sidebarCollapsed) return;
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
    if (sidebarCollapsed) return;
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
    const current = notes.find((n) => n.relativePath === currentFilename);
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
  // One delegated listener on the persistent preview element: it
  // survives innerHTML re-renders and handles every rendered task
  // checkbox (mouse click, and Space on a focused checkbox, which
  // browsers surface as a click) without per-render listeners.
  previewEl.addEventListener("click", handlePreviewCheckboxClick);
  // Same delegated pattern for preview heading fold toggles: one
  // listener on the persistent preview element, targets inside
  // .preview-fold-toggle only, so it survives re-renders and never
  // overlaps the checkbox handler's targets.
  previewEl.addEventListener("click", handlePreviewFoldToggleClick);

  alwaysOnTopBtn.addEventListener("click", () => {
    void applyAlwaysOnTop(!alwaysOnTop);
  });

  el<HTMLButtonElement>("reveal-note").addEventListener("click", () => {
    if (currentFilename) void invoke("reveal_note", { filename: currentFilename }).catch(() => undefined);
  });
  el<HTMLButtonElement>("delete-note").addEventListener("click", () => void deleteCurrent());

  el<HTMLButtonElement>("conflict-reload").addEventListener("click", async () => {
    if (conflictDiskContent === null || !currentFilename) return;
    const relativePath = currentFilename;
    // "Discard Current & Load Disk Version": supersede any save that was
    // already in flight when the conflict was detected, and wait for it
    // to settle before re-reading: its write may still land (disk =
    // current editor content), and the re-read must observe that outcome
    // instead of loading a stale snapshot that diverges from disk.
    saveGeneration++;
    if (saveInFlight) await saveInFlight.catch(() => undefined);
    if (relativePath !== currentFilename || conflictDiskContent === null) return;

    // Re-read at click time rather than trusting the banner's snapshot:
    // the file may have been edited again while the banner was up, and
    // editor === savedContent === disk must hold before claiming "Saved".
    // If a newer external edit is detected (banner snapshot changes) while
    // a re-read is in flight, loop and re-read again so we load the newest.
    for (;;) {
      if (relativePath !== currentFilename || conflictDiskContent === null) return;
      const bannerSnapshot: string = conflictDiskContent;
      let disk: string;
      try {
        disk = await invoke<string>("read_note", { filename: relativePath });
      } catch (err) {
        console.error("read_note failed", err);
        // e.g. deleted externally: never claim Saved for off-disk content.
        // Keep the banner (and "Save Current" as the way to recreate the file).
        setStatus("Could not load disk version");
        return;
      }
      if (relativePath !== currentFilename || conflictDiskContent === null) return;
      if (conflictDiskContent !== bannerSnapshot) continue;

      savedContent = disk;
      setEditorContent(disk); // fires the editor listener → reschedules autosave…
      conflictDiskContent = null;
      conflictBanner.hidden = true;
      updateWordCount();
      scheduleAutosave.cancel(); // …so cancel AFTER setting the content
      setStatus("Saved");
      // The preview pane must follow the discard-load too: full
      // preview is not re-rendered by the editor listener (only split
      // is, debounced), so sync explicitly (sequence-guarded).
      void syncPreviewAfterContentSwap();
      return;
    }
  });
  el<HTMLButtonElement>("conflict-keep").addEventListener("click", async () => {
    if (conflictDiskContent === null) return;
    // "Save Current": clear the pending state first (this is what lets a
    // save run at all), then force the write: editor may already equal
    // savedContent if an autosave flushed just before the conflict was
    // detected, in which case a plain flushSave() would early-return on
    // !isDirty() and leave the external version on disk. force guarantees
    // the current editor content reaches disk.
    // On failure flushSave sets "Save failed" and the editor stays unsaved.
    conflictDiskContent = null;
    conflictBanner.hidden = true;
    await flushSave({ force: true });
  });

  document.querySelectorAll<HTMLButtonElement>(".open-vault-btn").forEach((btn) => {
    btn.addEventListener("click", () => openVaultFolder());
  });

  document.querySelectorAll<HTMLButtonElement>(".change-vault-btn").forEach((btn) => {
    btn.addEventListener("click", () => void changeVaultFolder());
  });

  createVaultBtns.forEach((btn) => {
    btn.addEventListener("click", () => void startCreateVaultFlow(btn));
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

  // Editor font size: `input` is live visual only (CSS var + every
  // mirror slider + every value label via applyEditorFontSize, nothing
  // persisted); `change` (drag release / keyboard commit) persists
  // through the backend, applying its clamped return value, and rolls
  // slider+label+var back together on failure. `change` events while a
  // persist is in flight are ignored (see editorFontSizePersistInFlight)
  // — sequential changes after completion persist normally, mirroring
  // the accent handler.
  editorFontSizeSliders.forEach((slider) => {
    slider.addEventListener("input", () => {
      applyEditorFontSize(slider.valueAsNumber);
    });

    slider.addEventListener("change", async () => {
      if (editorFontSizePersistInFlight) return;
      const previousPersisted = persistedEditorFontSize;
      const current = applyEditorFontSize(slider.valueAsNumber);
      if (current === previousPersisted) return;
      editorFontSizePersistInFlight = true;
      try {
        const applied = await invoke<number>("set_editor_font_size", { fontSize: current });
        persistedEditorFontSize = applyEditorFontSize(applied);
      } catch (err) {
        console.error("set_editor_font_size failed", err);
        applyEditorFontSize(previousPersisted);
      } finally {
        editorFontSizePersistInFlight = false;
      }
    });
  });

  autostartToggles.forEach((toggle) => {
    toggle.addEventListener("change", () => {
      void applyAutostart(toggle.checked);
    });
  });

  alwaysOnTopToggles.forEach((toggle) => {
    toggle.addEventListener("change", () => {
      void applyAlwaysOnTop(toggle.checked);
    });
  });

  // Manual update checks; the silent startup check is scheduled at the
  // end of init() once the rest of the UI has loaded.
  checkForUpdatesBtns.forEach((btn) => {
    btn.addEventListener("click", () => void checkForUpdates());
  });
  installUpdateBtns.forEach((btn) => {
    btn.addEventListener("click", () => void installPendingUpdate());
  });
  // Lower-right startup update notification: install reuses the shared
  // updater flow; dismiss/close/Escape hide it without clearing the
  // pending update, so Settings/Advanced Options can still install later.
  updateNotificationInstallBtn.addEventListener("click", () =>
    void installPendingUpdate(),
  );
  updateNotificationDismissBtn.addEventListener("click", dismissUpdateNotification);
  updateNotificationCloseBtn.addEventListener("click", dismissUpdateNotification);

  document.addEventListener("keydown", (e) => {
    // The new-vault modal may sit above Advanced Options and is the
    // topmost dialog whenever open: Escape closes only it, Tab stays
    // trapped inside, and no in-app shortcut reaches anything behind it.
    if (!newVaultModal.hidden) {
      if (e.key === "Escape") {
        e.preventDefault();
        if (!newVaultSubmitting) closeNewVaultModal();
        return;
      }
      if (e.key === "Tab") {
        trapNewVaultModalFocus(e);
        return;
      }
      return;
    }
    // The Advanced Options dialog owns the keyboard while it is open:
    // Escape closes it, Tab stays trapped inside, and no in-app shortcut
    // (Ctrl/Cmd+P/S/N etc.) reaches the note behind it.
    if (!advancedOptionsModal.hidden) {
      if (e.key === "Escape") {
        e.preventDefault();
        closeAdvancedOptionsModal();
        return;
      }
      if (e.key === "Tab") {
        trapAdvancedOptionsFocus(e);
        return;
      }
      return;
    }
    if (!newFileModal.hidden) {
      if (e.key === "Escape") {
        e.preventDefault();
        if (!newFileSubmitting) closeNewFileModal();
        return;
      }
      if (e.key === "Tab") {
        trapNewFileModalFocus(e);
        return;
      }
    }
    // The corner update notification is a non-modal toast: Escape
    // dismisses it once the full-screen dialogs above have had their own
    // Escape handling.
    if (!updateNotificationEl.hidden && e.key === "Escape") {
      e.preventDefault();
      dismissUpdateNotification();
      return;
    }
    const mod = e.ctrlKey || e.metaKey;
    if (!mod) return;
    const key = e.key.toLowerCase();
    if (key === "p") {
      e.preventDefault();
      void togglePreview();
    } else if (key === "s") {
      e.preventDefault();
      // During a genuine conflict the banner owns the choice: Ctrl+S must
      // neither silently do nothing nor force-overwrite the disk version
      // (only the banner's "Save Current" button may do the latter, via
      // flushSave({ force: true }) after clearing the conflict).
      if (conflictDiskContent !== null) {
        setStatus("Resolve the conflict first");
      } else {
        void flushSave();
      }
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
    if (
      lastOpened &&
      notes.some((n) => n.relativePath === lastOpened && n.kind === "note")
    ) {
      initial = lastOpened;
    }
  } catch {
    // fall through to the most recent note
  }
  initial ??= firstNoteEntry(notes)?.relativePath;
  if (initial) await openNote(initial);

  // Non-blocking: schedule the silent update check only now that the
  // initial settings, note list, and note/empty state are in place.
  checkForUpdatesOnStartup();
}

void init().catch((err) => console.error("startup failed", err));
