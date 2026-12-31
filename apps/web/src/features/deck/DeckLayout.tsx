import { ChevronLeft, PanelRightClose, PanelRightOpen, Settings } from 'lucide-react';
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { useGoingTo } from '@/app/coordinator-switch.ts';
import { useEntryScroll } from '@/app/entry-memory.ts';
import { paths } from '@/app/paths.ts';
import { useWidth } from '@/components/use-width.ts';
import { CoordinatorFrame, usePhone } from '@/features/coordinator/CoordinatorFrame.tsx';
import { HoverTip } from '@/features/coordinator/HoverTip.tsx';
import { statsFolded } from '@/lib/deck-shell.ts';
import { FROM_LIST } from '@/lib/project-management.ts';
import '@/features/coordinator/coordinator.css';
import './deck.css';

interface LayoutProps {
  /** The project the page is of; null: the home page, of every one. */
  scope: string | null;
  name: string;
  detail?: string;
  /** It is there, with settings of its own. */
  settled?: boolean;
  stats: ReactNode;
  children: ReactNode;
  drawer: ReactNode;
}

/**
 * The home page and a project's own: the composer with the Issues, and beside them the numbers. On a phone all of it
 * in one column, which scrolls as a whole.
 */
export function DeckLayout({ scope, name, detail, settled, stats, children, drawer }: LayoutProps) {
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const phone = usePhone();
  const width = useWidth(root) ?? window.innerWidth;
  const folded = !phone && statsFolded(width);
  const [raised, setRaised] = useState(false);
  const shown = !folded || raised;
  const leaving = useGoingTo() !== undefined;
  const scroll = useRef<HTMLDivElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const openButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const last = useRef(shown);
  useEntryScroll(scroll, 'deck-right-' + scope);
  useEntryScroll(page, 'deck-page-' + scope);
  useLayoutEffect(() => {
    if (!folded) setRaised(false);
  }, [folded]);
  // The button pressed is gone: the focus is on the one that takes it back.
  useLayoutEffect(() => {
    if (last.current !== shown && document.activeElement === document.body)
      (shown ? closeButton : openButton).current?.focus({ preventScroll: true });
    last.current = shown;
  }, [shown]);

  return (
    <CoordinatorFrame>
      <div
        ref={setRoot}
        className={phone ? 'crd dk of-phone' : folded ? 'crd dk folded' : 'crd dk'}
        data-leaving={leaving ? '' : undefined}
        inert={leaving}
        onKeyDown={(event) => {
          if (!raised || event.key !== 'Escape' || event.defaultPrevented) return;
          event.stopPropagation();
          setRaised(false);
        }}
      >
        <div ref={page} className="dk-page" inert={phone && !!drawer}>
          <main className="dk-center" inert={raised}>
            <div className="dk-content" inert={!!drawer}>
              <header className={scope === null ? 'dk-head of-home' : 'dk-head'}>
                {scope !== null && (
                  <HoverTip tip="回到项目列表" named>
                    <Link to={paths.projects()} aria-label="回到项目列表">
                      <ChevronLeft aria-hidden size={18} />
                    </Link>
                  </HoverTip>
                )}
                <h1 title={name}>{name}</h1>
                <span title={detail} className="dk-location">
                  {detail}
                </span>
                {phone && settled && scope !== null && (
                  <Link to={paths.projectSettings(scope)} state={FROM_LIST} aria-label="这个项目的设置">
                    <Settings aria-hidden size={19} />
                  </Link>
                )}
              </header>
              {children}
            </div>
            {!phone && drawer}
          </main>
          <div className="dk-right">
            {!shown && (
              <HoverTip tip="展开统计" named>
                <button ref={openButton} className="dk-rail" aria-label="展开统计" onClick={() => setRaised(true)}>
                  <PanelRightOpen aria-hidden size={16} />
                </button>
              </HoverTip>
            )}
            <aside aria-label="统计" className="dk-panel" inert={!shown} data-raised={raised || undefined}>
              <header className="dk-head">
                <h2>统计</h2>
                {folded && (
                  <HoverTip tip="收起统计" named>
                    <button ref={closeButton} aria-label="收起统计" onClick={() => setRaised(false)}>
                      <PanelRightClose aria-hidden size={16} />
                    </button>
                  </HoverTip>
                )}
              </header>
              <div className="dk-scroll" ref={scroll}>
                {stats}
              </div>
            </aside>
          </div>
        </div>
        {phone && drawer}
        {raised && (
          <button type="button" className="dk-shade" tabIndex={-1} aria-label="收起统计" onClick={() => setRaised(false)} />
        )}
      </div>
    </CoordinatorFrame>
  );
}
