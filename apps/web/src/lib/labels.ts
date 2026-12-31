import type {
  VerificationVerdict,
  BackgroundStoppedItem,
  PendingInput,
  Session,
  SessionInterruptedItem,
  UserMessageItem,
} from './api/types.ts';
import { isPaused } from './session-state.ts';

// Chinese names of the server's values. Values without a name are shown as they are.
// kb/docs/glossary.md lists these names: a change here goes there in the same commit.

const ISSUE_STATUS: Record<string, string> = {
  draft: '草稿',
  waiting: '排队中',
  // Not 进行中, which reads like the In Progress category. An issue stays running after its turn
  // ends; whether the agent works now is the lamp's to say (issueStatusDescription).
  running: '运行中',
  needs_attention: '待介入',
  pending_acceptance: '待验收',
  pending_merge: '待合并',
  done: '已完成',
  cancelled: '已取消',
  error: '出错',
  usage_limited: '等待额度',
};

const SESSION_STATUS: Record<string, string> = {
  starting: '启动中',
  running: '运行中',
  interrupted: '已中断',
  ended: '已结束',
  failed: '已失败',
};

export const issueStatusDescription: Record<string, string> = {
  draft: '还没有启动。',
  waiting: '在等主分支：前面的 Issue 结束、验证通过或释放后自动开始。',
  running: '已启动。Agent 是在工作、在等你还是已经停下，看指示灯和旁边的文字。',
  needs_attention: '有提问或 plan 等你处理，或会话被你打断后在等指示。（尚未启用）',
  pending_acceptance:
    'Agent 已对照需求和 plan 做过验证，结论等你确认：点确认通过结束 Issue（worktree Issue 有待合并的工作时先进入 To Merge 等待合并），或者接着发消息让 Agent 再做。',
  pending_merge:
    '这个 worktree Issue 已经进入 To Merge，工作还没合进目标分支。点 Merge 开一条会话合并，合并成功后自动完成；合并没成时等你处理。',
  done: '已完成。会话进程已结束，会话记录照常可以读；可以重新打开。',
  cancelled: '你取消了这个 Issue。会话进程已结束，会话记录照常可以读；可以重新打开。',
  error: '会话异常，错误已展示。',
  usage_limited:
    'Claude 的额度用完了，在等额度重置。重置在 24 小时以内时，到点后约一分钟 Vibench 让 Agent 接着做；其余情况点继续。',
};

const END_REASON: Record<string, string> = {
  exited: '进程已退出',
  stopped: '进程已停止',
  failed: '进程异常结束',
  shutdown: 'Dispatcher 退出时结束了进程',
};

/** The agent by its name: Claude Code when none is known (sessions from before the agent selection). */
export const agentLabel = (agent: string | undefined) =>
  agent ? (Object.hasOwn(AGENT_LABELS, agent) ? AGENT_LABELS[agent]! : agent) : 'Claude Code';
const AGENT_LABELS: Record<string, string> = { claude: 'Claude Code', codex: 'Codex', agy: 'Antigravity', pi: 'Pi' };

/**
 * A model in words alone, no maker's mark beside it. Pi runs the models of other makers, whose names are those the
 * other agents use, so its own name goes in front (Pi · Claude Opus 5.6); any other model's name is enough.
 */
export const modelInWords = (agent: string, model: string) =>
  agent === 'pi' ? `${agentLabel(agent)} · ${model}` : model;

export function issueStatusLabel(status: string): string {
  return ISSUE_STATUS[status] ?? status;
}

export function sessionStatusLabel(status: string): string {
  return SESSION_STATUS[status] ?? status;
}

/** What the desk says of the process beside its lamp: 进程运行中, 进程已中断…; 暂停连接 when paused. */
export function processLabel(session: Session): string {
  return isPaused(session) ? '暂停连接' : `进程${sessionStatusLabel(session.status)}`;
}

/**
 * A message the server sent to claude, as its line of the register says it, by `origin` and how its
 * delivery went (a delivery not known is said as sent; the line adds that it is not known).
 */
const SERVER_MESSAGE: Record<string, { sent: string; sending: string; failed: string }> = {
  auto_resume: {
    sent: '会话中断后已自动恢复，已让 Agent 继续',
    sending: '会话中断后自动恢复，正在让 Agent 继续…',
    failed: '会话中断后没能让 Agent 继续',
  },
  question_answer: {
    sent: '回答已发给 Agent',
    sending: '正在把回答发给 Agent…',
    failed: '回答没有送到 Agent，提问还在等你',
  },
  plan_review: {
    sent: '批注已发给 Agent',
    sending: '正在把批注发给 Agent…',
    failed: '批注没有送到 Agent，plan 还在等你',
  },
  usage_limit_auto: {
    sent: '额度已重置，已让 Agent 继续',
    sending: '额度已重置，正在让 Agent 继续…',
    failed: '额度重置后没能让 Agent 继续',
  },
  usage_limit_manual: {
    sent: '你点了继续，已让 Agent 继续',
    sending: '你点了继续，正在让 Agent 继续…',
    failed: '你点了继续，没能让 Agent 继续',
  },
  merge: {
    sent: '按合并提示词生成的消息已发给 Agent',
    sending: '正在把按合并提示词生成的消息发给 Agent…',
    failed: '按合并提示词生成的消息没有送到 Agent',
  },
  rebase: {
    sent: '按 rebase 提示词生成的消息已发给 Agent',
    sending: '正在把按 rebase 提示词生成的消息发给 Agent…',
    failed: '按 rebase 提示词生成的消息没有送到 Agent',
  },
  verification: {
    sent: '按验证提示词生成的消息已发给 Agent',
    sending: '正在把按验证提示词生成的消息发给 Agent…',
    failed: '按验证提示词生成的消息没有送到 Agent',
  },
  review: {
    sent: '按 Code Review 提示词生成的消息已发给 Agent',
    sending: '正在把按 Code Review 提示词生成的消息发给 Agent…',
    failed: '按 Code Review 提示词生成的消息没有送到 Agent',
  },
  planning: {
    sent: '按规划提示词生成的消息已发给 Agent',
    sending: '正在把按规划提示词生成的消息发给 Agent…',
    failed: '按规划提示词生成的消息没有送到 Agent',
  },
  design: {
    sent: '按设计提示词生成的消息已发给 Agent',
    sending: '正在把按设计提示词生成的消息发给 Agent…',
    failed: '按设计提示词生成的消息没有送到 Agent',
  },
  background_timeout: {
    sent: '后台任务超时被停止，已让 Agent 收尾',
    sending: '后台任务超时被停止，正在让 Agent 收尾…',
    failed: '后台任务超时被停止，没能让 Agent 收尾',
  },
  execute: {
    sent: '按执行提示词生成的消息已发给 Agent',
    sending: '正在把按执行提示词生成的消息发给 Agent…',
    failed: '按执行提示词生成的消息没有送到 Agent',
  },
  // A Coordinator's inputs to a session: what each is, whichever way its delivery went.
  coordinator_brief: coordinatorInput('换会话后的第一条输入：简报加当时要送的话'),
  coordinator_first_input: coordinatorInput('开这个 Worker 时的第一条输入'),
  coordinator_worker: coordinatorInput('另一个 Worker 发来的话'),
  coordinator_router: coordinatorInput('Coordinator 发来的话'),
  coordinator_batch: coordinatorInput('发给 Coordinator 的一批话'),
  coordinator_handback: coordinatorInput('交回时程序发的'),
  coordinator_wait_check: coordinatorInput('系统让它检查后台任务'),
  coordinator_questions: coordinatorInput('交给它判断的 Question'),
  coordinator_btw: coordinatorInput('你顺便问的问题'),
};

function coordinatorInput(what: string): { sent: string; sending: string; failed: string } {
  return { sent: what, sending: `正在送：${what}…`, failed: `没有送到：${what}` };
}

export function serverMessageLine(origin: string, delivery: UserMessageItem['delivery']): string {
  const words = Object.hasOwn(SERVER_MESSAGE, origin) ? SERVER_MESSAGE[origin] : undefined;
  if (!words) return `Server 代发了一条消息（${origin}）`;
  return delivery === 'failed' ? words.failed : delivery === 'pending' ? words.sending : words.sent;
}

/**
 * An input the server took that is not on the timeline yet (Session.pendingInputs): whose it is (the
 * user's, or which message the server sends on the user's behalf) and how it stands. Waiting: it goes
 * once the device takes it; failed: it never got there.
 */
export function pendingInputLabel(input: PendingInput): { who: string; state: string } {
  const failed = input.state === 'failed';
  return {
    who: input.origin === null ? '你' : serverMessageLine(input.origin, failed ? 'failed' : 'pending'),
    state: failed ? '未送达' : '等待设备接收',
  };
}

/**
 * The server stopped background tasks of the session (`background_stopped`): a sub agent that has
 * ended left them (orphan), or they still ran `minutes` after the turn ended (timeout). The tasks as
 * the server named them (a command's first line), one after another.
 */
export function backgroundStoppedLine(item: Pick<BackgroundStoppedItem, 'reason' | 'minutes' | 'tasks'>): string {
  const what =
    item.reason === 'orphan'
      ? '停掉了已结束的子 agent 留下的后台任务'
      : item.reason === 'timeout'
        ? item.minutes !== undefined
          ? `后台任务在回合结束后等了 ${item.minutes} 分钟，已停止`
          : '后台任务在回合结束后等得太久，已停止'
        : 'Server 停掉了后台任务';
  return item.tasks.length > 0 ? `${what}：${item.tasks.map((task) => task.description).join('；')}` : what;
}

/** How long the tasks may run on in the notice (joined): the stop's line on the timeline has them whole. */
const STOP_NOTICE_TASKS = 300;

/**
 * The notice over 待你处理 while the server's stop of the session's background tasks stands
 * (Session.backgroundStop): after how many minutes (the time limit, when the stop is older than the
 * minutes kept), which tasks, and that what the agent handed in may be touched by it.
 */
export function backgroundStopNotice(stop: NonNullable<Session['backgroundStop']>): string {
  const after = stop.minutes !== null ? `过了 ${stop.minutes} 分钟` : '过了时限';
  const joined = stop.tasks.map((task) => task.description).join('；');
  const tasks =
    [...joined].length > STOP_NOTICE_TASKS ? `${[...joined].slice(0, STOP_NOTICE_TASKS - 1).join('')}…` : joined;
  return `这条会话的回合结束后，后台任务${after}还没结束，Server 停掉了它们${tasks ? `：${tasks}` : ''}。Agent 交回的结论可能受影响，请留意它的说明。`;
}

type Released = Pick<SessionInterruptedItem, 'pausedBy' | 'idleMinutes'>;

/**
 * Why the process of a paused session (session_interrupted, reason paused) is gone, when the server
 * released it: after the idle time limit (kb/docs/server-api.md「空闲释放」), or because the user did.
 * Undefined for a pause the dispatcher's restart left.
 */
function releasedCause(item: Released): string | undefined {
  if (item.pausedBy === 'idle')
    return `空闲超过${item.idleMinutes !== undefined ? ` ${idleSpan(item.idleMinutes)}` : '时限'}，进程已释放`;
  if (item.pausedBy === 'manual') return '你释放了进程';
  return undefined;
}

/** The idle time limit as the pause says it: whole hours in hours, the rest in minutes. */
function idleSpan(minutes: number): string {
  return minutes % 60 === 0 ? `${minutes / 60} 小时` : `${minutes} 分钟`;
}

/** The timeline's line for a paused session. */
export function pausedLine(item: Released): string {
  return `会话暂停连接：${releasedCause(item) ?? 'Dispatcher 重启时会话在等你，进程没有保留'}。你回复时会自动恢复。`;
}

/** The history's gist for a paused session (the session_interrupted activity with paused). */
export function pausedGist(item: Released): string {
  return `${releasedCause(item) ?? 'Dispatcher 重启时会话在等你，不占用进程'}；你回复时自动恢复`;
}

/** The message box's placeholder when the message goes along with resuming a paused session. */
export const PAUSED_MESSAGE_PLACEHOLDER = '发消息给 Agent，原样发送；会先恢复连接';

/** The message box's placeholder when the process is gone: the message brings the session back (决定 24). */
export const RESUME_MESSAGE_PLACEHOLDER = '发消息给 Agent，会话就接着做';

export function endReasonLabel(reason: string): string {
  return END_REASON[reason] ?? `进程已结束（${reason}）`;
}

/**
 * A verification's verdict (M3「验收记录」). label: how its tag is read aloud and a row of the session
 * list says it; short: on the tag and in the activity. none: a verification session that has not
 * submitted yet; unknown: a verdict the web does not know. The tag's colours are
 * features/submissions/verdict.tsx's.
 */
export const VERDICT_NAMES: Record<VerificationVerdict | 'none' | 'unknown', { label: string; short: string }> = {
  pass: { label: '验证通过', short: '通过' },
  fail: { label: '验证没通过', short: '不通过' },
  needs_user: { label: '待你确认', short: '待你确认' },
  none: { label: '还没有验证结论', short: '还没有结论' },
  unknown: { label: '验证结论不认识', short: '不认识的结论' },
};

/** A submitted verdict by its short name: 通过, 不通过, 待你确认; one the web does not know, as it came. */
export function verdictLabel(verdict: string): string {
  return verdict === 'pass' || verdict === 'fail' || verdict === 'needs_user' ? VERDICT_NAMES[verdict].short : verdict;
}

/**
 * Why a start the server turned down before any session began did not happen, for the codes that
 * have words of their own (worktree PRD「启动时创建 worktree」: 原因说明). The raw text is shown beside it;
 * any other code has only its raw text. These name no device: where the device is known, a refused
 * start says more for the device's own errors (lib/device-error.ts startFault).
 */
const START_ERROR_REASON: Record<string, string> = {
  worktree_no_target: '项目目录不在任何分支上（detached HEAD），无法确定目标分支',
  worktree_branch_exists: '任务分支已经存在，可能在终端里建过同名分支',
  worktree_path_exists: 'worktree 的目录已被占用',
  issue_device_locked: 'Issue 只能在项目主设备上执行，旧的子设备会话仅供查看',
  worktree_missing: 'worktree 的目录不在了',
  privacy_pending: 'macOS 在等你允许 vibench 访问受保护的位置',
  privacy_denied: 'vibench 没有访问受保护位置的权限',
  internal_error: '设备上出了意外错误',
  agent_timeout: 'Agent 没有按时答复',
  command_timeout: '设备没有按时答复',
  agent_check_unanswered: '检查设备上的 Agent 时没有得到答复',
  claude_api_key_missing: 'Claude API 缺少可用的 API Key',
  claude_api_transport_unprotected: '设备的连接未达到 Claude API 的保护要求',
  path_not_found: '项目目录或附件在设备上不存在',
};

export function startErrorReason(code: string): string | undefined {
  return Object.hasOwn(START_ERROR_REASON, code) ? START_ERROR_REASON[code] : undefined;
}
