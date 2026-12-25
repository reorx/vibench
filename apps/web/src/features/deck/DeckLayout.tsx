import { House, PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen } from 'lucide-react';
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { useGoingTo } from '@/app/coordinator-switch.ts';
import { useEntryScroll, useEntryState } from '@/app/entry-memory.ts';
import { paths } from '@/app/paths.ts';
import { useWidth } from '@/components/use-width.ts';
import { CoordinatorFrame } from '@/features/coordinator/CoordinatorFrame.tsx';
import { deckColumns, oneSide, rail } from '@/lib/deck-shell.ts';
import '@/features/coordinator/coordinator.css';
import './deck.css';

export type Side = 'left' | 'right';

interface LayoutProps {
  scope: string | null;
  left: ReactNode;
  right: ReactNode;
  children: ReactNode;
  drawer: ReactNode;
  overlay: Side | null;
  onOverlay: (side: Side | null) => void;
}

export function DeckLayout({ scope, left, right, children, drawer, overlay, onOverlay }: LayoutProps) {
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const [folded, setFolded] = useEntryState('deck-folded-' + scope, false);
  const width = useWidth(root) ?? window.innerWidth;
  const columns = deckColumns(width, folded);
  const raised = overlay && columns[overlay] === rail ? overlay : null;
  const close = () => onOverlay(null);
  const leaving = useGoingTo() !== undefined;
  useLayoutEffect(() => {
    if (overlay && !raised) onOverlay(null);
  }, [overlay, raised, onOverlay]);

  return (
    <CoordinatorFrame>
      <div
        ref={setRoot}
        className="crd dk"
        data-leaving={leaving ? '' : undefined}
        inert={leaving}
        style={{ gridTemplateColumns: `${columns.left}px 1px minmax(0, 1fr) 1px ${columns.right}px` }}
        onKeyDown={(event) => {
          if (raised && event.key === 'Escape' && !event.defaultPrevented) {
            event.stopPropagation();
            close();
          }
        }}
      >
        <SidePanel
          side="left"
          scope={scope}
          collapsed={columns.left === rail}
          raised={raised}
          toggle={() => {
            if (raised) close();
            else if (width >= oneSide) setFolded(!folded);
            else onOverlay('left');
          }}
        >
          {left}
        </SidePanel>
        <div className="dk-divider" />
        <main className="dk-center" inert={!!raised}>
          <div className="dk-content" inert={!!drawer}>
            {children}
          </div>
          {drawer}
        </main>
        <div className="dk-divider" />
        <SidePanel
          side="right"
          scope={scope}
          collapsed={columns.right === rail}
          raised={raised}
          toggle={() => onOverlay(raised ? null : 'right')}
        >
          {right}
        </SidePanel>
        {raised && <button type="button" className="dk-shade" tabIndex={-1} aria-label="收起浮动栏" onClick={close} />}
      </div>
    </CoordinatorFrame>
  );
}

function SidePanel({
  side,
  scope,
  collapsed,
  raised,
  toggle,
  children,
}: {
  side: Side;
  scope: string | null;
  collapsed: boolean;
  raised: Side | null;
  toggle: () => void;
  children: ReactNode;
}) {
  const left = side === 'left';
  const shown = !collapsed || raised === side;
  const scroll = useRef<HTMLDivElement>(null);
  const openButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const last = useRef(shown);
  useEntryScroll(scroll, 'deck-' + side + '-' + scope);
  useLayoutEffect(() => {
    if (last.current !== shown && document.activeElement === document.body) {
      (shown ? closeButton : openButton).current?.focus({ preventScroll: true });
    }
    last.current = shown;
  }, [shown]);
  const name = left ? '左栏' : '统计';
  return (
    <div className={'dk-side dk-' + side} inert={!!raised && raised !== side}>
      {!shown && (
        <button ref={openButton} className="dk-rail" aria-label={'展开' + name} title={'展开' + name} onClick={toggle}>
          {left ? <PanelLeftOpen size={18} /> : <PanelRightOpen size={18} />}
        </button>
      )}
      <aside
        aria-label={left ? '项目和 Issue' : '统计'}
        className="dk-panel"
        inert={!shown}
        data-raised={raised === side}
      >
        <header className="dk-head">
          {left ? (
            <Link to={paths.deck()} title="回到全部" aria-label="首页">
              <House size={18} />
            </Link>
          ) : (
            '统计'
          )}
          {(left || collapsed) && (
            <button ref={closeButton} title={'收起' + name} aria-label={'收起' + name} onClick={toggle}>
              {left ? <PanelLeftClose size={18} /> : <PanelRightClose size={18} />}
            </button>
          )}
        </header>
        <div className="dk-scroll" ref={scroll}>
          <div>{children}</div>
        </div>
      </aside>
    </div>
  );
}
