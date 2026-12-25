import { useMutation } from '@tanstack/react-query';
import { ChevronLeft, X } from 'lucide-react';
import { Dialog } from 'radix-ui';
import { useId, useState } from 'react';
import { Link } from 'react-router';
import { paths } from '@/app/paths.ts';
import { useDevices, useProjectDetails } from '@/app/queries.ts';
import { sync } from '@/app/runtime.ts';
import { ReadNotice } from '@/features/deck/ReadNotice.tsx';
import { FolderPicker } from '@/features/folder-picker/FolderPicker.tsx';
import { ApiError } from '@/lib/api/client.ts';
import type { ProjectDetailsResponse } from '@/lib/api/types.ts';
import { dayOf } from '@/lib/format.ts';
import { countWords, moveBlock, NOT_GIT, projectFailure, shortPath } from '@/lib/project-management.ts';

interface ProjectSettingsProps {
  id: string;
  onClose: () => void;
  onDelete: (project: { id: string; name: string }) => void;
}

/** On a desktop: from the right, over the list. */
export function ProjectSettingsDrawer({ id, onClose, onDelete }: ProjectSettingsProps) {
  const query = useProjectDetails(id);
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Overlay className="pm-veil" />
      <Dialog.Content
        className="pm-side"
        aria-describedby={undefined}
        // The name would be marked by an input focused first, as if it were to be changed.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (event.currentTarget as HTMLElement).focus({ preventScroll: true });
        }}
      >
        <header>
          <Dialog.Title>{query.data?.project.name ?? 'Project'}</Dialog.Title>
          <Dialog.Close className="pm-icon" aria-label="关上设置" title="关上设置">
            <X aria-hidden size={18} />
          </Dialog.Close>
        </header>
        <div className="pm-settings">
          <Settings id={id} query={query} onDelete={onDelete} />
        </div>
      </Dialog.Content>
    </Dialog.Root>
  );
}

/** On a phone: a page. */
export function ProjectSettingsPage({ id, onClose, onDelete }: ProjectSettingsProps) {
  const query = useProjectDetails(id);
  return (
    <>
      <header className="pm-head">
        <button type="button" className="pm-icon" aria-label="回到 Project 管理" onClick={onClose}>
          <ChevronLeft aria-hidden size={20} />
        </button>
        <h1>{query.data?.project.name ?? 'Project'}</h1>
      </header>
      <main className="pm-settings">
        <Settings id={id} query={query} onDelete={onDelete} />
      </main>
    </>
  );
}

function Settings({
  id,
  query,
  onDelete,
}: Pick<ProjectSettingsProps, 'id' | 'onDelete'> & { query: ReturnType<typeof useProjectDetails> }) {
  const { data, error } = query;
  if (error instanceof ApiError && error.code === 'project_deleted')
    return (
      <p>
        这个 Project 已经删除，它的记录都留着。
        <Link to={paths.projects({ deleted: id })} className="pm-link">
          去恢复
        </Link>
      </p>
    );
  return (
    <>
      <ReadNotice query={query} name="这个 Project" />
      {data && <Facts data={data} onDelete={onDelete} />}
    </>
  );
}

function Facts({ data, onDelete }: { data: ProjectDetailsResponse; onDelete: ProjectSettingsProps['onDelete'] }) {
  const { project, coordinators, issues } = data;
  const { id, name, path, git, currentBranch, deviceId, deviceName, createdAt, folder } = project;
  const device = useDevices().data?.find((each) => each.id === deviceId);
  const [moving, setMoving] = useState(false);
  const lost = folder === 'missing';
  const block = moveBlock(data, device);
  const move = (
    <button type="button" className={`pm-button${lost ? ' go' : ''}`} disabled={block !== null} onClick={() => setMoving(true)}>
      {lost ? '重新选…' : '换文件夹…'}
    </button>
  );
  return (
    <>
      {lost && (
        <div className="pm-lost">
          <p>
            {deviceName} 上找不到这个文件夹，可能被移走或改了名。选一次它现在的位置，Issue 和 Coordinator
            的记录都接着用。
          </p>
          {move}
          {block && <p>{block}</p>}
        </div>
      )}
      <Name id={id} name={name} />
      <div className="pm-field">
        <h2>文件夹</h2>
        <div className="pm-line">
          <p className="pm-path" title={path}>
            {shortPath(path)}
          </p>
          {!lost && move}
        </div>
        {!lost && <p className="pm-hint">{block ?? '文件夹在电脑上移走或改名以后，在这里换成新的位置。'}</p>}
        {!git && !lost && (
          <p className="pm-hint">
            不是 git 仓库：可以开 Coordinator，Issue 要交给 Coordinator
            做。Agent 直接编辑的文件能看到改动，用命令改的看不到，改坏了没法恢复。
          </p>
        )}
      </div>
      <dl className="pm-facts">
        <dt>设备</dt>
        <dd>
          {deviceName}
          {device && ` · ${device.online ? '在线' : '离线'}`}
        </dd>
        {!lost && (
          <>
            <dt>git</dt>
            <dd>{git ? (currentBranch === null ? '是 git 仓库' : `${currentBranch} 分支`) : NOT_GIT}</dd>
          </>
        )}
        <dt>Coordinator</dt>
        <dd>{countWords([coordinators.open, '进行中'], [coordinators.ended, '已结束'])}</dd>
        <dt>Issue</dt>
        <dd>{countWords([issues.open, ' open'], [issues.closed, '已关掉'])}</dd>
        <dt>添加于</dt>
        <dd>{dayOf(createdAt)}</dd>
      </dl>
      <div className="pm-end">
        <Link to={paths.deck(id)} className="pm-button">
          在首页打开
        </Link>
        <button type="button" className="pm-button quiet red" onClick={() => onDelete({ id, name })}>
          删除 Project…
        </button>
      </div>
      {moving && (
        <FolderPicker
          purpose={{ kind: 'move', project: { id, name, path } }}
          deviceId={deviceId}
          onClose={() => setMoving(false)}
          onDone={() => setMoving(false)}
        />
      )}
    </>
  );
}

/** Saved by its button or Enter; the button is there once there is something to save. */
function Name({ id, name }: { id: string; name: string }) {
  const field = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (wanted: string) => sync.deck.renameProject(id, wanted),
    onSuccess: () => setDraft(null),
    networkMode: 'always',
    retry: false,
  });
  // Until it is read again the old name would come back for a moment.
  const shown = draft ?? (save.data && save.data.name !== name && save.isSuccess ? save.data.name : name);
  const changed = draft !== null && draft !== name && draft.trim() !== '';
  return (
    <form
      className="pm-field"
      onSubmit={(event) => {
        event.preventDefault();
        if (changed && !save.isPending) save.mutate(draft);
      }}
    >
      <label htmlFor={field}>名字</label>
      <div className="pm-line">
        <input
          id={field}
          value={shown}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => {
            save.reset();
            setDraft(event.target.value);
          }}
        />
        {changed && (
          <button type="submit" className="pm-button go" disabled={save.isPending}>
            {save.isPending ? '正在保存' : '保存'}
          </button>
        )}
      </div>
      {save.error ? (
        <p role="alert" className="pm-hint red">
          {projectFailure('改名', save.error)}
        </p>
      ) : (
        <p className="pm-hint">只改 Vibench 里显示的名字，文件夹不改名。</p>
      )}
    </form>
  );
}
