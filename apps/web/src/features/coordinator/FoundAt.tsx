import { useQuery } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { Popover } from 'radix-ui';
import {
  type RefObject,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { api } from '../../app/runtime.ts';
import type { AssistantTextItem, CoordinatorSearchHit } from '../../lib/api/types.ts';
import {
  entryWords,
  foundLanding,
  foundSession,
  foundWhole,
  hitLine,
  searchTerms,
  wordRanges,
} from '../../lib/coordinator-search.ts';
import type { ThreadEntry } from '../../lib/coordinator-thread.ts';
import { clockOn } from '../../lib/format.ts';
import { queryKeys } from '../../lib/query-keys.ts';
import { marked } from './SearchMessages.tsx';
import { useStable } from './stable.ts';
import { ThreadToday } from './thread-time.tsx';
import type { QuestionJump } from './ThreadColumn.tsx';

// Where a result of 「搜索消息」 is gone to (kb/docs/coordinator/ui/02-work.md「搜索消息」). The way there is the
// Thread's own jump (ThreadColumn's `jump`); this finds which entry to jump to, and once it landed shows the words
// looked for: marked in what the Thread draws whole, else written out in a card under the line it draws.

/** Where an entry is drawn: its own place, the line holding it, else what comes next after it. */
export function entryPlace(root: HTMLElement, seq: number): HTMLElement | null {
  const own =
    root.querySelector<HTMLElement>(`.th-entry[data-anchor="${seq}"]`) ??
    root.querySelector<HTMLElement>(`[data-anchor="${seq}"],[data-holds~="${seq}"]`);
  if (own) return own;
  const after = [...root.querySelectorAll<HTMLElement>('[data-anchor]')].filter((node) => +node.dataset.anchor! > seq);
  return after.reduce<HTMLElement | null>(
    (first, node) => (first && +first.dataset.anchor! <= +node.dataset.anchor! ? first : node),
    null,
  );
}

/** A result being gone to. */
export interface Found {
  hit: CoordinatorSearchHit;
  /** The words it was found by. */
  query: string;
  /** The jump that takes the reader there and the entry it goes to, once known. */
  jump?: { token: number; entry: number };
}

/**
 * Takes the reader to a result. Which entry that is may need a stretch of the Thread read first; with nothing in
 * the Thread to go to, the Worker's session is opened.
 */
export function useFound({
  wait,
  token,
  onAt,
  onEntry,
  onWorker,
  ...thread
}: Parameters<typeof foundLanding>[1] & {
  /** The phone's layer over the Thread has to close first: the Thread is inert under it. */
  wait: boolean;
  /** The Thread's last jump: the next one is counted on from it. */
  token: number;
  onAt?: (seq: number) => void;
  onEntry?: (seq: number) => void;
  onWorker: (name: string, session?: number) => void;
}): [Found | null, (found: Found | null) => void] {
  const [found, setFound] = useState<Found | null>(null);
  const read = useRef<{ found: Found; seq: number } | null>(null);
  const go = useEffectEvent((found: Found) => {
    const landing = foundLanding(found.hit, thread);
    if ('read' in landing) {
      if (read.current?.found === found && read.current.seq === landing.read) return;
      read.current = { found, seq: landing.read };
      onAt?.(landing.read);
    } else if ('worker' in landing) {
      setFound(null);
      onWorker(landing.worker, landing.session);
    } else {
      setFound({ ...found, jump: { token: token + 1, entry: landing.entry } });
      onEntry?.(landing.entry);
    }
  });
  const { entries } = thread;
  useEffect(() => {
    if (found && !found.jump && !wait) go(found);
  }, [found, wait, entries]);
  return [found, setFound];
}

/** What of an entry is the words found, and what in there is not. */
const WORDS = '.ub, .btw-q, .reply, .full, .g-words, .recap, .th-files';
const NOT_WORDS = '.ub-middle, .ub > .lnk, .rc-bar';
const BLOCKS = 'p, li, td, th, pre, div, h1, h2, h3, h4, h5, h6, section';

/** The places of the query's words in what is drawn of an entry, across the marks the words are drawn with. */
function drawnRanges(place: HTMLElement, query: string): Range[] {
  const nodes: { node: Text; from: number }[] = [];
  let text = '';
  let block: Element | null = null;
  for (const root of place.matches(WORDS) ? [place] : place.querySelectorAll(WORDS)) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      if (node.parentElement!.closest(NOT_WORDS)) continue;
      const within = node.parentElement!.closest(BLOCKS);
      // No word runs from one paragraph into the next.
      if (within !== block) text += '\n';
      block = within;
      nodes.push({ node, from: text.length });
      text += node.data;
    }
  }
  return wordRanges(text, query).map(([start, end]) => {
    const first = nodes.findLast(({ from }) => from <= start)!;
    const last = nodes.findLast(({ from }) => from < end)!;
    const range = new Range();
    range.setStart(first.node, start - first.from);
    range.setEnd(last.node, end - last.from);
    return range;
  });
}

const HIGHLIGHT = 'found';
const FOLDED =
  '.peer-line .words[aria-expanded="false"], .worker-message .more[aria-expanded="false"], .old-row[aria-expanded="false"]';

interface Drawn {
  /** The Thread draws one line of it. */
  line: boolean;
  /** All that was folded is open, and what is drawn stays. */
  settled: boolean;
  /** The words are marked in it, all there are. */
  marked: boolean;
}

/**
 * What was found, whole. Of what a Worker wrote in its session the result has a stretch, which stands in for it
 * until it is read, or when it cannot be.
 */
function useFoundWords(hit: CoordinatorSearchHit, entry: ThreadEntry | undefined): string {
  const item = hit.session?.item ?? 0;
  // The entry of such a result is the reply of the same session.
  const sessionId = entry?.session?.id ?? '';
  const { data } = useQuery({
    queryKey: queryKeys.itemText(sessionId, item),
    queryFn: () => api.getItem(sessionId, item),
    staleTime: Number.POSITIVE_INFINITY,
    enabled: hit.session !== undefined && sessionId !== '' && (hit.cutStart || hit.cutEnd),
  });
  if (!hit.session) return entry ? (entryWords(entry) ?? '') : hit.text;
  const whole = data?.kind === 'assistant_text' ? (data as AssistantTextItem).text : '';
  if (whole.includes(hit.text)) return whole;
  return `${hit.cutStart ? '…' : ''}${hit.text}${hit.cutEnd ? '…' : ''}`;
}

/** On the entry a result landed on: the words marked, or the card with them. Drawn anew for each landing. */
export function FoundAt({
  found,
  at,
  entry,
  scroll,
  content,
  phone,
  arrived,
  onFull,
  onWorker,
  onClose,
}: {
  found: Found;
  /** The entry landed on. */
  at: number;
  /** The entry found, or of what a Worker wrote the reply: the same, except for what was said in its session. */
  entry: ThreadEntry | undefined;
  scroll: RefObject<HTMLElement | null>;
  content: RefObject<HTMLElement | null>;
  phone: boolean;
  /** The reader was taken further, to the words. */
  arrived: () => void;
  onFull?: (seq: number) => void;
  onWorker: (name: string, session?: number) => void;
  onClose: () => void;
}) {
  const { hit, query } = found;
  const words = useFoundWords(hit, entry);
  const [drawn, setDrawn] = useState<Drawn>({ line: !foundWhole(hit), settled: false, marked: false });
  const settled = useRef(false);
  const inView = useRef(false);
  const places = wordRanges(words, query).length;

  const look = useEffectEvent(() => {
    const element = scroll.current;
    const place = element && entryPlace(element, at);
    if (!place || !foundWhole(hit)) return;
    const folded = settled.current ? [] : [...place.querySelectorAll<HTMLElement>(FOLDED)];
    // Opened, it is drawn anew and looked at again.
    if (folded.length > 0) return folded.forEach((button) => button.click());
    const ranges = drawnRanges(place, query);
    CSS.highlights?.set(HIGHLIGHT, new Highlight(...ranges));
    const line = place.classList.contains('th-sys');
    // Of the user's long words the middle is not drawn.
    const cut = place.querySelector('.ub-fold') !== null && ranges.length < places;
    const next = { line, settled: settled.current, marked: ranges.length > 0 && !cut };
    setDrawn((held) =>
      held.line === next.line && held.settled === next.settled && held.marked === next.marked ? held : next,
    );
    if (!ranges[0] || inView.current) return;
    inView.current = true;
    const view = element.getBoundingClientRect();
    const first = ranges[0].getBoundingClientRect();
    if (first.top >= view.top && first.bottom <= view.bottom) return;
    element.scrollTop += first.top - view.top - view.height / 3;
    arrived();
  });
  useLayoutEffect(() => {
    look();
    const observer = new MutationObserver(() => look());
    observer.observe(content.current!, { childList: true, characterData: true, subtree: true });
    // Two frames on, what was folded is open: from here on what the reader folds stays folded.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        settled.current = true;
        look();
      });
    });
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      CSS.highlights?.delete(HIGHLIGHT);
    };
  }, [content]);

  // The jump reads what it lands on in full; the words said in a session are of another entry.
  const cut = entry?.truncated && entry.seq !== at && !hit.session;
  const readFull = useEffectEvent(() => onFull?.(hit.seq!));
  useEffect(() => {
    if (cut) readFull();
  }, [cut]);

  // Whole in the Thread but not there to be seen: its Markdown marks were looked for, or an option of a Question.
  // An Artifact's words are its tag's.
  const unseen =
    drawn.settled &&
    !drawn.marked &&
    !entry?.truncated &&
    searchTerms(query).length > 0 &&
    hit.tool !== 'submit_artifact';
  const card = drawn.line || unseen;
  const listening = !card && drawn.settled;
  const close = useEffectEvent(onClose);
  useEffect(() => {
    if (!listening) return;
    const pressed = () => close();
    const key = (event: KeyboardEvent) => event.key === 'Escape' && close();
    document.addEventListener('click', pressed, true);
    document.addEventListener('keydown', key, true);
    return () => {
      document.removeEventListener('click', pressed, true);
      document.removeEventListener('keydown', key, true);
    };
  }, [listening]);

  if (!card) return null;
  return (
    <FoundCard
      hit={hit}
      words={words}
      query={query}
      phone={phone}
      place={() => scroll.current && entryPlace(scroll.current, at)}
      scroll={scroll}
      session={hit.viaSession || hit.session ? foundSession(hit, entry) : undefined}
      onWorker={onWorker}
      onClose={onClose}
    />
  );
}

/** At most this much of a tall entry stands above its card. */
const PLACE_HEIGHT = 120;

/** The words of a result as written, under the line the Thread draws of it. Over the Thread, not in it. */
function FoundCard({
  hit,
  words,
  query,
  phone,
  place,
  scroll,
  session,
  onWorker,
  onClose,
}: {
  hit: CoordinatorSearchHit;
  words: string;
  query: string;
  phone: boolean;
  place: () => HTMLElement | null;
  scroll: RefObject<HTMLElement | null>;
  /** What was said or written in a Worker's session: which. */
  session?: { worker: string; session?: number };
  onWorker: (name: string, session?: number) => void;
  onClose: () => void;
}) {
  const today = useContext(ThreadToday);
  const { who, what } = hitLine(hit);
  // The block of the line can be drawn anew: found again each time it is measured.
  const at = useStable(() => place() ?? scroll.current!);
  const under = useMemo(() => ({ current: anchorOn(at) }), [at]);
  return (
    <Popover.Root open onOpenChange={(open) => !open && onClose()}>
      <Popover.Anchor virtualRef={under} />
      <Popover.Portal>
        <Popover.Content
          side="bottom"
          align="start"
          sideOffset={10}
          collisionPadding={8}
          collisionBoundary={scroll.current}
          hideWhenDetached
          aria-label="搜到的原文"
          className={`crd rc-pop found-card${phone ? ' phone' : ''}`}
          // The focus stays on the entry: its outline goes with it.
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          onFocusOutside={(event) => event.preventDefault()}
        >
          <div className="by">
            <b>{who}</b>
            <span>{what}</span>
            <time dateTime={hit.at}>{clockOn(hit.at, today)}</time>
            <button type="button" aria-label="关闭" onClick={onClose}>
              <X size={14} aria-hidden />
            </button>
          </div>
          <FoundWords words={words} query={query} />
          {session ? (
            <button type="button" className="to" onClick={() => {
              onClose();
              onWorker(session.worker, session.session);
            }}>
              打开 {session.worker} 的会话
            </button>
          ) : null}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** The words themselves, scrolled to the first one looked for. */
function FoundWords({ words, query }: { words: string; query: string }) {
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = body.current!;
    const toFirst = () => {
      const first = element.querySelector('mark');
      if (first) element.scrollTop += first.getBoundingClientRect().top - element.getBoundingClientRect().top - 40;
    };
    // The card has its width, by which the lines wrap, only once it is placed.
    const observer = new ResizeObserver(toFirst);
    observer.observe(element);
    return () => observer.disconnect();
  }, [words]);
  return (
    <div ref={body} className="words" tabIndex={-1}>
      {marked(words, wordRanges(words, query))}
    </div>
  );
}

/** What the card stands under: an entry as it is drawn now, of a tall one only the beginning. */
const anchorOn = (place: () => HTMLElement) => ({
  get contextElement() {
    return place();
  },
  getBoundingClientRect() {
    const { x, y, width, height } = place().getBoundingClientRect();
    return new DOMRect(x, y, width, Math.min(height, PLACE_HEIGHT));
  },
});
