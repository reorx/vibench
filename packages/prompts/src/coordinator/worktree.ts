import { spanText } from './background.ts';
import { coordinatorName } from './thread.ts';

// The git worktrees of a project, as the Router and the Workers read of them
// (kb/plans/2026-12-25-coordinator-worktrees.md): the tools, what they return and refuse, the session opened in one, and
// the records of the system. Every Coordinator of the project shares them, so another one's is always named with it.

type Caller = 'router' | 'worker';

/** The Router or a Worker; coordinator: of another Coordinator, null for the reader's own. */
export interface WorktreeParty {
  who: string;
  coordinator: { id: string; title: string | null } | null;
}

const partyName = ({ who, coordinator }: WorktreeParty) =>
  (who === 'router' ? 'the Router' : `Worker ${who}`) +
  (coordinator ? ` of Coordinator ${coordinatorName(coordinator)}` : '');

export interface WorktreeGit {
  target: string;
  /** What git last said; null: not asked yet. */
  seen: {
    exists: boolean;
    branchExists: boolean;
    ahead: number | null;
    dirty: number | null;
    integrated: boolean | null;
  } | null;
  at: string | null;
}

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function gitFacts({ target, seen }: WorktreeGit): string[] {
  if (!seen) return ['not looked at yet'];
  const commits = !seen.branchExists
    ? 'its branch is gone'
    : seen.integrated
      ? `everything committed is in ${target}`
      : seen.ahead === null
        ? `cannot be compared with ${target}`
        : `${count(seen.ahead, 'commit')} not in ${target}`;
  const files = !seen.exists
    ? 'its directory is gone'
    : seen.dirty
      ? count(seen.dirty, 'uncommitted file')
      : 'nothing uncommitted';
  return [commits, files];
}

/** Whether its work is merged and committed, by git's last answer. */
export function worktreeGitText(git: WorktreeGit): string {
  return gitFacts(git).join(', ') + (git.at === null ? '' : ` (seen ${git.at})`);
}

export interface WorktreeLine extends WorktreeGit {
  repo?: string;
  name: string;
  path: string;
  branch: string;
  madeBy: WorktreeParty;
  /** The Task it was made for, of the Coordinator that made it. */
  task: number | null;
  /** Whose session was opened in it, or who registered to use it. */
  usedBy: WorktreeParty[];
  recycled: { at: string; branchDeleted: boolean; preservedPath: string | null } | null;
  problem: string | null;
}

function recycledText({ at, branchDeleted, preservedPath }: NonNullable<WorktreeLine['recycled']>, branch: string) {
  return (
    `recycled ${at}, ` +
    (branchDeleted ? 'branch deleted' : `branch ${branch} kept`) +
    (preservedPath ? `, its tmp/ is in ${preservedPath}` : '')
  );
}

/** Without its name, which begins the line. */
export function worktreeLine(w: WorktreeLine): string {
  return [
    w.path,
    w.repo ? `repo ${w.repo}` : '',
    `${w.branch} from ${w.target}`,
    `made by ${partyName(w.madeBy)}${w.task === null ? '' : ` for T${w.task}`}`,
    w.usedBy.length ? `used by ${w.usedBy.map(partyName).join(', ')}` : '',
    w.recycled ? recycledText(w.recycled, w.branch) : worktreeGitText(w),
    w.problem ? `last problem: ${w.problem}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

/** The worktrees that have to do with the Task or Worker read. */
export function worktreesOfText(worktrees: readonly WorktreeLine[]) {
  if (!worktrees.length) return [];
  return [{ name: 'Worktrees', text: worktrees.map((w) => `${w.name} · ${worktreeLine(w)}`).join('\n') }];
}

const UNTRACKED =
  'Files that git does not track, such as .env, installed dependencies and build output, are not in it: copy what the work needs from the project directory, or install it as the repository says.';
const TMP_KEPT =
  'When it is removed, its tmp/ is copied to the project and every other untracked file is lost, so keep screenshots and logs in tmp/.';

export const worktreeToolText = {
  repo: 'Absolute path to a git repository on this device. Defaults to the Coordinator’s project. Required when the project is not a git repository.',
  create(caller: Caller) {
    return (
      'Make a git worktree: a directory and a branch of its own, both placed and named by the system. ' +
      (caller === 'router'
        ? 'To open a Worker in a new one, use new_worktree in open_worker instead. '
        : 'Your session stays in its directory: work in the worktree by its path. ') +
      'Names are shared within each repository. The name of a recycled worktree brings it back at the same path, on its branch if that was kept. One made by hand is taken on as it is: by its name when it has the directory and branch the system would give it, otherwise with existing.'
    );
  },
  use: 'Register that you use a worktree that is there, also one another Coordinator made, and get its path, branch and state. It is not recycled while you are active. Your session stays in its directory: work in the worktree by its path.',
  remove:
    'Remove a worktree whose work is no longer wanted. Refused while a Worker’s session is in it, while an active Worker of another Coordinator uses it, and while it has uncommitted changes. Its tmp/ is copied to the project first. A branch that is not merged is kept.',
  name: 'Name of the work, such as export-page: lowercase letters, digits and hyphens, at most 32 characters, starting with a letter. Do not name it after a Task: T5 is another Task in another Coordinator.',
  existingName: 'Name of the worktree.',
  base: 'Local branch to start from and merge into. Omit it for the branch the project directory is on.',
  task: (caller: Caller) =>
    'Task it is for, such as T3.' +
    (caller === 'worker' ? ' Omit it when you have one unfinished Task: that one is taken.' : ''),
  existing: 'Only to take on a worktree made by hand elsewhere or on another branch: its absolute path and its branch.',
  existingPath: 'Absolute path of the worktree.',
  existingBranch: 'The branch checked out there.',
  discard: 'true removes it with its uncommitted changes, which are lost. Only after the user said that they may be.',
  /** open_worker's. */
  worktree:
    'Name of a worktree that is there, to open the session in it, such as the one of the Worker whose work this one checks or takes over. Give only one of worktree, new_worktree and cwd.',
  newWorktree:
    'Name for a new worktree to open the session in, for work that may overlap with another Worker’s files. Named after the work, such as export-page, never after a Task: every Coordinator of the project shares the names.',
};

export interface WorktreeMade extends WorktreeGit {
  name: string;
  path: string;
  branch: string;
  /** adopted: it or its branch was there; restored: it was recycled, or its directory was gone. */
  how: 'new' | 'adopted' | 'restored';
}

const unmerged = ({ seen, target }: WorktreeGit) =>
  seen?.ahead ? `, which has ${count(seen.ahead, 'commit')} not in ${target}` : '';

/** Which worktree it is now, and where: a sentence. */
export function worktreeMadeText(w: WorktreeMade): string {
  const place = `${w.path}, on branch ${w.branch}`;
  if (w.how === 'new') return `Made worktree ${w.name}: ${place}, started from ${w.target}.`;
  if (w.how === 'adopted')
    return `Worktree ${w.name} was there already and is recorded now, nothing was made anew: ${place}${unmerged(w)}. It merges into ${w.target}.`;
  return `Brought back worktree ${w.name}: ${place}${unmerged(w)}. It merges into ${w.target}.`;
}

/** What to do with it now: a Worker works in it from another directory, the Router has one do so. */
export const worktreeRules = (caller: Caller): string =>
  caller === 'router'
    ? 'Open a Worker in it with worktree in open_worker, or tell an active Worker to call use_worktree.'
    : ['Work in it by its path. Do not switch branches in it.', UNTRACKED, TMP_KEPT].join(' ');

export function worktreeUsed(w: WorktreeGit & { name: string; path: string; branch: string }): string {
  return `Worktree ${w.name}: ${w.path}, on branch ${w.branch}, merges into ${w.target}. State: ${worktreeGitText(w)}. ${worktreeRules('worker')}`;
}

export interface WorktreeRemoved {
  name: string;
  branch: string;
  target: string;
  branchDeleted: boolean;
  preservedPath: string | null;
}
const branchLeft = ({ branch, target, branchDeleted }: Omit<WorktreeRemoved, 'name' | 'preservedPath'>) =>
  branchDeleted ? `Branch ${branch} is deleted.` : `Branch ${branch} is kept: not all of it is in ${target}.`;
const tmpLeft = (path: string | null) => (path === null ? '' : ` Its tmp/ was copied to ${path}.`);

export const worktreeRemoving = (name: string) =>
  `Worktree ${name} is still being removed. The result will be recorded automatically. Check list with what "worktrees" and archived true. No need to call remove_worktree again.`;

export const worktreeRemoved = (w: WorktreeRemoved) =>
  `Removed worktree ${w.name}. ${branchLeft(w)}${tmpLeft(w.preservedPath)}`;

/** archive_worker: the worktrees the Worker leaves; '' for none. */
export function worktreesLeft(worktrees: (WorktreeGit & { name: string })[]): string {
  if (!worktrees.length) return '';
  return (
    ' Worktrees it leaves: ' +
    worktrees.map((w) => `${w.name}: ${worktreeGitText(w)}`).join('; ') +
    '. The system removes the merged and clean ones in about an hour. For the others, have the work merged, or remove those no longer wanted with remove_worktree.'
  );
}

/** Of every Worker that has the tools. */
export const WORKTREE_TOOLS =
  'By default, use create_worktree for a new worktree and use_worktree for a recorded one. For another repository pass its absolute path as repo. Use git worktree add only if the user or Router explicitly names Git as the method for this creation (e.g. “use Git to create it”) — “create a Git worktree”, a path or a tool failure does not grant permission. Merge its work when a Task or the Router says so. Only the Router removes worktrees.';

/** Of a Worker whose session is opened in one. */
export function worktreeAppend(w: {
  name: string;
  path: string;
  branch: string;
  target: string;
  projectPath: string;
  readOnly?: boolean;
}): string {
  const place = `Your session runs in the git worktree ${w.name}: ${w.path}, on branch ${w.branch}, started from ${w.target}.`;
  const project = `The project directory is ${w.projectPath}: read it by its path or with git -C`;
  const rules = w.readOnly
    ? `Do not switch branches here. ${project}.`
    : `Commit on this branch and do not switch branches here. ${project}, and change it only to merge, when a Task or the Router says so.`;
  return [place, rules, UNTRACKED, TMP_KEPT].join(' ');
}

/** Of the Router, in place of a word about worktrees the Workers make themselves. */
export const WORKTREE_GUIDANCE =
  'Where paths may overlap, open the later Worker with new_worktree. To have a second Worker verify or take over work on the same branch, open it with worktree and the same name. Work in a worktree reaches the project directory only when it is merged: say in the Task or a message when its Worker merges. The system removes a worktree about an hour after its last Worker is archived, once everything in it is committed and merged, and records that in the Thread. So archive Workers that are done and leave merged worktrees to it. Use remove_worktree for work that is no longer wanted. For another repository pass its absolute path as repo, including when opening a Worker in its worktree. To authorize direct git worktree add for one worktree, tell the Worker explicitly and identify the repo. Pass on existing user permission without asking again. Direct creation skips automatic registration and recycling.';

export type WorktreeRefusal =
  | { kind: 'worktree_unavailable' }
  | { kind: 'worktree_repo'; problem?: string }
  | { kind: 'worktree_repo_place' }
  | { kind: 'worktree_name' }
  | { kind: 'worktree_place' }
  | { kind: 'worktree_project_dir' }
  | { kind: 'worktree_relative' }
  | { kind: 'worktree_exists'; name: string; madeBy: WorktreeParty; caller: Caller }
  | { kind: 'worktree_unknown'; name: string; caller: Caller }
  | { kind: 'worktree_recycled'; name: string; caller: Caller }
  | { kind: 'worktree_missing'; name: string; path: string; caller: Caller }
  | { kind: 'worktree_removing'; name: string }
  | { kind: 'worktree_removed'; name: string }
  | { kind: 'worktree_taken'; path: string; name: string }
  | { kind: 'worktree_not_there'; path: string }
  | { kind: 'worktree_in_use'; name: string; by: (WorktreeParty & { opened: boolean })[] }
  | { kind: 'worktree_dirty'; name: string; files?: string }
  | {
      kind: 'worktree_failed';
      code?: string;
      action: 'make' | 'bring back' | 'remove';
      name: string;
      problem: string;
      /** The device was asked and did not answer: it may have done it. */
      unanswered?: boolean;
    };

const bringBack = (caller: Caller, name: string) =>
  caller === 'router'
    ? `Use new_worktree "${name}" in open_worker, or create_worktree with that name, to bring it back at the same path.`
    : `Call create_worktree with the name ${name} to bring it back at the same path.`;

export function worktreeRefusalText(reason: WorktreeRefusal): string {
  switch (reason.kind) {
    case 'worktree_unavailable':
      return 'If the project directory is not a git repository, give repo with the absolute path to a git repository on this device.';
    case 'worktree_repo':
      return (
        'Give repo as the absolute path of a git repository, outside any recorded worktree.' +
        (reason.problem ? ' ' + reason.problem : '')
      );
    case 'worktree_repo_place':
      return 'Use repo only with worktree or new_worktree.';
    case 'worktree_name':
      return 'Invalid worktree name. Use at most 32 lowercase letters, digits or hyphens, starting with a letter and ending with a letter or digit. Name it after the work, such as export-page, not after a Task (T5 is another Task in another Coordinator), and not router, user or system.';
    case 'worktree_place':
      return 'Give only one of worktree, new_worktree and cwd.';
    case 'worktree_project_dir':
      return 'That is the project directory itself. Give the path of a worktree of it.';
    case 'worktree_relative':
      return 'Give the absolute path of the worktree in existing.';
    case 'worktree_exists':
      return (
        `There is a worktree ${reason.name} already, made by ${partyName(reason.madeBy)}. ` +
        (reason.caller === 'router'
          ? `To have a Worker work in it, use worktree "${reason.name}" in open_worker.`
          : `To work in it, call use_worktree.`) +
        ' For other work choose another name.'
      );
    case 'worktree_unknown':
      return (
        `No worktree ${reason.name} is recorded. List worktrees to see them. ` +
        (reason.caller === 'router' ? 'For a new one use new_worktree. ' : 'For a new one call create_worktree. ') +
        'One made by hand is taken on with create_worktree first.'
      );
    case 'worktree_recycled':
      return `Worktree ${reason.name} was recycled: its directory is gone. ${bringBack(reason.caller, reason.name)}`;
    case 'worktree_missing':
      return `The directory of worktree ${reason.name} is gone (${reason.path}). ${bringBack(reason.caller, reason.name)}`;
    case 'worktree_removing':
      return `Worktree ${reason.name} is being removed right now. Try again in a moment, or choose another name.`;
    case 'worktree_removed':
      return `Worktree ${reason.name} is removed already.`;
    case 'worktree_taken':
      return `${reason.path} is recorded as worktree ${reason.name}. Use that name.`;
    case 'worktree_not_there':
      return `There is no worktree of this repository at ${reason.path}. Omit existing to make a new one.`;
    case 'worktree_in_use':
      return (
        `Worktree ${reason.name} is still in use: ` +
        reason.by.map((p) => partyName(p) + (p.opened ? ' has its session in it' : ' uses it')).join('; ') +
        '. Nothing was removed. It can go once these Workers are archived.'
      );
    case 'worktree_dirty':
      return (
        `Worktree ${reason.name} has uncommitted changes, so nothing was removed.` +
        (reason.files ? `\n${reason.files}\n` : ' ') +
        'Have a Worker commit or move what is worth keeping. Pass discard_uncommitted only after the user said that these changes may be lost.'
      );
    case 'worktree_failed':
      if (reason.unanswered && reason.action === 'remove')
        return `The device did not say whether it removed worktree ${reason.name}: ${reason.problem}\nCall remove_worktree again with the same name. If it is gone, the removal will be recorded.`;
      return reason.unanswered
        ? `The device did not say whether it could ${reason.action} worktree ${reason.name}: ${reason.problem}\nAsk again with the same name: what it made is then recorded.`
        : `The device could not ${reason.action} worktree ${reason.name}: ${reason.problem}`;
  }
}

/** Added to why a Worker was not opened when its worktree was made for it first. */
export const worktreeStands = (name: string) =>
  `Worktree ${name} was made for it and stays: use worktree "${name}", not new_worktree, when you open the Worker again.`;

/** worktree_recycled: the system removed one, and what is left of it. */
export function worktreeRecycledText(w: WorktreeRemoved & { idleMs: number }): string {
  return `The system recycled worktree ${w.name}: nobody had used it for ${daysText(w.idleMs)}, and everything in it was committed and in ${w.target}. ${branchLeft(w)}${tmpLeft(w.preservedPath)}`;
}

/** worktree_idle: one that nobody uses and that only the Router can decide about. */
export function worktreeIdleText(
  w: WorktreeGit & {
    name: string;
    path: string;
    branch: string;
    idleMs: number;
    madeBy?: WorktreeParty['coordinator'];
  },
): string {
  return [
    `Nobody has used worktree ${w.name} for ${daysText(w.idleMs)}, and the system did not recycle it: ${gitFacts(w).join(', ')}.`,
    ...(w.madeBy ? [`It was made by Coordinator ${coordinatorName(w.madeBy)}, which has ended.`] : []),
    `It is ${w.path}, on branch ${w.branch}. Have its work merged, ask the user what should become of it, or remove it with remove_worktree. You are told once; read_status lists it until then.`,
  ].join('\n');
}

/** worktree_restore_failed: a reopened Coordinator has a Worker whose directory could not be made again. */
export function worktreeRestoreFailedText(w: {
  name: string;
  path: string;
  workers: string[];
  problem: string;
}): string {
  const workers = w.workers.map((name) => `Worker ${name}`).join(', ');
  const sessions = w.workers.length === 1 ? `The session of ${workers} runs` : `The sessions of ${workers} run`;
  return `Worktree ${w.name} was removed while this Coordinator was ended, and it could not be brought back at ${w.path}: ${w.problem}\n${sessions} there and cannot start without it. Clear what is in the way and call create_worktree with the name ${w.name}, or give the work to a new Worker.`;
}

/** Whole days from two on: a worktree lies there for days, not minutes. */
function daysText(ms: number): string {
  const days = Math.floor(ms / 86_400_000);
  return days < 2 ? spanText(ms) : count(days, 'day');
}

export const NO_WORKTREES = 'No worktrees.';
export const UNUSED_WORKTREES = 'Worktrees nobody uses';
