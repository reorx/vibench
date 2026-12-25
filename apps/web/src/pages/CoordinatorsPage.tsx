import { useState } from 'react';
import { FolderPicker } from '@/features/folder-picker/FolderPicker.tsx';
import { UpdateCard } from '@/features/update/UpdateCard.tsx';
import { SetupCard } from '@/features/setup-guide/SetupCard.tsx';
import { CoordinatorMenu } from '@/features/deck/DeckHeader.tsx';
import { useNavigate, useSearchParams } from 'react-router';
import { useContentShown } from '@/app/content-shown.ts';
import { useCoordinatorList } from '@/app/coordinator-queries.ts';
import { paths } from '@/app/paths.ts';
import { useDevices, useProjects } from '@/app/queries.ts';
import { sync } from '@/app/runtime.ts';
import { CoordinatorHomePage } from '@/features/coordinator/CoordinatorHomePage.tsx';
import { CoordinatorFrame, usePhone } from '@/features/coordinator/CoordinatorFrame.tsx';
import { useMobileInbox } from '@/features/coordinator/MobileInbox.tsx';
import { ProviderStatus, useProviderStatus } from '@/features/agents/ProviderStatus.tsx';
import { useNow } from '@/features/workbench/use-now.ts';
import { commandFailure, errorWords } from '@/lib/coordinator-error.ts';
import { COORDINATOR_PROVIDER_CHOICE } from '@/lib/deck-composer.ts';
import { coordinatorRow, projectChoices } from '@/lib/coordinator-view.ts';
import type { CreateCoordinatorInput } from '@/lib/api/types.ts';

/** The Coordinator home page (`/`), with the server's list and the registered projects. */
export function CoordinatorsPage() {
  const navigate = useNavigate();
  const phone = usePhone();
  const [search, setSearch] = useSearchParams();
  const [adding, setAdding] = useState(false);
  function close() {
    setAdding(false);
    if (search.has('add')) {
      const next = new URLSearchParams(search);
      next.delete('add');
      void setSearch(next, { replace: true });
    }
  }
  return (
    <CoordinatorFrame>
      <Home add={() => setAdding(true)} />
      {(adding || search.get('add') === '1') && (
        <FolderPicker
          purpose={{ kind: 'add' }}
          onClose={close}
          onDone={(id) => {
            setAdding(false);
            // The phone's home page is of every Project: there it is seen in the list.
            void navigate(phone ? paths.projects() : paths.deck(id));
          }}
        />
      )}
    </CoordinatorFrame>
  );
}

function Home({ add }: { add: () => void }) {
  const navigate = useNavigate();
  const now = useNow();
  const list = useCoordinatorList();
  useContentShown(list.data !== undefined);
  const projects = useProjects();
  const devices = useDevices();
  const providerStatus = useProviderStatus();
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const names = new Map((projects.data ?? []).map((project) => [project.id, project.name]));
  const phone = usePhone();
  const inbox = useMobileInbox(phone ? list.data : undefined, names, new Date(now));
  const create = (projectId: string, { provider, ...options }: Omit<CreateCoordinatorInput, 'projectId'>) => {
    setCreating(true);
    setCreateError(null);
    sync.coordinators.create(projectId, provider ?? undefined, options).then(
      (id) => void navigate(paths.coordinator(id), { state: { fromHome: true } }),
      (error: unknown) => {
        setCreating(false);
        setCreateError(commandFailure('create', error));
      },
    );
  };
  return (
    <CoordinatorHomePage
      mobile={phone ? inbox : undefined}
      updateCard={
        phone && (
          <>
            <UpdateCard />
            <SetupCard />
          </>
        )
      }
      coordinators={(list.data?.coordinators ?? []).map((summary) => coordinatorRow(summary, names))}
      projects={projectChoices(projects.data ?? [], devices.data ?? [])}
      now={new Date(now)}
      list={{
        loading: list.data === undefined && !list.error,
        error: list.data === undefined && list.error ? errorWords(list.error) : null,
        onRetry: () => void list.refetch(),
      }}
      projectList={{
        loading: projects.isPending,
        error: projects.data === undefined && projects.error ? errorWords(projects.error) : null,
        onRetry: () => void projects.refetch(),
      }}
      creating={creating}
      createError={createError}
      apiAvailable={COORDINATOR_PROVIDER_CHOICE ? providerStatus.apiAvailable : undefined}
      providerStatus={<ProviderStatus status={providerStatus} showMissing />}
      onOpen={(id, target) => void navigate(paths.coordinator(id, { target }), { state: { fromHome: true } })}
      onCreate={create}
      menu={<CoordinatorMenu />}
      onAddProject={add}
    />
  );
}
