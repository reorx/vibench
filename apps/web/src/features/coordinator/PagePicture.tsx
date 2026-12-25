import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { Dialog } from 'radix-ui';
import {
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { artifacts } from '@/app/runtime.ts';
import { useMediaQuery, WIDE_SCREEN } from '@/components/use-media-query.ts';
import { ONLY_DOWNLOAD, usePreview } from '@/features/files/hosted-files.tsx';
import { laid, type Place, sameScale, type Size, slidBy, stepTo } from '@/lib/large-picture.ts';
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

export type { Size };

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

/** One of the pictures shown in turn. */
export interface LargePicture {
  /** 「以前」 or 「现在」; null when it is not one of such a pair. */
  name: string | null;
  /** What it is called, for one without such a name. */
  title?: string;
  /** Undefined while it is looked for, null when it is not there. */
  source: PictureSource | null | undefined;
}

/**
 * Pictures that belong together, one at a time over the viewer: fitted to the window, or at their own size once
 * pressed. The others are a press away at the sides, with the arrow keys, or with a finger. A press on the shadow round
 * the picture closes the layer, and only the layer. `title`: for pictures that have none of their own.
 */
export function PictureLayer({
  title,
  pictures,
  at,
  onAt,
  onClose,
}: {
  title?: string;
  pictures: readonly LargePicture[];
  at: number;
  onAt: (at: number) => void;
  onClose: () => void;
}) {
  const count = pictures.length;
  const names = pictures.flatMap(({ name }) => (name === null ? [] : [name]));
  const step = (by: number) => onAt(stepTo(at, by, count));
  const keys = (event: KeyboardEvent) => {
    if (count < 2 || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
    event.preventDefault();
    step(event.key === 'ArrowLeft' ? -1 : 1);
  };
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[60] bg-[oklch(0.15_0.02_220/0.75)]" />
        <Dialog.Content data-annotation-ui aria-describedby={undefined} className="ap-large" onKeyDown={keys}>
          <div className="ap-large-head">
            <Dialog.Title>{pictures[at]!.title ?? title}</Dialog.Title>
            {count < 2 ? null : names.length === count ? (
              <Switch names={names} at={at} onAt={onAt} />
            ) : (
              <span className="ap-large-count">
                {at + 1} / {count}
              </span>
            )}
            <Dialog.Close className="ap-large-shut" aria-label="关闭大图">
              <X aria-hidden />
            </Dialog.Close>
          </div>
          <Turning pictures={pictures} at={at} onStep={step} onClose={onClose} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** How far the pointer may slip between a press and its release for it to be no drag, in pixels. */
const SLIP = 10;
/** How near to a side the mouse brings up its button, in pixels. */
const REACH = 200;

type Point = { x: number; y: number };
const pointOf = ({ clientX: x, clientY: y }: MouseEvent): Point => ({ x, y });

function Turning({
  pictures,
  at,
  onStep,
  onClose,
}: {
  pictures: readonly LargePicture[];
  at: number;
  onStep: (by: number) => void;
  onClose: () => void;
}) {
  const wide = useMediaQuery(WIDE_SCREEN);
  const several = pictures.length > 1;
  const view = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  /** What there is for a picture in the area. */
  const [room, setRoom] = useState<Size | null>(null);
  const [sizes, setSizes] = useState<Readonly<Record<number, Size | undefined>>>({});
  /** Where the picture was pressed, as a share of it; null while it is fitted. */
  const [spot, setSpot] = useState<Point | null>(null);
  const [near, setNear] = useState<'prev' | 'next' | null>(null);
  /** Where the last press began on the shadow; null when it began on the picture or a control. */
  const shadow = useRef<Point | null>(null);
  /** Where the finger on the picture came down; null when there is none, or it moves the picture. */
  const finger = useRef<Point | null>(null);
  /** The finger slid to another picture: the click that may come of it is none. */
  const slid = useRef(false);

  const full = spot !== null;
  const both = pictures.map((_, each) => sizes[each]);
  /** The old and the new of the same thing: one stands exactly where the other does. */
  const pair = pictures.every(({ name }) => name !== null) && sameScale(both);
  const [last, setLast] = useState(at);
  if (last !== at) {
    setLast(at);
    if (!pair) setSpot(null);
  }
  const placeOf = (each: number, full: boolean): Place | undefined => {
    const size = sizes[each];
    if (!room || !size) return undefined;
    return pair ? laid(both as Size[], room, full)[each] : laid([size], room, full)[0];
  };
  const [fitted, most] = [placeOf(at, false), placeOf(at, true)];
  /** Fitted it is as large as it gets. */
  const whole = !!fitted && !!most && fitted.width >= most.width;
  const reach = full ? (pair ? [0, 1] : [at]).flatMap((each) => placeOf(each, true) ?? []) : [];

  useLayoutEffect(() => {
    const inside = area.current!;
    const measure = () => {
      const pad = getComputedStyle(inside);
      const [across, down] = [pad.paddingLeft, pad.paddingTop].map((side) => 2 * Number.parseFloat(side));
      setRoom({ width: inside.clientWidth - across!, height: inside.clientHeight - down! });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(inside);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const shown = box.current!.querySelector<HTMLElement>('.ap-large-one:not([aria-hidden])');
    if (!spot || !shown) return;
    const { clientWidth, clientHeight } = area.current!;
    const { offsetLeft, offsetTop } = box.current!;
    area.current!.scrollLeft = offsetLeft + shown.offsetLeft + spot.x * shown.offsetWidth - clientWidth / 2;
    area.current!.scrollTop = offsetTop + shown.offsetTop + spot.y * shown.offsetHeight - clientHeight / 2;
  }, [spot]);
  // A scroll bar that takes room is not to be under the button.
  useLayoutEffect(() => {
    const { offsetWidth, clientWidth } = area.current!;
    view.current!.style.setProperty('--bar', `${offsetWidth - clientWidth}px`);
  });

  const look = (event: PointerEvent) => {
    if (event.pointerType !== 'mouse') return;
    const { left, right } = view.current!.getBoundingClientRect();
    const reach = Math.min(REACH, (right - left) / 4);
    setNear(event.clientX - left < reach ? 'prev' : right - event.clientX < reach ? 'next' : null);
  };
  const down = (event: PointerEvent) => {
    shadow.current = event.target === event.currentTarget ? pointOf(event) : null;
    slid.current = false;
    const slides = several && !full && event.pointerType !== 'mouse' && event.isPrimary;
    finger.current = slides ? pointOf(event) : null;
  };
  const up = (event: PointerEvent) => {
    const from = finger.current;
    finger.current = null;
    // Pinched larger by the browser, the finger moves what is seen of the page.
    if (!from || (window.visualViewport?.scale ?? 1) > 1.01) return;
    const by = slidBy(from, pointOf(event));
    if (by === 0) return;
    slid.current = true;
    onStep(by);
  };
  const press = (event: MouseEvent) => {
    if (slid.current) {
      slid.current = false;
      return;
    }
    // The shadow is the area itself. A drag that ends elsewhere than it began is a click on the area too.
    if (event.target === event.currentTarget) {
      const from = shadow.current;
      if (from && Math.hypot(event.clientX - from.x, event.clientY - from.y) <= SLIP) onClose();
      return;
    }
    if (full) return setSpot(null);
    if (!(event.target instanceof HTMLImageElement) || !fitted || whole) return;
    const { left, top, width, height } = event.target.getBoundingClientRect();
    setSpot({ x: (event.clientX - left) / width, y: (event.clientY - top) / height });
  };
  const sizeOf = (each: number, size: Size | undefined) => setSizes((held) => ({ ...held, [each]: size }));
  /** The one shown, and those a press away, which are read before it. */
  const drawn = new Set([at, stepTo(at, -1, pictures.length), stepTo(at, 1, pictures.length)]);
  const button = (side: 'prev' | 'next') => {
    const by = side === 'prev' ? -1 : 1;
    const { name, title } = pictures[stepTo(at, by, pictures.length)]!;
    return (
      <StepButton
        side={side}
        to={name ?? title ?? ''}
        onPress={() => onStep(by)}
        onScroll={(x, y) => area.current!.scrollBy(x, y)}
      />
    );
  };
  return (
    <div
      ref={view}
      className="ap-large-view"
      data-near={near ?? undefined}
      onPointerMove={look}
      onPointerLeave={() => setNear(null)}
    >
      <div
        ref={area}
        className={`ap-large-area${full ? ' full' : ''}`}
        onPointerDown={down}
        onPointerUp={up}
        onPointerCancel={() => {
          finger.current = null;
        }}
        onClick={press}
      >
        <div
          ref={box}
          className="ap-large-box"
          style={{
            minWidth: Math.max(0, ...reach.map(({ left, width }) => left + width)),
            minHeight: Math.max(0, ...reach.map(({ top, height }) => top + height)),
          }}
        >
          {pictures.map(({ source }, each) => {
            if (!drawn.has(each)) return null;
            const place = placeOf(each, full && (pair || each === at));
            return (
              <div
                key={each}
                className={`ap-large-one${place ? ' laid' : ''}${whole ? ' whole' : ''}`}
                style={place}
                aria-hidden={each !== at || undefined}
              >
                {source ? (
                  <Picture
                    {...source}
                    onSize={(size) => sizeOf(each, size)}
                    onFail={() => sizeOf(each, undefined)}
                  />
                ) : source === null ? (
                  <span className="ap-lost">图不在了</span>
                ) : (
                  <span aria-label="图片读取中" className="ap-reading" />
                )}
              </div>
            );
          })}
        </div>
      </div>
      {several && wide ? (
        <>
          {button('prev')}
          {button('next')}
        </>
      ) : null}
    </div>
  );
}

/** At a side of the picture: the way to the one before or the next, and what that is. */
function StepButton({
  side,
  to,
  onPress,
  onScroll,
}: {
  side: 'prev' | 'next';
  to: string;
  onPress: () => void;
  /** It lies over what scrolls. */
  onScroll: (x: number, y: number) => void;
}) {
  const [Arrow, words] = side === 'prev' ? [ChevronLeft, '上一张'] : [ChevronRight, '下一张'];
  return (
    <button
      type="button"
      className={`ap-large-step ${side}`}
      aria-label={`${words}：${to}`}
      // Pressed with the mouse it does not take the focus, which would keep it in sight once the mouse is gone.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onPress}
      onWheel={({ deltaX, deltaY }) => onScroll(deltaX, deltaY)}
    >
      <span className="sign">
        <Arrow aria-hidden />
      </span>
      <span className="to">
        <span>{to}</span>
      </span>
    </button>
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
