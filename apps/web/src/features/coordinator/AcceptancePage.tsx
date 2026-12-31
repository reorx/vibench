import { onScreen } from './coordinator-id.ts';
import { cn } from 'cn';
import { ChevronDown } from 'lucide-react';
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
} from 'react';
import { flushSync } from 'react-dom';
import { ApiFault } from '@/components/panel.tsx';
import { Button } from '@/components/ui/button';
import { useOpenBrought } from '@/features/files/FileViewer.tsx';
import { FileShown } from '@/features/files/KeptFiles.tsx';
import { isPicture, Markable } from '@/features/files/markable.ts';
import { coordinatorSource } from '@/features/files/source.ts';
import type { useAcceptancePage } from '@/app/coordinator-queries.ts';
import {
  checkedWords,
  cueOf,
  hang,
  itemName,
  markLines,
  PAGE_RESULTS,
  type PageGroup,
  type PageItem,
  pageSections,
  pairLayout,
  passageWords,
  type Shown,
  type Side,
  sidesOf,
  slides,
} from '@/lib/acceptance-page.ts';
import type {
  CoordinatorAcceptancePageResponse,
  CoordinatorArtifact,
  CoordinatorAttachment,
  CoordinatorPageResult,
} from '@/lib/api/types.ts';
import { bodyOf, type CommentBody, sentLabel } from '@/lib/coordinator-annotations.ts';
import { isBlank } from '@/lib/forms.ts';
import { AnnotationEditor, Quote } from './AnnotationPanel.tsx';
import { PictureRow } from './CommentPictures.tsx';
import { type LargePicture, Picture, PictureLayer, type PictureSource, type Size, Switch } from './PagePicture.tsx';
import { PhoneSheet } from './PhoneSheet.tsx';
import { useStable } from './stable.ts';
import type { AnnotatedPassages, Annotating } from './use-annotating.ts';
import { MarkingNow } from './use-marking.ts';
import './annotations.css';
import './acceptance-page.css';

// An acceptance page in the viewer (kb/docs/coordinator/ui/02-work.md「结果页」), after
// kb/plans/2026-12-21-worker-questions-and-artifact-loop/mockups/acceptance-page.html: what changed for the user, item
// by item, each with at most one thing to look at, and each to be commented on. A plan page (「方案页」), what a plan
// would change, is drawn as one too, after kb/plans/2026-12-22-plan-page/mockups/. What stands where, and how a pair of
// pictures stands: lib/acceptance-page.ts. The words live on after the pictures were cleared.

/** What the user says of an item is lit this long once the comments lead to it. */
const LIT_MS = 2400;

interface PageProps {
  coordinatorId: string;
  artifact: CoordinatorArtifact;
  read: ReturnType<typeof useAcceptancePage>;
  /** Undefined where nothing can be said of it. */
  annotating: Annotating | undefined;
  wide: boolean;
  now: Date;
  /** Over the page, scrolling with it: the phone's. */
  lead: ReactNode;
  /** Set while the page is there: whether Esc is for something in it. */
  escape: RefObject<(() => boolean) | null>;
  onText: (text: AnnotatedPassages | null) => void;
  /** To the turn that says how it was checked; null while it is still going on. */
  onChecked: (checked: NonNullable<CoordinatorAcceptancePageResponse['checked']>) => void;
}

export function AcceptancePage({ lead, read, ...props }: PageProps) {
  return (
    <div className={cn('an ap', !props.wide && 'phone')} data-acceptance-page>
      {lead}
      {read.data ? (
        <Page {...props} data={read.data} />
      ) : read.error ? (
        <div className="p-4">
          <ApiFault error={read.error} title="这一页没读出来">
            <Button variant="secondary" onClick={() => void read.refetch()}>
              再试一次
            </Button>
          </ApiFault>
        </div>
      ) : (
        <div aria-label="读取中" className="m-4 h-40 animate-pulse rounded-md bg-muted" />
      )}
    </div>
  );
}

function Page({
  coordinatorId,
  artifact,
  annotating,
  wide,
  now,
  data: { page, said, checked, unmatched },
  escape,
  onText,
  onChecked,
}: Omit<PageProps, 'read' | 'lead'> & { data: CoordinatorAcceptancePageResponse }) {
  const { whole, gone, returned, nothingMissing, groups } = pageSections(page.kind, page.items, said);
  const openBrought = useOpenBrought();
  /** The item a comment in the list led to. */
  const [lit, setLit] = useState<string | null>(null);
  const [large, setLarge] = useState<Large | null>(null);
  const shown = useContext(FileShown);
  // It lies over whatever is shown.
  useLayoutEffect(() => {
    if (!shown) setLarge(null);
  }, [shown]);

  const jump = useStable((comment: string) => {
    const comments = [...(annotating?.draft.items ?? []), ...(annotating?.sent ?? []).flatMap(({ items }) => items)];
    setLit(comments.find(({ id }) => id === comment)?.item ?? null);
  });
  useEffect(() => {
    if (lit === null) return;
    const timer = setTimeout(() => setLit(null), LIT_MS);
    return () => clearTimeout(timer);
  }, [lit]);
  useEffect(() => {
    if (!shown) return;
    onText({ file: undefined, unplaced: new Set(), jump });
    return () => onText(null);
  }, [shown, jump, onText]);
  useEffect(() => {
    if (!shown) return;
    // The box takes its own Esc.
    escape.current = () => document.activeElement?.closest('.an-editor') != null;
    return () => {
      escape.current = null;
    };
  }, [shown, escape]);

  const pictures = useMemo(() => {
    const { bundle } = coordinatorSource(coordinatorId, artifact);
    return (path: string): Omit<PictureSource, 'alt'> | null => {
      const file = artifact.clearedAt ? undefined : bundle?.tree.files.find((each) => each.path === path);
      return file ? { url: bundle!.url(file), mime: file.mime } : null;
    };
  }, [coordinatorId, artifact]);

  const drawn = (item: PageItem, more: Partial<Pick<ItemProps, 'said' | 'folds' | 'main'>> = {}) => (
    <Item
      key={item.id}
      item={item}
      marks={markLines(item, unmatched)}
      {...more}
      lit={lit === item.id}
      annotating={annotating}
      wide={wide}
      now={now}
      pictures={pictures}
      onLarge={setLarge}
    />
  );
  return (
    <main className={cn('ap-main', page.kind)}>
      <p className="ap-lead">{page.summary}</p>
      {nothingMissing ? <p className="ap-none">{nothingMissing}</p> : null}
      {whole.map((said, at) => (
        <LastSaid key={at} said={said} passage={passageWords(said, page.plan)} quote={said.quote} />
      ))}
      {gone.map(({ id, title, ...said }, at) => (
        <LastSaid key={at} said={said} on={{ id, title }} />
      ))}
      {returned.map(({ item, said }) => drawn(item, { said, main: true }))}
      {groups.map((group) => (
        <Group key={group.at} {...group}>
          {group.items.map((item) =>
            group.at === 'main' || group.at === 'asks'
              ? drawn(item, { main: true })
              : drawn(item, { folds: !PAGE_RESULTS[item.result].opened }),
          )}
        </Group>
      ))}
      {page.plan ? (
        <p className="ap-foot">
          <button type="button" className="whole" onClick={() => openBrought(page.plan!)}>
            查看详细 spec
          </button>
        </p>
      ) : null}
      {checked ? (
        <p className="ap-foot">
          {checkedWords(checked.by)} · 怎么验的，看{' '}
          <button type="button" onClick={() => onChecked(checked)}>
            {checked.worker} 的回复
          </button>
        </p>
      ) : null}
      {large ? (
        <PictureLayer {...large} onAt={(at) => setLarge({ ...large, at })} onClose={() => setLarge(null)} />
      ) : null}
    </main>
  );
}

/** The items that stand together, under the line over them. */
function Group({ at, title, none, children }: PageGroup & { children: ReactNode }) {
  return (
    <div className={`ap-at-${at}`}>
      {title ? <p className="ap-group">{title}</p> : null}
      {children}
      {none ? (
        <p className={`ap-item at-${at}`}>
          <span className="head">
            <Label result="unsure" />
            <span className="t">{none}</span>
          </span>
        </p>
      ) : null}
    </div>
  );
}

/**
 * The user's own words on the version before. `on`: the item they were on, which this version no longer has.
 * `passage`: which file the quote under it is from, as it was then. It leads nowhere: this version may say it anew.
 */
function LastSaid({
  said: { text, images },
  on,
  passage,
  quote,
}: {
  said: OnceSaid;
  on?: { id: string; title: string };
  passage?: string | null;
  quote?: string | null;
}) {
  return (
    <div className="ap-quote">
      <p>
        <span className="who">你上次说：</span>
        {text}
      </p>
      {on ? (
        <p className="gone">
          说的是 {on.id}「{on.title}」。这一版没有写到它。
        </p>
      ) : null}
      {passage ? <p className="gone">{passage}</p> : null}
      {passage && quote ? <Quote sent>{quote}</Quote> : null}
      <PictureRow pictures={images} />
    </div>
  );
}

/** What the user said of the version before, and the pictures that went with it. */
interface OnceSaid {
  text: string;
  images: readonly CoordinatorAttachment[];
}

type Large = { title: string; pictures: LargePicture[]; at: number };

interface ItemProps {
  item: PageItem;
  /** What of it no Worker looked at. */
  marks: string[];
  /** What the user said of it the last time. */
  said?: readonly OnceSaid[];
  /** One line, the rest once it is pressed. */
  folds?: boolean;
  /** Its title is a heading. */
  main?: boolean;
  lit: boolean;
  annotating: Annotating | undefined;
  wide: boolean;
  now: Date;
  pictures: (path: string) => Omit<PictureSource, 'alt'> | null;
  onLarge: (large: Large) => void;
}

function Item({
  item,
  marks,
  said = [],
  folds = false,
  main = false,
  lit,
  annotating,
  wide,
  now,
  pictures,
  onLarge,
}: ItemProps) {
  const { id, title, result, note } = item;
  const { place } = PAGE_RESULTS[result];
  const cue = cueOf(item);
  const [open, setOpen] = useState(!folds);
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!lit) return;
    setOpen(true);
    box.current?.scrollIntoView({ block: 'center' });
  }, [lit]);
  // Scrolled to by its picture's own marks (MarkLayer.tsx).
  const led = useLedTo(id);
  useEffect(() => {
    if (led) setOpen(true);
  }, [led]);
  const head = (
    <>
      <Label result={result} />
      <span className="t">
        <span className="id">{id}</span> <span className="name">{title}</span>
      </span>
    </>
  );
  // A line with nothing under it can be commented on as it stands.
  const bare = folds && !cue;
  const { comments, button } = useComments({ item, annotating, wide, now, bare, closed: !open && !bare });
  return (
    <section
      ref={box}
      data-item={id}
      className={cn('ap-item', `at-${place}`, main && 'main', result === 'needs_user' && 'ask', lit && 'lit')}
    >
      {folds && cue ? (
        <button type="button" className="head" aria-expanded={open} onClick={() => setOpen(!open)}>
          {head}
          <span className="cue">
            {open ? '收起' : cue}
            <ChevronDown aria-hidden />
          </span>
        </button>
      ) : (
        <div className="head">
          {head}
          {bare ? button : null}
        </div>
      )}
      <div className="under">
        {said.map((each, at) => (
          <LastSaid key={at} said={each} />
        ))}
        {open && note ? <p className="note">{note}</p> : null}
        {open && sidesOf(item).length > 0 ? (
          <Show item={item} wide={wide} pictures={pictures} onLarge={onLarge} />
        ) : null}
        {/* Also under a line that is closed: the user may never open it. */}
        {marks.map((text) => (
          <p key={text} className="ap-mark">
            {text}
          </p>
        ))}
        {comments}
        {bare ? null : button}
      </div>
    </section>
  );
}

/** What stands before a title: the item's tag, a tick for what is done, a ring for what would be. */
function Label({ result }: { result: CoordinatorPageResult }) {
  const { name } = PAGE_RESULTS[result];
  if (name) return <span className={`tag ${result}`}>{name}</span>;
  if (result === 'planned') return <span className="todo" role="img" aria-label="会做" />;
  return (
    <span className="tick" role="img" aria-label="做到了">
      ✓
    </span>
  );
}

/** The mark the list led to, if it is on a picture of the item. Another page kept out of sight may have one so called. */
function useLedTo(item: string) {
  const lit = useContext(MarkingNow)?.lit;
  return useContext(FileShown) && lit?.spot.picture?.item === item ? lit : null;
}

/** What stands where a picture was. */
const Cleared = () => <span className="ap-lost">图已清理</span>;
/** A picture that is not there, or not read, takes about this much. */
const NOT_THERE: Size = { width: 300, height: 90 };

type OneSide = ReturnType<typeof sidesOf>[number];

/** The one thing there is to see of an item: a picture, a text, or a pair of them. */
function Show({ item, wide, pictures, onLarge }: Pick<ItemProps, 'item' | 'wide' | 'pictures' | 'onLarge'>) {
  const [sizes, setSizes] = useState<Partial<Record<Side, Size>>>({});
  const sides = sidesOf(item);
  const pair = sides.length > 1;
  /** On a phone, of a pair that does not fit it: the new one until the user turns to the other. */
  const [only, setOnly] = useState<Side>(sides.at(-1)!.side);
  const led = useLedTo(item.id);
  useEffect(() => {
    if (led) setOnly(led.spot.picture!.side);
  }, [led]);
  const source = ({ name, shown }: OneSide): PictureSource | null => {
    const found = 'image' in shown ? pictures(shown.image) : null;
    return found && { ...found, alt: pair ? `${item.title}，${name}` : item.title };
  };
  const measured = (each: OneSide): Shown | null => {
    if ('text' in each.shown) return { kind: 'text', text: each.shown.text };
    const size = source(each) ? sizes[each.side] : NOT_THERE;
    return size ? { kind: 'image', ...size } : null;
  };
  const read = sides.map(measured);
  const [before, now] = read;
  const layout = pair && before && now ? pairLayout(before, now, !wide) : 'column';
  const large = (side: Side) => {
    const held = sides.flatMap((each) => {
      const found = source(each);
      return found ? [{ side: each.side, name: pair ? each.name : null, source: found }] : [];
    });
    onLarge({ title: item.title, pictures: held, at: held.findIndex((each) => each.side === side) });
  };
  const drawn = (each: OneSide, at: number) => {
    const { side, shown } = each;
    if ('text' in shown) return <Exact text={shown.text} />;
    const its = source(each);
    if (!its) return <Cleared />;
    const size = read[at];
    return (
      <PictureButton
        on={{ item: item.id, side }}
        source={its}
        slides={!wide && !!size && slides(size)}
        onSize={(size) => setSizes((held) => ({ ...held, [side]: size }))}
        onFail={() => setSizes((held) => ({ ...held, [side]: NOT_THERE }))}
        onPress={() => large(side)}
      />
    );
  };
  return (
    // Drawn where nobody sees it until the pictures say how they stand: they would move under the reader's eyes.
    <div className={cn('show', layout, read.includes(null) && 'measuring')}>
      {layout === 'switch' ? (
        <Switch
          names={sides.map(({ name }) => name)}
          at={sides.findIndex(({ side }) => side === only)}
          onAt={(at) => setOnly(sides[at]!.side)}
        />
      ) : null}
      {sides.map((each, at) => (
        <figure key={each.side} className={each.side} hidden={layout === 'switch' && each.side !== only}>
          {pair && layout !== 'switch' ? <figcaption>{each.name}</figcaption> : null}
          {drawn(each, at)}
        </figure>
      ))}
    </div>
  );
}

function PictureButton({
  on,
  source,
  slides,
  onSize,
  onFail,
  onPress,
}: {
  on: { item: string; side: Side };
  source: PictureSource;
  slides: boolean;
  onSize: (size: Size) => void;
  onFail: () => void;
  onPress: () => void;
}) {
  const markable = useContext(Markable);
  const [failed, setFailed] = useState(false);
  const picture = (
    <Picture
      {...source}
      onSize={(size) => {
        setFailed(false);
        onSize(size);
      }}
      onFail={() => {
        setFailed(true);
        onFail();
      }}
    />
  );
  // Not read: it has a button of its own.
  if (failed) return picture;
  return (
    <span className={cn('mk-holder', slides && 'slide')}>
      <button type="button" className="pic" aria-label={`看大图：${source.alt}`} onClick={onPress}>
        {picture}
      </button>
      {isPicture(source.mime) ? markable?.over({ picture: on }) : null}
    </span>
  );
}

/** What the product shows, to the letter: every space stays, and a line that is too long goes on further in. */
function Exact({ text }: { text: string }) {
  return (
    <pre>
      {text.split('\n').map((line, at) => (
        <span key={at} style={{ '--in': `${hang(line)}ch` } as CSSProperties}>
          {line}
        </span>
      ))}
    </pre>
  );
}

/** What the user says of an item: `comments`, what is written and what was sent, and `button`, the way to say more. */
function useComments({
  item: { id, title },
  annotating,
  wide,
  now,
  bare,
  closed,
}: Pick<ItemProps, 'item' | 'annotating' | 'wide' | 'now'> & {
  /** The button stands at the end of the item's line. */
  bare: boolean;
  /** What opens is not in sight, and neither is the button. */
  closed: boolean;
}): { comments: ReactNode; button: ReactNode } {
  /** The one written: an ID of the drafts, or a new one. */
  const [writing, setWriting] = useState<string | 'new' | null>(null);
  const unsaved = useRef<CommentBody | null>(null);
  const shown = useContext(FileShown);
  // What was written is saved by then (CoordinatorFileViewer.tsx), and the phone's sheet lies over whatever is shown.
  useLayoutEffect(() => {
    if (shown) return;
    unsaved.current = null;
    setWriting(null);
  }, [shown]);
  if (!annotating) return { comments: null, button: null };
  const { draft, sent, ended } = annotating;
  const drafts = draft.items.filter(({ item }) => item === id);
  const gone = sent.flatMap(({ at, items }) =>
    items.flatMap((said) => (said.item === id ? [{ ...said, at }] : [])),
  );
  const held = drafts.find((each) => each.id === writing);
  const write = (which: string) => {
    unsaved.current = null;
    // iOS opens the keyboard only for a field focused within the tap itself, so the box is there before it ends.
    flushSync(() => setWriting(which));
    const field = onScreen('.an-editor textarea[data-new]');
    field?.focus();
    // At the foot of the page its buttons would stay under the edge.
    if (wide) field?.closest('.an-editor')?.scrollIntoView({ block: 'nearest' });
  };
  const close = () => {
    unsaved.current = null;
    setWriting(null);
  };
  const editor = (
    <AnnotationEditor
      key={writing}
      fresh
      on="item"
      initial={held && bodyOf(held)}
      saveLabel={held ? '保存' : '保存意见'}
      note={wide && !held ? '先存在这台设备上，发出前可以改' : undefined}
      onSave={(body) => {
        if (held) annotating.edit(held.id, body);
        else annotating.addItem(id, body);
        close();
      }}
      onCancel={close}
      unsaved={unsaved}
    />
  );
  const open = writing !== null && (writing === 'new' || held !== undefined);
  const button =
    ended || closed || (wide && open) ? null : (
      <button
        type="button"
        className={bare ? 'cue say' : 'say'}
        aria-label={`对「${title}」提意见`}
        disabled={draft.sending}
        onClick={() => write('new')}
      >
        {bare ? '提意见' : drafts.length + gone.length > 0 ? '再提一条' : '对这一项提意见'}
      </button>
    );
  const comments = (
    <>
      {drafts.length + gone.length > 0 || (wide && open) ? (
        <div className="mine" data-annotation-ui>
          {gone.map((said) => (
            <div key={said.id} className="one sent">
              {isBlank(said.text) ? null : <p>{said.text}</p>}
              <PictureRow pictures={said.images} />
              <span className="when">{sentLabel(said.at, now)}</span>
            </div>
          ))}
          {drafts.map((said) =>
            wide && said.id === writing ? null : (
              <div key={said.id} className="one">
                {isBlank(said.text) ? null : <p>{said.text}</p>}
                <PictureRow pictures={said.pictures} />
                <span className="when">
                  {draft.sending ? '正在发送' : '还没发'}
                  {ended || draft.sending ? null : (
                    <>
                      <button type="button" onClick={() => write(said.id)}>
                        修改
                      </button>
                      <button type="button" onClick={() => annotating.remove(said.id)}>
                        删除
                      </button>
                    </>
                  )}
                </span>
              </div>
            ),
          )}
          {wide && open ? editor : null}
        </div>
      ) : null}
      {wide ? null : (
        <PhoneSheet
          title={held ? '修改意见' : '对这一项提意见'}
          open={open}
          onClose={close}
          typing
          guarded={() => unsaved.current !== null}
        >
          <Quote>{itemName({ id, title })}</Quote>
          {editor}
        </PhoneSheet>
      )}
    </>
  );
  return { comments, button };
}
