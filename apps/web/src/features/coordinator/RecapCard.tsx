import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from 'react';
import {
  recapFailed,
  recapInterrupted,
  recapFrom,
  recapLead,
  recapMessage,
  recapRange,
  type RecapRef,
  recapRefs,
  recapSections,
  type RecapState,
  writtenRecap,
} from '../../lib/coordinator-recap.ts';
import { type CardFold, cardFold } from '../../lib/coordinator-cards.ts';
import { clockOn } from '../../lib/format.ts';
import type { CoordinatorRecapItem } from '../../lib/api/types.ts';
import type { BlockRecap, ThreadEntry } from '../../lib/coordinator-thread.ts';
import type { WorkerView } from '../../lib/coordinator-view.ts';
import { CardAtWork } from './InterruptRouter.tsx';
import { Ic, Inline } from './parts.tsx';
import './recap.css';

// The card of a Recap in the Thread (ui/02-work.md「Recap」): what the Router wrote for the user's `/recap`,
// in sections, each line leading back to where it comes from. Only the newest is open by itself.

/** What the cards share: the Thread's entries and what the page can do. */
export interface RecapAccess {
  cards: ReadonlyMap<number, RecapState>;
  /** The block whose card is open by itself. */
  latest: number | null;
  now: Date;
  entries: readonly ThreadEntry[];
  workers: readonly WorkerView[];
  onWorker: (name: string) => void;
  /** Reads an entry that is not on the page. */
  read?: (seq: number) => Promise<ThreadEntry>;
  /** Takes the reader to an entry of the Thread. */
  onEntry?: (seq: number) => void;
  /** Sends the same words again; without it they cannot be. */
  onAgain?: (text: string) => Promise<unknown>;
  /** A card was opened or closed by hand. */
  onToggled?: () => void;
  /** The entry the reader was last taken to; a new token each time. */
  pointed: { seq: number; token: number } | null;
}

export const Recaps = createContext<RecapAccess>({
  cards: new Map(),
  latest: null,
  now: new Date(0),
  entries: [],
  workers: [],
  onWorker: () => {},
  pointed: null,
});

/** The entries asked for: the ones on the page, the others read one by one while the card is open. */
export function useEntries(seqs: readonly number[]) {
  const { entries, read } = useContext(Recaps);
  const [fetched, setFetched] = useState<ReadonlyMap<number, ThreadEntry>>(new Map());
  const asked = useRef(new Set<number>());
  const missing = seqs.filter((seq) => !entries.some((entry) => entry.seq === seq)).join(' ');
  useEffect(() => {
    if (!read || !missing) return;
    for (const seq of missing.split(' ').map(Number)) {
      if (asked.current.has(seq)) continue;
      asked.current.add(seq);
      read(seq).then(
        (entry) => setFetched((held) => new Map(held).set(seq, entry)),
        // Its link still leads there and says what went wrong.
        (error: unknown) => console.warn('could not read the source of a recap', error),
      );
    }
  }, [missing, read]);
  return (seq: number) => entries.find((entry) => entry.seq === seq) ?? fetched.get(seq);
}

/**
 * A command's card open: by itself while being written or the newest, else once the reader was taken to it (`seq`,
 * the entry it was written by) or opened it by hand, until they fold it.
 */
export function useCardOpen(state: RecapState | undefined, newest: boolean, seq: number | undefined) {
  const { onToggled, pointed } = useContext(Recaps);
  const [held, setHeld] = useState<CardFold>({ open: false, jump: null });
  const fold = cardFold(held, pointed && pointed.seq === seq ? pointed.token : null);
  if (fold !== held) setHeld(fold);
  const open = state === 'writing' || newest || fold.open;
  const toggle = () => {
    setHeld({ ...fold, open: !open });
    onToggled?.();
  };
  return { open, toggle };
}

export function RecapCard({ n, recap }: { n: number; recap: BlockRecap }) {
  const { cards, latest, onAgain } = useContext(Recaps);
  const state = cards.get(n);
  const newest = n === latest;
  const { open, toggle } = useCardOpen(state, newest, recap.written?.seq);
  if (!state) return null;
  const anchor = recap.written ? { 'data-anchor': recap.written.seq } : {};
  const unwritten = state === 'failed' ? recapFailed : state === 'interrupted' ? recapInterrupted : null;
  if (!open)
    return (
      <FoldedCard
        name="Recap"
        icon={unwritten ? UNWRITTEN_ICONS[state]! : 'recap'}
        title={unwritten?.title ?? 'Recap'}
        headline={writtenRecap(recap.written)?.headline}
        at={(recap.request ?? recap.written)?.at}
        anchor={anchor}
        onOpen={toggle}
      />
    );
  return (
    <section className="recap" aria-label="Recap" aria-busy={state === 'writing'} {...anchor}>
      {state === 'written' ? (
        <Written recap={recap} onClose={newest ? undefined : toggle} />
      ) : unwritten ? (
        <CardUnwritten
          card={recap}
          icon={UNWRITTEN_ICONS[state]!}
          words={unwritten}
          onClose={newest ? undefined : toggle}
          onAgain={onAgain}
        />
      ) : (
        <CardWriting icon="recap" title="Recap" words="正在整理这段时间的事" />
      )}
    </section>
  );
}

/** An older card: a line with its headline, opened by pressing it. */
export function FoldedCard({
  name,
  icon,
  title,
  headline,
  at,
  anchor,
  onOpen,
}: {
  /** The card's name for assistive technology: Recap, Overview. */
  name: string;
  icon: string;
  title: string;
  headline?: string;
  at?: string;
  anchor: { 'data-anchor'?: number };
  onOpen: () => void;
}) {
  const { now } = useContext(Recaps);
  return (
    <section className="recap old" aria-label={name} {...anchor}>
      <button type="button" className="old-row" aria-expanded={false} onClick={onOpen}>
        <Ic name={icon} />
        <b>{title}</b>
        <span className="t">{headline}</span>
        {at ? <span className="tm">{clockOn(at, now)}</span> : null}
        <Ic name="chev" />
      </button>
    </section>
  );
}

/** While the Router writes it. */
export function CardWriting({ icon, title, words }: { icon: string; title: string; words: string }) {
  return (
    <>
      <CardBar icon={icon} title={title} />
      <CardAtWork words={words} />
    </>
  );
}

/** The black head of a card; a button closing it again when it was opened by hand. */
export function CardBar({
  icon,
  title,
  onClose,
  children,
}: {
  icon: string;
  title: string;
  onClose?: () => void;
  children?: ReactNode;
}) {
  const inside = (
    <>
      <Ic name={icon} />
      <b>{title}</b>
      {children}
      {onClose ? <Ic name="down" /> : null}
    </>
  );
  return onClose ? (
    <button type="button" className="rc-bar" aria-expanded onClick={onClose}>
      {inside}
    </button>
  ) : (
    <div className="rc-bar">{inside}</div>
  );
}

function Written({ recap, onClose }: { recap: BlockRecap; onClose?: () => void }) {
  const { now, workers, onWorker } = useContext(Recaps);
  const written = writtenRecap(recap.written)!;
  const sections = recapSections(written);
  const from = recapFrom(recap);
  const items = [...(written.outcome ? [written.outcome] : []), ...sections.flatMap((section) => section.items)];
  const refs = items.flatMap((item) => item.refs.filter((ref) => ref.startsWith('E:')).map((ref) => +ref.slice(2)));
  const find = useEntries([...new Set(from === null ? refs : [from, ...refs])]);
  const start = from === null ? undefined : find(from);
  const range = start && recap.request ? recapRange({ from: start.at, until: recap.request.at, now }) : null;
  const said = recapMessage(recap.materials, start);
  const line = (item: CoordinatorRecapItem, { sentence = false, lead = '' } = {}) => (
    <>
      {lead ? (
        <strong>
          <Inline text={lead} workers={workers} onWorker={onWorker} />
        </strong>
      ) : null}
      <Inline text={item.text.slice(lead.length)} workers={workers} onWorker={onWorker} />
      {recapRefs(item.refs, find, now, sentence).map((ref, index) => (
        <Source key={index} source={ref} />
      ))}
    </>
  );
  return (
    <>
      <CardBar icon="recap" title="Recap" onClose={onClose}>
        {range ? (
          <span className="span">
            {range.words}
            <span className="len">，{range.length}</span>
          </span>
        ) : null}
      </CardBar>
      <p className="rc-head">
        <Inline text={written.headline} workers={workers} onWorker={onWorker} />
      </p>
      {written.outcome ? (
        <div className="rc-asked">
          {said !== null && start ? (
            <p className="rc-said">
              你 {clockOn(start.at, now)} 说：{said}
            </p>
          ) : null}
          <p className="a">{line(written.outcome, { sentence: true })}</p>
        </div>
      ) : null}
      {sections.map(({ key, name, items }) => (
        <div key={key} className={`rc-sec${key === 'waiting' ? ' need' : ''}`} role="group" aria-label={name}>
          <p className="name" aria-hidden="true">
            {name}
          </p>
          <ul>
            {items.map((item, index) => (
              <li key={index}>{line(item, { lead: key === 'running' ? recapLead(item.text) : '' })}</li>
            ))}
          </ul>
        </div>
      ))}
    </>
  );
}

/** Where a line comes from: an entry by its time, pressed to go there; an object by its ID. */
export function Source({ source }: { source: RecapRef }) {
  const { workers, onWorker, onEntry } = useContext(Recaps);
  return (
    <span className="from">
      {' '}
      {source.kind === 'object' ? (
        <Inline text={source.id} workers={workers} onWorker={onWorker} />
      ) : onEntry ? (
        <button type="button" className="src" onClick={() => onEntry(source.seq)}>
          {source.label}
        </button>
      ) : (
        <span>{source.label}</span>
      )}
    </span>
  );
}

/** The icon of a card nothing was written for: not written though the Router replied, or stopped by the user. */
export const UNWRITTEN_ICONS: Partial<Record<RecapState, string>> = { failed: 'alert', interrupted: 'stop' };

/** Nothing was written for it: said why, with the same words to send again on the newest. */
export function CardUnwritten({
  card,
  icon,
  words,
  onClose,
  onAgain,
}: {
  card: BlockRecap;
  icon: string;
  words: { title: string; detail: string };
  onClose?: () => void;
  /** Sends the same words again; without it they cannot be. */
  onAgain: ((text: string) => Promise<unknown>) | undefined;
}) {
  const [sending, setSending] = useState(false);
  const { request } = card;
  const again = async (text: string) => {
    if (sending) return;
    setSending(true);
    await onAgain?.(text);
    setSending(false);
  };
  return (
    <>
      <CardBar icon={icon} title={words.title} onClose={onClose} />
      <div className="rc-wait">
        {words.detail}
        {/* Only the newest: an older one's words would start from somewhere else by now. */}
        {!onClose && onAgain && request?.kind === 'user.message' ? (
          <button type="button" className="halt-b" disabled={sending} onClick={() => void again(request.content.text)}>
            再发一次
          </button>
        ) : null}
      </div>
    </>
  );
}
