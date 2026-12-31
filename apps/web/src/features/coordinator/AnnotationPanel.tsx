import { ImagePlus, X } from 'lucide-react';
import { Fragment, type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { draftPictures } from '@/app/runtime.ts';
import type { DraftPicture } from '@/lib/comment-pictures.ts';
import {
  annotationHold,
  bodyOf,
  byFile,
  type CommentBody,
  commentCount,
  commentHold,
  type DraftAnnotation,
  type DraftItem,
  type DraftMark,
  inTextOrder,
  itemHold,
  saysNothing,
  type SentGroup,
  sentLabel,
  textHold,
} from '@/lib/coordinator-annotations.ts';
import { itemName } from '@/lib/acceptance-page.ts';
import type { CoordinatorAttachment } from '@/lib/api/types.ts';
import { markPlace, type NumberedMark, spotLabel } from '@/lib/coordinator-marks.ts';
import { isBlank } from '@/lib/forms.ts';
import { LargeShot, PictureRow, ShotPicture, usePictureField } from './CommentPictures.tsx';
import { HoverTip } from './HoverTip.tsx';
import { MarkIcon } from './MarkIcon.tsx';
import { PhoneSheet } from './PhoneSheet.tsx';
import { useUnsavedWords } from './unsaved-words.ts';
import type { AnnotatedPassages, Annotating } from './use-annotating.ts';
import type { Marking } from './use-marking.ts';
import './marks.css';

// The comments on a version, 「意见」, and the box an annotation is written in (kb/docs/coordinator/ui/02-work.md
// 「写意见」): the words on the whole file first, then the marks and the annotations not sent, file by file, then what was
// sent. Beside the file on the desktop, in a sheet on the phone (ReviewViewer.tsx puts them there).

/** What the box is for: a passage, a place marked, or an item of an acceptance page, which has no quote before the words. */
const BOXES = {
  passage: { label: '批注', placeholder: '写你对这段的意见，原样发出', hold: textHold },
  item: { label: '对这一项的意见', placeholder: '写你对这一项的意见，原样发出', hold: itemHold },
  mark: { label: '对这一处的意见', placeholder: '这里怎么改，原样发出', hold: itemHold },
};

const NOTHING: CommentBody = { text: '', pictures: [] };
const samePictures = (one: readonly DraftPicture[], other: readonly DraftPicture[]) =>
  one.length === other.length && one.every(({ id }, at) => id === other[at]!.id);

/** Writes one annotation. ⌘↵ saves, Esc cancels (the viewer stays open for it, AnnotatedText.tsx). */
export function AnnotationEditor({
  on = 'passage',
  initial = NOTHING,
  hold,
  autoFocus,
  fresh,
  saveLabel,
  note,
  tools,
  aside,
  touched = false,
  onSave,
  onCancel,
  onDelete,
  unsaved,
}: {
  on?: keyof typeof BOXES;
  initial?: CommentBody;
  /** Why nothing can be saved on this passage. */
  hold?: string;
  autoFocus?: boolean;
  /** On a passage just selected: whoever opens it gives it the focus (AnnotatedText.tsx). */
  fresh?: boolean;
  saveLabel: string;
  /** Said beside the buttons. */
  note?: string;
  /** To draw with, in one line with the buttons: there the way to add a picture is one of them. */
  tools?: ReactNode;
  /** Beside the words, on a phone: the picture of the place they are on. */
  aside?: ReactNode;
  /** Something else than the words was changed, and is kept with them. */
  touched?: boolean;
  onSave: (body: CommentBody) => void;
  onCancel: () => void;
  onDelete?: () => void;
  /**
   * Keeps what is written and not saved for whoever opened it, and starts from what it holds. Without it the box keeps it
   * by itself: put away, it saves.
   */
  unsaved?: RefObject<CommentBody | null>;
}) {
  const [body, setBody] = useState(() => unsaved?.current ?? initial);
  /** As it is now: a picture is there some time after it was put in. */
  const latest = useRef(body);
  const change = (part: Partial<CommentBody>) => {
    latest.current = { ...latest.current, ...part };
    setBody(latest.current);
  };
  /** The pictures put in here, which nothing else knows of yet. */
  const added = useRef(new Set<string>());
  const put = (next: (pictures: readonly DraftPicture[]) => readonly DraftPicture[]) => {
    const now = next(latest.current.pictures);
    for (const { id } of now) if (!initial.pictures.some((had) => had.id === id)) added.current.add(id);
    change({ pictures: now });
  };
  const pictures = usePictureField(body.pictures, put, { button: !tools });
  const field = useRef<HTMLTextAreaElement>(null);
  // On words already there, to go on writing after them.
  useEffect(() => field.current?.setSelectionRange(field.current.value.length, field.current.value.length), []);
  const box = BOXES[on];
  const held = hold ?? box.hold(body.text);
  const changed = touched || body.text !== initial.text || !samePictures(body.pictures, initial.pictures);
  const ready = !held && !saysNothing(body) && !pictures.reading;
  /** Saved or cancelled: on a phone it is still there while its sheet slides away. */
  const over = useRef(false);
  const finish = (kept: CommentBody, then: () => void) => {
    over.current = true;
    const gone = [...added.current].filter((id) => !kept.pictures.some((picture) => picture.id === id));
    if (gone.length > 0) void draftPictures.drop(gone);
    then();
  };
  const save = () => finish(body, () => onSave(body));
  const cancel = () => finish(initial, onCancel);
  const keep = useUnsavedWords((leaving = false) => {
    if (over.current) return true;
    if (!leaving && pictures.reading) return false;
    if (!changed || saysNothing(body)) return true;
    if (!leaving && !ready) return false;
    save();
    return true;
  });
  useLayoutEffect(() => {
    if (unsaved) unsaved.current = changed || pictures.reading ? body : null;
  }, [unsaved, changed, pictures.reading, body]);
  useLayoutEffect(() => (unsaved ? undefined : () => void keep(true)), [unsaved, keep]);
  const words = (
    <textarea
      ref={field}
      aria-label={box.label}
      placeholder={box.placeholder}
      value={body.text}
      autoFocus={autoFocus}
      data-new={fresh || undefined}
      onChange={(event) => change({ text: event.target.value })}
    />
  );
  return (
    <div
      className={`an-editor${pictures.over ? ' over' : ''}${aside ? ' beside' : ''}`}
      {...pictures.box}
      onKeyDown={(event) => {
        // Not those of the picture large over it, which React hands on to here.
        if (event.nativeEvent.isComposing || !event.currentTarget.contains(event.target as Node)) return;
        if (event.key === 'Escape') cancel();
        if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return;
        event.preventDefault();
        if (ready) save();
      }}
    >
      {aside ? (
        <>
          <div className="mk-beside">
            {aside}
            {words}
          </div>
          <p className="mk-tip">点图能放大，在上面画</p>
        </>
      ) : (
        words
      )}
      {pictures.strip}
      {held ? (
        <p className="an-hold" role="status">
          {held}
        </p>
      ) : null}
      <div className="an-bar">
        {onDelete ? (
          <button type="button" className="an-b danger" onClick={() => finish(initial, onDelete)}>
            删除
          </button>
        ) : null}
        {note ? <span className="an-note">{note}</span> : null}
        {tools ? (
          <span className="mk-tools">
            <HoverTip tip="加图片，也能直接粘贴">
              <button type="button" aria-label="加图片" onClick={pictures.choose}>
                <ImagePlus aria-hidden />
              </button>
            </HoverTip>
            {tools}
          </span>
        ) : null}
        <span className="an-grow" />
        <button type="button" className="an-b" onClick={cancel}>
          取消
        </button>
        <button type="button" className="an-b solid" disabled={!ready} onClick={save}>
          {saveLabel}
        </button>
      </div>
    </div>
  );
}

export function Quote({ sent, children }: { sent?: boolean; children: string }) {
  return <blockquote className={`an-quote${sent ? ' sent' : ''}`}>{children}</blockquote>;
}

interface CommentsProps {
  annotating: Annotating;
  marking: Marking | null;
  now: Date;
  /** The text of the version shown; null while it is not drawn, or has no passages. */
  text: AnnotatedPassages | null;
  /** To what a comment is on: an item of the page, a passage of the file shown or of another of the version. */
  goTo: (id: string, file: string | undefined) => void;
  /** ⌘↵ in the words on the whole file: with the one file it sends, else the comments are put away. */
  onDone: () => void;
  /** The message its LGTM went with, when that is what the user did last. */
  approvedBy: number | null;
}

/** What a comment is on: an item of the page, or a passage of a file. */
interface Point {
  id: string;
  /** The title of the item, or the passage. */
  quote: string;
  text: string;
  file?: string;
  item?: string;
  /** Of what was sent. */
  images?: readonly CoordinatorAttachment[];
}

/** One not sent, as it is kept. */
type Draft = Point & { held: DraftItem | DraftAnnotation };

/** What is written and not sent on the items of the page, or on one file. */
interface Part {
  on: 'item' | 'passage';
  file?: string;
  drafts: Draft[];
}

/** Those with something written, and that of what is shown, which says how to write. */
function draftParts({ draft, items, file, passages, ended }: Annotating, titled: (item: string) => string): Part[] {
  const written = byFile(inTextOrder(draft.annotations));
  const here = passages && !written.some((each) => each.file === file) ? [{ file, annotations: [] }] : [];
  const files = [...written, ...here].toSorted((a, b) => ((a.file ?? '') < (b.file ?? '') ? -1 : 1));
  const parts: Part[] = [
    ...(items
      ? [{ on: 'item' as const, drafts: draft.items.map((held) => ({ ...held, quote: titled(held.item), held })) }]
      : []),
    ...files.map(({ file, annotations }) => ({
      on: 'passage' as const,
      file,
      drafts: annotations.map((held) => ({ ...held, held })),
    })),
  ];
  return parts.filter((part) => part.drafts.length > 0 || (!ended && part.file === file));
}

/** The words on the whole file, the marks and the annotations not sent, then what was sent, by message. */
function Comments({
  annotating,
  marking,
  now,
  text,
  goTo,
  onDone,
  approvedBy,
  phone,
  onLook = () => {},
}: CommentsProps & {
  phone: boolean;
  /** The file is to be seen: what is over it goes. */
  onLook?: () => void;
}) {
  const { draft, sent, sentError, ended, focus, kept, file: shown, items } = annotating;
  const titled = (item: string) => {
    const its = items?.find(({ id }) => id === item);
    return its ? itemName(its) : item;
  };
  const parts = draftParts(annotating, titled);
  const marks = marking?.marks ?? [];
  const marked = marks.filter(({ sent }) => !sent);
  const first = marked.length > 0 ? null : parts.find(({ drafts }) => drafts.length > 0);
  const where = kept ? `没发，存在${phone ? '这台手机' : '这台设备'}的浏览器里` : '浏览器没存下来，关掉页面就没了';
  const [editing, setEditing] = useState<string | null>(null);
  const wanted = useRef<HTMLElement>(null);
  const entry = focus?.entry;
  // Read after the list is there: gone to once it is.
  const there = sent.some((group) => group.entry === entry);
  useEffect(() => {
    if (there) wanted.current?.scrollIntoView({ block: 'start' });
  }, [there, entry]);
  const point = ({ id, quote, file, item }: Point) => (
    <button
      type="button"
      className="an-q"
      // Whether another file still says it is known once it is open.
      disabled={file === shown && (!text || text.unplaced.has(id))}
      aria-label={`${item ? '到页上这一项' : file ? `到 ${file} 里这一处` : '到正文里这一处'}：${quote}`}
      onClick={() => goTo(id, file)}
    >
      {quote}
    </button>
  );
  const nothing = commentCount(draft) === 0 && sent.length === 0 && !sentError;
  const mark = (of: NumberedMark) => marking && <MarkedPlace mark={of} marking={marking} items={items} onLook={onLook} />;
  return (
    <>
      {ended ? (
        <Ended nothing={nothing} said={{ text: draft.words, pictures: draft.wordPictures }} />
      ) : (
        <Overall annotating={annotating} onDone={onDone} />
      )}
      {marking && (marking.what || marked.length > 0) ? (
        <section className="an-group" aria-label="没发的标注">
          <h4>
            标注 {marked.length > 0 ? <span className="n">{marked.length}</span> : null}
            {marked.length > 0 ? <span className="sub">{where}</span> : null}
          </h4>
          {marked.length === 0 && !phone ? (
            <p className="none">点「标注」，再点{marking.what === 'page' ? '页面' : '图'}上的一处，或拖一个框。</p>
          ) : null}
          <ol>
            {marked.map((each) => {
              const held = draft.marks.find(({ id }) => id === each.id)!;
              return (
                <li key={each.id} data-annotation={each.id}>
                  <span className="num">{each.n}</span>
                  {mark(each)}
                  {editing === each.id ? (
                    <AnnotationEditor
                      on="mark"
                      autoFocus
                      initial={bodyOf(held)}
                      saveLabel="保存"
                      onSave={(said) => {
                        annotating.edit(each.id, said);
                        setEditing(null);
                      }}
                      onCancel={() => setEditing(null)}
                    />
                  ) : (
                    <>
                      <Words {...held} />
                      <Hold of={held} />
                      <Ops
                        name={`第 ${each.n} 条标注`}
                        ended={ended}
                        disabled={draft.sending}
                        onEdit={() => {
                          marking.close();
                          setEditing(each.id);
                        }}
                        onRemove={() => {
                          if (marking.open?.id === each.id) marking.close();
                          annotating.remove(each.id);
                        }}
                      />
                    </>
                  )}
                </li>
              );
            })}
          </ol>
          {phone && marking.what ? (
            <button
              type="button"
              className="mk-to"
              disabled={draft.sending}
              onClick={() => {
                onLook();
                marking.aim(true);
              }}
            >
              <MarkIcon />在{marking.what === 'page' ? '页面' : '图'}上标注
            </button>
          ) : null}
        </section>
      ) : null}
      {parts.map((part) => {
        const { on, file, drafts } = part;
        const kind = on === 'item' ? '意见' : '批注';
        const nth = (at: number) => `${file ? `${file} 的` : ''}第 ${at + 1} 条${kind}`;
        return (
          <section key={`${on} ${file ?? ''}`} className="an-group" aria-label={`没发的${kind}${file ? `：${file}` : ''}`}>
            <h4>
              {on === 'item' ? '对某一项的意见' : '批注'}{' '}
              {drafts.length > 0 ? <span className="n">{drafts.length}</span> : null}
              {part === first ? <span className="sub">{where}</span> : null}
            </h4>
            {file ? <p className="file">{file}</p> : null}
            {drafts.length > 0 ? null : (
              <p className="none">
                {on === 'item'
                  ? '每一项下面都能提意见。没有内容可展开的，「提意见」在那一行的末尾。'
                  : phone
                    ? '长按选中正文里的一段文字，点「批注」，就能给那一段写。'
                    : '选中正文里的一段文字，就能给那一段写批注。'}
              </p>
            )}
            <ol>
              {drafts.map(({ held, ...of }, at) => (
                <li key={held.id} data-annotation={held.id}>
                  <span className="num">{at + 1}</span>
                  {point(of)}
                  {editing === held.id ? (
                    <AnnotationEditor
                      on={on}
                      autoFocus
                      initial={bodyOf(held)}
                      saveLabel="保存"
                      onSave={(said) => {
                        annotating.edit(held.id, said);
                        setEditing(null);
                      }}
                      onCancel={() => setEditing(null)}
                    />
                  ) : (
                    <>
                      <Words {...held} />
                      <Hold of={held} />
                      <Ops
                        name={nth(at)}
                        ended={ended}
                        disabled={draft.sending}
                        onEdit={() => setEditing(held.id)}
                        onRemove={() => annotating.remove(held.id)}
                      />
                    </>
                  )}
                </li>
              ))}
            </ol>
          </section>
        );
      })}
      {sent.map((group) => (
        <section
          key={group.entry}
          ref={group.entry === entry ? wanted : undefined}
          className={`an-group sent${group.entry === entry ? ' wanted' : ''}`}
          aria-label="已发的意见"
        >
          <h4>
            已发的{' '}
            <span className="n">
              {group.whole.length + group.items.length + group.marks.length + group.annotations.length}
            </span>
          </h4>
          <p className="when">
            {sentLabel(group.at, now)}
            {group.entry === approvedBy ? '，连同 LGTM' : ''}
            {annotating.onThread ? (
              <button type="button" onClick={() => annotating.onThread!(group.entry)}>
                在 Thread 里看
              </button>
            ) : null}
          </p>
          <Said group={group} titled={titled} point={point} />
          {group.marks.length > 0 ? (
            <>
              {/* By the numbers they have on the file. */}
              <p className="file">标注</p>
              <ol>
                {marks.flatMap((each) =>
                  each.entry === group.entry ? (
                    <li key={each.id} data-annotation={each.id}>
                      <span className="num">{each.n}</span>
                      {mark(each)}
                      <Words text={each.text} pictures={group.marks.find(({ id }) => id === each.id)?.images} />
                    </li>
                  ) : (
                    []
                  ),
                )}
              </ol>
            </>
          ) : null}
        </section>
      ))}
      {sentError ? (
        <p className="an-lost" role="status">
          已发的意见没读出来：{sentError}
          <button type="button" onClick={annotating.onReadSent}>
            再读一次
          </button>
        </p>
      ) : null}
    </>
  );
}

/** What was marked, and the picture taken of it, which leads there; to itself where the page does not have the place now. */
function MarkedPlace({
  mark,
  marking,
  items,
  onLook,
}: {
  mark: NumberedMark;
  marking: Marking;
  items: Annotating['items'];
  onLook: () => void;
}) {
  const [large, setLarge] = useState(false);
  const { spot, shot, partial } = mark;
  const item = items?.find(({ id }) => id === spot.picture?.item);
  const label = spotLabel(spot, item);
  const taking = marking.taking.has(mark.id);
  const there = marking.there(mark);
  const go = () => {
    if (!there) return setLarge(true);
    onLook();
    marking.show(mark);
  };

  return (
    <>
      <p className="mk-where">{markPlace(spot, item)}</p>
      {shot && !taking ? (
        <button
          type="button"
          className="mk-shot"
          aria-label={there ? `到第 ${mark.n} 条标注的地方` : `看第 ${mark.n} 条标注的大图`}
          onClick={go}
        >
          <ShotPicture picture={shot} />
        </button>
      ) : (
        <p className="mk-note" role="status">
          {taking ? '正在截图' : '没截成图'}
          {!taking && there ? (
            <button type="button" className="mk-go" onClick={go}>
              到这一处
            </button>
          ) : null}
        </p>
      )}
      {partial && shot && !taking ? <p className="mk-note">截图里可能缺了东西，点「修改」可以贴一张系统截图</p> : null}
      {large && shot ? (
        <LargeShot picture={shot} title={`${label}，页面现在不在这个画面`} onClose={() => setLarge(false)} />
      ) : null}
    </>
  );
}

/** Changes one not sent, or takes it off. */
function Ops({
  name,
  ended,
  disabled,
  onEdit,
  onRemove,
}: {
  name: string;
  ended: boolean;
  disabled: boolean;
  onEdit: () => void;
  onRemove: () => void;
}) {
  return (
    <div className="ops">
      {ended ? null : (
        <button type="button" aria-label={`修改${name}`} disabled={disabled} onClick={onEdit}>
          修改
        </button>
      )}
      <button type="button" aria-label={`删除${name}`} disabled={disabled} onClick={onRemove}>
        删除
      </button>
    </div>
  );
}

/** What a comment says, to be read. */
export function Words({
  text,
  pictures,
}: {
  text: string;
  pictures?: readonly (DraftPicture | CoordinatorAttachment)[];
}) {
  return (
    <>
      {isBlank(text) ? null : <p className="said">{text}</p>}
      <PictureRow pictures={pictures} />
    </>
  );
}

/** Kept as the viewer was left with it half written, it may be one that cannot be sent. */
function Hold({ of }: { of: DraftItem | DraftAnnotation | DraftMark }) {
  const hold = commentHold(of);
  return hold ? <p className="an-hold">{hold}</p> : null;
}

/** What one message said: of the whole version, its items and the main file, then file by file, numbered through. */
function Said({
  group: { whole, items, annotations },
  titled,
  point,
}: {
  group: SentGroup;
  /** An item by its number and title. */
  titled: (item: string) => string;
  point: (of: Point) => ReactNode;
}) {
  const [main, along] = [annotations.filter(({ file }) => !file), annotations.filter(({ file }) => file)];
  const points: Point[] = [...items.map((said) => ({ ...said, quote: titled(said.item) })), ...main];
  const files = byFile(along);
  const listed = (these: readonly Point[], before: number) =>
    these.map((said, at) => (
      <li key={said.id} data-annotation={said.id}>
        <span className="num">{before + at + 1}</span>
        {point(said)}
        <Words text={said.text} pictures={said.images} />
      </li>
    ));
  return (
    <>
      <ol>
        {whole.map(({ id, text, images }, at) => (
          <li key={id}>
            <span className="num">{at + 1}</span>
            <span className="whole">整体意见</span>
            <Words text={text} pictures={images} />
          </li>
        ))}
        {listed(points, whole.length)}
      </ol>
      {files.map(({ file, annotations: its }, nth) => (
        <Fragment key={file}>
          <p className="file">{file}</p>
          <ol>
            {listed(
              its,
              files.slice(0, nth).reduce((sum, each) => sum + each.annotations.length, whole.length + points.length),
            )}
          </ol>
        </Fragment>
      ))}
    </>
  );
}

/** What is said of the whole file. `data-overall`: 写意见 gives it the focus within the press (ReviewViewer.tsx). */
function Overall({ annotating, onDone }: { annotating: Annotating; onDone: () => void }) {
  const { draft, kept, items } = annotating;
  const hold = annotationHold(draft.words);
  const lost = !kept && !saysNothing({ text: draft.words, pictures: draft.wordPictures });
  const pictures = usePictureField(draft.wordPictures, annotating.writePictures, { disabled: draft.sending });
  return (
    <section
      className={`an-group whole-file${pictures.over ? ' over' : ''}`}
      aria-label="整体意见"
      {...pictures.box}
    >
      <h4>
        整体意见<span className="sub">可不填，原样发给 Coordinator</span>
      </h4>
      <textarea
        aria-label="整体意见"
        placeholder={items ? '对整页的意见' : '对整份文件的意见'}
        data-overall
        value={draft.words}
        disabled={draft.sending}
        onChange={(event) => annotating.write(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return;
          event.preventDefault();
          onDone();
        }}
      />
      {pictures.strip}
      {hold || lost ? (
        <p className="an-hold" role="status">
          {hold ?? '浏览器没存下来，关掉页面就没了'}
        </p>
      ) : null}
    </section>
  );
}

function Ended({ nothing, said }: { nothing: boolean; said: CommentBody }) {
  if (nothing) return <p className="an-empty">这一版没有意见</p>;
  return saysNothing(said) ? null : (
    <section className="an-group whole-file" aria-label="整体意见">
      <h4>
        整体意见<span className="sub">没发</span>
      </h4>
      <Words {...said} />
    </section>
  );
}

/** Beside the file, on the desktop. */
export function CommentPanel(props: CommentsProps) {
  const { annotating } = props;
  return (
    <aside className="an an-side" aria-label="意见" data-annotation-ui>
      <div className="an-head">
        意见 <span className="sub">{annotating.artifact}</span>
        <HoverTip tip="收起">
          <button type="button" aria-label="收起意见" onClick={() => annotating.setPanel(false)}>
            <X size={15} aria-hidden />
          </button>
        </HoverTip>
      </div>
      <Comments {...props} phone={false} />
    </aside>
  );
}

/** Over the file, on the phone. `typing`: opened to write. Sending is the bar's under the file (ReviewSend.tsx). */
export function CommentSheet({
  open,
  typing,
  onClose,
  ...props
}: CommentsProps & { open: boolean; typing: boolean; onClose: () => void }) {
  const { annotating } = props;
  const goTo = (id: string, file: string | undefined) => {
    onClose();
    props.goTo(id, file);
  };
  return (
    <PhoneSheet
      title="意见"
      sub={annotating.artifact}
      open={open}
      onClose={onClose}
      typing={typing}
      foot={
        annotating.ended ? undefined : (
          <button type="button" className="rv-b solid" onClick={onClose}>
            好了
          </button>
        )
      }
    >
      <Comments {...props} goTo={goTo} phone onLook={onClose} />
    </PhoneSheet>
  );
}
