import { Fragment, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover.tsx';
import { pageAsk } from '@/lib/acceptance-page.ts';
import type { CoordinatorArtifact } from '@/lib/api/types.ts';
import { type AnnotationDraft, annotationHold, commentCount, didWords } from '@/lib/coordinator-annotations.ts';
import { artifactId } from '@/lib/coordinator-artifacts.ts';
import { pileMark, shelveWords } from '@/lib/coordinator-reviews.ts';
import { HoverTip } from './HoverTip.tsx';
import { PhoneSheet } from './PhoneSheet.tsx';
import { ReviewIcon } from './ReviewIcon.tsx';
import type { Annotating } from './use-annotating.ts';
import type { Reviewing, ReviewTab } from './use-reviewing.ts';
import './review.css';

// What the viewer has around an Artifact so that it can be reviewed (kb/docs/coordinator/ui/02-work.md「审阅一个文件」),
// under its head (ViewerHead.tsx): the files opened together, a tab each; what to check in the one shown, and the
// three things the user can do with it. Each is only noted: sending it all is ReviewSend.tsx's. The rules and the words
// are lib/coordinator-reviews.ts's.

/** What was done with a version and is not sent, in its colour; nothing for one nothing was done with. */
export function Did({ draft }: { draft: AnnotationDraft }) {
  const mark = pileMark(draft, null);
  if (!mark) return null;
  const [lgtm, comments] = didWords(draft).split('，');
  return (
    <span className={`rv-did ${mark.state}`}>
      {comments ? (
        <>
          <span className="also">{lgtm}，</span>
          {comments}
        </>
      ) : (
        lgtm
      )}
    </span>
  );
}

function Tab({
  tab: { artifact, review, draft, words, shown },
  wide,
  onPress,
}: {
  tab: ReviewTab;
  wide: boolean;
  onPress: () => void;
}) {
  const mark = pileMark(draft, review);
  const done = mark?.unsent ? mark.state : null;
  // The icon moves only as something is done, not as the tabs are first drawn.
  const [first] = useState(done);
  const whole = [`${artifactId(artifact)} ${artifact.title}`, done ? didWords(draft) : words].filter(Boolean).join('，');
  return (
    <HoverTip tip={whole} named>
      <button
        type="button"
        className={`rv-tab${done && done !== first ? ' stamped' : ''}`}
        aria-current={shown || undefined}
        aria-label={wide ? undefined : whole}
        onClick={onPress}
      >
        {mark ? <ReviewIcon key={done} state={mark.state} unsent={mark.unsent} /> : null}
        <span className="num">{artifactId(artifact)}</span>
        {wide ? <span className="tt">{artifact.title}</span> : null}
        {done ? (
          <Did draft={draft} />
        ) : wide && words ? (
          <span className={`rv-did stands${words === '等你审阅' ? ' waiting' : ''}`}>{words}</span>
        ) : null}
      </button>
    </HoverTip>
  );
}

/** One tab a file: where it stands, or what was done with it and is not sent. */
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
  useEffect(() => {
    window.addEventListener('resize', fade);
    return () => window.removeEventListener('resize', fade);
  }, []);
  // The one shown is in sight, and a piece of what is on either side of it.
  useEffect(() => {
    tray.current?.children[at ?? -1]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [at]);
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

/**
 * What to check, in the Worker's words and the Coordinator's, under where the file stands; blue only while it waits. Of
 * an acceptance page how many of its items are for the user and which, which it says itself. `children`: the three
 * buttons, beside it on the desktop.
 */
export function ReviewAsk({
  artifact,
  reviewing: { review, standing },
  annotating,
  list,
  onVersion,
  onComments,
  children,
}: {
  artifact: CoordinatorArtifact;
  reviewing: Reviewing;
  annotating: Annotating | undefined;
  list: readonly CoordinatorArtifact[];
  onVersion: (id: string) => void;
  /** Opens the comments to read them, where nothing can be written any more. */
  onComments: () => void;
  children?: ReactNode;
}) {
  const { tone, words, state, entry, to } = standing;
  const page = artifact.page ? pageAsk(artifact, review, list) : null;
  const ask = page ?? { label: '要你看', words: artifact.forUser };
  const note = tone === 'asks' ? (review?.request?.note ?? null) : null;
  // A page knows whether something in it waits for the user: asked to LGTM one with nothing for them, it stays grey.
  const on = page ? page.on : tone === 'asks';
  const written = annotating?.ended === true && (commentCount(annotating.draft) > 0 || annotating.sent.length > 0);
  const nothing = !ask.words && !note;
  if (nothing && !words && !written && !children && tone !== 'asks') return null;
  return (
    <section className={`rv-ask${tone === 'old' ? ' old' : on ? ' on' : ''}`} aria-label="要你看什么">
      <div className="words">
        {words || written || (nothing && tone === 'asks') ? (
          <p className="st" role="status">
            {state ? <ReviewIcon state={state} named /> : null}
            {words || !written ? <span>{words ?? '等你审阅'}</span> : null}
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
          </p>
        ) : null}
        {nothing ? null : (
          <dl>
            {ask.words || page ? (
              <div className={ask.label ? undefined : 'alone'}>
                {ask.label ? <dt>{ask.label}</dt> : null}
                {ask.words ? <dd>{page ? dotted(ask.words) : ask.words}</dd> : null}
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
        <HoverTip tip={draft.verdict === 'lgtm' ? '再点一次撤掉' : '认可这一版，点 Send 才发出去'} align="end">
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
