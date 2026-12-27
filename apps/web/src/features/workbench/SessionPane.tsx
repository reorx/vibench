import { useQueryClient } from '@tanstack/react-query';
import { cn } from 'cn';
import { PanelRightClose, TriangleAlert } from 'lucide-react';
import { useCallback, useContext, useLayoutEffect, useRef, useState } from 'react';
import { DeletedProjectNotice } from '@/features/projects/DeletedProjectNotice.tsx';
import { useDeletedProject, useIssueItems, usePendingQuestion, useTimeline, useTurnReports } from '@/app/queries.ts';
import { sync } from '@/app/runtime.ts';
import { ApiFault } from '@/components/panel.tsx';
import { Button } from '@/components/ui/button';
import { PendingInputEntry, WorkingContext } from '@/features/timeline/entries.tsx';
import { IssueContext, SessionReadOnly, Sheet } from '@/features/timeline/parts.tsx';
import type { Issue, Item, Session } from '@/lib/api/types.ts';
import { formatClock } from '@/lib/format.ts';
import { operations } from '@/lib/page-operations.ts';
import { queryKeys } from '@/lib/query-keys.ts';
import { issueSessions, sessionActivity } from '@/lib/session-state.ts';
import { findVersion } from '@/lib/plan-versions.ts';
import { awaitingAnswer, endsBlock, handledCalls, type Timeline } from '@/lib/timeline.ts';
import { registerBlocks, restartRun, turnNumbers } from '@/lib/turns.ts';
import { Composer } from './Composer.tsx';
import { OlderSession } from './RequestMarker.tsx';
import { SessionHeader } from './SessionHeader.tsx';
import { attemptOnBlock, reportOfBlock, partKey } from '@/lib/turn-report.ts';
import { TurnReportSection } from './TurnReportSection.tsx';
import { Lines, RestartLines, TurnCard } from './TurnCard.tsx';
import { useFollowEnd } from './use-follow-end.ts';
import { type Seek, type SeekState, useLocate } from './use-locate.ts';
import { useWorkbenchFrame } from './workbench-context.ts';

/**
 * The session pane of the Workbench: one session of the issue, the main one unless the user picked
 * an older one (`pinned`, kept in the address); the session list in the issue column picks it. At
 * its top which session it is and what it does (SessionHeader), then its register, scrolling in its
 * own container and following its end, and the composer. Each turn of the register is folded to a
 * card (`TurnCard`) until the user opens it, which the Workbench remembers while it is open. Every
 * session can be written to: an older one is sent to, interrupted and resumed as the main one is,
 * and its questions and plans are answered here, as cards, for they do not come to the issue's
 * pending action; the main session's are compact marks, answered in the issue column. An entry
 * asked for from the issue's activity (`seek`) is found in the shown session, its turn opened,
 * scrolled to and lit.
 */
export function SessionPane({
  issue,
  pinned,
  onPin,
  onDeleted = () => onPin(undefined),
  onCollapse,
  seek,
  onSeekDone = () => {},
  summary = true,
  docked = false,
}: {
  issue: Issue;
  /** The session the user picked; undefined follows the main session. */
  pinned: string | undefined;
  onPin: (sessionId: string | undefined) => void;
  /** The standalone phone page returns to its issue after deleting the shown session. */
  onDeleted?: () => void;
  /** The pane's 收起会话栏: folds it to its strip beside the issue column, or closes the drawer it is in. */
  onCollapse?: () => void;
  /** The entry to find, asked for from the issue's activity. */
  seek?: Seek;
  onSeekDone?: (nonce: number) => void;
  /** Shows the session's summary in its header (not on a phone's session page). */
  summary?: boolean;
  /** The composer is at the bottom of the screen (the session page): kept above the keyboard and the home indicator. */
  docked?: boolean;
}) {
  const sessions = issueSessions(issue);
  const main = issue.run.session;
  const shown = sessions.find((session) => session.id === pinned) ?? main;
  const collapse = onCollapse && (
    <Button variant="ghost" size="icon" aria-label="收起会话栏" title="收起会话栏" onClick={onCollapse}>
      <PanelRightClose className="size-4.5" />
    </Button>
  );

  if (!shown || !main) {
    return (
      <section aria-label="会话" className="flex h-full min-h-0 flex-col bg-background">
        <header className="flex h-13 shrink-0 items-center gap-2 border-b border-panel-edge pr-1.5 pl-4">
          <h2 className="flex-1 text-sm font-bold">会话</h2>
          {collapse}
        </header>
        <div className="grid flex-1 place-items-center px-6">
          <p className="text-center text-sm text-muted-foreground">还没有启动，所以还没有会话。</p>
        </div>
      </section>
    );
  }
  return (
    <section aria-label="会话" className="flex h-full min-h-0 flex-col bg-background">
      <SessionHeader
        key={`header:${shown.id}`}
        issue={issue}
        onDeleted={onDeleted}
        session={shown}
        number={sessions.indexOf(shown) + 1}
        main={shown.id === main.id}
        onMain={() => onPin(undefined)}
        collapse={collapse}
        summary={summary}
      />
      <ShownSession
        key={shown.id}
        issue={issue}
        session={shown}
        main={shown.id === main.id}
        seek={seek}
        onSeekDone={onSeekDone}
        docked={docked}
      />
    </section>
  );
}

/** The register of one session in its own scroll container, and below it the composer. */
function ShownSession({
  issue,
  session,
  main,
  seek,
  onSeekDone,
  docked,
}: {
  issue: Issue;
  session: Session;
  main: boolean;
  seek: Seek | undefined;
  onSeekDone: (nonce: number) => void;
  docked: boolean;
}) {
  const deleted = useDeletedProject(issue.projectId) !== undefined;
  const timeline = useTimeline(session.id);
  const { request: awaited } = usePendingQuestion(session, timeline.data);
  const awaiting = awaitingAnswer(timeline.data) !== undefined;
  const activity = sessionActivity(session);
  const working = (activity === 'working' || activity === 'starting') && !awaiting;
  return (
    // An older session's questions and plans are answered here: they do not come to the pending action.
    <OlderSession value={!main}>
      <SessionLog
        issue={issue}
        session={session}
        timeline={timeline}
        working={working}
        seek={seek}
        onSeekDone={onSeekDone}
      />
      {deleted ? (
        <DeletedProjectNotice projectId={issue.projectId} />
      ) : (
        <Composer
          issue={issue}
          session={session}
          awaitingAnswer={awaiting && activity === 'working'}
          awaited={awaited}
          docked={docked}
        />
      )}
    </OlderSession>
  );
}

function SessionLog({
  issue,
  session,
  timeline,
  working,
  seek,
  onSeekDone,
}: {
  issue: Issue;
  session: Session;
  timeline: ReturnType<typeof useTimeline>;
  working: boolean;
  seek: Seek | undefined;
  onSeekDone: (nonce: number) => void;
}) {
  const scroll = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const queryClient = useQueryClient();
  const { openTurns } = useWorkbenchFrame();
  const items = timeline.data?.items ?? [];
  const last = items.at(-1);
  const previous = useRef(last?.id);
  useLayoutEffect(() => {
    if (last?.kind === 'user_message' && !last.origin && previous.current !== last.id)
      operations.drawn('message', session.id);
    previous.current = last?.id;
  }, [last, session.id]);
  const loaded = timeline.data !== undefined;
  const follow = useFollowEnd(scroll, content, {
    loaded,
    lastId: last?.id,
    ownLast: last?.kind === 'user_message',
  });
  const locate = useLocate({
    sessionId: session.id,
    seek,
    loaded,
    scroll,
    content,
    hold: follow.hold,
    onDone: onSeekDone,
    // The entry sought is in a turn or a run of restarts that may be folded: it is opened before it is looked for.
    reveal: (itemId) => {
      const held = queryClient.getQueryData<Timeline>(queryKeys.timeline(session.id));
      const block = registerBlocks(held?.items ?? []).find((entries) => entries.some((item) => item.id === itemId));
      if (
        block &&
        !block.some((item) => item.id === itemId && item.kind === 'turn_end') &&
        !scroll.current?.querySelector(`[data-item-id="${itemId}"]`)
      )
        openTurns([block[0]!.id]);
    },
  });
  const keepInPlace = useKeptHeading(scroll, follow.hold);

  return (
    <>
      <SeekStrip state={locate.state} onRetry={locate.retry} onDismiss={locate.dismiss} />
      <div ref={scroll} className="min-h-0 flex-1 overflow-y-auto" data-session-log={session.id}>
        <div ref={content} className="flex min-h-full flex-col pt-3">
          <IssueContext value={issue.id}>
            <SessionReadOnly value={session.readOnly}>
              <Entries
                issue={issue}
                session={session}
                timeline={timeline}
                working={working}
                scroll={scroll}
                lit={
                  locate.lit ??
                  (seek?.sessionId === session.id && items.some((i) => i.kind === 'turn_end' && i.id === seek.itemId)
                    ? seek.itemId
                    : undefined)
                }
                keepInPlace={keepInPlace}
              />
            </SessionReadOnly>
          </IssueContext>
        </div>
      </div>
    </>
  );
}

/**
 * A turn the user opens or folds is read where it is: its heading stays where it was in the pane,
 * and the end the pane follows is let go of, or the turn's entries would push the heading out of
 * view. Following comes back once the user scrolls near the end again.
 */
function useKeptHeading(scroll: React.RefObject<HTMLElement | null>, hold: () => void) {
  const kept = useRef<{ heading: HTMLElement; top: number } | undefined>(undefined);
  // After every render: the turn the heading is of has just been drawn opened or folded.
  useLayoutEffect(() => {
    const held = kept.current;
    const element = scroll.current;
    if (!held || !element) return;
    kept.current = undefined;
    if (held.heading.isConnected) element.scrollTop += held.heading.getBoundingClientRect().top - held.top;
  });
  return useCallback(
    (heading: HTMLElement, pressed = heading) => {
      hold();
      kept.current = { heading, top: pressed.getBoundingClientRect().top };
    },
    [hold],
  );
}

/** How finding an entry of the activity goes, when it is not simply found: above the register, in the pane. */
function SeekStrip({ state, onRetry, onDismiss }: { state: SeekState; onRetry: () => void; onDismiss: () => void }) {
  if (state.phase === 'idle') return null;
  if (state.phase === 'reading') {
    return (
      <p role="status" className="shrink-0 border-b border-panel-edge bg-secondary px-4 py-2 text-[0.8125rem]">
        正在读取更早的记录，找到那一条后定位过去…
      </p>
    );
  }
  if (state.phase === 'failed') {
    return (
      <div className="shrink-0 border-b border-panel-edge px-3 py-2">
        <ApiFault error={state.error} title="没读到更早的记录，没能定位到那一条">
          <div className="flex gap-2">
            <Button variant="secondary" size="sm" onClick={onRetry}>
              再试一次
            </Button>
            <Button variant="ghost" size="sm" onClick={onDismiss}>
              先不
            </Button>
          </div>
        </ApiFault>
      </div>
    );
  }
  return (
    <div
      role="status"
      className="flex shrink-0 items-center gap-2 border-b border-panel-edge bg-caution-ground py-1.5 pr-1.5 pl-4 text-[0.8125rem] text-caution-ink"
    >
      <TriangleAlert aria-hidden className="size-4 shrink-0" />
      <p className="min-w-0 flex-1 leading-snug">会话里没找到这一条，它不在这条会话的记录里。</p>
      <Button variant="ghost" size="sm" onClick={onDismiss}>
        知道了
      </Button>
    </div>
  );
}

/**
 * The turns of the register, each a card on its own sheet (`TurnCard`), numbered from the session's
 * start, with the older entries read on request. The page is not scrolled: the container is. Every
 * entry shown sits in an element carrying its id (`data-item-id`), for whatever needs to find it.
 */
function Entries({
  issue,
  session,
  timeline,
  working,
  scroll,
  lit,
  keepInPlace,
}: {
  issue: Issue;
  session: Session;
  timeline: ReturnType<typeof useTimeline>;
  working: boolean;
  scroll: React.RefObject<HTMLDivElement | null>;
  /** The entry lit for a moment, found from the issue's activity. */
  lit: number | undefined;
  /** A turn's heading the user pressed: kept where it is while the turn opens or folds. */
  keepInPlace: (heading: HTMLElement, pressed?: HTMLElement) => void;
}) {
  const items = timeline.data?.items ?? [];
  const sessionId = session.id;
  const reports = useTurnReports(sessionId);
  const { openedParts, togglePart } = useWorkbenchFrame();
  // The issue's plan says what became of a plan's call: executed, sent back (handledCalls).
  const issueItems = useIssueItems(useContext(IssueContext)).data;
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState<unknown>();
  const anchor = useRef<number | undefined>(undefined);
  const firstId = items[0]?.id;

  // Older entries went in above: keep what the user was looking at in place.
  useLayoutEffect(() => {
    const element = scroll.current;
    if (anchor.current === undefined || !element) return;
    element.scrollTop = element.scrollHeight - anchor.current;
    anchor.current = undefined;
  }, [firstId, scroll]);

  const loadOlder = async () => {
    const element = scroll.current;
    if (element) anchor.current = element.scrollHeight - element.scrollTop;
    setLoadingOlder(true);
    setOlderError(undefined);
    try {
      await sync.loadOlder(sessionId);
    } catch (error) {
      anchor.current = undefined;
      setOlderError(error);
    } finally {
      setLoadingOlder(false);
    }
  };

  if (timeline.error) {
    return (
      <div className="px-4 py-3">
        <ApiFault error={timeline.error} title="读不到会话记录">
          <Button variant="secondary" size="sm" onClick={() => void timeline.refetch()}>
            再试一次
          </Button>
        </ApiFault>
      </div>
    );
  }
  if (!timeline.data) return <LogSkeleton />;

  const blocks = registerBlocks(items);
  // A session that can only be read waits on nobody: nothing can answer it any more.
  const waitingOn = session.readOnly == null ? awaitingAnswer(timeline.data)?.toolName : undefined;
  const handled = handledCalls(items, (versionId) => findVersion(issueItems, versionId)?.version);
  const lastBlockOpen = blocks.length > 0 && !endsBlock(blocks.at(-1)!.at(-1)!);
  if (working && !lastBlockOpen) blocks.push([]);
  const timed = timedItems(items);
  const { turnsBefore } = timeline.data;
  const numbers = turnNumbers(blocks, turnsBefore);

  const latest = blocks.findLast(
    (block, index) => numbers[index] !== undefined || block.some((item) => item.kind === 'turn_end') || !block.length,
  );
  return (
    <div className="flex flex-1 flex-col pb-3">
      {reports.error && (
        <ApiFault error={reports.error} title="读不到回合回报">
          <Button variant="ghost" onClick={() => void reports.refetch()}>
            再试一次
          </Button>
        </ApiFault>
      )}
      {timeline.data.hasOlder && (
        <div className="mb-3 flex flex-col items-center gap-2 px-4">
          <Button variant="secondary" size="sm" onClick={() => void loadOlder()} disabled={loadingOlder}>
            {loadingOlder ? '读取中…' : '读取更早的记录'}
          </Button>
          {olderError !== undefined && <ApiFault error={olderError} title="没读到更早的记录" />}
        </div>
      )}
      <div className="relative flex flex-col">
        <span
          aria-hidden
          className="pointer-events-none absolute top-0 bottom-0 left-[calc(1rem-1px)] w-0.5 bg-track/40"
        />
        <div className="relative flex flex-col gap-3">
          {blocks.map((block, index) => {
            const newest = index === blocks.length - 1;
            const open = newest && (block.length === 0 || !endsBlock(block.at(-1)!));
            const live = working && open;
            const activity = { working: live, waitingOn: open ? waitingOn : undefined, handled };
            const number = numbers[index];
            const run = number === undefined ? restartRun(block) : undefined;
            const report = reportOfBlock(reports.data ?? [], block);
            const attempt = attemptOnBlock(session, block);
            const key = block.length ? partKey(block[0]!.id, 'report') : '';
            const section = (report || attempt) && (
              <TurnReportSection
                issue={issue}
                session={session}
                report={report}
                attempt={attempt}
                latest={block === latest}
                open={openedParts.has(key)}
                onToggle={(element) => {
                  keepInPlace(element);
                  togglePart(key);
                }}
              />
            );
            return (
              <WorkingContext key={block[0]?.id ?? 'live'} value={activity}>
                <Sheet>
                  <ol
                    data-turn={number}
                    data-no-turn={(block.length > 0 && number === undefined) || undefined}
                    className={cn('relative', live && block.length === 0 && 'min-h-12')}
                  >
                    {live && (
                      <span
                        aria-hidden
                        className="track-live pointer-events-none absolute top-0 bottom-4 left-[calc(1rem-1px)] z-[2] w-0.5"
                      />
                    )}
                    {/* A block that is no turn (an end alone, the session getting ready) is drawn entry by
                        entry, a run of restarts folded to a line; the block claude has not begun yet, while it
                        works, is the live track alone. */}
                    {number !== undefined ? (
                      <TurnCard
                        block={block}
                        number={number}
                        report={section}
                        live={live}
                        waiting={open && waitingOn !== undefined}
                        timed={timed}
                        lit={lit}
                        keepInPlace={keepInPlace}
                      />
                    ) : run ? (
                      <RestartLines run={run} timed={timed} lit={lit} />
                    ) : (
                      <Lines
                        items={
                          block.some((item) => item.kind === 'compaction')
                            ? block.filter(
                                (item) =>
                                  item.id === lit || !(item.kind === 'turn_end' && item.outcome === 'completed'),
                              )
                            : block
                        }
                        timed={timed}
                        lit={lit}
                      />
                    )}
                    {number === undefined && section && <li className="py-2 pr-4 pl-8">{section}</li>}
                  </ol>
                </Sheet>
              </WorkingContext>
            );
          })}
          {blocks.length === 0 && session.pendingInputs.length === 0 && (
            <Sheet>
              <ol className="relative min-h-12">
                <li className="py-3 pr-4 pl-10 text-sm text-muted-foreground">还没有记录。</li>
              </ol>
            </Sheet>
          )}
          {/* Taken by the server, not on the timeline yet: on their way to the device, or failed before. */}
          {session.pendingInputs.length > 0 && (
            <Sheet>
              <ol aria-label="还没送到的消息">
                {session.pendingInputs.map((input) => (
                  <PendingInputEntry key={input.inputId} input={input} />
                ))}
              </ol>
            </Sheet>
          )}
        </div>
      </div>
    </div>
  );
}

/** Entries that show their time: the first of each block, and any whose minute differs from the one before. */
function timedItems(items: Item[]): Set<number> {
  const timed = new Set<number>();
  let previous: string | undefined;
  let blockStart = true;
  for (const item of items) {
    const minute = formatClock(item.createdAt);
    if (blockStart || minute !== previous) timed.add(item.id);
    previous = minute;
    blockStart = endsBlock(item);
  }
  return timed;
}

function LogSkeleton() {
  return (
    <div className="space-y-3 border-y border-panel-edge bg-card px-4 py-4" aria-label="读取中">
      {[70, 90, 45, 80].map((width, index) => (
        <div key={index} className="flex gap-3">
          <span className="mt-1 size-2.5 shrink-0 rounded-full bg-muted" />
          <span className="h-4 animate-pulse rounded-sm bg-muted" style={{ width: `${width}%` }} />
        </div>
      ))}
    </div>
  );
}
