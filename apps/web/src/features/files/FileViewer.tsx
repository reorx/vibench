import { cn } from 'cn';
import {
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  File,
  FileClock,
  FileCode,
  FileText,
  FileType2,
  FileX,
  Info,
  TriangleAlert,
  Unplug,
  X,
} from 'lucide-react';
import { Dialog } from 'radix-ui';
import { useQuery } from '@tanstack/react-query';
import { withMarks } from '@vibench/connection/mark-document';
import {
  type ComponentProps,
  createContext,
  type KeyboardEvent,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ExtraProps } from 'react-markdown';
import { useFileState } from '@/app/queries.ts';
import { api, artifacts } from '@/app/runtime.ts';
import Markdown from '@/components/Markdown.tsx';
import { ApiFault, FaultBox } from '@/components/panel.tsx';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu.tsx';
import { ExternalLink as OutLink } from '@/features/timeline/parts.tsx';
import { type BundleFile, bundleFile, inlinePage } from '@/lib/artifact-bundle.ts';
import { LAST_LINES } from '@/lib/coordinator-markdown.ts';
import { diffLines } from '@/lib/diff-lines.ts';
import { bodyOf } from '@/lib/file-view.ts';
import { fileCleared, fileDeleted, fileKind, fileStanding, formatSize, TEXT_LIMIT } from '@/lib/files.ts';
import { drawerEscape } from '@/lib/deck-issues.ts';
import { dayLabel } from '@/lib/format.ts';
import type { FileRef } from '@/lib/api/types.ts';
import { queryKeys } from '@/lib/query-keys.ts';
import { hostedPlan, pageDocument } from '@/lib/tunnel/preview.ts';
import {
  DownloadButton,
  DownloadTile,
  HEAD_BUTTON,
  HEAD_ICON,
  HEAD_LABEL,
  HostedView,
  ONLY_DOWNLOAD,
  PreviewThumb,
  usePreview,
} from './hosted-files.tsx';
import { DeskView } from './DeskView.tsx';
import { fileShown, isMarkablePage, Markable, useMarksOver, usePageMarks } from './markable.ts';
import { type FileSource, issueSource, type SourceBundle, type ViewedFile } from './source.ts';

/**
 * The files of a submission (a verification's or a Code Review's evidence, an artifacts submission's
 * artifacts) or of an issue's description, each exactly as it was submitted, read by its own id (GET
 * /api/issues/:issueId/files/:fileId): an image (an SVG too) is a thumbnail that opens large, a text, a log
 * or a CSV opens to be read on the page (its first megabyte, the whole a download away), an HTML page
 * opens in a frame of its own (`sandbox="allow-scripts"`, never `allow-same-origin`: its scripts run
 * but reach neither the page nor Vibench's login), a PDF opens in a new tab, anything else downloads.
 * `compact`: the small row of the session card and of the session pane's head, thumbnails and names
 * only. A file stored when submitted (up to 1 MB) is its bytes as they were then; a bigger one is read
 * from its device at its path, so its state is asked first (…/files/:fileId/state): while it is, a
 * placeholder; changed since, it shows as it is now with a note; gone, its device offline or
 * unreadable, an icon and its name, and in the viewer why (`FileStanding`).
 *
 * On the hosted page (the runtime's artifact access is the tunnel's) nothing points at the host:
 * thumbnails and what the viewer shows are read through the tunnel within their limits, HTML runs on
 * the sandbox site (or, without one, opens in a frame that runs no script, as an SVG does), and a PDF,
 * like everything not previewed, is a download, which goes through the service worker
 * (hosted-files.tsx; security review 11).
 */
export function FileGrid({
  issueId,
  files,
  compact = false,
  label,
  versions = false,
  after,
}: {
  issueId: string;
  files: FileRef[];
  compact?: boolean;
  /** What the list is called (产物, 证据, 附件): its name for a screen reader, and how a story finds it. */
  label: string;
  /** Each tile that is also an artifact's version says which (第 N 版), after its size. */
  versions?: boolean;
  /** One more tile after the files: what leads to the rest of them (还有 N 个文件). */
  after?: ReactNode;
}) {
  // The images, texts and pages are looked at in one viewer, which steps between them (the hosted
  // page's files too big to read into the page, and its PDFs, are only downloaded).
  const viewable = files.filter(opensInViewer);
  const [opened, setOpened] = useState<number>();
  return (
    <>
      <ul
        aria-label={label}
        className={cn(
          compact ? 'flex flex-wrap gap-1.5' : 'grid grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))] gap-2',
        )}
      >
        {files.map((file) => (
          <li key={file.id} className="min-w-0">
            <Tile
              issueId={issueId}
              file={file}
              compact={compact}
              version={versions ? file.artifact?.version : undefined}
              onOpen={() => setOpened(viewable.indexOf(file))}
            />
          </li>
        ))}
        {after && <li className="min-w-0">{after}</li>}
      </ul>
      {opened !== undefined && viewable[opened] && (
        <FileDialog
          issueId={issueId}
          files={viewable}
          index={opened}
          onIndex={setOpened}
          onClose={() => setOpened(undefined)}
        />
      )}
    </>
  );
}

/** What opens in the viewer; a PDF opens in a new tab and anything else downloads. */
const VIEWED: string[] = ['image', 'text', 'page'];

/** Whether the file opens in the viewer here: on the hosted page, what it can read within its limits. */
export function opensInViewer(file: FileRef): boolean {
  return artifacts.access.kind === 'tunnel' ? hostedPlan(file) !== 'download' : VIEWED.includes(fileKind(file.mime));
}

/**
 * How a file stands now, its state asked of its device when it was not stored: the standing, and the
 * state as it came (its message for one that cannot be read). A request that failed is unreadable,
 * its error kept.
 */
export function useStanding(issueId: string, file: FileRef) {
  const state = useFileState(issueId, file);
  const standing = state.error ? 'unreadable' : fileStanding(file, state.data);
  return { standing, state };
}

/** What a tile says under the name of a file it cannot show. */
const UNSHOWN: Partial<Record<ReturnType<typeof fileStanding>, string>> = {
  gone: '已不在原处',
  offline: '设备离线',
  unreadable: '读不出',
};

export const TILE =
  'group flex w-full min-w-0 flex-col overflow-hidden rounded-md border border-input bg-card text-left transition-colors duration-150 outline-none hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring';
const CHIP =
  'flex h-9 max-w-[14rem] min-w-0 items-center gap-1.5 rounded-md border border-input bg-card px-2 text-left font-mono text-xs transition-colors duration-150 outline-none hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring';

function Tile({
  issueId,
  file,
  compact,
  version,
  onOpen,
}: {
  issueId: string;
  file: FileRef;
  compact: boolean;
  version?: number;
  onOpen: () => void;
}) {
  const kind = fileKind(file.mime);
  const url = api.fileUrl(issueId, file.id);
  const { standing } = useStanding(issueId, file);
  const hosted = artifacts.access.kind === 'tunnel';
  const plan = hostedPlan(file);
  // Not stored: nothing to show until its device says how it stands.
  if (standing === 'reading')
    return (
      <span
        aria-label={`读取中 ${file.name}`}
        data-standing="reading"
        className={cn('block animate-pulse rounded-md bg-muted', compact ? 'h-9 w-12' : 'aspect-[4/3] w-full')}
      />
    );
  const unshown = UNSHOWN[standing];
  const changed = standing === 'changed';
  const note = unshown ?? (changed ? '交上之后改过' : undefined);
  const showsImage = kind === 'image' && !unshown && (!hosted || plan !== 'download');
  const thumb = hosted ? (
    <PreviewThumb
      url={url}
      mime={file.mime}
      fallback={
        <span className="flex size-full items-center justify-center text-muted-foreground [&_svg]:size-4">
          <File />
        </span>
      }
    />
  ) : (
    <img src={url} alt="" loading="lazy" className="size-full object-cover object-top" />
  );
  if (showsImage && compact)
    return (
      <button
        type="button"
        onClick={onOpen}
        aria-label={`放大查看 ${file.name}`}
        title={file.name}
        data-standing={standing}
        className="block h-9 w-12 overflow-hidden rounded-sm border border-input bg-muted outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {thumb}
      </button>
    );
  if (showsImage)
    return (
      <button
        type="button"
        onClick={onOpen}
        aria-label={`放大查看 ${file.name}`}
        data-standing={standing}
        className={TILE}
      >
        <span className="block aspect-[4/3] w-full overflow-hidden border-b border-input bg-muted">{thumb}</span>
        <Caption file={file} note={note} version={version} />
      </button>
    );
  const icon = unshown ? (
    standing === 'offline' ? (
      <Unplug />
    ) : (
      <FileX />
    )
  ) : kind === 'text' ? (
    <FileText />
  ) : kind === 'page' ? (
    <FileCode />
  ) : kind === 'pdf' ? (
    <FileType2 />
  ) : (
    <File />
  );
  const opens = hosted ? plan !== 'download' : VIEWED.includes(kind);
  const label =
    kind === 'image' ? `放大查看 ${file.name}` : kind === 'page' ? `打开页面 ${file.name}` : `查看 ${file.name}`;
  // A PDF opens in a new tab; what the page cannot show is downloaded.
  const link =
    kind === 'pdf'
      ? { href: url, target: '_blank', rel: 'noopener noreferrer', 'aria-label': `在新标签页打开 ${file.name}` }
      : { href: url, download: file.name, 'aria-label': `下载 ${file.name}` };
  if (compact) {
    const body = (
      <>
        <span aria-hidden className="text-muted-foreground [&_svg]:size-3.5">
          {icon}
        </span>
        <span className="min-w-0 truncate">{file.name}</span>
      </>
    );
    if (!opens && hosted)
      return (
        <DownloadTile file={file} url={url} className={CHIP}>
          {() => body}
        </DownloadTile>
      );
    return opens ? (
      <button type="button" onClick={onOpen} aria-label={label} title={note} data-standing={standing} className={CHIP}>
        {body}
      </button>
    ) : (
      <a {...link} data-standing={standing} className={CHIP}>
        {body}
      </a>
    );
  }
  // What pressing it does: on the Mac's own page a PDF opens in a new tab; on the hosted page what it
  // does not open (every PDF, a page over the preview limit) is downloaded.
  const newTab = kind === 'pdf' && !hosted;
  const face = (line?: string) => (
    <>
      <span className="flex aspect-[4/3] w-full items-center justify-center gap-1.5 border-b border-input bg-secondary text-muted-foreground [&_svg]:size-6">
        {icon}
        {!opens && (
          <span data-badge={newTab ? 'new-tab' : 'download'} className="[&_svg]:size-3.5">
            {newTab ? <ExternalLink /> : <Download />}
          </span>
        )}
      </span>
      <Caption
        file={file}
        version={version}
        note={
          line ?? note ?? (newTab ? '新标签页打开' : !opens ? '下载' : kind === 'page' ? '在页面里打开' : undefined)
        }
      />
    </>
  );
  if (!opens && hosted)
    return (
      <DownloadTile file={file} url={url} className={TILE}>
        {face}
      </DownloadTile>
    );
  return opens ? (
    <button type="button" onClick={onOpen} aria-label={label} data-standing={standing} className={TILE}>
      {face()}
    </button>
  ) : (
    <a {...link} data-standing={standing} className={TILE}>
      {face()}
    </a>
  );
}

const graphemes = new Intl.Segmenter();

/** Keep the start and put the ellipsis on the left of the remaining text.
 * Isolate that text so the extension and numeric suffix still read in their original order. */
export function TileName({ name }: { name: string }) {
  const [, , third] = graphemes.segment(name);
  const rest = third?.index ?? name.length;
  return (
    <span className="flex min-w-0 whitespace-nowrap font-mono text-xs font-bold tracking-tight" title={name}>
      <span className="shrink-0">{name.slice(0, rest)}</span>
      <span dir="rtl" className="truncate">
        <bdi dir="ltr">{name.slice(rest)}</bdi>
      </span>
    </span>
  );
}

export function Caption({
  file,
  note,
  version,
}: {
  file: Pick<FileRef, 'name' | 'size'>;
  note?: string;
  /** Which version of its artifact the file is, said after its size. */
  version?: number;
}) {
  return (
    <span className="flex min-w-0 flex-col gap-0.5 px-1 py-1.5">
      <TileName name={file.name} />
      <span className="text-xs text-muted-foreground">
        <span className="font-mono tabular">{formatSize(file.size)}</span>
        {version !== undefined && <span className="tabular"> · 第 {version} 版</span>}
        {note && ` · ${note}`}
      </span>
    </span>
  );
}

/**
 * One image, text or page of the grid, large, over the page: the image fitted to the window, the
 * text in mono up to its first megabyte (a longer file says so, with its download), the page in its
 * frame. The arrows, and the arrow keys, step to the grid's other images, texts and pages. It fills the
 * window. On a phone (below 640px) its head is one row of the name and icon buttons (the arrows,
 * 新标签页打开, 下载, 关闭): the size, the type and 第 N 个 are only for screen readers, and a download's
 * progress takes a row under the head while it shows. From 640px the name stands over its line, then
 * the buttons with their names. A file that is a version of an artifact
 * says which beside its name (第 N 版), at every width; `notice` is a line of the caller's under the head.
 */
export function FileDialog({
  issueId,
  files,
  index,
  onIndex,
  onClose,
  notice,
}: {
  issueId: string;
  files: FileRef[];
  index: number;
  onIndex: (index: number) => void;
  onClose: () => void;
  /** A line under the head about the file shown now (a plan opened another version than the latest). */
  notice?: string;
}) {
  return (
    <SourceDialog
      sources={files.map((file) => issueSource(issueId, file))}
      index={index}
      onIndex={onIndex}
      onClose={onClose}
      notice={notice}
    />
  );
}

/** The files opened over the Artifact that brought them, from the list or a link, one after the other: the way back. */
export interface Trail {
  /** The file of the group they came with: on another the way starts anew. */
  index: number;
  paths: readonly string[];
}

/** The file open over the one at `index`; undefined while that one is shown itself. */
export const broughtAt = <T extends { path: string }>(files: readonly T[], { index: at, paths }: Trail, index: number) =>
  at === index ? files.find(({ path }) => path === paths.at(-1)) : undefined;

/** What the viewer gives a head of the caller's to stand in it. */
export interface HeadParts {
  /** The file shown of those an Artifact brought; undefined: the main one. */
  member?: BundleFile;
  /** Where the file is opened by itself in a tab; undefined where a tab cannot show it. */
  tab?: string;
  /** 下载, with its progress on the hosted page; null where there is nothing to download. */
  download: ReactNode;
  /** The menu of the files an Artifact brought; null without any. */
  bundle: ReactNode;
}

/** A file is looked at in the whole window, whatever it was opened from: no margin, rim or corners, clear of the safe areas. */
export const VIEWER_FRAME =
  'fixed inset-0 z-50 flex flex-col overflow-hidden bg-card pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] text-card-foreground outline-none';

/** Escape in a field only leaves it: what is in it stays, and so does the viewer. Whether it was in one. */
function leftField(viewer: HTMLElement | null): boolean {
  const { activeElement: field } = document;
  if (!(field instanceof HTMLElement) || !(field.matches('input, textarea') || field.isContentEditable)) return false;
  viewer?.focus({ preventScroll: true });
  return true;
}

/**
 * The viewer over files from anywhere (source.ts): an issue's (FileDialog) or a Coordinator's. Escape closes it, once
 * nothing in it is left that takes the key.
 * `head`, `bar`, `markdown`, `body`, `trail`, `frame`, `onEscape`, `bare`: what a Coordinator's Artifact is reviewed with
 * (features/coordinator/CoordinatorFileViewer.tsx). A file whose content was cleared says so, reads nothing and has no
 * buttons for what is gone.
 */
export function SourceDialog({
  sources,
  index,
  onIndex,
  onClose,
  notice,
  bar,
  head,
  markdown,
  body,
  trail: given,
  frame = (body) => body,
  onEscape,
  bare = false,
}: {
  sources: FileSource[];
  index: number;
  onIndex: (index: number) => void;
  onClose: () => void;
  notice?: ReactNode;
  /** A row of the caller's own under the head. */
  bar?: ReactNode;
  /**
   * Draws the head, also over a file an Artifact brought, with the Dialog's title, its description and the way to close
   * it. Undefined, or given back by it: the file's name, size and type, with the arrows and the buttons.
   */
  head?: (parts: HeadParts) => ReactNode | undefined;
  /** Draws a typeset Markdown file, also one an Artifact brought, in a frame of the caller's. */
  markdown?: MarkdownFrame;
  /**
   * What the caller draws in place of the file, cleared or not: an acceptance page. The file itself is then nothing to
   * read, so the head has no button for it, nor a menu of what it brought. A file it leads to (`useOpenBrought`) is
   * shown after it: the caller hides it meanwhile. `name`: what the way back calls it.
   */
  body?: { name: string; drawn: ReactNode };
  /** Where the user is among the files an Artifact brought, held by a caller that goes to them too. */
  trail?: readonly [Trail, (trail: Trail) => void];
  /** Draws the file in what the caller has around it, under the head. */
  frame?: (body: ReactNode) => ReactNode;
  /** Asked before Esc closes the viewer: true when something open in it took the key. */
  onEscape?: () => boolean;
  /** The file has the whole viewer: what is around it is out of sight, and there still. */
  bare?: boolean;
}) {
  const own = useState<Trail>({ index, paths: [] });
  const [trail, setTrail] = given ?? own;
  const paths = trail.index === index ? trail.paths : [];
  const root = sources[index]!;
  const tree = root.bundle?.tree;
  const member = tree && broughtAt(tree.files, trail, index);
  const source = member ? root.bundle!.source(member) : root;
  const openPath = (path: string) => setTrail({ index, paths: path === tree?.main.path ? [] : [...paths, path] });
  const back = paths.length > 1 ? tree?.files.find((each) => each.path === paths.at(-2)) : tree?.main;
  const { file, url } = source;
  const cleared = !!source.clearedAt;
  const files = sources;
  // An HTML page opens in a new tab as in its frame (a fragment after its skeleton); 下载 is the file as submitted.
  const tab = fileKind(file.mime) === 'page' ? source.pageUrl : url;
  // Opened on its own a page that brought files would not find them (its frame gets them written in).
  const tabWorks = !(source.bundle && fileKind(file.mime) === 'page');
  // What the browser cannot show either (a zip) would only download in a new tab: 下载 alone says so.
  const tabShows = VIEWED.includes(fileKind(file.mime)) || fileKind(file.mime) === 'pdf';
  const hosted = artifacts.access.kind === 'tunnel';
  const there = !cleared && !(body && !member);
  const drawnHead = head?.({
    member,
    // No new tab on the hosted page: an HTML page runs only in the viewer, on the sandbox site.
    tab: there && !hosted && tabShows && tabWorks ? tab : undefined,
    download: !there ? null : hosted ? (
      <DownloadButton key={source.key} file={file} url={url} className="rv-b" />
    ) : (
      <a className="rv-b" href={url} download={file.name}>
        <Download aria-hidden />
        下载
      </a>
    ),
    bundle: tree && !body ? <BundleMenu tree={tree} shown={member?.path ?? tree.main.path} onOpen={openPath} /> : null,
  });
  const panel = useRef<HTMLDivElement>(null);
  // Radix gives the focus back to a Dialog.Trigger; there is none, so it goes back to what opened it
  // (a tile, a tag or a preview's button in a plan), without scrolling to it: nothing scrolled while
  // the viewer was open, and the page stays where the reader left it (an opener half out of what is
  // seen would be brought into it).
  const opener = useRef(document.activeElement);
  const step = (by: number) => onIndex((index + by + files.length) % files.length);
  const keys = (event: KeyboardEvent) => {
    if (files.length < 2 || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
    // A menu of the head bubbles here from outside the panel: its keys are its own.
    if (!event.currentTarget.contains(event.target as Node)) return;
    // In the text, the arrow keys move the caret of a selection; they step only from the viewer itself.
    if (event.shiftKey) return;
    if (event.target instanceof HTMLElement && event.target.closest('pre, iframe, input, textarea')) return;
    event.preventDefault();
    step(event.key === 'ArrowLeft' ? -1 : 1);
  };
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Content
          ref={panel}
          tabIndex={-1}
          // The viewer itself takes the focus, not its first button: the arrow keys step at once.
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            panel.current?.focus();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (opener.current instanceof HTMLElement) opener.current.focus({ preventScroll: true });
          }}
          onKeyDown={keys}
          onEscapeKeyDown={(event) => {
            if (!drawerEscape(event) || onEscape?.() || leftField(panel.current)) event.preventDefault();
          }}
          className={cn(VIEWER_FRAME, drawnHead && 'rv-viewer', bare && 'rv-bare')}
        >
          {drawnHead ?? (
          <div
            data-viewer-head
            className="flex shrink-0 flex-wrap items-center gap-x-1 border-b border-panel-edge py-1.5 pr-1.5 pl-4 sm:grid sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:gap-x-3 sm:gap-y-1"
          >
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-baseline gap-2">
                <Dialog.Title className="truncate font-mono text-sm font-bold">{file.name}</Dialog.Title>
                {file.version !== undefined && (
                  <span data-viewer-version className="shrink-0 text-xs text-muted-foreground tabular">
                    第 {file.version} 版
                  </span>
                )}
              </div>
              <Dialog.Description className="text-xs break-words text-muted-foreground max-sm:sr-only">
                <span className="font-mono tabular">{formatSize(file.size)}</span> · {file.mime}
                {files.length > 1 && (
                  <span className="tabular">
                    {' '}
                    · 第 {index + 1} 个，共 {files.length} 个
                  </span>
                )}
              </Dialog.Description>
            </div>
            <div className="contents sm:flex sm:flex-wrap sm:items-center sm:gap-x-3 sm:gap-y-1">
              {files.length > 1 && (
                <>
                  <Button variant="ghost" size="icon" aria-label="上一个文件" onClick={() => step(-1)}>
                    <ChevronLeft />
                  </Button>
                  <Button variant="ghost" size="icon" aria-label="下一个文件" onClick={() => step(1)}>
                    <ChevronRight />
                  </Button>
                </>
              )}
              {cleared ? null : hosted ? (
                <DownloadButton key={source.key} file={file} url={url} head />
              ) : (
                <>
                  {tabShows && tabWorks && (
                    <Button asChild variant="secondary" size="sm" className={HEAD_BUTTON}>
                      <a href={tab} target="_blank" rel="noopener noreferrer">
                        <ExternalLink className={HEAD_ICON} />
                        <span className={HEAD_LABEL}>新标签页打开</span>
                      </a>
                    </Button>
                  )}
                  <Button asChild variant="secondary" size="sm" className={HEAD_BUTTON}>
                    <a href={url} download={file.name}>
                      <Download className={HEAD_ICON} />
                      <span className={HEAD_LABEL}>下载</span>
                    </a>
                  </Button>
                </>
              )}
            </div>
            <Dialog.Close asChild>
              <Button variant="ghost" size="icon" aria-label="关闭">
                <X />
              </Button>
            </Dialog.Close>
          </div>
          )}
          {notice && (
            <p
              data-viewer-notice
              className="flex shrink-0 items-center gap-2 border-b border-rule bg-caution-ground px-4 py-2 text-[0.8125rem] text-caution-ink"
            >
              <Info aria-hidden className="size-4 shrink-0" />
              {notice}
            </p>
          )}
          {bar}
          {frame(
            <>
              {back && member && (
                <div data-viewer-back className="rv-back">
                  <button
                    type="button"
                    className="rv-q"
                    onClick={() => setTrail({ index, paths: paths.slice(0, -1) })}
                  >
                    <ArrowLeft aria-hidden />
                    {body && back === tree?.main ? `返回${body.name}` : `返回 ${back.path}`}
                  </button>
                </div>
              )}
              <OpenInBundle.Provider value={openPath}>
                {body?.drawn}
                {body && !member ? null : cleared ? (
                  <Cleared source={source} />
                ) : (
                  <Frame.Provider value={markdown}>
                    <FileBody key={source.key} source={source} />
                  </Frame.Provider>
                )}
              </OpenInBundle.Provider>
            </>,
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/**
 * The file as it can be looked at now. Stored, or there unchanged on its device: the image, the text
 * or the page. Changed since it was submitted: the same, as it is now, under a note saying so. While
 * its device is asked, a placeholder; gone, offline (with 重试) or unreadable (the raw message), why it
 * cannot be shown.
 */
function FileBody({ source }: { source: FileSource }) {
  const { file, url } = source;
  const { standing, state } = useSourceStanding(source);
  if (fileDeleted(state.error)) return <Deleted />;
  if (state.error)
    return (
      <div className="p-4">
        <ApiFault error={state.error} title="读不到这个文件现在的情况">
          <Button variant="secondary" onClick={() => void state.refetch()}>
            再试一次
          </Button>
        </ApiFault>
      </div>
    );
  switch (standing) {
    case 'reading':
      return <div aria-label="读取中" className="m-4 h-40 animate-pulse rounded-md bg-muted" />;
    case 'gone':
      return (
        <Missing icon={<FileX />} title="文件已经不在原来的位置">
          <p className="font-mono text-xs break-all text-foreground">{file.path}</p>
        </Missing>
      );
    case 'offline':
      return (
        <Missing icon={<Unplug />} title="设备离线，暂时读不到这个文件">
          <Button variant="secondary" onClick={() => void state.refetch()} disabled={state.isFetching}>
            {state.isFetching ? '重试中…' : '重试'}
          </Button>
        </Missing>
      );
    case 'unreadable':
      return (
        <div className="p-4">
          <FaultBox title="读不出这个文件" detail={state.data?.message}>
            <Button variant="secondary" onClick={() => void state.refetch()}>
              再试一次
            </Button>
          </FaultBox>
        </div>
      );
  }
  // What is drawn goes by the file's type and, on the hosted page, its size (lib/file-view.ts): only a
  // text is read as text, so bytes of another type are never printed.
  const body = bodyOf(file, artifacts.access.kind === 'tunnel');
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {standing === 'changed' && (
        <p
          data-file-changed
          className="flex shrink-0 items-center gap-2 border-b border-rule bg-caution-ground px-4 py-2 text-[0.8125rem] text-caution-ink"
        >
          <TriangleAlert aria-hidden className="size-4 shrink-0" />
          这个文件在交上之后被改过，显示的是现在的内容
        </p>
      )}
      {body === 'hosted' ? (
        <HostedView file={file} url={url} plan={hostedPlan(file)} bundle={source.bundle} />
      ) : body === 'image' ? (
        <OwnImage file={file} url={url} bundle={source.bundle} />
      ) : body === 'page' && source.bundle ? (
        <BundlePage source={source} bundle={source.bundle} />
      ) : body === 'page' ? (
        // A page fragment (the design skill's format) comes with the skeleton the server puts in front.
        <PageFrame name={file.name} src={source.pageUrl} markSrc={source.markUrl} />
      ) : body === 'text' ? (
        <TextBody source={source} />
      ) : (
        <Unshown
          file={file}
          url={url}
          words={body === 'too_large' ? ONLY_DOWNLOAD.too_large! : '这种类型的文件在页面里显示不了，可以下载后查看'}
        />
      )}
    </div>
  );
}

/** How a source's file stands now: asked of its device when the source says how, else as it was submitted. */
function useSourceStanding(source: FileSource) {
  const state = useQuery({
    queryKey: source.state?.key ?? ['file-state', 'kept', source.key],
    queryFn: () => source.state!.read(),
    staleTime: 0,
    enabled: source.state !== undefined,
  });
  const standing = state.error ? 'unreadable' : fileStanding(source.file, state.data);
  return { standing, state };
}

/**
 * A web page. An opaque origin: its scripts run, but cannot read this page, its cookie or Vibench's API. `markSrc`: the
 * same page with the marking script in it, shown where places of it can be marked.
 */
function PageFrame({ name, src, markSrc = src, ...data }: { name: string; src: string; markSrc?: string; 'data-bundle-page'?: true }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const marked = useContext(Markable) !== undefined;
  const shown = usePageMarks(frame);
  return (
    <DeskView>
      <iframe
        ref={frame}
        title={`${name} 的页面`}
        src={marked ? markSrc : src}
        sandbox="allow-scripts"
        onLoad={shown}
        className="min-h-0 w-full flex-1 bg-white"
        {...data}
      />
    </DeskView>
  );
}

/** An image on this host's own page, fitted to the window; one that does not load says so, with 再试一次. */
function OwnImage({ file, url, bundle }: { file: ViewedFile; url: string; bundle: SourceBundle | undefined }) {
  const marks = useMarksOver(file.mime, fileShown(bundle));
  const [attempt, setAttempt] = useState(0);
  const [broken, setBroken] = useState(false);
  if (broken)
    return (
      <div className="p-4">
        <FaultBox title="读不到这个文件">
          <Button
            variant="secondary"
            onClick={() => {
              setBroken(false);
              setAttempt((count) => count + 1);
            }}
          >
            再试一次
          </Button>
        </FaultBox>
      </div>
    );
  return (
    <div className="relative flex min-h-0 flex-1 items-center justify-center bg-secondary p-4">
      <img
        key={attempt}
        src={url}
        alt={file.name}
        onError={() => setBroken(true)}
        className="max-h-full max-w-full rounded-sm border border-input bg-card object-contain"
      />
      {marks}
    </div>
  );
}

/** A file the page does not show (a PDF, an archive, on the hosted page an image or a page over the preview limit): why, and its download. */
function Unshown({ file, url, words }: { file: ViewedFile; url: string; words: string }) {
  return (
    <Missing icon={<File />} title={words}>
      {artifacts.access.kind === 'tunnel' ? (
        <DownloadButton file={file} url={url} />
      ) : (
        <Button asChild variant="secondary" size="sm">
          <a href={url} download={file.name}>
            <Download />
            下载
          </a>
        </Button>
      )}
    </Missing>
  );
}

/** Why a file cannot be shown: its icon, what is wrong, and what is there to see or do. */
function Missing({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <div
      data-file-missing
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 bg-secondary p-6 text-center"
    >
      <span aria-hidden className="text-muted-foreground [&_svg]:size-8">
        {icon}
      </span>
      <p className="text-[0.9375rem] font-bold">{title}</p>
      {children}
    </div>
  );
}

/** The file was deleted since it was shown (its batch, its session): nothing of it is left to show. */
function Deleted() {
  return (
    <Missing icon={<FileX />} title="这个文件已经删除">
      {null}
    </Missing>
  );
}

/** The content of an Artifact is gone, its ID and record stay: when, why, and where the file was. No fault. */
function Cleared({ source: { file, clearedAt } }: { source: FileSource }) {
  return (
    <Missing
      icon={<FileClock />}
      title={clearedAt ? `内容已在${dayLabel(new Date(clearedAt))}清理` : '内容已清理'}
    >
      <p className="max-w-[26em] text-sm leading-relaxed text-muted-foreground">
        这个 Coordinator 结束后超过了保留期限，内容自动清理，编号和记录还在。
      </p>
      {file.path && (
        <p className="max-w-[40em] text-[0.8125rem] text-muted-foreground">
          交的时候，原文件在
          <span className="mt-0.5 block font-mono [overflow-wrap:anywhere] text-foreground select-all">{file.path}</span>
        </p>
      )}
    </Missing>
  );
}

/** A text or a log as it was written, in mono: its first megabyte, read only that far. */
function TextBody({ source }: { source: FileSource }) {
  const { file, url } = source;
  const frame = useContext(Frame);
  // A stored file never changes, so it is read once; one read from its device is what it is now.
  const text = useQuery({
    queryKey: source.textKey,
    queryFn: () => source.readText(TEXT_LIMIT),
    staleTime: file.stored ? Number.POSITIVE_INFINITY : 0,
  });
  const type = file.mime.split(';')[0]!.trim();
  if (fileDeleted(text.error)) return <Deleted />;
  if (fileCleared(text.error)) return <Cleared source={source} />;
  if (text.error)
    return (
      <div className="p-4">
        <ApiFault error={text.error} title="读不到这个文件">
          <Button variant="secondary" onClick={() => void text.refetch()}>
            再试一次
          </Button>
        </ApiFault>
      </div>
    );
  if (!text.data) return <div aria-label="读取中" className="m-4 h-40 animate-pulse rounded-md bg-muted" />;
  const area = (content: ReactNode) => (
    <div
      tabIndex={0}
      aria-label={`${file.name} 的内容`}
      data-text-as="markdown"
      // No wider than 72rem, in the middle: a longer line is hard to read.
      className="md min-h-0 flex-1 overflow-auto px-[max(1.5rem,calc((100%-72rem)/2+1.5rem))] py-4 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      {content}
    </div>
  );
  const typeset = source.rich && type === 'text/markdown' && (
    <InBundle.Provider value={source.bundle}>
      <Markdown text={text.data.text} rehypePlugins={LAST_LINES} components={DOCUMENT} />
    </InBundle.Provider>
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {text.data.cut && (
        <p
          data-text-cut
          className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-rule bg-secondary px-4 py-2 text-[0.8125rem]"
        >
          文件有 <span className="font-mono tabular">{formatSize(file.size)}</span>，这里只显示开头{' '}
          {formatSize(TEXT_LIMIT)}。
          {artifacts.access.kind === 'tunnel' ? (
            <DownloadButton file={file} url={url} />
          ) : (
            <a
              href={url}
              download={file.name}
              className="font-semibold underline decoration-input underline-offset-4 hover:decoration-foreground"
            >
              下载完整的文件
            </a>
          )}
        </p>
      )}
      {typeset ? (
        frame ? (
          frame(typeset, area)
        ) : (
          area(typeset)
        )
      ) : (
        <pre
          tabIndex={0}
          aria-label={`${file.name} 的内容`}
          className="min-h-0 flex-1 overflow-auto px-4 py-3 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          {source.rich && type === 'text/x-diff'
            ? diffLines(text.data.text).map((line, at) => (
                <span key={at} data-diff={line.kind} className={DIFF[line.kind]}>
                  {line.text}
                </span>
              ))
            : text.data.text}
        </pre>
      )}
    </div>
  );
}

/** A frame around a typeset Markdown file: its text, and the stretch of the viewer it scrolls in. */
export type MarkdownFrame = (text: ReactNode, area: (content: ReactNode) => ReactNode) => ReactNode;
const Frame = createContext<MarkdownFrame | undefined>(undefined);

/** The files an Artifact brought, as the Markdown file shown sees them; none for any other file. */
const InBundle = createContext<SourceBundle | undefined>(undefined);
/** Opens a file of the group in the viewer, by its path; the main file's goes back to it. */
const OpenInBundle = createContext<(path: string) => void>(() => {});
export const useOpenBrought = () => useContext(OpenInBundle);

/**
 * What an agent wrote does not make the page fetch: an image of a Markdown file is read as its
 * description, unless it is a file its Artifact brought, stored with it (read through the tunnel on
 * the hosted page).
 */
function DocumentImage({ src, alt }: ComponentProps<'img'> & ExtraProps) {
  const bundle = useContext(InBundle);
  const file = bundle && typeof src === 'string' ? bundleFile(bundle.tree, bundle.at, src) : undefined;
  if (!bundle || !file || fileKind(file.mime) !== 'image') return <>{alt}</>;
  const url = bundle.url(file);
  if (artifacts.access.kind === 'tunnel') return <TunnelImage url={url} file={file} alt={alt ?? ''} />;
  return (
    <InText file={file}>
      <img src={url} alt={alt ?? ''} data-bundle-file={file.path} />
    </InText>
  );
}

/** Around a picture of a Markdown file, where places of it can be marked: its marks lie over it. */
function InText({ file, children }: { file: BundleFile; children: ReactNode }) {
  const marks = useMarksOver(file.mime, file.path);
  if (!marks) return children;
  return (
    <span className="relative block w-fit max-w-full">
      {children}
      {marks}
    </span>
  );
}

function TunnelImage({ url, file, alt }: { url: string; file: BundleFile; alt: string }) {
  const preview = usePreview(url, 'image', file.mime);
  if (preview.status === 'ready')
    return (
      <InText file={file}>
        <img src={preview.value} alt={alt} />
      </InText>
    );
  if (preview.status === 'loading')
    return <span aria-label="图片读取中" className="inline-block h-24 w-40 animate-pulse rounded-sm bg-muted" />;
  return <>{alt}</>;
}

/** A link to another file its Artifact brought opens that file in the viewer; any other link is as anywhere. */
function DocumentLink({ href, children, node: _, ...props }: ComponentProps<'a'> & ExtraProps) {
  const bundle = useContext(InBundle);
  const open = useContext(OpenInBundle);
  const file = bundle && href ? bundleFile(bundle.tree, bundle.at, href) : undefined;
  if (!file)
    return (
      <OutLink href={href} {...props}>
        {children}
      </OutLink>
    );
  return (
    <button
      type="button"
      data-bundle-link={file.path}
      onClick={() => open(file.path)}
      className="cursor-pointer font-semibold text-foreground underline decoration-input underline-offset-4 hover:decoration-foreground"
    >
      {children}
    </button>
  );
}

/** At the module's top level: components made while rendering would mount the whole text again. */
const DOCUMENT = { img: DocumentImage, a: DocumentLink };

/**
 * The files an Artifact brought, from the viewer's head: the main file first, then each of them, the
 * one shown checked. Each opens in the viewer, where its 下载 is.
 */
function BundleMenu({
  tree,
  shown,
  onOpen,
}: {
  tree: SourceBundle['tree'];
  shown: string;
  onOpen: (path: string) => void;
}) {
  const item = (file: BundleFile, main: boolean) => (
    <DropdownMenuItem
      key={file.path}
      role="menuitemradio"
      aria-checked={file.path === shown}
      className="grid cursor-pointer grid-cols-[16px_minmax(0,1fr)_auto] items-start gap-2 py-[7px] pr-2.5 pl-2 max-sm:py-2.5"
      onSelect={() => onOpen(file.path)}
    >
      <span className="pt-0.5">{file.path === shown && <Check aria-hidden />}</span>
      <span className="min-w-0 font-mono text-[0.8125rem] leading-5 [overflow-wrap:anywhere]">
        {file.path}
        {main && <span className="ml-2 font-sans text-xs text-muted-foreground">主文件</span>}
      </span>
      <span className="pt-px font-mono text-xs text-muted-foreground tabular">{formatSize(file.size)}</span>
    </DropdownMenuItem>
  );
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className="rv-q" aria-label={`另带 ${tree.files.length} 个文件，打开其中一个`}>
          <span>
            另带 {tree.files.length}
            <span className="many"> 个文件</span>
          </span>
          <ChevronDown aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        aria-label="这一版带的文件"
        collisionPadding={8}
        sideOffset={8}
        className="rv-pop rv-bundle max-h-[min(380px,var(--radix-dropdown-menu-content-available-height))]"
      >
        {item(tree.main, true)}
        {tree.files.map((each) => item(each, false))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * An HTML page that brought files, on this host's own page. Its frame is at an opaque origin, where
 * what the page asks for itself goes without the login cookie or the versions: so the page is read
 * here with the files it uses written into it (lib/artifact-bundle.ts) and framed as a blob, which
 * the sandbox keeps at an opaque origin all the same.
 */
function BundlePage({ source, bundle }: { source: FileSource; bundle: SourceBundle }) {
  const page = useQuery({
    queryKey: queryKeys.bundlePage(source.key),
    queryFn: async () =>
      inlinePage(pageDocument(await bytesAt(source.url)), bundle.at, bundle.tree, (file) => bytesAt(bundle.url(file))),
    staleTime: Number.POSITIVE_INFINITY,
  });
  const marked = useContext(Markable) !== undefined && isMarkablePage(source.file);
  const html = useMemo(() => (marked && page.data !== undefined ? withMarks(page.data) : page.data), [marked, page.data]);
  const [frameUrl, setFrameUrl] = useState<string>();
  useEffect(() => {
    if (html === undefined) return;
    const made = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
    setFrameUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [html]);
  if (page.error)
    return (
      <div className="p-4">
        <FaultBox title="读不到这个页面或它带的文件" detail={page.error.message}>
          <Button variant="secondary" onClick={() => void page.refetch()}>
            再试一次
          </Button>
        </FaultBox>
      </div>
    );
  if (!frameUrl) return <div aria-label="读取中" className="m-4 h-40 animate-pulse rounded-md bg-muted" />;
  return <PageFrame name={source.file.name} src={frameUrl} data-bundle-page />;
}

/**
 * The bytes at a stored file's address, as an <img> would load it: the same origin and cookie, the
 * versions in its query (the server refuses a mismatch).
 */
async function bytesAt(url: string): Promise<Uint8Array> {
  const response = await fetch(url, { credentials: 'same-origin' });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

/** A diff's lines, each a block of its own: added, removed, a hunk's head, the file's. */
const DIFF: Record<ReturnType<typeof diffLines>[number]['kind'], string> = {
  add: 'block min-h-[1lh] bg-[var(--hue-green-ground)] text-[var(--hue-green-ink)]',
  del: 'block min-h-[1lh] bg-danger-ground text-danger-ink',
  hunk: 'block min-h-[1lh] bg-secondary text-muted-foreground',
  meta: 'block min-h-[1lh] font-bold',
  plain: 'block min-h-[1lh]',
};
