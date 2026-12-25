import { type ReactNode, type RefObject, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { matchPath, useLocation, useNavigate, useNavigation } from 'react-router';
import { pageCode } from '@/app/first-reads.ts';
import { ShortcutScope, useShortcut } from '@/app/shortcuts.tsx';
import { AccountMenuContext } from '@/components/app-header.tsx';
import { usePhone } from '@/features/coordinator/CoordinatorFrame.tsx';
import { useStable } from '@/features/coordinator/stable.ts';
import type { NarrowList } from '@/features/deck/sections.ts';
import type { BarMode } from '@/lib/cmd-bar.ts';
import { PageShellContext, type PageShellHandle } from './page-shell.ts';
import { usePlace } from './place.ts';

const layerCode = pageCode(() => import('./layers.ts'));
type Layers = NonNullable<typeof layerCode.here>;

export type BarLink = Pick<ReturnType<NarrowList['link']>, 'to' | 'state' | 'replace'> & {
  /** The Coordinator it leads to, where the user goes there to write to it. */
  writeTo?: string;
};

const focused = () => (document.activeElement instanceof HTMLElement ? document.activeElement : null);

function focusAgain(node: HTMLElement | null): void {
  if (node?.isConnected && node !== document.body) node.focus({ preventScroll: true });
}

/**
 * Around every page of the new interface: its keys, the command bar and 新建 Coordinator, which open over whichever
 * page is there (kb/docs/web/home-and-projects.md「快捷键和 cmd bar」). Neither key nor bar on the phone or in the
 * setup guide.
 */
export function PageShell({ children }: { children: ReactNode }) {
  const phone = usePhone();
  const navigate = useNavigate();
  const here = useLocation().pathname;
  // On the way to a Coordinator the page before is still there (app/coordinator-switch.ts): the keys are the next one's.
  const pathname = useNavigation().location?.pathname ?? here;
  const on = !phone && !matchPath('/welcome', pathname);
  const menu = useContext(AccountMenuContext);

  // Both are open at the address they were opened at: going elsewhere closes them.
  const [barAt, setBar] = useState<{ mode: BarMode; at: string } | null>(null);
  const [startAt, setStart] = useState<string | null>(null);
  const bar = on && barAt?.at === pathname ? barAt.mode : null;
  const starting = startAt === pathname;
  // Where the focus was before the bar, and before the dialog.
  const before = useRef<HTMLElement | null>(null);
  const opener = useRef<HTMLElement | null>(null);

  const layers = useLayers(on, bar !== null || starting);
  const [over] = useState(() => new Set<() => void>());
  const [writing] = useState<PageShellHandle['writing']>(() => ({ to: null, here: null }));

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
  const start = useStable((from: HTMLElement | null) => {
    opener.current = from;
    setStart(pathname);
  });
  const closeStart = useStable(() => setStart(null));

  const go = useStable(({ to, state, replace, writeTo }: BarLink) => {
    writing.to = writeTo ?? null;
    flushSync(() => {
      setBar(null);
      setStart(null);
      for (const close of over) close();
    });
    focusBefore();
    // The layers give the focus back in a timeout of their own. The page gone to has it after them.
    setTimeout(() => void navigate(to, { state, replace }));
  });

  const handle = useMemo(() => ({ start, layers: over, writing }), [start, over, writing]);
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
      {layers && starting && <Starting Dialog={layers.StartDialog} opener={opener} close={closeStart} go={go} />}
      {layers && bar && <layers.CmdBar key={bar} mode={bar} close={closeBar} stay={stay} go={go} starting={starting} />}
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
  opener,
  close,
  go,
}: {
  Dialog: Layers['StartDialog'];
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
  return <Dialog projectId={place.projectId} opener={opener} onClose={close} onStarted={(id) => go(place.link(id))} />;
}
