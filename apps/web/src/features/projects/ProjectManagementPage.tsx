import { FolderPlus } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { useGoingTo } from '@/app/coordinator-switch.ts';
import { useEntryScroll } from '@/app/entry-memory.ts';
import { paths } from '@/app/paths.ts';
import { useProjectList } from '@/app/queries.ts';
import { CoordinatorFrame, usePhone } from '@/features/coordinator/CoordinatorFrame.tsx';
import { FolderPicker } from '@/features/folder-picker/FolderPicker.tsx';
import { FROM_LIST } from '@/lib/project-management.ts';
import { DeleteProject } from './DeleteProject.tsx';
import { FindProject, ProjectList } from './ProjectList.tsx';
import { ProjectSettingsDrawer, ProjectSettingsPage } from './ProjectSettings.tsx';
import '@/features/coordinator/coordinator.css';
import '@/features/deck/deck.css';
import './projects.css';

/**
 * 项目 (`/projects`): every Project, and the deleted ones. The settings of one (`/projects/:id/settings`)
 * lie over the list on a desktop and are a page of their own on a phone, opened from the project's page. One component for both addresses, so
 * that the list keeps its words, its folds and its place while one is opened and closed.
 */
export function ProjectManagementPage() {
  const { projectId } = useParams();
  const { state } = useLocation();
  const navigate = useNavigate();
  const phone = usePhone();
  const [search, setSearch] = useSearchParams();
  const wanted = search.get('deleted');
  const list = useProjectList();
  const [words, setWords] = useState('');
  const [showDeleted, setShowDeleted] = useState(wanted !== null);
  const [deleting, setDeleting] = useState<{ id: string; name: string } | null>(null);
  const [adding, setAdding] = useState(false);

  // Come to restore one, from a link on this page's own menu too.
  useEffect(() => {
    if (wanted !== null) setShowDeleted(true);
  }, [wanted]);

  const toList = () => void navigate(paths.projects(), { replace: true, preventScrollReset: true });
  const close = () => {
    if ((state as Partial<typeof FROM_LIST> | null)?.fromProjects) void navigate(-1);
    else toList();
  };
  const closeAdd = () => {
    setAdding(false);
    if (search.has('add')) setSearch({}, { replace: true });
  };

  const settings = projectId !== undefined && { id: projectId, onClose: close, onDelete: setDeleting };
  const body = (
    <ProjectList
      phone={phone}
      query={list}
      opened={projectId}
      words={words}
      onWords={setWords}
      deleted={{ shown: showDeleted, toggle: () => setShowDeleted(!showDeleted), wanted }}
      onAdd={() => setAdding(true)}
      onDelete={setDeleting}
    />
  );
  return (
    <Page look={!phone ? 'of-desk' : settings ? 'of-page' : 'of-list'}>
      {!phone ? (
        <>
          <header className="pm-head">
            <h1>项目</h1>
            <FindProject words={words} onWords={setWords} label="搜索项目" hint="搜索名字或路径" />
            <button type="button" className="pm-button go" onClick={() => setAdding(true)}>
              <FolderPlus aria-hidden size={15} />
              新增项目
            </button>
          </header>
          <Scroll>{body}</Scroll>
          {settings && <ProjectSettingsDrawer key={projectId} {...settings} />}
        </>
      ) : settings ? (
        <ProjectSettingsPage key={projectId} {...settings} />
      ) : (
        <Scroll>{body}</Scroll>
      )}
      {deleting && (
        <DeleteProject
          key={`delete ${deleting.id}`}
          {...deleting}
          onClose={() => setDeleting(null)}
          onDeleted={({ restorable }) => {
            setDeleting(null);
            if (restorable) setShowDeleted(true);
            if (projectId !== deleting.id) return;
            // On a phone the settings were come to from the page of the project that is gone.
            if (phone) void navigate(paths.projects(restorable ? { deleted: deleting.id } : {}), { replace: true });
            else close();
          }}
        />
      )}
      {(adding || search.get('add') === '1') && (
        <FolderPicker
          purpose={{ kind: 'add' }}
          onClose={closeAdd}
          onDone={(id, how) => {
            if (how === 'done') return closeAdd();
            setAdding(false);
            if (phone) void navigate(paths.deck(id));
            else void navigate(paths.projectSettings(id), { state: FROM_LIST, preventScrollReset: true });
          }}
        />
      )}
    </Page>
  );
}

/** The list fills the sheet it is on; the settings on a phone (`of-page`) scroll with the window. */
function Page({ look, children }: { look: 'of-desk' | 'of-list' | 'of-page'; children: ReactNode }) {
  const leaving = useGoingTo(undefined, look === 'of-desk') !== undefined;
  if (look === 'of-page') return <div className="crd dk pm">{children}</div>;
  return (
    <CoordinatorFrame>
      <div className={`crd dk pm ${look}`} data-leaving={leaving ? '' : undefined} inert={leaving}>
        {children}
      </div>
    </CoordinatorFrame>
  );
}

function Scroll({ children }: { children: ReactNode }) {
  const scroll = useRef<HTMLElement>(null);
  useEntryScroll(scroll, 'projects');
  return (
    <main ref={scroll} className="pm-body">
      {children}
    </main>
  );
}
