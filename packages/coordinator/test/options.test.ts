import { describe, expect, it } from '@vibench/test-kit';
import { MAX_SPAN_MS, makeCtx } from '../src/context.ts';
import { createCoordinators, type CoordinatorsHost } from '../src/index.ts';
import { memoryDb } from './support/db.ts';
import { ScriptedRouter } from './support/scripted-router.ts';

const make = (host: CoordinatorsHost) => createCoordinators(host, { router: new ScriptedRouter().factory });

// The thresholds of 10a (kb/plans/coordinator/clocks-and-recovery.md「选项」): the host gives them or the
// defaults hold; checked when the package is made, so a wrong one never reaches a clock.

async function host(options: Partial<CoordinatorsHost> = {}): Promise<CoordinatorsHost> {
  const { db } = await memoryDb();
  return {
    db,
    now: () => new Date('2026-12-11T00:00:00.000Z'),
    timeZone: () => 'UTC',
    random: () => 0.5,
    newId: () => 'crd_1',
    routerDir: () => '/vb/router',
    claudeRuntime: () => undefined,
    ...options,
  };
}

describe('the options of 10a', () => {
  it('have their defaults', async () => {
    expect(makeCtx(await host()).limits).toMatchObject({
      contextLimit: 300_000,
      advisorContextLimit: 400_000,
      advisorCacheContextLimit: 30_000,
      briefRecentEntries: 30,
      briefBudgetChars: 40_000,
      routerTurnTimeoutMs: 30 * 60_000,
      uncertainGraceMs: 60_000,
      workerFailureCap: 3,
    });
  });

  it('take what the host gives', async () => {
    const given = {
      contextLimit: 50_000,
      advisorCacheContextLimit: 10_000,
      briefRecentEntries: 5,
      briefBudgetChars: 1_000,
      routerTurnTimeoutMs: 1_000,
      uncertainGraceMs: 500,
      workerFailureCap: 1,
    };
    const made = await host(given);
    expect(makeCtx(made).limits).toMatchObject(given);
    expect(makeCtx(made).limits.advisorContextLimit).toBe(given.contextLimit);
    const api = make(made);
    expect(api.routerContextLimit({ preference: null }, null)).toEqual({ defaultTokens: 50_000, tokens: 50_000, overrideTokens: null });
    expect(api.routerContextLimit({ preference: null }, 50_000)).toEqual({ defaultTokens: 50_000, tokens: 50_000, overrideTokens: 50_000 });
    expect(api.routerContextLimit({ preference: null }, 1_000).tokens).toBe(1_000);
    api.close();
    expect(() => make(made).close()).not.toThrow();
  });

  it('turn away a value that is not a positive number, and a cache threshold not below the other', async () => {
    for (const [name, value] of [
      ['contextLimit', 0],
      ['advisorCacheContextLimit', -1],
      ['briefRecentEntries', 1.5],
      ['briefBudgetChars', Number.NaN],
      ['routerTurnTimeoutMs', 0],
      ['uncertainGraceMs', Number.POSITIVE_INFINITY],
      ['workerFailureCap', 0],
    ] as const) {
      const made = await host({ [name]: value });
      expect(() => make(made), name).toThrow(new RegExp(name));
    }
    for (const cache of [300_000, 400_000]) {
      const made = await host({ advisorCacheContextLimit: cache });
      expect(() => make(made)).toThrow(/advisorCacheContextLimit .*contextLimit/);
    }
    const made = await host({ contextLimit: 20_000 });
    expect(() => make(made)).toThrow(/advisorCacheContextLimit .*contextLimit/);
  });
});

describe('the options of 10b', () => {
  it('have their defaults', async () => {
    expect(makeCtx(await host()).limits).toMatchObject({
      stallSilentMs: 12 * 60_000,
      stallTurnMs: 60 * 60_000,
      waitCheckMs: 20 * 60_000,
      waitRepeatMs: 30 * 60_000,
      idleRemindMs: 10 * 60_000,
      conversationIdleMs: 30 * 60_000,
      questionRemindMs: 10 * 60_000,
      noticeGraceMs: 5000,
      noticePresenceMs: 60000,
      noticeConfirmMs: 60000,
      quietMs: 8 * 60_000,
      taskCheckMs: 20 * 60_000,
      flagCheckMs: 3 * 60 * 60_000,
      fileCheckMs: 60 * 60_000,
      muteTaskMaxMs: 24 * 60 * 60_000,
      muteFlagMaxMs: 7 * 24 * 60 * 60_000,
      backoffCapMs: 24 * 60 * 60_000,
      clockEveryMs: 5_000,
    });
  });

  it('take what the host gives, clockEveryMs 0 among them (a round at every tick)', async () => {
    const given = {
      stallSilentMs: 90_000,
      stallTurnMs: 1.5,
      waitCheckMs: 60_000,
      waitRepeatMs: 120_000,
      idleRemindMs: 60_000,
      questionRemindMs: 60_000,
      noticeGraceMs: 0,
      noticePresenceMs: 1000,
      noticeConfirmMs: 2000,
      quietMs: 90_000,
      taskCheckMs: 60_000,
      flagCheckMs: 90_000,
      fileCheckMs: 100_000,
      muteTaskMaxMs: 120_000,
      muteFlagMaxMs: 180_000,
      backoffCapMs: 120_000,
      clockEveryMs: 0,
    };
    const made = await host(given);
    expect(makeCtx(made).limits).toMatchObject(given);
    expect(() => make(made).close()).not.toThrow();
  });

  it('turn away a span that is not a positive number, and a clockEveryMs below 0', async () => {
    for (const [name, value] of [
      ['stallSilentMs', 0],
      ['stallTurnMs', -1],
      ['waitCheckMs', 0],
      ['waitRepeatMs', Number.NaN],
      ['idleRemindMs', Number.NaN],
      ['questionRemindMs', Number.POSITIVE_INFINITY],
      ['noticeGraceMs', -1],
      ['noticePresenceMs', 0],
      ['noticeConfirmMs', 0],
      ['quietMs', 0],
      ['taskCheckMs', 0],
      ['flagCheckMs', 0],
      ['fileCheckMs', 0],
      ['muteTaskMaxMs', -1],
      ['muteFlagMaxMs', Number.NaN],
      ['backoffCapMs', -60_000],
      ['clockEveryMs', -1],
      ['clockEveryMs', Number.NaN],
    ] as const) {
      const made = await host({ [name]: value });
      expect(() => make(made), name).toThrow(new RegExp(name));
    }
  });

  it('turn away a span longer than MAX_SPAN_MS (no date past it), and take one of exactly that', async () => {
    const spans = [
      'routerTurnTimeoutMs',
      'uncertainGraceMs',
      'stallSilentMs',
      'stallTurnMs',
      'waitCheckMs',
      'waitRepeatMs',
      'idleRemindMs',
      'conversationIdleMs',
      'questionRemindMs',
      'noticeGraceMs',
      'noticePresenceMs',
      'noticeConfirmMs',
      'quietMs',
      'taskCheckMs',
      'flagCheckMs',
      'fileCheckMs',
      'muteTaskMaxMs',
      'muteFlagMaxMs',
      'backoffCapMs',
    ] as const;
    for (const name of spans) {
      for (const value of [MAX_SPAN_MS + 1, Number.MAX_SAFE_INTEGER]) {
        const made = await host({ [name]: value });
        expect(() => make(made), name).toThrow(new RegExp(`${name} must be at most`));
      }
      const made = await host({ [name]: MAX_SPAN_MS });
      expect(makeCtx(made).limits[name]).toBe(MAX_SPAN_MS);
    }
  });
});
