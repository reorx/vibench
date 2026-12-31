import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { paths } from '@/app/paths.ts';
import { operations } from '@/lib/page-operations.ts';
import { useDeckAttentionSelection, useStreamState } from '@/app/queries.ts';
import type { CoordinatorDetail } from '@/lib/api/types.ts';
import {
  advanceRound,
  heldRound,
  localItems,
  type MobileRound,
  type MobileTarget,
  startRound,
  waitItem,
} from '@/lib/coordinator-mobile.ts';
import { type CommandKey, COMMANDS } from '@/lib/coordinator-mention.ts';
import { changeable } from '@/lib/coordinator-question.ts';
import { attentionKey, workSearch } from '@/lib/deck-work.ts';
import type { BlockRef, ThreadEntry } from '@/lib/coordinator-thread.ts';
import { openWait, readSidebarView, waitOrder } from '@/lib/sidebar-list.ts';
import { useStable } from './stable.ts';
import { useStepBack } from './use-step-back.ts';

type Surface =
  | 'global'
  | 'menu'
  | 'quota'
  | 'items'
  | 'workers'
  | 'worker'
  | 'answer'
  /** What the deputy took and the user has not looked at. */
  | 'decided'
  /** The files that wait to be reviewed, all of them. */
  | 'reviews'
  /** The note on the Flag of the card, to report it as handled. */
  | 'report'
  | 'viewer'
  | 'message'
  | 'settings'
  | 'record'
  /** The windows of the commands (CommandPanel.tsx), and the list of those made before, over either. */
  | CommandKey
  | 'history'
  /** The 「命令」 menu over the input. */
  | 'commands'
  /** The card of Autopilot, opened from that menu. */
  | 'autopilot'
  /** 「搜索消息」, from the title menu or the tag back to its results. */
  | 'search'
  /** 「会话详情」, over the title menu or the Worker's card. */
  | 'makeup'
  | 'issue';
interface EntryState {
  /** Whether the entry before is the page it was come to from. */
  fromHome?: boolean;
  deck?: { projectId: string | null };
  round?: MobileRound;
  layers?: Surface[];
}

/** How many entries back the page is that it was come to from; null: it was come to by its address alone. */
export function stepsHome(state: unknown): number | null {
  const { round, fromHome = !!round, layers = [] } = (state ?? {}) as EntryState;
  return fromHome ? layers.length + 1 : null;
}

/** The command whose window is open: on top, or under its history. */
export function commandLayer(layers: readonly Surface[]): CommandKey | null {
  const layer = layers.at(-1) === 'history' ? layers.at(-2) : layers.at(-1);
  return COMMANDS.find(({ key }) => key === layer)?.key ?? null;
}

/** One browser entry per surface, one work entry for the entire round. No draft or message in history. */
export function useMobileWork(
  phone: boolean,
  detail: CoordinatorDetail,
  projectName: string,
  blocks: readonly BlockRef[],
) {
  const location = useLocation();
  const navigate = useNavigate();
  const params = new URLSearchParams(location.search);
  const { fromHome, deck, layers = [] } = (location.state ?? {}) as EntryState;
  const round = heldRound(location.state);
  const top = layers.at(-1);
  const summary = detail.summary;
  const id = summary.id;
  const base = paths.coordinator(id);
  const connected = useStreamState() === 'open';
  const [boundary, setBoundary] = useState(detail.readSeq);
  const [readFailure, setReadFailure] = useState('');
  const [retry, setRetry] = useState(0);
  const worker = params.get('worker');
  // Closing the panel keeps the request. Changing Worker or round item also invalidates a late receipt.
  const [handBack, setHandBack] = useState<{ name: string; seq?: number; item?: string }>();
  if (
    handBack &&
    (!phone || summary.state !== 'open' || handBack.item !== round?.current || (worker && worker !== handBack.name))
  )
    setHandBack(undefined);
  const trackHandBack = (name: string) => {
    const request = { name, item: round?.current };
    setHandBack(request);
    return (entry: ThreadEntry | undefined) => {
      const receipt = entry && { ...request, seq: entry.seq };
      setHandBack((current) => (current === request ? receipt : current));
    };
  };
  const number = Number(params.get('issue'));
  const issue = Number.isSafeInteger(number) && number > 0 ? number : null;
  const task = Number(params.get('task'));
  const q = Number(params.get('question'));
  const flag = Number(params.get('flag'));
  const reply = Number(params.get('reply'));
  const router = params.get('focus') === 'router';
  const asked = detail.questions.find((item) => item.n === q);
  const answer =
    asked &&
    summary.state === 'open' &&
    (changeable(asked) ||
      detail.questions.some((item) => item.askedEntry === asked.askedEntry && item.status === 'open'));
  const direct: Surface | undefined =
    worker && detail.workers.some((w) => w.name === worker)
      ? 'worker'
      : task && detail.tasks.some((t) => t.n === task)
        ? 'global'
        : answer
          ? 'answer'
          : undefined;
  const here = location.pathname + location.search;
  // The surface a deep link asks for, drawn from the address until the page is drawn for the entry pushed for it.
  const seeding = !top && (issue ? 'issue' : phone && direct);
  const seeded = useRef<string | null>(null);
  // What was pressed meanwhile, and at which address. There are no `layers` to count over yet, so it waits for
  // that entry. The last press counts.
  const early = useRef<{ at: string; run: () => void } | null>(null);
  const tooEarly = (run: () => void) => {
    if (seeding) early.current = { at: here, run };
    return !!seeding;
  };
  const back = useStepBack();
  useLayoutEffect(() => {
    if (top && early.current) {
      const { at, run } = early.current;
      early.current = null;
      if (at === here) run();
    }
    // A deep link has no underlying work entry yet. Install it before pushing the requested surface.
    if (!seeding || seeded.current === location.key) return;
    seeded.current = location.key;
    const options = { preventScrollReset: true, state: { fromHome, round, deck } };
    void Promise.resolve(navigate(base, { ...options, replace: true })).then(() =>
      navigate(here, { ...options, state: { fromHome, round, deck, layers: [seeding] } }),
    );
  }, [seeding, top, location, navigate, base, round]);
  const layer = top ?? direct;
  const open = useStable((surface: Surface, change?: (next: URLSearchParams) => void, replace?: boolean): void => {
    if (tooEarly(() => open(surface, change, replace))) return;
    const next = new URLSearchParams(params);
    change?.(next);
    const stack = replace ? layers.slice(0, -1) : layers;
    void navigate(
      { search: next.toString() },
      { replace, preventScrollReset: true, state: { fromHome, round, deck, layers: [...stack, surface] } },
    );
  });
  const close = useStable((): void => {
    if (tooEarly(close)) return;
    if (top) back(1);
  });
  // Closes every layer at once. With none it does nothing: navigate(-0) reloads the page.
  const closeToWork = useStable((): void => {
    if (tooEarly(closeToWork)) return;
    if (layers.length) back(layers.length);
  });
  const reset = () => {
    setBoundary(null);
    setReadFailure('');
    void navigate(base, { replace: true, preventScrollReset: true, state: { fromHome, round, deck } });
  };
  // Picking a target in an overlay changes the underlying work entry. Replacing the
  // overlay itself would leave a duplicate work entry between the user and home.
  const pendingTarget = useRef<MobileTarget | null>(null);
  const collapseFlag = () => {
    const next = new URLSearchParams(params);
    next.delete('flag');
    void navigate({ search: next.toString() }, { replace: true, preventScrollReset: true, state: location.state });
  };
  /** The Flag was reported: its sheet and its card close together, the sheet's own entry first. */
  const collapsing = useRef(false);
  const flagReported = useStable((n: number): void => {
    if (flag !== n) return;
    if (top !== 'report') return collapseFlag();
    collapsing.current = true;
    back(1);
  });
  useLayoutEffect(() => {
    if (top === 'report' || !collapsing.current) return;
    collapsing.current = false;
    collapseFlag();
  }, [top, location.key]);
  const replaceTarget = (target: MobileTarget) =>
    void navigate(paths.coordinator(id, { target }), {
      replace: true,
      preventScrollReset: true,
      state: { fromHome, round, deck },
    });
  useLayoutEffect(() => {
    if (top || !pendingTarget.current) return;
    const next = pendingTarget.current;
    pendingTarget.current = null;
    replaceTarget(next);
  }, [top, location.key]);
  const target = useStable((next: MobileTarget): void => {
    if (tooEarly(() => target(next))) return;
    if (!layers.length) return replaceTarget(next);
    if (next.kind === 'question' && top === 'items')
      return open('answer', (params) => params.set('question', String(next.n)), true);
    if (back(layers.length)) pendingTarget.current = next;
  });
  const home = useStable((): void => {
    if (tooEarly(home)) return;
    const steps = stepsHome(location.state);
    if (steps !== null) back(steps);
    else void navigate(paths.coordinators(), { replace: true });
  });
  const workerPanel = (name: string | null, session?: number, replace = false) => {
    if (!name) operations.cancel('worker');
    else if (!replace) operations.begin('worker', name);
    if (!name && layers.at(-2) === 'workers') return close();
    open(
      name ? 'worker' : 'workers',
      (next) => {
        next.delete('issue');
        next.delete('turn');
        if (name) next.set('worker', name);
        else next.delete('worker');
        if (name && session) next.set('workerSession', String(session));
        else next.delete('workerSession');
      },
      replace || !name || layer === 'worker',
    );
  };
  const local = localItems(detail, projectName);
  // needsUser goes away as soon as a retry starts. Only the original batch can settle this stop.
  const { currentBlock, needsUser } = detail.router;
  const [stopped, setStopped] = useState<number | null>(null);
  if (phone && currentBlock !== null && needsUser && currentBlock !== stopped) setStopped(currentBlock);
  const recovered = stopped !== null && blocks.some((b) => b.n === stopped && b.state === 'done');
  const recovering = stopped !== null && !recovered && summary.state === 'open';
  const blocked = needsUser || recovering;
  // Not come to from 「待处理」 (a notification, the other list): what is dealt with here leads on to the rest all the
  // same, in the order that list has.
  const [begun, setBegun] = useState<MobileRound | null>(null);
  const way = round ?? begun;
  // Only the next item's details are shown. Changes elsewhere in the list need not draw this page.
  const list = useDeckAttentionSelection(null, phone, ({ rows }) => {
    const begins = !way && phone && local.some(({ kind }) => kind !== 'reply') ? rows : undefined;
    // The list hears of an answer later than this page does.
    const own = new Set(local.map(({ key }) => key));
    const listed = way ? rows.filter((row) => row.coordinatorId !== id || own.has(attentionKey(row))) : [];
    const next = way && advanceRound(way, listed);
    const nextRow = next && listed.find((row) => attentionKey(row) === next.current);
    const following = nextRow && waitItem(nextRow);
    const skipped = way ? listed.filter((row) => way.skipped.includes(attentionKey(row))).length : 0;
    return { begins, next, following, skipped };
  });
  const { begins, next, following, skipped = 0 } = list.data ?? {};
  const first = begins && openWait(begins, id, params);
  if (first) setBegun(startRound(waitOrder(begins, readSidebarView(window).waits), attentionKey(first)));
  const proceed = () => {
    if (following)
      void navigate(paths.coordinator(following.coordinator, { target: following.target }), {
        replace: true,
        // Said outright: a round of its own says nothing of the entry before.
        state: { round: next, fromHome: fromHome ?? !!round, deck },
      });
    else home();
  };
  const unavailable =
    worker && !detail.workers.some((w) => w.name === worker)
      ? '找不到这个 Worker'
      : params.has('task') && !detail.tasks.some((t) => t.n === task)
        ? '找不到这个 Task'
        : params.has('question') && !asked
          ? '找不到这道题'
          : asked && !answer
            ? summary.state === 'ended'
              ? '这个 Coordinator 已结束，不能再作答'
              : '这道题已经结束'
            : params.has('flag') && !detail.flags.some((f) => f.n === flag && f.status === 'open')
              ? '这个 Flag 已关闭或不存在'
              : router && !needsUser && stopped === null
                ? 'Coordinator 已不再等待你处理'
                : params.has('reply') && (!Number.isSafeInteger(reply) || reply < 1 || reply > (detail.lastSeq ?? 0))
                  ? '找不到这条回复'
                  : null;
  useEffect(() => {
    setReadFailure('');
  }, [id, reply]);
  // Keep the same entry across the phone breakpoint. The viewer can be on top of the Issue.
  const issueNavigation = {
    coordinatorId: id,
    number: layers.includes('issue') ? issue : null,
    show: (n: number) => open('issue', (next) => next.set('issue', String(n)), top === 'issue'),
    close,
    closeToWork,
    visit: (name: string) => {
      if (phone) return workerPanel(name, undefined, true);
      const [next, options] = workSearch(params, { fromHome, round, deck }, { worker: name, workerSession: null });
      next.delete('issue');
      void navigate({ search: next.toString() }, options);
    },
  };
  const mobile = !phone
    ? undefined
    : {
        layer,
        surface:
          layers.findLast(
            (item) =>
              item !== 'viewer' &&
              item !== 'reviews' &&
              item !== 'report' &&
              item !== 'message' &&
              item !== 'settings' &&
              item !== 'record' &&
              item !== 'recap' &&
              item !== 'overview' &&
              item !== 'btw' &&
              item !== 'broadcast_model' &&
              item !== 'history' &&
              item !== 'commands' &&
              item !== 'autopilot' &&
              item !== 'decided' &&
              item !== 'search' &&
              item !== 'makeup' &&
              item !== 'issue',
          ) ?? direct,
        layers,
        open,
        close,
        closeToWork,
        reset,
        target,
        collapseFlag,
        flagReported,
        home,
        workerPanel,
        handBack,
        trackHandBack,
        unavailable,
        connected,
        summary,
        boundary,
        reply,
        flag,
        task,
        router,
        q,
        local,
        round,
        /** There is somewhere to go from here once nothing here waits. */
        onWay: way !== null,
        skipped,
        recovering,
        recovered,
        blocked,
        following,
        proceed,
        listReady: !!list.data && !list.error,
        retryList: () => void list.refetch(),
        readFailure,
        setReadFailure,
        retry,
        retryRead: () => {
          setReadFailure('');
          setRetry((value) => value + 1);
        },
        explicit: !!(worker || task || q || flag || router || reply),
      };
  return { mobile, issueNavigation };
}

export type MobileWork = NonNullable<ReturnType<typeof useMobileWork>['mobile']>;
export type IssueNavigation = ReturnType<typeof useMobileWork>['issueNavigation'];
