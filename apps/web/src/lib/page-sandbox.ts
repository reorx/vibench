// HTML artifacts on the hosted page, run on a site of their own (kb/plans/2026-11-10-design-session-
// artifact-pages.md「C 期」, kb/docs/web/hosted.md「文件的预览和下载」). A page an agent wrote must not
// run at the app's origin; on the sandbox site (VIBENCH_SANDBOX_ORIGIN, artifact.vibench.dev) the
// shell (apps/web/sandbox/) puts it in a `sandbox="allow-scripts"` blob: frame: an opaque origin
// under the site's CSP, which lets it load only the page format's CDNs and fonts and fetch nothing.
//
// The app frames the shell (`allow-scripts allow-same-origin`, so the shell stays at the sandbox's
// origin and its messages can be told by it). The shell says ready to the app's origin; the app sends
// the page once, as a page shows it (with its skeleton); the shell renders it and says rendered. The
// app reads only the sandbox's origin from the frame it shows, the shell only the app's origin from
// its parent; a version either does not know is not rendered, and the viewer says the sandbox cannot
// open. The shell is always the newest release's, the app may be one of the last 90 days (it goes with its
// Mac's versions, kb/docs/web/hosted.md「网页跟着 Mac 的版本走」): change a message only so that all of those
// still work. No DOM: the shell imports it too.
//
// An embedded preview in a plan (kb/plans/2026-11-14-plan-artifact-links/inline-preview.md) also
// needs the page's size. The page sent for it ends with PAGE_MEASURE_SCRIPT, which reports to its
// parent, the shell; the shell passes on as `size` what its own inner frame sent and readPageSize
// reads, four numbers and nothing else; the app reads them the same way again, after rendered only,
// and keeps them within its own limits (lib/embed-size.ts). A type the release before does not know
// is ignored by it, so the version stays; an app with an older shell gets no size.
//
// A page shown to be marked (kb/plans/2026-12-23-viewer-annotation/index.md) has the marking script in
// it. After rendered the shell passes on `mark`, what that script says, and to it `marks`, what the
// viewer says, each read by packages/connection src/page-marks.ts on both sides. An older shell passes
// on neither: the page never says it can be marked, and cannot be.

import { type PageSize, readPageSize } from '@vibench/connection/artifact-page';
import {
  type PageSays,
  pageSays,
  readPageSaid,
  readViewerSaid,
  type ViewerSays,
  viewerSays,
} from '@vibench/connection/page-marks';

/** The messages' version: `v` of every message either side sends. */
export const SANDBOX_VERSION = 1;

/** How long the shell has to answer (ready after the frame is put in, rendered after the page is sent). */
export const SANDBOX_TIMEOUT = 8_000;

/** Where the hosted page runs HTML artifacts. */
export interface PageSandbox {
  /** The sandbox site's origin: the only one whose messages are read, from the frame shown only. */
  origin: string;
  /** The shell's address there. */
  frame: string;
  /** How long the shell has to answer before the viewer says it cannot open. */
  timeout: number;
}

/** The sandbox of a build with this sandbox origin; none without one (development, a build not given it). */
export function pageSandbox(origin: string | null): PageSandbox | undefined {
  return origin ? { origin, frame: `${origin}/frame.html`, timeout: SANDBOX_TIMEOUT } : undefined;
}

/** What the shell says: it is ready for a page, it has rendered the page. */
export interface ShellMessage {
  v: typeof SANDBOX_VERSION;
  type: 'ready' | 'rendered';
}

/** What the app says: the page to render, whole. */
export interface RenderMessage {
  v: typeof SANDBOX_VERSION;
  type: 'render';
  html: string;
}

/** What the shell passes on after rendered: the size the page in its frame reported, in CSS pixels. */
export interface SizeMessage extends PageSize {
  v: typeof SANDBOX_VERSION;
  type: 'size';
}

/** What the shell passes on after rendered of what the marking script says. */
export type MarkMessage = { v: typeof SANDBOX_VERSION; type: 'mark' } & ReturnType<typeof pageSays>;

/** What the app says to the marking script. */
export type MarksMessage = { v: typeof SANDBOX_VERSION; type: 'marks' } & ReturnType<typeof viewerSays>;

export function shellMessage(type: ShellMessage['type']): ShellMessage {
  return { v: SANDBOX_VERSION, type };
}

export function sizeMessage({ w, h, vw, vh }: PageSize): SizeMessage {
  return { v: SANDBOX_VERSION, type: 'size', w, h, vw, vh };
}

/**
 * The shell's side: what it passes on to the app of a message it heard, with `inner` the window of
 * the frame it made for the page (none before it rendered). Only that window's, at the opaque
 * origin a sandboxed frame has ("null"), and only a size readPageSize reads; anything else is
 * undefined and goes nowhere.
 */
export function relayedSize(event: { origin: string; source: unknown; data: unknown }, inner: unknown): SizeMessage | undefined {
  const size = isInner(event, inner) ? readPageSize(event.data) : undefined;
  return size && sizeMessage(size);
}

/** The same of what the marking script says, as readPageSaid reads it. */
export function relayedMarks(event: { origin: string; source: unknown; data: unknown }, inner: unknown): MarkMessage | undefined {
  const said = isInner(event, inner) ? readPageSaid(event.data) : undefined;
  return said && { v: SANDBOX_VERSION, type: 'mark', ...pageSays(said) };
}

const isInner = (event: { origin: string; source: unknown }, inner: unknown) =>
  inner != null && event.source === inner && event.origin === 'null';

/** The shell's side: what the app has it tell the page it rendered; undefined for anything else. */
export function toldPage(data: unknown): ReturnType<typeof viewerSays> | undefined {
  const message = fields(data);
  const said = message?.v === SANDBOX_VERSION && message.type === 'marks' ? readViewerSaid(data) : undefined;
  return said && viewerSays(said);
}

export function renderMessage(html: string): RenderMessage {
  return { v: SANDBOX_VERSION, type: 'render', html };
}

function fields(data: unknown): { v?: unknown; type?: unknown; html?: unknown } | undefined {
  return typeof data === 'object' && data !== null && !Array.isArray(data) ? data : undefined;
}

/** The shell's side: the page a render of this version carries; undefined for anything else, which it does not render. */
export function renderedHtml(data: unknown): string | undefined {
  const message = fields(data);
  if (message?.v !== SANDBOX_VERSION || message.type !== 'render' || typeof message.html !== 'string') return undefined;
  return message.html;
}

/**
 * The app's side, for a message already known to be the shell's (its origin and window): ready or
 * rendered of this version, or the four numbers of its size (read as readPageSize reads the page's
 * own report); other_version for a shell of another release, whatever it says; undefined for what
 * is no message of the shell's, a size whose numbers are none too. What it passes on of the marking
 * script: readShellMark.
 */
export function readShellMessage(data: unknown): ShellMessage['type'] | 'other_version' | PageSize | undefined {
  const message = fields(data);
  if (typeof message?.v !== 'number') return undefined;
  if (message.type === 'size') {
    const size = readPageSize({ vibenchPageSize: message });
    return size && (message.v === SANDBOX_VERSION ? size : 'other_version');
  }
  if (message.type !== 'ready' && message.type !== 'rendered') return undefined;
  return message.v === SANDBOX_VERSION ? message.type : 'other_version';
}

/** Of a message already known to be the shell's: what the marking script said, read as the shell read it. */
export function readShellMark(data: unknown): PageSays | undefined {
  const message = fields(data);
  return message?.v === SANDBOX_VERSION && message.type === 'mark' ? readPageSaid(data) : undefined;
}

/** opening: the shell is not ready yet; ready: it is, the page is sent once it is read; rendered: shown; failed: the sandbox cannot open. */
export type SandboxStatus = 'opening' | 'ready' | 'rendered' | 'failed';

export interface SandboxViewOptions {
  sandbox: PageSandbox;
  /** The outer frame's window as it is now: only its messages are the shell's. */
  frame: () => unknown;
  /** Sends the page to the shell, and what is said to the page, at the sandbox's origin only. */
  post: (message: RenderMessage | MarksMessage) => void;
  changed: (status: SandboxStatus) => void;
  /**
   * Every size the page reports once it is rendered, as the shell passed it on: for an embedded
   * preview, whose page was sent with the measuring script (embedDocument). The numbers are the
   * page's word: finite and not negative, nothing more.
   */
  onSize?: (size: PageSize) => void;
  /** What the marking script in the page says once it is rendered (withMarks), as the shell passed it on. */
  onPageSaid?: (said: PageSays) => void;
}

/**
 * One opening of the shell, for one page: from the frame put in to the page rendered, or to failed
 * when the shell does not answer in time or is of another version. The time it takes to read the
 * page is not the shell's: no clock runs between ready and the page being there. A new opening (再试
 * 一次) is a new view. Once rendered, all that is still read is the page's size and what its marking
 * script says, for whoever asked for it (`onSize`, `onPageSaid`).
 */
export class SandboxView {
  status: SandboxStatus = 'opening';
  private readonly options: SandboxViewOptions;
  private html: string | undefined;
  private sent = false;
  private closed = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: SandboxViewOptions) {
    this.options = options;
  }

  /** The frame is in: the shell has its time to say it is ready. */
  open(): void {
    this.clock();
  }

  /** A message to the page: only the shell's, from the sandbox's origin and the frame shown, is read. */
  message(event: { origin: string; source: unknown; data: unknown }): void {
    if (this.closed || this.status === 'failed') return;
    if (event.origin !== this.options.sandbox.origin || event.source == null || event.source !== this.options.frame()) return;
    const said = readShellMessage(event.data);
    // A size counts only once the page is shown; shown, nothing else does.
    if (typeof said === 'object') {
      if (this.status === 'rendered') this.options.onSize?.(said);
      return;
    }
    if (this.status === 'rendered') {
      const marked = this.options.onPageSaid && readShellMark(event.data);
      if (marked) this.options.onPageSaid!(marked);
      return;
    }
    if (said === 'other_version') return this.fail();
    if (said === 'ready' && this.status === 'opening') {
      this.stopClock();
      this.set('ready');
      this.send();
    } else if (said === 'rendered' && this.status === 'ready' && this.sent) {
      this.stopClock();
      this.set('rendered');
    }
  }

  /** The page is read, as a page shows it: sent as soon as the shell is ready. */
  document(html: string): void {
    if (this.closed || this.html !== undefined) return;
    this.html = html;
    this.send();
  }

  /** To the marking script of the page, once it is rendered. */
  tell(said: ViewerSays): void {
    if (this.closed || this.status !== 'rendered') return;
    this.options.post({ v: SANDBOX_VERSION, type: 'marks', ...viewerSays(said) });
  }

  /** Shown no more: no clock, nothing more read or sent. */
  close(): void {
    this.closed = true;
    this.stopClock();
  }

  private send(): void {
    if (this.status !== 'ready' || this.sent || this.html === undefined) return;
    this.sent = true;
    this.options.post(renderMessage(this.html));
    this.clock();
  }

  private clock(): void {
    this.stopClock();
    this.timer = setTimeout(() => this.fail(), this.options.sandbox.timeout);
  }

  private stopClock(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private fail(): void {
    this.stopClock();
    this.set('failed');
  }

  private set(status: SandboxStatus): void {
    this.status = status;
    this.options.changed(status);
  }
}
