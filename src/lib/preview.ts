import DOMPurify from "dompurify";
import { marked } from "marked";

marked.setOptions({ gfm: true, breaks: true });

/**
 * Render Markdown to sanitized HTML for the preview pane.
 * DOMPurify is mandatory: note content is user/external data and must
 * never be injected into the webview unsanitized.
 */
export async function renderPreview(markdown: string): Promise<string> {
  const html = await marked.parse(markdown);
  return DOMPurify.sanitize(String(html));
}
