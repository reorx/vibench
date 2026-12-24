import { describe, expect, it } from 'vitest';
import type { CoordinatorRouter } from '../src/lib/api/types.ts';
import {
  blockHalt,
  checkTitle,
  endConfirm,
  queuedCaption,
  ROUTER_MODES,
  heldSwitch,
  heldSwitchWords,
  routerNotice,
  switchedWords,
  type RouterSwitchAnswer,
  headlineIcon,
  holdMinutes,
  workHeadline,
} from '../src/lib/coordinator-lifecycle.ts';
import { idle, userSays, worker, workerReply, working } from '../src/storybook/coordinator/build.ts';

const at = (hour: number, minute = 0) => new Date(2026, 11, 3, hour, minute).toISOString();
const router = (state: string, reason: CoordinatorRouter['reason'] = null): CoordinatorRouter => ({
  state,
  reason,
  since: at(15, 38),
  session: { n: 2, id: 'as_r' },
});

describe('routerNotice：Router 停下了或在等时，输入框上面那一条', () => {
  it('用完了自动重试（final）：红色，写原因、不再自动重试，能重试或换一条会话再试', () => {
    const final = (code: string, error?: string) => router('stopped', { code, entry: 9, final: true, ...(error && { error }) });
    expect(routerNotice(final('turn_error', 'overloaded_error（529）'))).toEqual({
      tone: 'error',
      title: 'Coordinator 停下了，要你处理',
      detail: '这一批没有得到回复：overloaded_error（529）。程序不再自动重试。',
      retry: '重试',
      switchRetry: true,
    });
    expect(routerNotice(final('session_lost'))?.detail).toBe('Coordinator 的进程没了。程序不再自动重试。');
    expect(routerNotice(final('turn_timeout'))?.detail).toBe('这一轮太久没有结束。程序不再自动重试。');
    expect(routerNotice(final('something_new'))?.detail).toBe('出错了。程序不再自动重试。');
  });

  it('等额度：没到点也能手动重试；要人处理时说清楚', () => {
    const until = at(17, 5);
    expect(routerNotice(router('waiting', { code: 'usage_limit', entry: 9, until, manual: false }))).toMatchObject({
      tone: 'plain',
      title: 'Coordinator 在等额度',
      detail: '17:05 恢复后接着做',
      retry: '重试',
      switchRetry: false,
    });
  });

  it('等设备、Claude 暂停：只说明，不给重试', () => {
    expect(routerNotice(router('waiting', { code: 'device_offline', entry: 9 }))).toMatchObject({
      title: 'Coordinator 在等设备',
      detail: '设备上线后接着做',
      retry: null,
    });
    expect(routerNotice(router('waiting', { code: 'claude_halted', entry: 9 }))).toMatchObject({
      title: 'Claude 暂停中',
      retry: null,
    });
  });

  it('空闲和处理中没有这一条', () => {
    expect(routerNotice(router('idle'))).toBeNull();
    expect(routerNotice(router('processing'))).toBeNull();
  });
});

describe('workHeadline：中间栏头部 Router 的状态', () => {
  it('已 end 时写 end 的时间，别的照 Router 的状态', () => {
    expect(workHeadline({ state: 'ended', endedAt: at(15, 40) }, router('stopped', { code: 'end', entry: 9 }), 2)).toEqual({
      text: '已 end · 15:40',
      tone: 'plain',
    });
    expect(workHeadline({ state: 'open', endedAt: null }, router('processing'), 2)).toEqual({
      text: '处理中 · 还排着 2 条',
      tone: 'plain',
    });
    expect(workHeadline({ state: 'open', endedAt: null }, router('stopped', { entry: 9, code: 'turn_error', final: true }), 0)).toEqual({
      text: '停下了',
      tone: 'error',
    });
    expect(workHeadline({ state: 'open', endedAt: null }, router('idle'), 0)).toBeNull();
  });

  it('停下了但程序还会自己重试：和输入框上面那一条一样不标红，写正在重试；要人管的才标红', () => {
    const open = { state: 'open', endedAt: null };
    for (const reason of [null, { entry: 9, code: 'turn_error' }, { entry: 9, code: 'session_lost' }])
      expect(workHeadline(open, router('stopped', reason), 0)).toEqual({ text: '正在重试', tone: 'plain' });
    expect(workHeadline(open, router('stopped', { entry: 9, code: 'end', final: true }), 1)).toEqual({ text: '停下了', tone: 'error' });
    expect(workHeadline(open, router('waiting', { entry: 9, code: 'usage_limit', manual: true, manualReason: 'reset_unknown' }), 0)).toEqual({
      text: '在等额度，要你处理',
      tone: 'error',
    });
    expect(workHeadline(open, router('waiting', { entry: 9, code: 'usage_limit', until: at(16, 0) }), 0)).toEqual({ text: '在等', tone: 'plain' });
  });

  it('没有回音：在等它的回复，不写正在重试；自动重试用完了也一样（宽限期过了才交给你）', () => {
    const open = { state: 'open', endedAt: null };
    for (const autoRetries of [0, 1, 2])
      expect(workHeadline(open, { ...router('stopped', { entry: 9, code: 'uncertain' }), autoRetries }, 0)).toEqual({
        text: '没有回音',
        tone: 'plain',
      });
  });

  it('头部标红和输入框上面那一条标红是同一个判断', () => {
    const open = { state: 'open', endedAt: null };
    const cases = [
      router('stopped', null),
      router('stopped', { entry: 9, code: 'turn_error', final: true }),
      router('stopped', { entry: 9, code: 'uncertain' }),
      { ...router('stopped', { entry: 9, code: 'uncertain' }), autoRetries: 2 },
      router('waiting', { entry: 9, code: 'usage_limit', manual: true }),
      router('waiting', { entry: 9, code: 'usage_limit' }),
      router('waiting', { entry: 9, code: 'device_offline' }),
    ];
    for (const r of cases) expect(workHeadline(open, r, 0)?.tone).toBe(routerNotice(r)?.tone);
  });

  it('放不下字时的图标：结束、要你管、在处理，其余都是在等', () => {
    const icon = (life: string, r: ReturnType<typeof router>) => {
      const state = { state: life, endedAt: null };
      return headlineIcon(state, r, workHeadline(state, r, 0)!);
    };
    expect(icon('ended', router('stopped', { entry: 9, code: 'end' }))).toBe('ended');
    expect(icon('open', router('stopped', { entry: 9, code: 'turn_error', final: true }))).toBe('error');
    expect(icon('open', router('processing'))).toBe('working');
    expect(icon('open', router('waiting', { entry: 9, code: 'usage_limit', until: at(16, 0) }))).toBe('waiting_system');
    expect(icon('open', router('stopped', { entry: 9, code: 'uncertain' }))).toBe('waiting_system');
  });

  it('处理中、在自动重试：写第几次', () => {
    const open = { state: 'open', endedAt: null };
    expect(workHeadline(open, { ...router('processing'), autoRetries: 1 }, 0)).toEqual({
      text: '处理中 · 自动重试第 1 次',
      tone: 'plain',
    });
    expect(workHeadline(open, { ...router('processing'), autoRetries: 2 }, 3)).toEqual({
      text: '处理中 · 自动重试第 2 次 · 还排着 3 条',
      tone: 'plain',
    });
    expect(workHeadline(open, { ...router('processing'), autoRetries: 0 }, 0)?.text).toBe('处理中');
  });
});

describe('用户打断了 Coordinator 这一轮', () => {
  const open = { state: 'open', endedAt: null };
  const stopping = (state: string, code?: string) => ({
    ...router(state, code ? { code, entry: 9 } : null),
    interrupting: true,
  });

  it('还没停下：头部、排着的一组都这样写，那一块照旧算在处理', () => {
    expect(workHeadline(open, stopping('processing'), 2)).toEqual({ text: '正在停下', tone: 'plain' });
    expect(queuedCaption(open, stopping('processing'), '1 条用户消息')).toBe('排着，停下后一起送给 Coordinator');
    expect(blockHalt(open, stopping('processing'))).toBeNull();
  });

  it('等设备时：设备上线后停下，不是接着做', () => {
    expect(routerNotice(stopping('waiting', 'device_offline'))).toMatchObject({
      title: 'Coordinator 在等设备',
      detail: '设备上线后停下',
    });
    expect(routerNotice(stopping('waiting', 'claude_halted'))?.detail).toBe('解除暂停后停下');
    expect(blockHalt(open, stopping('waiting', 'device_offline'))).toBeNull();
    expect(workHeadline(open, stopping('waiting', 'device_offline'), 0)?.text).toBe('正在停下');
  });

  it('停下后等用户说话：写最多等多久，说过话或到点就不写', () => {
    const idle = router('idle');
    expect(queuedCaption(open, idle, '1 条 Worker 消息', 3)).toBe('排着，等你说话后一起送给 Coordinator，最多等 3 分钟');
    expect(queuedCaption(open, idle, '1 条 Worker 消息', null)).toBe('排着 1 条 Worker 消息');
    const until = Date.parse(at(15, 45));
    const minutes = (now: number, waits: Parameters<typeof holdMinutes>[1] = []) =>
      holdMinutes({ holdUntil: at(15, 45) }, waits, now);
    expect(minutes(until - 300_000)).toBe(5);
    // The page's clock moves every half minute: what it shows never passes the whole wait.
    expect(minutes(until - 320_000)).toBe(5);
    expect(minutes(until - 240_000)).toBe(4);
    expect(minutes(until - 61_000)).toBe(2);
    expect(minutes(until - 1_000)).toBe(1);
    expect(minutes(until)).toBeNull();
    expect(holdMinutes({ holdUntil: null }, [], until)).toBeNull();
    expect(minutes(until - 60_000, [userSays(4, at(15, 41), '在等附件')])).toBeNull();
    expect(minutes(until - 60_000, [workerReply(5, at(15, 41), 'search-index', '好了')])).toBe(1);
  });
});

describe('queuedCaption 和 blockHalt：排着的话和没有回复的那一块', () => {
  const open = { state: 'open', endedAt: null };
  const ended = { state: 'ended', endedAt: at(15, 40) };

  it('排着的话说明什么时候送', () => {
    expect(queuedCaption(ended, router('stopped', { code: 'end', entry: 9 }), '2 条用户消息')).toBe(
      '排着：end 时还没送给 Coordinator，Reopen 之后接着送',
    );
    expect(queuedCaption(open, router('stopped', null), '1 条用户消息')).toBe('排着，Coordinator 恢复后一起送给它');
    expect(queuedCaption(open, router('processing'), '1 条用户消息')).toBe('排着，这一轮做完一起送给 Coordinator');
    expect(queuedCaption(open, router('idle'), '1 条用户消息')).toBe('排着 1 条用户消息');
  });

  it('没有回复的块：end 时停下了、Router 停下了；处理中的照常', () => {
    expect(blockHalt(ended, router('stopped', { code: 'end', entry: 9 }))).toEqual({
      text: 'end 时停下了，这一轮没有回复',
      tone: 'plain',
    });
    expect(
      blockHalt(open, router('stopped', { code: 'turn_error', entry: 9, error: 'overloaded_error（529）', final: true })),
    ).toEqual({
      text: '最后停下了。这一批没有得到回复：overloaded_error（529）。程序不再自动重试。',
      tone: 'error',
    });
    expect(blockHalt(open, router('stopped', { code: 'turn_error', entry: 9 }))).toEqual({
      text: 'Coordinator 出错了，马上自动重试，这一批没有得到回复。第 1 次，最多 2 次。',
      tone: 'plain',
    });
    expect(blockHalt(open, router('waiting', { code: 'device_offline', entry: 9 }))).toEqual({
      text: 'Coordinator 在等设备，设备上线后接着做',
      tone: 'plain',
    });
    expect(blockHalt(open, router('processing'))).toBeNull();
  });
});

describe('checkTitle：改名', () => {
  it('去掉首尾空白后不能是空的、只能一行、最多 80 个字', () => {
    expect(checkTitle('  Issue 全文搜索 ')).toBeNull();
    expect(checkTitle('   ')).toBe('名字不能是空的');
    expect(checkTitle('第一行\n第二行')).toBe('名字只能写一行');
    expect(checkTitle('字'.repeat(80))).toBeNull();
    expect(checkTitle('字'.repeat(81))).toBe('名字最多 80 个字');
    // Counted by code points: 80 emoji are 160 UTF-16 units but still 80.
    expect(checkTitle('🔍'.repeat(80))).toBeNull();
  });
});

describe('endConfirm：End 的确认', () => {
  it('列出在工作的 Worker；Router 在处理或有排着的话时也说', () => {
    const workers = [
      worker('search-api', working(at(15))),
      worker('search-index', idle(at(14))),
      worker('search-web', working(at(15))),
      worker('old', working(at(9)), { status: 'archived' }),
    ];
    expect(endConfirm(workers, true)).toEqual({
      working: ['search-api', 'search-web'],
      lines: [
        '还有 2 个 Worker 在工作，会被停下：search-api、search-web。Coordinator 这一轮和排着的话也停在这里。',
        'end 之后只能看，不能说话。Reopen 能接着做，session 按需回来。',
      ],
      interrupts: true,
    });
    expect(endConfirm([worker('a', idle(at(9)))], false).lines).toEqual([
      'end 之后只能看，不能说话。Reopen 能接着做，session 按需回来。',
    ]);
    expect(endConfirm([], true).lines[0]).toBe('Coordinator 这一轮和排着的话停在这里。');
  });

  const now = new Date(2026, 11, 3, 15, 0);
  const due = (dueAt: Date, text: string) => ({ id: text, dueAt: dueAt.toISOString(), text });
  const CI = due(new Date(2026, 11, 23, 9, 30), '看 CI 修好没有');
  const listed = (workers: ReturnType<typeof worker>[], busy: boolean, reminders: ReturnType<typeof due>[] = []) =>
    endConfirm(workers, busy, { reminders, now, words: '结束' });
  const last = '结束之后只能看，不能说话。重新打开能接着做。';

  it('列表里：什么都不会打断就不用确认，三种情况各说一段', () => {
    expect(listed([worker('a', idle(at(9)))], false)).toEqual({ working: [], lines: [last], interrupts: false });
    expect(listed([worker('a', working(at(9)))], false)).toMatchObject({
      lines: ['还有 1 个 Worker 在工作，会被停下：a。', last],
      interrupts: true,
    });
    expect(listed([], true)).toMatchObject({
      lines: ['Coordinator 这一轮和排着的话停在这里。', last],
      interrupts: true,
    });
    expect(listed([], false, [CI])).toMatchObject({
      lines: ['定在 12月23日 09:30 的提醒不会响：「看 CI 修好没有」。', last],
      interrupts: true,
    });
    expect(listed([worker('a', working(at(9)))], true, [CI]).lines).toEqual([
      '还有 1 个 Worker 在工作，会被停下：a。Coordinator 这一轮和排着的话也停在这里。',
      '定在 12月23日 09:30 的提醒不会响：「看 CI 修好没有」。',
      last,
    ]);
  });

  it('几个提醒写最近的一个；内容只引第一行，太长就截断，不切开表情', () => {
    const today = due(new Date(2026, 11, 3, 18, 5), '\n  问一下 review  \n第二行');
    expect(listed([], false, [today, CI, CI]).lines[0]).toBe(
      '定在 18:05 的提醒不会响：「问一下 review」。另外还有 2 个。',
    );
    const long = due(new Date(2026, 11, 3, 18, 5), '🔍'.repeat(41));
    expect(listed([], false, [long]).lines[0]).toBe(`定在 18:05 的提醒不会响：「${'🔍'.repeat(40)}…」。`);
    const fits = due(new Date(2026, 11, 3, 18, 5), '🔍'.repeat(40));
    expect(listed([], false, [fits]).lines[0]).toBe(`定在 18:05 的提醒不会响：「${'🔍'.repeat(40)}」。`);
  });
});

describe('routerNotice：10a 的停下和等额度（kb/plans/coordinator/web.md「Router 的状态」）', () => {
  const stopped = (reason: Omit<NonNullable<CoordinatorRouter['reason']>, 'entry'>, autoRetries?: number) => ({
    ...router('stopped', { entry: 9, ...reason }),
    ...(autoRetries !== undefined && { autoRetries }),
  });
  const manual = (manualReason: string | null, fields: Record<string, unknown> = {}) =>
    router('waiting', { code: 'usage_limit', entry: 9, manual: true, manualReason, ...fields } as CoordinatorRouter['reason']);

  it('不确定送到没有、还剩自动重试：先等一分钟，没等到就自动重试；不标红，按钮是「现在重试」', () => {
    for (const autoRetries of [0, 1])
      expect(routerNotice(stopped({ code: 'uncertain' }, autoRetries))).toEqual({
        tone: 'plain',
        title: 'Coordinator 没有回音',
        detail: '不确定这批话送到没有。先等一分钟看它的回复，没等到就自动重试。',
        retry: '现在重试',
        switchRetry: false,
      });
  });

  it('不确定送到没有、自动重试已经用完（router-clock.ts 期满就 giveUp）：说没等到就交给你，仍能马上重试', () => {
    const notice = routerNotice(stopped({ code: 'uncertain' }, 2));
    expect(notice).toEqual({
      tone: 'plain',
      title: 'Coordinator 没有回音',
      detail: '不确定这批话送到没有。先等一分钟看它的回复；自动重试的 2 次已经用完，没等到就停下来交给你。',
      retry: '现在重试',
      switchRetry: false,
    });
    expect(notice?.detail).not.toContain('自动重试。');
    expect(blockHalt({ state: 'open', endedAt: null }, stopped({ code: 'uncertain' }, 2))?.text).toContain('交给你');
  });

  it('别的原因、还没用完自动重试：写原因和第几次，最多 2 次', () => {
    expect(routerNotice(stopped({ code: 'turn_error', error: 'overloaded_error（529）' }, 1))).toEqual({
      tone: 'plain',
      title: 'Coordinator 出错了，马上自动重试',
      detail: '这一批没有得到回复：overloaded_error（529）。第 2 次，最多 2 次。',
      retry: '现在重试',
      switchRetry: false,
    });
    expect(routerNotice(stopped({ code: 'turn_timeout' }, 0))?.detail).toBe('这一轮太久没有结束。第 1 次，最多 2 次。');
  });

  it('不带 autoRetries（首页的概况）按 0 算，不出 NaN', () => {
    const notice = routerNotice(stopped({ code: 'session_lost' }));
    expect(notice?.detail).toBe('Coordinator 的进程没了。第 1 次，最多 2 次。');
    expect(notice?.detail).not.toContain('NaN');
  });

  it('等额度要人来管：读不出时间、超过 24 小时、连着撞到 4 次', () => {
    const unknown = routerNotice(manual('reset_unknown'));
    expect(unknown).toEqual({
      tone: 'error',
      title: 'Coordinator 在等额度，要你处理',
      detail: '读不出额度什么时候恢复。恢复之后点重试。',
      retry: '重试',
      switchRetry: false,
    });
    const far = new Date(2026, 11, 5, 9, 30).toISOString();
    expect(routerNotice(manual('beyond_horizon', { resetsAt: far }))?.detail).toBe(
      '额度要到 12月5日 09:30 才恢复，超过 24 小时，程序不自动等。恢复之后点重试。',
    );
    expect(routerNotice(manual('rearm_cap', { resetsAt: at(17, 5) }))?.detail).toBe(
      '已经连着 4 次撞到额度，程序不再自动重试。17:05 恢复。确认额度够用之后点重试。',
    );
    expect(routerNotice(manual('rearm_cap'))?.detail).toBe('已经连着 4 次撞到额度，程序不再自动重试。确认额度够用之后点重试。');
    expect(routerNotice(manual(null))?.detail).toBe('读不出额度什么时候恢复。恢复之后点重试。');
  });

  it('等额度要人来管时，没有回复的那一块写的是在等，不是停下', () => {
    expect(blockHalt({ state: 'open', endedAt: null }, manual('reset_unknown'))).toEqual({
      text: 'Coordinator 在等额度，要你处理，读不出额度什么时候恢复。恢复之后点重试。',
      tone: 'error',
    });
  });
});

describe('Coordinator 能不能读项目、换一条会话（10a）', () => {
  it('两个选项，默认的在前', () => {
    expect(ROUTER_MODES.map((mode) => [mode.value, mode.label])).toEqual([
      ['isolated', '不读项目'],
      ['in-project', '可以读项目'],
    ]);
  });

  it('换会话之后按返回的 switched 说一句', () => {
    const asked = { switchRequested: false, reason: null, session: null };
    expect(switchedWords({ switched: 'now', router: asked })).toEqual({ text: '已换到新会话，正在接着处理。', held: false });
    expect(switchedWords({ switched: 'next', router: { ...asked, switchRequested: true } })).toEqual({
      text: null,
      held: false,
    });
    expect(switchedWords({ switched: 'none', router: asked })).toEqual({
      text: '还没开始，第一句话本来就是新会话。',
      held: false,
    });
  });

  it('当场换但新会话没开出来（响应里要求还在、start_failed）：不说换好了，说要求还在等和为什么', () => {
    const router = {
      switchRequested: true,
      reason: { code: 'start_failed', entry: 7, error: '隔离目录给不出来' },
    } as RouterSwitchAnswer['router'];
    const said = switchedWords({ switched: 'now', router });
    expect(said).toEqual({
      text: '没换成：新会话没有开出来（Coordinator 没有启动起来：隔离目录给不出来）。换会话的要求还留着，下一次开出新会话时换过去。',
      held: true,
    });
    expect(said.text).not.toContain('已换到新会话');
  });

  it('没换成的那句只跟着那一次要求：失败、自动重试开出新会话、别处又要求，旧的不再出来（KI-159）', () => {
    const failed = {
      switched: 'now',
      router: {
        switchRequested: true,
        reason: { code: 'start_failed', entry: 7, error: '第一次启动失败' },
        session: { n: 2, id: 'as_r2' },
      },
    } as RouterSwitchAnswer;
    const held = heldSwitch(failed);
    const words = switchedWords(failed).text;
    const on = (switchRequested: boolean, n: number) => heldSwitchWords(held, { switchRequested, session: { n } });
    // The page's copy of the Router may lag behind the answer: once it has the request, the words show.
    expect(on(false, 2)).toBeNull();
    expect(on(true, 2)).toBe(words);
    // The automatic retry opened session 3: the request is answered.
    expect(on(false, 3)).toBeNull();
    // A new request from another tab or device, on session 3: not the one that failed.
    expect(on(true, 3)).toBeNull();
    // A switch that happened, or none asked: nothing held.
    expect(heldSwitch({ ...failed, router: { ...failed.router, switchRequested: false } })).toBeNull();
    expect(heldSwitchWords(null, { switchRequested: true, session: null })).toBeNull();
  });
});
