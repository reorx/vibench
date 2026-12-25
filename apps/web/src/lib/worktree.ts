import type {
  CoordinatorWorkerWorktree,
  Issue,
  IssueRun,
  IssueWorktree,
  WorktreeObservation,
} from './api/types.ts';
import { formatWhen } from './format.ts';
import { agentWorking } from './session-state.ts';
import { inToMerge } from './workflow-state.ts';

// What the web says about a worktree issue's worktree (worktree PRD「worktree 的显示」), all of it
// read from `issue.worktree`: the server works `state` out (kb/docs/server-api.md「worktree Issue 的
// worktree」), git's answers are in `observation`, null where git could not tell. The pages draw it
// (features/worktree/); the words and the rules are here.

/**
 * How the worktree tag is drawn: rimmed (`plain`), amber when merging would conflict, red when the
 * directory is missing or recycling failed, dashed before there is a worktree, faded once recycled.
 */
export type WorktreeTone = 'plain' | 'caution' | 'fault' | 'none' | 'off';

/** A worktree issue's tag on the lists, the board and the sidebar: the branch, then ↑ahead ↓behind and *. */
export interface WorktreeTag {
  tone: WorktreeTone;
  /** Commits of the branch the target does not have; 0 is not drawn. */
  ahead: number;
  /** Commits of the target the branch does not have; 0 is not drawn, and 0 once merged (`behindOf`). */
  behind: number;
  /** Uncommitted changes in the worktree: a * after the numbers. */
  dirty: boolean;
  /** What the tag says, for a screen reader: worktree：这个分支有 3 个提交，main 有 2 个新提交，有没提交的改动 */
  label: string;
}

/** A line of the detail card and of the issue column's 提交: the tag's glyph (↑3, ↓2, =, ✓, *, !), then the sentence. */
export interface WorktreeLine {
  glyph: string;
  text: string;
  tone?: 'caution' | 'fault' | 'faded';
}

/** What the detail card says: the worktree's state, its lines, when git was last asked (null: never). */
export interface WorktreeDetail {
  state: string;
  lines: WorktreeLine[];
  checkedAt: string | null;
}

// kb/docs/glossary.md lists these names: a change here goes there in the same commit.
const STATE_LABEL: Record<string, string> = {
  active: '使用中',
  missing: '目录丢失',
  recycling: '回收中',
  recycled: '已回收',
  recycle_failed: '回收失败',
};

const STATE_TONE: Record<string, WorktreeTone> = {
  missing: 'fault',
  recycle_failed: 'fault',
  recycled: 'off',
};

/** The detail card's state before the worktree is made (the issue column's plate says 未创建). */
const UNMADE_LABEL = '还没创建';

/** 使用中, 目录丢失…; a state the web does not know by its own name. */
export function worktreeStateLabel(state: string): string {
  return STATE_LABEL[state] ?? state;
}

/** The worktree of an issue: null before it is made. */
export function worktreeOf(issue: { run: Pick<IssueRun, 'worktree'> }): IssueWorktree | null {
  return issue.run.worktree;
}

/**
 * The tag (Issue #88): the commit difference with its target as a terminal prompt has it, ↑ahead
 * ↓behind, and * for uncommitted changes. Only the icon when there is no difference, the worktree is
 * merged, git was never asked or a branch is gone, and whenever the worktree is not in use: then the
 * colour says the state. A main-branch issue has none.
 */
export function worktreeTag(issue: { run: Pick<IssueRun, 'workspace' | 'worktree'> }): WorktreeTag | undefined {
  if (issue.run.workspace !== 'worktree') return undefined;
  const worktree = worktreeOf(issue);
  const bare = { ahead: 0, behind: 0, dirty: false };
  if (!worktree) return { tone: 'none', ...bare, label: `worktree：${UNMADE_LABEL}` };
  if (worktree.state !== 'active') {
    return { tone: STATE_TONE[worktree.state] ?? 'plain', ...bare, label: `worktree：${worktreeStateLabel(worktree.state)}` };
  }
  const seen = worktree.observation;
  const known = seen?.branchExists === true && seen.head !== null;
  const ahead = known ? (seen.ahead ?? 0) : 0;
  const behind = behindOf(worktree);
  const dirty = (seen?.dirty ?? 0) > 0;
  const conflict = seen?.wouldConflict === true && seen.integrated !== true;
  const said = [commitsSaid(worktree, ahead, behind)];
  if (dirty) said.push('有没提交的改动');
  if (conflict) said.push('合并会冲突');
  return { tone: conflict ? 'caution' : 'plain', ahead, behind, dirty, label: `worktree：${said.join('，')}` };
}

/** The tag's label for the commits: what `commitLines` says, in one breath. */
function commitsSaid(worktree: IssueWorktree, ahead: number, behind: number): string {
  const seen = worktree.observation;
  if (!seen) return '还没查看过';
  const gone = goneText(worktree);
  if (gone) return gone;
  if (merged(worktree)) return `已并入 ${worktree.target}`;
  // Both ways it is said short: 这个分支有 3 个提交，main 有 2 个新提交.
  if (ahead > 0 && behind > 0) return `这个分支有 ${ahead} 个提交，${worktree.target} 有 ${behind} 个新提交`;
  if (ahead > 0) return aheadText(worktree, ahead);
  if (behind > 0) return behindText(worktree, behind);
  return `和 ${worktree.target} 一样`;
}

const aheadText = (worktree: IssueWorktree, ahead: number) => `这个分支有 ${ahead} 个提交，${worktree.target} 还没有`;
const behindText = (worktree: IssueWorktree, behind: number) =>
  `${worktree.target} 有 ${behind} 个新提交，这个分支还没有`;

/** A branch git could not find: the commit difference is not known. */
function goneText(worktree: IssueWorktree): string | undefined {
  const seen = worktree.observation;
  if (!seen) return undefined;
  if (!seen.branchExists) return '任务分支不在了';
  if (seen.head === null || seen.ahead === null) return `目标分支 ${worktree.target} 不在了`;
  return undefined;
}

/** The branch has commits of its own and the target has them all. */
function merged(worktree: IssueWorktree): boolean {
  const seen = worktree.observation;
  return seen?.integrated === true && seen.head !== null && seen.head.commit !== worktree.baseCommit;
}

/** The branch is still where the worktree started: integrated, with nothing to merge. */
function untouched(worktree: IssueWorktree): boolean {
  const seen = worktree.observation;
  return seen?.integrated === true && seen.head?.commit === worktree.baseCommit;
}

/**
 * The commit difference in sentences, each after the tag's glyph: ↑3 the branch's own commits, ↓2 the
 * target's new ones, = neither, ✓ merged. The detail card and the issue column's 提交 share them.
 * Once merged no ↓: the merge commit of `--no-ff` puts the target one ahead of the branch (R 第 5 条).
 */
export function commitLines(worktree: IssueWorktree): WorktreeLine[] {
  const seen = worktree.observation;
  if (!seen) return [{ glyph: '', text: '还没有查看过', tone: 'faded' }];
  const gone = goneText(worktree);
  if (gone) return [{ glyph: '!', text: gone, tone: 'caution' }];
  if (merged(worktree)) return [{ glyph: '✓', text: `已并入 ${worktree.target}，没有要合并的提交` }];
  const ahead = seen.ahead ?? 0;
  const behind = behindOf(worktree);
  const lines: WorktreeLine[] = [];
  if (ahead > 0) lines.push({ glyph: `↑${ahead}`, text: aheadText(worktree, ahead) });
  if (behind > 0) lines.push({ glyph: `↓${behind}`, text: behindText(worktree, behind) });
  if (lines.length === 0) lines.push({ glyph: '=', text: `和 ${worktree.target} 一样，还没有新提交` });
  return lines;
}

/**
 * The detail card the tag opens: the worktree's state; in use, the commit difference, then what is
 * uncommitted and a conflict; otherwise what the state means and where to see to it (the issue
 * page's worktree card). Only to read: the actions stay on that card. A main-branch issue has none.
 */
export function worktreeDetail(issue: { run: Pick<IssueRun, 'workspace' | 'worktree'> }): WorktreeDetail | undefined {
  if (issue.run.workspace !== 'worktree') return undefined;
  const worktree = worktreeOf(issue);
  if (!worktree) {
    return { state: UNMADE_LABEL, lines: [faded('启动时在主设备上创建 worktree 和任务分支')], checkedAt: null };
  }
  return {
    state: worktreeStateLabel(worktree.state),
    lines: detailLines(issue, worktree),
    checkedAt: worktree.observation?.checkedAt ?? null,
  };
}

function detailLines(issue: { run: Pick<IssueRun, 'worktree'> }, worktree: IssueWorktree): WorktreeLine[] {
  switch (worktree.state) {
    case 'active':
      return [...commitLines(worktree), ...stateLines(worktree)];
    case 'missing':
      return [
        fault(
          worktreeFault(issue) === 'rebuilding'
            ? '重新打开后 worktree 还没建回来。到 Issue 页的 worktree 那块重建'
            : 'worktree 的目录不见了。手动恢复之后，到 Issue 页的 worktree 那块重新检查',
        ),
      ];
    case 'recycle_failed':
      return [fault('回收没有成功，目录可能还在。到 Issue 页的 worktree 那块看原因')];
    case 'recycled':
      return [faded(`目录已删除。任务分支${recycledBranchText(worktree)}`)];
    case 'recycling':
      return [faded('正在删除 worktree 的目录')];
    default:
      return [];
  }
}

/** What else git said of a worktree in use: uncommitted changes, a merge that would conflict. */
function stateLines(worktree: IssueWorktree): WorktreeLine[] {
  const seen = worktree.observation;
  const lines: WorktreeLine[] = [];
  if ((seen?.dirty ?? 0) > 0) lines.push({ glyph: '*', text: `有 ${seen!.dirty} 个文件改了还没提交` });
  if (seen?.wouldConflict === true && seen.integrated !== true) {
    lines.push({ glyph: '!', text: `现在合并到 ${worktree.target} 会冲突`, tone: 'caution' });
  }
  return lines;
}

const faded = (text: string): WorktreeLine => ({ glyph: '', text, tone: 'faded' });
const fault = (text: string): WorktreeLine => ({ glyph: '!', text, tone: 'fault' });

/**
 * The detail card's foot: Atlas 上次查看是 4 分钟前, 还没查看过; Atlas 离线，上次查看是… while the
 * master is offline and what is shown is its last answer. The device is 主设备 until the list is read.
 */
export function checkedText(device: string | undefined, checkedAt: string | null, offline: boolean, now = new Date()): string {
  const name = device ?? '主设备';
  const seen = checkedAt ? spaced('上次查看是', formatWhen(checkedAt, now)) : '还没查看过';
  if (offline) return `${spaced(name, '离线')}，${seen}`;
  return checkedAt ? spaced(name, seen) : seen;
}

/** Two pieces of a sentence, a space between them where Latin letters or digits meet Chinese. */
function spaced(left: string, right: string): string {
  const ascii = /[A-Za-z0-9]/;
  return ascii.test(left.at(-1) ?? '') || ascii.test(right[0] ?? '') ? `${left} ${right}` : left + right;
}

/**
 * The commits the target has and the task branch does not, as far as git told: 0 once merged (the
 * `--no-ff` merge commit alone puts the target ahead) or when it could not tell.
 */
function behindOf(worktree: IssueWorktree): number {
  const seen = worktree.observation;
  if (!seen?.branchExists || seen.head === null || seen.behind === null || merged(worktree)) return 0;
  return seen.behind;
}

/** From this many commits behind its target the issue column says so on top (Issue #77). */
export const BEHIND_NOTICE_MIN = 10;

/**
 * The task branch behind its target with no commits of its own and nothing uncommitted: the server
 * moves it to the target without an agent (`git merge --ff-only`), the planning session waiting on
 * its plan left as it is. Otherwise catching up is a rebase session's.
 */
export function canFastForward(worktree: IssueWorktree): boolean {
  const seen = worktree.observation;
  return seen?.ahead === 0 && seen.dirty === 0 && behindOf(worktree) > 0;
}

/** The button next to 合并: 快进到 main, or Rebase. */
export function rebaseLabel(worktree: IssueWorktree): string {
  return canFastForward(worktree) ? `快进到 ${worktree.target}` : 'Rebase';
}

/** The uncommitted changes in the worktree, ignored files left out. */
export function changesText(seen: WorktreeObservation): string {
  if (seen.dirty === null) return '目录不在了';
  return seen.dirty === 0 ? '没有未提交的改动' : `${seen.dirty} 处未提交的改动`;
}

/** Whether merging the branch into the target would conflict, or was done. */
export function mergeText(worktree: IssueWorktree): string {
  const seen = worktree.observation;
  if (untouched(worktree)) return '没有要合并的提交';
  if (seen?.integrated) return '已合并';
  if (seen?.wouldConflict === true) return '会冲突';
  if (seen?.wouldConflict === false) return '不会冲突';
  return '不知道';
}

/** What recycling did with the task branch: deleted once merged, kept otherwise. */
export function recycledBranchText(worktree: IssueWorktree): string {
  return worktree.branchDeleted
    ? `已删除，它已经并入 ${worktree.target}`
    : `保留着，没有并入 ${worktree.target}，可以在终端里找回`;
}

/** What the worktree card offers, by the worktree's state (worktree PRD, the card's actions). */
export interface WorktreeActions {
  refresh: boolean;
  merge: boolean;
  /**
   * 快进到 <target> or Rebase (`rebaseLabel`): the branch is behind its target. Not in To Merge, where
   * the merge rebases first, nor on a draft or an ended issue.
   */
  rebase: boolean;
  /** 复制终端命令: the directory is there. */
  copy: boolean;
  rebuild: boolean;
  /** 回收 tries again; 强制回收 drops the uncommitted changes that stopped it. */
  recycle?: 'recycle' | 'force';
}

const NONE: WorktreeActions = { refresh: false, merge: false, rebase: false, copy: false, rebuild: false };

/**
 * Which actions the card has. Whether the master is online is the page's to add: refreshing and
 * merging need it. A draft can hold a worktree made by a start that was then turned down; there is
 * nothing to merge before a session ran.
 */
export function worktreeActions(issue: { run: Pick<IssueRun, 'worktree' | 'status' | 'toMergeAt'> }): WorktreeActions {
  const worktree = worktreeOf(issue);
  switch (worktree?.state) {
    case 'active': {
      const open = !['draft', 'done', 'cancelled'].includes(issue.run.status);
      return {
        refresh: true,
        merge: issue.run.status !== 'draft',
        rebase: open && !inToMerge(issue) && behindOf(worktree) > 0,
        copy: true,
        rebuild: false,
      };
    }
    case 'missing':
      // Only what vibench removed itself is made again by it; a directory gone otherwise is the user's (KI-118).
      return { ...NONE, refresh: true, rebuild: worktreeFault(issue) === 'rebuilding' };
    case 'recycle_failed':
      return {
        ...NONE,
        refresh: true,
        copy: true,
        recycle: worktree.problem?.code === 'worktree_dirty' ? 'force' : 'recycle',
      };
    default:
      return NONE;
  }
}

/**
 * Why 合并 cannot start now, said under the Merge buttons of 待你处理 and the home page (To Merge plan
 * 「Merge 按钮和合并弹层」): no worktree, its directory missing, the master offline (`masterOnline`
 * undefined while the devices are read: the server says so when it is not). undefined when it can.
 */
export function mergeBlock(
  issue: { run: Pick<IssueRun, 'worktree' | 'status' | 'toMergeAt'> },
  masterOnline: boolean | undefined,
): string | undefined {
  const worktree = worktreeOf(issue);
  if (!worktree) return '这个 Issue 没有 worktree，不能合并';
  if (!worktreeActions(issue).merge) {
    const fault = worktreeFault(issue);
    return fault ? FAULT_TEXT[fault] : 'worktree 现在不能合并';
  }
  if (masterOnline === false) return '主设备离线，现在不能合并';
  return undefined;
}

/**
 * Why 快进 or Rebase cannot start now: no worktree, its directory missing, the master offline
 * (`masterOnline` as for `mergeBlock`). undefined when it can. An agent at work does not hold Rebase
 * back (the dialog interrupts it); it holds 快进 back, and `RebaseButton` says so.
 */
export function rebaseBlock(issue: { run: Pick<IssueRun, 'worktree'> }, masterOnline: boolean | undefined): string | undefined {
  const worktree = worktreeOf(issue);
  if (!worktree) return '这个 Issue 没有 worktree';
  const fault = worktreeFault(issue);
  if (fault) return FAULT_TEXT[fault];
  if (masterOnline === false) return `主设备离线，现在不能${canFastForward(worktree) ? '快进' : ' rebase'}`;
  return undefined;
}

/** What the issue column says on top while the branch is far behind its target. */
export interface BehindNotice {
  behind: number;
  target: string;
  /** No commits of its own: 快进 does it, no rebase session. */
  fastForward: boolean;
}

/**
 * The branch is `BEHIND_NOTICE_MIN` or more commits behind its target, where the card offers to catch
 * up (`worktreeActions(...).rebase`): best done before the plan is executed or more code is written.
 * Not while a rebase session is at work: it is catching up.
 */
export function behindNotice(issue: Issue): BehindNotice | undefined {
  const worktree = worktreeOf(issue);
  if (!worktree || !worktreeActions(issue).rebase) return undefined;
  const behind = behindOf(worktree);
  if (behind < BEHIND_NOTICE_MIN) return undefined;
  if (issue.run.session?.source === 'rebase' && agentWorking(issue)) return undefined;
  return { behind, target: worktree.target, fastForward: canFastForward(worktree) };
}

/**
 * An open issue whose worktree directory is missing (KI-118): its sessions are held up until git sees
 * it again. `gone` when git saw it gone, for the user to put back by hand; `rebuilding` when vibench
 * removed it as the issue ended and makes it again after the reopen. The server says missing only
 * of open issues.
 */
export type WorktreeFault = 'gone' | 'rebuilding';

/** What the fault is called where it shows: the note of 待你处理, the session page's composer. */
export const FAULT_TITLE = 'worktree 目录不见了';

export function worktreeFault(issue: { run: Pick<IssueRun, 'worktree'> }): WorktreeFault | undefined {
  const worktree = worktreeOf(issue);
  if (worktree?.state !== 'missing') return undefined;
  return worktree.recycledAt === null ? 'gone' : 'rebuilding';
}

/** What cannot be done while it lasts says why, in the server's words (409 worktree_missing). */
export const FAULT_TEXT: Record<WorktreeFault, string> = {
  gone: 'worktree 的目录不在了。手动恢复之后点「重新检查」',
  rebuilding: '重新打开后 worktree 还没建回来，等它建好，或者在 worktree 卡片上重建',
};

/**
 * Makes a worktree whose directory is gone again at its path, for the user to run by hand: git still
 * lists it, so `worktree add` alone refuses; prune clears what is listed and gone. Only while the
 * task branch is there.
 */
export function restoreCommand(projectPath: string, worktree: IssueWorktree): string | undefined {
  if (worktree.observation?.branchExists !== true) return undefined;
  const git = `git -C ${quoted(projectPath)} worktree`;
  return `${git} prune && ${git} add ${quoted(worktree.path)} ${quoted(worktree.branch)}`;
}

/** The command that goes into the worktree in a terminal: the path in single quotes, its own quotes escaped. */
export function terminalCommand(path: string): string {
  return `cd ${quoted(path)}`;
}

function quoted(text: string): string {
  return `'${text.replaceAll("'", "'\\''")}'`;
}

/** Under the directory of a Coordinator's Worker whose session runs in a worktree: its branch, and what git last said. */
export function workerWorktreeWords(worktree: CoordinatorWorkerWorktree, archived: boolean, now?: Date): string {
  return [`分支 ${worktree.branch}`, ...workerWorktreeState(worktree, archived, now)].join(' · ');
}

function workerWorktreeState(worktree: CoordinatorWorkerWorktree, archived: boolean, now?: Date): string[] {
  const { target, state, ahead, dirty, integrated, observedAt } = worktree;
  if (state === 'recycled') return [archived ? '已回收，重新启用它时会在原处接回来' : worktreeStateLabel(state)];
  if (state !== 'active') return [worktreeStateLabel(state)];
  if (observedAt === null) return ['还没查看过'];
  const commits =
    ahead === null
      ? `没能和 ${target} 比较`
      : ahead > 0
        ? `${ahead} 个提交还没合入 ${target}`
        : integrated
          ? `已合入 ${target}`
          : '还没有提交';
  return [commits, ...(dirty ? [`${dirty} 个文件没提交`] : []), `${formatWhen(observedAt, now)}查看`];
}
