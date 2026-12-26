import { expect, it } from '@vibench/test-kit';
import { loadConfig } from '../src/config.ts';
import { startTestServer } from './support/harness.ts';

const config = (value?: string) => loadConfig({ VIBENCH_AGENT_KEY: 'test', VIBENCH_COORDINATOR_LIMITS: value });

it('leaves the package defaults in effect when the variable is unset or empty', () => {
  expect(config().coordinatorLimits).toBeUndefined();
  expect(config('').coordinatorLimits).toBeUndefined();
});

it('accepts all coordinator overrides as numbers and keeps the original units', () => {
  const limits = {
    contextLimit: 90_000,
    advisorCacheContextLimit: 10_000,
    briefRecentEntries: 8,
    briefBudgetChars: 10_000,
    routerTurnTimeoutMs: 15_000,
    uncertainGraceMs: 500,
    workerFailureCap: 2,
    stallSilentMs: 9_000,
    stallTurnMs: 30_000,
    waitCheckMs: 60_000,
    waitRepeatMs: 90_000,
    taskCheckMs: 61_000,
    flagCheckMs: 64_000,
    fileCheckMs: 67_000,
    quotaAlertEveryMs: 10_000,
    muteTaskMaxMs: 62_000,
    muteFlagMaxMs: 63_000,
    worktreeRecycleMs: 65_000,
    worktreeLookMs: 66_000,
    idleRemindMs: 13_000,
    interruptHoldMs: 20_000,
    interruptGraceMs: 5_000,
    conversationIdleMs: 29_000,
    questionRemindMs: 17_000,
    deputyJudgeMs: 20_000,
    quietMs: 700.5,
    noticeGraceMs: 0,
    noticePresenceMs: 60_000,
    noticeConfirmMs: 75_000,
    backoffCapMs: 23_000,
    clockEveryMs: 0,
  };
  expect(config(JSON.stringify(limits)).coordinatorLimits).toEqual(limits);
});

it.each([
  [JSON.stringify({ ['switch' + 'Tokens']: 90000 }), /switch.*Tokens/],
  ['{"truncateLimit":100}', /truncateLimit/],
  ['{"stallSilentMs":"1000"}', /stallSilentMs/],
  ['{"quietMs":1e1000}', /quietMs/],
  ['[1,2]', /VIBENCH_COORDINATOR_LIMITS/],
  ['{', /VIBENCH_COORDINATOR_LIMITS/],
])('rejects a malformed override at config load (%s)', (value, error) => {
  expect(() => config(value)).toThrow(error);
});

it.each([
  ['{"idleRemindMs":0}', /idleRemindMs/],
  ['{"conversationIdleMs":0}', /conversationIdleMs/],
  ['{"interruptHoldMs":0}', /interruptHoldMs/],
  ['{"interruptGraceMs":0}', /interruptGraceMs/],
  ['{"waitCheckMs":0}', /waitCheckMs/],
  ['{"taskCheckMs":0}', /taskCheckMs/],
  ['{"flagCheckMs":0}', /flagCheckMs/],
  ['{"fileCheckMs":0}', /fileCheckMs/],
  ['{"quotaAlertEveryMs":0}', /quotaAlertEveryMs/],
  ['{"worktreeRecycleMs":0}', /worktreeRecycleMs/],
  ['{"clockEveryMs":-1}', /clockEveryMs/],
  ['{"workerFailureCap":1.5}', /workerFailureCap/],
  ['{"advisorCacheContextLimit":300000}', /advisorCacheContextLimit.*contextLimit/],
])('rejects an override that fails package validation at startup (%s)', async (value, error) => {
  const { coordinatorLimits } = config(value);
  await expect(startTestServer({ coordinatorLimits })).rejects.toThrow(error);
});
