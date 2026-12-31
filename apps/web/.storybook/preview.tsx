import type { Preview } from '@storybook/react-vite';
import { QueryClientProvider } from '@tanstack/react-query';
import { type ComponentType, useState } from 'react';
import { createMemoryRouter, type InitialEntry } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { entryMemory } from '../src/app/entry-memory.ts';
import { routes } from '../src/app/routes.tsx';
import { ThemeProvider } from '../src/app/theme.tsx';
import { VIEW_SETTINGS_KEY } from '../src/features/coordinator/ViewSettings.tsx';
import { CMD_BAR_KEY } from '../src/lib/cmd-bar.ts';
import { NEXT_DISMISSED_KEY } from '../src/lib/next-dismissal.ts';
import { DONE_CLOSED_KEY } from '../src/lib/setup-guide.ts';
import { forgetEmbedSizes } from '../src/lib/embed-size.ts';
import { SIGNALS_KEY, SIGNALS_STYLE_ID } from '../src/lib/signal-cache.ts';
import { SIDEBAR_KEY } from '../src/lib/sidebar-list.ts';
import { THEME_KEY, type ThemeChoice } from '../src/lib/theme.ts';
import { ALERT_PREFS_KEY } from '../src/lib/page-alerts.ts';
import { UPDATE_MARKS_KEY } from '../src/lib/update-marks.ts';
import { RESTART_KEY } from '../src/lib/update-watch.ts';
import { RAILS_KEY, type RailSide } from '../src/lib/work-rails.ts';
import { keepOpen } from '../src/storybook/rails.ts';
import { LAYOUT_KEY } from '../src/lib/workbench-layout.ts';
import type { World } from '../src/storybook/fake-server.ts';
import { world } from '../src/storybook/fixtures.ts';
import { later, SidebarTimer, UndoDuration } from '../src/features/sidebar/timers.ts';
import { SwitcherTimer } from '../src/features/cmd-bar/RecentSwitcher.tsx';
import { RECENT_KEY } from '../src/lib/recent-coordinators.ts';
import { storyRouter } from '../src/storybook/route.ts';
import {
  annotationDrafts,
  answerDrafts,
  coordinatorDrafts,
  coordinatorOutbox,
  flagReports,
  dock,
  openVersions,
  panelClock,
  permissionAsks,
  presence,
  queryClient,
  server,
  stream,
  sync,
  updateClock,
  updateMarks,
  userClock,
} from '../src/storybook/runtime.ts';
import '../src/index.css';

// Every story starts from its own world on the pretend server with an empty cache, a fresh sync and an
// empty sessionStorage. A story on another screen than the phone says so in its globals:
//   globals: { viewport: { value: 'tablet' } }   (or desktop, wide, laptop, small for the Workbench)
// which Storybook and the story tests (test/stories.test.tsx) both follow. The theme global
// (auto, light, dark; the toolbar's 主题) is what the menu would have picked: auto follows the
// system, so a screenshot taken with `agent-browser set media dark` is dark. Parameters of a story:
//   world  World        what the pretend server holds when the story opens (src/storybook/scenes.ts)
//   url    InitialEntry  the story is a page: the whole app opened at this address, so that links
//                        and navigation work as in the browser. Without it the story's own
//                        component is rendered.
//   rails  RailSide[]    the columns open beside a Coordinator's Thread (src/storybook/rails.ts); narrow without it.

function Routed({ url, Story }: { url: InitialEntry | undefined; Story: ComponentType }) {
  const [router] = useState(() => {
    const made =
      url === undefined
        ? createMemoryRouter([{ path: '*', element: <Story /> }])
        : createMemoryRouter(routes, { initialEntries: [url] });
    // Where the story is now, for its checks (src/storybook/route.ts).
    storyRouter.current = made;
    return made;
  });
  return <RouterProvider router={router} />;
}

const preview: Preview = {
  parameters: {
    layout: 'fullscreen',
    options: {
      storySort: {
        order: ['页面', ['首页', '项目', '新建和修改 Issue', 'Issue'], '会话', 'Workbench'],
      },
    },
    viewport: {
      options: {
        phone: { name: '手机 390×844', styles: { width: '390px', height: '844px' }, type: 'mobile' },
        tablet: { name: '平板 820×1180', styles: { width: '820px', height: '1180px' }, type: 'tablet' },
        desktop: { name: '桌面 1280×800', styles: { width: '1280px', height: '800px' }, type: 'desktop' },
        // The Workbench's widths: three panes, the sidebar folded to a strip, and the session as a drawer.
        wide: { name: '宽屏 1440×900', styles: { width: '1440px', height: '900px' }, type: 'desktop' },
        laptop: { name: '窄桌面 1100×800', styles: { width: '1100px', height: '800px' }, type: 'desktop' },
        small: { name: '小桌面 900×800', styles: { width: '900px', height: '800px' }, type: 'desktop' },
      },
    },
  },
  globalTypes: {
    theme: {
      description: '主题：菜单里选的外观',
      toolbar: {
        title: '主题',
        icon: 'contrast',
        dynamicTitle: true,
        items: [
          { value: 'auto', title: '自动（跟随系统）' },
          { value: 'light', title: '浅色' },
          { value: 'dark', title: '深色' },
        ],
      },
    },
  },
  initialGlobals: { viewport: { value: 'phone', isRotated: false }, theme: 'auto' },
  beforeEach: ({ parameters }) => {
    stream.stop();
    presence.online();
    dock.reset();
    coordinatorDrafts.clear();
    // Before the server is another one: what is on its way goes nowhere (openVersions begins anew).
    coordinatorOutbox.clear();
    answerDrafts.clearAll();
    annotationDrafts.clear();
    flagReports.clear();
    permissionAsks.clear();
    panelClock.clear();
    userClock.reset();
    // And what the story before was still reading or catching up: its server and cache are gone, so
    // a catch-up waiting on them never ends and a reconnection here would join it instead of reading.
    sync.dispose();
    queryClient.clear();
    server.reset((parameters.world as World | undefined) ?? world());
    // What a story before left in the browser tab, such as a question card filled in half.
    window.sessionStorage.clear();
    // And the scroll and folds an Issue column kept for its history entry: a story's first entry is always the same key.
    entryMemory.clear();
    // And the sizes of the previews in a plan a story before measured (lib/embed-size.ts).
    forgetEmbedSizes();
    // And the Workbench's widths and folds a story before dragged; a story that starts from a
    // remembered layout writes it in its own beforeEach, which runs after this one.
    window.localStorage.removeItem(LAYOUT_KEY);
    window.localStorage.removeItem(VIEW_SETTINGS_KEY);
    window.localStorage.removeItem(RAILS_KEY);
    if (parameters.rails) keepOpen(...(parameters.rails as RailSide[]));
    window.localStorage.removeItem(CMD_BAR_KEY);
    window.localStorage.removeItem(SIDEBAR_KEY);
    window.localStorage.removeItem(RECENT_KEY);
    // And the next-item line a story before closed on a Coordinator for an hour.
    window.localStorage.removeItem(NEXT_DISMISSED_KEY);
    // And the theme a story before picked in the menu.
    window.localStorage.removeItem(DONE_CLOSED_KEY);
    window.localStorage.removeItem(THEME_KEY);
    // And the palette its interface put on the page (app/theme.tsx usePalette): a story is in its own.
    delete document.documentElement.dataset.palette;
    // And the account's colours a story before put on the page (app/signal-scheme.ts useAppliedSignals).
    document.getElementById(SIGNALS_STYLE_ID)?.remove();
    window.localStorage.removeItem(SIGNALS_KEY);
    // And what it answered and saw of an update of Vibench, and the restart it went through.
    window.localStorage.removeItem(UPDATE_MARKS_KEY);
    // And how this browser alerts: its sound, and the marks not wanted any more.
    window.localStorage.removeItem(ALERT_PREFS_KEY);
    window.localStorage.removeItem(`${RESTART_KEY}:local`);
    updateMarks.reset();
    updateClock.reset();
    // And where it left the page scrolled to, e.g. after going to an annotation far down a plan.
    window.scrollTo(0, 0);
    // The versions are asked for again, of this story's server, and its world's reloads and drafts are in the tab.
    openVersions();
    stream.start();
    return () => stream.stop();
  },
  decorators: [
    (Story, { parameters, globals }) => {
      const theme = (globals.theme ?? 'auto') as ThemeChoice;
      return (
        <QueryClientProvider client={queryClient}>
          {/* Auto reads what this browser kept, which a story may write in its own beforeEach. */}
          <ThemeProvider key={theme} initial={theme === 'auto' ? undefined : theme}>
            <UndoDuration value={parameters.shelfUndoMs ?? 5000}>
              <SidebarTimer value={parameters.sidebarTimer ?? later}>
                <SwitcherTimer value={parameters.switcherTimer ?? later}>
                  <Routed url={parameters.url as InitialEntry | undefined} Story={Story} />
                </SwitcherTimer>
              </SidebarTimer>
            </UndoDuration>
          </ThemeProvider>
        </QueryClientProvider>
      );
    },
  ],
};

export default preview;
