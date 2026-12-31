import { type ReactNode, type RefObject, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { matchPath, useLocation, useNavigate, useNavigation } from 'react-router';
import { pageCode } from '@/app/first-reads.ts';
import { paths } from '@/app/paths.ts';
import { ShortcutScope, useShortcut } from '@/app/shortcuts.tsx';
import { useRecent } from '@/app/use-recent.ts';
import { AccountMenuContext } from '@/components/app-header.tsx';
import { usePhone } from '@/features/coordinator/CoordinatorFrame.tsx';
import { useStable } from '@/features/coordinator/stable.ts';
import type { CoordinatorLink } from '@/features/deck/sections.ts';
import type { BarMode } from '@/lib/cmd-bar.ts';
import { opensOver, readVisits } from '@/lib/recent-coordinators.ts';
import { PageShellContext, type PageShellHandle } from './page-shell.ts';
import { usePlace } from './place.ts';
import { RecentSwitcher } from './RecentSwitcher.tsx';

const pageOf = (pathname: string) => matchPath('/coordinators/:id', pathname)?.params.id ?? null;

const layerCode = pageCode(() => import('./layers.ts'));
type Layers = NonNullable<typeof layerCode.here>;

export type BarLink = Pick<ReturnType<CoordinatorLink>, 'to' | 'state' | 'replace'> & {
  /** The Coordinator it leads to, where the user goes there to write to it. */
  writeTo?: string;
};

const focused = () => (document.activeElement instanceof HTMLElement ? document.activeElement : null);

function focusAgain(node: HTMLElement | null): void {
  if (node?.isConnected && node !== document.body) node.focus({ preventScroll: true });
}

/**
 * Around every page of the new interface: its keys, the command bar and 新开一个 Coordinator, which open over whichever
 * page is there (kb/docs/web/home-and-projects.md「快捷键和 cmd bar」), and the switcher to the Coordinators looked at
 * last. None of them on the phone or in the setup guide.
 */
export function PageShell({ children }: { children: ReactNode }) {
  const phone = usePhone();
  const navigate = useNavigate();
  const { pathname: here, search } = useLocation();
  // On the way to a Coordinator the page before is still there (app/coordinator-switch.ts): the keys are the next one's.
  const pathname = useNavigation().location?.pathname ?? here;
  const guide = matchPath('/welcome', pathname) !== null;
  const on = !phone && !guide;
  const menu = useContext(AccountMenuContext);

  // Both are open at the address they were opened at: going elsewhere closes them.
  const [barAt, setBar] = useState<{ mode: BarMode; at: string } | null>(null);
  const [startAt, setStart] = useState<{ at: string; projectId?: string } | null>(null);
  const bar = on && barAt?.at === pathname ? barAt.mode : null;
  const starting = startAt?.at === pathname;
  // Where the focus was before the bar, and before the dialog.
  const before = useRef<HTMLElement | null>(null);
  const opener = useRef<HTMLElement | null>(null);

  const layers = useLayers(!guide, bar !== null || starting);
  const [over] = useState(() => new Set<(destination?: string | null) => void>());
  const [composer] = useState<PageShellHandle['composer']>(() => ({ here: null }));
  const [writing] = useState<PageShellHandle['writing']>(() => ({ to: null, here: null }));
  const [back] = useState<PageShellHandle['back']>(() => ({ id: null, held: null }));
  const [kept] = useState(() => new Map<string, string>());
  const recent = useRecent(pageOf(here), search);
  const { link } = usePlace();

  const focusBefore = () => {
    focusAgain(before.current);
    before.current = null;
  };
  const closeBar = useStable(() => {
    // Gone before the focus goes back: while it is there it keeps the focus to itself.
    flushSync(() => setBar(null));
    focusBefore();
  });
  /** The Coordinator chosen is the one open. */
  const stay = useStable(({ writeTo }: BarLink) => {
    closeBar();
    // A dialog over the page keeps the focus.
    if (writeTo && over.size === 0 && !starting) writing.here?.();
  });
  const toggle = (mode: BarMode) => () => {
    if (bar === mode) {
      closeBar();
      // Pressed twice, ⌘L is the browser's: the address bar has no other key as near.
      return mode !== 'coordinators';
    }
    if (bar === null) before.current = focused();
    menu?.setOpen(false);
    setBar({ mode, at: pathname });
    return true;
  };
  const start = useStable((from: HTMLElement | null, projectId?: string) => {
    opener.current = from;
    setStart({ at: pathname, projectId });
  });
  const closeStart = useStable(() => setStart(null));

  const go = useStable(({ to, state, replace, writeTo }: BarLink) => {
    writing.to = writeTo ?? null;
    recent.leave();
    flushSync(() => {
      setBar(null);
      setStart(null);
      for (const close of over) close(pageOf(typeof to === 'string' ? to.split('?')[0]! : (to.pathname ?? '')));
    });
    focusBefore();
    // The layers give the focus back in a timeout of their own. The page gone to has it after them.
    setTimeout(() => void navigate(to, { state, replace }));
  });

  /** All three lists return to the address held by this tab first. */
  const goBack = useStable((id: string, sidebar = false) => {
    const search = kept.get(id) ?? readVisits(window).find((visit) => visit.id === id)?.search ?? '';
    const held = recent.held(id);
    Object.assign(back, { id, held });
    const to = paths.coordinator(id) + (search && `?${search}`);
    if (sidebar) {
      recent.leave();
      const { state, replace } = link(id);
      void navigate(to, { state, replace });
    } else go({ ...link(id), to, writeTo: held || opensOver(search) ? undefined : id });
  });
  const fromBar = useStable((choice: BarLink) => {
    if (choice.writeTo) goBack(choice.writeTo);
    else go(choice);
  });
  const clear = useStable(() => {
    menu?.setOpen(false);
    if (bar !== null) closeBar();
  });

  const handle = useMemo(
    () => ({ start, composer, layers: over, writing, recent, back, kept, goBack }),
    [start, composer, over, writing, recent, back, kept, goBack],
  );
  return (
    <ShortcutScope
      on={on}
      base={{
        l: toggle('coordinators'),
        k: toggle('attention'),
        p: toggle('projects'),
        o: () => {
          if (starting) closeStart();
          else start(focused());
          return true;
        },
      }}
    >
      <PageShellContext value={handle}>{children}</PageShellContext>
      {layers && starting && (
        <Starting
          Dialog={layers.StartDialog}
          projectId={startAt?.projectId}
          opener={opener}
          close={closeStart}
          go={go}
        />
      )}
      {layers && bar && (
        <layers.CmdBar key={bar} mode={bar} close={closeBar} stay={stay} go={fromBar} starting={starting} />
      )}
      {on && <RecentSwitcher View={layers?.Switcher} current={pageOf(pathname)} opening={clear} go={goBack} />}
    </ShortcutScope>
  );
}

/** The code of what opens over the page: asked for ahead, and again by what needs it if that failed. */
function useLayers(ahead: boolean, needed: boolean): Layers | undefined {
  const [layers, setLayers] = useState(layerCode.here);
  useEffect(() => {
    if (layers || (!ahead && !needed)) return;
    layerCode().then(setLayers, () => undefined);
  }, [layers, ahead, needed]);
  return layers;
}

function Starting({
  Dialog,
  projectId,
  opener,
  close,
  go,
}: {
  Dialog: Layers['StartDialog'];
  /** Asked for in this project, whichever page is under it. */
  projectId: string | undefined;
  opener: RefObject<HTMLElement | null>;
  close: () => void;
  go: (link: BarLink) => void;
}) {
  const place = usePlace();
  // On a work page the messages are searched instead: the page under it answers next.
  const search = () => {
    // The search takes the focus: not back to what opened this.
    opener.current = null;
    flushSync(close);
    return false;
  };
  useShortcut('f', search, place.coordinatorId !== null);
  return (
    <Dialog
      projectId={projectId ?? place.projectId}
      opener={opener}
      onClose={close}
      onStarted={(id) => go(place.link(id))}
    />
  );
}
