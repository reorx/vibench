import { cn } from 'cn';
import { ChevronRight, Plus } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { v1 } from '@/app/paths.ts';
import { useDevices, useProject, useProjects, useWorkbench } from '@/app/queries.ts';
import { ApiFault, Lamp, Page, RowsSkeleton, TopBar } from '@/components/panel.tsx';
import { Button } from '@/components/ui/button';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { FolderPicker } from '@/features/folder-picker/FolderPicker.tsx';
import { Dot } from '@/features/home/parts.tsx';
import { useNow } from '@/features/workbench/use-now.ts';
import type { Device, ProjectSummary } from '@/lib/api/types.ts';
import { CATEGORY_TYPES, type KnownCategoryType } from '@/lib/board.ts';
import { activityWhen, type ProjectGlance, projectGlances } from '@/lib/home.ts';
import { stateParam } from '@/lib/issue-list.ts';

/**
 * 项目 (the home-and-projects spec「项目列表」): one row a project, the latest stir first, with how
 * many of its issues are in each of the six categories and a lamp when some wait on the user or are
 * at work; a count opens the project's list of that category alone. 全部 / 有在跑的, and the totals
 * under the table. Devices are reached from the menu; they are read here for the projects' masters
 * and for 添加项目.
 */
export function ProjectsPage() {
  const devices = useDevices();
  const projects = useProjects();
  // Who waits and who works: the Workbench's cards, as the home page counts them.
  const workbench = useWorkbench();
  const now = new Date(useNow());
  const navigate = useNavigate();
  const [search] = useSearchParams();
  const [adding, setAdding] = useState(() => search.get('add') === '1');
  const [running, setRunning] = useState(false);
  const empty = projects.data?.length === 0;
  const glances = projects.data ? projectGlances(projects.data, workbench.data?.cards ?? [], now) : undefined;
  const shown = running ? glances?.filter((glance) => glance.waiting > 0 || glance.working > 0) : glances;

  return (
    <>
      <TopBar crumbs={[{ label: '项目' }]} wide />
      <Page wide className="space-y-6">
        <section aria-labelledby="projects-heading">
          <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
            <h2 id="projects-heading" className="text-sm font-bold text-muted-foreground">
              {projects.data ? `${projects.data.length} 个项目` : '项目'}
            </h2>
            {glances && glances.length > 0 && (
              <ToggleGroup
                type="single"
                value={running ? 'running' : 'all'}
                onValueChange={(value) => value && setRunning(value === 'running')}
                aria-label="显示哪些项目"
                variant="outline"
                size="sm"
                spacing={0}
              >
                <ToggleGroupItem value="all">全部</ToggleGroupItem>
                <ToggleGroupItem value="running">有在跑的</ToggleGroupItem>
              </ToggleGroup>
            )}
            {!empty && (
              <Button variant="secondary" size="sm" className="ml-auto" onClick={() => setAdding(true)}>
                <Plus />
                添加项目
              </Button>
            )}
          </div>

          {empty && (
            <div className="space-y-3 rounded-lg border border-dashed border-input p-4 text-sm leading-relaxed text-muted-foreground">
              <p>项目是电脑上的一个文件夹，可以是代码仓库，也可以是文档文件夹。</p>
              <Button size="sm" onClick={() => setAdding(true)}>
                <Plus />
                添加项目
              </Button>
            </div>
          )}

          {projects.isPending ? (
            <RowsSkeleton />
          ) : projects.error ? (
            <ApiFault error={projects.error} title="读不到项目列表" />
          ) : projects.data.length === 0 ? null : shown!.length === 0 ? (
            <p className="rounded-lg border border-dashed border-input p-4 text-sm leading-relaxed text-muted-foreground">
              没有在跑的项目：没有等你的 Issue，也没有 Agent 在工作。
            </p>
          ) : (
            <ProjectTable glances={shown!} devices={devices.data} now={now} />
          )}
        </section>
      </Page>
      {adding && (
        <FolderPicker
          purpose={{ kind: 'add' }}
          onClose={() => setAdding(false)}
          onDone={(id) => {
            setAdding(false);
            void navigate(v1.project(id));
          }}
        />
      )}
    </>
  );
}

/** The six categories every project has, in their order: the table's columns, by type. */
const COLUMNS = CATEGORY_TYPES;
const COLUMN_NAMES: Record<KnownCategoryType, string> = {
  backlog: 'Backlog',
  todo: 'To Do',
  in_progress: 'In Progress',
  in_review: 'In Review',
  to_merge: 'To Merge',
  done: 'Done',
};

/**
 * The project's name, then a count a column, then the arrow: one grid for the whole table, each row a
 * subgrid of it. On a phone a count column is as wide as the longest word of its heading, so that a
 * name folds between its words, never inside one, and the project's name keeps what is left.
 */
const TABLE =
  'grid grid-cols-[0.5rem_minmax(0,1fr)_repeat(6,minmax(1.75rem,min-content))_1rem_0.5rem] gap-x-1 sm:grid-cols-[0.375rem_minmax(0,1fr)_repeat(6,3.5rem)_1.25rem_0.375rem] sm:gap-x-1.5';
/** A row: the edge tracks of the table are its 12px of padding (a subgrid's own padding would eat into its tracks). */
const GRID = 'col-span-full grid grid-cols-subgrid items-center [&>:first-child]:col-start-2';

function countOf(project: ProjectSummary, type: string): number {
  return project.categoryCounts.find((category) => category.type === type)?.count ?? 0;
}

/** A column's heading: the category's name as the projects have it (the first that has it), else the usual one. */
function columnName(glances: ProjectGlance[], type: KnownCategoryType): string {
  for (const { project } of glances) {
    const named = project.categoryCounts.find((category) => category.type === type);
    if (named) return named.name;
  }
  return COLUMN_NAMES[type];
}

function ProjectTable({ glances, devices, now }: { glances: ProjectGlance[]; devices: Device[] | undefined; now: Date }) {
  const names = COLUMNS.map((type) => columnName(glances, type));
  const totals = COLUMNS.map((type) => glances.reduce((sum, { project }) => sum + countOf(project, type), 0));
  return (
    <div role="table" aria-label="项目" className={cn(TABLE, 'overflow-hidden rounded-lg border border-panel-edge bg-card')}>
      <div role="row" className={cn(GRID, 'border-b border-rule py-2')}>
        <span role="columnheader" className="truncate text-xs font-bold text-muted-foreground">
          项目
          <Dot />
          按最近动静排
        </span>
        {names.map((name, index) => (
          <span
            key={COLUMNS[index]}
            role="columnheader"
            className="text-right text-[0.6875rem] leading-tight font-bold text-muted-foreground"
          >
            {name}
          </span>
        ))}
        <span aria-hidden />
      </div>
      {glances.map((glance) => (
        <ProjectRow
          key={glance.project.id}
          glance={glance}
          names={names}
          device={devices?.find((device) => device.id === glance.project.deviceId)}
          now={now}
        />
      ))}
      <div role="row" className={cn(GRID, 'border-t border-rule bg-secondary py-2.5')}>
        <span role="rowheader" className="truncate text-[0.8125rem] font-bold text-muted-foreground">
          合计 {totals.reduce((sum, count) => sum + count, 0)} 个 Issue
        </span>
        {totals.map((count, index) => (
          <Count key={COLUMNS[index]} count={count} name={names[index]!} />
        ))}
        <span aria-hidden />
      </div>
    </div>
  );
}

/**
 * One project: the row opens it (its name is a link stretched over the row), a count opens its list of
 * that category alone. A count of 0 is faded and opens nothing.
 */
function ProjectRow({
  glance,
  names,
  device,
  now,
}: {
  glance: ProjectGlance;
  names: string[];
  device: Device | undefined;
  now: Date;
}) {
  const { project, waiting, working, lastActivityAt } = glance;
  useProject(project.git ? undefined : project.id);
  return (
    <div
      role="row"
      data-project-id={project.id}
      className={cn(GRID, 'relative border-b border-rule py-2.5 transition-colors last-of-type:border-b-0 hover:bg-secondary has-[a:active]:bg-accent')}
    >
      <div role="rowheader" className="min-w-0">
        <div className="flex min-w-0 items-center gap-2">
          <Link
            to={v1.project(project.id)}
            className="min-w-0 truncate font-bold outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
          >
            {project.name}
          </Link>
          {waiting > 0 && <Lamp tone="ask" size="sm" label={`${waiting} 个 Issue 在等你`} />}
          {working > 0 && <Lamp tone="work" size="sm" breathe label={`${working} 个 Issue 的 Agent 在工作`} />}
        </div>
        <p className="truncate text-xs text-muted-foreground">
          {[
            !project.git ? <span key="branch">不是 git 仓库</span> : project.currentBranch && <span key="branch" className="font-mono">{project.currentBranch}</span>,
            device && <span key="device">{device.name}</span>,
            lastActivityAt && (
              <time key="stir" className="font-mono tabular" dateTime={lastActivityAt}>
                {activityWhen(lastActivityAt, now)}
              </time>
            ),
          ]
            .filter(Boolean)
            .flatMap((part, index) => (index === 0 ? [part] : [<Dot key={index} />, part]))}
        </p>
      </div>
      {COLUMNS.map((type, index) => (
        <Count key={type} count={countOf(project, type)} name={names[index]!} to={v1.project(project.id, { state: stateParam(type) })} />
      ))}
      <ChevronRight aria-hidden className="size-3.5 justify-self-end text-muted-foreground sm:size-4" />
    </div>
  );
}

/** A count in mono, right-aligned; 0 faded. With `to` (and more than 0) it opens the project's list of that category. */
function Count({ count, name, to }: { count: number; name: string; to?: string }) {
  const text = cn('text-right font-mono text-[0.9375rem] tabular', count === 0 ? 'font-normal text-muted-foreground opacity-55' : 'font-bold');
  if (!to || count === 0)
    return (
      <span role="cell" className={text} aria-label={`${count} 个 ${name}`}>
        {count}
      </span>
    );
  return (
    <span role="cell" className="relative z-[1] text-right">
      <Link
        to={to}
        aria-label={`${count} 个 ${name}`}
        title={`只看 ${name}`}
        // The pad sticks out to the right, so that the digit stands where the zeros and the totals stand.
        className={cn(text, '-mr-1 inline-block min-w-8 rounded-sm px-1 py-1 hover:bg-accent hover:underline')}
      >
        {count}
      </Link>
    </span>
  );
}
