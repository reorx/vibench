import { useSyncExternalStore } from 'react';
import { useConnectionLevel } from '@/app/connection-signal-context.ts';
import { useDeckAttention, useDeckCoordinators } from '@/app/queries.ts';
import { presence } from '@/app/runtime.ts';
import { useRestarting } from '@/features/update/use-through-restart.ts';
import { readingAgain, type SidebarView } from '@/lib/sidebar-list.ts';

/**
 * The grey line at the top of a phone's lists, back after a while away, until what is new is there (`.fetching-line` in
 * index.css). It is always in the page and only its opacity changes: the wait before it shows is the CSS's. It looks at
 * the reads by itself, so that the lists are not drawn again each time one begins.
 */
export function FetchingLine({ tab }: { tab: SidebarView['tab'] }) {
  const coordinators = useDeckCoordinators(null);
  const attention = useDeckAttention(null);
  const { dataUpdatedAt, isFetching } = tab === 'waits' ? attention : coordinators;
  const quietFrom = useSyncExternalStore(presence.watch, () => presence.state.quietFrom);
  const level = useConnectionLevel();
  const updating = useRestarting();
  const on = readingAgain({ dataUpdatedAt, isFetching, quietFrom, level, updating });
  return (
    <div
      className="fetching-line"
      data-on={on || undefined}
      data-yields={level !== 'none' || undefined}
      {...(on ? { role: 'progressbar', 'aria-label': '正在获取最新的列表' } : { 'aria-hidden': true })}
    />
  );
}
