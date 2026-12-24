import { ArrowUpRight, PenLine, Undo2 } from 'lucide-react';
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import type { PageItem } from '@/lib/acceptance-page.ts';
import { bodyOf, commentCount, quoteHold, sentLabel } from '@/lib/coordinator-annotations.ts';
import { spotLabel } from '@/lib/coordinator-marks.ts';
import { writingPlace } from '@/lib/mark-places.ts';
import { AnnotationEditor, Words } from './AnnotationPanel.tsx';
import { ShotToDraw } from './CommentPictures.tsx';
import { HoverTip } from './HoverTip.tsx';
import { MarkIcon } from './MarkIcon.tsx';
import { PhoneSheet } from './PhoneSheet.tsx';
import type { Annotating } from './use-annotating.ts';
import type { Marking, OpenMark } from './use-marking.ts';
import './annotations.css';
import './marks.css';

// What the viewer has for marking a place on the file (kb/docs/coordinator/ui/02-work.md「标注」): the button, the line
// that says what to do while marking, and the box to write in, which stands at the place on the desktop and rises from
// the bottom of a phone. What it does is use-marking.ts; the list of the marks is AnnotationPanel.tsx's.


/** 「标注」, left of the three decisions: it does nothing to the file by itself. */
export function MarkButton({
  marking,
  expected,
  disabled,
}: {
  marking: Marking;
  /** What is shown is a file that takes marks: the button is there before that is read, so that nothing moves for it. */
  expected: boolean;
  disabled: boolean;
}) {
  const { aiming, what } = marking;
  if (what === null && !expected) return null;
  const tip = aiming ? '再点一次，结束标注' : what && `在${what === 'page' ? '页面' : '图'}上点一处或拖一个框，写你的意见`;
  return (
    <HoverTip tip={tip}>
      <button
        type="button"
        className="mk-tool"
        aria-label="标注"
        aria-pressed={aiming}
        disabled={disabled || what === null}
        onClick={() => marking.aim(!aiming)}
      >
        <MarkIcon />
        <span className="words">标注</span>
      </button>
    </HoverTip>
  );
}

const HOW = { page: '点一处，或拖一个框', picture: '在图上点一下，或拖一个框' };

/** Over the foot of the file while the user marks, on the desktop; away while they write. */
export function MarkHint({ marking: { aiming, open, what, aim } }: { marking: Marking }) {
  if (!aiming || open || !what) return null;
  return (
    <div className="mk-hint" role="status" data-annotation-ui>
      {HOW[what]}，写你的意见
      <button type="button" onClick={() => aim(false)}>
        完成
      </button>
    </div>
  );
}

/** In place of the bar at the foot of a phone, as high as it is. */
export function MarkBar({ marking: { what, aim } }: { marking: Marking }) {
  return (
    <footer className="rv-bar mk-bar">
      <p role="status">
        {HOW[what ?? 'page']}
        <small>两根手指滚动</small>
      </p>
      <button type="button" className="rv-b" onClick={() => aim(false)}>
        完成
      </button>
    </footer>
  );
}

interface BoxProps {
  marking: Marking;
  annotating: Annotating;
  now: Date;
}

/** Where one writes: at the place on the desktop, from the bottom on a phone. */
export function MarkBox({ wide, ...props }: BoxProps & { wide: boolean }) {
  const { open } = props.marking;
  if (wide)
    return open ? (
      <Floating key={open.key} at={open.at}>
        <Opened {...props} open={open} wide />
      </Floating>
    ) : null;
  return (
    <PhoneSheet
      title="标注"
      sub={open ? labelOf(open, props.annotating.items) : undefined}
      open={open !== null}
      onClose={props.marking.close}
      typing={open?.id === null}
      // Words of a new one, or changed ones: the box says so by itself (unsaved-words.ts).
      guarded={() => !open?.sent}
      clear
    >
      {open ? <Opened key={open.key} {...props} open={open} wide={false} /> : null}
    </PhoneSheet>
  );
}

const labelOf = ({ spot }: OpenMark, items: readonly PageItem[] | null) =>
  spotLabel(
    spot,
    items?.find(({ id }) => id === spot.picture?.item),
  );

/** In sight whatever becomes of the place, and never over it where there is room. */
function Floating({ at, children }: { at: OpenMark['at']; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [sizes, setSizes] = useState<{ area: Size; box: Size } | null>(null);
  useLayoutEffect(() => {
    const own = box.current!;
    const area = own.offsetParent as HTMLElement;
    const measure = () => setSizes({ area: sizeOf(area), box: sizeOf(own) });
    const observer = new ResizeObserver(measure);
    observer.observe(own);
    observer.observe(area);
    measure();
    return () => observer.disconnect();
  }, []);
  const place = at && sizes && writingPlace(at, sizes.area, sizes.box);
  return (
    <div
      ref={box}
      role="dialog"
      aria-label="标注"
      data-annotation-ui
      className="an mk-box"
      // Not `visibility`: what cannot be seen cannot be focused, and the words are typed at once.
      style={place ?? { left: 0, top: 0, opacity: 0 }}
    >
      {children}
    </div>
  );
}

interface Size {
  width: number;
  height: number;
}
const sizeOf = ({ offsetWidth: width, offsetHeight: height }: HTMLElement): Size => ({ width, height });

const TOOLS = [
  { tool: 'arrow', name: '画箭头', Icon: ArrowUpRight },
  { tool: 'pen', name: '随手画', Icon: PenLine },
] as const;
const UNDO = '撤掉上一笔';

function Opened({ marking, annotating, now, open, wide }: BoxProps & { open: OpenMark; wide: boolean }) {
  const { draft } = annotating;
  const held = draft.marks.find(({ id }) => id === open.id);
  const label = labelOf(open, annotating.items);
  const line = (words: string) =>
    wide ? (
      <p className={`mk-on${open.sent ? ' sent' : ''}`}>
        <span className="num">{open.n}</span>
        <span>{words}</span>
      </p>
    ) : null;
  if (open.sent || annotating.ended || draft.sending) {
    const group = annotating.sent.find(({ marks }) => marks.some(({ id }) => id === open.id));
    const mark = group?.marks.find(({ id }) => id === open.id);
    return (
      <>
        {line(label)}
        <Words text={mark?.text ?? held?.text ?? ''} pictures={mark?.images ?? held?.pictures} />
        <div className="an-bar">
          <span className="an-note">
            {group ? sentLabel(group.at, now) : draft.sending ? '正在发送' : '还没发'}
          </span>
          <span className="an-grow" />
          {/* The number was pressed in the page's frame, where Escape would stay. */}
          <button type="button" className="an-b" autoFocus={wide} onClick={marking.close}>
            关闭
          </button>
        </div>
      </>
    );
  }
  const tools = (
    <>
      <span className="sep" />
      {TOOLS.map(({ tool, name, Icon }) => (
        <HoverTip key={tool} tip={name}>
          <button
            type="button"
            aria-label={name}
            aria-pressed={marking.tool === tool}
            onClick={() => marking.draw(marking.tool === tool ? null : tool)}
          >
            <Icon aria-hidden />
          </button>
        </HoverTip>
      ))}
      <HoverTip tip={UNDO}>
        <button type="button" aria-label={UNDO} disabled={open.strokes.length === 0} onClick={marking.undo}>
          <Undo2 aria-hidden />
        </button>
      </HoverTip>
    </>
  );
  return (
    <>
      {line(`${label}，会带上这里的截图`)}
      <AnnotationEditor
        on="mark"
        autoFocus={wide || open.id === null}
        initial={held && bodyOf(held)}
        hold={held ? undefined : quoteHold('', commentCount(draft))}
        saveLabel="保存"
        tools={wide ? tools : undefined}
        aside={wide ? undefined : <ShotToDraw shot={open.shot} onDrawn={marking.drawn} />}
        touched={open.id !== null && open.changed}
        onSave={marking.save}
        onCancel={marking.close}
      />
    </>
  );
}
