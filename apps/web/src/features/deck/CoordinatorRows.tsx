import { useMutation } from '@tanstack/react-query';
import { Ellipsis } from 'lucide-react';
import { DropdownMenu as Drop, Popover } from 'radix-ui';
import { type MouseEvent, type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { useContentShown } from '@/app/content-shown.ts';
import { useEntryState } from '@/app/entry-memory.ts';
import { useCoordinatorPrefetch } from '@/app/coordinator-prefetch.ts';
import { useDeckCoordinators } from '@/app/queries.ts';
import { sync } from '@/app/runtime.ts';
import { KeyCap } from '@/features/cmd-bar/KeyCap.tsx';
import { type MuteChoice, MutedName, MuteItem, MuteWords } from '@/features/coordinator/NoticeMute.tsx';
import { useNow } from '@/features/workbench/use-now.ts';
import type { DeckCoordinatorRow } from '@/lib/api/types.ts';
import { commandFailure, muteFailure } from '@/lib/coordinator-error.ts';
import { endConfirm } from '@/lib/coordinator-lifecycle.ts';
import { quotaAlertsAct } from '@/lib/coordinator-quota.ts';
import { type CoordinatorView, orderCoordinators, projectGroups } from '@/lib/deck-coordinators.ts';
import { caughtUp, coordinatorLine, coordinatorLists, type KeptRows, mayRelease } from '@/lib/deck-work.ts';
import { deckCoordinatorLink } from './coordinator-link.ts';
import { Fold, RowContent } from './DeckList.tsx';
import { ListGroup, ListOrder } from './ListGroup.tsx';
import { ReadNotice } from './ReadNotice.tsx';
import type { ExecutionListProps } from './sections.ts';
import { useCoordinatorView } from './use-list-view.ts';

export function CoordinatorRows({ scope, narrow }: ExecutionListProps) {
  const query = useDeckCoordinators(scope);
  useContentShown(!narrow && query.data !== undefined);
  const now = new Date(useNow());
  const remembered = useEntryState('deck:ended:' + scope, false);
  // Beside the work page the list outlives the history entry: opening another Coordinator folds nothing.
  const own = useState(false);
  const [showEnded, setEnded] = narrow ? own : remembered;
  const section = useRef<HTMLElement>(null);
  const { open, ended, keep } = useKeptRows(query.data?.rows, section);
  const [view, setView] = useCoordinatorView();
  const shared = { now, scope, narrow, prefetch: useCoordinatorPrefetch() };
  const openRow = (row: DeckCoordinatorRow, grouped?: boolean) => (
    <CoordinatorRow key={row.id} row={row} grouped={grouped} keep={(state) => keep(row.id, state)} {...shared} />
  );
  return (
    <section ref={section} className="dk-list" aria-label="进行中的 Coordinator">
      <div className="dk-h">
        <h2>进行中的 Coordinator</h2>
        {!narrow && <KeyCap k="l" />}
        {open.length > 0 && (
          <ListOrder
            view={view}
            change={setView}
            by="按 Project 分组"
            turn={{ old: '换成最久没动的在上', new: '换成最近活动的在上' }}
          />
        )}
      </div>
      <ReadNotice query={query} name="Coordinator 列表" />
      {query.data && open.length === 0 && !query.error && !query.isPaused && (
        <p className="dk-empty">没有进行中的 Coordinator{!narrow && '。在上面的输入框里写一句话就能开始。'}</p>
      )}
      {view.group ? (
        <ProjectGroups rows={open} scope={scope} view={view} change={setView} draw={openRow} />
      ) : (
        <div className="rows">{orderCoordinators(open, view.order).map((row) => openRow(row))}</div>
      )}
      {ended.length > 0 && (
        <>
          <Fold open={showEnded} toggle={() => setEnded(!showEnded)}>
            最近结束的 · {ended.length}
          </Fold>
          {showEnded && (
            <div className="rows">
              {ended.map((row) => (
                <CoordinatorRow key={row.id} row={row} {...shared} />
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}

/**
 * A project folded in the list of all of them stays folded in this browser: what waits for the user is above,
 * under 等你处理. On the page of one project its group is open at first, folded there or not, and folding it is of
 * that page alone: DeckPage starts anew with each project.
 */
function ProjectGroups({
  rows,
  scope,
  view,
  change,
  draw,
}: {
  rows: DeckCoordinatorRow[];
  scope: string | null;
  view: CoordinatorView;
  change: (next: CoordinatorView) => void;
  draw: (row: DeckCoordinatorRow, grouped: boolean) => ReactNode;
}) {
  const [own, setOwn] = useState<readonly string[]>([]);
  const folded = scope === null ? view.folded : own;
  const toggle = (id: string) => {
    const next = folded.includes(id) ? folded.filter((each) => each !== id) : [...folded, id];
    if (scope === null) change({ ...view, folded: next });
    else setOwn(next);
  };
  return projectGroups(rows, view.order).map((group) => (
    <ListGroup
      key={group.id}
      name={group.name}
      count={group.rows.length}
      open={!folded.includes(group.id)}
      toggle={() => toggle(group.id)}
    >
      {group.rows.map((row) => draw(row, true))}
    </ListGroup>
  ));
}

/**
 * The two groups, with the rows ended here left where they are until the user is done with the list: the
 * next one to press must not move under the pointer.
 */
function useKeptRows(rows: DeckCoordinatorRow[] | undefined, section: RefObject<HTMLElement | null>) {
  const [kept, setKept] = useState<KeptRows | null>(null);
  const lists = coordinatorLists(rows ?? [], kept);

  useEffect(() => {
    if (kept && rows) setKept(caughtUp(kept, rows));
  }, [kept, rows]);

  // Asked again and again: a menu gone from under the pointer may leave without a pointerleave.
  useEffect(() => {
    if (!kept) return;
    const timer = setInterval(() => {
      const list = section.current;
      if (!list) return;
      // A button pressed with the mouse keeps the focus too; only the keyboard's counts as being in the list.
      const inside = list.matches(':hover') || list.querySelector(':focus-visible') !== null;
      const busy = list.querySelector('[data-busy]') !== null;
      if (mayRelease(kept, { now: Date.now(), inside, busy })) setKept(null);
    }, 1000);
    return () => clearInterval(timer);
  }, [kept, section]);

  const keep = (id: string, state: KeptRows['state'][string]) => {
    const order = lists.open.map((row) => row.id);
    setKept((held) => ({ order, state: { ...held?.state, [id]: state }, at: Date.now() }));
  };
  return { ...lists, keep };
}

interface RowProps extends ExecutionListProps {
  row: DeckCoordinatorRow;
  now: Date;
  prefetch: ReturnType<typeof useCoordinatorPrefetch>;
  /** The group says already which project it is in. */
  grouped?: boolean;
  /** Holds the row in its place, in the state a command here made of it. Without it the row is under 最近结束的. */
  keep?: (state: KeptRows['state'][string]) => void;
}

function CoordinatorLink({ row, scope, narrow, now, keep, grouped, prefetch }: RowProps) {
  const { title, tags, icon, line, wait, marks, ago } = coordinatorLine(row, now, !!keep);
  const mute = row.state === 'ended' ? null : row.noticeMute;
  return (
    <Link
      className="row"
      title={[title, tags].filter(Boolean).join(' ') + (narrow ? `\n${row.projectName}` : '')}
      {...(narrow ? narrow.link(row.id) : deckCoordinatorLink(row.id, scope))}
      {...prefetch(row.id)}
      {...(narrow?.current === row.id && {
        'aria-current': true,
        onClick: (event: MouseEvent) => event.preventDefault(),
      })}
    >
      <RowContent
        icon={icon}
        time={narrow && row.state === 'ended' && !keep ? '' : ago}
        project={scope === null && !narrow && !grouped ? row.projectName : null}
        title={
          <MutedName mute={mute}>
            {title}
            {tags && <span className="dk-numbers">{tags}</span>}
          </MutedName>
        }
        detail={
          <>
            {narrow && !grouped && <span className="pj">{row.projectName}</span>}
            {narrow ? <span className={grouped ? 'line' : 'sep-dot'}>{line}</span> : line}
            {wait && <span className={'sep-dot ' + wait.tone}>{wait.text}</span>}
            {marks.map((mark) => (
              <span key={mark} className="sep-dot whitespace-nowrap">
                {mark}
              </span>
            ))}
            {!narrow && <MuteWords mute={mute} />}
          </>
        }
      />
    </Link>
  );
}

const ONCE = { networkMode: 'always', retry: false } as const;

/** End from the list: what it would cut short is read first, and asked about only when there is any. */
function useEnd(row: DeckCoordinatorRow, keep: RowProps['keep']) {
  const [asked, setAsked] = useState<string[] | null>(null);
  const end = useMutation({
    mutationFn: () => sync.deck.end(row.id, row.projectId),
    // The push can come before the answer: the place is held from here on.
    onMutate: () => keep?.(null),
    onSuccess: () => keep?.('ended'),
    ...ONCE,
  });
  const check = useMutation({
    mutationFn: () => sync.coordinators.endFacts(row.id),
    onSuccess: ({ workers, routerBusy, reminders }) => {
      const { interrupts, lines } = endConfirm(workers, routerBusy, { reminders, now: new Date(), words: '结束' });
      if (interrupts) setAsked(lines);
      else end.mutate();
    },
    ...ONCE,
  });
  const failure = end.error
    ? commandFailure('end', end.error, { name: '结束' })
    : check.error && commandFailure('end', check.error, { name: '结束', unsent: true });
  return {
    asked,
    failure,
    checking: check.isPending,
    ending: end.isPending,
    reset: () => {
      check.reset();
      end.reset();
    },
    start: () => {
      end.reset();
      check.mutate();
    },
    answer: (yes: boolean) => {
      setAsked(null);
      if (yes) end.mutate();
    },
  };
}

function CoordinatorRow(props: RowProps) {
  const { row, narrow, keep } = props;
  const button = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState(false);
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
  const { title } = coordinatorLine(row, props.now);
  const ended = row.state === 'ended';
  const label = end.ending
    ? '正在结束'
    : reopen.isPending
      ? '正在打开'
      : !ended
        ? null
        : // Under 最近结束的 it leaves once the list is read.
          !keep && reopen.isSuccess
          ? '已重新打开'
          : '重新打开';
  const idle = label === '重新打开';
  const { back, ofButton, ofRow } = useRowFocus(button, label === null);
  const busy = menu || end.asked !== null || end.checking || end.ending || reopen.isPending;
  const failure =
    end.failure ??
    (reopen.error && commandFailure('reopen', reopen.error, { name: '重新打开' })) ??
    (alerts.error && commandFailure('quotaAlerts', alerts.error, { name: quotaAlertsAct(!alerts.variables) })) ??
    (mute.error && muteFailure(mute.error, mute.variables === null));
  // In the narrow list the second line of an ended one is full: its button is on the first.
  const folded = narrow && !keep;
  const place = folded ? 'dk-ended-row' : 'dk-act-row' + (!ended ? '' : keep ? ' is-held' : ' is-ended');
  return (
    <>
      <div className={place + (busy ? ' is-open' : '')} data-busy={busy || undefined} {...ofRow}>
        <CoordinatorLink {...props} />
        {label === null ? (
          <Drop.Root open={menu} onOpenChange={(open) => setMenu(open && !end.checking)}>
            <Drop.Trigger
              ref={button}
              type="button"
              className="dk-act more"
              aria-label={`「${title}」的操作`}
              aria-disabled={end.checking}
              {...ofButton}
            >
              <Ellipsis aria-hidden size={14} />
            </Drop.Trigger>
            <Drop.Content
              align="end"
              sideOffset={6}
              collisionPadding={8}
              className="dk-menu of-row"
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                // The answer can be quicker than the menu is gone: the confirmation keeps the focus then.
                if (!dialog.current) back();
              }}
            >
              <MuteItem
                mute={row.noticeMute}
                disabled={mute.isPending}
                choose={(next) => {
                  forget();
                  mute.mutate(next);
                }}
              />
              {row.quotaAlerts !== null && (
                <Drop.Item
                  disabled={alerts.isPending}
                  onSelect={() => {
                    forget();
                    alerts.mutate(row.quotaAlerts === 'off');
                  }}
                >
                  {quotaAlertsAct(row.quotaAlerts === 'on')}
                </Drop.Item>
              )}
              <Drop.Item
                onSelect={() => {
                  forget();
                  end.start();
                }}
              >
                结束
              </Drop.Item>
            </Drop.Content>
          </Drop.Root>
        ) : (
          <button
            ref={button}
            type="button"
            className={folded ? 'dk-reopen' : 'dk-act'}
            aria-disabled={!idle}
            onClick={() => {
              if (!idle) return;
              forget();
              reopen.mutate();
            }}
            {...ofButton}
          >
            {label}
          </button>
        )}
        {end.asked && (
          <EndConfirm
            title={title}
            lines={end.asked}
            at={button}
            dialog={dialog}
            onAnswer={end.answer}
            onClosed={back}
          />
        )}
      </div>
      {failure && (
        <p className="cmd-err in-list" role="alert">
          {failure}
        </p>
      )}
    </>
  );
}

/**
 * The focus of the row's button. ⋯ and the button with words are two elements in one place: the focus goes
 * over with the change. A menu or a confirmation gives it `back` to the keyboard only: given back after the
 * mouse it would count as :focus-visible, draw its ring and keep the ended rows in the list.
 */
function useRowFocus(button: RefObject<HTMLButtonElement | null>, more: boolean) {
  const focused = useRef(false);
  const byPointer = useRef(false);
  useLayoutEffect(() => {
    if (focused.current) button.current?.focus({ preventScroll: true });
  }, [button, more]);
  return {
    back: () => {
      if (!byPointer.current) button.current?.focus({ preventScroll: true });
    },
    ofButton: {
      onFocus: () => {
        focused.current = true;
      },
      onBlur: () => {
        focused.current = false;
      },
    },
    ofRow: {
      onPointerDownCapture: () => {
        byPointer.current = true;
      },
      onKeyDownCapture: () => {
        byPointer.current = false;
      },
    },
  };
}

function EndConfirm({
  title,
  lines,
  at,
  dialog,
  onAnswer,
  onClosed,
}: {
  title: string;
  lines: string[];
  at: RefObject<HTMLButtonElement | null>;
  dialog: RefObject<HTMLDivElement | null>;
  onAnswer: (yes: boolean) => void;
  onClosed: () => void;
}) {
  const yes = useRef<HTMLButtonElement>(null);
  const heading = `结束「${title}」？`;
  return (
    <Popover.Root open modal onOpenChange={(open) => !open && onAnswer(false)}>
      <Popover.Anchor virtualRef={at} />
      <Popover.Content
        ref={dialog}
        className="menu confirm at-row"
        align="end"
        sideOffset={6}
        collisionPadding={8}
        aria-label={heading}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          yes.current?.focus({ preventScroll: true });
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onClosed();
        }}
      >
        <div className="ct">{heading}</div>
        {lines.map((line) => (
          <p key={line} className="cb">
            {line}
          </p>
        ))}
        <div className="cf">
          <button type="button" className="no" onClick={() => onAnswer(false)}>
            取消
          </button>
          <button ref={yes} type="button" className="yes" onClick={() => onAnswer(true)}>
            结束
          </button>
        </div>
      </Popover.Content>
    </Popover.Root>
  );
}
