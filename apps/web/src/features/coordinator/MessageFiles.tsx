import { HoverTip } from './HoverTip.tsx';
import { ImageIcon, LoaderCircle, Paperclip } from 'lucide-react';
import { createContext, type MouseEvent, type ReactNode, useContext, useState } from 'react';
import { api, artifacts } from '@/app/runtime.ts';
import { KindIcon } from '@/features/attachments/AttachmentStrip.tsx';
import { Caption, TILE } from '@/features/files/FileViewer.tsx';
import { PreviewThumb } from '@/features/files/hosted-files.tsx';
import { ApiError } from '@/lib/api/client.ts';
import type { CoordinatorAttachment } from '@/lib/api/types.ts';
import { coordinatorFileId, type FileRef } from '@/lib/attachment-paths.ts';
import { fileKind } from '@/lib/files.ts';
import { hostedPlan } from '@/lib/tunnel/preview.ts';

// The files the user's words went with, under their bubble (coordinator-interactions.md「附件（9b）」):
// a small tile each as the issue form draws them, an image as its thumbnail (the hosted page reads it
// through the tunnel). A tile opens the file in the viewer the Artifacts open in, over the files of
// these words (`OpenFiles`). Without a viewer, this host's own page opens it in a new tab (an HTML
// file as a page) and the hosted page only shows it.

/** A tile can be drawn with just the addresses of the bytes and the HTML page. */
interface TileLinks {
  url: (fileId: string) => string;
  page: (fileId: string) => string;
}

export interface MessageFileLinks extends TileLinks {
  coordinatorId: string;
}

/** The links of the Coordinator whose Thread is drawn, for the bubbles deep in it. */
export const FileLinks = createContext<MessageFileLinks | undefined>(undefined);

/** Opens the viewer on the files of one message, at the one pressed. */
export const OpenFiles = createContext<((files: readonly CoordinatorAttachment[], index: number) => void) | null>(null);

/** This page's own picture of a file the user just sent, by its name: drawn until the host's is read. */
export const Pictures = createContext<((name: string) => string | undefined) | undefined>(undefined);

type AttachmentLinkProps = { full?: boolean } & (
  | { reference: FileRef }
  | { files: readonly CoordinatorAttachment[]; index: number }
);

/** The Thread already has the files. A Worker may only have the delivered path, even after paging. */
export function AttachmentLink(props: AttachmentLinkProps) {
  const links = useContext(FileLinks);
  const open = useContext(OpenFiles);
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState('');
  const file = 'reference' in props ? props.reference : props.files[props.index]!;
  const { name } = file;
  const path = 'path' in file ? file.path : undefined;
  const image = 'image' in file ? file.image : fileKind(file.mime) === 'image';
  const label = props.full ? ('ref' in file ? file.ref : `![[${name}]]`) : name;
  const Icon = loading ? LoaderCircle : image ? ImageIcon : Paperclip;
  const missing = '找不到这条消息引用的附件';
  if (!open || !links) return <HoverTip tip={path}><code>{label}</code></HoverTip>;

  const onClick = async (event: MouseEvent<HTMLButtonElement>) => {
    if (loading) return;
    if ('files' in props) return open(props.files, props.index);
    const fileId = coordinatorFileId(props.reference.path, links.coordinatorId);
    if (!fileId) return setFailure(missing);
    const button = event.currentTarget;
    setFailure('');
    setLoading(true);
    try {
      const info = await api.coordinatorFileInfo(links.coordinatorId, fileId);
      if (info.name !== name) return setFailure(missing);
      if (button.isConnected) open([{ ...info, fileId, delivered: true, width: null, height: null }], 0);
    } catch (error) {
      setFailure(error instanceof ApiError && error.status === 404 ? missing : '读取附件失败，请再点一次');
    } finally {
      setLoading(false);
    }
  };
  return (
    <>
      <button
        type="button"
        aria-label={`打开附件 ${name}`}
        aria-haspopup="dialog"
        aria-busy={loading}
        aria-disabled={loading}
        onClick={onClick}
        className="inline-flex max-w-full items-center gap-1 rounded-md border! border-blue-600/25! bg-blue-100/70! px-1.5! py-0.5! align-middle text-blue-800! hover:bg-blue-200! hover:underline dark:border-blue-300/35! dark:bg-blue-400/15! dark:text-blue-200! dark:hover:bg-blue-400/30!"
      >
        <Icon aria-hidden size={15} className={loading ? 'shrink-0 animate-spin' : 'shrink-0'} />
        <HoverTip tip={path}>
          <code className="min-w-0 bg-transparent! p-0! text-[13px]! leading-5! [overflow-wrap:anywhere]">{label}</code>
        </HoverTip>
      </button>
      {failure && (
        <span role="alert" className="ml-1 text-sm text-danger-ink">
          {failure}
        </span>
      )}
    </>
  );
}

export function MessageFiles({ files, links: given }: { files: readonly CoordinatorAttachment[]; links?: TileLinks }) {
  const shared = useContext(FileLinks);
  const open = useContext(OpenFiles);
  const links = given ?? shared;
  return (
    <ul aria-label="附件" className="mt-1.5 flex max-w-full flex-wrap justify-end gap-1.5">
      {files.map((file, index) => (
        <li key={file.fileId} className="w-24 min-w-0">
          <SentTile file={file} links={links} onOpen={open ? () => open(files, index) : undefined} />
        </li>
      ))}
    </ul>
  );
}

/** The thumbnail of a file of the user's words, or the icon of its kind. */
function SentThumb({ file, links }: { file: CoordinatorAttachment; links?: TileLinks }) {
  const kind = fileKind(file.mime);
  const tunnel = artifacts.access.kind === 'tunnel';
  const url = links?.url(file.fileId);
  // As it is drawn first: the picture may be let go of while the tile stands.
  const pictures = useContext(Pictures);
  const [own] = useState(() => (kind === 'image' ? pictures?.(file.name) : undefined));
  const plain = <KindIcon kind={kind} />;
  const icon = own ? <Thumb url={own} fallback={plain} /> : plain;
  // Over what the hosted page reads through the tunnel, an image only downloads: no thumbnail to read for.
  if (kind !== 'image' || url === undefined || (tunnel && hostedPlan(file) === 'download')) return icon;
  if (tunnel) return <PreviewThumb url={url} mime={file.mime} fallback={icon} />;
  return <Thumb url={url} under={own} fallback={icon} />;
}

/** The pictures of what these words say of an Artifact, under the box that leads to it. */
export function SaidPictures({ files }: { files: readonly CoordinatorAttachment[] }) {
  const links = useContext(FileLinks);
  const open = useContext(OpenFiles);
  if (files.length === 0) return null;
  return (
    <span className="rb-pics">
      {files.map((file, index) => (
        <button
          key={file.fileId}
          type="button"
          aria-label={`看大图：${file.name}`}
          disabled={!open}
          onClick={() => open?.(files, index)}
        >
          <SentThumb file={file} links={links} />
        </button>
      ))}
    </span>
  );
}

function SentTile({ file, links, onOpen }: { file: CoordinatorAttachment; links?: TileLinks; onOpen?: () => void }) {
  const kind = fileKind(file.mime);
  const tunnel = artifacts.access.kind === 'tunnel';
  const url = links?.url(file.fileId);
  const body = (
    <>
      <span className="flex aspect-[4/3] w-full items-center justify-center overflow-hidden border-b border-input bg-secondary text-muted-foreground [&_svg]:size-6">
        <SentThumb file={file} links={links} />
      </span>
      <Caption file={file} />
    </>
  );
  if (onOpen)
    return (
      <button
        type="button"
        onClick={onOpen}
        aria-label={`查看附件 ${file.name}`}
        data-delivered={file.delivered}
        className={TILE}
      >
        {body}
      </button>
    );
  if (!links || tunnel)
    return (
      <div className={`${TILE} hover:bg-card`} data-delivered={file.delivered}>
        {body}
      </div>
    );
  return (
    <a
      href={kind === 'page' ? links.page(file.fileId) : url}
      target="_blank"
      rel="noreferrer"
      aria-label={`查看附件 ${file.name}`}
      data-delivered={file.delivered}
      className={TILE}
    >
      {body}
    </a>
  );
}

function Thumb({ url, under, fallback }: { url: string; under?: string; fallback: ReactNode }) {
  const [broken, setBroken] = useState(false);
  if (broken) return <>{fallback}</>;
  return (
    <img
      src={url}
      alt=""
      loading="lazy"
      onError={() => setBroken(true)}
      className="size-full object-cover object-top"
      style={under ? { background: `url("${under}") top / cover` } : undefined}
    />
  );
}
