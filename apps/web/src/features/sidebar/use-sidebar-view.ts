import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { paths } from '@/app/paths.ts';
import { keepSidebarView, readSidebarView, SIDEBAR_KEY, type SidebarView } from '@/lib/sidebar-list.ts';

/** How this browser likes the sidebar; another tab's choice shows here too. */
export function useSidebarView(): [SidebarView, (change: Partial<SidebarView>) => void] {
  const [view, setView] = useState(() => readSidebarView(window));
  useEffect(() => {
    const changed = (event: StorageEvent) => {
      if (event.key === SIDEBAR_KEY || event.key === null) setView(readSidebarView(window));
    };
    window.addEventListener('storage', changed);
    return () => window.removeEventListener('storage', changed);
  }, []);
  // Consume a notification once, including a second click while already at home.
  const { pathname, search, hash, state } = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    const params = new URLSearchParams(search);
    if (pathname !== paths.home() || params.get('list') !== 'waits') return;
    if (view.tab !== 'waits') {
      const next: SidebarView = { ...view, tab: 'waits' };
      setView(next);
      keepSidebarView(window, next);
    }
    params.delete('list');
    void navigate({ pathname, search: params.toString(), hash }, { replace: true, state });
  }, [pathname, search, hash, state, navigate, view]);
  return [
    view,
    (change) => {
      const next = { ...view, ...change };
      setView(next);
      keepSidebarView(window, next);
    },
  ];
}
