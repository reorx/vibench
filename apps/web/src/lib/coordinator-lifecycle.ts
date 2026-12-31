import type { CoordinatorRouter, CoordinatorRouterSwitchResponse } from './api/types.ts';
import type { WorkerView } from './coordinator-view.ts';
import { dueClock, lines as linesOf, type Reminder } from './coordinator-reminders.ts';
import { routerHeadline, stopWords, type ThreadEntry } from './coordinator-thread.ts';
import { formatClock } from './format.ts';

// A Coordinator's lifecycle on the work page and the home page (kb/docs/coordinator/ui/02-work.md「Router
// 停下了」「End 和 end 之后」, kb/plans/coordinator/first-ui.md): what the Router's stop or wait says, how
// the head, a block left without a reply and the queued words read once it stopped or ended, the
// rename rule and the End confirmation. The home page's 「等你处理」 and the bar above the input say
// the same thing, so both read it here.

/** Where a Coordinator is in its life: from the read model's `meta`. */
export interface CoordinatorLife {
  state: string;
  endedAt: string | null;
}

/**
 * The Router as these rules need it. The overview's has `autoRetries` and `interrupting`; a home page summary's
 * has only the state and the reason, so what is missing is taken as none.
 */
type RouterState = Pick<CoordinatorRouter, 'state' | 'reason'> & { autoRetries?: number; interrupting?: boolean };

export interface RouterNotice {
  /** error: the user has to act (the Router gave up, or waits for usage the program does not wait for). */
  tone: 'error' | 'plain';
  title: string;
  detail: string;
  /** The button asking for another try now (POST …/router/retry), or null when there is none. */
  retry: '重试' | '现在重试' | null;
  /** A second button: another try on a new Router session (POST …/router/switch-session). */
  switchRetry: boolean;
}

/** The most automatic retries of a block (packages/coordinator, 10a). */
const AUTO_RETRIES = 2;

/** 12月5日 09:30: a time past the next 24 hours. */
function dayAndClock(iso: string): string {
  const date = new Date(iso);
  return `${date.getMonth() + 1}月${date.getDate()}日 ${formatClock(iso)}`;
}

/** Waiting for usage the program will not wait for by itself: why, and what to click. */
function manualUsage(reason: NonNullable<RouterState['reason']>): string {
  const at = reason.resetsAt ?? reason.until ?? null;
  if (reason.manualReason === 'beyond_horizon' && at)
    return `额度要到 ${dayAndClock(at)} 才恢复，超过 24 小时，程序不自动等。恢复之后点重试。`;
  if (reason.manualReason === 'rearm_cap')
    return `已经连着 4 次撞到额度，程序不再自动重试。${at ? `${formatClock(at)} 恢复。` : ''}确认额度够用之后点重试。`;
  return '读不出额度什么时候恢复。恢复之后点重试。';
}

/** The bar above the input while the Router stopped or waits; null while it is idle or working. */
export function routerNotice(router: RouterState): RouterNotice | null {
  const reason = router.reason;
  const plain = { tone: 'plain' as const, switchRetry: false };
  if (router.state === 'stopped') {
    if (reason?.final)
      return {
        tone: 'error',
        title: 'Coordinator 停下了，要你处理',
        detail: `${stopWords(reason)}。程序不再自动重试。`,
        retry: '重试',
        switchRetry: true,
      };
    if (reason?.code === 'uncertain')
      return {
        ...plain,
        title: 'Coordinator 没有回音',
        // After the grace the clock retries while retries are left, else gives up to the user (router-clock.ts).
        detail:
          (router.autoRetries ?? 0) < AUTO_RETRIES
            ? '不确定这批话送到没有。先等一分钟看它的回复，没等到就自动重试。'
            : `不确定这批话送到没有。先等一分钟看它的回复；自动重试的 ${AUTO_RETRIES} 次已经用完，没等到就停下来交给你。`,
        retry: '现在重试',
      };
    const n = (router.autoRetries ?? 0) + 1;
    return {
      ...plain,
      title: 'Coordinator 出错了，马上自动重试',
      detail: `${stopWords(reason)}。第 ${n} 次，最多 ${AUTO_RETRIES} 次。`,
      retry: '现在重试',
    };
  }
  if (router.state !== 'waiting') return null;
  if (reason?.code === 'usage_limit') {
    if (reason.manual)
      return {
        tone: 'error',
        title: 'Coordinator 在等额度，要你处理',
        detail: manualUsage(reason),
        retry: '重试',
        switchRetry: false,
      };
    const at = reason.until ?? reason.resetsAt;
    const detail = at ? `${formatClock(at)} 恢复后接着做` : '额度恢复后接着做';
    return { ...plain, title: 'Coordinator 在等额度', detail, retry: '重试' };
  }
  // Stopped by the user meanwhile, it does not go on once it can.
  const then = router.interrupting ? '停下' : '接着做';
  if (reason?.code === 'device_offline')
    return { ...plain, title: 'Coordinator 在等设备', detail: `设备上线后${then}`, retry: null };
  if (reason?.code === 'claude_halted')
    return { ...plain, title: 'Claude 暂停中', detail: `解除暂停后${then}`, retry: null };
  return { ...plain, title: 'Coordinator 在等', detail: '好了之后接着做', retry: null };
}

/** The Router's state in the head of the middle column; when the Coordinator ended in its place, when. */
export function workHeadline(
  life: CoordinatorLife,
  router: RouterState,
  queued: number,
): { text: string; tone: 'plain' | 'error' } | null {
  if (life.state === 'ended')
    return { text: life.endedAt ? `已 end · ${formatClock(life.endedAt)}` : '已 end', tone: 'plain' };
  if (router.interrupting) return { text: '正在停下', tone: 'plain' };
  const retries = router.autoRetries ?? 0;
  if (router.state === 'processing' && retries > 0)
    return { text: `处理中 · 自动重试第 ${retries} 次${queued > 0 ? ` · 还排着 ${queued} 条` : ''}`, tone: 'plain' };
  // Red only when the bar above the input is red: the program gave up, or waits for you.
  const needsYou = routerNotice(router)?.tone === 'error';
  if (router.state === 'stopped') {
    if (needsYou) return { text: '停下了', tone: 'error' };
    // Not known whether it arrived: it waits for the reply first, whatever comes after the grace.
    return { text: router.reason?.code === 'uncertain' ? '没有回音' : '正在重试', tone: 'plain' };
  }
  if (needsYou) return { text: '在等额度，要你处理', tone: 'error' };
  return routerHeadline(router.state, queued);
}

/** The state icon (`si-*`) that stands for the headline where its words do not fit. */
export function headlineIcon(
  life: CoordinatorLife,
  router: Pick<RouterState, 'state'>,
  headline: { tone: 'plain' | 'error' },
): 'ended' | 'error' | 'working' | 'waiting_system' {
  if (life.state === 'ended') return 'ended';
  if (headline.tone === 'error') return 'error';
  return router.state === 'processing' ? 'working' : 'waiting_system';
}

/**
 * What the queued words wait for: the Router's turn, the Router coming back, a Reopen, the user to speak after
 * they stopped it (`minutes`: holdMinutes).
 */
export function queuedCaption(
  life: CoordinatorLife,
  router: RouterState,
  counted: string,
  minutes: number | null = null,
): string {
  if (life.state === 'ended') return '排着：end 时还没送给 Coordinator，Reopen 之后接着送';
  if (router.interrupting) return '排着，停下后一起送给 Coordinator';
  if (router.state === 'stopped' || router.state === 'waiting') return '排着，Coordinator 恢复后一起送给它';
  if (router.state === 'processing') return '排着，这一轮做完一起送给 Coordinator';
  if (minutes !== null) return `排着，等你说话后一起送给 Coordinator，最多等 ${minutes} 分钟`;
  return `排着 ${counted}`;
}

/** How long a stopped Router waits for the user (packages/coordinator interruptHoldMs). */
const HOLD_MINUTES = 5;

/**
 * How many minutes at most what is queued still waits for the user to speak, after they stopped the Router; null
 * when it does not: not stopped, the wait over, or words of theirs among it, whose files are still on their way.
 */
export function holdMinutes(
  router: { holdUntil: string | null },
  queued: readonly ThreadEntry[],
  now: number,
): number | null {
  if (router.holdUntil === null) return null;
  if (queued.some((entry) => entry.kind === 'user.message' || entry.kind === 'user.answer')) return null;
  const left = Math.ceil((Date.parse(router.holdUntil) - now) / 60_000);
  return left > 0 ? Math.min(left, HOLD_MINUTES) : null;
}

/**
 * The last line of a block still processing, when the Router is not working on it: stopped by an End,
 * stopped by an error, waiting. Null while it works: the page shows 「处理中」.
 */
export function blockHalt(
  life: CoordinatorLife,
  router: RouterState,
): { text: string; tone: 'plain' | 'error' } | null {
  if (life.state === 'ended') return { text: 'end 时停下了，这一轮没有回复', tone: 'plain' };
  if (router.interrupting) return null;
  const notice = routerNotice(router);
  if (!notice) return null;
  // 最后: the block's outcome, drawn above the records of what led to it (the retries, then the stop).
  if (router.state === 'stopped' && notice.tone === 'error')
    return { text: `最后停下了。${notice.detail}`, tone: 'error' };
  return { text: `${notice.title}，${notice.detail}`, tone: notice.tone };
}

/** Whether the Coordinator (its Router) can read the project (`routerMode`): the two choices, the default first. */
export const ROUTER_MODES = [
  { value: 'isolated', label: '不读项目', detail: '它只负责安排，要看项目里的东西都交给 Worker。' },
  {
    value: 'in-project',
    label: '可以读项目',
    detail: '它可以自己读文件、运行命令来核对，不改代码。每一轮会慢一些，也多用一些额度。',
  },
] as const;

/** The answer of POST …/router/switch-session as the page reads it. */
export type RouterSwitchAnswer = Pick<CoordinatorRouterSwitchResponse, 'switched'> & {
  router: Pick<CoordinatorRouterSwitchResponse['router'], 'switchRequested' | 'reason' | 'session'>;
};

const SWITCHED_WORDS = {
  now: '已换到新会话，正在接着处理。',
  // The request stands until that batch goes: the menu's line about the session says so (TitleMenu.tsx).
  next: null,
  none: '还没开始，第一句话本来就是新会话。',
} as const;

/**
 * What asking for a new Router session did. `now` only says the try was made at once: when the new session
 * could not be opened (start_failed), the answer still has the request (`router.switchRequested`), kept for
 * the next session that opens (kb/docs/server-api.md, packages/coordinator delivery.ts startAttempt). held:
 * the switch did not happen.
 */
export function switchedWords(answer: RouterSwitchAnswer, model = false): { text: string | null; held: boolean } {
  if (answer.switched === 'now' && answer.router.switchRequested)
    return {
      text: `没换成：新会话没有开出来（${stopWords(answer.router.reason)}）。换会话的要求还留着，下一次开出新会话时换过去。`,
      held: true,
    };
  if (model && answer.switched === 'none') return { text: '第一句话开会话时用它。', held: false };
  return { text: SWITCHED_WORDS[answer.switched], held: false };
}

/** A switch that did not happen: its words, and the Router session it was asked on (null: none yet). */
export interface HeldSwitch {
  text: string;
  session: number | null;
}

/** What to keep of an answer to asking for a new Router session: only a switch that did not happen. */
export function heldSwitch(answer: RouterSwitchAnswer): HeldSwitch | null {
  const said = switchedWords(answer);
  return said.held && said.text ? { text: said.text, session: answer.router.session?.n ?? null } : null;
}

/**
 * The words of a switch that did not happen, while they still hold: the request is there and no session
 * opened since. A session that opens answers the request, and its number only grows, so a request made
 * later (from another tab or device, KI-159) never brings them back. While the page's copy of the Router
 * has not caught up with the answer (the request not there yet), they wait.
 */
export function heldSwitchWords(
  held: HeldSwitch | null,
  router: { switchRequested: boolean; session: { n: number } | null },
): string | null {
  if (held === null || !router.switchRequested) return null;
  return (router.session?.n ?? null) === held.session ? held.text : null;
}

/**
 * Why a name cannot be saved, or null when it can. The rule of PATCH /api/coordinators/:id: without its
 * blanks at either end, not empty, one line, at most 80 code points. The page sends what was typed.
 */
export function checkTitle(text: string): string | null {
  const title = text.trim();
  if (title === '') return '名字不能是空的';
  if (/[\r\n\u0085\u2028\u2029]/u.test(title)) return '名字只能写一行';
  if ([...title].length > 80) return '名字最多 80 个字';
  return null;
}

/** How much of a reminder's words the End confirmation quotes. */
const QUOTED = 40;

const AFTER_END = {
  end: 'end 之后只能看，不能说话。Reopen 能接着做，session 按需回来。',
  结束: '结束之后只能看，不能说话。重新打开能接着做。',
} as const;

export interface EndConfirmOptions {
  /** Not due yet, the soonest first. */
  reminders?: readonly Reminder[];
  now?: Date;
  /** What the place that asks calls it: the title menu says End, the lists 结束. */
  words?: keyof typeof AFTER_END;
}

/** The reminders an End keeps from going off: the soonest by the first line of its words, the others counted. */
function silenced(reminders: readonly Reminder[], now: Date): string[] {
  const [first] = reminders;
  if (!first) return [];
  const words = [...(linesOf(first.text)[0]?.trim() ?? '')];
  const quoted = words.length > QUOTED ? words.slice(0, QUOTED).join('') + '…' : words.join('');
  const others = reminders.length > 1 ? `另外还有 ${reminders.length - 1} 个。` : '';
  return [`定在 ${dueClock(first.dueAt, now)} 的提醒不会响：「${quoted}」。${others}`];
}

/**
 * The End confirmation: who gets stopped, that the Router's turn and the queue stop too, and which reminder
 * stays silent; the last line says what an ended one can still do. `interrupts`: End would cut something
 * short. The lists ask only then; the title menu always asks.
 */
export function endConfirm(
  workers: readonly Pick<WorkerView, 'name' | 'status' | 'state'>[],
  routerBusy: boolean,
  { reminders = [], now = new Date(), words = 'end' }: EndConfirmOptions = {},
): { working: string[]; lines: string[]; interrupts: boolean } {
  const working = workers
    .filter((worker) => worker.status !== 'archived' && worker.state?.state === 'working')
    .map((worker) => worker.name);
  const lines: string[] = [];
  if (working.length > 0)
    lines.push(
      `还有 ${working.length} 个 Worker 在工作，会被停下：${working.join('、')}。${routerBusy ? 'Coordinator 这一轮和排着的话也停在这里。' : ''}`,
    );
  else if (routerBusy) lines.push('Coordinator 这一轮和排着的话停在这里。');
  lines.push(...silenced(reminders, now));
  return { working, lines: [...lines, AFTER_END[words]], interrupts: lines.length > 0 };
}
