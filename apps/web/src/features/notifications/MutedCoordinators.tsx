import { useMutation } from '@tanstack/react-query';
import { BellOff } from 'lucide-react';
import { useDeckCoordinators } from '@/app/queries.ts';
import { sync } from '@/app/runtime.ts';
import { useMuteClock } from '@/features/coordinator/NoticeMute.tsx';
import type { DeckCoordinatorRow } from '@/lib/api/types.ts';
import { muteFailure } from '@/lib/coordinator-error.ts';
import { muteState } from '@/lib/coordinator-mute.ts';
import { UNTITLED } from '@/lib/cmd-bar.ts';

/**
 * 静音中的 Coordinator (kb/plans/2026-12-25-notification-sound/coordinator-mute.md): all of them in one place, and the
 * way out of each. With none there is no such section.
 */
export function MutedCoordinators() {
  const { data } = useDeckCoordinators(null);
  const open = data?.rows.filter((row) => row.state === 'open') ?? [];
  const now = useMuteClock(open.map((row) => row.noticeMute));
  const muted = open.flatMap((row) => {
    const state = muteState(row.noticeMute, now);
    return state ? [{ row, tip: state.tip }] : [];
  });
  if (muted.length === 0) return null;
  return (
    <section aria-label="静音中的 Coordinator">
      <div className="stg-title">
        <h2>静音中的 Coordinator</h2>
        <span>所有设备都一样</span>
      </div>
      <ul className="nt-list">
        {muted.map(({ row, tip }) => (
          <MutedRow key={row.id} row={row} tip={tip} />
        ))}
      </ul>
    </section>
  );
}

function MutedRow({ row, tip }: { row: DeckCoordinatorRow; tip: string }) {
  const end = useMutation({
    mutationFn: () => sync.deck.setNoticeMute(row.id, row.projectId, null),
    networkMode: 'always',
    retry: false,
  });
  const name = row.title ?? UNTITLED;
  return (
    <li>
      <BellOff aria-hidden size={15} className="nt-muted" />
      <div>
        <b>{name}</b>
        <p>{tip}</p>
        {end.error && (
          <p className="red" role="alert">
            {muteFailure(end.error, true)}
          </p>
        )}
      </div>
      <button
        type="button"
        className="nt-link"
        aria-label={`取消静音「${name}」`}
        aria-disabled={end.isPending}
        onClick={() => end.isPending || end.mutate()}
      >
        取消静音
      </button>
    </li>
  );
}
