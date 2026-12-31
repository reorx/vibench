import { CircleDot, FileText, Flag, Waypoints } from 'lucide-react';
import { KindMark } from '@/features/coordinator/KindMark.tsx';
import type { DeckCounts } from '@/lib/api/types.ts';

export function RowIcon({ icon }: { icon: string }) {
  return (
    <span className="ico" aria-hidden>
      {icon === 'flag' ? (
        <Flag className="amber" size={16} fill="currentColor" />
      ) : icon === 'plan' || icon === 'result' ? (
        <KindMark kind={icon} waits named />
      ) : icon === 'review' ? (
        <FileText className="amber" size={16} />
      ) : (
        <span className={'si si-' + icon} />
      )}
    </span>
  );
}

/** What a project has: what waits for the user, its open Coordinators and its open Issues. */
export function ProjectCounts({ counts }: { counts: DeckCounts }) {
  const { waitingCount, routerStopped, openCoordinatorCount, openIssueCount } = counts;
  return (
    <>
      {waitingCount > 0 && (
        <span
          title={routerStopped ? '等你处理的事，有 Coordinator 停下了' : '等你处理的事'}
          className={routerStopped ? 'red' : 'amber'}
        >
          <span className={routerStopped ? 'si si-error' : 'si si-waiting_user'} aria-hidden />
          {waitingCount}
        </span>
      )}
      {openCoordinatorCount > 0 && (
        <span title="进行中的 Coordinator">
          <Waypoints size={14} />
          {openCoordinatorCount}
        </span>
      )}
      <span title="open 的 Issue">
        <CircleDot size={14} />
        {openIssueCount}
      </span>
    </>
  );
}
