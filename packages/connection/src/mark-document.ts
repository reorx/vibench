import { EMBED_LIMIT, pageDocumentOf, stripPageMetas } from './artifact-page.ts';
import { PAGE_MARKS_BUNDLE } from './page-marks-script.gen.ts';

// An HTML file with the marking script in it (page/, page-marks.ts): made by the Server for the Mac's own page
// (`?view=mark`), by the viewer for a page that brought files and for the hosted page's sandbox.

/** Past this an HTML file is shown without the script, and cannot be marked. */
export const MARK_LIMIT = EMBED_LIMIT;

export const PAGE_MARKS_SCRIPT = `<script>${PAGE_MARKS_BUNDLE}</script>`;

/**
 * An HTML file's text as `?view=page` shows it, less the page's own CSP and refresh metas, and with the marking script
 * at its end (after </html> the parser puts it back in the body).
 */
export const markDocument = (text: string): string => withMarks(pageDocumentOf(text));

/** The same, of a document that is whole already. */
export const withMarks = (page: string): string => stripPageMetas(page) + PAGE_MARKS_SCRIPT;
