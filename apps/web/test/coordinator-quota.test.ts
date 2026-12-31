import { remaining } from '../../../packages/coordinator/src/preference/quota-switch.ts';
import { describe, expect, it } from 'vitest';
import type { CoordinatorDetail, Device, QuotaWindow } from '../src/lib/api/types.ts';
import { coordinatorQuota, quotaAlertRules, quotaAlertsAct, quotaAlertsState } from '../src/lib/coordinator-quota.ts';
import { idle, worker } from '../src/storybook/coordinator/build.ts';
import { routerAt } from '../src/storybook/coordinator/work-demo.ts';
import { agent } from '../src/storybook/scenes/devices.ts';
import { device } from './support/items.ts';

// The button in the work page's head and the panel it opens say the same thing (plan 2026-12-16-topbar-quota B):
// which agents are in use, the number each is down to, how old it is, and what is written in place of one.

const NOW = Date.parse('2026-12-16T10:22:00.000Z');
const HOUR = 3600_000;
const from = (ms: number) => new Date(NOW + ms).toISOString();

function quota(window: string, left: number | null, fields: Partial<QuotaWindow> = {}): QuotaWindow {
  return {
    window,
    status: 'allowed',
    usedPercent: left === null ? null : 100 - left,
    resetsAt: from(100 * HOUR),
    observedAt: from(-20_000),
    expired: false,
    exhausted: left === 0,
    ...fields,
  };
}

const plan = (name: 'claude' | 'codex' | 'agy', label: string, windows: QuotaWindow[], fields = {}) =>
  agent(name, { account: { label: 'r***', plan: label }, quota: { offline: false, windows }, ...fields });
const claude = (...windows: QuotaWindow[]) => plan('claude', 'Claude Ultra', windows);
const codex = (...windows: QuotaWindow[]) => plan('codex', 'prolite', windows);

const FULL = [claude(quota('seven_day', 59), quota('seven_day_overage_included', 67)), codex(quota('codex:10080', 65))];

const OPUS = { agent: 'claude', model: 'claude-opus-5-5', effort: 'high' } as const;
const FABLE = { agent: 'claude', model: 'claude-fable-5-2', effort: 'high' } as const;
const CODEX = { agent: 'codex', model: 'gpt-5.5-codex', effort: 'high' } as const;

interface Scene {
  agents?: Device['agents'];
  router?: CoordinatorDetail['meta']['defaults']['router'];
  session?: { agent: string; model: string | null } | null;
  workers?: CoordinatorDetail['workers'];
  online?: boolean;
  ended?: boolean;
  balanceLowAt?: string | null;
  now?: number;
}

function scene({
  agents = FULL,
  router = OPUS,
  session = router,
  workers = [],
  online = true,
  ended = false,
  balanceLowAt = null,
  now = NOW,
}: Scene = {}) {
  const held = routerAt('idle', from(0), session && { n: 1, id: 'as_router' });
  if (held.session) Object.assign(held.session, { choice: session });
  return coordinatorQuota(
    {
      router: held,
      meta: { defaults: { router, default: router } },
      workers,
    } as unknown as CoordinatorDetail,
    {
      device: { ...device({ name: 'Atlas', online }), agents },
      credentials: { configured: true, keyPreview: null, unreadable: false, balanceLowAt, updatedAt: null },
      ended,
      now,
    },
  );
}

it('单个接手模型参与比较的余额和界面相同', () => {
  for (const [choice, windows] of [
    [OPUS, [quota('five_hour', 53), quota('seven_day_sonnet', 0), quota('seven_day_opus', 22)]],
    [FABLE, [quota('seven_day_overage_included', 0), quota('seven_day', 74)]],
    [CODEX, [quota('codex:300', 96), quota('codex:10080', 80), quota('sol:300', 0)]],
    [{ agent: 'agy', model: 'gemini-helium', effort: null }, [quota('gemini-5h', 99), quota('gemini-weekly', 45)]],
    [OPUS, [quota('seven_day', 0, { resetsAt: from(-1) }), quota('five_hour', null)]],
  ] as const) {
    const agents = [plan(choice.agent, 'plan', [...windows])];
    const shown = scene({ router: choice, agents })!.readings[0]!.left;
    expect(
      remaining(
        choice,
        windows.map((w) => ({ ...w, agent: choice.agent })),
        NOW,
      ),
    ).toBe(shown);
  }
});

const codexWorker = (name = 'builder', fields = {}) =>
  worker(name, idle(from(0)), { ...CODEX, provider: null, ...fields });
const claudeWorker = (name: string, fields = {}) => worker(name, idle(from(0)), fields);
const readings = (options?: Scene) =>
  scene(options)!.readings.map(({ name, kind, left, faded }) => `${name} ${kind} ${left}${faded ? ' 淡' : ''}`);
const shownRows = (options?: Scene) =>
  scene(options)!.agents.map((each) => each.windows.filter((window) => window.shown).map((window) => window.label));

describe('额度提醒的开关', () => {
  const rules = [{ agent: 'claude', below: 5, instructions: '换个模型' }];
  const meta = (quotaAlerts: typeof rules | undefined, on = true) =>
    ({ preference: { quotaAlerts }, features: { quota_alerts: on } }) as unknown as CoordinatorDetail['meta'];

  it('开着能关，关着能打开', () => {
    expect(quotaAlertsState(meta(rules))).toBe('on');
    expect(quotaAlertsState(meta(rules, false))).toBe('off');
    expect([quotaAlertsAct(true), quotaAlertsAct(false)]).toEqual(['关闭额度提醒', '打开额度提醒']);
  });

  it('没有规则、旧的配置快照没有这个键、有配置文件之前开的：没有开关', () => {
    expect(quotaAlertsState(meta([]))).toBeNull();
    expect(quotaAlertsState(meta(undefined, false))).toBeNull();
    expect(quotaAlertsState({ ...meta(rules), preference: null } as CoordinatorDetail['meta'])).toBeNull();
  });

  it('规则的说法：几条用顿号隔开', () => {
    const many = [{ agent: 'claude', below: 20 }, ...rules, { agent: 'codex', below: 10 }];
    expect(quotaAlertRules(many)).toBe('Claude 的 7 天额度低于 20%、Claude 的 7 天额度低于 5%、Codex 的 7 天额度低于 10%');
  });
});

describe('正在用的 Agent', () => {
  it('只有 Router：一个读数；加一个 Codex 的 Worker 就有两个，归档后剩一个', () => {
    expect(readings()).toEqual(['Claude ok 59']);
    expect(readings({ workers: [codexWorker()] })).toEqual(['Claude ok 59', 'Codex ok 65']);
    expect(readings({ workers: [codexWorker('builder', { status: 'archived' })] })).toEqual(['Claude ok 59']);
  });

  it('Router 的排最前，几个会话用同一种只有一个', () => {
    const workers = [claudeWorker('a'), codexWorker('b'), claudeWorker('c')];
    expect(readings({ router: CODEX, workers })).toEqual(['Codex ok 65', 'Claude ok 59']);
    expect(scene({ router: CODEX, workers })!.agents.map((each) => each.who)).toEqual([
      'Coordinator 和 1 个 Worker 在用',
      '2 个 Worker 在用',
    ]);
  });

  it('Router 还没有会话时看设置；有会话时看会话实际用的', () => {
    expect(readings({ router: CODEX, session: null })).toEqual(['Codex ok 65']);
    expect(readings({ router: CODEX, session: OPUS })).toEqual(['Claude ok 59']);
  });

  it('已经 End、设备还没读到：没有按钮', () => {
    expect(scene({ ended: true })).toBeNull();
    expect(
      coordinatorQuota({ workers: [] } as unknown as CoordinatorDetail, { device: undefined, ended: false, now: NOW }),
    ).toBeNull();
  });

  it('Antigravity Worker 显示 Gemini 共用额度', () => {
    const workers = [claudeWorker('a', { agent: 'agy', provider: null, model: 'gemini-3-pro' })];
    const agents = [...FULL, plan('agy', 'Pro', [quota('gemini-weekly', 77), quota('gemini-5h', 96)])];
    expect(readings({ agents, workers })).toEqual(['Claude ok 59', 'Antigravity ok 77']);
    expect(scene({ agents, workers })!.agents.map((each) => each.name)).toContain('Antigravity');
  });
});

describe('按钮上的数字', () => {
  it('模型单独的额度：这里在用那个模型时才比较，加粗的跟着变', () => {
    const agents = [claude(quota('seven_day', 59), quota('seven_day_overage_included', 31), quota('seven_day_opus', 7))];
    const sonnet = { ...OPUS, model: 'claude-sonnet-5-5' };
    expect(readings({ agents, router: sonnet })).toEqual(['Claude ok 59']);
    expect(readings({ agents, router: FABLE })).toEqual(['Claude ok 31']);
    expect(shownRows({ agents, router: FABLE })).toEqual([['7 天 · Fable']]);
    expect(readings({ agents, router: sonnet, workers: [claudeWorker('a', OPUS)] })).toEqual(['Claude low 7']);
    // An archived Worker's model no longer counts.
    expect(
      readings({ agents, router: sonnet, workers: [claudeWorker('a', { ...OPUS, status: 'archived' })] }),
    ).toEqual(['Claude ok 59']);
  });

  it('快用完、用完了、没有数据', () => {
    const of = (...windows: QuotaWindow[]) => {
      const [first] = scene({ agents: [claude(...windows)] })!.agents;
      return [...readings({ agents: [claude(...windows)] }), first!.state?.text ?? null];
    };
    expect(of(quota('seven_day', 8))).toEqual(['Claude low 8', '快用完']);
    expect(of(quota('seven_day', 40, { status: 'allowed_warning' }))).toEqual(['Claude low 40', '快用完']);
    expect(of(quota('seven_day', 0))).toEqual(['Claude out 0', '用完了']);
    expect(of()).toEqual(['Claude none null', null]);
    expect(of(quota('seven_day', 59, { resetsAt: from(-1) }))).toEqual(['Claude none null', null]);
    expect(of(quota('seven_day', null))).toEqual(['Claude none null', null]);
    // A window that only says it exists does not hide the one with a number.
    expect(of(quota('five_hour', null), quota('seven_day', 59))).toEqual(['Claude ok 59', null]);
  });

  it('到重置时间，不用等推送就变成没有数据', () => {
    const agents = [claude(quota('seven_day', 59, { resetsAt: from(60_000) }))];
    expect(readings({ agents, now: NOW + 59_999 })).toEqual(['Claude ok 59']);
    expect(readings({ agents, now: NOW + 60_000 })).toEqual(['Claude none null']);
  });

  it('旧不旧看显示的那个窗口；快用完和用完了的不变淡；离线的都变淡', () => {
    const old = { observedAt: from(-HOUR - 1) };
    const agents = (...windows: QuotaWindow[]) => ({ agents: [claude(...windows)] });
    expect(readings(agents(quota('seven_day', 59, old)))).toEqual(['Claude ok 59 淡']);
    expect(readings(agents(quota('seven_day', 59, { observedAt: from(-HOUR) })))).toEqual(['Claude ok 59']);
    expect(readings(agents(quota('seven_day', 8, old)))).toEqual(['Claude low 8']);
    expect(readings(agents(quota('seven_day', 0, old)))).toEqual(['Claude out 0']);
    const fableOld = agents(quota('seven_day', 59), quota('seven_day_overage_included', 31, old));
    expect(readings(fableOld)).toEqual(['Claude ok 59']);
    expect(readings({ ...fableOld, router: FABLE })).toEqual(['Claude ok 31 淡']);
    expect(readings({ online: false })).toEqual(['Claude ok 59 淡']);
  });

  it('读屏听得到变淡和颜色的意思', () => {
    const agents = [
      claude(quota('seven_day', 8)),
      codex(quota('codex:10080', 65, { observedAt: from(-2 * HOUR) })),
    ];
    const workers = [codexWorker()];
    expect(scene({ agents, workers })!.spoken).toBe('剩余额度：Claude 8%（快用完），Codex 65%（2 小时前更新）');
    expect(scene({ agents: [claude()] })!.spoken).toBe('剩余额度：Claude 没有数据');
    expect(scene({ online: false })!.spoken).toMatch(/^剩余额度（Atlas 离线）：Claude 59%（.*\d\d:\d\d 更新）$/);
  });

  // The rule for any windows: the least left of those that count and were not reset, and its row in bold.
  it('任意几个窗口：按钮上的是适用、没过期的里面剩得最少的，就是加粗的那一行', () => {
    const keys = ['five_hour', 'seven_day', 'seven_day_overage_included', 'seven_day_opus', 'seven_day_sonnet'];
    const models: Record<string, string> = {
      seven_day_overage_included: 'fable',
      seven_day_opus: 'opus',
      seven_day_sonnet: 'sonnet',
    };
    let state = 20261216;
    const random = () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 2 ** 32;
    };
    for (let round = 0; round < 500; round += 1) {
      const windows = keys
        .filter(() => random() < 0.7)
        .map((key) =>
          quota(key, random() < 0.15 ? null : Math.floor(random() * 101), {
            resetsAt: from((random() - 0.3) * 10 * HOUR),
            observedAt: from(-random() * 3 * HOUR),
          }),
        );
      const router = [OPUS, FABLE, { ...OPUS, model: 'sonnet' }, { ...OPUS, model: null }][Math.floor(random() * 4)]!;
      const lefts = windows
        .filter((window) => Date.parse(window.resetsAt!) > NOW && window.usedPercent !== null)
        .filter((window) => !models[window.window] || router.model?.includes(models[window.window]!))
        .map((window) => 100 - window.usedPercent!);
      const shown = scene({ agents: [claude(...windows)], router })!;
      const bold = shown.agents[0]!.windows.filter((window) => window.shown);
      expect(shown.readings[0]!.left, `round ${round}`).toBe(lefts.length ? Math.min(...lefts) : null);
      expect(bold.map((window) => window.left), `round ${round}`).toEqual(lefts.length ? [Math.min(...lefts)] : []);
    }
  });
});

describe('面板', () => {
  it('列出所有装好并登录的 Agent，在用的在前；没在用的不加粗', () => {
    const shown = scene({ router: CODEX })!;
    expect(shown.agents.map(({ name, plan, who, updated }) => [name, plan, who, updated])).toEqual([
      ['Codex', 'Pro Lite', 'Coordinator 在用', '刚刚更新'],
      ['Claude', 'Ultra', '这个 Coordinator 没有在用', '刚刚更新'],
    ]);
    expect(shownRows({ router: CODEX })).toEqual([['7 天'], []]);
    const out = plan('claude', 'Claude Ultra', [quota('seven_day', 59)], { authenticated: false });
    expect(scene({ router: CODEX, agents: [FULL[1]!, out] })!.agents.map((each) => each.name)).toEqual(['Codex']);
  });

  it('超过 1 小时：说这之后用掉的没算进来；用完了的、离线的、没有数字的不说', () => {
    const missing = (windows: QuotaWindow[], options: Scene = {}) =>
      scene({ agents: [claude(...windows)], ...options })!.agents[0]!.missing;
    const old = { observedAt: from(-2 * HOUR) };
    const said = '这之后在别处（如终端）用掉的没算进来，实际可能更少';
    expect(missing([quota('seven_day', 59)])).toBeNull();
    expect(missing([quota('seven_day', 59, old)])).toBe(said);
    expect(missing([quota('seven_day', 8, old)])).toBe(said);
    expect(missing([quota('seven_day', 0, old)])).toBeNull();
    expect(missing([quota('seven_day', 59, old)], { online: false })).toBeNull();
    expect(missing([quota('seven_day', 59, { ...old, resetsAt: from(-HOUR) })])).toBeNull();
    // Only one row is old: its own words say so.
    expect(missing([quota('seven_day', 59), quota('seven_day_opus', 40, old)])).toBeNull();
  });

  it('从来没收到过', () => {
    expect(scene({ agents: [FULL[0]!, codex()], workers: [codexWorker()] })!.agents[1]).toMatchObject({
      text: '还没有收到过数字，不代表用完了。Codex 回复一次后就有',
      updated: null,
      windows: [],
    });
  });

  it('用 Claude API：没有圆环，余额不足要说；和订阅混着用时显示订阅的', () => {
    const api = { ...OPUS, provider: 'api' } as const;
    expect(readings({ router: api })).toEqual(['Claude api null']);
    expect(scene({ router: api })!.agents[0]).toMatchObject({
      plan: 'API',
      state: null,
      text: '按量计费，没有订阅额度',
      windows: [],
    });
    const poor = scene({ router: api, balanceLowAt: from(-HOUR) })!;
    expect(poor.readings[0]!.kind).toBe('poor');
    expect(poor.spoken).toBe('剩余额度：Claude API 余额不足');
    expect(poor.agents[0]).toMatchObject({
      state: { tone: 'low', text: '余额不足' },
      text: '按量计费，没有订阅额度。最近一次调用返回余额不足',
    });
    const mixed = { router: api, workers: [claudeWorker('a'), claudeWorker('b')] };
    expect(readings(mixed)).toEqual(['Claude ok 59']);
    expect(scene(mixed)!.agents[0]!.who).toBe('2 个 Worker 在用，另有 Coordinator 用 Claude API');
  });
});
