import { onScreen } from './coordinator-id.ts';
import { MessageSquarePlus } from 'lucide-react';
import { flushSync } from 'react-dom';
import {
  type ReactNode,
  type RefObject,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useMediaQuery, WIDE_SCREEN } from '@/components/use-media-query.ts';
import { FileShown } from '@/features/files/KeptFiles.tsx';
import { useNow } from '@/features/workbench/use-now.ts';
import type { CoordinatorAttachment } from '@/lib/api/types.ts';
import {
  bodyOf,
  type CommentBody,
  commentCount,
  inTextOrder,
  type Placed,
  placeDrafts,
  placeSent,
  quoteHold,
  sentLabel,
} from '@/lib/coordinator-annotations.ts';
import { type AnnotationMarks, attachMarks, type Mark, type Spot } from './annotation-marks.ts';
import { AnnotationEditor, Quote, Words } from './AnnotationPanel.tsx';
import { PhoneSheet } from './PhoneSheet.tsx';
import { useStable } from './stable.ts';
import type { AnnotatedPassages, Annotating } from './use-annotating.ts';
import './annotations.css';

// The text of a Markdown Artifact in the viewer, or of a Markdown file that came along with one, with what the user
// says of it (kb/docs/coordinator/ui/02-work.md「写意见」). A passage selected gets a button under it, never the box at once: the viewer is for reading and copying
// too. On the desktop the box opens at the passage, on the phone it is a sheet. The list of them all is the viewer's
// (AnnotationPanel.tsx), which goes to a passage through `onText`. Kept out of sight (features/files/KeptFiles.tsx) it
// hears and says nothing.

/** What is open: a passage being written on, or an annotation that was pressed. */
type Opened = { kind: 'new'; passage: Placed; spot: Spot } | { kind: 'held'; id: string; spot: Spot };

/** How long a mark stays forward after the list went to it. */
const LIT_MS = 1600;
/** How long the selection rests before the button goes under it: its ends are dragged on a phone. */
const REST_MS = 180;
const NEW = 'new';

export function AnnotatedText({
  annotating,
  area,
  escape,
  lead,
  onText,
  children,
}: {
  annotating: Annotating;
  /** The stretch of the viewer the text scrolls in. */
  area: (content: ReactNode) => ReactNode;
  /** Answers Esc before the viewer closes on it: whether something here took it. */
  escape: RefObject<(() => boolean) | null>;
  /** Stands over the text and scrolls with it, on the phone. */
  lead?: ReactNode;
  /** Given the way to its passages while the text is there, null once it is not. */
  onText: (text: AnnotatedPassages | null) => void;
  children: ReactNode;
}) {
  const { draft, sent, ended, file } = annotating;
  const wide = useMediaQuery(WIDE_SCREEN);
  const now = new Date(useNow());
  const container = useRef<HTMLDivElement>(null);
  const library = useRef<AnnotationMarks>(null);
  /** The text as drawn, which the offsets count; read once it is. */
  const [text, setText] = useState<string>();
  const [selected, setSelected] = useState<Spot | null>(null);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [lit, setLit] = useState<string | null>(null);
  /** What is in the box and not saved: closing it would lose it, a turned phone moves it to the other box. */
  const unsaved = useRef<CommentBody | null>(null);
  /** The press now going on is on something in the text that opens itself (a link). */
  const pressedThrough = useRef(false);

  const open = (next: Opened | null) => {
    unsaved.current = null;
    setOpened(next);
  };
  const letGo = () => {
    library.current?.release();
    setSelected(null);
  };

  const shown = useContext(FileShown);
  // What was written is saved by then, and the phone's sheet lies over whatever is shown.
  const putAway = useEffectEvent(() => {
    open(null);
    letGo();
  });
  useLayoutEffect(() => {
    if (shown) library.current?.measure();
    else putAway();
  }, [shown]);

  const onSelect = useEffectEvent((passage: Placed | undefined) => {
    if (passage && opened) {
      if (unsaved.current !== null || !wide) return library.current?.release();
      open(null);
    }
    setSelected((passage && library.current?.spotOfSelection()) ?? null);
  });
  const onOpen = useEffectEvent((id: string) => {
    if (pressedThrough.current || unsaved.current !== null) return;
    setSelected(null);
    open({ kind: 'held', id, spot: library.current?.spotOf(id) ?? { top: 0, left: 0 } });
  });
  const editable = !ended;
  const editableAtFirst = useRef(editable);
  useEffect(() => {
    const held = attachMarks(container.current!, {
      editable: editableAtFirst.current,
      onSelect: (passage) => onSelect(passage),
      onOpen: (id) => onOpen(id),
    });
    library.current = held;
    setText(held.text());
    return () => {
      library.current = null;
      held.destroy();
    };
  }, []);
  useEffect(() => {
    library.current?.setEditable(editable);
  }, [editable]);

  const { placed } = draft;
  const annotations = useMemo(() => draft.annotations.filter((each) => each.file === file), [draft.annotations, file]);
  // The last written over the others: it is the one a press opens.
  const marks = useMemo<Mark[]>(
    () =>
      text === undefined
        ? []
        : [
            ...placeSent(sent.toReversed(), placed, text, file).map((each) => ({ ...each, kind: 'sent' as const })),
            ...placeDrafts(annotations, text).map((each) => ({ ...each, kind: 'draft' as const })),
          ],
    [text, sent, placed, annotations, file],
  );
  const writing = opened?.kind === 'new' ? opened.passage : undefined;
  // There before the list is given the way to them (`onText`).
  useLayoutEffect(() => {
    library.current?.show(writing ? [...marks, { ...writing, id: NEW, kind: 'new' }] : marks);
  }, [marks, writing]);
  const forward = opened?.kind === 'held' ? opened.id : lit;
  useEffect(() => {
    library.current?.light(forward);
  }, [forward]);
  useEffect(() => {
    if (lit === null) return;
    const timer = setTimeout(() => setLit(null), LIT_MS);
    return () => clearTimeout(timer);
  }, [lit]);
  const unplaced = useMemo(() => {
    if (text === undefined) return new Set<string>();
    const there = new Set(marks.map(({ id }) => id));
    const all = [...annotations, ...sent.flatMap((group) => group.annotations.filter((each) => each.file === file))];
    return new Set(all.flatMap(({ id }) => (there.has(id) ? [] : [id])));
  }, [text, marks, annotations, sent, file]);

  // A press anywhere else lets go of the passage selected, and closes the box unless that would lose words.
  const onPress = useEffectEvent((target: Element) => {
    const inText = container.current!.contains(target);
    pressedThrough.current = inText && target.closest('a, button') !== null;
    if (target.closest('[data-annotation-ui]')) return;
    if (wide && opened && unsaved.current === null) open(null);
    if (selected && !inText) letGo();
  });
  // The button follows the ends of the selection, which on a phone are moved after it is there.
  const onSelection = useEffectEvent(() => {
    if (!selected) return;
    const spot = library.current?.spotOfSelection();
    if (spot) setSelected(spot);
    // On a phone the browser may let go of the selection as the button is pressed.
    else if (wide) letGo();
  });
  useEffect(() => {
    if (!shown) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const press = (event: PointerEvent) => event.target instanceof Element && onPress(event.target);
    const selection = () => {
      clearTimeout(timer);
      timer = setTimeout(() => onSelection(), REST_MS);
    };
    document.addEventListener('pointerdown', press, true);
    document.addEventListener('selectionchange', selection);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('pointerdown', press, true);
      document.removeEventListener('selectionchange', selection);
    };
  }, [shown]);

  useEffect(() => {
    if (!shown) return;
    escape.current = () => {
      // The box takes its own Esc.
      if (document.activeElement?.closest('.an-editor')) return true;
      if (opened) open(null);
      else if (selected) letGo();
      else return false;
      return true;
    };
    return () => {
      escape.current = null;
    };
  });

  const write = () => {
    const passage = library.current?.selected();
    const spot = library.current?.spotOfSelection() ?? selected;
    // iOS opens the keyboard only for a field focused within the tap itself, so the box is there before it ends.
    flushSync(() => {
      letGo();
      if (passage && spot) open({ kind: 'new', passage, spot });
    });
    onScreen('.an-editor textarea[data-new]')?.focus();
  };
  const jump = (id: string) => {
    if (unsaved.current === null) open(null);
    library.current?.scrollTo(id);
    setLit(id);
  };
  const toPassage = useStable(jump);
  // Before it is drawn: on a phone what to check stands over the file while there is no text to stand in.
  useLayoutEffect(() => {
    if (!shown || text === undefined) return;
    onText({ file, unplaced, jump: toPassage });
    return () => onText(null);
  }, [shown, text, file, unplaced, toPassage, onText]);

  const boxed = opened && content(opened, annotating, now);
  const editor = boxed && (
    <OpenedBox
      key={opened.kind === 'new' ? NEW : opened.id}
      boxed={boxed}
      wide={wide}
      annotating={annotating}
      unsaved={unsaved}
      onClose={() => open(null)}
    />
  );
  return (
    <div className={`an an-view${wide ? '' : ' phone'}`}>
      {area(
        <>
        {lead}
        <div className="an-text">
          <div ref={container} className="an-doc">{children}</div>
          {selected ? (
            <button
              type="button"
              data-annotation-ui
              className="an-pick not-annotatable"
              style={{ top: selected.top + (wide ? 6 : 10), left: `clamp(0px, ${selected.left}px, calc(100% - 96px))` }}
              // The selection stays the browser's: ⌘C copies it.
              onMouseDown={(event) => event.preventDefault()}
              onClick={write}
            >
              <MessageSquarePlus aria-hidden />
              批注
            </button>
          ) : null}
          {wide && opened && boxed ? (
            <Popover spot={opened.spot} sent={boxed.kind === 'sent'}>
              {editor}
            </Popover>
          ) : null}
        </div>
        </>,
      )}
      {wide ? null : (
        <PhoneSheet
          title={boxed ? boxed.title : '批注'}
          sub={boxed?.sub}
          open={boxed !== null}
          onClose={() => open(null)}
          typing={opened?.kind === 'new'}
          guarded={() => unsaved.current !== null}
        >
          {editor}
        </PhoneSheet>
      )}
    </div>
  );
}

/** What stands in the box, and in the head of the phone's sheet. */
type Boxed = { title: string; sub?: string; quote: string } & (
  | { kind: 'new'; passage: Placed; hold: string | undefined }
  | { kind: 'draft'; id: string; body: CommentBody }
  | { kind: 'sent'; text: string; images?: readonly CoordinatorAttachment[] }
);

/** Null for an annotation that is gone meanwhile: deleted in another tab. */
function content(opened: Opened, { draft, sent, file }: Annotating, now: Date): Boxed | null {
  if (opened.kind === 'new') {
    const { passage } = opened;
    return {
      kind: 'new',
      title: '写批注',
      quote: passage.quote,
      passage,
      hold: quoteHold(passage.quote, commentCount(draft)),
    };
  }
  const drafts = inTextOrder(draft.annotations.filter((each) => each.file === file));
  const at = drafts.findIndex(({ id }) => id === opened.id);
  if (at >= 0) {
    const held = drafts[at]!;
    const { id, quote } = held;
    return { kind: 'draft', title: `第 ${at + 1} 条批注`, sub: '还没发', id, quote, body: bodyOf(held) };
  }
  for (const group of sent) {
    const held = group.annotations.find(({ id }) => id === opened.id);
    if (!held) continue;
    const { quote, text, images } = held;
    return { kind: 'sent', title: '批注', sub: sentLabel(group.at, now), quote, text, images };
  }
  return null;
}

function OpenedBox({
  boxed,
  wide,
  annotating,
  unsaved,
  onClose,
}: {
  boxed: Boxed;
  wide: boolean;
  annotating: Annotating;
  unsaved: RefObject<CommentBody | null>;
  onClose: () => void;
}) {
  const { ended, draft } = annotating;
  // One not sent is read alone while it is on its way, or when nothing can be sent any more.
  const still = boxed.kind === 'draft' && (ended || draft.sending);
  if (boxed.kind === 'sent' || still)
    return (
      <>
        <Quote sent={boxed.kind === 'sent'}>{boxed.quote}</Quote>
        {boxed.kind === 'sent' ? <Words text={boxed.text} pictures={boxed.images} /> : <Words {...boxed.body} />}
        {wide ? (
          <div className="an-bar">
            <span className="an-note">{boxed.kind === 'sent' ? boxed.sub : draft.sending ? '正在发送' : '还没发'}</span>
            <span className="an-grow" />
            <button type="button" className="an-b" onClick={onClose}>
              关闭
            </button>
          </div>
        ) : null}
      </>
    );
  const done = (run: () => void) => () => {
    run();
    onClose();
  };
  return (
    <>
      <Quote>{boxed.quote}</Quote>
      {boxed.kind === 'new' ? (
        <AnnotationEditor
          fresh
          hold={boxed.hold}
          saveLabel="保存批注"
          note={wide ? '先存在这台设备上，发出前可以改' : undefined}
          onSave={(body) => done(() => annotating.add(boxed.passage, body))()}
          onCancel={onClose}
          unsaved={unsaved}
        />
      ) : (
        <AnnotationEditor
          // On a phone the keyboard waits for a tap in the words: it is opened to be read first.
          autoFocus={wide}
          initial={boxed.body}
          saveLabel="保存"
          onSave={(body) => done(() => annotating.edit(boxed.id, body))()}
          onDelete={done(() => annotating.remove(boxed.id))}
          onCancel={onClose}
          unsaved={unsaved}
        />
      )}
    </>
  );
}

/** The box at a passage on the desktop, under its last line and within the text. */
function Popover({ spot, sent, children }: { spot: Spot; sent: boolean; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  // In braces: the browser's scrollIntoView gives a promise back, which React would take for the clean-up.
  useEffect(() => {
    box.current?.scrollIntoView({ block: 'nearest' });
  }, []);
  return (
    <div
      ref={box}
      role="dialog"
      aria-label="批注"
      data-annotation-ui
      className={`an-pop not-annotatable${sent ? ' sent' : ''}`}
      style={{ top: spot.top + 6, left: `clamp(0px, ${spot.left}px, max(0px, 100% - 380px))` }}
    >
      {children}
    </div>
  );
}
