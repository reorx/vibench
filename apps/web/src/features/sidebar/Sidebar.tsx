import { Box, House, SquarePen } from 'lucide-react';
import { type RefObject, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, matchPath, useLocation, useNavigation } from 'react-router';
import { useCoordinatorPrefetch } from '@/app/coordinator-prefetch.ts';
import { paths } from '@/app/paths.ts';
import { useDeckAttention, useDeckCoordinators } from '@/app/queries.ts';
import { AppName } from '@/app/WindowStrip.tsx';
import { Grip } from '@/components/Grip.tsx';
import { useCloseOver, useNewCoordinator } from '@/features/cmd-bar/page-shell.ts';
import { usePlace } from '@/features/cmd-bar/place.ts';
import { HoverTip } from '@/features/coordinator/HoverTip.tsx';
import { useStable } from '@/features/coordinator/stable.ts';
import { MainMenu, MenuChips } from '@/features/deck/DeckHeader.tsx';
import { useNow } from '@/features/workbench/use-now.ts';
import { SIDE_WIDTH } from '@/lib/sidebar-list.ts';
import { coordinatorModes, waitModes } from '@/lib/sidebar-words.ts';
import '@/features/coordinator/coordinator.css';
import '@/features/deck/deck.css';
import './sidebar.css';
import { CoordinatorTab } from './CoordinatorTab.tsx';
import { Count, Modes } from './parts.tsx';
import { useRowCards } from './RowCard.tsx';
import { SidebarContext, type SidebarShared } from './sidebar-context.ts';
import { useSidebarView } from './use-sidebar-view.ts';
import { ViewerLayerContext } from './viewer-layer.ts';
import { WaitTab } from './WaitTab.tsx';

const PAGES = [
  { name: '首页', to: paths.deck(), Icon: House, on: (path: string) => path === '/' },
  { name: '项目', to: paths.projects(), Icon: Box, on: (path: string) => matchPath('/projects/*', path) !== null },
];

/**
 * On the left of every main page on a desktop, the same one all along (MainLayout.tsx): the home page, the projects,
 * and every Coordinator or everything that waits for the user. One thing is lit in it: what the right side shows, or
 * is about to.
 */
export function Sidebar() {
  const [view, change] = useSidebarView();
  const [width, setWidth] = useState(view.width);
  const beside = useContext(ViewerLayerContext)?.beside;
  useLayoutEffect(() => beside?.(view.width), [beside, view.width]);
  const sidebar = useRef<HTMLElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [over, setOver] = useState<HTMLDivElement | null>(null);
  const cards = useRowCards(sidebar);
  const coordinators = useDeckCoordinators(null);
  const attention = useDeckAttention(null);
  const { link } = usePlace();
  const begin = useStable(useNewCoordinator());
  const uncover = useCloseOver();
  const prefetch = useCoordinatorPrefetch();
  const minute = useNow();
  const here = useLocation();
  const next = useNavigation().location;
  const { pathname, search } = next ?? here;
  const current = matchPath('/coordinators/:id', pathname)?.params.id;
  const { tab } = view;
  const waits = attention.data?.rows.length ?? 0;
  const moving = next !== undefined;
  const shared = useMemo<SidebarShared>(
    () => ({
      phone: false,
      current,
      search: new URLSearchParams(search),
      moving,
      link,
      uncover,
      prefetch,
      now: new Date(minute),
      cards,
      over,
      begin,
    }),
    [current, search, moving, link, uncover, prefetch, minute, cards, over, begin],
  );
  const { coordinators: byCoordinator, waits: byWait } = view;
  const seen = [tab, byCoordinator.group, byCoordinator.order, byWait.group, byWait.order].join();
  useListScroll(list, {
    tab,
    lit: `${current ?? ''} ${search} ${coordinators.data !== undefined} ${attention.data !== undefined}`,
    seen,
  });

  return (
    <SidebarContext value={shared}>
      <aside ref={sidebar} className="crd dk sb" aria-label="侧栏" style={{ width }}>
        <AppName />
        <nav className="sb-top" aria-label="页面">
          {PAGES.map(({ name, to, Icon, on }) => (
            <HoverTip key={name} tip={name} named>
              <Link
                to={to}
                className={on(pathname) ? 'sb-nv on' : 'sb-nv'}
                aria-label={name}
                aria-current={on(pathname) ? 'page' : undefined}
              >
                <Icon aria-hidden size={16} />
              </Link>
            </HoverTip>
          ))}
          <span className="grow" />
          <HoverTip tip="新开一个 Coordinator" named>
            <button
              type="button"
              className="sb-ib"
              aria-label="新开一个 Coordinator"
              onClick={(event) => begin(event.currentTarget)}
            >
              <SquarePen aria-hidden size={16} />
            </button>
          </HoverTip>
          <MainMenu look="sb-ib" />
        </nav>
        <div className="sb-tabs">
          <div className="f" role="tablist" aria-label="列表">
            {(
              [
                ['coordinators', 'Coordinators'],
                ['waits', '待处理'],
              ] as const
            ).map(([key, name]) => (
              <button
                key={key}
                type="button"
                role="tab"
                id={`sb-tab-${key}`}
                aria-controls="sb-list"
                aria-selected={tab === key}
                className="sb-tab"
                onClick={() => {
                  change({ tab: key });
                  // Also when it is the one open.
                  if (key === 'waits') list.current?.scrollTo({ top: 0 });
                }}
              >
                {name}
                {key === 'waits' && <Count n={waits} />}
              </button>
            ))}
          </div>
          <span className="grow" />
          {tab === 'coordinators' ? (
            <Modes modes={coordinatorModes(view.coordinators)} change={(next) => change({ coordinators: next })} />
          ) : (
            <Modes modes={waitModes(view.waits)} change={(next) => change({ waits: next })} />
          )}
        </div>
        <div
          ref={list}
          id="sb-list"
          role="tabpanel"
          aria-labelledby={`sb-tab-${tab}`}
          className="sb-list"
          onScroll={cards.hide}
        >
          {tab === 'coordinators' ? (
            <CoordinatorTab
              view={byCoordinator}
              change={(next) => change({ coordinators: next })}
              query={coordinators}
              attention={attention}
              list={list}
            />
          ) : (
            <WaitTab view={byWait} query={attention} list={list} />
          )}
        </div>
        <div className="sb-foot">
          <MenuChips />
        </div>
        <Grip
          name="侧栏的宽度"
          className="sb-grip"
          width={width}
          {...SIDE_WIDTH}
          change={setWidth}
          keep={(next) => {
            setWidth(next);
            change({ width: next });
          }}
        />
        <div ref={setOver} className="crd dk" style={{ display: 'contents' }} />
      </aside>
    </SidebarContext>
  );
}

/**
 * Both lists are read from the top each time they are opened. In Coordinators the row that is lit is brought into sight
 * then, and when that changes: no further than it takes, so not at all for one the top shows. 待处理 never scrolls to it:
 * what matters there is at the top.
 */
function useListScroll(
  list: RefObject<HTMLElement | null>,
  { tab, lit, seen }: { tab: string; lit: string; seen: string },
) {
  const modes = useRef(seen);
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = 0;
  }, [list, tab]);
  useLayoutEffect(() => {
    const element = list.current;
    if (!element) return;
    // Put in another order, the list is read from its top.
    if (modes.current !== seen && modes.current.split(',')[0] === seen.split(',')[0]) element.scrollTop = 0;
    modes.current = seen;
    if (tab === 'coordinators') element.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
  }, [list, tab, lit, seen]);
  // A line that comes in the foot takes its room from the list: a row that was in sight stays in sight.
  useLayoutEffect(() => {
    const element = list.current;
    if (!element || tab !== 'coordinators') return;
    let height = element.clientHeight;
    const watch = new ResizeObserver(() => {
      const was = height;
      height = element.clientHeight;
      const row = element.querySelector('[aria-current]');
      if (!row || height >= was) return;
      const bottom = row.getBoundingClientRect().bottom - element.getBoundingClientRect().top;
      if (bottom > 0 && bottom <= was) row.scrollIntoView({ block: 'nearest' });
    });
    watch.observe(element);
    return () => watch.disconnect();
  }, [list, tab]);
}
