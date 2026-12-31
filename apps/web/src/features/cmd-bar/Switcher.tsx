import { type PointerEvent, useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Count, StateIcon } from '@/features/sidebar/parts.tsx';
import { UNTITLED } from '@/lib/cmd-bar.ts';
import { chosen, SWITCHER_NAME } from '@/lib/coordinator-switcher.ts';
import { rowLook } from '@/lib/sidebar-words.ts';
import type { SwitcherView } from './RecentSwitcher.tsx';
import '@/features/coordinator/coordinator.css';
import '@/features/sidebar/sidebar.css';
import './switcher.css';

const rowAt = (target: EventTarget) => {
  const row = (target as Element).closest<HTMLElement>('[data-at]');
  return row ? Number(row.dataset.at) : null;
};

/**
 * The list of the switcher, over everything: a dialog, a file that fills the window. It takes no focus, and what is
 * under it stays as it is. The keys are the shell's (RecentSwitcher.tsx).
 */
export function Switcher({ held, live, point, choose, cancel }: SwitcherView) {
  const id = useId();
  const layer = useRef<HTMLDivElement>(null);
  // Where the mouse rested as the list came under it: that is not choosing a row.
  const rested = useRef<string | null>(null);

  useEffect(() => {
    const node = layer.current!;
    // A dialog under it closes at a press outside, and keeps the focus: it is told of nothing.
    const keep = (event: Event) => {
      event.stopPropagation();
      event.preventDefault();
    };
    // On a Mac a click with Ctrl held is a menu.
    const noMenu = (event: Event) => event.preventDefault();
    node.addEventListener('pointerdown', keep);
    node.addEventListener('mousedown', keep);
    window.addEventListener('contextmenu', noMenu, true);
    return () => {
      node.removeEventListener('pointerdown', keep);
      node.removeEventListener('mousedown', keep);
      window.removeEventListener('contextmenu', noMenu, true);
    };
  }, []);

  const move = ({ clientX, clientY, target }: PointerEvent) => {
    const where = `${clientX} ${clientY}`;
    const was = rested.current;
    rested.current = where;
    const at = rowAt(target);
    if (was !== null && was !== where && at !== null && at !== held.at) point(at);
  };
  // As the button comes up: with ⌘ held a click would open a tab, and with Ctrl held on a Mac there is none.
  const lift = ({ target }: PointerEvent) => {
    const at = rowAt(target);
    if (at === null && target !== layer.current) return;
    restOfClick();
    if (at === null) cancel();
    else choose(at);
  };

  const rows = held.rows.map((row) => live.get(row.id) ?? row);
  const on = rows[held.at]!;
  return createPortal(
    <div ref={layer} className="sw-layer" onPointerMove={move} onPointerUp={lift}>
      <div className="crd dk sw">
        <h2 id={`${id}-name`}>{SWITCHER_NAME}</h2>
        <div role="listbox" aria-labelledby={`${id}-name`} aria-activedescendant={`${id}-${held.at}`}>
          {rows.map((row, at) => {
            const { icon, count, words } = row.look ? rowLook(row.look) : { icon: 'ended' as const, count: 0, words: '已结束' };
            return (
              <div key={row.id} id={`${id}-${at}`} data-at={at} role="option" aria-selected={at === held.at}>
                <span className="pj">{row.projectName}</span>
                <StateIcon icon={icon} />
                <span className="sr-only">{words}</span>
                <span className="nm">{row.title ?? UNTITLED}</span>
                {row.id === held.current && <span className="here">当前</span>}
                <span className="gap" />
                <Count n={count} />
              </div>
            );
          })}
        </div>
        <p>
          松开 <kbd>{held.hold === 'Meta' ? '⌘' : 'Ctrl'}</kbd> 打开
          <kbd className="esc">Esc</kbd> 不换
        </p>
        <span className="sr-only" aria-live="assertive">
          {`${on.title ?? UNTITLED}${chosen(held) === null ? '，当前' : ''}，${on.projectName}`}
        </span>
      </div>
    </div>,
    document.body,
  );
}

/** The list is gone before the click that follows: it would be on what was under it. */
function restOfClick(): void {
  const kinds = ['click', 'auxclick', 'contextmenu'] as const;
  const swallow = (event: Event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  for (const kind of kinds) window.addEventListener(kind, swallow, true);
  setTimeout(() => {
    for (const kind of kinds) window.removeEventListener(kind, swallow, true);
  });
}
