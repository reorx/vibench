import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { useContentShown } from '@/app/content-shown.ts';
import { useEntryScroll } from '@/app/entry-memory.ts';
import { paths } from '@/app/paths.ts';
import { useDeckDraft, useDeckProjects, useDeckStats, useDevices } from '@/app/queries.ts';
import { sync } from '@/app/runtime.ts';
import { underDialog, useShortcut } from '@/app/shortcuts.tsx';
import { usePageComposer } from '@/features/cmd-bar/page-shell.ts';
import { FolderPicker } from '@/features/folder-picker/FolderPicker.tsx';
import { UpdateCard } from '@/features/update/UpdateCard.tsx';
import { usePhone } from '@/features/coordinator/CoordinatorFrame.tsx';
import { ApiError } from '@/lib/api/client.ts';
import type { StartDraft } from '@/lib/deck-composer.ts';
import { deckScope } from '@/lib/deck-shell.ts';
import { projectPlace } from '@/lib/project-management.ts';
import { SetupCard } from '../setup-guide/SetupCard.tsx';
import { DeckLayout } from './DeckLayout.tsx';
import { IssueDrawer } from './IssueDrawer.tsx';
import { IssueGroups } from './IssueGroups.tsx';
import { NoProject } from './NoProject.tsx';
import { ReadNotice } from './ReadNotice.tsx';
import type { DeckTag, ScopeProps, StartComposerHandle } from './sections.ts';
import { StartComposer } from './StartComposer.tsx';
import { Workload } from './Workload.tsx';

/** The home page (`/`; `/deck` on a phone), and a project's own (`/projects/:projectId`): to begin something, and what there is to do. */
export function DeckPage() {
  const { projectId } = useParams();
  return <Deck key={JSON.stringify([sync.deck.identity, projectId])} scope={projectId ?? null} />;
}

function Deck({ scope }: ScopeProps) {
  const projects = useDeckProjects();
  const stats = useDeckStats(scope);
  const devices = useDevices().data;
  const rows = projects.data?.rows;
  useContentShown(!!rows && !!stats.data);
  const { state, project } = deckScope(rows, scope, {
    directoryReady: projects.isSuccess && !projects.isFetching && !projects.isPaused,
    project: stats.data?.scope,
    notFound: stats.error instanceof ApiError && stats.error.status === 404,
  });
  const phone = usePhone();
  const missing = state === 'missing';
  const deleted = missing && stats.error instanceof ApiError && stats.error.code === 'project_deleted';
  const active = !missing && state !== 'empty';
  const name = scope === null ? '首页' : deleted ? '项目已删除' : missing ? '找不到项目' : (project?.name ?? '项目');
  const navigate = useNavigate();
  const [search, setSearch] = useSearchParams();
  const [adding, setAdding] = useState(false);
  const without = (key: string) => {
    if (!search.has(key)) return;
    const next = new URLSearchParams(search);
    next.delete(key);
    void setSearch(next, { replace: true });
  };
  const closeAdd = () => {
    setAdding(false);
    without('add');
  };

  const [drawer, setDrawer] = useState<string | null>(null);
  const [created, setCreated] = useState<string | null>(null);
  const [draft] = useDeckDraft<StartDraft>('composer', scope);
  const composer = useRef<StartComposerHandle>(null);
  const scroll = useRef<HTMLDivElement>(null);
  useEntryScroll(scroll, 'deck-center-' + scope);
  const tag = (issue: DeckTag) => {
    setDrawer(null);
    composer.current?.addIssue(issue);
  };
  // The input is on the page: no dialog. While one of the page's own is open it is answered with nothing.
  const startHere = (projectId?: string) => {
    if (underDialog(scroll.current)) return true;
    if (scope !== null && projectId !== undefined && projectId !== scope) return false;
    setDrawer(null);
    composer.current?.focus(projectId);
    return true;
  };
  useShortcut('o', () => startHere(), active);
  usePageComposer(startHere, active);
  const asked = active && search.get('new') === '1';
  useEffect(() => {
    if (!asked) return;
    composer.current?.focus();
    without('new');
  });

  return (
    <>
      <DeckLayout
        scope={scope}
        name={name}
        detail={scope !== null && !missing && project ? projectPlace(project, devices) : undefined}
        settled={state === 'ready'}
        stats={
          state === 'empty' ? <p className="dk-empty">有了项目之后，这里是它的工作量。</p> : <Workload query={stats} />
        }
        drawer={
          active &&
          drawer && (
            <IssueDrawer
              key={drawer}
              scope={scope}
              id={drawer}
              onOpen={setDrawer}
              onClose={() => setDrawer(null)}
              onTag={tag}
            />
          )
        }
      >
        <div className="dk-dock">
          {scope === null && <UpdateCard />}
          {scope === null && <SetupCard />}
          {/* Without the list no project can be chosen to begin in; a project's own page does not need it. */}
          {scope === null && (projects.error || projects.isPaused) && <ReadNotice query={projects} name="项目列表" />}
          {active && (
            <StartComposer
              ref={composer}
              scope={scope}
              projects={rows}
              confirmedProject={project}
              onCreated={(id) => {
                // A filter could hide the Issue just noted.
                sync.deck.drafts.slot('filter', scope).set(undefined);
                setCreated(id);
              }}
            />
          )}
        </div>
        <div className="dk-scroll" ref={scroll}>
          {missing ? (
            <div className="dk-zero">
              <h2>{deleted ? '这个项目已经删除' : '找不到这个项目'}</h2>
              {deleted && scope !== null && <Link to={paths.projects({ deleted: scope })}>去恢复</Link>}
              <Link to={phone ? paths.phoneHome() : paths.deck()}>回到首页</Link>
            </div>
          ) : state === 'empty' ? (
            <NoProject add={() => setAdding(true)} />
          ) : (
            <IssueGroups
              scope={scope}
              selectedId={drawer}
              createdId={created}
              tagged={draft?.tags.map(({ id }) => id) ?? []}
              onOpen={setDrawer}
              onTag={(issue) => composer.current?.toggleIssue(issue)}
            />
          )}
        </div>
      </DeckLayout>
      {(adding || search.get('add') === '1') && (
        <FolderPicker
          purpose={{ kind: 'add' }}
          onClose={closeAdd}
          onDone={(id) => {
            setAdding(false);
            void navigate(paths.deck(id));
          }}
        />
      )}
    </>
  );
}
