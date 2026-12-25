import { lazy, Suspense, useState, type ComponentType, type ReactNode } from 'react';
import { PageLoading, type PageLoadingWidth } from './PageLoading.tsx';
import { Navigate, type RouteObject, useLocation } from 'react-router';
import { CoordinatorFrame, usePhone } from '@/features/coordinator/CoordinatorFrame.tsx';
import { deckEntry } from '@/lib/deck-shell.ts';
import { LoginPage } from '@/pages/LoginPage.tsx';
import { NotFoundPage } from '@/pages/NotFoundPage.tsx';
import { ProjectsPage } from '@/pages/ProjectsPage.tsx';
import { legacyRoutes, signalBox } from './legacy-routes.ts';
import { AppLayout, CoordinatorLayout, SignalBoxLayout } from './AppLayout.tsx';
import { coordinatorLoader, shouldRevalidate } from './coordinator-switch.ts';
import { coordinatorCode, deckCode, pageCode, type PageCode } from './first-reads.ts';
import { paths } from './paths.ts';
import { CoordinatorLoading } from '@/features/coordinator/CoordinatorLoading.tsx';
import { SetupOpens } from '@/features/setup-guide/SetupOpens.tsx';

const HomePage = lazyPage(
  () => import('@/pages/HomePage.tsx').then((module) => ({ default: module.HomePage })),
  'wide',
);
const DeckPage = lazyPages(deckCode, <CoordinatorLoading />)('DeckPage');
const ProjectManagementPage = lazyPages(
  () => import('@/features/projects/ProjectManagementPage.tsx'),
  <CoordinatorLoading />,
)('ProjectManagementPage');
const IssueFormPage = lazyPage(() =>
  import('@/pages/IssueFormPage.tsx').then((module) => ({ default: module.IssueFormPage })),
);
const IssuePage = lazyPage(
  () => import('@/pages/IssuePage.tsx').then((module) => ({ default: module.IssuePage })),
  'full',
);
const IssueSessionPage = lazyPage(
  () => import('@/pages/IssueSessionPage.tsx').then((module) => ({ default: module.IssueSessionPage })),
  'full',
);
const PlanReviewRoute = lazyPage(
  () => import('@/pages/PlanReviewRoute.tsx').then((module) => ({ default: module.PlanReviewRoute })),
  'full',
);
const BoardPage = lazyPage(
  () => import('@/pages/BoardPage.tsx').then((module) => ({ default: module.BoardPage })),
  'wide',
);
const ProjectPage = lazyPage(
  () => import('@/pages/ProjectPage.tsx').then((module) => ({ default: module.ProjectPage })),
  'wide',
);
const AccountPage = lazyPage(() =>
  import('@/pages/AccountPage.tsx').then((module) => ({ default: module.AccountPage })),
);
const CliAuthorizePage = lazyPage(() =>
  import('@/pages/CliAuthorizePage.tsx').then((module) => ({ default: module.CliAuthorizePage })),
);
const ConnectionPage = lazyPage(() =>
  import('@/pages/ConnectionPage.tsx').then((module) => ({ default: module.ConnectionPage })),
);
const DevicesPage = lazyPage(
  () => import('@/pages/DevicesPage.tsx').then((module) => ({ default: module.DevicesPage })),
  'wide',
);
const DevicePage = lazyPage(() => import('@/pages/DevicePage.tsx').then((module) => ({ default: module.DevicePage })));
const AgentsPage = lazyPage(
  () => import('@/pages/AgentsPage.tsx').then((module) => ({ default: module.AgentsPage })),
  'wide',
);
const AppearancePage = lazyPage(
  () => import('@/pages/AppearancePage.tsx').then((module) => ({ default: module.AppearancePage })),
  'wide',
);
const PromptsPage = lazyPage(
  () => import('@/pages/PromptsPage.tsx').then((module) => ({ default: module.PromptsPage })),
  'wide',
);
const PromptPage = lazyPage(
  () => import('@/pages/PromptPage.tsx').then((module) => ({ default: module.PromptPage })),
  'wide',
);
const SessionTemplatePage = lazyPage(
  () => import('@/pages/SessionTemplatePage.tsx').then((module) => ({ default: module.SessionTemplatePage })),
  'wide',
);
const NoticePage = lazyPage(() => import('@/pages/NoticePage.tsx').then((module) => ({ default: module.NoticePage })));
const WorkbenchPage = lazyPage(
  () => import('@/pages/WorkbenchPage.tsx').then((module) => ({ default: module.WorkbenchPage })),
  'full',
);

const coordinatorPage = lazyPages(coordinatorCode, <CoordinatorLoading />);
const CoordinatorsPage = coordinatorPage('CoordinatorsPage');
const ContextPage = lazyPages(() => import('@/pages/ContextPage.tsx'), <CoordinatorLoading />)('ContextPage');
const CoordinatorPage = coordinatorPage('CoordinatorPage');
const SetupGuidePage = lazyPages(
  () => import('@/features/setup-guide/SetupGuidePage.tsx'),
  <CoordinatorLoading />,
)('SetupGuidePage');
const ModelsPage = lazyPages(() => import('@/pages/ModelsPage.tsx'), <CoordinatorLoading />)('ModelsPage');
const NotificationsPage = lazyPages(() => import('@/pages/NotificationsPage.tsx'), <CoordinatorLoading />)(
  'NotificationsPage',
);
const StoragePage = lazyPages(() => import('@/pages/StoragePage.tsx'), <CoordinatorLoading />)('StoragePage');
const WorkReportPage = lazyPages(() => import('@/pages/WorkReportPage.tsx'), <CoordinatorLoading />)('WorkReportPage');
const WorkReportPublishPage = lazyPages(
  () => import('@/pages/WorkReportPublishPage.tsx'),
  <CoordinatorLoading />,
)('WorkReportPublishPage');
const HerdrPage = lazyPage(
  () => import('@/pages/HerdrPage.tsx').then((module) => ({ default: module.HerdrPage })),
  'full',
);
const HerdrAgentPage = lazyPage(
  () => import('@/pages/HerdrAgentPage.tsx').then((module) => ({ default: module.HerdrAgentPage })),
  'full',
);

function Entry() {
  const Home = deckEntry(usePhone(), useLocation().search) === 'deck' ? DeckPage : CoordinatorsPage;
  return (
    <>
      <SetupOpens />
      <Home />
    </>
  );
}

function Bookmark({ target }: { target: (pathname: string) => string }) {
  const { pathname, search, hash, state } = useLocation();
  return <Navigate replace to={{ pathname: target(pathname), search, hash }} state={state} />;
}

function ProjectEntry() {
  // The old project's status links are the only unambiguous bookmarks at this address.
  if (new URLSearchParams(useLocation().search).has('state')) return <Bookmark target={signalBox} />;
  return <Entry />;
}

const shared = [
  { path: 'account', Component: AccountPage },
  { path: 'account/cli/authorize', Component: CliAuthorizePage },
  { path: 'notifications', Component: NotificationsPage },
  { path: 'connection', Component: ConnectionPage },
  { path: 'devices', Component: DevicesPage },
  { path: 'devices/:deviceId', Component: DevicePage },
];

export const routes: RouteObject[] = [
  { path: paths.login(), Component: LoginPage },
  {
    Component: AppLayout,
    children: [
      { path: 'notification', Component: NoticePage },
      ...Object.entries(legacyRoutes).map(([path, target]) => ({ path, element: <Bookmark target={target} /> })),
      {
        path: 'v1',
        Component: SignalBoxLayout,
        children: [
          ...shared,
          { index: true, Component: HomePage },
          { path: 'projects', Component: ProjectsPage },
          { path: 'projects/:projectId', Component: ProjectPage },
          { path: 'herdr', Component: HerdrPage },
          { path: 'herdr/:deviceId/:paneId', Component: HerdrAgentPage },
          { path: 'prompts', Component: PromptsPage },
          // A session template's page, new or the user's own, before a prompt's: templates is no prompt.
          { path: 'prompts/templates/new', Component: SessionTemplatePage },
          { path: 'prompts/templates/:templateId', Component: SessionTemplatePage },
          { path: 'prompts/:promptKey', Component: PromptPage },
          // How the agents run (Claude 运行方式), one copy for the account.
          { path: 'agents', Component: AgentsPage },
          // The account's signal colours and the grouping of 待你处理, with this device's theme.
          { path: 'appearance', Component: AppearancePage },
          { path: 'projects/:projectId/board', Component: BoardPage },
          { path: 'projects/:projectId/issues/new', Component: IssueFormPage },
          // An issue: two columns on a desktop; below 1024px its column, and each session a page under it.
          { path: 'issues/:issueId', Component: IssuePage },
          { path: 'issues/:issueId/sessions/:sessionId', Component: IssueSessionPage },
          { path: 'issues/:issueId/edit', Component: IssueFormPage },
          // The review of a plan: in the issue page on a desktop, a page of its own below 1024px.
          { path: 'issues/:issueId/items/:itemId/versions/:version', Component: PlanReviewRoute },
          // The desktop Workbench: the sidebar of issues, and the issue or one version of its plan on the right.
          { path: 'workbench', Component: WorkbenchPage },
          { path: 'workbench/issues/:issueId', Component: WorkbenchPage },
          { path: 'workbench/issues/:issueId/items/:itemId/versions/:version', Component: WorkbenchPage },
          { path: '*', Component: NotFoundPage },
        ],
      },
      {
        Component: CoordinatorLayout,
        children: [
          ...shared,
          { index: true, Component: Entry },
          // One page for both: the settings lie over the list.
          { path: 'projects', Component: ProjectManagementPage },
          { path: 'projects/:projectId/settings', Component: ProjectManagementPage },
          { path: 'projects/:projectId', Component: ProjectEntry },
          { path: 'coordinators/:coordinatorId/context', Component: ContextPage },
          {
            path: 'coordinators/:coordinatorId',
            Component: CoordinatorPage,
            loader: coordinatorLoader,
            shouldRevalidate,
            // The first page of all: its loader does not wait, so this is there for no longer than the router takes.
            HydrateFallback: () => <CoordinatorFrame>{null}</CoordinatorFrame>,
          },
          { path: 'coordinators/:coordinatorId/report', Component: WorkReportPage },
          { path: 'coordinators/:coordinatorId/report/publish', Component: WorkReportPublishPage },
          { path: 'welcome', Component: SetupGuidePage },
          { path: 'models', Component: ModelsPage },
          { path: 'storage', Component: StoragePage },
          { path: '*', Component: NotFoundPage },
        ],
      },
    ],
  },
];

/** Keep the boundary inside the authenticated layout so its stream survives page navigation. */
export function lazyPage(load: () => Promise<{ default: ComponentType }>, width: PageLoadingWidth = 'column') {
  const Component = lazy(load);
  return function DeferredPage() {
    return (
      <Suspense fallback={<PageLoading width={width} />}>
        <Component />
      </Suspense>
    );
  };
}

/**
 * Pages of one chunk behind one lazy(), with a stand-in of their own: once one of them has been drawn, the
 * others are drawn straight away. A lazy() each would not do: each shows its stand-in the first time, even
 * with the code already here, and React then holds the page back for 300ms. Code already here when the page
 * is first drawn (first-reads.ts asked for it as the app opened) is drawn without the lazy(), for the same reason.
 */
export function lazyPages<Name extends string>(
  load: (() => Promise<Record<Name, ComponentType>>) | PageCode<Record<Name, ComponentType>>,
  fallback: ReactNode,
) {
  const code = pageCode(load);
  const Loaded = lazy(() =>
    code().then((pages) => ({
      default: ({ name }: { name: Name }) => {
        const Page: ComponentType = pages[name];
        return <Page />;
      },
    })),
  );
  return (name: Name) =>
    function DeferredPage() {
      // Settled once: a page drawn one way is not drawn anew the other way when the code arrives.
      const [Page] = useState<ComponentType | undefined>(() => code.here?.[name]);
      return <Suspense fallback={fallback}>{Page ? <Page /> : <Loaded name={name} />}</Suspense>;
    };
}
