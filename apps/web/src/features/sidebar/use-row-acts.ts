import { useMutation } from '@tanstack/react-query';
import { sync } from '@/app/runtime.ts';
import type { MuteChoice } from '@/features/coordinator/NoticeMute.tsx';
import type { DeckCoordinatorRow } from '@/lib/api/types.ts';
import { commandFailure, muteFailure } from '@/lib/coordinator-error.ts';
import { quotaAlertsAct } from '@/lib/coordinator-quota.ts';
import { type Keep, ONCE, useEnd } from './EndConfirm.tsx';

/** What the menu of a Coordinator's row does, beside pinning it, and the words for what failed. */
export function useRowActs(row: DeckCoordinatorRow, keep: Keep | undefined) {
  const end = useEnd(row, keep);
  const reopen = useMutation({
    mutationFn: () => sync.deck.reopen(row.id, row.projectId),
    onSuccess: () => keep?.('open'),
    ...ONCE,
  });
  const alerts = useMutation({
    mutationFn: (on: boolean) => sync.deck.setQuotaAlerts(row.id, row.projectId, on),
    ...ONCE,
  });
  const mute = useMutation({
    mutationFn: (next: MuteChoice) => sync.deck.setNoticeMute(row.id, row.projectId, next),
    ...ONCE,
  });
  // The words of what failed before go with the next thing done here.
  const forget = () => [reopen, end, alerts, mute].forEach((each) => each.reset());
  const act = end.ending
    ? '正在结束'
    : reopen.isPending
      ? '正在打开'
      : row.state !== 'ended'
        ? null
        : // Under 最近结束 it leaves once the list is read.
          !keep && reopen.isSuccess
          ? '已重新打开'
          : '重新打开';
  return {
    end,
    /** Instead of the menu: what goes on, or the one thing left to do with it. */
    act,
    ready: act === '重新打开',
    busy: end.asked !== null || end.checking || end.ending || reopen.isPending,
    alerts,
    mute,
    failure:
      end.failure ??
      (reopen.error && commandFailure('reopen', reopen.error, { name: '重新打开' })) ??
      (alerts.error && commandFailure('quotaAlerts', alerts.error, { name: quotaAlertsAct(!alerts.variables) })) ??
      (mute.error && muteFailure(mute.error, mute.variables === null)),
    startEnd: () => {
      forget();
      end.start();
    },
    startReopen: () => {
      forget();
      reopen.mutate();
    },
    setMute: (next: MuteChoice) => {
      forget();
      mute.mutate(next);
    },
    turnAlerts: () => {
      forget();
      alerts.mutate(row.quotaAlerts === 'off');
    },
  };
}
