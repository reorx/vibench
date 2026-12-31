import { Box, House, Inbox, SquarePen, Waypoints } from 'lucide-react';
import { type RefObject, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, matchPath, useLocation, useNavigate, useNavigation, useSearchParams } from 'react-router';
import { useContentShown } from '@/app/content-shown.ts';
import { useCoordinatorPrefetch } from '@/app/coordinator-prefetch.ts';
import { paths } from '@/app/paths.ts';
import { useDeckAttention, useDeckCoordinators, useDeckProjects } from '@/app/queries.ts';
import { useKeyboardInset } from '@/components/use-keyboard-inset.ts';
import { useNewCoordinator } from '@/features/cmd-bar/page-shell.ts';
import { useStable } from '@/features/coordinator/stable.ts';
import { deckCoordinatorLink } from '@/features/deck/coordinator-link.ts';
import { MainMenu, MenuChips } from '@/features/deck/DeckHeader.tsx';
import { NoProject } from '@/features/deck/NoProject.tsx';
import { FolderPicker } from '@/features/folder-picker/FolderPicker.tsx';
import { useNow } from '@/features/workbench/use-now.ts';
import { type SidebarView, withoutPhoneShell } from '@/lib/sidebar-list.ts';
import { coordinatorModes, type ModeButton, waitModes } from '@/lib/sidebar-words.ts';
import '@/features/coordinator/coordinator.css';
import '@/features/deck/deck.css';
import './sidebar.css';
import { CoordinatorTab } from './CoordinatorTab.tsx';
import { FetchingLine } from './FetchingLine.tsx';
import { Count, ModeGlyph } from './parts.tsx';
import { NO_CARDS } from './RowCard.tsx';
import { SidebarContext, type SidebarShared } from './sidebar-context.ts';
import { SidebarTimer } from './timers.ts';
import { useSidebarView } from './use-sidebar-view.ts';
import { WaitTab } from './WaitTab.tsx';

const PAGES = [
  { name: '首页', to: paths.phoneHome(), Icon: House, on: (path: string) => path === paths.phoneHome() },
  { name: '项目', to: paths.projects(), Icon: Box, on: (path: string) => matchPath('/projects/*', path) !== null },
];
const TABS = [
  { key: 'coordinators', name: 'Coordinators', Icon: Waypoints },
  { key: 'waits', name: '待处理', Icon: Inbox },
] as const;
type Tab = SidebarView['tab'];

/** How far each list was scrolled when it was left. */
type Left = RefObject<Partial<Record<Tab, number>>>;

/**
 * Around the main pages of a phone (MainLayout.tsx): the pages at the top, and below, where the thumb is, the two lists
 * the desktop has at its left. At `/` the lists are the page. A Coordinator's page and a project's settings have the
 * screen to themselves.
 */
export function PhoneShell() {
  const { pathname } = useLocation();
  const left: Left = useRef({});
  return withoutPhoneShell(pathname) ? null : <Shell left={left} />;
}

function Shell({ left }: { left: Left }) {
  const [view, change] = useSidebarView();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const begin = useNewCoordinator();
  const list = useRef<HTMLDivElement>(null);
  const waits = useDeckAttention(null).data?.rows.length ?? 0;
  const { note, say } = useNote();
  // The keyboard takes the lower half: what is written there needs the rest.
  const typing = useKeyboardInset() > 0;
  const home = pathname === paths.coordinators();
  const choose = (tab: Tab) => {
    // 待处理 is read from its top each time it is pressed; going back to it finds it where it was.
    if (tab === 'waits') left.current.waits = 0;
    if (!home) void navigate(paths.coordinators());
    else if (view.tab === tab) return list.current?.scrollTo({ top: 0, behavior: 'smooth' });
    change({ tab });
  };
  const turn =
    <View,>(modes: (view: View) => ModeButton<View>[], at: number, keep: (view: View) => void) =>
    (next: View) => {
      keep(next);
      say(modes(next)[at]!.name);
      list.current?.scrollTo({ top: 0 });
    };
  return (
    <>
      <nav className="crd dk sb ph-top" aria-label="页面">
        {PAGES.map(({ name, to, Icon, on }) => (
          <Link
            key={name}
            to={to}
            className={on(pathname) ? 'sb-nv on' : 'sb-nv'}
            aria-label={name}
            aria-current={on(pathname) ? 'page' : undefined}
          >
            <Icon aria-hidden size={21} />
          </Link>
        ))}
        <span className="grow" />
        <button
          type="button"
          className="sb-ib"
          aria-label="新开一个 Coordinator"
          onClick={(event) => begin(event.currentTarget)}
        >
          <SquarePen aria-hidden size={20} />
        </button>
        <MainMenu look="sb-ib" size={20} />
      </nav>
      <div className="crd dk sb ph-chips">
        <MenuChips />
      </div>
      {home && <Lists view={view} change={change} list={list} left={left} />}
      {!typing && (
        <div className="crd dk sb ph-bot">
          <div className="ph-tabs" role="tablist" aria-label="列表">
            {TABS.map(({ key, name, Icon }) => (
              <button
                key={key}
                type="button"
                role="tab"
                id={`ph-tab-${key}`}
                aria-controls="ph-list"
                aria-selected={home && view.tab === key}
                onClick={() => choose(key)}
              >
                <span className="ph-ic">
                  <Icon aria-hidden size={21} />
                  {key === 'waits' && <Count n={waits} />}
                </span>
                <span>{name}</span>
              </button>
            ))}
          </div>
          {home &&
            (view.tab === 'coordinators'
              ? coordinatorModes(view.coordinators).map((mode, at) => (
                  <Round
                    key={at}
                    mode={mode}
                    change={turn(coordinatorModes, at, (coordinators) => change({ coordinators }))}
                  />
                ))
              : waitModes(view.waits).map((mode, at) => (
                  <Round key={at} mode={mode} change={turn(waitModes, at, (waits) => change({ waits }))} />
                )))}
        </div>
      )}
      <p className="ph-note" role="status">
        {note && <span>{note}</span>}
      </p>
    </>
  );
}

function Round<View>({ mode: { icon, tip, next }, change }: { mode: ModeButton<View>; change: (view: View) => void }) {
  return (
    <button type="button" className="ph-rd" aria-label={tip} onClick={() => change(next)}>
      <ModeGlyph icon={icon} size={20} />
    </button>
  );
}

const NOTE_MS = 2000;

/** A few words over the bar, gone by themselves. */
function useNote() {
  const schedule = useContext(SidebarTimer);
  const [note, setNote] = useState<{ words: string } | null>(null);
  useEffect(() => (note ? schedule(() => setNote(null), NOTE_MS) : undefined), [note, schedule]);
  return { note: note?.words, say: (words: string) => setNote({ words }) };
}

function Lists({
  view,
  change,
  list,
  left,
}: {
  view: SidebarView;
  change: (change: Partial<SidebarView>) => void;
  list: RefObject<HTMLDivElement | null>;
  left: Left;
}) {
  const { tab } = view;
  const coordinators = useDeckCoordinators(null);
  const attention = useDeckAttention(null);
  const projects = useDeckProjects();
  useContentShown(coordinators.data !== undefined);
  const [over, setOver] = useState<HTMLDivElement | null>(null);
  const prefetch = useCoordinatorPrefetch();
  const start = useStable(useNewCoordinator());
  const minute = useNow();
  // Pressed, and its page on the way.
  const next = useNavigation().location;
  const shared = useMemo<SidebarShared>(
    () => ({
      phone: true,
      current: next && matchPath('/coordinators/:id', next.pathname)?.params.id,
      search: new URLSearchParams(next?.search),
      moving: next !== undefined,
      uncover: () => {},
      link: (id, target, round) => {
        const { state, ...link } = deckCoordinatorLink(id, null, target);
        return { ...link, state: round ? { ...state, round } : state };
      },
      prefetch,
      now: new Date(minute),
      cards: NO_CARDS,
      over,
      begin: start,
    }),
    [next, prefetch, minute, over, start],
  );
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = left.current[tab] ?? 0;
  }, [list, left, tab]);
  const none = projects.data?.rows.length === 0 && !projects.isFetching && !coordinators.data?.rows.length;
  const ask = useAsked(start);
  return (
    <SidebarContext value={shared}>
      <FetchingLine tab={tab} />
      <div
        ref={list}
        id="ph-list"
        role="tabpanel"
        aria-labelledby={`ph-tab-${tab}`}
        className="crd dk sb sb-list ph-list"
        onScroll={(event) => {
          left.current[tab] = event.currentTarget.scrollTop;
        }}
      >
        {none ? (
          <NoProject add={ask.add} />
        ) : tab === 'coordinators' ? (
          <CoordinatorTab
            view={view.coordinators}
            change={(coordinators) => change({ coordinators })}
            query={coordinators}
            attention={attention}
            list={list}
          />
        ) : (
          <WaitTab view={view.waits} query={attention} list={list} />
        )}
      </div>
      <div ref={setOver} className="crd dk" style={{ display: 'contents' }} />
      {ask.picker}
    </SidebarContext>
  );
}

/** What the address asks for, from another page: a new Coordinator (`?new=1`), a new project (`?add=1`). */
function useAsked(start: ReturnType<typeof useNewCoordinator>) {
  const navigate = useNavigate();
  const [search, setSearch] = useSearchParams();
  const [adding, setAdding] = useState(false);
  const without = (key: string) => {
    if (!search.has(key)) return;
    const next = new URLSearchParams(search);
    next.delete(key);
    void setSearch(next, { replace: true });
  };
  const wanted = search.get('new') === '1';
  useEffect(() => {
    if (!wanted) return;
    start(null);
    without('new');
  });
  return {
    add: () => setAdding(true),
    picker: (adding || search.get('add') === '1') && (
      <FolderPicker
        purpose={{ kind: 'add' }}
        onClose={() => {
          setAdding(false);
          without('add');
        }}
        onDone={(id) => {
          setAdding(false);
          void navigate(paths.deck(id));
        }}
      />
    ),
  };
}
