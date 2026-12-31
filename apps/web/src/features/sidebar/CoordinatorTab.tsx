import { SquarePen } from 'lucide-react';
import { type DragEvent, memo, type RefObject, useEffect, useMemo, useRef, useState } from 'react';
import type { useDeckAttention, useDeckCoordinators } from '@/app/queries.ts';
import { HoverTip } from '@/features/coordinator/HoverTip.tsx';
import { useStable } from '@/features/coordinator/stable.ts';
import type { DeckAttentionRow, DeckCoordinatorRow } from '@/lib/api/types.ts';
import { edgeScroll, nearestPlace } from '@/lib/project-drag.ts';
import {
  caughtUp,
  coordinatorSections,
  type CoordinatorsView,
  drawnRows,
  ENDED,
  heldSections,
  type KeptRows,
  mayRelease,
  placedLayout,
  placedRows,
  type Section,
} from '@/lib/sidebar-list.ts';
import { rowLook } from '@/lib/sidebar-words.ts';
import { CoordinatorRow } from './CoordinatorRow.tsx';
import type { Keep } from './EndConfirm.tsx';
import { Count, ListNotice, SectionHead } from './parts.tsx';
import { PhoneRow } from './PhoneRow.tsx';
import { type SidebarShared, useSidebar } from './sidebar-context.ts';
import { useGlide } from './use-glide.ts';
import { useHeldRows } from './use-held-rows.ts';
import { type ListLayout, useListLayout } from './use-list-layout.ts';

const idOf = (row: DeckCoordinatorRow) => row.id;

export function CoordinatorTab({
  view,
  change,
  query,
  attention,
  list,
}: {
  view: CoordinatorsView;
  change: (view: CoordinatorsView) => void;
  query: ReturnType<typeof useDeckCoordinators>;
  attention: ReturnType<typeof useDeckAttention>;
  list: RefObject<HTMLDivElement | null>;
}) {
  const { begin, phone, current, cards, over } = useSidebar();
  const table = useListLayout();
  const rows = query.data?.rows;
  const { kept, keep } = useKeptRows(rows, table.layout.projects, list, !phone);
  // Without the order it would be drawn once in another; where that cannot be read, the list still can.
  const read = rows && (table.query.data || table.query.error || table.query.isPaused) ? rows : undefined;
  const placed = useMemo(() => read && placedRows(read, kept), [read, kept]);
  const { group, order } = view;
  const { layout } = table;
  const now = useMemo(
    () => read && placed && coordinatorSections(placed, placedLayout(read, layout, kept), { group, order }),
    [read, placed, layout, kept, group, order],
  );
  const hold = useHeldRows<DeckCoordinatorRow, Section<DeckCoordinatorRow>>(
    now,
    idOf,
    group + order,
    phone ? list : undefined,
  );
  const sections = heldSections(hold.held, now ?? [], placed ?? [], idOf);
  // The groups are of how the rows stood before one was ended here; each is drawn as it is.
  const drawn = useMemo(() => new Map(drawnRows(read ?? [], kept).map((row) => [row.id, row])), [read, kept]);
  const folded = new Set(view.folded);
  const drag = useListDrag(table, sections, hold, phone ? list : undefined);
  useGlide(list, sections.map(({ key, rows: own }) => key + (folded.has(key) ? '' : own.map(idOf).join())).join(';'));
  const toggle = (key: string) =>
    change({ ...view, folded: folded.has(key) ? view.folded.filter((each) => each !== key) : [...view.folded, key] });
  const pinned = new Set(layout.pinned);
  const togglePin = useStable((id: string) => {
    hold.release();
    if (pinned.has(id)) table.unpin(id);
    else table.pin(id);
  });
  const keepRow = useStable(keep);
  const dragRow = useStable((id: string, event: DragEvent<HTMLElement>) => drag.row(id)(event));
  const open = sections.some(({ key }) => key !== ENDED);

  return (
    <div className="sb-rows" {...hold.list} {...drag.list}>
      <ListNotice query={query} name="Coordinator 列表" />
      {table.failure && (
        <p className="sb-err" role="alert">
          {table.failure}
        </p>
      )}
      {read && !open && (
        <p className="sb-none">
          没有进行中的 Coordinator。
          <button type="button" className="lnk" onClick={(event) => begin(event.currentTarget)}>
            新开一个
          </button>
        </p>
      )}
      {drag.zone && (
        <div className="sb-zone" data-zone>
          拖到这里固定
        </div>
      )}
      {sections.map(({ key, name, projectId, rows: own }) => {
        const shut = folded.has(key);
        const live = own.map((row) => drawn.get(row.id) ?? row);
        const mark = projectId !== undefined && drag.over?.id === projectId ? drag.over : null;
        return (
          <section
            key={key}
            aria-label={name}
            data-project={projectId}
            data-pinned={key === 'pinned' || undefined}
            className={mark ? (mark.after ? 'sb-into after' : 'sb-into') : undefined}
          >
            <div
              data-key={key}
              className={drag.moving === projectId && projectId !== undefined ? 'dragged' : undefined}
              draggable={projectId !== undefined || undefined}
              onDragStart={projectId === undefined ? undefined : drag.project(projectId, name)}
            >
              <SectionHead name={name} open={!shut} toggle={() => toggle(key)} rows={own.length}>
                {!phone && projectId !== undefined && (
                  <HoverTip tip={`在 ${name} 新开一个 Coordinator`} named>
                    <button
                      type="button"
                      className="sb-plus"
                      aria-label={`在 ${name} 新开一个 Coordinator`}
                      onClick={(event) => begin(event.currentTarget, projectId)}
                    >
                      <SquarePen aria-hidden size={16} />
                    </button>
                  </HoverTip>
                )}
                {shut && <Count n={live.reduce((sum, row) => sum + rowLook(row).count, 0)} />}
              </SectionHead>
            </div>
            {!shut &&
              live.map((row) => {
                const into = key === 'pinned' && drag.over?.id === row.id ? drag.over : null;
                const item = (
                  <Listed
                    key={row.id}
                    row={row}
                    phone={phone}
                    here={current === row.id}
                    pinned={key === ENDED ? undefined : pinned.has(row.id)}
                    togglePin={togglePin}
                    keep={keepRow}
                    hold={hold.keep}
                    cards={cards}
                    over={over}
                    apart={projectId === undefined}
                    quiet={drag.moving !== null}
                    waits={cards.open === row.id ? attention.data?.rows : undefined}
                    dragged={drag.moving === row.id}
                    drag={dragRow}
                  />
                );
                if (phone) return item;
                return (
                  <div key={row.id} className={into ? (into.after ? 'sb-into after' : 'sb-into') : undefined}>
                    {item}
                  </div>
                );
              })}
          </section>
        );
      })}
    </div>
  );
}

// Bind the operations to this row only when it changes. The list's event handlers still use its latest layout.
const Listed = memo(function Listed({
  row,
  phone,
  here,
  pinned,
  togglePin,
  keep,
  hold,
  drag,
  ...desktop
}: Pick<SidebarShared, 'phone' | 'cards' | 'over'> & {
  row: DeckCoordinatorRow;
  here: boolean;
  pinned?: boolean;
  togglePin: (id: string) => void;
  keep: (row: DeckCoordinatorRow, state: Parameters<Keep>[0]) => void;
  hold: (on: boolean) => void;
  drag: (id: string, event: DragEvent<HTMLElement>) => void;
  apart: boolean;
  quiet: boolean;
  waits?: readonly DeckAttentionRow[];
  dragged: boolean;
}) {
  const acts = pinned !== undefined && {
    pin: { on: pinned, toggle: () => togglePin(row.id) },
    keep: (state: Parameters<Keep>[0]) => keep(row, state),
  };
  if (phone) return <PhoneRow row={row} here={here} hold={hold} {...acts} />;
  return (
    <CoordinatorRow
      row={row}
      here={here}
      {...desktop}
      {...acts}
      onDragStart={acts ? (event) => drag(row.id, event) : undefined}
    />
  );
});

/**
 * The rows ended here, left where they are until the user is done with the list: the next one to press must not move
 * under the pointer.
 */
function useKeptRows(
  rows: DeckCoordinatorRow[] | undefined,
  projects: readonly string[],
  list: RefObject<HTMLElement | null>,
  /** On a phone the last row tapped stays :hover. */
  hovers: boolean,
) {
  const [kept, setKept] = useState<KeptRows | null>(null);
  useEffect(() => {
    if (kept && rows) setKept(caughtUp(kept, rows));
  }, [kept, rows]);

  // Asked again and again: a menu gone from under the pointer may leave without a pointerleave.
  useEffect(() => {
    if (!kept) return;
    const timer = setInterval(() => {
      const element = list.current;
      if (!element) return;
      // A button pressed with the mouse keeps the focus too; only the keyboard's counts as being in the list.
      const inside = (hovers && element.matches(':hover')) || element.querySelector(':focus-visible') !== null;
      const busy = element.querySelector('[data-busy]') !== null;
      if (mayRelease(kept, { now: Date.now(), inside, busy })) setKept(null);
    }, 1000);
    return () => clearInterval(timer);
  }, [kept, list, hovers]);

  const keep = ({ id, phase }: DeckCoordinatorRow, state: 'open' | 'ended' | null) =>
    setKept((held) => ({
      projects: held?.projects ?? projects,
      rows: { ...held?.rows, [id]: { phase: held?.rows[id]?.phase ?? phase, state } },
      at: Date.now(),
    }));
  return { kept, keep };
}

type Dragged = { kind: 'row' | 'project'; id: string };
type Over = { id: string; after: boolean };

/**
 * A row into 固定, out of it or to another place in it; a project before or after another. On the phone (`scroller`)
 * only a project, with what iOS leaves to the page: what is seen above the finger, the scrolling near the edges, and a
 * place for wherever the finger lets go, as the bars lie around and over the list.
 */
function useListDrag(
  table: ListLayout,
  sections: readonly Section<DeckCoordinatorRow>[],
  { release, keep }: { release: () => void; keep: (on: boolean) => void },
  scroller?: RefObject<HTMLElement | null>,
) {
  const { cards } = useSidebar();
  const [dragged, setDragged] = useState<Dragged | null>(null);
  const [over, setOver] = useState<Over | null>(null);
  const anyPinned = sections.some(({ key }) => key === 'pinned');
  const starts = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(starts.current), []);

  const scrolled = useRef(0);
  const start = (own: Dragged, name?: string) => (event: DragEvent<HTMLElement>) => {
    event.stopPropagation();
    cards.hide();
    event.dataTransfer.effectAllowed = 'move';
    // Safari starts no drag without data.
    event.dataTransfer.setData('text/plain', '');
    // The browser takes its picture of the row first.
    starts.current = setTimeout(() => setDragged(own));
    if (!scroller?.current || !name) return;
    lift(scroller.current, name, event.dataTransfer);
    scrolled.current = event.timeStamp;
    keep(true);
  };
  const stop = () => {
    clearTimeout(starts.current);
    if (scroller) keep(false);
    setDragged(null);
    setOver(null);
  };
  /** The row or the project's group under the pointer, and which half of it. */
  const place = (event: DragEvent<HTMLElement>): Over | null => {
    if (!dragged) return null;
    const attribute = dragged.kind === 'project' ? 'project' : 'row';
    const node = (event.target as Element).closest<HTMLElement>(
      dragged.kind === 'project' ? '[data-project]' : '[data-pinned] [data-row]',
    );
    const id = node?.dataset[attribute];
    if (!node || !id || id === dragged.id) return null;
    const { top, height } = node.getBoundingClientRect();
    return { id, after: event.clientY > top + height / 2 };
  };
  const aim = (next: Over | null) => {
    if (next?.id !== over?.id || next?.after !== over?.after) setOver(next);
  };
  const placeProject = (id: string, to: Over | null) => {
    const shown = sections.flatMap((section) => section.projectId ?? []);
    if (to) table.placeProject(id, to, shown);
  };

  const dragOver = useStable((event: globalThis.DragEvent) => {
    const list = scroller?.current;
    if (!dragged || !list) return;
    event.preventDefault();
    // Without it iOS shows the green plus of a copy.
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    const by = edgeScroll(event.clientY, inSight(list), event.timeStamp - scrolled.current);
    // Less than a pixel is left for the next time.
    if (by === 0 || Math.abs(by) >= 1) {
      scrolled.current = event.timeStamp;
      list.scrollTop += Math.trunc(by);
    }
    aim(nearestPlace(projectsIn(list), event.clientY, dragged.id));
  });
  const drop = useStable((event: globalThis.DragEvent) => {
    const list = scroller?.current;
    if (!dragged || !list) return;
    event.preventDefault();
    placeProject(dragged.id, nearestPlace(projectsIn(list), event.clientY, dragged.id));
    stop();
  });
  const byFinger = scroller !== undefined && dragged !== null;
  useEffect(() => {
    if (!byFinger) return;
    document.addEventListener('dragover', dragOver);
    document.addEventListener('drop', drop);
    return () => {
      document.removeEventListener('dragover', dragOver);
      document.removeEventListener('drop', drop);
    };
  }, [byFinger, dragOver, drop]);
  // Another finger has grouped the list by state meanwhile: nothing is told of the end once the dragged node is gone.
  const gone = byFinger && !sections.some(({ projectId }) => projectId === dragged.id);
  const stopGone = useStable(stop);
  useEffect(() => {
    if (gone) stopGone();
  }, [gone, stopGone]);

  return {
    moving: dragged?.id ?? null,
    over,
    zone: dragged?.kind === 'row' && !anyPinned,
    row: (id: string) => start({ kind: 'row', id }),
    project: (id: string, name: string) => start({ kind: 'project', id }, name),
    list: scroller
      ? { onDragEnd: stop }
      : {
          onDragOver: (event: DragEvent<HTMLElement>) => {
            if (!dragged) return;
            event.preventDefault();
            aim(place(event));
          },
          onDrop: (event: DragEvent<HTMLElement>) => {
            if (!dragged) return;
            event.preventDefault();
            const to = place(event);
            const target = event.target as Element;
            release();
            if (dragged.kind === 'project') placeProject(dragged.id, to);
            else if (to) table.pin(dragged.id, to);
            // On 固定 itself or where that will be: first. On the row's own place: nothing. Elsewhere: out of it.
            else if (target.closest('[data-zone]')) table.pin(dragged.id);
            else if (target.closest('[data-pinned]')) {
              const first = table.layout.pinned.find((id) => id !== dragged.id);
              const own = target.closest<HTMLElement>('[data-row]')?.dataset.row === dragged.id;
              if (!own) table.pin(dragged.id, first ? { id: first, after: false } : null);
            } else table.unpin(dragged.id);
            stop();
          },
          onDragEnd: stop,
        },
  };
}

/** The project's name above the finger: iOS shrinks a picture as wide as the row until it cannot be read. */
function lift(list: HTMLElement, name: string, data: DataTransfer) {
  const picture = document.createElement('div');
  picture.className = 'ph-lift';
  picture.textContent = name;
  // In the list, where the colours are.
  list.append(picture);
  data.setDragImage(picture, picture.offsetWidth / 2, picture.offsetHeight + 12);
  // The browser takes its picture first.
  setTimeout(() => picture.remove());
}

/** The part of the phone's list that the bar at the bottom leaves free. */
function inSight(list: HTMLElement) {
  const { top, bottom } = list.getBoundingClientRect();
  return { top, bottom: bottom - Number.parseFloat(getComputedStyle(list).paddingBottom) };
}

function projectsIn(list: HTMLElement) {
  return [...list.querySelectorAll<HTMLElement>('[data-project]')].map((node) => {
    const { top, bottom } = node.getBoundingClientRect();
    return { id: node.dataset.project!, top, bottom };
  });
}
