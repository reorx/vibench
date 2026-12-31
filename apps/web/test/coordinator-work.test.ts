import { describe, expect, it } from 'vitest';
import { fc } from '../../../packages/connection/test/support/property.ts';
import {
  peerItem,
  decisionMark,
  flagRows,
  sessionTurns,
  shortSpan,
  taskLine,
  stateWords,
  taskRows,
  workerGroups,
  workerThought,
  workerLine,
  workerFacts,
  workerModel,
  workerModelName,
  workerTasks,
  type SessionTurn,
  canSwitchWorker,
  workerFailingNote,
  workerSessionOption,
  workerInfoLine,
  workerContextCard,
  workerStalled,
  backgroundWait,
  chipWords,
  stallNote,
  taskNoteLine,
  workerInputNote,
} from '../src/lib/coordinator-work.ts';
import type { Item } from '../src/lib/api/types.ts';
import type { WorkerView } from '../src/lib/coordinator-view.ts';
import { systemWords } from '../src/lib/coordinator-thread.ts';
import {
  flag,
  idle,
  itemsOf,
  question,
  systemEvent,
  task,
  worker,
  working,
} from '../src/storybook/coordinator/build.ts';

const NOW = new Date(Date.UTC(2026, 11, 3, 8, 0));
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

describe('Workers 列表的过程预览', () => {
  it('工作中没有工具时不把上一次指令或 Task note 当成过程', () => {
    const row = worker('api', working(ago(2)), { lastMessage: { text: '先写测试', seq: 1, at: ago(2) } });
    expect(workerLine(row, { tasks: [], now: NOW })).toBeNull();
  });

  it('只取本轮最新一段非空文字，遇到回合结束就停，只有工具时可以往前补一页', () => {
    const build = itemsOf('as_api');
    const old = [build.text(ago(4), '上一轮回复'), build.end(ago(4))];
    const tool = build.step(ago(1), 'Read', 'query.ts');
    expect(workerThought([...old, tool])).toBeNull();
    expect(workerThought([tool])).toBeUndefined();
    expect(workerThought([...old, tool, build.text(ago(1), '  开始写查询。\n第二行  '), build.text(ago(1), ' ')])).toBe(
      '开始写查询。',
    );
  });

  it('工具不会盖掉本轮的文字，换轮后不会出现旧文字', () => {
    fc.assert(
      fc.property(fc.array(fc.constantFrom('工具', '文字', '结束')), (actions) => {
        const build = itemsOf('as_api');
        const at = ago(1);
        const items: Item[] = [build.end(at)];
        let expected: string | null = null;
        for (const [index, action] of actions.entries()) {
          if (action === '工具') items.push(build.step(at, 'Read', 'a.ts'));
          else if (action === '结束') {
            expected = null;
            items.push(build.end(at));
          } else {
            expected = '进度 ' + index;
            items.push(build.text(at, expected));
          }
        }
        expect(workerThought(items)).toBe(expected);
      }),
      { seed: 20261215 },
    );
  });
});

describe('shortSpan：右边的多久', () => {
  it('分钟、小时加分钟、天', () => {
    expect(shortSpan(ago(0.2), NOW)).toBe('0m');
    expect(shortSpan(ago(39), NOW)).toBe('39m');
    expect(shortSpan(ago(105), NOW)).toBe('1h45m');
    expect(shortSpan(ago(122), NOW)).toBe('2h02m');
    expect(shortSpan(ago(60 * 26), NOW)).toBe('1d');
  });
});

describe('workerGroups：按球在谁手里分组', () => {
  it('置顶按先后独占一组，归档优先，任何 Worker 只出现一次', () => {
    const rows = [
      worker('late', idle(ago(2)), { pinnedAt: ago(1) }),
      worker('gone', null, { status: 'archived', pinnedAt: ago(4) }),
      worker('early', working(ago(3)), { pinnedAt: ago(3) }),
      worker('other', null),
    ];
    expect(workerGroups(rows).map((g) => [g.key, g.workers.map((w) => w.name)])).toEqual([
      ['pinned', ['early', 'late']],
      ['idle', ['other']],
      ['archived', ['gone']],
    ]);
    fc.assert(
      fc.property(fc.array(fc.constantFrom(...rows)), (input) => {
        const names = (items: typeof rows) => items.map((w) => w.name).sort();
        expect(names(workerGroups(input).flatMap((g) => g.workers))).toEqual(names(input));
      }),
      { seed: 1319 },
    );
  });
  it('出错、工作中、等系统、空闲；没有的组不显示，已归档另成一组', () => {
    const groups = workerGroups([
      worker('a', idle(ago(3))),
      worker('b', working(ago(2))),
      worker('c', {
        state: 'error',
        since: ago(8),
        reason: { kind: 'process_failed', error: null, returnsOnMessage: true },
      }),
      worker('d', idle(ago(30)), { status: 'archived' }),
      worker('e', working(ago(5))),
    ]);
    expect(groups.map((group) => [group.key, group.label, group.workers.map((w) => w.name)])).toEqual([
      ['error', '出错', ['c']],
      ['working', '工作中', ['b', 'e']],
      ['idle', '空闲', ['a']],
      ['archived', '已归档', ['d']],
    ]);
  });

  it('还没有 state 的算空闲', () => {
    expect(workerGroups([worker('a', null)]).map((group) => group.key)).toEqual(['idle']);
  });

  it('已归档按归档时间由近到远，不按名字', () => {
    const archived = (name: string, at: string) => worker(name, null, { status: 'archived', archivedAt: at });
    const groups = workerGroups([archived('alpha', ago(90)), archived('beta', ago(5)), archived('gamma', ago(30))]);
    expect(groups.find((group) => group.key === 'archived')!.workers.map((w) => w.name)).toEqual([
      'beta',
      'gamma',
      'alpha',
    ]);
  });
});

describe('decisionMark：Decision 理由前面的标记', () => {
  it('用户定的不标，别的都标 agent', () => {
    expect(decisionMark({ by: 'user' })).toBeNull();
    expect(decisionMark({ by: 'agent' })).toBe('agent');
    expect(decisionMark({ by: 'router' })).toBe('agent');
  });
});

describe('workerModel：名字后面的模型和 effort', () => {
  it('模型写简称，effort 没指定写默认；没有模型时写 Agent 的名字', () => {
    const set = worker('a', null, { model: 'claude-opus-5-5', effort: 'high' });
    expect(workerModel(set)).toEqual({ model: 'opus-5-5', effort: 'high' });
    expect(workerModel(worker('b', null, { agent: 'codex', model: 'gpt-6.1-sol', effort: null }))).toEqual({
      model: 'gpt-6.1-sol',
      effort: '默认',
    });
    expect(workerModel(worker('c', null, { model: null, effort: null }))).toEqual({
      model: 'Claude Code',
      effort: '默认',
    });
  });

  it('Pi 的模型不写供应商，只有文字时前面写 Pi，旁边有标记时不写', () => {
    const pi = (model: string | null) => worker('p', null, { agent: 'pi', model, effort: 'high' });
    expect(workerModel(pi('anthropic/claude-opus-5-6'))).toEqual({ model: 'Pi · opus-5-6', effort: 'high' });
    expect(workerModelName(pi('anthropic/claude-opus-5-6'))).toBe('opus-5-6');
    expect(workerModelName(pi('openrouter/meta/llama-5:free'))).toBe('llama-5:free');
    expect(workerModel(pi(null)).model).toBe('Pi');
    expect(workerFacts(pi('openai/gpt-6.1-sol')).setup).toBe('Pi · gpt-6.1-sol · high');
    expect(workerInfoLine(pi('openai/gpt-6.1-sol'))).toMatchObject({
      model: 'Pi · gpt-6.1-sol',
      label: '查看 Worker 信息，Pi · gpt-6.1-sol，Effort 未知',
    });
    // Another agent's ID with a slash stays whole.
    expect(workerModelName(worker('c', null, { agent: 'codex', model: 'team/gpt-6' }))).toBe('team/gpt-6');
  });
});

describe('Worker 信息行', () => {
  it('用当前会话回报的强度，保留零值和模型版本的读屏说明', () => {
    const row = worker('helper', idle(ago(1)), {
      model: 'claude-fable-5-2',
      effort: 'high',
      observedEffort: 'xhigh',
      contextUsage: { usedTokens: 0, windowTokens: 1000000, percent: 0, at: ago(1) },
    });
    expect(workerInfoLine(row)).toEqual({
      model: 'fable',
      effort: 'xhigh',
      percent: 0,
      label: '查看 Worker 信息，fable-5-2，Effort xhigh，上下文 0%',
    });
    expect(workerInfoLine(worker('helper', null, { model: null }))).toEqual({
      model: 'Claude Code',
      effort: null,
      percent: null,
      label: '查看 Worker 信息，Claude Code，Effort 未知',
    });
  });

  it('只简写纯数字版本，保留特殊型号，不从配置或用量推算缺失读数', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('opus', 'sonnet', 'haiku', 'fable'),
        fc.integer({ min: 1, max: 99 }),
        fc.constantFrom('', '-preview', '[1m]', '-special-2'),
        fc.option(fc.constantFrom('low', 'xhigh', 'future')),
        fc.option(fc.integer({ min: 0, max: 100 })),
        (family, version, suffix, observedEffort, percent) => {
          const full = `${family}-${version}-2${suffix}`;
          const row = worker('helper', null, {
            model: 'claude-' + full,
            observedEffort,
            contextUsage: { usedTokens: 240000, windowTokens: 1000000, percent, at: ago(1) },
          });
          expect(workerInfoLine(row)).toEqual({
            model: suffix ? full : family,
            effort: observedEffort,
            percent,
            label:
              `查看 Worker 信息，${full}，Effort ${observedEffort ?? '未知'}` +
              (percent === null ? '' : `，上下文 ${percent}%`),
          });
        },
      ),
      { seed: 20261221 },
    );
  });
});

describe('workerFacts：悬停在名字上看到的', () => {
  it('模型、effort 和 Context 占用；没量到占用就不写', () => {
    const usage = { usedTokens: 184_000, windowTokens: 1_000_000, percent: 18.4, at: ago(1) };
    expect(workerFacts(worker('a', null, { contextUsage: usage }))).toEqual({
      setup: 'opus-5-5 · high',
      context: '18% (1M)',
    });
    expect(workerFacts(worker('a', null, { contextUsage: { ...usage, windowTokens: null } })).context).toBe('18%');
    expect(workerFacts(worker('a', null, { contextUsage: { ...usage, percent: null } })).context).toBeNull();
    expect(workerFacts(worker('a', null))).toEqual({ setup: 'opus-5-5 · high', context: null });
  });
});

describe('停滞：列表行的标记和会话头部的那一句（10b）', () => {
  const stalled = (line: 'silent' | 'turn', minutes: number, fields: Partial<WorkerView> = {}) =>
    worker('fts5-check', working(ago(80)), {
      activity: { text: 'Bash ssh node.ts sqlite3 --version', since: ago(minutes) },
      ...(line === 'turn' && (fields.interruptible || !fields.backgroundTasks)
        ? { stalled: null, longTurnSince: ago(minutes) }
        : { stalled: { line, since: ago(minutes) } }),
      ...fields,
    });

  it('Server 说停滞的才标，第二行照旧是正在做的那一步', () => {
    const row = stalled('silent', 15);
    expect(workerStalled(row)).toBe(true);
    expect(workerLine(row, { tasks: [], now: NOW })).toEqual({
      tool: 'Bash',
      detail: 'ssh node.ts sqlite3 --version',
      span: '15 分钟',
    });
    expect(workerStalled(worker('a', working(ago(5))))).toBe(false);
    expect(workerStalled(stalled('silent', 15, { status: 'archived' }))).toBe(false);
  });

  it('头部写哪道线和从线的起点到现在多少分钟', () => {
    expect(stallNote(stalled('silent', 15), NOW)).toBe('停滞 · 15 分钟没有输出');
    expect(stallNote(stalled('turn', 72), NOW)).toBe('这一轮已经跑了 72 分钟');
    expect(stallNote(worker('a', working(ago(5))), NOW)).toBeNull();
  });

  it('上一轮结束后又开始了一轮、还有后台任务：写这一轮的时长（审阅 B1）', () => {
    const inTurn = stalled('turn', 72, { lastTurnEndedAt: ago(90), backgroundTasks: 1, interruptible: true });
    expect(stallNote(inTurn, NOW)).toBe('这一轮已经跑了 72 分钟');
  });

  it('上一轮结束和这一轮开始记在同一毫秒、又有后台任务：这一轮还在跑，照实说（KI-160）', () => {
    const sameMs = stalled('turn', 72, { lastTurnEndedAt: ago(72), backgroundTasks: 1, interruptible: true });
    expect(stallNote(sameMs, NOW)).toBe('这一轮已经跑了 72 分钟');
  });

  it('对照：头部和 Thread 上那条停滞记录说的总是同一件事（回合在不在跑、有没有后台任务、是否同一毫秒）', () => {
    for (const inTurn of [true, false])
      for (const background of [0, 1, 3])
        for (const endedAgo of [72, 90]) {
          // The Server's own reading (packages/coordinator workers/stall.ts): the turn's line counts from its
          // start while in a turn, else from its end while background tasks run; none otherwise.
          if (!inTurn && background === 0) continue;
          const since = inTurn ? ago(72) : ago(endedAgo);
          const view = stalled('turn', 0, {
            ...(inTurn ? { longTurnSince: since } : { stalled: { line: 'turn', since } }),
            lastTurnEndedAt: inTurn ? ago(endedAgo) : since,
            backgroundTasks: background,
            interruptible: inTurn,
          });
          const record = systemEvent(1, NOW.toISOString(), {
            event: 'worker_stalled',
            worker: 'fts5-check',
            session: 1,
            line: 'turn',
            since,
            count: 1,
            lastOutputAt: null,
            activity: null,
            usedTokens: null,
            tasks: [],
            backgroundOnly: !inTurn && background > 0,
          });
          const wait = backgroundWait(view, NOW);
          expect(wait === null, `inTurn ${inTurn} background ${background}`).toBe(inTurn);
          expect(systemWords(record), `inTurn ${inTurn} background ${background} ended ${endedAgo}`).toBe(
            wait ? `fts5-check 在等后台任务，回合已结束 ${wait.span}` : `fts5-check ${stallNote(view, NOW)}`,
          );
        }
  });

  it('看的是换掉的会话时，停滞写明是当前那条会话的（审阅 B2）', () => {
    const second = { n: 2, id: 'as_fts5-check_2' };
    const switched = stalled('turn', 72, {
      currentSession: second,
      sessions: [
        { n: 1, id: 'as_fts5-check', startedAt: ago(200), endedAt: ago(100), endedReason: 'tokens' },
        { ...second, startedAt: ago(100), endedAt: null, endedReason: null },
      ],
    });
    expect(stallNote(switched, NOW, 'as_fts5-check')).toBe('会话 2（当前）这一轮已经跑了 72 分钟');
    expect(stallNote(switched, NOW, second.id)).toBe('这一轮已经跑了 72 分钟');
  });
});

describe('等后台任务：回合结束了，后台任务还在跑（T61）', () => {
  // As the Server gives it: the turn's line once the oldest task has run for 20 minutes, else nothing.
  const waiting = (minutes: number, fields: Partial<WorkerView> = {}, oldest = minutes) =>
    worker('fts5-check', working(ago(100)), {
      backgroundTasks: 1,
      lastTurnEndedAt: ago(minutes),
      stalled: oldest >= 20 ? { line: 'turn', since: ago(oldest) } : null,
      ...fields,
    });
  const line = (view: WorkerView) => workerLine(view, { tasks: [], now: NOW });

  it('回合一结束就写，从回合结束算起，没到检查时间都是同一句，不算停滞', () => {
    for (const [minutes, span] of [
      [0, '不到 1 分钟'],
      [3, '3 分钟'],
      [12, '12 分钟'],
      [19, '19 分钟'],
    ] as const) {
      const view = waiting(minutes);
      expect(backgroundWait(view, NOW)).toEqual({ words: '等后台任务', span, long: false });
      expect(line(view)).toEqual({ words: '等后台任务', span, long: false });
      expect(workerStalled(view)).toBe(false);
      expect(stallNote(view, NOW)).toBeNull();
      expect(chipWords(view)).toBe('等后台任务');
    }
  });

  it('最老的任务过了检查时间，时间变色并写它跑了多久：答复一次检查不让它从头算，仍不算停滞', () => {
    const view = waiting(0, {}, 25);
    expect(line(view)).toEqual({ words: '等后台任务', span: '25 分钟', long: true });
    expect(workerStalled(view)).toBe(false);
    expect(stallNote(view, NOW)).toBeNull();
  });

  it('后台任务结束、不在工作了或者归档了，这句话就没有了', () => {
    for (const over of [
      waiting(15, { backgroundTasks: 0, stalled: null }),
      waiting(15, { backgroundTasks: null, stalled: null }),
      waiting(15, { state: idle(ago(1)), backgroundTasks: 0, stalled: null }),
      waiting(15, { status: 'archived' }),
    ]) {
      expect(backgroundWait(over, NOW)).toBeNull();
      expect(line(over)).toBeNull();
    }
  });

  it('回合在跑时，有没有后台任务都照旧：12 分钟没有动静标停滞', () => {
    const inTurn = waiting(80, { interruptible: true, stalled: { line: 'silent', since: ago(15) } });
    expect(backgroundWait(inTurn, NOW)).toBeNull();
    expect(workerStalled(inTurn)).toBe(true);
    expect(stallNote(inTurn, NOW)).toBe('停滞 · 15 分钟没有输出');
    expect(chipWords(inTurn)).toBe('停滞');
    expect(chipWords(worker('a', working(ago(5))))).toBe('工作中');
  });

  it('替它问的 Question 还开着时，第二行先写问题', () => {
    const asked = question(2, '用哪种分词？', { forWorker: 'fts5-check' });
    expect(workerLine(waiting(15), { tasks: [], questions: [asked], now: NOW })).toBe('Q2 用哪种分词？');
  });

  it('看的是换掉的会话时，写明是当前那条会话在等', () => {
    const view = waiting(15, { currentSession: { n: 2, id: 'as_2' } });
    expect(backgroundWait(view, NOW, 'as_1')?.words).toBe('会话 2（当前）等后台任务');
    expect(backgroundWait(view, NOW, 'as_2')?.words).toBe('等后台任务');
  });
});

describe('Codex 连不上模型、自己在重试的 Worker', () => {
  const since = ago(3);
  const retrying = { cause: 'unreachable', since };
  const step = { activity: { text: 'Bash pnpm test', since: ago(9) } };
  const line = (view: WorkerView, questions: Parameters<typeof workerLine>[1]['questions'] = []) =>
    workerLine(view, { tasks: [], questions, now: NOW });

  it('第二行写在重试，不写之前那一步；标签写短的', () => {
    const view = worker('a', working(ago(10)), { ...step, interruptible: true, retrying });
    expect(line(view)).toEqual({ retrying });
    expect(chipWords(view)).toBe('正在重连');
    expect(chipWords({ ...view, retrying: { cause: 'overloaded', since } })).toBe('正在重试');
    // The model answered: as before.
    expect(line({ ...view, retrying: null })).toMatchObject({ tool: 'Bash' });
    expect(chipWords({ ...view, retrying: null })).toBe('工作中');
  });

  it('排在停滞前面：标签不写停滞，那一行仍算停滞，时间照样变色', () => {
    const view = worker('a', working(ago(20)), {
      ...step,
      interruptible: true,
      retrying,
      stalled: { line: 'silent', since: ago(15) },
    });
    expect(line(view)).toEqual({ retrying });
    expect(chipWords(view)).toBe('正在重连');
    expect(workerStalled(view)).toBe(true);
  });

  it('替它问的问题、接管、等额度、出错都比它优先；空闲和已归档的不写', () => {
    const asked = question(2, '用哪种分词？', { forWorker: 'a' });
    expect(line(worker('a', working(ago(10)), { retrying }), [asked])).toBe('Q2 用哪种分词？');
    const limit = { kind: 'usage_limit', resetsAt: null, continueAt: null, manual: false, manualReason: null } as const;
    const failed = { kind: 'process_failed', error: { message: '进程退出' }, returnsOnMessage: true } as const;
    for (const [state, second, chip] of [
      [{ state: 'waiting_user', waitingFor: 'conversation', reason: null }, '你已接管，等你接着说', '等你接着说，或者交回 Coordinator'],
      [{ state: 'waiting_system', reason: limit }, '等额度', '等系统'],
      [{ state: 'error', reason: failed }, '进程退出', '出错'],
      [{ state: 'idle', reason: null }, null, '空闲'],
    ] as const) {
      const view = worker('a', { ...state, since } as WorkerView['state'], { retrying });
      expect(line(view), state.state).toBe(second);
      expect(chipWords(view), state.state).toBe(chip);
    }
    const past = worker('a', working(ago(10)), { status: 'archived', retrying });
    expect(line(past)).toBeNull();
    expect(chipWords(past)).toBe('已归档');
  });
});

describe('workerLine：Workers 列表每行的第二句', () => {
  const tasks = [task(4, 'CLI：vibench search', { status: 'doing', workers: ['search-cli'], note: '参数解析写完了' })];

  it('在工作时写正在做的那一步和这一步多久，工具名和内容分开给', () => {
    const doing = (text: string) =>
      workerLine(worker('search-cli', working(ago(5)), { activity: { text, since: ago(1) } }), { tasks, now: NOW });
    expect(doing('Edit search.ts')).toEqual({ tool: 'Edit', detail: 'search.ts', span: '1 分钟' });
    // Preserve spaces inside the arguments, join command lines in the activity row.
    expect(doing('Bash grep -n "a  b" x\n  git diff')).toEqual({
      tool: 'Bash',
      detail: 'grep -n "a  b" x ; git diff',
      span: '1 分钟',
    });
    expect(doing('TaskList')).toEqual({ tool: 'TaskList', detail: '', span: '1 分钟' });
    expect(doing('commandExecution /bin/zsh -lc "pnpm test"')).toEqual({
      tool: 'Bash',
      detail: 'pnpm test',
      span: '1 分钟',
    });
    expect(doing('fileChange fileChange')).toEqual({ tool: 'Edit', detail: '文件名未记录', span: '1 分钟' });
    expect(doing('imageView screen.png')).toEqual({ tool: 'Image', detail: 'screen.png', span: '1 分钟' });
  });

  it('没有那一步时写它的 Task 最新一条 note，再没有就写 Router 最近发给它的话的开头', () => {
    expect(workerLine(worker('search-cli', idle(ago(5))), { tasks, now: NOW })).toBe('参数解析写完了');
    const told = worker('x', idle(ago(5)), {
      lastMessage: { text: '看一下 FTS5 的版本\n第二行', at: ago(6), seq: 3 },
    });
    expect(workerLine(told, { tasks, now: NOW })).toBe('看一下 FTS5 的版本');
    expect(workerLine(worker('x', idle(ago(5))), { tasks: [], now: NOW })).toBeNull();
  });

  it('出错和等系统时写原因，排在最前', () => {
    const failed = worker('a', {
      state: 'error',
      since: ago(8),
      reason: { kind: 'process_failed', error: { message: '进程启动后立即退出（code 1）' }, returnsOnMessage: true },
    });
    expect(workerLine(failed, { tasks, now: NOW })).toBe('进程启动后立即退出（code 1）');
    const waiting = worker('b', {
      state: 'waiting_system',
      since: ago(8),
      reason: {
        kind: 'usage_limit',
        resetsAt: null,
        continueAt: '2026-12-03T08:00:00.000Z',
        manual: false,
        manualReason: null,
      },
    });
    expect(workerLine(waiting, { tasks, now: NOW })).toMatch(/^等额度/);
  });
});

describe('stateWords：state 的说法', () => {
  it('五种 state 和已归档', () => {
    expect(stateWords(worker('a', working(ago(1))))).toBe('工作中');
    expect(stateWords(worker('a', idle(ago(1)), { status: 'archived' }))).toBe('已归档');
  });
});

describe('taskRows：左栏的 Tasks', () => {
  it('没做完的按 parent 成树，做完和放弃的折进「已完成」', () => {
    const rows = taskRows([
      task(1, '方案', { status: 'done' }),
      task(2, 'Server', { status: 'doing' }),
      task(5, '迁移', { parent: 2, status: 'todo' }),
      task(3, 'Web', { status: 'todo', ready: false }),
      task(6, '索引', { parent: 2, status: 'submitted' }),
      task(4, '旧做法', { status: 'dropped' }),
    ]);
    expect(rows.open.map((row) => [row.task.n, row.depth])).toEqual([
      [2, 0],
      [5, 1],
      [6, 1],
      [3, 0],
    ]);
    expect(rows.finished.map((row) => row.task.n)).toEqual([1, 4]);
  });
});

describe('taskLine：左栏 Task 的第二行', () => {
  it('被哪个 Flag 挡住、最新一条 note、交给了谁', () => {
    const flags = [flag(2, '起不来', { blocking: true, links: ['T5'] }), flag(3, '慢', { links: ['T5'] })];
    const line = taskLine(task(5, 'CLI', { note: '在写', workers: ['search-cli'] }), flags);
    expect(line).toEqual({ blockedBy: 2, text: 'Coordinator：在写 · 交给 search-cli' });
    const by = [
      { by: null, at: ago(9), text: '先看接口' },
      { by: 'search-cli', at: ago(2), text: '写了一半' },
    ];
    expect(taskLine(task(7, 'x', { notes: by }), []).text).toBe('search-cli：写了一半');
    expect(taskLine(task(6, 'x'), flags)).toEqual({ blockedBy: null, text: '' });
  });
});

describe('flagRows：没关的 Flag，挡着工作的排在最前', () => {
  it('blocking 在前，关了的不列', () => {
    const rows = flagRows([
      flag(1, '旧', { status: 'closed' }),
      flag(2, '慢', {}),
      flag(3, '起不来', { blocking: true }),
    ]);
    expect(rows.map((row) => row.n)).toEqual([3, 2]);
  });
});

describe('workerTasks：手上的 Task', () => {
  it('交给它、还没结束的', () => {
    const tasks = [
      task(1, 'a', { workers: ['w'], status: 'done' }),
      task(2, 'b', { workers: ['w'], status: 'doing' }),
      task(3, 'c', { workers: ['v'], status: 'doing' }),
    ];
    expect(workerTasks('w', tasks).map((t) => t.n)).toEqual([2]);
  });
});

const inputs = (turn: SessionTurn | undefined) =>
  turn?.parts.flatMap((part) => (part.kind === 'input' ? [part.item.text] : []));
const steps = (turn: SessionTurn | undefined) =>
  turn?.parts.flatMap((part) => (part.kind === 'steps' ? part.steps : [])) ?? [];
const shape = (turn: SessionTurn) =>
  turn.parts.map((part) =>
    part.kind === 'steps' ? part.steps.length : part.kind === 'input' ? part.item.text : part.kind,
  );

describe('sessionTurns：Worker 的 session 按回合', () => {
  const conversation = () => {
    const make = itemsOf('as_w');
    return [
      make.input(ago(10), '做 T4'),
      make.step(ago(9), 'Read', 'cli/src/main.ts'),
      make.text(ago(9), '先看一下现有的命令。'),
      make.step(ago(8), 'Edit', 'cli/src/search.ts'),
      make.text(ago(7), 'T4 写完了。'),
      make.end(ago(7)),
      make.input(ago(5), '补一个 --json'),
      make.step(ago(4), 'Bash', 'pnpm test', 'running'),
    ];
  };

  it('给它的话、过程、最后的回复；回合没结束时带正在做的那一步', () => {
    const turns = sessionTurns(conversation());
    expect(turns.map((turn) => turn.turn)).toEqual([1, 2]);
    expect(inputs(turns[0])).toEqual(['做 T4']);
    expect(steps(turns[0]).map((step) => step.kind)).toEqual(['tool_call', 'assistant_text', 'tool_call']);
    expect(turns[0]?.reply?.text).toBe('T4 写完了。');
    expect(turns[0]?.ended).toBe(true);
    expect(turns[1]?.reply).toBeNull();
    expect(turns[1]?.running?.summary).toBe('pnpm test');
  });

  it('跨页：只读到回合的后半时先画后半，更早一页读回来合成同一个回合', () => {
    const all = conversation();
    const tail = sessionTurns(all.slice(3));
    expect(tail[0]).toMatchObject({ turn: 1, ended: true });
    expect(inputs(tail[0])).toEqual([]);
    expect(sessionTurns(all)[0]).toMatchObject({ turn: 1 });
    expect(inputs(sessionTurns(all)[0])).toEqual(['做 T4']);
  });

  it('一个回合收了几条话：按记下的回合号合在一起，话和过程按先后排', () => {
    const make = itemsOf('as_w');
    const turns = sessionTurns([
      make.input(ago(10), '做 T4'),
      make.step(ago(9), 'Read', 'a.ts'),
      make.input(ago(8), '顺手看看 b.ts'),
      make.step(ago(7), 'Read', 'b.ts'),
      make.text(ago(6), '都看了。'),
      make.end(ago(6)),
    ]);
    expect(turns).toHaveLength(1);
    expect(shape(turns[0]!)).toEqual(['做 T4', 1, '顺手看看 b.ts', 1]);
    expect(turns[0]?.reply?.text).toBe('都看了。');
  });

  it('排在上一回合里、由下一回合处理的话归下一回合', () => {
    const make = itemsOf('as_w');
    const first = [make.input(ago(10), '做 T4'), make.step(ago(9), 'Read', 'a.ts')];
    // Sent while turn 1 ran, handled by turn 2: its number says so, its place does not.
    const queued = { ...make.input(ago(8), '下一步'), turn: 2 };
    const rest = [make.end(ago(7))];
    const next = [make.text(ago(6), '做下一步了。'), make.end(ago(6))];
    const turns = sessionTurns([...first, queued, ...rest, ...next]);
    expect(turns.map((turn) => [turn.turn, inputs(turn)])).toEqual([
      [1, ['做 T4']],
      [2, ['下一步']],
    ]);
  });

  it('还没有回合号的话留在它所在的那一块', () => {
    const make = itemsOf('as_w');
    const turns = sessionTurns([
      { ...make.input(ago(10), '做 T4'), turn: null },
      make.step(ago(9), 'Read', 'a.ts', 'running'),
    ]);
    expect(turns).toHaveLength(1);
    expect(inputs(turns[0])).toEqual(['做 T4']);
    expect(turns[0]?.running?.summary).toBe('a.ts');
  });

  it('后台任务带出来的输出自成一个回合；打断和出错照实说', () => {
    const make = itemsOf('as_w');
    const done = [make.input(ago(10), '跑测试'), make.text(ago(9), '在后台跑着。'), make.end(ago(9))];
    const woke = [make.text(ago(5), '后台的测试过了。'), make.end(ago(5))];
    const cut = [make.input(ago(4), '再跑一遍'), make.step(ago(3), 'Bash', 'pnpm test', 'unfinished')];
    const end = { ...make.end(ago(2)), outcome: 'interrupted' };
    const turns = sessionTurns([...done, ...woke, ...cut, end]);
    expect(turns.map((turn) => [turn.turn, inputs(turn), turn.reply?.text ?? null, turn.broke])).toEqual([
      [1, ['跑测试'], '在后台跑着。', null],
      [2, [], '后台的测试过了。', null],
      [3, ['再跑一遍'], null, '这一轮被打断了'],
    ]);
  });
});

// The server numbers what it writes with the turn that has not ended yet (packages/sessions/src/ingest.ts):
// a process stopped or lost leaves its mark in that turn, and the turn goes on when the session does.
describe('sessionTurns：停下或中断的标记之后又有内容，回合照常进行', () => {
  const make = () => itemsOf('as_w', 0, 1);
  type Make = ReturnType<typeof make>;
  const mark = (items: Make, kind: 'session_ended' | 'session_interrupted' | 'session_started'): Item => {
    const base = items.text(ago(6), '');
    const common = {
      id: base.id,
      sessionId: base.sessionId,
      seq: null,
      turn: base.turn,
      createdAt: base.createdAt,
      updatedAt: base.updatedAt,
    };
    if (kind === 'session_ended') return { ...common, kind, reason: 'stopped' } as Item;
    if (kind === 'session_started') return { ...common, kind, resumed: true } as Item;
    return { ...common, kind } as Item;
  };
  const state = (turn: SessionTurn | undefined) => ({
    ended: turn?.ended,
    broke: turn?.broke,
    running: turn?.running?.summary ?? null,
    reply: turn?.reply?.text ?? null,
  });

  it.each(['session_ended', 'session_interrupted'] as const)(
    '回合开始前的 %s（重开、空闲释放、重启之后）：新回合还在进行',
    (kind) => {
      const items = make();
      const turns = sessionTurns([
        mark(items, kind),
        { ...items.input(ago(5), '接着做'), turn: null },
        mark(items, 'session_started'),
        items.text(ago(4), '先看代码'),
        items.step(ago(3), 'Read', 'a.ts', 'running'),
      ]);
      expect(turns).toHaveLength(1);
      expect(state(turns[0])).toEqual({ ended: false, broke: null, running: 'a.ts', reply: null });
    },
  );

  it('中间说的话是最新一条时不当成回复', () => {
    const items = make();
    const turns = sessionTurns([
      mark(items, 'session_ended'),
      items.input(ago(5), '接着做'),
      items.text(ago(4), '先看代码'),
    ]);
    expect(state(turns[0])).toEqual({ ended: false, broke: null, running: null, reply: null });
  });

  it('回合做到一半中断、恢复后做完：照做完的画，不再写中断', () => {
    const items = make();
    const turns = sessionTurns([
      items.input(ago(9), '做 T4'),
      items.step(ago(8), 'Bash', 'pnpm test', 'unfinished'),
      mark(items, 'session_interrupted'),
      mark(items, 'session_started'),
      items.step(ago(5), 'Bash', 'pnpm test'),
      items.text(ago(4), '做完了。'),
      items.end(ago(4)),
    ]);
    expect(turns).toHaveLength(1);
    expect(state(turns[0])).toEqual({ ended: true, broke: null, running: null, reply: '做完了。' });
  });

  it('中断后没有别的内容就走到 turn_end：以 turn_end 说的为准', () => {
    const items = make();
    const turns = sessionTurns([
      items.input(ago(9), '做 T4'),
      mark(items, 'session_interrupted'),
      mark(items, 'session_started'),
      items.end(ago(4)),
    ]);
    expect(turns[0]).toMatchObject({ ended: true, broke: null });
  });

  it('标记之后什么都没有：照旧写着中断；还排着的话不抹掉它', () => {
    const items = make();
    const cut = [
      items.input(ago(9), '做 T4'),
      items.step(ago(8), 'Read', 'a.ts', 'unfinished'),
      mark(items, 'session_interrupted'),
    ];
    expect(sessionTurns(cut)[0]).toMatchObject({ ended: true, broke: '进程中断了' });
    const queued = { ...items.input(ago(2), '还在吗'), turn: null };
    const broken = { ended: true, broke: '进程中断了' };
    expect(sessionTurns([...cut, queued])[0]).toMatchObject(broken);
    expect(sessionTurns([...cut, mark(items, 'session_started')])[0]).toMatchObject(broken);
  });

  it('property（固定种子）：后面还有内容的结束标记，有没有它结果都一样', () => {
    for (let seed = 1; seed <= 300; seed += 1) {
      let at = seed;
      const below = (n: number) => {
        at = (at * 1664525 + 1013904223) >>> 0;
        return Math.floor((at / 2 ** 32) * n);
      };
      const items = make();
      const all: Item[] = Array.from({ length: 2 + below(9) }, () => {
        const pick = below(6);
        if (pick === 0) return mark(items, 'session_ended');
        if (pick === 1) return mark(items, 'session_interrupted');
        if (pick === 2) return mark(items, 'session_started');
        if (pick === 3) return items.input(ago(5), '话');
        if (pick === 4) return items.text(ago(5), `说 ${below(9)}`);
        return items.step(ago(5), 'Read', `f${below(9)}.ts`, below(2) ? 'running' : 'done');
      });
      const lastContent = all.findLastIndex((item) =>
        ['user_message', 'assistant_text', 'tool_call'].includes(item.kind),
      );
      const without = all.filter(
        (item, index) => index > lastContent || !['session_ended', 'session_interrupted'].includes(item.kind),
      );
      expect(sessionTurns(all).map(state), `seed ${seed}`).toEqual(sessionTurns(without).map(state));
    }
  });
});

describe('Worker 连着失败到线、换会话（10a）', () => {
  const failingWorker = (fields: Parameters<typeof worker>[2] = {}) =>
    worker(
      'builder',
      {
        state: 'error',
        since: ago(8),
        reason: { kind: 'process_failed', error: { message: '进程启动后立即退出（code 1）' }, returnsOnMessage: false },
      },
      { failing: true, failStreak: 3, ...fields },
    );

  it('workerLine：到线排在别的出错文字前面，分组还是「出错」', () => {
    const look = failingWorker();
    expect(workerLine(look, { tasks: [], now: NOW })).toBe('连着失败 3 次，已停止自动拉起');
    expect(stateWords(look)).toBe('出错');
  });

  it('会话视图的出错说明：几次、最近一次的原因、怎么办', () => {
    expect(workerFailingNote(failingWorker())).toBe(
      '这个 Worker 连着失败了 3 次（最近一次：进程启动后立即退出（code 1）），程序不会再拉它起来。可以让 Coordinator 另开一个 Worker 接手，再归档它。在下面对它说话，它会重新开始。',
    );
    expect(workerFailingNote(failingWorker({ failing: false }))).toBeNull();
  });

  const usage = { usedTokens: 192000, windowTokens: 258000, percent: 73, at: ago(2) };
  const advisor = worker('helper', idle(ago(2)), { fullContext: true, contextUsage: usage });

  it('百分比直接用读数，窗口外的阈值单独显示，更新时间与用量分开', () => {
    expect(workerInfoLine(advisor)).toMatchObject({ percent: 73 });
    expect(workerContextCard(advisor, NOW)).toMatchObject({
      amount: '上下文已用 192,000 token',
      updated: '2 分钟前更新',
      limit: '400K',
      outside: true,
      marker: null,
      rule: expect.stringContaining('窗口容量只有 25.8 万'),
      cache: expect.stringContaining('3 万 token'),
    });
    const configured = { ...advisor, contextSwitch: { tokens: 234567, cacheTokens: 30101 } };
    expect(workerContextCard(configured, NOW)).toMatchObject({
      limit: '234,567',
      rule: expect.stringContaining('超过 23.4567 万 token'),
      cache: expect.stringContaining('3.0101 万 token'),
    });
  });

  it('卡片阈值在窗口内时画刻度，等于窗口时落在末端，只有超出才标窗口外', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 2000000 }), fc.integer({ min: 1, max: 2000000 }), (tokens, size) => {
        for (const windowTokens of [size, tokens, 0, null]) {
          const row = {
            ...advisor,
            contextUsage: { ...usage, windowTokens },
            contextSwitch: { tokens, cacheTokens: 30000 },
          };
          const card = workerContextCard(row, NOW);
          expect(card.outside).toBe(!!windowTokens && tokens > windowTokens);
          expect(card.marker).toBe(windowTokens && tokens <= windowTokens ? (tokens / windowTokens) * 100 : null);
        }
      }),
      { seed: 20261220 },
    );
  });

  it('只有 token 数或没有读数时保留阈值，不猜窗口和百分比', () => {
    const partial = { ...advisor, contextUsage: { ...usage, percent: null, windowTokens: null } };
    expect(workerInfoLine(partial).percent).toBeNull();
    expect(workerContextCard(partial, NOW)).toMatchObject({
      amount: '上下文已用 192,000 token',
      percent: null,
      limit: '400K',
      outside: false,
    });
    expect(workerContextCard({ ...advisor, contextUsage: null }, NOW)).toMatchObject({
      amount: '暂时没有读数',
      updated: '',
      percent: null,
      marker: null,
      limit: '400K',
      outside: false,
    });
    const plain = worker('helper', idle(ago(2)));
    expect(workerInfoLine(plain).percent).toBeNull();
    expect(workerContextCard(plain, NOW)).toMatchObject({
      limit: null,
      rule: expect.stringContaining('不会因为上下文用量'),
    });
  });

  it('仅服务端预告会换时显示去向，区分派活、直聊和手动操作', () => {
    const over = { ...advisor, contextUsage: { ...usage, usedTokens: 470000, windowTokens: 1000000 } };
    expect(workerContextCard(over, NOW)).toMatchObject({ notice: '', request: '', marker: 40 });
    const predicted = { ...over, nextInputSwitch: 'tokens' as const };
    expect(workerContextCard(predicted, NOW)).toMatchObject({
      notice: '下次派活或 @ 时换会话，直聊继续用当前会话。',
      rule: expect.stringContaining('@helper'),
    });
    const cache = workerContextCard({ ...over, nextInputSwitch: 'cache_expired' }, NOW);
    expect(cache.notice).toContain('缓存已过期，下一条消息');
    expect(cache.cache).toContain('直接说');
    const requested = workerContextCard({ ...over, nextInputSwitch: 'requested', switchRequested: true }, NOW);
    expect(requested).toMatchObject({ notice: '', request: '已要求换会话。下一条消息会带着简报进入新会话。' });
    const busy = { ...over, switchRequested: true, state: working(ago(2)) };
    expect(workerContextCard(busy, NOW).request).toContain('这一轮');
    expect(workerContextCard({ ...busy, nextInputSwitch: 'dead' }, NOW)).toMatchObject({
      notice: expect.stringContaining('不能用'),
      request: '',
    });
  });

  it('归档和连着失败时仍显示用量，只在详情解释限制', () => {
    const row = { ...advisor, contextUsage: { ...usage, windowTokens: 1000000 }, switchRequested: true };
    for (const blocked of [
      { ...row, status: 'archived' as const },
      { ...row, failing: true },
    ]) {
      expect(workerContextCard(blocked, NOW)).toMatchObject({
        percent: 73,
        marker: null,
        limit: null,
        outside: false,
        notice: '',
        request: '',
        cache: '',
        rule: expect.stringContaining(blocked.failing ? '连着失败' : '重新启用'),
      });
    }
  });

  it('手动换会话只给 active、还没要求过的 advisor', () => {
    expect(canSwitchWorker(worker('helper', idle(ago(3)), { role: 'custom', fullContext: true }))).toBe(true);
    expect(
      canSwitchWorker(worker('helper', idle(ago(3)), { role: 'advisor', fullContext: true, switchRequested: true })),
    ).toBe(false);
    expect(
      canSwitchWorker(worker('helper', idle(ago(3)), { role: 'advisor', fullContext: true, status: 'archived' })),
    ).toBe(false);
    expect(canSwitchWorker(worker('builder', idle(ago(3)), { role: 'advisor', fullContext: false }))).toBe(false);
  });

  it('连着失败到线的 advisor：不给换会话，要求过的也不说下一条话生效（sendToWorker 回 worker_failing）', () => {
    const stuck = (switchRequested: boolean) =>
      failingWorker({ name: 'helper', role: 'advisor', fullContext: true, switchRequested, nextInputSwitch: null });
    // Failed first, then clicked: no button.
    expect(canSwitchWorker(stuck(false))).toBe(false);
    // Asked first, then failed: what its next input does is the failing note's, not a switch.
    expect(workerContextCard(stuck(true), NOW).request).toBe('');
    expect(workerFailingNote(stuck(true))).toContain('程序不会再拉它起来');
    const busy = worker('helper', working(ago(3)), {
      role: 'advisor',
      fullContext: true,
      switchRequested: true,
      failing: true,
      failStreak: 3,
    });
    expect(workerContextCard(busy, NOW).request).toBe('');
  });

  it('会话下拉：被换掉的那一条写原因，当前的写「当前」，归档时结束的不写', () => {
    const held = (n: number, endedReason: WorkerView['sessions'][number]['endedReason']) => ({
      n,
      id: `as_${n}`,
      startedAt: ago(30),
      endedAt: endedReason ? ago(10) : null,
      endedReason,
    });
    expect(workerSessionOption(held(1, 'tokens'), 'as_2')).toBe('会话 1 · 已换（上下文用得多了）');
    expect(workerSessionOption(held(1, 'dead'), 'as_2')).toBe('会话 1 · 已换（原来那条会话不能用了）');
    expect(workerSessionOption(held(2, null), 'as_2')).toBe('会话 2（当前）');
    expect(workerSessionOption({ ...held(3, null), endedAt: ago(1) }, null)).toBe('会话 3');
  });
});

describe('直接谈（直通这一批）', () => {
  const talking = (fields: Parameters<typeof worker>[2] = {}) =>
    worker(
      'builder',
      { state: 'waiting_user', waitingFor: 'conversation', reason: null, since: ago(4) },
      { takeover: { since: ago(4), talked: true }, ...fields },
    );
  const askedFor = worker('helper', { state: 'waiting_user', waitingFor: 'question', reason: null, since: ago(6) });

  it('分组「等你」装着两种来由；会话头部的说法按来由分开', () => {
    expect(workerGroups([talking(), askedFor]).map((group) => [group.label, group.workers.map((w) => w.name)])).toEqual(
      [['等你', ['builder', 'helper']]],
    );
    expect(stateWords(askedFor)).toBe('等你回答');
    expect(stateWords(talking())).toBe('等你接着说，或者交回 Coordinator');
  });

  it('workerLine：它交的文件等你审阅时写是哪个；替它问的问题在前', () => {
    const reviewed = worker('helper', { state: 'waiting_user', waitingFor: 'review', reason: null, since: ago(6) });
    const review = '等你审阅它交的 A5-1';
    expect(workerLine(reviewed, { tasks: [], review, now: NOW })).toBe(review);
    expect(stateWords(reviewed)).toBe('等你审阅');
    const q = question(3, '用哪个库？', { forWorker: 'helper' });
    expect(workerLine(reviewed, { tasks: [], questions: [q], review, now: NOW })).toBe('Q3 用哪个库？');
    // At work on something else, the step it is on says more.
    const busy = worker('helper', working(ago(1)), { activity: { text: 'Read a.ts', since: ago(1) } });
    expect(workerLine(busy, { tasks: [], review, now: NOW })).toMatchObject({ tool: 'Read' });
  });

  it('workerLine：直接谈还没交回；有替它问的问题时写问题', () => {
    expect(workerLine(talking(), { tasks: [], now: NOW })).toBe('你已接管，等你接着说');
    const q = question(3, '用哪个库？', { forWorker: 'builder' });
    expect(workerLine(talking(), { tasks: [], questions: [q], now: NOW })).toBe('Q3 用哪个库？');
    // Words said while it works: the step it is on.
    const busy = worker('builder', working(ago(1)), {
      takeover: { since: ago(4), talked: true },
      activity: { text: 'Read a.ts', since: ago(1) },
    });
    expect(workerLine(busy, { tasks: [], now: NOW })).toEqual({ tool: 'Read', detail: 'a.ts', span: '1 分钟' });
  });

  it('会话里的输入气泡：没有 origin 的标你直接说的（在下方），简报、交回和检查写在上方，别的不写', () => {
    const items = itemsOf('as_builder');
    const input = (origin?: string) => {
      const item = items.input(ago(1), '话');
      if (origin === undefined) delete item.origin;
      else item.origin = origin;
      return item;
    };
    expect(workerInputNote(input())).toEqual({ text: '你直接说的', place: 'below' });
    expect(workerInputNote(input('coordinator_handback'))).toEqual({ text: '交回时程序发的', place: 'above' });
    expect(workerInputNote(input('coordinator_brief'))).toEqual({
      text: '换会话后的第一条输入：简报加当时要送的话',
      place: 'above',
    });
    expect(workerInputNote(input('coordinator_wait_check'))).toEqual({
      text: '系统让它检查后台任务',
      place: 'above',
    });
    expect(workerInputNote(input('coordinator_router'))).toBeNull();
    expect(workerInputNote(input('coordinator_first_input'))).toBeNull();
  });

  it('手上 Task 小条的第二行：最新一条 note 的谁、多久之前、第一行；没有 note 没有第二行', () => {
    const notes = [
      { by: null, at: ago(30), text: '先看接口' },
      { by: 'builder', at: ago(2), text: '写了一半\n剩下测试' },
    ];
    expect(taskNoteLine(task(4, 'x', { notes }), NOW)).toBe('builder · 2 分钟前 · 写了一半');
    expect(taskNoteLine(task(5, 'x', { notes: [notes[0]!] }), NOW)).toBe('Coordinator · 30 分钟前 · 先看接口');
    expect(taskNoteLine(task(6, 'x'), NOW)).toBeNull();
  });
});

describe('定位收件', () => {
  const make = itemsOf('as_inbox');
  it('同文按时间，优先完整结尾，再找简报', () => {
    const entry = { at: ago(2), content: { text: '完成' } };
    const brief = make.input(ago(2), '简报：完成。');
    const near = make.input(ago(3), '新提示\n完成');
    expect(peerItem(entry, [make.input(ago(9), '旧提示\n完成'), brief, near])).toBe(near);
    expect(peerItem(entry, [brief])).toBe(brief);
    expect(peerItem(entry, [make.text(ago(2), '完成')])).toBeUndefined();
  });

  it('任意开头、重复发送都能按原文和时间认回', () => {
    fc.assert(
      fc.property(fc.array(fc.tuple(fc.string(), fc.string({ minLength: 1 }))), (pairs) => {
        const items = pairs.map(([prefix, text], i) => make.input(ago(i), prefix + '\n' + text));
        pairs.forEach(([, text], i) => expect(peerItem({ at: ago(i), content: { text } }, items)).toBe(items[i]));
      }),
      { seed: 326 },
    );
  });
});
