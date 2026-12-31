import { Fragment, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover.tsx';
import { pageAsk } from '@/lib/acceptance-page.ts';
import type { CoordinatorArtifact } from '@/lib/api/types.ts';
import { type AnnotationDraft, annotationHold, commentCount, didWords } from '@/lib/coordinator-annotations.ts';
import { artifactId } from '@/lib/coordinator-artifacts.ts';
import { type KindLine, type KindTies, kindTies, pileMark, shelveWords } from '@/lib/coordinator-reviews.ts';
import { REPORT_KINDS } from '@/lib/report-kinds.ts';
import { KindIcon } from './Artifacts.tsx';
import { HoverTip } from './HoverTip.tsx';
import { KindMark } from './KindMark.tsx';
import { PhoneSheet } from './PhoneSheet.tsx';
import { ReviewIcon } from './ReviewIcon.tsx';
import type { Annotating } from './use-annotating.ts';
import type { Reviewing, ReviewTab } from './use-reviewing.ts';
import './review.css';

// What the viewer has around an Artifact so that it can be reviewed (kb/docs/coordinator/ui/02-work.md「审阅一个文件」),
// under its head (ViewerHead.tsx): the files opened together, a tab each; what the one shown is and what to check in it, and the
// three things the user can do with it. Each is only noted: sending it all is ReviewSend.tsx's. The rules and the words
// are lib/coordinator-reviews.ts's.

/** What was done with a version and is not sent, in its colour; nothing for one nothing was done with. */
export function Did({ draft }: { draft: AnnotationDraft }) {
  const mark = pileMark(draft, null);
  return mark ? <span className={`rv-did ${mark.state}`}>{didWords(draft)}</span> : null;
}

/** What a file is, before its number. The icons of the formats are the page's: it lends the viewer its rules for them. */
export function FileIcon({ of, waits }: { of: CoordinatorArtifact; waits?: boolean }) {
  return (
    <span className="crd rv-file">
      <KindIcon of={of} waits={waits} />
    </span>
  );
}

/**
 * What the file is, amber while it waits; its title; at the end the mark of what the user did with it, whose place is
 * kept while there is none. That in words is the tip.
 */
function Tab({
  tab: { artifact, review, reviewedKind, draft, words, waits, shown },
  wide,
  onPress,
}: {
  tab: ReviewTab;
  wide: boolean;
  onPress: () => void;
}) {
  const mark = pileMark(draft, review, reviewedKind);
  const done = mark?.unsent ? mark.state : null;
  // The mark moves only as something is done, not as the tabs are first drawn.
  const [first] = useState(done);
  const whole = [
    artifact.kind && REPORT_KINDS[artifact.kind].name,
    `${artifactId(artifact)} ${artifact.title}`,
    done ? didWords(draft) : words,
  ]
    .filter(Boolean)
    .join('，');
  return (
    <HoverTip tip={whole} named>
      <button
        type="button"
        className={`rv-tab${done && done !== first ? ' stamped' : ''}`}
        aria-current={shown || undefined}
        aria-label={whole}
        onClick={onPress}
      >
        <FileIcon of={artifact} waits={waits && !done} />
        <span className="num">{artifactId(artifact)}</span>
        {wide ? <span className="tt">{artifact.title}</span> : null}
        <span className="mark">
          {mark && mark.state !== 'waiting' ? (
            <ReviewIcon key={done} state={mark.state} unsent={mark.unsent} named />
          ) : null}
        </span>
      </button>
    </HoverTip>
  );
}

/** One tab a file. */
export function ReviewTabs({ reviewing: { tabs, asked, go }, wide }: { reviewing: Reviewing; wide: boolean }) {
  const tray = useRef<HTMLElement>(null);
  const at = tabs?.findIndex(({ shown }) => shown);
  // Where there are more than one sees, that end of the row fades.
  const fade = () => {
    const row = tray.current;
    if (!row) return;
    const left = row.scrollWidth - row.clientWidth - row.scrollLeft;
    row.style.setProperty('--before', row.scrollLeft > 1 ? '44px' : '0px');
    row.style.setProperty('--after', left > 1 ? '44px' : '0px');
  };
  useLayoutEffect(fade);
  // The one shown is in sight, and a piece of what is on either side of it, also when the row gets another width.
  const none = !tabs;
  useEffect(() => {
    const row = tray.current;
    if (!row) return;
    const inSight = () => {
      row.children[at ?? -1]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      fade();
    };
    inSight();
    const width = new ResizeObserver(inSight);
    width.observe(row);
    return () => width.disconnect();
  }, [at, none]);
  if (!tabs) return null;
  return (
    <div className="rv-strip">
      <nav ref={tray} className="rv-tabs" aria-label={asked ? '这次请你看的文件' : '一起打开的文件'} onScroll={fade}>
        {tabs.map((tab, at) => (
          <Tab key={tab.artifact.n} tab={tab} wide={wide} onPress={() => go(at)} />
        ))}
      </nav>
    </div>
  );
}

/** What became of the last sending: why it did not go, or what is left, which keeps the viewer open. */
export function ReviewTell({ reviewing: { failure, flash } }: { reviewing: Reviewing }) {
  if (failure)
    return (
      <p className="rv-tell bad" role="alert">
        {failure}
      </p>
    );
  if (!flash) return null;
  return (
    <div className="rv-tell" role="status">
      <ReviewIcon state="lgtm" named />
      <span>{flash}</span>
    </div>
  );
}

/** The dots between, spaced alike whatever stands beside them. */
const dotted = (words: string) =>
  words.split(' · ').map((part, at) => (
    <Fragment key={at}>
      {at > 0 ? <span className="dot"> · </span> : null}
      {part}
    </Fragment>
  ));

/** What to check in it, as the page says itself or the Worker, and the ground that goes with it. */
function askOf(
  artifact: CoordinatorArtifact,
  { review, standing }: Pick<Reviewing, 'review' | 'standing'>,
  list: readonly CoordinatorArtifact[],
) {
  const page = artifact.page ? pageAsk(artifact, review, list) : null;
  const ask = page ?? { label: '要你看', words: artifact.forUser ?? '' };
  // A page knows whether something in it waits for the user: asked to LGTM one with nothing for them, it stays grey.
  const on = page ? page.on : standing.tone === 'asks';
  return {
    ask: ask.words || page?.label ? ask : null,
    dots: page !== null,
    look: standing.tone === 'old' ? ' old' : on ? ' on' : '',
  };
}

/**
 * What the file is and whether what it says is done, read before all else: first in the third row, always as wide, so
 * that what stands after it starts at one place for a plan and a result.
 */
function KindCell({
  artifact: { kind },
  line,
  annotating,
}: {
  artifact: CoordinatorArtifact;
  line: KindLine | null;
  annotating: Annotating | undefined;
}) {
  if (!kind || !line) return null;
  const { words, entry } = line;
  const go = annotating?.onThread;
  return (
    <div className="rk">
      <KindMark kind={kind} named />
      <span>
        <b>{REPORT_KINDS[kind].name}</b>
        {entry !== null && go ? (
          <button type="button" className="is go" aria-label={`${words}，在 Thread 里看`} onClick={() => go(entry)}>
            {words}
          </button>
        ) : (
          <span className="is">{words}</span>
        )}
      </span>
    </div>
  );
}

/** On a phone that is a row of its own, which stands still over what scrolls, on the ground of what is asked under it. */
export function KindBar({
  artifact,
  reviewing,
  annotating,
  list,
}: {
  artifact: CoordinatorArtifact;
  reviewing: Reviewing;
  annotating: Annotating | undefined;
  list: readonly CoordinatorArtifact[];
}) {
  if (!reviewing.kind) return null;
  return (
    <div className={`rkbar${askOf(artifact, reviewing, list).look}`}>
      <KindCell artifact={artifact} line={reviewing.kind} annotating={annotating} />
    </div>
  );
}

/** 「照你批准的方案 A4-3 做的」, 「做完的结果 A5-1」: each number opens that file. */
function Ties({ ties, onArtifact }: { ties: KindTies; onArtifact: ((id: string) => void) | undefined }) {
  return (
    <>
      {ties.before}
      {ties.ids.map((id, at) => (
        <Fragment key={id}>
          {at > 0 ? '、' : null}
          {onArtifact ? (
            <button type="button" className="go num" aria-label={`打开 ${id}`} onClick={() => onArtifact(id)}>
              {id}
            </button>
          ) : (
            id
          )}
        </Fragment>
      ))}
      {ties.after}
    </>
  );
}

/**
 * What to check, in the Worker's words and the Coordinator's, under where the file stands; blue only while it waits. Of
 * an acceptance page how many of its items are for the user and which, which it says itself. What the file is stands
 * before it, but on a phone (KindBar). `children`: the three buttons, beside it on the desktop.
 */
export function ReviewAsk({
  artifact,
  reviewing,
  annotating,
  list,
  wide,
  onVersion,
  onArtifact,
  onComments,
  children,
}: {
  artifact: CoordinatorArtifact;
  reviewing: Reviewing;
  annotating: Annotating | undefined;
  list: readonly CoordinatorArtifact[];
  wide: boolean;
  onVersion: (id: string) => void;
  onArtifact: ((id: string) => void) | undefined;
  /** Opens the comments to read them, where nothing can be written any more. */
  onComments: () => void;
  children?: ReactNode;
}) {
  const { review, standing, kind } = reviewing;
  const { tone, words, state, entry, to } = standing;
  const { ask, dots, look } = askOf(artifact, reviewing, list);
  const note = tone === 'asks' ? (review?.request?.note ?? null) : null;
  const written = annotating?.ended === true && (commentCount(annotating.draft) > 0 || annotating.sent.length > 0);
  const nothing = !ask && !note;
  const stands = !!words || written || (nothing && tone === 'asks');
  const held = kindTies(artifact);
  const ties = held && <Ties ties={held} onArtifact={onArtifact} />;
  // Never a line more for it: the row is as high for every file.
  const along = [stands, ask, note].filter(Boolean).length > 1;
  const cell = wide ? <KindCell artifact={artifact} line={kind} annotating={annotating} /> : null;
  if (nothing && !stands && !ties && !children && !(wide && kind)) return null;
  return (
    <section className={`rv-ask${look}`} aria-label="要你看什么">
      {cell}
      <div className="words">
        {stands ? (
          <p className="st" role="status">
            {state ? <ReviewIcon state={state} named /> : null}
            {words || !written ? (
              <span>{words ?? (artifact.kind ? REPORT_KINDS[artifact.kind].file : '等你审阅')}</span>
            ) : null}
            {entry !== null && annotating?.onThread ? (
              <button type="button" className="go" onClick={() => annotating.onThread!(entry)}>
                在 Thread 里看
              </button>
            ) : null}
            {to ? (
              <button type="button" className="go" onClick={() => onVersion(to.artifact)}>
                {to.words}
              </button>
            ) : null}
            {written ? (
              <button type="button" className="go" onClick={onComments}>
                看意见
              </button>
            ) : null}
            {along && ties ? <span className="with">{ties}</span> : null}
          </p>
        ) : null}
        {nothing ? null : (
          <dl>
            {ask ? (
              <div className={ask.label ? undefined : 'alone'}>
                {ask.label ? <dt>{ask.label}</dt> : null}
                {ask.words || (along && !stands && ties) ? (
                  <dd>
                    {dots ? dotted(ask.words) : ask.words}
                    {along && !stands && ties ? <span className="with">{ties}</span> : null}
                  </dd>
                ) : null}
              </div>
            ) : null}
            {note ? (
              <div className="note">
                <dt>Coordinator</dt>
                <dd>{note}</dd>
              </div>
            ) : null}
          </dl>
        )}
        {ties && !along ? <p className="with">{ties}</p> : null}
      </div>
      {children}
    </section>
  );
}

/** One press a button: a key held down is not more of them. */
const once = (event: { repeat: boolean; preventDefault: () => void }) => event.repeat && event.preventDefault();

/**
 * What can be done with the version shown: shelve it, write on it, LGTM. What is pressed in is noted and not sent. One
 * control, whose parts keep their widths, so that LGTM is at the same place for every file.
 */
export function ReviewActs({
  artifact,
  annotating,
  reviewing,
  held,
  wide,
  writing,
  onWrite,
}: {
  artifact: CoordinatorArtifact;
  annotating: Annotating;
  reviewing: Reviewing;
  /** The Task that waits for the file. */
  held: string | null;
  wide: boolean;
  /** The comments are open. */
  writing: boolean;
  /** Opens them, or puts them away. */
  onWrite: () => void;
}) {
  const { actions, draft, sending, lgtm } = reviewing;
  const id = artifactId(artifact);
  /** The version its box is open for: with another file it is not. */
  const [shelving, setShelving] = useState<string | null>(null);
  const count = commentCount(draft);
  const shelved = draft.verdict === 'shelved';
  const box = (
    <ShelveBox
      key={id}
      draft={draft}
      what={shelveWords({ held, here: count })}
      onShelve={(why) => {
        reviewing.shelve(why);
        setShelving(null);
      }}
      onUndo={() => {
        reviewing.undo();
        setShelving(null);
      }}
      onCancel={() => setShelving(null)}
    />
  );
  const face = (
    <>
      <ReviewIcon state="shelved" unsent={shelved} named />
      搁置
    </>
  );
  const title = `先不看 ${id}`;
  return (
    <div className="rv-dec" role="group" aria-label={`${id} 怎么处理`}>
      {!actions.shelve ? null : wide ? (
        <Popover open={shelving === id} onOpenChange={(open) => setShelving(open ? id : null)}>
          <PopoverTrigger className="d shelve" aria-pressed={shelved} disabled={sending}>
            {face}
          </PopoverTrigger>
          <PopoverContent
            align="end"
            sideOffset={8}
            collisionPadding={16}
            aria-label={title}
            className="an rv-pop rv-shelf"
          >
            <p className="title">{title}</p>
            {box}
          </PopoverContent>
        </Popover>
      ) : (
        <>
          <button
            type="button"
            className="d shelve"
            aria-pressed={shelved}
            disabled={sending}
            onClick={() => setShelving(id)}
          >
            {face}
          </button>
          <PhoneSheet title={title} open={shelving === id} onClose={() => setShelving(null)}>
            {box}
          </PhoneSheet>
        </>
      )}
      <HoverTip tip={wide && annotating.passages ? '选中正文里的文字就能写批注' : ''}>
        <button
          type="button"
          className="d write"
          aria-pressed={count > 0}
          aria-expanded={writing}
          disabled={sending}
          onClick={onWrite}
        >
          <ReviewIcon state="comments" unsent={count > 0} named />
          {count > 0 ? `${count} 条意见` : '写意见'}
        </button>
      </HoverTip>
      {actions.lgtm ? (
        <HoverTip
          tip={
            draft.verdict === 'lgtm'
              ? '再点一次撤掉'
              : `${artifact.kind === 'plan' ? REPORT_KINDS.plan.lgtm : '认可这一版'}，点 Send 才发出去`
          }
          align="end"
        >
          <button
            type="button"
            className="d lgtm"
            aria-pressed={draft.verdict === 'lgtm'}
            disabled={sending}
            onKeyDown={once}
            onClick={lgtm}
          >
            <ReviewIcon state="lgtm" unsent={draft.verdict === 'lgtm'} named />
            LGTM
          </button>
        </HoverTip>
      ) : null}
    </div>
  );
}

/** Before it is shelved: what that means, and a word to go along. */
function ShelveBox({
  draft,
  what,
  onShelve,
  onUndo,
  onCancel,
}: {
  draft: AnnotationDraft;
  what: string;
  onShelve: (why: string) => void;
  onUndo: () => void;
  onCancel: () => void;
}) {
  const [why, setWhy] = useState(draft.why);
  const shelved = draft.verdict === 'shelved';
  const hold = annotationHold(why, '附的话');
  const go = () => hold === undefined && onShelve(why);
  return (
    <>
      <p className="what">{what}</p>
      <textarea
        aria-label="附一句话"
        placeholder="附一句话（可不填），比如「先等性能的数据出来」"
        value={why}
        onChange={(event) => setWhy(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return;
          event.preventDefault();
          go();
        }}
      />
      {hold ? (
        <p className="an-hold" role="status">
          {hold}
        </p>
      ) : null}
      <div className="buttons">
        <button type="button" className="rv-b" onClick={shelved ? onUndo : onCancel}>
          {shelved ? '不搁置了' : '取消'}
        </button>
        <button type="button" className="rv-b solid" disabled={hold !== undefined} onClick={go}>
          {shelved ? '好了' : '搁置'}
        </button>
      </div>
    </>
  );
}
