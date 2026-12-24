import { useQuery } from '@tanstack/react-query';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { api, hosted, stream, sync, updateMarks, updateWatch, version, versionControl } from '@/app/runtime.ts';
import { useUnsaved } from '@/app/use-unsaved-edit.ts';
import { usePhone } from '@/features/coordinator/CoordinatorFrame.tsx';
import { useNow } from '@/features/workbench/use-now.ts';
import { ApiError, VersionMismatchError } from '@/lib/api/client.ts';
import type { UpdateStatus } from '@/lib/api/types.ts';
import { queryKeys } from '@/lib/query-keys.ts';
import { askKey, NOT_SENT, type UpdateAct, type UpdateInput, updateView } from '@/lib/update-view.ts';
import { UpdatePanel } from './UpdatePanel.tsx';
import { UpdateContext, type UpdateScopeValue } from './update-scope.ts';

/** How many sessions work is not pushed: while the page asks whether to restart, it is read this often. */
const ASKING_MS = 15_000;
/** Without the push channel nobody says that something changed. */
const AWAY_MS = 60_000;
/** An own package has no notes to show: 已更新到 goes by itself. */
const SHUT_AFTER_MS = 10_000;

/**
 * The update of Vibench for everything in the page that shows it (lib/update-view.ts decides what): reads it, hands it to
 * the page's own watch over a restart (lib/update-watch.ts), carries out the buttons, and holds the one panel they all
 * open. `reads` false: nobody is logged in, and only what the page knows by itself is shown.
 */
export function UpdateScope({ reads = true, children }: { reads?: boolean; children: ReactNode }) {
  const now = useNow();
  const phone = usePhone();
  const marks = useSyncExternalStore(updateMarks.watch, () => updateMarks.marks);
  const watch = useSyncExternalStore(updateWatch.watch, () => updateWatch.view);
  const versions = useSyncExternalStore(version.watch, () => version.state.status);
  const streamUp = useSyncExternalStore(stream.watch, () => stream.downSince === undefined);
  const unsaved = useUnsaved();
  const [cards, setCards] = useState(0);
  const [asked, setAsked] = useState<UpdateInput['asked']>();
  const [busy, setBusy] = useState<UpdateAct['do']>();
  const [refusal, setRefusal] = useState<{ words: string; of: string }>();
  /** The run this page began: only here is it said that the version had changed meanwhile. */
  const [begun, setBegun] = useState<string>();

  const query = useQuery({
    queryKey: queryKeys.update,
    queryFn: api.getUpdate,
    enabled: reads,
    retry: false,
    staleTime: 30_000,
    refetchInterval: ({ state: { data } }) =>
      data?.ready && (asked || marks.asked !== askKey(data.ready)) ? ASKING_MS : streamUp ? false : AWAY_MS,
  });
  const status = reads ? query.data : undefined;

  const view = useMemo(
    () =>
      updateView({
        status,
        watch,
        unsaved,
        marks,
        home: cards > 0,
        barred: versions === 'mismatch' || versions === 'unreadable',
        asked,
        checking: busy === 'check',
        refused: refusal && refusal.of === stepOf(status) ? refusal.words : undefined,
        host: hosted.connection?.state.hostName ?? undefined,
        // Read after the last tick of the clock.
        now: Math.max(now, query.dataUpdatedAt),
      }),
    [status, watch, unsaved, marks, cards, versions, asked, busy, refusal, now, query.dataUpdatedAt],
  );

  useEffect(() => {
    if (status) updateWatch.status(status);
  }, [status]);

  // What the panel asks must not change under the user's finger: another download is there to restart into, and the
  // line at the top asks about it.
  const key = status?.ready ? askKey(status.ready) : undefined;
  const [askedKey, setAskedKey] = useState(key);
  if (key !== askedKey) {
    setAskedKey(key);
    if (key !== undefined) setAsked(undefined);
  }
  if (asked && !view.panel) setAsked(undefined);
  if (begun !== undefined && status?.run?.id === begun && status.run.state !== 'running') {
    setBegun(undefined);
    if (status.run.failure?.code === 'changed') setAsked({ changed: true });
  }

  const passing = view.strip?.tone === 'good' && view.strip.shut && !view.strip.panel;
  const shut = useEffectEvent(() => status?.run && updateMarks.shut(status.run.id));
  useEffect(() => {
    if (!passing) return;
    const timer = setTimeout(shut, SHUT_AFTER_MS);
    return () => clearTimeout(timer);
  }, [passing]);

  /** True when it was carried out. */
  const send = async (what: UpdateAct['do'], request: () => Promise<UpdateStatus>): Promise<boolean> => {
    setBusy(what);
    setRefusal(undefined);
    try {
      const answer = await request();
      await sync.storeUpdate(answer);
      if (what === 'download') setBegun(answer.run?.id);
      return true;
    } catch (error) {
      // A lost login and versions that differ are said by the whole page.
      if (error instanceof VersionMismatchError || (error instanceof ApiError && error.status === 401)) return false;
      const { data, isError } = await query.refetch();
      if (error instanceof ApiError && error.code === 'update_changed') setAsked({ changed: true });
      else if (sent(error)) setRefusal({ words: (error as Error).message, of: stepOf(data) });
      // It did arrive, and only the answer was lost.
      else if (isError || data?.run?.state !== 'running') setRefusal({ words: NOT_SENT, of: stepOf(data) });
      return false;
    } finally {
      setBusy(undefined);
    }
  };

  const carryOut = async (act: UpdateAct): Promise<void> => {
    const ready = status?.ready;
    switch (act.do) {
      case 'open':
        setRefusal(undefined);
        setAsked(act.view ? { view: act.view } : {});
        seen();
        // The number of sessions is as of the last look.
        if (reads && versions === 'equal') void query.refetch();
        return;
      case 'close':
        return setAsked(undefined);
      case 'check':
        if (await send('check', api.checkUpdate))
          setAsked((held) => held && { ...held, checked: true, changed: false });
        return;
      case 'download':
        if (!(await send('download', () => api.downloadUpdate(act.version)))) return;
        updateMarks.seen(act.version);
        // The card or the phone's chip shows how it goes on; with one that waits, the panel stays about that.
        if (!ready && (phone || cards > 0)) setAsked(undefined);
        return;
      case 'restart':
        if (!(await send('restart', () => api.restartUpdate(act.version)))) return;
        // Cancelled during the checks it waits as after 以后再说, and is not asked about again.
        if (ready) updateMarks.answered(askKey(ready));
        return setAsked(undefined);
      case 'cancel':
        if ((await send('cancel', api.cancelUpdate)) && !ready) setAsked(undefined);
        return;
      case 'later':
        if (ready) updateMarks.answered(askKey(ready));
        return setAsked(undefined);
      case 'dismiss':
        if (status?.latest) updateMarks.dismissed(status.latest.version);
        return;
      case 'shut':
        putAway(status);
        return setAsked(undefined);
      case 'reload':
        return hosted.connection ? versionControl.refresh() : updateWatch.reload();
      case 'copy':
        // The button copies by itself (UpdateButtons.tsx).
        return;
    }
  };
  const seen = () => {
    if (status?.latest) updateMarks.seen(status.latest.version);
  };

  // The buttons keep one function each, whatever the page has read meanwhile.
  const latest = useRef({ carryOut, seen, busy });
  useLayoutEffect(() => {
    latest.current = { carryOut, seen, busy };
  });
  const act = useCallback((next: UpdateAct) => {
    if (latest.current.busy !== undefined && next.do !== 'close' && next.do !== 'open') return;
    void latest.current.carryOut(next);
  }, []);
  const drawsCard = useCallback(() => {
    setCards((count) => count + 1);
    return () => setCards((count) => count - 1);
  }, []);
  const value = useMemo<UpdateScopeValue>(
    () => ({ view, busy, act, seen: () => latest.current.seen(), drawsCard }),
    [view, busy, act, drawsCard],
  );
  return (
    <UpdateContext value={value}>
      {children}
      {asked && view.panel && <UpdatePanel panel={view.panel} />}
    </UpdateContext>
  );
}

/** What a refusal is about: once this is another, the words no longer hold. */
function stepOf(status: UpdateStatus | undefined): string {
  const { run, ready, latest } = status ?? {};
  return [run?.id, run?.state, run?.step, ready?.version, latest?.version].join(' ');
}

/** The Server answered. */
const sent = (error: unknown): boolean => error instanceof ApiError && error.status > 0;

/** The outcome was read. Put away, one that did not go through is 以后再说 to that version as well. */
function putAway(status: UpdateStatus | undefined): void {
  const run = status?.run;
  if (!run) return;
  const outcome = run.failure?.outcome;
  const unsettled = outcome === 'stuck' || outcome === 'down';
  updateMarks.shut(run.id, unsettled);
  if (run.state !== 'failed' || unsettled) return;
  updateMarks.dismissed(run.to);
  if (status.ready) updateMarks.answered(askKey(status.ready));
}
