import { Plus } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { useEntryScroll } from '@/app/entry-memory.ts';
import { paths } from '@/app/paths.ts';
import { useDeckProjects, useDeckStats } from '@/app/queries.ts';
import { sync } from '@/app/runtime.ts';
import { underDialog, useShortcut } from '@/app/shortcuts.tsx';
import { FolderPicker } from '@/features/folder-picker/FolderPicker.tsx';
import { ApiError } from '@/lib/api/client.ts';
import { deckScope } from '@/lib/deck-shell.ts';
import { AttentionGroups } from './AttentionGroups.tsx';
import { CoordinatorRows } from './CoordinatorRows.tsx';
import { DeckHeader } from './DeckHeader.tsx';
import { DeckLayout, type Side } from './DeckLayout.tsx';
import { IssueDrawer } from './IssueDrawer.tsx';
import { IssueGroups } from './IssueGroups.tsx';
import { ProjectGrid } from './ProjectGrid.tsx';
import type { DeckTag, ScopeProps, StartComposerHandle } from './sections.ts';
import { StartComposer } from './StartComposer.tsx';
import { UpdateCard } from '@/features/update/UpdateCard.tsx';
import { SetupCard } from '../setup-guide/SetupCard.tsx';
import { Workload } from './Workload.tsx';

export function DeckPage() {
  const { projectId } = useParams();
  return <Deck key={JSON.stringify([sync.deck.identity, projectId])} scope={projectId ?? null} />;
}

function Deck({ scope }: ScopeProps) {
  const projects = useDeckProjects();
  const stats = useDeckStats(scope);
  const rows = projects.data?.rows;
  const { state, project } = deckScope(rows, scope, {
    directoryReady: projects.isSuccess && !projects.isFetching && !projects.isPaused,
    project: stats.data?.scope,
    notFound: stats.error instanceof ApiError && stats.error.status === 404,
  });
  const missing = state === 'missing';
  const deleted = missing && stats.error instanceof ApiError && stats.error.code === 'project_deleted';
  const active = !missing && state !== 'empty';
  const name = scope === null ? '全部' : deleted ? 'Project 已删除' : missing ? '找不到 Project' : (project?.name ?? 'Project');
  const detail =
    scope === null
      ? rows && `${rows.length} 个 Project`
      : !missing && project
        ? `${project.deviceName} · ${project.path}`
        : undefined;
  const navigate = useNavigate();
  const [search, setSearch] = useSearchParams();
  const [adding, setAdding] = useState(false);
  const add = () => setAdding(true);
  const closeAdd = () => {
    setAdding(false);
    if (search.get('add') === '1') {
      const next = new URLSearchParams(search);
      next.delete('add');
      void setSearch(next, { replace: true });
    }
  };

  const [overlay, setOverlay] = useState<Side | null>(null);
  const [drawer, setDrawer] = useState<{ id: string; restoreLeft: boolean } | null>(null);
  const [created, setCreated] = useState<string | null>(null);
  const composer = useRef<StartComposerHandle>(null);
  const scroll = useRef<HTMLDivElement>(null);
  useEntryScroll(scroll, 'deck-center-' + scope);
  const showComposer = () => {
    setOverlay(null);
    setDrawer(null);
  };
  const tag = (issue: DeckTag) => {
    showComposer();
    composer.current?.addIssue(issue);
  };
  // The input is on the page: no dialog. While one of the page's own is open it is answered with nothing.
  const startHere = () => {
    if (underDialog(scroll.current)) return true;
    showComposer();
    composer.current?.focus();
    return true;
  };
  useShortcut('o', startHere, active);

  return (
    <>
      <DeckLayout
        scope={scope}
        overlay={overlay}
        onOverlay={setOverlay}
        left={
          <>
            <ProjectGrid query={projects} scope={scope} selected={project} empty={state === 'empty'} onAdd={add} />
            {active && (
              <>
                <div className="dk-rule" />
                <IssueGroups
                  scope={scope}
                  selectedId={drawer?.id ?? null}
                  createdId={created}
                  onOpen={(id) => {
                    setDrawer({ id, restoreLeft: overlay === 'left' });
                    setOverlay(null);
                  }}
                  onTag={tag}
                />
              </>
            )}
          </>
        }
        right={
          state === 'empty' ? (
            <p className="dk-empty">有了 Project 之后，这里是它的工作量。</p>
          ) : (
            <Workload query={stats} />
          )
        }
        drawer={
          active &&
          drawer && (
            <IssueDrawer
              key={drawer.id}
              scope={scope}
              id={drawer.id}
              onOpen={(id) => setDrawer({ ...drawer, id })}
              onClose={() => {
                setDrawer(null);
                if (drawer.restoreLeft) setOverlay('left');
              }}
              onTag={tag}
            />
          )
        }
      >
        <DeckHeader name={name} detail={detail} />
        <div className="dk-dock">
          {scope === null && <UpdateCard />}
          {scope === null && <SetupCard />}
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
                setOverlay('left');
              }}
            />
          )}
        </div>
        <div className="dk-scroll" ref={scroll}>
          {missing ? (
            <div className="dk-zero">
              <h2>{deleted ? '这个 Project 已经删除' : '找不到这个 Project'}</h2>
              {deleted && scope !== null && <Link to={paths.projects({ deleted: scope })}>去恢复</Link>}
              <Link to={paths.deck()}>回到全部</Link>
            </div>
          ) : state === 'empty' ? (
            <div className="dk-zero">
              <h2>先添加一个 Project</h2>
              <p>
                Project 是你 Mac 上的一个文件夹，可以是代码仓库，也可以是文档文件夹。添加之后，在这里写一句话就能开一个 Coordinator，也能随手记 Issue。
              </p>
              <button onClick={add}>
                <Plus size={16} />
                添加 Project
              </button>
            </div>
          ) : (
            <div className="dk-execution">
              <AttentionGroups scope={scope} />
              <CoordinatorRows scope={scope} />
            </div>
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
