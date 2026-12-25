import { useMutation } from '@tanstack/react-query';
import { ChevronRight, Ellipsis, House, Plus, Search, Settings, Trash2 } from 'lucide-react';
import { DropdownMenu as Drop } from 'radix-ui';
import { useEffect, useRef } from 'react';
import { Link } from 'react-router';
import { paths } from '@/app/paths.ts';
import { useDevices, type useProjectList } from '@/app/queries.ts';
import { sync } from '@/app/runtime.ts';
import { ReadNotice } from '@/features/deck/ReadNotice.tsx';
import { useNow } from '@/features/workbench/use-now.ts';
import type { DeletedProject, Device, ManagedProject } from '@/lib/api/types.ts';
import { formatFull } from '@/lib/format.ts';
import {
  activeAt,
  activeWhen,
  byActivity,
  deletedFacts,
  matchesProject,
  projectFacts,
  projectFailure,
} from '@/lib/project-management.ts';

/** From a link in the list: closing the settings goes back to it, where it was scrolled. */
export const FROM_LIST = { fromProjects: true };

interface ProjectListProps {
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

export function ProjectList({ query, opened, words, onWords, deleted, onAdd, onDelete }: ProjectListProps) {
  const devices = useDevices().data;
  const now = new Date(useNow());
  const all = byActivity(query.data?.projects ?? []);
  const shown = all.filter((project) => matchesProject(project, words));
  const gone = query.data?.deleted ?? [];
  return (
    <>
      <div className="pm-tools">
        <h2>{query.data && `${all.length} 个 Project`}</h2>
        <label className="pm-find">
          <Search aria-hidden size={15} />
          <input
            type="search"
            aria-label="按名字或路径找 Project"
            placeholder="按名字或路径找"
            autoComplete="off"
            spellCheck={false}
            value={words}
            onChange={(event) => onWords(event.target.value)}
          />
        </label>
        <button type="button" className="pm-button go" onClick={onAdd}>
          <Plus aria-hidden size={16} />
          添加 Project
        </button>
      </div>
      <ReadNotice query={query} name="Project 列表" />
      {shown.length > 0 && (
        <div role="table" aria-label="Project" className="pm-table">
          <div role="row" className="pm-row pm-heads">
            <span role="columnheader">按最近活动排</span>
            <span role="columnheader">等你处理</span>
            <span role="columnheader">进行中的 Coordinator</span>
            <span role="columnheader">open 的 Issue</span>
            <span role="columnheader">最近活动</span>
          </div>
          {shown.map((project) => (
            <ProjectRow
              key={project.id}
              project={project}
              devices={devices}
              now={now}
              opened={opened === project.id}
              onDelete={() => onDelete(project)}
            />
          ))}
        </div>
      )}
      {query.data && shown.length === 0 && (
        <p className="pm-none">{all.length > 0 ? '没有对得上的 Project。' : '还没有 Project。'}</p>
      )}
      {gone.length > 0 && (
        <section className="pm-gone" aria-label="已删除的 Project">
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

function ProjectRow({
  project,
  devices,
  now,
  opened,
  onDelete,
}: {
  project: ManagedProject;
  devices: Device[] | undefined;
  now: Date;
  opened: boolean;
  onDelete: () => void;
}) {
  const { id, name, path, waitingCount, routerStopped, openCoordinatorCount, openIssueCount } = project;
  const facts = projectFacts(project, devices);
  const settings = { to: paths.projectSettings(id), state: FROM_LIST };
  const tone = routerStopped ? 'red' : 'amber';
  const when = activeWhen(project, now);
  return (
    <div role="row" className="pm-row" data-opened={opened || undefined}>
      <div role="cell">
        <Link {...settings} preventScrollReset={!isPhone()} className="pm-open">
          <b>{name}</b>
          <span className="pm-sub" title={path}>
            {facts.missing && (
              <>
                <span className="red">找不到文件夹</span> ·{' '}
              </>
            )}
            {facts.words}
          </span>
          <span className="pm-counts">
            {waitingCount > 0 && <span className={tone}>等你 {waitingCount}</span>}
            {openCoordinatorCount > 0 && <span>{openCoordinatorCount} 个 Coordinator</span>}
            {openIssueCount > 0 && <span>{openIssueCount} 个 Issue</span>}
            <span>{when}</span>
          </span>
        </Link>
      </div>
      <Count n={waitingCount} tone={tone} />
      <Count n={openCoordinatorCount} />
      <Count n={openIssueCount} />
      <time role="cell" className="pm-when" dateTime={activeAt(project)} title={formatFull(activeAt(project))}>
        {when}
      </time>
      <span role="cell" className="pm-more">
        <Drop.Root>
          <Drop.Trigger type="button" className="pm-icon" aria-label={`「${name}」的操作`}>
            <Ellipsis aria-hidden size={16} />
          </Drop.Trigger>
          <Drop.Content align="end" sideOffset={4} collisionPadding={8} className="dk-menu of-row">
            <Drop.Item asChild>
              <Link to={paths.deck(id)}>
                <House aria-hidden />
                在首页打开
              </Link>
            </Drop.Item>
            <Drop.Item asChild>
              <Link {...settings} preventScrollReset>
                <Settings aria-hidden />
                设置
              </Link>
            </Drop.Item>
            <Drop.Item className="red" onSelect={onDelete}>
              <Trash2 aria-hidden />
              删除…
            </Drop.Item>
          </Drop.Content>
        </Drop.Root>
      </span>
      <ChevronRight aria-hidden size={16} className="pm-chevron" />
    </div>
  );
}

/** Asked as the row is drawn: on a phone the settings are a page, which opens at its top. */
const isPhone = () => !window.matchMedia('(min-width: 768px)').matches;

function Count({ n, tone = '' }: { n: number; tone?: string }) {
  return (
    <span role="cell" className={`pm-num ${n > 0 ? tone : 'zero'}`}>
      {n > 0 ? n : '–'}
    </span>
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
