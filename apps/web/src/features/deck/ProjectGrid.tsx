import { Plus, Settings } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { useEntryState } from '@/app/entry-memory.ts';
import { paths } from '@/app/paths.ts';
import type { useDeckProjects } from '@/app/queries.ts';
import { sync } from '@/app/runtime.ts';
import type { DeckCounts, DeckProject } from '@/lib/api/types.ts';
import { frequent, projectCells, watchUnread } from '@/lib/deck-shell.ts';
import { ProjectCounts } from './DeckList.tsx';
import { ReadNotice } from './ReadNotice.tsx';

type Projects = ReturnType<typeof useDeckProjects>;

function useUnread(query: Projects, scope: string | null) {
  const identity = sync.deck.identity;
  const data = query.data;
  const fresh = query.isSuccess && !query.isFetching && !query.isPaused;
  const [unread, setUnread] = useState(new Set<string>());
  useEffect(() => {
    if (!data) return;
    return watchUnread({ window, document, identity, scope, fresh, data, onChange: setUnread });
  }, [data, scope, identity, fresh]);
  return unread;
}

function Cell({
  id,
  name,
  counts,
  current,
  unread,
}: {
  id: string | null;
  name: string;
  counts: DeckCounts;
  current: boolean;
  unread: boolean;
}) {
  return (
    <Link className="dk-cell" to={paths.deck(id)} aria-current={current ? 'page' : undefined} title={name}>
      <span className="dk-name">{name}</span>
      <span className="dk-counts">
        <ProjectCounts counts={counts} />
      </span>
      {unread && <span role="img" aria-label="有新活动" className="dk-dot" />}
    </Link>
  );
}

export function ProjectGrid({
  query,
  scope,
  selected,
  empty,
  onAdd,
}: {
  query: Projects;
  scope: string | null;
  selected?: DeckProject;
  empty: boolean;
  onAdd: () => void;
}) {
  const { data } = query;
  const currentId = selected?.id ?? null;
  const unread = useUnread(query, currentId);
  const [more, setMore] = useEntryState('deck-projects-' + scope, false);
  const rows = data?.rows ?? [];
  const visible = projectCells(rows, currentId, more);
  const hiddenSelection = rows.findIndex((row) => row.id === currentId) >= frequent;
  return (
    <nav aria-label="Project">
      <ReadNotice query={query} name="项目列表" />
      {empty ? (
        <div className="dk-empty">
          <strong>还没有 Project</strong>
          <br />
          Issue 和 Coordinator 都记在 Project 下面。
        </div>
      ) : data && rows.length > 0 ? (
        <div className="dk-cells">
          <Cell id={null} name="全部" counts={data.totals} current={scope === null} unread={unread.size > 0} />
          {visible.map((row) => (
            <Cell
              key={row.id}
              id={row.id}
              name={row.name}
              counts={row}
              current={currentId === row.id}
              unread={unread.has(row.id)}
            />
          ))}
        </div>
      ) : (
        scope !== null && <Link to={paths.deck()}>全部</Link>
      )}
      <div className="dk-grid-actions">
        {rows.length > frequent && !hiddenSelection && (
          <button aria-expanded={more} onClick={() => setMore(!more)}>
            {more ? '收起' : `另外 ${rows.length - frequent} 个`}
          </button>
        )}
        {!empty && (
          <>
            <span style={{ flex: 1 }} />
            <Link to={paths.projects()}>Project 管理</Link>
          </>
        )}
        {selected && (
          <Link
            to={paths.projectSettings(selected.id)}
            aria-label={selected.name + ' 的设置'}
            title={selected.name + ' 的设置'}
          >
            <Settings size={16} />
          </Link>
        )}
        <button onClick={onAdd} aria-label="添加 Project" title="添加 Project">
          <Plus size={17} />
          {empty && '添加 Project'}
        </button>
      </div>
    </nav>
  );
}
