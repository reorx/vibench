import { X } from 'lucide-react';
import { Dialog } from 'radix-ui';
import { type KeyboardEvent, type MouseEvent, type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { artifacts } from '@/app/runtime.ts';
import { ONLY_DOWNLOAD, usePreview } from '@/features/files/hosted-files.tsx';
import './acceptance-page.css';

// A picture of an acceptance page (AcceptancePage.tsx): in its item, and large over the viewer. On the hosted page
// its bytes come through the tunnel, as every file's do (features/files/hosted-files.tsx).

export interface PictureSource {
  url: string;
  mime: string;
  /** What it shows, for who cannot see it. */
  alt: string;
  /** This page made the address: there is nothing to read from the host. */
  own?: boolean;
}

export interface Size {
  width: number;
  height: number;
}

type PictureProps = PictureSource & {
  /** Its own size, once it is read. */
  onSize?: (size: Size) => void;
  /** It cannot be shown. */
  onFail?: () => void;
  /** Stands in its place then, where there is no room for the way to try again. */
  lost?: ReactNode;
};

export function Picture(props: PictureProps) {
  return artifacts.access.kind === 'tunnel' && !props.own ? <TunnelPicture {...props} /> : <OwnPicture {...props} />;
}

function OwnPicture({ url, alt, onSize, onFail, lost }: PictureProps) {
  const [attempt, setAttempt] = useState(0);
  const [broken, setBroken] = useState(false);
  if (broken)
    return lost ?? (
      <Unread
        onRetry={() => {
          setBroken(false);
          setAttempt((count) => count + 1);
        }}
      />
    );
  const fail = () => {
    setBroken(true);
    onFail?.();
  };
  return <Img key={attempt} src={url} alt={alt} onSize={onSize} onError={fail} />;
}

function TunnelPicture({ url, mime, alt, onSize, onFail, lost }: PictureProps) {
  const preview = usePreview(url, 'image', mime);
  const failed = preview.status === 'error';
  useLayoutEffect(() => {
    if (failed) onFail?.();
  }, [failed]);
  if (preview.status === 'loading') return <span aria-label="图片读取中" className="ap-reading" />;
  if (preview.status === 'error')
    return lost ?? <Unread why={ONLY_DOWNLOAD[preview.reason]} onRetry={preview.retry} />;
  return <Img src={preview.value} alt={alt} onSize={onSize} onError={onFail} />;
}

function Img({
  src,
  alt,
  onSize,
  onError,
}: {
  src: string;
  alt: string;
  onSize?: (size: Size) => void;
  onError?: () => void;
}) {
  return (
    <img
      src={src}
      alt={alt}
      draggable={false}
      onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) =>
        onSize?.({ width: naturalWidth, height: naturalHeight })
      }
      onError={onError}
    />
  );
}

/** `why`: it never can be read here, and nothing is gained by trying again. */
function Unread({ why, onRetry }: { why?: string; onRetry: () => void }) {
  return (
    <span className="ap-lost" role="status">
      {why ?? '这张图没读出来'}
      {why ? null : (
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            onRetry();
          }}
        >
          再试一次
        </button>
      )}
    </span>
  );
}

/** One of the pictures an item shows. */
export interface LargePicture {
  /** 「以前」 or 「现在」; null when it is the only one. */
  name: string | null;
  source: PictureSource;
}

/** The pictures of an item, one at a time over the viewer: fitted to the window, or at their own size once pressed. */
export function PictureLayer({
  title,
  pictures,
  at,
  onAt,
  onClose,
}: {
  title: string;
  pictures: readonly LargePicture[];
  at: number;
  onAt: (at: number) => void;
  onClose: () => void;
}) {
  const several = pictures.length > 1;
  const keys = (event: KeyboardEvent) => {
    if (!several || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
    event.preventDefault();
    onAt(event.key === 'ArrowLeft' ? 0 : pictures.length - 1);
  };
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[60] bg-[oklch(0.15_0.02_220/0.75)]" />
        <Dialog.Content data-annotation-ui aria-describedby={undefined} className="ap-large" onKeyDown={keys}>
          <div className="ap-large-head">
            <Dialog.Title>{title}</Dialog.Title>
            {several ? <Switch names={pictures.map(({ name }) => name!)} at={at} onAt={onAt} /> : null}
            <Dialog.Close className="ap-large-shut" aria-label="关闭大图">
              <X aria-hidden />
            </Dialog.Close>
          </div>
          <Zoomed key={at} source={pictures[at]!.source} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Zoomed({ source }: { source: PictureSource }) {
  const area = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<Size | null>(null);
  /** Where it was pressed, as a share of the picture; null while it is fitted. */
  const [spot, setSpot] = useState<{ x: number; y: number } | null>(null);
  useLayoutEffect(() => {
    const { current } = area;
    if (!spot || !current) return;
    current.scrollLeft = spot.x * current.scrollWidth - current.clientWidth / 2;
    current.scrollTop = spot.y * current.scrollHeight - current.clientHeight / 2;
  }, [spot]);
  const press = (event: MouseEvent) => {
    const picture = area.current?.querySelector('img')?.getBoundingClientRect();
    if (spot) return setSpot(null);
    // As large as it gets already.
    if (!picture || !size || picture.width >= size.width) return;
    setSpot({
      x: (event.clientX - picture.left) / picture.width,
      y: (event.clientY - picture.top) / picture.height,
    });
  };
  return (
    <div ref={area} className={`ap-large-area${spot ? ' full' : ''}`} onClick={press}>
      <Picture {...source} onSize={setSize} />
    </div>
  );
}

/** One of two at a time. */
export function Switch({
  names,
  at,
  onAt,
}: {
  names: readonly string[];
  at: number;
  onAt: (at: number) => void;
}): ReactNode {
  return (
    <span className="ap-switch" role="group" aria-label="看以前还是现在">
      {names.map((name, each) => (
        <button key={name} type="button" aria-pressed={each === at} onClick={() => onAt(each)}>
          {name}
        </button>
      ))}
    </span>
  );
}
