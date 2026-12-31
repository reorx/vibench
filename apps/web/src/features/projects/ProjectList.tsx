import { useMutation } from '@tanstack/react-query';
import { ChevronRight, FolderPlus, Search } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { Link } from 'react-router';
import { paths } from '@/app/paths.ts';
import { useDeckCoordinators, useDevices, type useProjectList } from '@/app/queries.ts';
import { sync } from '@/app/runtime.ts';
import { ReadNotice } from '@/features/deck/ReadNotice.tsx';
import { useListLayout } from '@/features/sidebar/use-list-layout.ts';
import { useNow } from '@/features/workbench/use-now.ts';
import type { DeletedProject, Device, ManagedProject } from '@/lib/api/types.ts';
import {
  activeAt,
  coordinatorCounts,
  deletedFacts,
  inOrder,
  matchesProject,
  projectFailure,
  projectPlace,
} from '@/lib/project-management.ts';
import { listTime } from '@/lib/sidebar-list.ts';
import { ProjectTable } from './ProjectTable.tsx';

interface ProjectListProps {
  phone: boolean;
  query: ReturnType<typeof useProjectList>;
  /** The one whose settings lie over the list. */
  opened: string | undefined;
  words: string;
  onWords: (words: string) => void;
  /** `wanted`: the one the user came to restore. */
  deleted: { shown: boolean; toggle: () => void; wanted: string | null };
  onAdd: () => void;
  onDelete: (project: { id: string; name: string }) => void;
}

export function ProjectList({ phone, query, opened, words, onWords, deleted, onAdd, onDelete }: ProjectListProps) {
  const devices = useDevices().data;
  const now = new Date(useNow());
  const all = query.data?.projects ?? [];
  const shown = all.filter((project) => matchesProject(project, words));
  const gone = query.data?.deleted ?? [];
  return (
    <>
      {phone && (
        <div className="pm-tools">
          <FindProject words={words} onWords={onWords} label="搜索项目" hint="搜索名字或路径" />
          <button type="button" className="pm-button go" onClick={onAdd}>
            <FolderPlus aria-hidden size={17} />
            新增
          </button>
        </div>
      )}
      <ReadNotice query={query} name="项目列表" />
      {shown.length > 0 &&
        (phone ? (
          <PhoneRows projects={shown} devices={devices} now={now} />
        ) : (
          <ProjectTable projects={shown} devices={devices} now={now} opened={opened} onDelete={onDelete} />
        ))}
      {query.data && shown.length === 0 && (
        <p className="pm-none">{all.length > 0 ? '没有对得上的项目。' : '还没有项目。'}</p>
      )}
      {gone.length > 0 && (
        <section className="pm-gone" aria-label="已删除的项目">
          <button type="button" className="pm-fold" aria-expanded={deleted.shown} onClick={deleted.toggle}>
            已删除的 · {gone.length}
            <ChevronRight aria-hidden size={13} />
          </button>
          {deleted.shown &&
            gone.map((project) => (
              <DeletedRow
                key={project.id}
                project={project}
                devices={devices}
                now={now}
                wanted={deleted.wanted === project.id}
              />
            ))}
        </section>
      )}
    </>
  );
}

export function FindProject({
  words,
  onWords,
  label,
  hint,
}: Pick<ProjectListProps, 'words' | 'onWords'> & { label: string; hint: string }) {
  return (
    <label className="pm-find">
      <Search aria-hidden size={14} />
      <input
        type="search"
        aria-label={label}
        placeholder={hint}
        autoComplete="off"
        spellCheck={false}
        value={words}
        onChange={(event) => onWords(event.target.value)}
      />
    </label>
  );
}

/** On a phone, in the order the sidebar has: a row opens the project's page, where its settings are too. */
function PhoneRows({ projects, devices, now }: { projects: ManagedProject[]; devices: Device[] | undefined; now: Date }) {
  const { layout } = useListLayout();
  const counts = coordinatorCounts(useDeckCoordinators(null).data?.rows ?? []);
  return (
    <div className="pm-table">
      {inOrder(projects, layout.projects).map((project) => {
        const { id, name, path, waitingCount, routerStopped, folder } = project;
        const working = counts.get(id)?.working ?? 0;
        return (
          <div key={id} className="pm-row">
            <Link to={paths.deck(id)} className="pm-open">
              <b>{name}</b>
              <span className="pm-sub" title={path}>
                {folder === 'missing' && (
                  <>
                    <span className="red">找不到文件夹</span> ·{' '}
                  </>
                )}
                {projectPlace(project, devices)}
              </span>
            </Link>
            {working > 0 && (
              <span className="pm-works">
                <span aria-hidden className="si si-working" />
                <span aria-label={`${working} 个 Coordinator 在工作`}>{working}</span>
              </span>
            )}
            {waitingCount > 0 && (
              <span className={routerStopped ? 'pm-waits red' : 'pm-waits'} aria-label={`${waitingCount} 件等你处理`}>
                {waitingCount}
              </span>
            )}
            <time className="pm-when" dateTime={activeAt(project)}>
              {listTime(activeAt(project), now)}
            </time>
          </div>
        );
      })}
    </div>
  );
}

function DeletedRow({
  project,
  devices,
  now,
  wanted,
}: {
  project: DeletedProject;
  devices: Device[] | undefined;
  now: Date;
  wanted: boolean;
}) {
  const { id, name, path, deviceName, deviceRemoved } = project;
  const row = useRef<HTMLDivElement>(null);
  const restore = useMutation({
    mutationFn: () => sync.deck.restoreProject(id),
    networkMode: 'always',
    retry: false,
  });
  useEffect(() => {
    if (wanted) row.current?.scrollIntoView({ block: 'center' });
  }, [wanted]);
  return (
    <div ref={row} className="pm-row pm-deleted" data-opened={wanted || undefined}>
      <div>
        <b>{name}</b>
        <span className="pm-sub" title={path}>
          {deletedFacts(project, devices, now)}
        </span>
        {deviceRemoved && <span className="pm-sub">{deviceName} 已经移除，重新接入以后才能恢复。</span>}
        {restore.error && (
          <span role="alert" className="pm-sub red">
            {projectFailure('恢复', restore.error)}
          </span>
        )}
      </div>
      {!deviceRemoved && (
        <button
          type="button"
          className="pm-button"
          aria-label={`恢复「${name}」`}
          disabled={restore.isPending}
          onClick={() => restore.mutate()}
        >
          {restore.isPending ? '正在恢复' : '恢复'}
        </button>
      )}
    </div>
  );
}
