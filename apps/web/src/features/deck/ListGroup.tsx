import { ArrowDownNarrowWide, ArrowDownWideNarrow, ChevronRight, ListTree } from 'lucide-react';
import { type ReactNode, useRef } from 'react';
import { flushSync } from 'react-dom';
import { HoverTip } from '@/features/coordinator/HoverTip.tsx';
import { MuteMark } from '@/features/coordinator/NoticeMute.tsx';
import type { CoordinatorNoticeMute } from '@/lib/api/types.ts';

// What 「等你处理」 and 「进行中的 Coordinator」 have in common: the two buttons at the end of the title, and a group.

interface ListView {
  group: boolean;
  /** The older first, its time the longer: the icon's long line is on top then. */
  order: 'old' | 'new';
}

/** Both hints stand above, off the list the buttons change. `turn`: what the button says that turns to an order. */
export function ListOrder<View extends ListView>({
  view,
  change,
  by,
  turn,
}: {
  view: View;
  change: (next: View) => void;
  by: string;
  turn: Record<ListView['order'], string>;
}) {
  const next = view.order === 'old' ? 'new' : 'old';
  const Order = view.order === 'old' ? ArrowDownWideNarrow : ArrowDownNarrowWide;
  return (
    <div className="dk-order">
      <HoverTip tip={view.group ? '取消分组' : by} named={!view.group} side="top" align="end">
        <button
          type="button"
          aria-label={by}
          aria-pressed={view.group}
          onClick={() => change({ ...view, group: !view.group })}
        >
          <ListTree aria-hidden size={15} />
        </button>
      </HoverTip>
      <HoverTip tip={turn[next]} named side="top" align="end">
        <button type="button" aria-label={turn[next]} onClick={() => change({ ...view, order: next })}>
          <Order aria-hidden size={15} />
        </button>
      </HoverTip>
    </div>
  );
}

/** `mute`: of the Coordinator the group is. `count`: said once it is folded. `note`: at the right end of the name. */
export function ListGroup({
  name,
  mute,
  count,
  note,
  open,
  toggle,
  children,
}: {
  name: string;
  mute?: CoordinatorNoticeMute | null;
  count: number;
  note?: string;
  open: boolean;
  toggle: () => void;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const press = () => {
    flushSync(toggle);
    // Folded while its name was held at the top, the group would be left above it, name and all.
    box.current?.scrollIntoView({ block: 'nearest' });
  };
  return (
    <div ref={box} className="dk-group" role="group" aria-label={name}>
      <button type="button" className="dk-group-name" aria-expanded={open} onClick={press}>
        <span className="nm">{name}</span>
        <MuteMark mute={mute} />
        {!open && <span className="n">· {count}</span>}
        <ChevronRight aria-hidden size={12} />
        {note !== undefined && <span className="pj">{note}</span>}
      </button>
      {open && <div className="rows">{children}</div>}
    </div>
  );
}
