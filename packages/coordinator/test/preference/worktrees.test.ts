import { describe, expect, it } from '@vibench/test-kit';
import { BUILTIN_PREFERENCE_YAML } from '../../../prompts/src/coordinator/builtin-preference.ts';
import { effectivePreference } from '../../src/preference/effective.ts';
import { parsePreference } from '../../src/preference/parse.ts';
import { FakeDeviceFiles } from '../support/files.ts';
import { seam } from '../support/world.ts';

// `worktrees` of coordinator.yaml (kb/plans/2026-12-25-coordinator-worktrees.md「数据变动」): how long a worktree nobody uses
// stays. Read, refused with the line, in the snapshot, read again on reload, and not the Router's to change.

const catalog = { claude: { sonnet: [], haiku: [] }, codex: false } as const;
const DAY = 86_400_000;

describe('worktrees in the file', () => {
  it.each([
    ['1h', DAY / 24],
    ['36h', 1.5 * DAY],
    ['90d', 90 * DAY],
  ])('reads %s', (text, ms) => {
    const { data, problems } = parsePreference(`worktrees: {recycle_after: ${text}}`);
    expect(problems).toEqual([]);
    const file = { scope: 'project' as const, path: 'p', state: 'ok' as const, problems: [], data };
    const read = effectivePreference([file], { builtin: BUILTIN_PREFERENCE_YAML, catalog, appliedAt: 'today' });
    expect(read.worktrees).toEqual({ recycleAfterMs: ms });
  });

  it('without it, or without its time, the default holds', () => {
    for (const text of ['guidelines: ok', 'worktrees: {}']) {
      const { data } = parsePreference(text);
      const file = { scope: 'global' as const, path: 'p', state: 'ok' as const, problems: [], data };
      const read = effectivePreference([file], { builtin: BUILTIN_PREFERENCE_YAML, catalog, appliedAt: 'today' });
      expect(read.worktrees).toEqual({ recycleAfterMs: null });
    }
  });

  it.each([
    ['too short', '59m', '1h 到 90d'],
    ['too long', '91d', '1h 到 90d'],
    ['no unit', '7', '写成数字加单位'],
    ['a word', 'never', '写成数字加单位'],
  ])('refuses %s, with its line', (_, text, words) => {
    const { data, problems } = parsePreference(`guidelines: ok\nworktrees:\n  recycle_after: ${text}`);
    expect(data).toBeNull();
    expect(problems).toMatchObject([{ line: 3, message: expect.stringContaining(words) }]);
    expect(problems[0]!.message).toContain('worktrees.recycle_after');
  });

  it('warns of a key it does not have, and is used all the same', () => {
    const { data, problems } = parsePreference('worktrees: {recycle_after: 2d, root: /tmp}');
    expect(data?.worktrees?.recycle_after).toBe('2d');
    expect(problems).toMatchObject([{ warning: true, message: expect.stringContaining('worktrees.root') }]);
  });
});

it('of an open Coordinator it is the user’s: kept by the Router’s changes, refused in them, read again on reload', async () => {
  const path = '/home/.agents/coordinator.yaml';
  const files = new FakeDeviceFiles();
  files.write(path, 'coordinator: {models: [sonnet]}\nworktrees: {recycle_after: 2d}');
  const w = await seam({ deviceFiles: files, deviceHome: '/home' });
  w.host.agentCatalog = () => catalog;
  const target = { hostTag: 'test', createdBy: 'user-1', deviceId: 'mac', cwd: '/work/app' };
  const id = w.create(await w.coordinators.preparePreference(target, 'subscription', undefined));
  w.say(id, 'go');
  await w.settle();
  await w.started(id);
  const set = (args: unknown) =>
    w.coordinators.callToolAsync({ coordinatorId: id, sessionId: w.current(id) }, 'set_preference', args);
  const recycleAfter = () => w.coordinator(id).preference?.worktrees?.recycleAfterMs;
  expect(await set({ worker: { models: ['opus'] } })).toMatchObject({ ok: true });
  expect(recycleAfter()).toBe(2 * DAY);
  expect(await set({ worktrees: { recycle_after: '1h' } })).toMatchObject({
    ok: false,
    reason: expect.stringContaining('worktrees'),
  });
  files.write(path, 'coordinator: {models: [sonnet]}');
  expect(await set({ reload: true })).toMatchObject({ ok: true });
  expect(recycleAfter()).toBeNull();
});
