import { NotGitNotice } from '@/features/issue/NotGitNotice.tsx';
import { DeletedProjectNotice } from '@/features/projects/DeletedProjectNotice.tsx';
import { IssueNumber } from '@/components/issue-number.tsx';
import {
  Archive,
  Check,
  CircleX,
  Ellipsis,
  GitBranch,
  Hourglass,
  type LucideIcon,
  MessageSquarePlus,
  MessagesSquare,
  Pencil,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { cn } from 'cn';
import { Fragment, type RefObject, useId, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useEntryScroll } from '@/app/entry-memory.ts';
import { v1 } from '@/app/paths.ts';
import { useCategories } from '@/app/queries.ts';
import { NoticeLine } from '@/components/desk-notice.tsx';
import { SignalMark } from '@/components/panel.tsx';
import { Button } from '@/components/ui/button';
import { useWidth } from '@/components/use-width.ts';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { SubmissionSection } from '@/features/submissions/SubmissionSection.tsx';
import { ArtifactsSection } from '@/features/artifacts/ArtifactsSection.tsx';
import { NewSessionDialog } from '@/features/session/NewSessionDialog.tsx';
import { type DeskActions, useDeskActions } from '@/features/session/use-desk-actions.ts';
import { UsageLimitPanel } from '@/features/session/UsageLimitPanel.tsx';
import { MergeDialog } from '@/features/worktree/MergeDialog.tsx';
import { BehindNotice } from '@/features/worktree/BehindNotice.tsx';
import { useRebase } from '@/features/worktree/RebaseButton.tsx';
import { RebaseDialog } from '@/features/worktree/RebaseDialog.tsx';
import { useLookOnOpen } from '@/features/worktree/use-look-on-open.ts';
import { QueueNotice } from '@/features/queue/QueueControls.tsx';
import { WorktreeCard, WorktreeStatePlate } from '@/features/worktree/WorktreeCard.tsx';
import type { Issue } from '@/lib/api/types.ts';
import { FAULT_TITLE, worktreeFault, worktreeStateLabel, worktreeTag } from '@/lib/worktree.ts';
import { isBlank } from '@/lib/forms.ts';
import { blockNotes } from '@/lib/issue-blocks.ts';
import {
  type Busy,
  HEADER_PLATE_MOST,
  headerActions,
  headerLayout,
  type HeaderLayout,
  type MenuAction,
  type ShownAction,
  textWidth,
} from '@/lib/issue-header.ts';
import { clearState, issueSessions } from '@/lib/session-state.ts';
import { slotClass } from '@/lib/signal-scheme.ts';
import { StateChangeConfirm } from './StateChangeConfirm.tsx';
import { ClearSessionsConfirm } from './ClearSessionsConfirm.tsx';
import { WorkflowStatePicker } from '@/components/workflow-state.tsx';
import { acceptLabel, acceptPending, cancelLabel, editableDraft, reopenLabel, workflowOptions } from '@/lib/workflow-state.ts';
import { IssueActivity } from './IssueActivity.tsx';
import { IssueBrief } from './IssueBrief.tsx';
import type { IssueCommentEntry } from './IssueCommentComposer.tsx';
import { InfoButton, InfoFrame } from './IssueInfoOpen.tsx';
import { IssueMeta } from './IssueMeta.tsx';
import { IssueSection } from './IssueSection.tsx';
import type { IssueJump } from './issue-jump.ts';
import { PendingAction } from './PendingAction.tsx';
import { SessionList } from './SessionList.tsx';
import { BlockNav, BlockRegistryProvider, createBlockRegistry, useBlocks } from './block-nav.tsx';
import { type Lifecycle, useLifecycle } from './use-lifecycle.ts';
import { useWorkbenchFrame } from './workbench-context.ts';

/**
 * The issue column of the Workbench: the header with what is to be done now and ⓘ, which opens
 * Issue 信息 (`InfoFrame`), then on top of the content the issue brief (`IssueBrief`: the
 * workspace, the current session, when it last moved), then its blocks
 * (`IssueSection`), each there only when it has something: the one thing that waits for the user
 * (only while it needs attention), its sessions, one row each with the card of the one opened (once
 * the issue has a session), the usage limit when it is not what waits, a worktree issue's worktree,
 * the artifacts submissions of its sessions (once there is one), the records of its verifications and Code
 * Reviews (once one was submitted), the issue's details and its activity. A worktree far behind its
 * target says so first (`BehindNotice`); opening the issue looks at its worktree (`useLookOnOpen`). It
 * scrolls in its own container; the header, one line, stays at its top. Each block registers with
 * the column's block registry (`IssueSection`'s `block`), which the header's block navigation lists
 * and which jumps to a block for the brief and Issue 信息.
 */
export function IssueColumn({ issue }: { issue: Issue }) {
  // A draft starts from the header; what came of it is said under it, with the other notices.
  const desk = useDeskActions(issue, issue.run.session);
  const lifecycle = useLifecycle(issue, desk.notGit ? undefined : desk.start);
  const { selectSession } = useWorkbenchFrame();
  const scroller = useRef<HTMLDivElement>(null);
  const commentEntry = useRef<IssueCommentEntry>(null);
  // Back to this entry, the column is scrolled where it was left; the block navigation reads the restored scroll.
  useEntryScroll(scroller, `issue:${issue.id}`);
  const [blocks] = useState(() => createBlockRegistry(scroller));
  // The column, whose width the header's line goes by (measured there: only the header follows a drag).
  const [column, setColumn] = useState<HTMLElement | null>(null);
  // 合并 opens from the worktree card, from Merge on 待你处理 in To Merge, and from ending an issue
  // whose work is not merged (先合并).
  const [merging, setMerging] = useState(false);
  // Rebase opens from the worktree card and the notice on top, and when git turned a fast-forward down.
  const [rebasing, setRebasing] = useState(false);
  const rebase = useRebase(issue, () => setRebasing(true));
  useLookOnOpen(issue);
  // 新建会话 opens from the session list's last row, and folded as 返工 from a verdict on 待你处理.
  const [adding, setAdding] = useState<{ rework?: boolean }>();
  // The worktree directory missing holds the issue up (KI-118): its card takes the place of 待你处理.
  const fault = worktreeFault(issue);
  // The brief and Issue 信息 link to the blocks that act on what they show; the worktree's is 待你处理 while its directory is missing.
  const jump = (target: IssueJump) => blocks.jump(target === 'worktree' && fault ? 'pending' : target);
  const worktreeCard = <WorktreeCard issue={issue} onMerge={() => setMerging(true)} rebase={rebase} bare />;
  return (
    <BlockRegistryProvider value={blocks}>
    <section ref={setColumn} aria-label="Issue" className="flex h-full min-h-0 flex-col bg-background">
      <IssueHeader
        issue={issue}
        lifecycle={lifecycle}
        desk={desk}
        scroller={scroller}
        column={column}
        onComment={() => commentEntry.current?.open()}
        onJump={jump}
      />
      <DeletedProjectNotice projectId={issue.projectId} />
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl space-y-6 px-5 pt-4 pb-12">
          {desk.notGit && editableDraft(issue) && <NotGitNotice projectId={issue.projectId} />}
          <IssueBrief issue={issue} onJump={jump} />
          <StateChangeConfirm issue={issue} lifecycle={lifecycle} onMerge={() => setMerging(true)} />
          {lifecycle.notice && <NoticeLine notice={lifecycle.notice} onDismiss={lifecycle.dismissNotice} />}
          {editableDraft(issue) && desk.notice && (
            <NoticeLine notice={desk.notice} onDismiss={desk.dismissNotice} />
          )}
          <BehindNotice issue={issue} rebase={rebase} />
          {fault ? (
            <IssueSection
              id="pending-action"
              title="待你处理"
              mark={<SignalMark slot="fault" />}
              note={FAULT_TITLE}
              look="pending"
              signal={slotClass('fault')}
              bodyClassName="py-1"
              block={{ key: 'pending', label: worktreeStateLabel('missing'), paint: 'fault' }}
            >
              {worktreeCard}
            </IssueSection>
          ) : issue.run.attention && (
            <PendingAction
              key={`${issue.run.attention.reason}:${issue.run.attention.since}`}
              issue={issue}
              lifecycle={lifecycle}
              onRework={desk.notGit ? undefined : () => setAdding({ rework: true })}
              onMerge={() => setMerging(true)}
              onNewSession={desk.notGit ? undefined : () => setAdding({})}
            />
          )}
          <QueueNotice issue={issue} />
          <Sessions issue={issue} onNew={() => setAdding({})} />
          {/* Shelved, or another wait comes first: the usage limit still says where it stands. */}
          {issue.run.status === 'usage_limited' && issue.run.attention?.reason !== 'usage_limit' && (
            <IssueSection title="额度" mark={<Hourglass />} block={{ key: 'usage' }}>
              <UsageLimitPanel issue={issue} />
            </IssueSection>
          )}
          {issue.run.workspace === 'worktree' && !fault && (
            <IssueSection
              id="issue-worktree"
              title="worktree"
              mark={<GitBranch />}
              note={<WorktreeStatePlate issue={issue} />}
              bodyClassName="py-1"
              block={{ key: 'worktree', note: blockNotes.worktree(worktreeTag(issue)) }}
            >
              {worktreeCard}
            </IssueSection>
          )}
          <ArtifactsSection issue={issue} />
          <SubmissionSection issue={issue} kind="verification" />
          <SubmissionSection issue={issue} kind="review" />
          <IssueMeta issue={issue} lifecycle={lifecycle} desk={desk} onJump={jump} />
          <IssueActivity issue={issue} commentEntry={commentEntry} />
        </div>
      </div>
      {merging && <MergeDialog issue={issue} onClose={() => setMerging(false)} />}
      {rebasing && <RebaseDialog issue={issue} onClose={() => setRebasing(false)} />}
      {/* Made, the new session is the main one: the pane and the list's open row go to it. */}
      {adding && (
        <NewSessionDialog
          issue={issue}
          rework={adding.rework}
          onClose={() => setAdding(undefined)}
          onCreated={() => selectSession(undefined)}
        />
      )}
    </section>
    </BlockRegistryProvider>
  );
}

/**
 * The issue's sessions, one row each (`SessionList`), the row of the session the pane shows open: the
 * main one unless the user picked another (the address keeps which). Pressing a row shows it in the
 * pane too, the card's 在会话栏打开 opens the pane on it, the last row adds a session (`onNew`). An
 * issue never started has no session, and no block. Its region is 「Issue 的会话」: 会话 is the
 * session pane's.
 */
function Sessions({ issue, onNew }: { issue: Issue; onNew: () => void }) {
  const { sessionId, selectSession, showSession, sessionPages = false } = useWorkbenchFrame();
  const sessions = issueSessions(issue);
  const shown = sessions.find((session) => session.id === sessionId) ?? issue.run.session;
  if (!shown) return null;
  return (
    <IssueSection
      id="issue-sessions"
      name="Issue 的会话"
      title="会话"
      mark={<MessagesSquare />}
      note={`${sessions.length} 条`}
      block={{ key: 'sessions', note: blockNotes.rows(sessions.length) }}
    >
      <SessionList
        issue={issue}
        shown={shown.id}
        onSelect={selectSession}
        onOpen={showSession}
        onNew={onNew}
        pages={sessionPages}
      />
    </IssueSection>
  );
}

interface HeaderProps {
  issue: Issue;
  lifecycle: Lifecycle;
  onComment: () => void;
  /** The draft's start, whose notice the column prints. */
  desk: DeskActions;
}

/**
 * The issue's header, one line whatever the scroll (issue header plan「2. 头部」), as wide as the
 * column's text: at its left the block navigation (`BlockNav`), at its right ⓘ, which opens
 * Issue 信息 (`InfoFrame`), the workflow plate, only what is to be done now and 「⋯」 (`headerActions`).
 * How it is laid out goes by the column's width (`headerLayout`): short of room the navigation's
 * note goes, then ⓘ's day, then the line is a phone's (below 560px anyway): no plate, at most 启动
 * or 重新打开, 编辑 and 确认通过 (完成) first in 「⋯」, Issue 信息 and the table of the blocks as
 * bottom sheets. Where nothing above says which issue this is (the Workbench: `titled` unset), a
 * line of its number and title tops it. Whether Issue 信息 is open is held here, above the layout.
 */
function IssueHeader({
  issue,
  lifecycle,
  desk,
  scroller,
  column,
  onComment,
  onJump,
}: HeaderProps & {
  scroller: RefObject<HTMLElement | null>;
  /** The issue column, whose width the line goes by (undefined until measured). */
  column: HTMLElement | null;
  onJump: (target: IssueJump) => void;
}) {
  const [info, setInfo] = useState(false);
  const width = useWidth(column);
  const { titled = false, sessionBeside, sessionPages } = useWorkbenchFrame();
  const categories = useCategories(issue.projectId).data ?? [];
  const blocks = useBlocks();
  const session = !sessionBeside && !sessionPages && issue.run.status !== 'draft';
  const busy = busyOf(issue, lifecycle, desk);
  const layout = headerLayout(width, headerActions(issue, categories), {
    session,
    busy,
    ...(blocks.length > 0 && {
      name: Math.max(...blocks.map((block) => textWidth(block.label, 14))),
      note: Math.max(0, ...blocks.map((block) => (block.note ? textWidth(block.note, 12) : 0))),
    }),
  });
  const frame = { open: info, onOpenChange: setInfo, phone: layout.phone, info: { issue, lifecycle, desk, onJump } };
  return (
    <header
      data-issue-header={layout.phone ? 'phone' : 'desktop'}
      data-width={width}
      className="relative shrink-0 border-b border-panel-edge"
    >
      {!titled && (
        <h2
          className="mx-auto w-full max-w-3xl truncate px-5 pt-3 text-[0.9375rem] font-bold tracking-[0.01em]"
          title={`#${issue.number} ${issue.title}`}
        >
          <IssueNumber number={issue.number} /> {issue.title}
        </h2>
      )}
      <div className="mx-auto flex h-13 w-full max-w-3xl items-center gap-2 px-5">
        <InfoFrame {...frame}>
          <BlockNav scroller={scroller} phone={layout.phone} noted={layout.note} />
          <div className="ml-auto flex shrink-0 items-center gap-2">
            <InfoButton issue={issue} open={info} iconOnly={!layout.made} />
            {!layout.phone && (
              <WorkflowStatePicker
                issue={issue}
                onSelect={lifecycle.request}
                disabled={lifecycle.busy}
                startDisabled={desk.start.disabled}
                most={HEADER_PLATE_MOST}
              />
            )}
            <HeaderActions
              issue={issue}
              lifecycle={lifecycle}
              desk={desk}
              layout={layout}
              busy={busy}
              session={session}
              onComment={onComment}
            />
          </div>
        </InfoFrame>
      </div>
    </header>
  );
}

/** accept's title and pending word go by the issue's state (`acceptLabel`, `acceptPending`), its gist by the option's description. */
const MENU: Record<MenuAction, { title: string; pending: string; gist: string; icon: LucideIcon }> = {
  move_backlog: { title: '移到 Backlog', pending: '换列中…', gist: '保持草稿', icon: Archive },
  move_todo: { title: '移到 To Do', pending: '换列中…', gist: '保持草稿', icon: Archive },
  edit: { title: '编辑', pending: '', gist: '改标题、描述和会话设置', icon: Pencil },
  accept: { title: '完成', pending: '完成中…', gist: '结束 Issue，记为已完成', icon: Check },
  cancel: { title: '取消 Issue', pending: '取消中…', gist: '结束 Issue，记为已取消', icon: CircleX },
  shelve: { title: '搁置', pending: '搁置中…', gist: '先不处理，移出「待你处理」', icon: Archive },
  clear_sessions: { title: '清空会话', pending: '清空中…', gist: '删除全部会话，Issue 回到草稿', icon: Trash2 },
};

/**
 * What of the header is on its way, in the words it says meanwhile (`Busy`, which the line makes
 * room for): 启动中…; 重新打开中…;
 * 确认中… or 完成中…; and while one of 「⋯」's is on its way, its word beside 「⋯」.
 */
function busyOf(issue: Issue, { pending }: Lifecycle, desk: DeskActions): Busy {
  const going: MenuAction | undefined =
    pending.end === 'done' ? 'accept' : pending.end === 'cancelled' ? 'cancel' : pending.shelve ? 'shelve' : undefined;
  const button: Busy['button'] = desk.start.pending
    ? { action: 'start', label: '启动中…' }
    : pending.reopen
      ? { action: 'reopen', label: reopenLabel(issue) + '中…' }
      : pending.end === 'done'
        ? { action: 'accept', label: acceptPending(issue) }
        : undefined;
  return {
    ...(button && { button }),
    ...(going && { going: { action: going, word: going === 'accept' ? acceptPending(issue) : MENU[going].pending } }),
  };
}

/** A button whose words on their way wrap (`HeaderLayout.wrap`): two lines, a size smaller, inside the line's height. */
const WRAPPED = 'h-auto min-h-8 py-0.5 text-[0.8125rem] leading-4 whitespace-normal text-balance';

/**
 * What is to be done now, by how the issue stands and the header's room (`layout`, from
 * `headerActions` by `headerLayout`): 编辑 and 启动 a draft (as it starts from the issue page),
 * 确认通过 or 完成 when what waits can end the issue, 重新打开 an ended one; the rest of 确认通过 or
 * 完成, 取消 Issue and 搁置 behind 「⋯」, each with what it does; on a phone 编辑 and 确认通过 (完成)
 * there too, first. 会话 leads them while the session pane is a drawer (`session`; not for a draft).
 * A button says what is on its way (`busy`), its words wrapped when the line is short of room.
 */
function HeaderActions({
  issue,
  lifecycle,
  desk,
  layout: { shown, menu, wrap },
  busy,
  session,
  onComment,
}: HeaderProps & { layout: HeaderLayout; busy: Busy; session: boolean }) {
  const { openSession, editIssue } = useWorkbenchFrame();
  const ending = lifecycle.pending.end;
  const said = (action: ShownAction, rest: string) => (busy.button?.action === action ? busy.button.label : rest);
  const fit = (action: ShownAction) =>
    wrap !== undefined && busy.button?.action === action ? { className: WRAPPED, style: { maxWidth: wrap } } : {};
  return (
    <div data-header-actions className="flex shrink-0 items-center gap-2">
      {session && (
        <Button variant="secondary" size="sm" onClick={openSession}>
          <MessagesSquare />
          会话
        </Button>
      )}
      {shown.includes('edit') &&
        (editIssue ? (
          <Button variant="secondary" size="sm" onClick={editIssue}>
            <Pencil />
            编辑
          </Button>
        ) : (
          <Button asChild variant="secondary" size="sm">
            <Link to={v1.editIssue(issue.id)}>
              <Pencil />
              编辑
            </Link>
          </Button>
        ))}
      {!desk.notGit && shown.includes('start') && (
        <Button
          size="sm"
          onClick={() => lifecycle.request('start')}
          disabled={desk.start.disabled || isBlank(issue.description)}
          {...fit('start')}
        >
          {said('start', '启动')}
        </Button>
      )}
      {shown.includes('accept') && (
        <Button size="sm" onClick={lifecycle.accept} disabled={ending !== undefined} {...fit('accept')}>
          <Check />
          {said('accept', acceptLabel(issue))}
        </Button>
      )}
      {shown.includes('reopen') && (
        <Button
          variant="secondary"
          size="sm"
          onClick={lifecycle.reopen}
          disabled={lifecycle.pending.reopen}
          {...fit('reopen')}
        >
          <RotateCcw />
          {said('reopen', reopenLabel(issue))}
        </Button>
      )}
      <MoreActions
        key={issue.id}
        issue={issue}
        menu={menu}
        going={busy.going}
        lifecycle={lifecycle}
        onComment={onComment}
      />
    </div>
  );
}

/**
 * 「⋯」: each action its title and, in Faded Ink, what it does; 搁置 set apart below the two that end
 * the issue. Moves apply directly; 编辑 opens the form (in the pinned window, its own); other workflow
 * changes open the shared confirmation sheet.
 * While a request is on its way, its pending word stands beside 「⋯」.
 */
function MoreActions({
  issue,
  menu,
  going,
  lifecycle,
  onComment,
}: Omit<HeaderProps, 'desk'> & { menu: MenuAction[]; going: Busy['going'] }) {
  const [clearing, setClearing] = useState(false);
  const openingComment = useRef(false);
  const { selectSession, editIssue } = useWorkbenchFrame();
  const navigate = useNavigate();
  const clear = clearState(issue);
  const categories = useCategories(issue.projectId).data ?? [];
  const options = workflowOptions(issue, categories);
  const id = useId();
  const busy = lifecycle.busy;
  const run: Record<MenuAction, () => void> = {
    move_backlog: () => lifecycle.request('move_backlog', options.find((o) => o.action === 'move_backlog')?.categoryId),
    move_todo: () => lifecycle.request('move_todo', options.find((o) => o.action === 'move_todo')?.categoryId),
    edit: () => (editIssue ? editIssue() : navigate(v1.editIssue(issue.id))),
    accept: lifecycle.accept,
    cancel: lifecycle.cancel,
    shelve: lifecycle.shelve,
    clear_sessions: () => setClearing(true),
  };
  return (
    <>
      {going && menu.includes(going.action) && (
        <span role="status" className="shrink-0 text-[0.8125rem] whitespace-nowrap text-muted-foreground">
          {going.word}
        </span>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="secondary" size="icon-sm" aria-label="更多操作">
            <Ellipsis />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="w-[260px]"
          onCloseAutoFocus={(event) => {
            if (!openingComment.current) return;
            openingComment.current = false;
            event.preventDefault();
            onComment();
          }}
        >
          {menu.map((action) => {
            const { icon: Icon } = MENU[action];
            const option = options.find((o) => o.action === action);
            const title =
              action === 'accept'
                ? acceptLabel(issue)
                : action.startsWith('move_')
                  ? `移到 ${option?.name ?? ''}`
                  : action === 'cancel' ? cancelLabel(issue) : MENU[action].title;
            const gist =
              action === 'clear_sessions' && clear.disabled ? clear.reason : (option?.description ?? MENU[action].gist);
            return (
              <Fragment key={action}>
                {action === 'shelve' && menu.length > 1 && <DropdownMenuSeparator />}
                <DropdownMenuItem
                  disabled={busy || (action === 'clear_sessions' && clear.disabled)}
                  onSelect={run[action]}
                  aria-labelledby={`${id}-${action}`}
                  aria-describedby={`${id}-${action}-gist`}
                  className="items-start"
                >
                  <Icon className="mt-[3px] text-muted-foreground" />
                  <span className="min-w-0">
                    <span id={`${id}-${action}`} className="block text-sm leading-snug font-semibold">
                      {title}
                    </span>
                    <span id={`${id}-${action}-gist`} className="block text-xs leading-snug text-muted-foreground">
                      {gist}
                    </span>
                  </span>
                </DropdownMenuItem>
              </Fragment>
            );
          })}
          {menu.length > 0 && <DropdownMenuSeparator />}
          <DropdownMenuItem
            onSelect={() => {
              openingComment.current = true;
            }}
          >
            <MessageSquarePlus className="text-muted-foreground" />
            <span className="font-semibold">写评论</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {clearing && (
        <ClearSessionsConfirm
          issue={issue}
          onClose={() => setClearing(false)}
          onDeleted={() => selectSession(undefined)}
        />
      )}
    </>
  );
}
