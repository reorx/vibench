import { cn } from 'cn';
import { CircleStop, Download, X } from 'lucide-react';
import { embedDocument, type PageSize } from '@vibench/connection/artifact-page';
import { withMarks } from '@vibench/connection/mark-document';
import {
  type CSSProperties,
  type ReactNode,
  type RefObject,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { artifacts } from '@/app/runtime.ts';
import { FaultBox } from '@/components/panel.tsx';
import { Button } from '@/components/ui/button';
import { formatSize } from '@/lib/files.ts';
import type { FileRef } from '@/lib/api/types.ts';
import { inlinePage } from '@/lib/artifact-bundle.ts';
import { type PageSandbox, type SandboxStatus, SandboxView } from '@/lib/page-sandbox.ts';
import type { DownloadHandle, DownloadState } from '@/lib/tunnel/download.ts';
import { DeskView } from './DeskView.tsx';
import { FileShown } from './KeptFiles.tsx';
import { fileShown, isMarkablePage, Markable, useMarksOver } from './markable.ts';
import type { SourceBundle } from './source.ts';
import {
  type HostedPlan,
  PIXEL_LIMIT,
  PREVIEW_LIMIT,
  PreviewError,
  type PreviewKind,
  type PreviewLoader,
} from '@/lib/tunnel/preview.ts';

// Artifacts on the hosted page (kb/plans/2026-10-29-hosted-pwa-relay/tunnel.md「产物读取与下载」, PRD 功能 10):
// nothing points at the host, the bytes come through the tunnel. A preview is read into memory only
// within its limits (lib/tunnel/preview.ts) and let go when it is no longer drawn (the viewer of a
// Coordinator keeps the files looked at: KeptFiles.tsx); an SVG opens in a
// frame that runs no script and loads nothing, its thumbnail a PNG drawn from it; an HTML page runs
// on the build's sandbox site (lib/page-sandbox.ts), or without one in such a frame too; a PDF and
// everything else not previewed is a download, which goes to the browser's own downloads through the
// service worker, with its progress and 取消 here. FileViewer.tsx uses these when the runtime's
// artifact access is the tunnel's; a plan's embedded previews (features/artifact-embed/) read the
// same way and run a page on the same sandbox site (SandboxedEmbed).

/** What these need of a file: an issue's FileRef has it, and so has any file the viewer is given (source.ts). */
type ShownFile = Pick<FileRef, 'name' | 'mime' | 'size' | 'stored'>;

type Held = { status: 'loading' } | { status: 'ready'; value: string } | { status: 'error'; reason: PreviewError['reason'] };

/** What the tunnel's previews give for `key` (everything `acquire` depends on), read while the component is shown and let go after. */
function useHeld(
  key: string,
  acquire: (previews: PreviewLoader) => { result: Promise<string>; release: () => void },
): Held & { retry: () => void } {
  const [held, setHeld] = useState<Held>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const access = artifacts.access;
    if (access.kind !== 'tunnel') return;
    setHeld({ status: 'loading' });
    const taken = acquire(access.previews);
    let shown = true;
    taken.result.then(
      (value) => shown && setHeld({ status: 'ready', value }),
      (error: unknown) =>
        shown && setHeld({ status: 'error', reason: error instanceof PreviewError ? error.reason : 'failed' }),
    );
    return () => {
      shown = false;
      taken.release();
    };
  }, [key, attempt]);
  return { ...held, retry: () => setAttempt((count) => count + 1) };
}

/** A preview of the artifact at `url` (`value`, a blob: URL), read while the component is shown. */
export function usePreview(url: string, kind: PreviewKind, mime: string) {
  return useHeld(`${kind} ${mime} ${url}`, (previews) => previews.acquire(url, { kind, mime }));
}

/**
 * An HTML artifact's document as a page shows it (`value`, its text), for the sandbox site. With
 * `bundle`, what it uses of the files its Artifact brought is written into it (lib/artifact-bundle.ts):
 * the frame there fetches nothing.
 */
function usePageDocument(url: string, bundle?: SourceBundle) {
  return useHeld(`document ${url} ${bundle ? 'bundle' : ''}`, (previews) =>
    previews.acquireDocument(
      url,
      bundle && ((html, read) => inlinePage(html, bundle.at, bundle.tree, (file) => read(bundle.url(file)))),
    ),
  );
}

/** Why a preview is a download instead. */
export const ONLY_DOWNLOAD: Partial<Record<PreviewError['reason'], string>> = {
  too_large: `文件超过 ${formatSize(PREVIEW_LIMIT)}，只能下载`,
  too_many_pixels: `图片超过 ${PIXEL_LIMIT / 10_000} 万像素，只能下载`,
  unknown_size: '看不出这张图片有多大，为了安全只能下载',
};

/**
 * A thumbnail read through the tunnel: a placeholder while it is, and nothing (the tile's icon) when
 * it cannot be. An SVG's is a PNG drawn from it (security review 4), never the SVG.
 */
export function PreviewThumb({ url, mime, fallback }: { url: string; mime: string; fallback: ReactNode }) {
  const preview = usePreview(url, 'image', mime);
  if (preview.status === 'ready') return <img src={preview.value} alt="" className="size-full object-cover object-top" />;
  if (preview.status === 'loading')
    return <span aria-label="缩略图读取中" className="block size-full animate-pulse bg-muted" />;
  return <>{fallback}</>;
}

/**
 * One artifact large in the viewer, read through the tunnel: an image fitted to the window; an HTML
 * page on the sandbox site, where its scripts run (SandboxedPage), or, the build given no sandbox
 * site, like an SVG in a frame that runs no script (`sandbox=""`: no scripts, no same origin, no
 * navigating, popups or downloads).
 */
export function HostedView({
  file,
  url,
  plan,
  bundle,
}: {
  file: ShownFile;
  url: string;
  plan: HostedPlan;
  /** The files its Artifact brought, for a page on the sandbox site. */
  bundle?: SourceBundle;
}) {
  const access = artifacts.access;
  const sandbox = access.kind === 'tunnel' ? access.sandbox : undefined;
  if (plan === 'page' && sandbox) return <SandboxedPage file={file} url={url} sandbox={sandbox} bundle={bundle} />;
  return <PreviewView file={file} url={url} plan={plan} bundle={bundle} />;
}

const LOADING = <div aria-label="读取中" className="m-4 h-40 animate-pulse rounded-md bg-muted" />;

/** Why a file read through the tunnel is not shown: too big or too many pixels (only a download), or not read at all (再试一次). */
function NotRead({ file, url, reason, retry }: { file: ShownFile; url: string; reason: PreviewError['reason']; retry: () => void }) {
  const only = ONLY_DOWNLOAD[reason];
  if (only)
    return (
      <div
        data-preview-refused={reason}
        className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 bg-secondary p-6 text-center"
      >
        <p className="text-[0.9375rem] font-bold">{only}</p>
        <DownloadButton file={file} url={url} />
      </div>
    );
  return (
    <div className="p-4">
      <FaultBox title="读不到这个文件">
        <Button variant="secondary" onClick={retry}>
          再试一次
        </Button>
      </FaultBox>
    </div>
  );
}

/**
 * An HTML artifact run on the build's sandbox site (lib/page-sandbox.ts): the shell framed at the
 * sandbox's origin while the page is read through the tunnel as text, sent to the shell once it says
 * it is ready, run there in a sandboxed frame with its scripts and the page format's CDNs and fonts.
 * Until it is rendered, a placeholder over the frame. The shell not answering in time (offline,
 * blocked, another release's), 页面沙箱打不开 with 再试一次 and 下载; too big to read, only a download.
 */
function SandboxedPage({
  file,
  url,
  sandbox,
  bundle,
}: {
  file: ShownFile;
  url: string;
  sandbox: PageSandbox;
  bundle?: SourceBundle;
}) {
  const page = usePageDocument(url, bundle);
  const marks = useContext(Markable);
  const text = page.status === 'ready' ? page.value : undefined;
  const marked = marks !== undefined && isMarkablePage(file);
  const html = useMemo(() => (marked && text !== undefined ? withMarks(text) : text), [marked, text]);
  const { frame, status, opening, reopen } = useSandboxView(sandbox, html, { marks });
  if (page.status === 'error') return <NotRead file={file} url={url} reason={page.reason} retry={page.retry} />;
  if (status === 'failed')
    return (
      <div data-page-sandbox="failed" className="p-4">
        <FaultBox
          title={
            <>
              页面沙箱打不开
              <span className="mt-0.5 block text-[0.8125rem] font-normal">运行页面的沙箱站点没有回应，可能是网络断了或被拦截。</span>
            </>
          }
        >
          <Button variant="secondary" onClick={reopen}>
            再试一次
          </Button>
          <DownloadButton file={file} url={url} size="default" />
        </FaultBox>
      </div>
    );
  return (
    <div data-page-sandbox={status} className="relative flex min-h-0 flex-1 flex-col">
      {/* The shell at the sandbox's origin (allow-same-origin keeps it there, so its messages can be told by
          it); the page runs a frame further in, at an opaque origin. No colour scheme set here: the page
          follows the system's, not the app's theme. */}
      <DeskView>
        <iframe
          key={opening}
          ref={frame}
          title={`${file.name} 的页面`}
          src={sandbox.frame}
          sandbox="allow-scripts allow-same-origin"
          referrerPolicy="no-referrer"
          className={cn('min-h-0 w-full flex-1 bg-white', status !== 'rendered' && 'invisible')}
        />
      </DeskView>
      {status !== 'rendered' && <div className="absolute inset-x-0 top-0">{LOADING}</div>}
    </div>
  );
}

/**
 * One opening of the sandbox's shell in the frame given `frame`, for the page `html` once it is read
 * (lib/page-sandbox.ts's SandboxView, kept in step with the frame): how far it got, and `reopen` for
 * a new opening after it failed (the frame takes `opening` as its key). With `onSize`, every size
 * the page reports once it is rendered (a page sent with the measuring script, embedDocument); with
 * `marks`, what is said to and by the marking script in it (withMarks): others take their place without
 * a new opening. Out of sight (KeptFiles.tsx) the page is not sent: it would be laid out in no room.
 */
function useSandboxView(
  sandbox: PageSandbox,
  html: string | undefined,
  { onSize, marks }: { onSize?: (size: PageSize) => void; marks?: Markable },
): { frame: RefObject<HTMLIFrameElement | null>; status: SandboxStatus; opening: number; reopen: () => void } {
  const [opening, setOpening] = useState(0);
  const [status, setStatus] = useState<SandboxStatus>('opening');
  const frame = useRef<HTMLIFrameElement>(null);
  const view = useRef<SandboxView>(undefined);
  const sized = useRef(onSize);
  sized.current = onSize;
  const measured = onSize !== undefined;
  const marksNow = useRef(marks);
  marksNow.current = marks;
  const marked = marks !== undefined;
  const inSight = useContext(FileShown);
  // Listening from before the frame can load: a shell from the cache may say ready before an effect would run.
  useLayoutEffect(() => {
    const shown = new SandboxView({
      sandbox,
      frame: () => frame.current?.contentWindow,
      post: (message) => frame.current?.contentWindow?.postMessage(message, sandbox.origin),
      changed: setStatus,
      ...(measured && { onSize: (size: PageSize) => sized.current?.(size) }),
      ...(marked && { onPageSaid: (said) => marksNow.current?.heard(said, frame.current!) }),
    });
    view.current = shown;
    const listen = (event: MessageEvent) => shown.message(event);
    window.addEventListener('message', listen);
    shown.open();
    return () => {
      window.removeEventListener('message', listen);
      shown.close();
    };
  }, [sandbox, opening, measured, marked]);
  useEffect(() => {
    if (html !== undefined && inSight) view.current?.document(html);
  }, [html, opening, inSight]);
  useEffect(() => {
    if (!marks || status !== 'rendered') return;
    // The page fills the shell, and so its frame.
    marks.page({ frame: frame.current!, tell: (said) => view.current?.tell(said) });
    return () => marks.page(null);
  }, [marks, status, opening]);
  const reopen = () => {
    setStatus('opening');
    setOpening((count) => count + 1);
  };
  return { frame, status, opening, reopen };
}

/**
 * An HTML artifact in a plan's embedded preview, run on the sandbox site as SandboxedPage runs it,
 * with two differences. The text sent is embedDocument's (the page's own CSP and refresh metas out,
 * the measuring script at its end), made when it is sent: the read is the viewer's own
 * (`acquireDocument`), shared with it. And it is only the frame, `style` wide and high, taking no
 * pointer: the preview lays it out and says what goes wrong. `onSize`: every size the page reports,
 * as the shell passed it on; `onShown`: the page is rendered; `onFailed`: the read's reason, or
 * `sandbox` when the shell does not answer.
 */
export function SandboxedEmbed({
  file,
  url,
  sandbox,
  style,
  onSize,
  onShown,
  onFailed,
}: {
  file: ShownFile;
  url: string;
  sandbox: PageSandbox;
  style: CSSProperties;
  onSize: (size: PageSize) => void;
  onShown: () => void;
  onFailed: (reason: PreviewError['reason'] | 'sandbox') => void;
}) {
  const page = usePageDocument(url);
  const text = page.status === 'ready' ? page.value : undefined;
  const html = useMemo(() => (text === undefined ? undefined : embedDocument(text)), [text]);
  const { frame, status } = useSandboxView(sandbox, html, { onSize });
  const failed = page.status === 'error' ? page.reason : status === 'failed' ? 'sandbox' : undefined;
  const said = useRef({ onShown, onFailed });
  said.current = { onShown, onFailed };
  useEffect(() => {
    if (failed) said.current.onFailed(failed);
    else if (status === 'rendered') said.current.onShown();
  }, [failed, status]);
  return (
    <iframe
      ref={frame}
      title={`${file.name} 的预览`}
      src={sandbox.frame}
      sandbox="allow-scripts allow-same-origin"
      referrerPolicy="no-referrer"
      tabIndex={-1}
      data-embed-sandbox={status}
      style={style}
      className="pointer-events-none block max-w-none border-0 bg-white"
    />
  );
}

/** An image, an SVG, or an HTML page without a sandbox site: read into a blob within its limits. */
function PreviewView({
  file,
  url,
  plan,
  bundle,
}: {
  file: ShownFile;
  url: string;
  plan: HostedPlan;
  bundle: SourceBundle | undefined;
}) {
  const marks = useMarksOver(file.mime, fileShown(bundle));
  const kind: PreviewKind = plan === 'image' ? 'image' : plan === 'svg' ? 'svg_page' : 'page';
  const preview = usePreview(url, kind, file.mime);
  if (preview.status === 'loading') return LOADING;
  if (preview.status === 'error') return <NotRead file={file} url={url} reason={preview.reason} retry={preview.retry} />;
  if (plan === 'image')
    return (
      <div className="relative flex min-h-0 flex-1 items-center justify-center bg-secondary p-4">
        <img
          src={preview.value}
          alt={file.name}
          className="max-h-full max-w-full rounded-sm border border-input bg-card object-contain"
        />
        {marks}
      </div>
    );
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <p
        data-scripts-off
        className="shrink-0 border-b border-rule bg-secondary px-4 py-2 text-[0.8125rem] text-muted-foreground"
      >
        {plan === 'svg' ? '图形' : '页面'}里的脚本不会运行，也不会加载任何外部内容。要完整交互，在 Mac 上打开 Vibench。
      </p>
      {/* An opaque origin with every sandbox flag: no scripts, no navigating this page or opening others. */}
      <iframe
        title={`${file.name} 的${plan === 'svg' ? '图形' : '页面'}`}
        src={preview.value}
        sandbox=""
        className="min-h-0 w-full flex-1 bg-white"
      />
    </div>
  );
}

/** What a download's state says, beside its button. */
function downloadLine(state: DownloadState): string | undefined {
  const of =
    state.total === undefined
      ? formatSize(state.received)
      : `${formatSize(state.received)} / ${formatSize(state.total)}`;
  switch (state.status) {
    case 'starting':
      return '准备下载…';
    case 'running':
      return `下载中 ${of}`;
    case 'done':
      return '已交给浏览器下载';
    case 'cancelled':
      return '下载已取消';
    case 'failed':
      return state.problem === 'no_worker'
        ? '这个页面还没有由 service worker 接管，刷新一次后再下载'
        : state.problem === 'not_claimed'
          ? '浏览器没有开始下载，再试一次'
          : state.problem === 'refused'
            ? '这次下载已经失效，再点一次下载'
            : `下载中断${state.detail ? `：${state.detail}` : ''}`;
  }
}

function useDownload(file: ShownFile, url: string) {
  const [handle, setHandle] = useState<DownloadHandle>();
  const state = useSyncExternalStore(
    (listener) => handle?.watch(listener) ?? (() => {}),
    () => handle?.state,
  );
  const busy = state?.status === 'starting' || state?.status === 'running';
  const start = () => {
    const access = artifacts.access;
    // A file read from its device may have changed since it was submitted: its size is not announced
    // (the browser's Content-Length must match the body); the progress takes it from the answer.
    if (access.kind === 'tunnel')
      setHandle(access.downloads.start(url, file.name, file.stored ? file.size : undefined));
  };
  return { state, busy, start, cancel: () => handle?.cancel() };
}

/**
 * A button or link of the viewer's head (FileViewer.tsx): from 640px a secondary button with its icon
 * and name, as it always was; on a phone only its icon, as a ghost icon button, its name kept for
 * screen readers (its label in `HEAD_LABEL`, its icon `HEAD_ICON`), so the head stays one row.
 */
export const HEAD_BUTTON =
  'max-sm:size-10 max-sm:border-transparent max-sm:bg-transparent max-sm:px-0 max-sm:shadow-none max-sm:hover:bg-accent';
export const HEAD_LABEL = 'max-sm:sr-only';
export const HEAD_ICON = 'size-4 sm:size-3.5';

/**
 * 下载 through the tunnel: its progress and 取消 while it goes, then how it ended. In the viewer's
 * head (`head`), on a phone an icon, its line on a row of its own under the head; there 取消 is a
 * stop, not the × of 关闭 right beside it.
 */
export function DownloadButton({
  file,
  url,
  size = 'sm',
  head = false,
  className,
}: {
  file: ShownFile;
  url: string;
  size?: 'sm' | 'default';
  head?: boolean;
  /** The button's, where it stands among others of the caller's. */
  className?: string;
}) {
  const download = useDownload(file, url);
  const line = download.state && downloadLine(download.state);
  return (
    <span className={cn('inline-flex flex-wrap items-center gap-2', head && 'max-sm:contents')}>
      {download.busy ? (
        <Button
          variant="secondary"
          size={size}
          onClick={download.cancel}
          aria-label={`取消下载 ${file.name}`}
          className={cn(head && HEAD_BUTTON, className)}
        >
          {head ? <CircleStop className={HEAD_ICON} /> : <X />}
          <span className={cn(head && HEAD_LABEL)}>取消</span>
        </Button>
      ) : (
        <Button
          variant="secondary"
          size={size}
          onClick={download.start}
          aria-label={`下载 ${file.name}`}
          className={cn(head && HEAD_BUTTON, className)}
        >
          <Download className={cn(head && HEAD_ICON)} />
          <span className={cn(head && HEAD_LABEL)}>下载</span>
        </Button>
      )}
      {line && (
        <span
          role="status"
          data-download={download.state!.status}
          className={cn(
            'font-mono text-xs tabular',
            head && 'max-sm:order-last max-sm:basis-full max-sm:pb-1',
            download.state!.status === 'failed' ? 'text-danger-ink' : 'text-muted-foreground',
          )}
        >
          {line}
        </span>
      )}
    </span>
  );
}

/** A tile or chip that downloads when pressed (a file the hosted page does not open), its progress in place of the note. */
export function DownloadTile({
  file,
  url,
  className,
  children,
}: {
  file: ShownFile;
  url: string;
  className: string;
  children: (line: string | undefined) => ReactNode;
}) {
  const download = useDownload(file, url);
  const line = download.state && downloadLine(download.state);
  return (
    <button
      type="button"
      onClick={download.busy ? download.cancel : download.start}
      aria-label={download.busy ? `取消下载 ${file.name}` : `下载 ${file.name}`}
      data-download={download.state?.status}
      className={className}
    >
      {children(line)}
    </button>
  );
}
