import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation, useMatch } from 'react-router';
import { useGround, useWorkPageColor } from '@/app/theme.tsx';
import { useMediaQuery } from '@/components/use-media-query.ts';
import { CoordinatorFrame, InSheet, useFrameHeight, usePhone } from '@/features/coordinator/CoordinatorFrame.tsx';
import { isOwnWindow, leaveOwnWindow } from '@/features/coordinator/window.ts';
import { readSidebarView, withoutPhoneShell } from '@/lib/sidebar-list.ts';
import {
  type OpenViewer,
  OpenViewerContext,
  PageCoveredContext,
  type ViewerLayer,
  ViewerLayerContext,
} from './viewer-layer.ts';
import './main-layout.css';
import './phone-shell.css';

/** What a page needs at least beside the sidebar: `.mn-sheet`'s min-width. */
const PAGE_WIDTH = 740;

/**
 * Around the main pages: on a desktop the grey sidebar, and the page on a white sheet from it to the window's edges; on a
 * phone the page between the top row and the bar below (PhoneShell.tsx), or the page alone. Going from one to another
 * draws the page alone. The same elements hold it at every width, so that it is not drawn anew when a window crosses
 * from one to the other. A Coordinator in a window of its own (window.ts) has no sidebar: its page fills the window.
 * A file is looked at in a layer beside the page (viewer-layer.ts), as large as the sheet or as the window; the page is
 * out of reach meanwhile. The dialogs of a Coordinator's page lie in it too, and leave the sidebar alone.
 */

export function MainLayout({ sidebar, phone: shell, children }: { sidebar: ReactNode; phone: ReactNode; children: ReactNode }) {
  useWorkPageColor();
  const phone = usePhone();
  const { pathname } = useLocation();
  const height = useFrameHeight();
  const coordinator = useMatch('/coordinators/:coordinatorId') !== null;
  const own = coordinator && isOwnWindow();
  useEffect(() => {
    if (!coordinator) leaveOwnWindow();
  }, [coordinator]);
  const alone = phone && withoutPhoneShell(pathname);
  const [side, beside] = useState(() => readSidebarView(window).width);
  const docks = useMediaQuery(`(min-width: ${side + PAGE_WIDTH}px)`) && !phone && !own;
  const [element, setElement] = useState<HTMLElement | null>(null);
  const [viewer, show] = useState<OpenViewer | null>(null);
  const covers = viewer !== null && (viewer.full || !docks);
  const [dialogs, setDialogs] = useState(0);
  const cover = useCallback(() => {
    setDialogs((n) => n + 1);
    return () => setDialogs((n) => n - 1);
  }, []);
  const covered = viewer !== null || dialogs > 0;
  const layer = useMemo<ViewerLayer>(() => ({ element, docks, show, cover, beside }), [element, docks, cover]);
  useGround(phone ? (alone ? 'page' : 'grey') : covers ? 'viewer' : own ? 'sheet' : 'grey');
  // Its lists are the page: nothing of the route's own is drawn.
  const list = phone && pathname === '/';
  const frame = phone ? 'mn ph' : own ? 'mn own' : covers ? 'mn covered' : 'mn';
  return (
    <ViewerLayerContext value={layer}>
      <OpenViewerContext value={viewer}>
        <PageCoveredContext value={covered}>
          <div className={alone ? 'contents' : frame} style={alone ? undefined : { height }}>
            {phone ? shell : !own && sidebar}
            <div
              className={alone ? 'contents' : phone ? 'ph-sheet' : 'mn-sheet'}
              hidden={list || undefined}
              data-viewer={covered ? (covers || !docks ? 'window' : 'page') : undefined}
            >
              <div className="contents" inert={covered}>
                <InSheet value={!alone}>{children}</InSheet>
              </div>
              <div ref={setElement} className="mn-viewer" />
            </div>
          </div>
        </PageCoveredContext>
      </OpenViewerContext>
    </ViewerLayerContext>
  );
}

/** While the login is checked: nothing in it moves when the pages come. */
export function EmptyMain() {
  return (
    <MainLayout sidebar={<SidebarSpace />} phone={<PhoneSpace />}>
      <CoordinatorFrame>{null}</CoordinatorFrame>
    </MainLayout>
  );
}

export const SidebarSpace = () => <div className="mn-side" />;
/** The top row's, until the shell's code is there. */
export const PhoneSpace = () => <div className="ph-space" />;
