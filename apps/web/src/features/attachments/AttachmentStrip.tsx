import { uploads } from './uploads.ts';
import { cn } from 'cn';
import { File as FileIcon, FileCode, FileText, FileType2, Plus, RotateCw, TextCursorInput, X } from 'lucide-react';
import { Dialog } from 'radix-ui';
import { createContext, type ReactNode, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { api, artifacts } from '@/app/runtime.ts';
import { FaultBox } from '@/components/panel.tsx';
import { Button } from '@/components/ui/button';
import { FileDialog, Caption, opensInViewer, TILE, TileName } from '@/features/files/FileViewer.tsx';
import { placeOver, SizeButton, useViewerPlace, ViewerDialog, type ViewerPlace } from '@/features/files/viewer-place.tsx';
import { useClosedByJump } from '@/features/cmd-bar/page-shell.ts';
import { PreviewThumb } from '@/features/files/hosted-files.tsx';
import { fileKind, formatSize, TEXT_LIMIT } from '@/lib/files.ts';
import { textOpening } from '@/lib/text-opening.ts';
import {
  type AttachmentPlace,
  attachmentCount,
  attachmentRef,
  ISSUE_PLACE,
  pickedAttachments,
  unreferenced,
} from '@/lib/attachments.ts';
import type { AttachmentDraft, DraftAttachment } from './use-attachment-draft.ts';

/** A file added on this page: an image, by its address in the page, or a text. */
export type LocalFileView = { name: string; size: number; what: string } & ({ url: string } | { file: File });

/** A page with its own viewer history can take over previews of files not sent yet. */
export const OpenLocalFile = createContext<((file: LocalFileView) => void) | null>(null);

/** How a file added on this page can be looked at here; undefined: it cannot. A reload keeps none of its content. */
function localView({ name, size, mime, url, file }: DraftAttachment, what: string): LocalFileView | undefined {
  if (url) return { name, size, what, url };
  return file && fileKind(mime) === 'text' ? { name, size, what, file } : undefined;
}

/**
 * The attachments of the issue form, under the description (kb/plans/2026-11-04-issue-attachments.md
 * 「附件区域」): a small 「＋ 添加附件」 button (taller and wider on a phone, to be easy to tap) with the
 * count beside it once there are any, then a tile each, an image as its thumbnail, anything else its
 * icon, name and size. × takes one out, with its placeholders (on a device with a mouse it shows on
 * hovering the tile, else always). A tile says when it is uploading, when its upload failed (重试),
 * and when the description does not refer to it (插入到描述). Pressing one opens it: the issue's own
 * in the artifact viewer, an image or a text added here large. The input of a Coordinator uses it for the files
 * of the user's words, with their words (`place`) and smaller tiles (`compact`); on a phone the tiles
 * stand in one line above its input (`row`), small, the line scrolling sideways.
 */
export function AttachmentStrip({
  issueId,
  draft,
  description,
  onAdd,
  onRemove,
  onInsert,
  refused,
  fault,
  disabled = false,
  place = ISSUE_PLACE,
  compact = false,
  row = false,
  picker = true,
}: {
  /** The draft the attachments are saved on; none for a new issue. */
  issueId?: string;
  draft: AttachmentDraft;
  description: string;
  onAdd: (files: File[]) => void;
  onRemove: (key: string) => void;
  onInsert: (name: string) => void;
  /** The files of the last addition that could not be added, and why. */
  refused: { name: string; reason: string }[];
  /** The save turned the list down (409 attachments_invalid): what the server said. */
  fault?: string;
  disabled?: boolean;
  /** Where the files go, for what the tiles say: an issue's description unless told. */
  place?: AttachmentPlace;
  /** Smaller tiles, for an input with little room. */
  compact?: boolean;
  /** One line of small tiles, scrolling sideways, never wrapping: above a phone's input. */
  row?: boolean;
  /** Its own 「＋ 添加附件」 and count; without, the owner offers the picker (AttachmentPicker). */
  picker?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [opened, setOpened] = useState<DraftAttachment>();
  const strip = useRef<HTMLElement>(null);
  const openLocal = useContext(OpenLocalFile);
  const open = (item: DraftAttachment) => {
    const view = localView(item, place.unsaved);
    if (view && openLocal) openLocal(view);
    else setOpened(item);
  };
  const loose = new Set(
    unreferenced(
      description,
      draft.items.map((item) => item.name),
    ),
  );
  const saved = draft.items.flatMap((item) => (item.saved ? [attachmentRef(item.saved)] : []));
  const viewable = saved.filter(opensInViewer);
  const openedSaved = opened?.saved ? viewable.findIndex((ref) => ref.id === opened.saved!.fileId) : -1;
  const openedLocal = opened && localView(opened, place.unsaved);
  const count = attachmentCount(draft.items.length);
  return (
    <section ref={strip} aria-label="附件" className={row ? 'space-y-1' : 'space-y-2'}>
      {picker && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <button
            type="button"
            onClick={() => input.current?.click()}
            disabled={disabled}
            className="inline-flex h-10 min-w-32 items-center justify-center gap-1.5 rounded-md border border-dashed border-input bg-card px-4 text-[0.9375rem] font-semibold text-muted-foreground transition-colors outline-none hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 sm:h-8 sm:min-w-0 sm:px-2.5 sm:text-sm"
          >
            <Plus aria-hidden className="size-4 sm:size-3.5" />
            {/* Centred on the cap height: Chinese falls back to PingFang under Overpass's line box and sat 2–3px high. */}
            <span className="[text-box:trim-both_cap_alphabetic]">添加附件</span>
          </button>
          {count && <span className="text-[0.8125rem] text-muted-foreground tabular">{count}</span>}
          <input
            ref={input}
            type="file"
            multiple
            hidden
            aria-label="选择附件"
            onChange={(event) => {
              const files = Array.from(event.target.files ?? []);
              // The same file can be picked again later.
              event.target.value = '';
              if (files.length) onAdd(pickedAttachments(files, navigator));
            }}
          />
        </div>
      )}
      {draft.items.length > 0 && row && (
        <ul className="flex gap-1.5 overflow-x-auto pb-1">
          {draft.items.map((item) => (
            <RowTile
              key={item.key}
              issueId={issueId}
              item={item}
              loose={loose.has(item.name)}
              place={place}
              disabled={disabled}
              onOpen={() => open(item)}
              onRemove={() => onRemove(item.key)}
              onOriginal={() => draft.useOriginal(item.key)}
              onRetry={() => draft.retry(item.key)}
              onInsert={() => onInsert(item.name)}
            />
          ))}
        </ul>
      )}
      {draft.items.length > 0 && !row && (
        <ul
          className={cn(
            'grid gap-2',
            compact
              ? 'grid-cols-[repeat(auto-fill,minmax(6.5rem,1fr))]'
              : 'grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))]',
          )}
        >
          {draft.items.map((item) => (
            <li key={item.key} className="group relative flex min-w-0 flex-col gap-1">
              <Tile
                issueId={issueId}
                item={item}
                loose={loose.has(item.name)}
                place={place}
                onOpen={() => open(item)}
              />
              <button
                type="button"
                onClick={() => onRemove(item.key)}
                disabled={disabled}
                aria-label={`删除附件 ${item.name}`}
                className="absolute top-0 right-0 flex size-10 items-start justify-end p-1 outline-none focus-visible:opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-focus-within:opacity-100 [@media(hover:hover)]:group-hover:opacity-100"
              >
                <span className="flex size-7 items-center justify-center rounded-sm border border-input bg-card text-foreground [&_svg]:size-4">
                  <X aria-hidden />
                </span>
              </button>
              {item.status === 'done' && item.original && (
                <Original file={item.original} disabled={disabled} onClick={() => draft.useOriginal(item.key)} />
              )}
              {item.status === 'failed' && item.file ? (
                <TileAction icon={<RotateCw />} onClick={() => draft.retry(item.key)} disabled={disabled}>
                  重试
                </TileAction>
              ) : (
                loose.has(item.name) && (
                  <TileAction icon={<TextCursorInput />} onClick={() => onInsert(item.name)} disabled={disabled}>
                    {place.insert}
                  </TileAction>
                )
              )}
            </li>
          ))}
        </ul>
      )}
      {refused.length > 0 && (
        <ul role="status" aria-label="没有添加的文件" className="text-[0.8125rem] leading-relaxed text-caution-ink">
          {refused.map((file, index) => (
            <li key={index}>
              没有添加 <span className="font-mono wrap-anywhere">{file.name}</span>：{file.reason}
            </li>
          ))}
        </ul>
      )}
      {fault && <FaultBox title={place.fault} detail={fault} />}
      {opened && openedSaved >= 0 && issueId && (
        <FileDialog
          issueId={issueId}
          files={viewable}
          index={openedSaved}
          onIndex={(index) => setOpened(draft.items.find((item) => item.saved?.fileId === viewable[index]?.id))}
          onClose={() => setOpened(undefined)}
        />
      )}
      {openedLocal && (
        <LocalFile view={openedLocal} place={placeOver(strip.current)} onClose={() => setOpened(undefined)} />
      )}
    </section>
  );
}

/**
 * 「＋ 添加附件」 and how many there are, for an input that keeps it apart from its tiles (the
 * Coordinator's: a line under the input, so that the input is no taller until there are files).
 */
export function AttachmentPicker({
  count,
  onAdd,
  disabled = false,
  className,
}: {
  count: number;
  onAdd: (files: File[]) => void;
  disabled?: boolean;
  className?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const words = attachmentCount(count);
  return (
    <span className={cn('inline-flex items-center gap-2', className)}>
      <button
        type="button"
        onClick={() => input.current?.click()}
        disabled={disabled}
        // Inline: a page's own button rule (the Coordinator's) must not make the line under its input taller.
        style={{ fontSize: '0.75rem', lineHeight: '14px' }}
        className="inline-flex items-center gap-1 rounded-sm text-xs text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
      >
        <Plus aria-hidden className="size-3.5" />
        添加附件
      </button>
      {words && (
        <span style={{ lineHeight: '14px' }} className="text-xs text-muted-foreground tabular">
          {words}
        </span>
      )}
      <input
        ref={input}
        type="file"
        multiple
        hidden
        aria-label="选择附件"
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          // The same file can be picked again later.
          event.target.value = '';
          if (files.length) onAdd(pickedAttachments(files, navigator));
        }}
      />
    </span>
  );
}

/** A tile: its face (thumbnail or icon) and caption; pressing it opens it when it can be looked at here. */
function Tile({
  issueId,
  item,
  loose,
  place,
  onOpen,
}: {
  issueId?: string;
  item: DraftAttachment;
  loose: boolean;
  place: AttachmentPlace;
  onOpen: () => void;
}) {
  const progress = useProgress(item);
  const note = tileNote(item, loose, place, progress);
  const opens = tileOpens(item, issueId, place);
  const face = (
    <>
      <span
        className={cn(
          'flex aspect-[4/3] w-full items-center justify-center overflow-hidden border-b border-input bg-secondary text-muted-foreground [&_svg]:size-6',
          item.status === 'uploading' && 'animate-pulse',
        )}
      >
        <Face issueId={issueId} item={item} />
      </span>
      {item.original && item.status === 'done' ? (
        <span className="flex min-w-0 flex-col gap-0.5 px-1 py-1.5">
          <TileName name={item.name} />
          <span className="text-xs text-muted-foreground">{note}</span>
        </span>
      ) : (
        <Caption file={item} note={note} />
      )}
      <Progress value={progress} />
    </>
  );
  return opens ? (
    <button
      type="button"
      onClick={onOpen}
      aria-label={`查看附件 ${item.name}`}
      data-status={item.status}
      className={cn(TILE, 'relative', item.status === 'failed' && 'border-danger-ink')}
    >
      {face}
    </button>
  ) : (
    <div
      data-status={item.status}
      className={cn(TILE, 'relative', 'hover:bg-card', item.status === 'failed' && 'border-danger-ink')}
    >
      {face}
    </div>
  );
}

function useProgress(item: DraftAttachment) {
  const percent = useSyncExternalStore(
    (listener) => uploads.watch(item.key, listener),
    () => uploads.progress(item.key),
  );
  return item.status === 'uploading' && !item.held ? (percent ?? item.progress) : undefined;
}

function Progress({ value }: { value?: number }) {
  return value === undefined ? null : (
    <span
      role="progressbar"
      aria-label="上传进度"
      aria-valuenow={value}
      className="absolute bottom-0 left-0 h-[3px] rounded-full bg-blue-600"
      style={{ width: value + '%' }}
    />
  );
}

function Original({ file, disabled, onClick }: { file: File; disabled: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      style={{
        fontSize: '0.75rem',
        fontWeight: 600,
        paddingInline: '0.5rem',
        borderTop: '1px solid var(--color-input)',
      }}
      className="min-h-7 text-left hover:bg-secondary disabled:opacity-50"
    >
      改传原图 {formatSize(file.size)}
    </button>
  );
}

function tileNote(item: DraftAttachment, loose: boolean, place: AttachmentPlace, progress?: number) {
  if (item.status === 'failed') return '上传失败';
  if (item.held === 'connection') return '等待重传';
  if (item.held === 'queue') return '排队中';
  if (item.status === 'uploading') return progress === undefined ? '上传中…' : `上传中 ${progress}%`;
  if (item.original) return '已缩小 ' + formatSize(item.size);
  return loose ? place.loose : undefined;
}

/** Whether pressing a tile can show its file here. */
function tileOpens(item: DraftAttachment, issueId: string | undefined, place: AttachmentPlace): boolean {
  if (item.saved) return opensInViewer(attachmentRef(item.saved)) && issueId !== undefined;
  return localView(item, place.unsaved) !== undefined;
}

/**
 * A tile of the one-line strip: a small thumbnail with its name and note beside it, 重试 or the insert
 * under them, × at its corner. The same states and actions as a tile of the grid, in less height.
 */
function RowTile({
  issueId,
  item,
  loose,
  place,
  disabled,
  onOpen,
  onRemove,
  onRetry,
  onOriginal,
  onInsert,
}: {
  issueId?: string;
  item: DraftAttachment;
  loose: boolean;
  place: AttachmentPlace;
  disabled: boolean;
  onOpen: () => void;
  onRemove: () => void;
  onRetry: () => void;
  onOriginal: () => void;
  onInsert: () => void;
}) {
  const progress = useProgress(item);
  const note = tileNote(item, loose, place, progress);
  const failed = item.status === 'failed';
  const face = (
    <span className="flex min-w-0 items-center gap-2 p-1 pr-8">
      <span
        className={cn(
          'flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-sm bg-secondary text-muted-foreground [&_svg]:size-5',
          item.status === 'uploading' && 'animate-pulse',
        )}
      >
        <Face issueId={issueId} item={item} />
      </span>
      <span className="flex min-w-0 flex-col gap-0.5">
        <TileName name={item.name} />
        <span className={cn('truncate text-xs', failed ? 'text-danger-ink' : 'text-muted-foreground')} title={note}>
          {note ?? <span className="font-mono tabular">{formatSize(item.size)}</span>}
        </span>
      </span>
    </span>
  );
  const action =
    failed && item.file
      ? { words: '重试', icon: <RotateCw aria-hidden />, run: onRetry }
      : loose
        ? { words: place.insert, icon: <TextCursorInput aria-hidden />, run: onInsert }
        : null;
  return (
    <li
      data-status={item.status}
      className={cn(
        'relative flex w-44 shrink-0 flex-col rounded-md border border-input bg-card',
        failed && 'border-danger-ink',
      )}
    >
      {tileOpens(item, issueId, place) ? (
        <button
          type="button"
          onClick={onOpen}
          aria-label={`查看附件 ${item.name}`}
          className="min-w-0 rounded-md text-left outline-none hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring"
        >
          {face}
        </button>
      ) : (
        face
      )}
      <button
        type="button"
        onClick={onRemove}
        disabled={disabled}
        aria-label={`删除附件 ${item.name}`}
        className="absolute top-0 right-0 flex size-8 items-center justify-center rounded-md text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-4"
      >
        <X aria-hidden />
      </button>
      <Progress value={progress} />
      {item.original && item.status === 'done' && (
        <Original file={item.original} disabled={disabled} onClick={onOriginal} />
      )}
      {action && (
        <button
          type="button"
          onClick={action.run}
          disabled={disabled}
          className="flex h-7 items-center gap-1 border-t border-input px-2 text-xs font-semibold text-foreground outline-none hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 [&_svg]:size-3.5"
        >
          {action.icon}
          {action.words}
        </button>
      )}
    </li>
  );
}

/** The thumbnail of an image, else its kind's icon. */
function Face({ issueId, item }: { issueId?: string; item: DraftAttachment }) {
  const [broken, setBroken] = useState(false);
  const kind = fileKind(item.mime);
  const icon = <KindIcon kind={kind} />;
  if (kind !== 'image' || broken) return icon;
  if (item.url)
    return <img src={item.url} alt="" onError={() => setBroken(true)} className="size-full object-cover object-top" />;
  if (!item.saved || !issueId) return icon;
  const url = api.fileUrl(issueId, item.saved.fileId);
  if (artifacts.access.kind === 'tunnel') return <PreviewThumb url={url} mime={item.mime} fallback={icon} />;
  return (
    <img
      src={url}
      alt=""
      loading="lazy"
      onError={() => setBroken(true)}
      className="size-full object-cover object-top"
    />
  );
}

export function KindIcon({ kind }: { kind: ReturnType<typeof fileKind> }) {
  return kind === 'text' ? (
    <FileText />
  ) : kind === 'page' ? (
    <FileCode />
  ) : kind === 'pdf' ? (
    <FileType2 />
  ) : (
    <FileIcon />
  );
}

function TileAction({
  icon,
  onClick,
  disabled,
  children,
}: {
  icon: ReactNode;
  onClick: () => void;
  disabled: boolean;
  children: ReactNode;
}) {
  return (
    <Button type="button" variant="ghost" size="sm" className="h-10 w-full" onClick={onClick} disabled={disabled}>
      {icon}
      {children}
    </Button>
  );
}

/** A file added on this page, large, from the page's own copy of it, where the files sent are looked at. */
export function LocalFile({
  view,
  place,
  onClose,
}: {
  view: LocalFileView;
  place: ViewerPlace;
  onClose: () => void;
}) {
  const { name, size, what } = view;
  const at = useViewerPlace(place);
  useClosedByJump(onClose, at.inPage);
  return (
    <ViewerDialog at={at} onClose={onClose}>
      <div className="vw-head flex shrink-0 items-center gap-3 border-b border-panel-edge py-1.5 pr-1.5 pl-4">
        <div className="min-w-0 flex-1">
          <Dialog.Title className="truncate font-mono text-sm font-bold">{name}</Dialog.Title>
          {'file' in view && <p className="font-mono text-xs text-muted-foreground tabular">{formatSize(size)}</p>}
          <Dialog.Description className="sr-only">{what}</Dialog.Description>
        </div>
        {at.size && <SizeButton size={at.size} />}
        <Dialog.Close asChild>
          <Button variant="ghost" size="icon" aria-label="关闭">
            <X />
          </Button>
        </Dialog.Close>
      </div>
      {'file' in view ? (
        <LocalText name={name} file={view.file} />
      ) : (
        <div className="flex min-h-0 flex-1 items-center justify-center bg-secondary p-4">
          <img
            src={view.url}
            alt={name}
            className="max-h-full max-w-full rounded-sm border border-input bg-card object-contain"
          />
        </div>
      )}
    </ViewerDialog>
  );
}

/** A text as the viewer shows one that was sent (FileViewer.tsx TextBody): its first megabyte. */
function LocalText({ name, file }: { name: string; file: File }) {
  const [read, setRead] = useState<{ text: string; cut: boolean } | { error: string }>();
  useEffect(() => {
    let gone = false;
    const done = (value: typeof read) => !gone && setRead(value);
    file
      .slice(0, TEXT_LIMIT + 1)
      .arrayBuffer()
      .then(
        (bytes) => done(textOpening(new Uint8Array(bytes), TEXT_LIMIT)),
        // The file it was picked from is gone or changed since.
        (error: unknown) => done({ error: error instanceof Error ? error.message : String(error) }),
      );
    return () => {
      gone = true;
    };
  }, [file]);
  if (!read) return <div aria-label="读取中" className="m-4 h-40 animate-pulse rounded-md bg-muted" />;
  if ('error' in read)
    return (
      <div className="p-4">
        <FaultBox title="读不到这个文件" detail={read.error} />
      </div>
    );
  return (
    <>
      {read.cut && (
        <p className="shrink-0 border-b border-rule bg-secondary px-4 py-2 text-[0.8125rem]">
          文件有 <span className="font-mono tabular">{formatSize(file.size)}</span>，这里只显示开头{' '}
          {formatSize(TEXT_LIMIT)}。
        </p>
      )}
      <pre
        tabIndex={0}
        aria-label={`${name} 的内容`}
        className="min-h-0 flex-1 overflow-auto px-4 py-3 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        {read.text}
      </pre>
    </>
  );
}
