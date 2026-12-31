import { Link } from 'react-router';
import { paths } from '@/app/paths.ts';
import type { useDeckStats } from '@/app/queries.ts';
import { ReadNotice } from './ReadNotice.tsx';

export function Workload({ query }: { query: ReturnType<typeof useDeckStats> }) {
  const { data } = query;
  const totals = data?.totals;
  return (
    <>
      <ReadNotice query={query} name="统计" />
      {data && totals && (
        <>
          <dl className="dk-nums">
            <div>
              <dt>没关的 Issue</dt>
              <dd>{totals.openIssueCount}</dd>
            </div>
            <div>
              <dt>其中准备做</dt>
              <dd>{totals.plannedCount}</dd>
            </div>
            <div>
              <dt>进行中的 Coordinator</dt>
              <dd>{totals.openCoordinatorCount}</dd>
            </div>
            <div>
              <dt>这周做完的 Issue</dt>
              <dd>{totals.doneThisWeekCount}</dd>
            </div>
          </dl>
          {data.scope === null && (
            <div className="dk-table">
              <div>
                <span>项目</span>
                <span>等你</span>
                <span>Issue</span>
                <span>进行中</span>
              </div>
              {data.rows.map((row) => (
                <Link key={row.projectId} to={paths.deck(row.projectId)} title={'打开 ' + row.projectName}>
                  <span>{row.projectName}</span>
                  <span className={row.waitingCount ? 'amber' : undefined}>{row.waitingCount || '–'}</span>
                  <span>{row.openIssueCount || '–'}</span>
                  <span>{row.openCoordinatorCount || '–'}</span>
                </Link>
              ))}
            </div>
          )}
        </>
      )}
    </>
  );
}
