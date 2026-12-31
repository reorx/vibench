import { FeedbackButton } from '@/app/FeedbackButton.tsx';
import { FormDock } from '@/features/form-dock/FormDock.tsx';
import { AccountMenuScope } from '@/components/app-header.tsx';
import { ClaudeGuardBanner } from './ClaudeGuardBanner.tsx';
import { useEffect, useRef } from 'react';
import { Outlet, ScrollRestoration, useMatch, useLocation } from 'react-router';
import { agentCheckKey } from '@vibench/connection/usage';
import { keepRingsInStep } from '@/lib/ring-pace.ts';
import { pageReport } from '@/lib/usage.ts';
import { operations } from '@/lib/page-operations.ts';
import { firstPage } from './first-reads.ts';
import { Interface } from './interface.ts';
import { PageShell } from '@/features/cmd-bar/PageShell.tsx';
import { EmptyMain } from '@/features/sidebar/MainLayout.tsx';
import { CoordinatorFrame } from '@/features/coordinator/CoordinatorFrame.tsx';
import { ApiFault, Page } from '@/components/panel.tsx';
import { Button } from '@/components/ui/button';
import { ApiError, VersionMismatchError } from '@/lib/api/client.ts';
import { useMe } from './queries.ts';
import { api, askHost, hosted, stream } from './runtime.ts';
import { useAppliedSignals } from './signal-scheme.ts';
import { usePalette } from './theme.tsx';
import { ConnectionSignals } from './ConnectionSignals.tsx';
import { ShellUpdateBanner } from './ShellUpdateBanner.tsx';
import { TopBanners } from './TopBanners.tsx';
import { SoundHint } from '@/features/notifications/SoundHint.tsx';
import { UpdateScope } from '@/features/update/UpdateScope.tsx';
import { UpdateStrip } from '@/features/update/UpdateStrip.tsx';
import { useThroughRestart } from '@/features/update/use-through-restart.ts';
import { TrafficRecorderPanel } from './TrafficRecorderPanel.tsx';
import { VersionBanner } from './VersionBanner.tsx';

/**
 * Every page after login. Holds the push channel open while the user is logged in (first-reads.ts opened
 * it with the page; this takes it over), and then, on the hosted page, asks the host for its direct
 * address (runtime.ts askHost). A new address
 * opens at the top of the page and the browser's back returns to where the page was left
 * (`ScrollRestoration`). It stays before `<Outlet />`: layout effects run in sibling order, so its
 * scroll happens first and a page that scrolls on opening (the prompts list's `#templates`) still has
 * the last word. The Workbench and the issue and session pages scroll their own panes, not the window,
 * so they are not touched. The notices across the
 * top (TopBanners) come first: the versions and the hosted page's new version on every page,
 * Claude's protection once logged in; the connection's float over the page (ConnectionSignals). Once logged in the page is in the account's colours
 * (useAppliedSignals); before, in the ones the first frame put in. What the top bar's menu has open is
 * held around the pages (AccountMenuScope): a page that arrives in place of its stand-in keeps it.
 */
export function AppLayout() {
  useEffect(() => keepRingsInStep(document), []);
  return (
    <ConnectionSignals>
      <AppPages />
    </ConnectionSignals>
  );
}

/** Keep the first frame's background and title bar while the login check holds back the outlet. */
function PendingPage() {
  const coordinator = useMatch('/coordinators/:coordinatorId');
  const under = useMatch('/coordinators/:coordinatorId?/*');
  const home = useMatch('/');
  const phoneHome = useMatch('/deck');
  const projects = useMatch('/projects');
  const deck = useMatch('/projects/:projectId/deck');
  const project = useMatch('/projects/:projectId');
  const settings = useMatch('/projects/:projectId/settings');
  const storage = useMatch('/storage');
  const notifications = useMatch('/notifications');
  const welcome = useMatch('/welcome');
  if (coordinator || home || phoneHome || projects || project || settings) return <EmptyMain />;
  return under || deck || storage || notifications || welcome ? <CoordinatorFrame>{null}</CoordinatorFrame> : null;
}

function AppPages() {
  const me = useMe();
  const loggedIn = me.data !== undefined;
  return (
    <UpdateScope reads={loggedIn}>
      <LoggedInPages me={me} loggedIn={loggedIn} />
    </UpdateScope>
  );
}

function LoggedInPages({ me, loggedIn }: { me: ReturnType<typeof useMe>; loggedIn: boolean }) {
  useAppliedSignals(loggedIn);
  const { pathname } = useLocation();
  const lastPage = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!loggedIn) {
      lastPage.current = undefined;
      return;
    }
    if (lastPage.current === pathname) return;
    // Other signed-in routes have no dedicated content-ready signal.
    if (!lastPage.current && firstPage(window.location, false).kind === 'other') operations.drawn('opening');
    lastPage.current = pathname;
    // Storage can be unavailable. Neither that nor a failed report should interrupt navigation.
    try {
      const report = pageReport(pathname, localStorage.getItem(agentCheckKey) === '1');
      if (report) void api.reportPage(report).catch(() => {});
    } catch {}
  }, [loggedIn, pathname]);

  useEffect(() => {
    if (!loggedIn) return;
    stream.start();
    // Logged in: the hosted page asks its host for a direct address (before, the route answers 401).
    if (hosted.connection) void askHost();
    return () => stream.stop();
  }, [loggedIn]);

  const lost = me.error instanceof ApiError && me.error.status === 401;
  // Opened in the middle of an update: nobody is let in before the new version has proved itself.
  const waiting = useThroughRestart({
    failed: me.isError && !loggedIn && !lost,
    read: async () => (await me.refetch()).isError,
  });

  const versionOnly = (
    <TopBanners>
      <UpdateStrip />
      <VersionBanner />
      <ShellUpdateBanner />
    </TopBanners>
  );
  if (me.isPending || waiting)
    return (
      <>
        {versionOnly}
        <PendingPage />
      </>
    );
  // A lost login is handled by the API client: it goes to the login page by itself. Versions that
  // differ are what the notice says.
  if (lost) return versionOnly;
  // What was read stays on the page while the versions differ: the notice says why nothing more comes.
  if (me.error instanceof VersionMismatchError && !loggedIn) return versionOnly;
  // Read once, the page stays whatever a later read finds: the connection's notice says why.
  if (me.error && !loggedIn && !(me.error instanceof VersionMismatchError)) {
    return (
      <>
        {versionOnly}
        <Page>
          <ApiFault error={me.error} title={hosted.connection ? '连不上主机' : '连不上 Server'}>
            <Button variant="secondary" onClick={() => void me.refetch()}>
              再试一次
            </Button>
          </ApiFault>
          <FeedbackButton page="offline" className="mt-3" />
        </Page>
      </>
    );
  }
  return (
    <>
      <ScrollRestoration />
      <TopBanners>
        <UpdateStrip />
        <VersionBanner />
        <ShellUpdateBanner />
        <ClaudeGuardBanner />
      </TopBanners>
      <AccountMenuScope>
        <Outlet />
      </AccountMenuScope>
      <SoundHint />
      <TrafficRecorderPanel />
    </>
  );
}

export function CoordinatorLayout() {
  usePalette('coordinator');
  return (
    <Interface.Provider value="coordinator">
      <PageShell>
        <Outlet />
      </PageShell>
    </Interface.Provider>
  );
}

export function SignalBoxLayout() {
  usePalette('signal-box');
  return (
    <Interface.Provider value="signal-box">
      <FormDock>
        <Outlet />
      </FormDock>
    </Interface.Provider>
  );
}
