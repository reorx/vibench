import { type ReactNode, type RefObject, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import type { useDeckAttention } from '@/app/queries.ts';
import { MuteMark } from '@/features/coordinator/NoticeMute.tsx';
import type { DeckAttentionRow } from '@/lib/api/types.ts';
import { type MobileRound, startRound } from '@/lib/coordinator-mobile.ts';
import { attentionItem, attentionKey } from '@/lib/deck-work.ts';
import { heldSections, listTime, openWait, orderWaits, type WaitSection, type WaitsView, waitSections } from '@/lib/sidebar-list.ts';
import { waitLine, waitWhy } from '@/lib/sidebar-words.ts';
import { ListNotice, SectionHead, WaitIcon } from './parts.tsx';
import { useSidebar } from './sidebar-context.ts';
import { OpenViewerContext } from './viewer-layer.ts';
import { UndoDuration } from './timers.ts';
import { useGlide } from './use-glide.ts';
import { useHeldRows } from './use-held-rows.ts';
import { type Shelves, useShelves, type WaitingFlag } from './use-shelves.ts';

/** What waits for the user, a row each, however many a Coordinator has. */
export function WaitTab({
  view,
  query,
  list,
}: {
  view: WaitsView;
  query: ReturnType<typeof useDeckAttention>;
  list: RefObject<HTMLDivElement | null>;
}) {
  const { current, search, phone } = useSidebar();
  const [shut, setShut] = useState<ReadonlySet<string>>(new Set());
  const rows = query.data?.rows;
  const forget = useRef<(key: string) => void>(() => undefined);
  const shelves = useShelves(rows ?? [], query.refetch, (key) => forget.current(key));
  const { visible } = shelves;
  const now = !rows
    ? undefined
    : view.group
      ? waitSections(visible, view.order)
      : visible.length > 0
        ? [flat(orderWaits(visible, view.order))]
        : [];
  const hold = useHeldRows<DeckAttentionRow, WaitSection>(
    now,
    attentionKey,
    `${view.group} ${view.order}`,
    phone ? list : undefined,
  );
  forget.current = hold.forget;
  const sections = heldSections(hold.held, now ?? [], visible, attentionKey);
  const file = useContext(OpenViewerContext)?.artifact;
  const shown = useMemo(() => openWait(rows ?? [], current, search, file), [rows, current, search, file]);
  const here = shown && attentionKey(shown);
  // Folded ones too: they are in the count.
  const order = phone ? sections.flatMap((section) => section.rows) : null;
  useGlide(
    list,
    sections.map(({ key, rows: own }) => key + (shut.has(key) ? '' : own.map(attentionKey).join())).join(';'),
  );
  const toggle = (key: string) => {
    const next = new Set(shut);
    if (!next.delete(key)) next.add(key);
    setShut(next);
  };
  return (
    <div className="sb-rows" {...hold.list}>
      <ListNotice query={query} name="等你处理的事" />
      {shelves.failure && (
        <p role="alert" className="sb-err">
          {shelves.failure}
        </p>
      )}
      {rows && sections.length === 0 && <p className="sb-none">没有等你处理的事</p>}
      {sections.map((section) => {
        const { key, name, noticeMute, projectName, rows: own } = section;
        const draw = own.map((row) => {
          const id = attentionKey(row);
          const round = order && startRound(order, id);
          return <WaitRow key={id} row={row} grouped={view.group} here={id === here} shelves={shelves} round={round} />;
        });
        if (key === FLAT) return <div key={key}>{draw}</div>;
        const open = !shut.has(key);
        return (
          <section key={key} aria-label={name}>
            <div data-key={key}>
              <SectionHead
                name={
                  <>
                    {name} <MuteMark mute={noticeMute} size={12} />
                  </>
                }
                open={open}
                toggle={() => toggle(key)}
                rows={own.length}
                of={projectName}
              />
            </div>
            {open && draw}
          </section>
        );
      })}
    </div>
  );
}

const FLAT = 'all';
const flat = (rows: readonly DeckAttentionRow[]): WaitSection => ({
  key: FLAT,
  name: '',
  noticeMute: null,
  projectName: '',
  rows,
});

interface RowProps {
  row: DeckAttentionRow;
  /** The group says already whose it is. */
  grouped: boolean;
  /** It is what the right side shows. */
  here: boolean;
  shelves: Shelves;
  /** On the phone: this one, then the others as they stand in the list. */
  round: MobileRound | null;
}

function WaitRow({ row, grouped, here, shelves, round }: RowProps) {
  const { current, link, uncover, prefetch, now, cards, phone } = useSidebar();
  const key = attentionKey(row);
  const shelved = !!shelves.held.get(key)?.entry;
  const { target, label, title } = attentionItem(row);
  const whose = row.coordinatorTitle ?? '新的 Coordinator';
  const { onPointerEnter, onPointerLeave, onPointerDownCapture } = cards.row(key);
  const body = (
    <div
      className={`sb-td${here && !shelved ? ' cur' : ''}${shelved ? ' off' : ''}`}
      data-key={key}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      onPointerDownCapture={onPointerDownCapture}
    >
      <Link
        className="sb-hit"
        draggable={false}
        {...link(row.coordinatorId, target, round)}
        {...prefetch(row.coordinatorId)}
        aria-current={here && !shelved ? 'page' : undefined}
        onClick={() => {
          // Another file takes the place of the one open; anything else is on the page under it.
          if (!phone && row.coordinatorId === current && row.kind !== 'review') uncover();
        }}
      >
        <WaitIcon row={row} />
        <span className="what">
          <span className="top">
            <span className="sb-ask">{title}</span>
            <span className="when">{listTime(row.since, now)}</span>
          </span>
          {shelved ? (
            <span className="who">已搁置，再找你时才回来</span>
          ) : (
            !grouped && (
              <span className="who">
                <span className="cut">{whose}</span>
                <MuteMark mute={row.noticeMute} size={11} />
                <span className="of cut">{row.projectName}</span>
              </span>
            )
          )}
        </span>
      </Link>
      {row.kind === 'flag' && !phone && <ShelfAct row={row} shelves={shelves} />}
      {cards.open === key &&
        !shelved &&
        cards.draw(
          title,
          <>
            <p className="ttl">{title}</p>
            <p className="sub">{waitLine(row, label, now)}</p>
            {waitWhy(row).map((why) => (
              <p key={why} className="txt">
                {why}
              </p>
            ))}
            <p className="txt c3">
              {whose} · {row.projectName}
            </p>
          </>,
        )}
    </div>
  );
  return row.kind === 'flag' && !phone ? (
    <ShelfTime row={row} shelves={shelves}>
      {body}
    </ShelfTime>
  ) : (
    body
  );
}

function ShelfAct({ row, shelves }: { row: WaitingFlag; shelves: Shelves }) {
  const shelf = shelves.held.get(attentionKey(row));
  const busy = !!shelf && (!shelf.entry || !!shelf.undoing);
  return (
    <button type="button" className="sb-act" aria-disabled={busy} onClick={() => void shelves.act(row)}>
      {busy ? (shelf?.undoing ? '正在撤销' : '正在搁置') : shelf?.entry ? '撤销' : '搁置'}
    </button>
  );
}

/** 「撤销」 stands for a while, which does not pass while the mouse or the keyboard is on the row. */
function ShelfTime({ row, shelves, children }: { row: WaitingFlag; shelves: Shelves; children: ReactNode }) {
  const key = attentionKey(row);
  const shelf = shelves.held.get(key);
  const busy = !!shelf && (!shelf.entry || !!shelf.undoing);
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const duration = useContext(UndoDuration);
  const remaining = useRef(duration);
  const remove = shelves.remove;
  useEffect(() => {
    if (!shelf?.entry) remaining.current = duration;
    if (!shelf?.entry || hover || focus || busy) return;
    const start = performance.now();
    const timer = setTimeout(() => remove(key), remaining.current);
    return () => {
      clearTimeout(timer);
      remaining.current -= performance.now() - start;
    };
  }, [busy, duration, focus, hover, key, remove, shelf?.entry]);
  return (
    <div
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onFocus={(event) => setFocus(event.target.matches(':focus-visible'))}
      onBlur={() => setFocus(false)}
    >
      {children}
    </div>
  );
}
