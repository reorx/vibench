import { Check, ChevronDown, ExternalLink, X } from 'lucide-react';
import { Dialog } from 'radix-ui';
import { type MouseEvent, type PointerEvent, type ReactNode, useState } from 'react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu.tsx';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover.tsx';
import type { HeadParts } from '@/features/files/FileViewer.tsx';
import { SizeIcon, sizeWords, type ViewerSize } from '@/features/files/viewer-place.tsx';
import type { CoordinatorArtifact, CoordinatorDetail, CoordinatorReview } from '@/lib/api/types.ts';
import type { BundleFile } from '@/lib/artifact-bundle.ts';
import { artifactId, newerThan } from '@/lib/coordinator-artifacts.ts';
import { aboutWords, submittedAt, versionNote } from '@/lib/coordinator-reviews.ts';
import { workerModel } from '@/lib/coordinator-work.ts';
import { formatSize } from '@/lib/files.ts';
import { HoverTip } from './HoverTip.tsx';
import { PhoneSheet } from './PhoneSheet.tsx';
import { openViewerWindow } from './window.ts';
import './review.css';

// The head of a Coordinator's Artifact in the viewer (kb/docs/coordinator/ui/02-work.md「看文件：查看器」), over a file
// that came along with it too: what the files opened together are for, then the one shown. Its height is the same for
// every file, so that nothing under it moves. On a phone it is only read, but for the version and 文件信息, which holds
// what the desktop has beside it.

export interface ViewerHeadProps {
  coordinator: Pick<CoordinatorDetail, 'summary' | 'workers'>;
  shown: CoordinatorArtifact;
  parts: HeadParts;
  title: { task: string | null; text: string };
  versions: readonly CoordinatorArtifact[];
  review: CoordinatorReview | null;
  wide: boolean;
  now: Date;
  /** The viewer's own address; absent in the window 「在新窗口打开」 opened, or where nothing is left to show. */
  address?: string;
  /** What a screen reader is told as the file changes. */
  said: string;
  /** 「电脑宽度」, on a phone. */
  desk?: ReactNode;
  /** Sending what was done, at the end on the desktop. */
  children?: ReactNode;
  /** Before it is shown in a window of its own: what is typed is kept. Whether it could be. */
  onPopOut: () => boolean;
  /** It is there: this one closes. */
  onPoppedOut: () => void;
  onVersion: (id: string) => void;
  /** Opens a file that came along with it; null: the main one. */
  onBrought: (path: string | null) => void;
  onWorker: (name: string) => void;
  onClose: () => void;
}

export function ViewerHead(props: ViewerHeadProps) {
  const { shown, parts, title, versions, wide, address, said, desk, children, onWorker, onClose } = props;
  const id = artifactId(shown);
  const name = parts.member?.path ?? shown.title;
  const info = <FileInfo {...props} />;
  const whole = [title.task, title.text].filter(Boolean).join(' ');
  return (
    <header className="rv-head vw-head" data-viewer-head>
      <HoverTip tip={whole} named>
        <Dialog.Title className="g">
          <span>
            {title.task ? <b>{title.task}</b> : null}
            {title.text}
          </span>
        </Dialog.Title>
      </HoverTip>
      <div className="f">
        <div className="f1">
          {versions.length > 1 ? <VersionPicker {...props} /> : <span className="ver num">{id}</span>}
          <HoverTip tip={name} named>
            <h3>{name}</h3>
          </HoverTip>
        </div>
        <div className="f2">
          {wide ? (
            <HoverTip tip={<Submitter coordinator={props.coordinator} shown={shown} />}>
              <button type="button" className="rv-q worker" onClick={() => onWorker(shown.worker)}>
                <span>{shown.worker}</span>
              </button>
            </HoverTip>
          ) : null}
          {wide ? null : desk}
          {info}
          {wide ? parts.bundle : null}
          {wide && address ? <PopOut {...props} address={address} /> : null}
          {wide && parts.size ? <Size size={parts.size} /> : null}
        </div>
      </div>
      <Dialog.Description className="sr-only">
        正在看 {id}，{name}
      </Dialog.Description>
      <p className="sr-only" role="status">
        {said}
      </p>
      {wide && children ? <div className="do">{children}</div> : null}
      <button type="button" className="rv-x x" aria-label="关闭" onClick={onClose}>
        <X aria-hidden />
      </button>
    </header>
  );
}

function Submitter({ coordinator, shown }: Pick<ViewerHeadProps, 'coordinator' | 'shown'>) {
  const worker = coordinator.workers.find(({ name }) => name === shown.worker);
  const setup = worker && workerModel(worker);
  return (
    <>
      {setup && (
        <span>
          {setup.model} · {setup.effort}
        </span>
      )}
      <span className="block">
        <span className="c3">Coordinator:</span> {coordinator.summary.title}
      </span>
    </>
  );
}

/** The name of a button whose words give way to its icon where the head is short of room (review.css), as a hint then. */
function useIconTip(name: string) {
  const [alone, setAlone] = useState(false);
  const onPointerEnter = ({ currentTarget }: PointerEvent<HTMLElement>) => {
    const words = currentTarget.querySelector<HTMLElement>('.lb');
    setAlone(!!words && words.offsetWidth === 0);
  };
  return { tip: alone ? name : '', onPointerEnter };
}

/** 「最大化」: over the whole window, and back beside the sidebar. */
function Size({ size }: { size: ViewerSize }) {
  const words = sizeWords(size);
  const { tip, onPointerEnter } = useIconTip(words);
  return (
    <HoverTip tip={tip} named>
      <button type="button" className="rv-q" aria-label={words} onPointerEnter={onPointerEnter} onClick={size.toggle}>
        <span className="lb">{words}</span>
        <SizeIcon size={size} />
      </button>
    </HoverTip>
  );
}

/** 「在新窗口打开」: a window of the viewer alone, or the tab the link opens by itself where that is refused or ⌘ is held. */
function PopOut({
  address,
  wide,
  onPopOut,
  onPoppedOut,
}: Pick<ViewerHeadProps, 'wide' | 'onPopOut' | 'onPoppedOut'> & { address: string }) {
  const { tip, onPointerEnter } = useIconTip('在新窗口打开');
  const press = (event: MouseEvent) => {
    if (!onPopOut()) return event.preventDefault();
    if (!wide || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (!openViewerWindow(address)) return;
    event.preventDefault();
    onPoppedOut();
  };
  return (
    <HoverTip tip={tip} named>
      <a
        className={wide ? 'rv-q' : 'rv-b'}
        href={address}
        target="_blank"
        rel="noopener noreferrer"
        aria-label="在新窗口打开"
        onPointerEnter={onPointerEnter}
        onClick={press}
      >
        {wide ? null : <ExternalLink aria-hidden />}
        <span className="lb">在新窗口打开</span>
        {wide ? <ExternalLink aria-hidden /> : null}
      </a>
    </HoverTip>
  );
}

/** Who submitted it, where it was and what it is, and at the end the ways out of the viewer. */
function FileInfo(props: ViewerHeadProps) {
  const { shown, parts, wide, now, address, onWorker, onBrought } = props;
  const [open, setOpen] = useState(false);
  const file = parts.member ?? shown;
  const face = (
    <>
      文件信息
      <ChevronDown aria-hidden />
    </>
  );
  if (!wide)
    return (
      <>
        <button type="button" className="rv-q" aria-expanded={open} onClick={() => setOpen(true)}>
          {face}
        </button>
        <PhoneSheet
          title="文件信息"
          sub={artifactId(shown)}
          open={open}
          onClose={() => setOpen(false)}
          foot={
            address || parts.download ? (
              <div className="rv-out">
                {address ? <PopOut {...props} address={address} /> : null}
                {parts.download}
              </div>
            ) : undefined
          }
        >
          <FileFacts artifact={shown} member={parts.member} now={now} onWorker={onWorker} />
          {parts.bundle ? (
            <Along
              shown={shown}
              open={parts.member?.path ?? null}
              onOpen={(path) => {
                setOpen(false);
                onBrought(path);
              }}
            />
          ) : null}
        </PhoneSheet>
      </>
    );
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger className="rv-q">{face}</PopoverTrigger>
      <PopoverContent
        align="start"
        alignOffset={-12}
        sideOffset={8}
        collisionPadding={16}
        aria-label="文件信息"
        className="an rv-pop rv-info"
      >
        <FileFacts artifact={shown} member={parts.member} now={now} />
        {parts.tab || parts.download ? (
          <div className="foot">
            <span className="name">{file.name}</span>
            {parts.tab ? (
              <a className="rv-b" href={parts.tab} target="_blank" rel="noopener noreferrer">
                <ExternalLink aria-hidden />
                直接打开文件
              </a>
            ) : null}
            {parts.download}
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

/** `onWorker`: on a phone, where nothing else says whose it is and its title may be cut short. */
function FileFacts({
  artifact,
  member,
  now,
  onWorker,
}: {
  artifact: CoordinatorArtifact;
  member: BundleFile | undefined;
  now: Date;
  onWorker?: (name: string) => void;
}) {
  const { worker, about } = artifact;
  return (
    <dl className="rv-facts">
      {onWorker ? (
        <>
          <dt>标题</dt>
          <dd>{artifact.title}</dd>
        </>
      ) : null}
      <dt>谁交的</dt>
      <dd>
        {onWorker ? (
          <button type="button" className="go" onClick={() => onWorker(worker)}>
            {worker}
          </button>
        ) : (
          worker
        )}
        ，{submittedAt(artifact, now)}
      </dd>
      {about ? (
        <>
          <dt>{about.task ? 'Task' : '那一轮的话'}</dt>
          <dd>{aboutWords(artifact)}</dd>
        </>
      ) : null}
      <dt>{member ? '主文件的位置' : '原来的位置'}</dt>
      <dd className="mono">{artifact.path}</dd>
      {member ? (
        <>
          <dt>正在看的</dt>
          <dd className="mono">{member.path}</dd>
        </>
      ) : null}
      <dt>大小</dt>
      <dd>{formatSize((member ?? artifact).size)}</dd>
      <dt>内容</dt>
      <dd>{artifact.clearedAt ? '已经清理，看不到了' : '交的时候存下的，之后改了原文件这里也不变'}</dd>
    </dl>
  );
}

/** The files that came along, on a phone: the desktop has them in a menu of the head. */
function Along({
  shown,
  open,
  onOpen,
}: {
  shown: CoordinatorArtifact;
  open: string | null;
  onOpen: (path: string | null) => void;
}) {
  const row = (path: string | null, name: string) => (
    <button key={name} type="button" aria-current={path === open || undefined} onClick={() => onOpen(path)}>
      <span>
        {name}
        {path === null ? <span className="sub">主文件</span> : null}
      </span>
      {path === open ? <Check aria-hidden /> : null}
    </button>
  );
  return (
    <div className="rv-along">
      <p>另带的文件，点开看</p>
      {row(null, shown.name)}
      {shown.files.map(({ path }) => row(path, path))}
    </div>
  );
}

/** The version shown, as a button that lists them all. Only for a file with more than one. */
function VersionPicker({
  shown,
  versions,
  review,
  now,
  onVersion,
}: Pick<ViewerHeadProps, 'shown' | 'versions' | 'review' | 'now' | 'onVersion'>) {
  const id = artifactId(shown);
  const latest = versions[0]!;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`正在看 ${id}，换一版`}
        className={`rv-q ver${newerThan(shown, versions) ? ' old' : ''}`}
      >
        <span className="num">{id}</span>
        <ChevronDown aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent aria-label="这个文件的各版" collisionPadding={8} sideOffset={8} className="rv-pop rv-versions">
        {versions.map((version) => {
          const note = versionNote(review, version);
          return (
            <DropdownMenuItem
              key={version.fileId}
              role="menuitemradio"
              aria-checked={version === shown}
              className="rv-pick"
              onSelect={() => onVersion(artifactId(version))}
            >
              <span>{version === shown && <Check aria-hidden />}</span>
              <span>
                <span className="num">{artifactId(version)}</span>
                {version === latest && <span className="new">最新</span>}
                {version.title}
                <small>
                  {version.worker} · {submittedAt(version, now)}
                  {note ? ` · ${note}` : ''}
                  {version.clearedAt && !latest.clearedAt ? ' · 内容已清理' : ''}
                </small>
              </span>
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
