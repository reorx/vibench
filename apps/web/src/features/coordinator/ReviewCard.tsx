import { Check, Pause } from 'lucide-react';
import { createContext, Fragment, type MouseEvent, useContext } from 'react';
import { namedArtifact, storedArtifact } from '@/lib/coordinator-artifacts.ts';
import { type PastReviews, requestedFiles, reviewRows } from '@/lib/coordinator-reviews.ts';
import { onlyRead, type ThreadEntry } from '@/lib/coordinator-thread.ts';
import { bunchOf, requestWords } from '@/lib/report-kinds.ts';
import { KindIcon } from './Artifacts.tsx';
import { CancelButton } from './CancelMessage.tsx';
import { SendNowButton } from './InterruptRouter.tsx';
import { Artifacts } from './parts.tsx';
import { ReviewIcon } from './ReviewIcon.tsx';
import { ThreadToday, When } from './thread-time.tsx';
import './review.css';

// Reviews in the Thread (kb/docs/coordinator/ui/02-work.md「审阅一个文件」): where the Router asked stands a card with
// how each file stands now, and what the user did after stays readable on it once it asked again. The user's own
// messages are bubbles (ThreadColumn.tsx); Read and shelving without a word get a line.

/** What the requests before the one that stands came to, and whether the Coordinator ended. */
export const Requested = createContext<{ past: PastReviews; ended: boolean }>({ past: {}, ended: false });

export function ReviewCard({ entry }: { entry: ThreadEntry }) {
  const { list, reviews, open } = useContext(Artifacts);
  const { past, ended } = useContext(Requested);
  const now = useContext(ThreadToday);
  const files = requestedFiles(entry) ?? [];
  const rows = reviewRows({ seq: entry.seq, files }, { reviews, list, past, now });
  const { note } = ((entry.kind === 'router.call' && entry.content.args) || {}) as { note?: string };
  const among = { files: rows.flatMap(({ opens }) => storedArtifact(opens, list) ?? []) };
  const show = (id: string, waits: boolean) => {
    const artifact = namedArtifact(id, list);
    return artifact && open
      ? () => (waits ? open(artifact) : open(artifact, among))
      : undefined;
  };
  const waiting = rows.filter(({ state }) => state === 'waiting');
  const go = ended || !waiting[0] ? undefined : show(waiting[0].opens, true);
  // The whole card opens the first that waits; its own buttons do what they say.
  const clicked = (event: MouseEvent<HTMLElement>) => {
    if (!(event.target as HTMLElement).closest('button, a')) go?.();
  };
  return (
    <section
      className={`gcard${go ? ' open' : ''}`}
      aria-label={`请你审阅 ${files.join('、')}`}
      tabIndex={-1}
      onClick={clicked}
    >
      <div className="g-head">
        <span>Coordinator {requestWords(bunchOf(files.map((id) => ({ kind: namedArtifact(id, list)?.kind ?? null }))))}</span>
      </div>
      <ul className="g-rows">
        {rows.map(({ id, opens, title, state, ask, result }) => {
          const onOpen = show(opens, state === 'waiting' && !ended);
          const over = state === 'withdrawn' || state === 'again';
          return (
            <li key={id} className={`g-row${over ? ' cancelled' : ''}`}>
              <KindIcon of={namedArtifact(opens, list)} waits={state === 'waiting' && !ended} />
              {onOpen ? (
                <button type="button" className="id" aria-label={`查看 ${opens}`} onClick={onOpen}>
                  {id}
                </button>
              ) : (
                <span className="id">{id}</span>
              )}
              <span className="g-words">
                <span className="g-q">{title}</span>
                {ask ? <span className="g-a">{ask}</span> : null}
                {result ? (
                  <span className={over ? 'g-why' : 'g-a'}>
                    {state === 'waiting' ? null : <ReviewIcon state={over ? 'withdrawn' : state} named />}
                    {result}
                  </span>
                ) : null}
              </span>
            </li>
          );
        })}
      </ul>
      {note ? <p className="g-note">{note}</p> : null}
      {go ? (
        <button type="button" className="g-go" onClick={go}>
          {waiting.length < rows.length ? `去审阅剩下的 ${waiting.length} 个` : '去审阅'}
        </button>
      ) : null}
    </section>
  );
}

/** 「你搁置了 A8-1 分页的设计」. */
export function ReviewLine({ entry }: { entry: ThreadEntry & { kind: 'user.message' } }) {
  const { list, open } = useContext(Artifacts);
  const read = onlyRead(entry);
  const Icon = read ? Check : Pause;
  return (
    <p className="th-sys rv-line">
      <Icon size={15} aria-hidden />
      <span>
        {entry.content.shelved
          ? entry.content.shelved.on
            ? `你搁置了 ${entry.content.shelved.flag} ${entry.content.shelved.title}`
            : `你取消搁置了 ${entry.content.shelved.flag}`
          : read
            ? '你看过了 '
            : '你搁置了 '}
        {(entry.content.review ?? []).map(({ artifact: id }, index) => {
          const artifact = storedArtifact(id, list);
          return (
            <Fragment key={id}>
              {index > 0 ? '、' : null}
              {artifact && open ? (
                <button type="button" className="ref" aria-label={`查看 ${id}`} onClick={() => open(artifact)}>
                  {id}
                </button>
              ) : (
                id
              )}{' '}
              {artifact?.title}
            </Fragment>
          );
        })}
        <CancelButton entry={entry} place="thread" />
        {read && <SendNowButton entry={entry} />}
      </span>
      <When at={entry.at} />
    </p>
  );
}
