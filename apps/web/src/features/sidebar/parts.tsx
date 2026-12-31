import {
  ChevronRight,
  ClockArrowDown,
  ClockArrowUp,
  FileCheckCorner,
  Flag,
  FolderTree,
  List,
  ListTree,
  type LucideIcon,
  MessageCircleQuestionMark,
  TriangleAlert,
} from 'lucide-react';
import type { ReactNode } from 'react';
import type { UseQueryResult } from '@tanstack/react-query';
import { HoverTip } from '@/features/coordinator/HoverTip.tsx';
import { KindMark } from '@/features/coordinator/KindMark.tsx';
import { ReadNotice } from '@/features/deck/ReadNotice.tsx';
import type { DeckAttentionRow } from '@/lib/api/types.ts';
import { bunchOf } from '@/lib/report-kinds.ts';
import type { ModeButton, ModeIcon, RowIcon } from '@/lib/sidebar-words.ts';
import { useSidebar } from './sidebar-context.ts';

export function StateIcon({ icon }: { icon: RowIcon }) {
  return (
    <span className="sb-st" aria-hidden>
      {icon === 'unread' ? <i className="sb-new" /> : <span className={'si si-' + icon} />}
    </span>
  );
}

/** What a thing that waits is: a question, a file to review, a Flag, or a Coordinator that stopped. */
export function WaitIcon({ row, size = 15 }: { row: DeckAttentionRow; size?: number }) {
  const kind = row.kind === 'review' ? bunchOf(row.artifacts).kind : null;
  return (
    <span className={'sb-st ' + (row.kind === 'router' ? 'red' : 'amber')} aria-hidden>
      {kind ? (
        <KindMark kind={kind} waits named />
      ) : row.kind === 'router' ? (
        <TriangleAlert size={size} />
      ) : row.kind === 'flag' ? (
        <Flag size={size} />
      ) : row.kind === 'question' ? (
        <MessageCircleQuestionMark size={size} />
      ) : (
        <FileCheckCorner size={size} />
      )}
    </span>
  );
}

/** How many things wait for the user. */
export function Count({ n }: { n: number }) {
  return n > 0 ? (
    <span className="sb-n" aria-label={`${n} 件等你处理`}>
      {n}
    </span>
  ) : null;
}

const MODE_ICONS: Record<ModeIcon, LucideIcon> = {
  projects: FolderTree,
  phases: ListTree,
  grouped: ListTree,
  flat: List,
  newest: ClockArrowDown,
  oldest: ClockArrowUp,
};

export function ModeGlyph({ icon, size }: { icon: ModeIcon; size: number }) {
  const Icon = MODE_ICONS[icon];
  return <Icon aria-hidden size={size} />;
}

export function Modes<View>({ modes, change }: { modes: ModeButton<View>[]; change: (view: View) => void }) {
  return modes.map(({ icon, tip, next }, at) => (
    // Above: under it the hint would cover the rows the press moves.
    <HoverTip key={at} tip={tip} named side="top">
      <button type="button" className="sb-ib small" aria-label={tip} onClick={() => change(next)}>
        <ModeGlyph icon={icon} size={16} />
      </button>
    </HoverTip>
  ));
}

/** The name over a group, which folds it. */
export function SectionHead({
  name,
  open,
  toggle,
  rows,
  of,
  children,
}: {
  name: ReactNode;
  open: boolean;
  toggle: () => void;
  /** How many are in it, written while it is folded. */
  rows: number;
  /** At the right: the project of a Coordinator's group. */
  of?: string;
  children?: ReactNode;
}) {
  return (
    <div className={'sb-sec' + (open ? '' : ' shut')}>
      <button type="button" className="sb-fold" aria-expanded={open} onClick={toggle}>
        <span className="cut">{name}</span>
        {!open && <span className="k">{rows}</span>}
        <ChevronRight aria-hidden size={12} />
        {of && <span className="of cut">{of}</span>}
      </button>
      {children}
    </div>
  );
}

type Read = Pick<UseQueryResult, 'data' | 'error' | 'isPaused' | 'isFetching' | 'refetch'>;

/**
 * Why a list is not there or, beside the pages of a desktop, not up to date; before its first read, grey bars once that
 * takes long enough to see. A phone brought back to the front is often not connected yet: the line at the top says so,
 * and the list is read again by itself.
 */
export function ListNotice({ query, name }: { query: Read; name: string }) {
  const { phone } = useSidebar();
  if (phone && query.data !== undefined) return null;
  if (query.error || query.isPaused) return <ReadNotice query={query} name={name} />;
  if (query.data !== undefined) return null;
  return (
    <div className="sb-wait" role="status" aria-label={`正在读取${name}`}>
      {[72, 54, 81, 63, 47].map((width) => (
        <span key={width} style={{ width: `${width}%` }} />
      ))}
    </div>
  );
}
