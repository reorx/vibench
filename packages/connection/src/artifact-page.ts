// Pages in the format of Claude Code's design skill (artifact-design), the way Vibench shows them: a
// page fragment is only the page's content, starting with its <title> and <style>, with no <!doctype>,
// <html>, <head> or <body>; whoever shows it puts PAGE_SKELETON in front. The Server does it for the
// Mac's own page (GET …/files/:fileId?view=page), the hosted page after reading the file through the
// tunnel; both with these same bytes. A complete document is shown as it is. No dependencies, so it
// runs in the browser.
//
// An embedded preview in a plan (kb/plans/2026-11-14-plan-artifact-links/inline-preview.md) shows
// embedDocument's text instead: the same page, its own CSP and refresh metas taken out, and
// PAGE_MEASURE_SCRIPT at its end, which reports the page's size to the frame's parent. The Server
// makes it for the Mac's own page (…?view=embed), the hosted page before it sends the page to its
// sandbox; readPageSize reads the report on the other side.
//
// Taken from Claude Code 2.1.321 (2026-11-10): the skeleton its published pages get and the hosts the
// skill allows. After an upgrade, read the skill again and change both here when they changed
// (kb/docs/claude-code-behavior.md).

/**
 * What a page fragment is shown after: a charset, a viewport for phones (`viewport-fit=cover`) and the
 * skill's small reset (light `color-scheme`, `:root` padded by the safe-area insets top and bottom,
 * no body margin with a 14px system font, images no wider than the page, `[hidden]` hidden). Only a
 * prefix: the browser closes <body> and <html> by itself, so a file read in chunks needs nothing at
 * its end.
 */
export const PAGE_SKELETON =
  '<!doctype html><html><head><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">' +
  '<style>:root{color-scheme:light;box-sizing:border-box;padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)}' +
  'html{scroll-padding-top:env(safe-area-inset-top,0px)}' +
  'body{margin:0;padding:0;font:14px -apple-system,BlinkMacSystemFont,sans-serif;background:#fff;color:#000}' +
  'img{max-width:100%}[hidden]:not([hidden=until-found i]){display:none!important}</style></head><body>';

/** How much of a file's beginning tells whether it is a fragment: what follows is not looked at. */
export const PAGE_SNIFF_BYTES = 1024;

/** Where a page's external scripts may come from (CSP source expressions; jsDelivr only under /npm/). */
export const PAGE_SCRIPT_SOURCES = [
  'https://cdnjs.cloudflare.com',
  'https://cdn.jsdelivr.net/npm/',
  'https://unpkg.com',
  'https://cdn.tailwindcss.com',
  'https://code.jquery.com',
] as const;
/** Where a page's external stylesheets may come from: Google Fonts. */
export const PAGE_STYLE_SOURCES = ['https://fonts.googleapis.com'] as const;
/** Where the fonts of those stylesheets come from. */
export const PAGE_FONT_SOURCES = ['https://fonts.gstatic.com'] as const;

const SPACE = /^[\t\n\f\r ]*/;
const DOCUMENT_START = /^(?:<!doctype|<html(?=[\t\n\f\r />]|$))/i;

/**
 * Whether a file whose first bytes are `head` is a page fragment: past a byte order mark, white space
 * and comments, it starts with neither `<!doctype` nor `<html`. Only the first PAGE_SNIFF_BYTES are
 * read, decoded as UTF-8; a comment still open where they end says nothing, and the file is shown as
 * it is.
 */
export function isPageFragment(head: Uint8Array): boolean {
  // TextDecoder drops the byte order mark; a character cut at the end becomes U+FFFD.
  const text = new TextDecoder().decode(head.subarray(0, PAGE_SNIFF_BYTES));
  let at = 0;
  for (;;) {
    at += SPACE.exec(text.slice(at))![0].length;
    if (!text.startsWith('<!--', at)) break;
    // From the first dash, as the HTML parser reads it: `<!-->` and `<!--->` are whole comments too.
    const end = text.indexOf('-->', at + 2);
    if (end < 0) return false;
    at = end + 3;
  }
  return !DOCUMENT_START.test(text.slice(at));
}

/** The largest HTML file an embedded preview reads (whole): the Server's ?view=embed and the hosted page alike. */
export const EMBED_LIMIT = 10 * 1024 * 1024;

/** What PAGE_MEASURE_SCRIPT reports: the document's width and height, and the frame's viewport, in CSS pixels. */
export interface PageSize {
  w: number;
  h: number;
  vw: number;
  vh: number;
}

/**
 * Put at the end of an embedded page: on load, whenever the root or the body changes size, and
 * whenever the frame does (the window's resize), it posts `{vibenchPageSize: {w, h, vw, vh}}` to its
 * parent (any origin: a sandboxed frame's own is null), once per size and viewport. So every change
 * of the frame brings one report measured in the new viewport, even when the page kept its height:
 * whoever sizes the frame can tell the page following the frame from the page growing by itself.
 * `w` is the wider scrollWidth of the root and the body. `h` is the scrollHeight
 * when something is taller than the viewport (the root's never is less than it; the body's is more
 * when the body scrolls by itself); otherwise the document's real height, which can be less than the
 * viewport: the root's bounding height rounded up, or the body's scrollHeight when its content
 * overflows it. What reaches past the root's box without making it taller (an absolutely placed box
 * below a short page) is not counted.
 */
export const PAGE_MEASURE_SCRIPT =
  "<script>(()=>{let last='';const post=()=>{const d=document.documentElement,b=document.body;" +
  'const w=Math.max(d.scrollWidth,b?b.scrollWidth:0),s=Math.max(d.scrollHeight,b?b.scrollHeight:0);' +
  'const h=s>d.clientHeight?s:Math.max(Math.ceil(d.getBoundingClientRect().height),b?b.scrollHeight:0);' +
  "const key=w+'x'+h+'@'+innerWidth+'x'+innerHeight;if(key===last)return;last=key;" +
  "parent.postMessage({vibenchPageSize:{w,h,vw:innerWidth,vh:innerHeight}},'*')};" +
  'const ro=new ResizeObserver(post);ro.observe(document.documentElement);if(document.body)ro.observe(document.body);' +
  "addEventListener('load',post);addEventListener('resize',post)})()</script>";

/**
 * The size in a message from an embedded page (PAGE_MEASURE_SCRIPT's), when it is one: four finite,
 * non-negative numbers, and only those four; anything else is undefined. Whoever uses it still keeps
 * the numbers within its own limits.
 */
export function readPageSize(data: unknown): PageSize | undefined {
  if (!isRecord(data)) return undefined;
  const size = data.vibenchPageSize;
  if (!isRecord(size)) return undefined;
  const { w, h, vw, vh } = size;
  if (![w, h, vw, vh].every((value) => typeof value === 'number' && Number.isFinite(value) && value >= 0)) return undefined;
  return { w: w as number, h: h as number, vw: vw as number, vh: vh as number };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * A page's own Content-Security-Policy (Report-Only too) and refresh metas taken out, wherever they
 * are: one would block what is added to the page, the other take the frame somewhere else.
 */
export function stripPageMetas(html: string): string {
  return html.replace(/<meta\b[^>]*http-equiv\s*=\s*["']?\s*(content-security-policy|refresh)\b[^>]*>/gi, '');
}

/**
 * An HTML file's text as an embedded preview shows it: a page fragment after PAGE_SKELETON (decided
 * as isPageFragment decides on the file's first bytes), a complete document as it is, either without
 * a byte order mark and without its own CSP and refresh metas, and PAGE_MEASURE_SCRIPT at the end
 * (after </html> the parser puts it back in the body). Text that already starts with the skeleton (a
 * page's, as the hosted page reads it) comes out the same as the fragment it was made from.
 */
export function embedDocument(text: string): string {
  return stripPageMetas(pageDocumentOf(text)) + PAGE_MEASURE_SCRIPT;
}

/** An HTML file's text as a page: a fragment after PAGE_SKELETON, less a byte order mark. */
export function pageDocumentOf(text: string): string {
  // The first characters as bytes again, the byte order mark included: the same bytes isPageFragment
  // looks at in the file (as long as the file was UTF-8).
  const fragment = isPageFragment(new TextEncoder().encode(text.slice(0, PAGE_SNIFF_BYTES)));
  const html = text.startsWith('\uFEFF') ? text.slice(1) : text;
  return fragment ? PAGE_SKELETON + html : html;
}
