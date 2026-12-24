import { relayedMarks, relayedSize, renderedHtml, shellMessage, toldPage } from '../src/lib/page-sandbox.ts';

// The sandbox site's shell (kb/plans/2026-11-10-design-session-artifact-pages.md「沙箱的壳」), built into
// sandbox/frame.js of a hosted build given a sandbox origin (build/sandbox-shell.ts). The hosted page
// frames frame.html with `sandbox="allow-scripts allow-same-origin"`, so this runs at the sandbox's
// origin, under the site's CSP. It tells the page it is ready, takes one render from it, and puts the
// HTML in a `sandbox="allow-scripts"` blob frame: an opaque origin that inherits this document's
// CSP, so its scripts run but load only the page format's CDNs and fonts, fetch nothing, reach neither
// this shell nor the app, and cannot send any frame elsewhere. The messages are in lib/page-sandbox.ts.
//
// A page sent for an embedded preview in a plan reports its size to this shell (PAGE_MEASURE_SCRIPT,
// from an origin of "null"): what the frame made here sent, and readPageSize reads, goes on to the
// app as `size`, four numbers. A page shown to be marked has the marking script in it: what that and
// the viewer say to each other (packages/connection src/page-marks.ts) is read here too, both ways,
// before it goes on. Nothing else the page says goes anywhere.

declare const __VIBENCH_APP_ORIGIN__: string;

/** The hosted page's origin, written in when the shell is built: never taken from the address or a message. */
const APP_ORIGIN = __VIBENCH_APP_ORIGIN__;

/** Rendered once: a later render, from anyone, changes nothing. */
let rendered = false;
/** The frame the page is in, once rendered: only what its window says is passed on. */
let inner: HTMLIFrameElement | undefined;

window.addEventListener('message', (event) => {
  const said = relayedSize(event, inner?.contentWindow) ?? relayedMarks(event, inner?.contentWindow);
  if (said) return window.parent.postMessage(said, APP_ORIGIN);
  // Only the page framing this shell: the app's origin, and the parent window itself (not the
  // artifact's frame below, whose origin is "null", nor another window at the app's origin).
  if (event.origin !== APP_ORIGIN || event.source !== window.parent) return;
  if (rendered) {
    const told = toldPage(event.data);
    // Its origin is opaque: there is none to name.
    if (told) inner?.contentWindow?.postMessage(told, '*');
    return;
  }
  const html = renderedHtml(event.data);
  // Another version's render, or no render: nothing is shown and nothing is said; the app, hearing
  // nothing, says the sandbox cannot open.
  if (html === undefined) return;
  rendered = true;
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.title = '页面';
  // srcdoc resolves #tab against the shell URL, so History rejects it. A blob
  // has its own URL while sandbox still gives the document an opaque origin.
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
  frame.addEventListener('load', () => URL.revokeObjectURL(url), { once: true });
  frame.src = url;
  inner = frame;
  document.body.replaceChildren(frame);
  window.parent.postMessage(shellMessage('rendered'), APP_ORIGIN);
});

// Opened on its own nothing frames it; framed by another site the CSP's frame-ancestors never lets it load.
if (window.parent !== window) window.parent.postMessage(shellMessage('ready'), APP_ORIGIN);
