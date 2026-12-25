import { ChevronLeft, House } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { paths } from '@/app/paths.ts';
import { useProjectList } from '@/app/queries.ts';
import { useWorkPageColor } from '@/app/theme.tsx';
import { usePhone } from '@/features/coordinator/CoordinatorFrame.tsx';
import { CoordinatorMenu } from '@/features/deck/DeckHeader.tsx';
import { FolderPicker } from '@/features/folder-picker/FolderPicker.tsx';
import { DeleteProject } from './DeleteProject.tsx';
import { FROM_LIST, ProjectList } from './ProjectList.tsx';
import { ProjectSettingsDrawer, ProjectSettingsPage } from './ProjectSettings.tsx';
import './projects.css';

/**
 * Project 管理 (`/projects`): every Project, and the deleted ones. The settings of one (`/projects/:id/settings`)
 * lie over the list on a desktop and are a page of their own on a phone. One component for both addresses, so
 * that the list keeps its words, its folds and its place while one is opened and closed.
 */
export function ProjectManagementPage() {
  useWorkPageColor();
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
  return (
    <div className="crd dk pm">
      {settings && phone ? (
        <ProjectSettingsPage key={projectId} {...settings} />
      ) : (
        <>
          <header className="pm-head">
            <Link to={paths.home()} aria-label="回到首页" title="回到首页" className="pm-icon">
              {phone ? <ChevronLeft size={20} /> : <House size={18} />}
            </Link>
            <h1>Project 管理</h1>
            <CoordinatorMenu />
          </header>
          <main className="pm-body">
            <ProjectList
              query={list}
              opened={projectId}
              words={words}
              onWords={setWords}
              deleted={{ shown: showDeleted, toggle: () => setShowDeleted(!showDeleted), wanted }}
              onAdd={() => setAdding(true)}
              onDelete={setDeleting}
            />
          </main>
          {settings && <ProjectSettingsDrawer key={projectId} {...settings} />}
        </>
      )}
      {deleting && (
        <DeleteProject
          key={`delete ${deleting.id}`}
          {...deleting}
          onClose={() => setDeleting(null)}
          onDeleted={({ restorable }) => {
            setDeleting(null);
            if (restorable) setShowDeleted(true);
            if (projectId === deleting.id) close();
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
            void navigate(paths.projectSettings(id), { state: FROM_LIST, preventScrollReset: true });
          }}
        />
      )}
    </div>
  );
}
