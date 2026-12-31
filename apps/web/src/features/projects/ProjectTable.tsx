import { Ellipsis, Settings, Trash2 } from 'lucide-react';
import { DropdownMenu as Drop } from 'radix-ui';
import { type DragEvent, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { paths } from '@/app/paths.ts';
import { useDeckCoordinators } from '@/app/queries.ts';
import { useListLayout } from '@/features/sidebar/use-list-layout.ts';
import type { Device, ManagedProject } from '@/lib/api/types.ts';
import { formatFull } from '@/lib/format.ts';
import { activeAt, coordinatorCounts, FROM_LIST, inOrder, projectFacts, projectPlace } from '@/lib/project-management.ts';
import { listTime } from '@/lib/sidebar-list.ts';

interface TableProps {
  projects: readonly ManagedProject[];
  devices: Device[] | undefined;
  now: Date;
  /** The one whose settings lie over the list. */
  opened: string | undefined;
  onDelete: (project: { id: string; name: string }) => void;
}

/** Every project on a desktop, in the order it has in the sidebar: dragging a row changes both. */
export function ProjectTable({ projects, devices, now, opened, onDelete }: TableProps) {
  const table = useListLayout();
  const counts = coordinatorCounts(useDeckCoordinators(null).data?.rows ?? []);
  const rows = inOrder(projects, table.layout.projects);
  const drag = useRowDrag((id, beside) =>
    table.placeProject(
      id,
      beside,
      rows.map((row) => row.id),
    ),
  );
  return (
    <>
      {table.failure && (
        <p role="alert" className="pm-hint red">
          {table.failure}
        </p>
      )}
      <div role="table" aria-label="项目" className="pm-table" {...drag.table}>
        <div role="row" className="pm-row pm-heads">
          {['名称', '文件夹', '正在工作', '等待或空闲', '等你处理', '最近活动'].map((name) => (
            <span key={name} role="columnheader">
              {name}
            </span>
          ))}
        </div>
        {rows.map((project) => {
          const { id, name, waitingCount, routerStopped } = project;
          const { working, rest } = counts.get(id) ?? { working: 0, rest: 0 };
          const { missing, words } = projectFacts(project, devices);
          const active = activeAt(project);
          const over = drag.over?.id === id ? (drag.over.after ? ' into after' : ' into') : '';
          return (
            <div
              key={id}
              role="row"
              className={`pm-row${over}${drag.moving === id ? ' dragged' : ''}`}
              data-id={id}
              data-opened={opened === id || undefined}
              draggable
              onDragStart={drag.start(id)}
            >
              <div role="cell">
                <Link to={paths.deck(id)} draggable={false} className="pm-open">
                  <b>{name}</b>
                </Link>
              </div>
              <span role="cell" className="pm-sub" title={words}>
                {missing && (
                  <>
                    <span className="red">找不到文件夹</span> ·{' '}
                  </>
                )}
                {projectPlace(project, devices)}
              </span>
              <Count n={working} />
              <Count n={rest} />
              <Count n={waitingCount} tone={routerStopped ? 'red' : 'amber'} />
              <time role="cell" className="pm-when" dateTime={active} title={formatFull(active)}>
                {listTime(active, now)}
              </time>
              <span role="cell" className="pm-more">
                <Drop.Root>
                  <Drop.Trigger type="button" className="pm-icon" aria-label={`「${name}」的操作`}>
                    <Ellipsis aria-hidden size={15} />
                  </Drop.Trigger>
                  <Drop.Content align="end" sideOffset={4} collisionPadding={8} className="dk-menu of-row">
                    <Drop.Item asChild>
                      <Link to={paths.projectSettings(id)} state={FROM_LIST} preventScrollReset>
                        <Settings aria-hidden />
                        设置
                      </Link>
                    </Drop.Item>
                    <Drop.Item className="red" onSelect={() => onDelete({ id, name })}>
                      <Trash2 aria-hidden />
                      删除…
                    </Drop.Item>
                  </Drop.Content>
                </Drop.Root>
              </span>
            </div>
          );
        })}
      </div>
    </>
  );
}

function Count({ n, tone = '' }: { n: number; tone?: string }) {
  return (
    <span role="cell" className={`pm-num ${n > 0 ? tone : 'zero'}`}>
      {n}
    </span>
  );
}

type Over = { id: string; after: boolean };

/** A row before or after another. */
function useRowDrag(place: (id: string, beside: Over) => void) {
  const [moving, setMoving] = useState<string | null>(null);
  const [over, setOver] = useState<Over | null>(null);
  const starts = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(starts.current), []);
  const at = (event: DragEvent<HTMLElement>): Over | null => {
    const node = (event.target as Element).closest<HTMLElement>('.pm-row[data-id]');
    const id = node?.dataset.id;
    if (!node || !id || id === moving) return null;
    const { top, height } = node.getBoundingClientRect();
    return { id, after: event.clientY > top + height / 2 };
  };
  const stop = () => {
    clearTimeout(starts.current);
    setMoving(null);
    setOver(null);
  };
  return {
    moving,
    over,
    start: (id: string) => (event: DragEvent<HTMLElement>) => {
      event.dataTransfer.effectAllowed = 'move';
      // Safari starts no drag without data.
      event.dataTransfer.setData('text/plain', '');
      // The browser takes its picture of the row first.
      starts.current = setTimeout(() => setMoving(id));
    },
    table: {
      onDragOver: (event: DragEvent<HTMLElement>) => {
        if (moving === null) return;
        event.preventDefault();
        const next = at(event);
        if (next?.id !== over?.id || next?.after !== over?.after) setOver(next);
      },
      onDrop: (event: DragEvent<HTMLElement>) => {
        if (moving === null) return;
        event.preventDefault();
        const to = at(event);
        if (to) place(moving, to);
        stop();
      },
      onDragEnd: stop,
    },
  };
}
