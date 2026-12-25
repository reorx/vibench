import { describe, expect, it } from '@vibench/test-kit';
import { guideState, type Decisions, type Facts } from '../src/domain/setup-guide/steps.ts';
import { fc } from './support/property.ts';

// 设置向导的七步 (kb/plans/2026-12-17-onboarding/setup-guide.md「什么时候算完成」，第 7 步见
// kb/plans/2026-12-25-install-app/index.md).

const AGENTS = ['claude', 'codex', 'agy'] as const;

const NOTHING: Facts = {
  permissionsGranted: null,
  agents: [],
  coordinatorAgents: ['claude'],
  preferenceFile: 'missing',
  phoneLinked: false,
  projects: 0,
  firstRunDelivered: false,
};
const UNDECIDED: Decisions = { skipped: [], defaultsConfirmedAt: null, appInstalledAt: null, completedAt: null };
const READY: Facts = {
  permissionsGranted: true,
  agents: [{ agent: 'claude', ready: true }],
  coordinatorAgents: ['claude'],
  preferenceFile: 'present',
  phoneLinked: true,
  projects: 1,
  firstRunDelivered: true,
};
const CONFIRMED: Decisions = {
  ...UNDECIDED,
  defaultsConfirmedAt: '2026-12-17T00:00:00.000Z',
  appInstalledAt: '2026-12-25T00:00:00.000Z',
};

const statuses = (facts: Facts, decisions: Decisions) =>
  Object.fromEntries(guideState(facts, decisions).steps.map(({ id, status }) => [id, status]));

describe('guideState', () => {
  it('刚装好：七步都没做，按顺序', () => {
    const state = guideState(NOTHING, UNDECIDED);
    expect(state.steps).toEqual(
      ['permissions', 'agents', 'defaults', 'phone', 'project', 'first_run', 'app'].map((id) => ({
        id,
        status: 'todo',
      })),
    );
    expect(state).toMatchObject({ remaining: 7, complete: false });
  });

  it('全都做到：完成', () => {
    expect(guideState(READY, CONFIRMED)).toMatchObject({ remaining: 0, complete: true });
  });

  it('跳过的授权和手机不算还差的，也不挡完成；后来真的做到了就显示已完成', () => {
    const skipped: Decisions = { ...CONFIRMED, skipped: ['permissions', 'phone'] };
    const facts = { ...READY, permissionsGranted: null, phoneLinked: false };
    expect(statuses(facts, skipped)).toMatchObject({ permissions: 'skipped', phone: 'skipped' });
    expect(guideState(facts, skipped)).toMatchObject({ remaining: 0, complete: true });
    expect(statuses({ ...facts, phoneLinked: true }, skipped)).toMatchObject({ phone: 'done' });
  });

  it('第 7 步：装过或跳过才算完成；跳过以后又装了就显示已完成', () => {
    const left: Decisions = { ...CONFIRMED, appInstalledAt: null };
    expect(guideState(READY, left)).toMatchObject({ remaining: 1, complete: false });
    expect(statuses(READY, left).app).toBe('todo');
    const skipped: Decisions = { ...left, skipped: ['app'] };
    expect(statuses(READY, skipped).app).toBe('skipped');
    expect(guideState(READY, skipped)).toMatchObject({ remaining: 0, complete: true });
    expect(statuses(READY, { ...skipped, appInstalledAt: CONFIRMED.appInstalledAt }).app).toBe('done');
  });

  it('登录的 Agent 还不能运行 Coordinator：第 2 步不算完成', () => {
    const facts: Facts = { ...READY, agents: [{ agent: 'codex', ready: true }] };
    expect(statuses(facts, CONFIRMED).agents).toBe('todo');
    expect(statuses({ ...facts, coordinatorAgents: ['claude', 'codex'] }, CONFIRMED).agents).toBe('done');
  });

  it('只有 Claude API Key（订阅那一条没登录）：第 2 步不算完成', () => {
    expect(statuses({ ...READY, agents: [{ agent: 'claude', ready: false }] }, CONFIRMED).agents).toBe('todo');
  });

  it('第 3 步要点过而且文件在；文件没查到（设备离线）时以点过为准', () => {
    expect(statuses(READY, UNDECIDED).defaults).toBe('todo');
    expect(statuses({ ...READY, preferenceFile: 'missing' }, CONFIRMED).defaults).toBe('todo');
    expect(statuses({ ...READY, preferenceFile: 'unknown' }, CONFIRMED).defaults).toBe('done');
  });
});

const facts: fc.Arbitrary<Facts> = fc.record({
  permissionsGranted: fc.constantFrom(null, true, false),
  agents: fc.uniqueArray(fc.record({ agent: fc.constantFrom(...AGENTS), ready: fc.boolean() }), {
    selector: ({ agent }) => agent,
  }),
  coordinatorAgents: fc.uniqueArray(fc.constantFrom(...AGENTS)),
  preferenceFile: fc.constantFrom('present' as const, 'missing' as const, 'unknown' as const),
  phoneLinked: fc.boolean(),
  projects: fc.nat({ max: 3 }),
  firstRunDelivered: fc.boolean(),
});
const when = fc.constantFrom(null, '2026-12-17T00:00:00.000Z');
// Whatever a stored row holds, required steps included.
const decisions: fc.Arbitrary<Decisions> = fc.record({
  skipped: fc.uniqueArray(
    fc.constantFrom('permissions', 'agents', 'defaults', 'phone', 'project', 'first_run', 'app'),
  ) as fc.Arbitrary<Decisions['skipped']>,
  defaultsConfirmedAt: when,
  appInstalledAt: when,
  completedAt: when,
});

describe('guideState，任何事实和决定', () => {
  it('必需的步骤没满足就绝不算完成，跳过它们无效', () => {
    fc.assert(
      fc.property(facts, decisions, (given, decided) => {
        const state = guideState(given, { ...decided, completedAt: null });
        const runnable = given.agents.some(({ agent, ready }) => ready && given.coordinatorAgents.includes(agent));
        const required = runnable && given.projects > 0 && given.firstRunDelivered && decided.defaultsConfirmedAt;
        if (!required) expect(state.complete).toBe(false);
        for (const { id, status } of state.steps)
          if (!['permissions', 'phone', 'app'].includes(id)) expect(status).not.toBe('skipped');
        // Neither installed nor skipped: something is left, whatever else is there.
        if (!decided.appInstalledAt && !(decided.skipped as readonly string[]).includes('app'))
          expect(state.complete).toBe(false);
        expect(state.complete).toBe(state.remaining === 0);
      }),
    );
  });

  it('完成过以后，事实怎么变都还是完成', () => {
    fc.assert(
      fc.property(facts, decisions, (given, decided) => {
        const state = guideState(given, { ...decided, completedAt: '2026-12-17T00:00:00.000Z' });
        expect(state).toMatchObject({ complete: true, remaining: 0 });
      }),
    );
  });

  it('三家 Agent 互换名字，结果不变', () => {
    const order = fc.shuffledSubarray([...AGENTS], { minLength: 3 });
    fc.assert(
      fc.property(facts, decisions, order, (given, decided, names) => {
        const rename = (agent: (typeof AGENTS)[number]) => names[AGENTS.indexOf(agent)]!;
        const renamed: Facts = {
          ...given,
          agents: given.agents.map(({ agent, ready }) => ({ agent: rename(agent), ready })),
          coordinatorAgents: given.coordinatorAgents.map((agent) => rename(agent as (typeof AGENTS)[number])),
        };
        expect(guideState(renamed, decided)).toEqual(guideState(given, decided));
      }),
    );
  });
});
