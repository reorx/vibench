import { describe, expect, it } from '@vibench/test-kit';
import { BUILTIN_PREFERENCE_YAML } from '../../../prompts/src/coordinator/builtin-preference.ts';
import { effectivePreference } from '../../src/preference/effective.ts';
import { parsePreference } from '../../src/preference/parse.ts';
import { updateCoordinator } from '../../src/store.ts';
import { FakeDeviceFiles } from '../support/files.ts';
import { seam } from '../support/world.ts';

// `quota_alerts` of coordinator.yaml (kb/plans/2026-12-23-quota-alert.md, acceptance criteria 1 and 11): read, refused
// with the line, in the snapshot, read again on reload, and not the Router's to change.

const catalog = { claude: { sonnet: [], haiku: [] }, codex: false } as const;
const FILE = `coordinator: {models: [sonnet]}
quota_alerts:
  - agent: claude
    below: 5
    instructions: |
      Open no new Worker on Opus.
        Keep this line's spaces.
  - {agent: claude, below: 20, instructions: Use less of Fable.}
`;
const RULES = [
  { agent: 'claude', below: 5, instructions: "Open no new Worker on Opus.\n  Keep this line's spaces.\n" },
  { agent: 'claude', below: 20, instructions: 'Use less of Fable.' },
];

describe('quota_alerts in the file', () => {
  it('reads the rules, their words unchanged', () => {
    const { data, problems } = parsePreference(FILE);
    expect(problems).toEqual([]);
    expect(data?.quota_alerts).toEqual(RULES as NonNullable<typeof data>['quota_alerts']);
  });

  const rule = (...lines: string[]) =>
    ['quota_alerts:', '  - agent: claude', '    below: 5', '    instructions: ok', ...lines].join('\n');
  const one = (fields: string) => `quota_alerts:\n  - {${fields}}`;
  it.each([
    ['no instructions', one('agent: claude, below: 5'), 2, 'instructions'],
    ['blank instructions', one('agent: claude, below: 5, instructions: "  "'), 2, 'instructions'],
    ['instructions too long', one(`agent: claude, below: 5, instructions: ${'x'.repeat(2001)}`), 2, '2000'],
    ['below 0', 'quota_alerts:\n  - agent: claude\n    below: 0\n    instructions: ok', 3, '1 到 99'],
    ['below 100', one('agent: claude, below: 100, instructions: ok'), 2, '1 到 99'],
    ['below 4.5', one('agent: claude, below: 4.5, instructions: ok'), 2, '1 到 99'],
    ['no below', one('agent: claude, instructions: ok'), 2, '1 到 99'],
    [
      'an unknown agent',
      'quota_alerts:\n  - below: 5\n    agent: gemini\n    instructions: ok',
      3,
      'claude、codex 或 agy',
    ],
    ['a key it does not have', rule('    window: five_hour'), 5, 'quota_alerts.0.window'],
    ['the same line twice', rule('  - agent: claude', '    below: 5', '    instructions: other'), 6, '重复'],
    ['not a list', 'quota_alerts: {agent: claude}', 1, 'quota_alerts'],
    [
      'eleven rules',
      `quota_alerts:\n${Array.from({ length: 11 }, (_, i) => `  - {agent: codex, below: ${i + 1}, instructions: ok}`).join('\n')}`,
      1,
      '10',
    ],
  ])('refuses %s, with its line', (_, text, line, words) => {
    const { data, problems } = parsePreference(text);
    expect(data).toBeNull();
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({ line, message: expect.stringContaining(words) });
  });

  it('takes the same line for two agents, and two lines for one', () => {
    const rules = [
      ['claude', 5],
      ['codex', 5],
      ['agy', 99],
      ['claude', 1],
    ].map(([agent, below]) => `  - {agent: ${agent}, below: ${below}, instructions: ok}`);
    expect(parsePreference(['quota_alerts:', ...rules].join('\n')).data?.quota_alerts).toHaveLength(4);
  });

  it('goes into the snapshot from the file that is used, and from no other', () => {
    const file = (scope: 'project' | 'global', text: string) => {
      const { data } = parsePreference(text);
      return { scope, path: scope, state: 'ok' as const, problems: [], data };
    };
    const rules = (...files: ReturnType<typeof file>[]) =>
      effectivePreference(files, { builtin: BUILTIN_PREFERENCE_YAML, catalog, appliedAt: 'today' }).quotaAlerts;
    expect(rules(file('global', FILE))).toEqual(RULES);
    expect(rules(file('project', 'guidelines: ok'), file('global', FILE))).toEqual([]);
    expect(rules(file('project', FILE), file('global', 'guidelines: ok'))).toEqual(RULES);
    expect(rules()).toEqual([]);
  });
});

describe('quota_alerts of an open Coordinator', () => {
  const path = '/home/.agents/coordinator.yaml';
  async function setup() {
    const files = new FakeDeviceFiles();
    files.write(path, FILE);
    const w = await seam({ deviceFiles: files, deviceHome: '/home' });
    w.host.agentCatalog = () => catalog;
    const target = { hostTag: 'test', createdBy: 'user-1', deviceId: 'mac', cwd: '/work/app' };
    const id = w.create(await w.coordinators.preparePreference(target, 'subscription', undefined));
    w.say(id, 'go');
    await w.settle();
    await w.started(id);
    const caller = { coordinatorId: id, sessionId: w.current(id) };
    const set = (args: unknown) => w.coordinators.callToolAsync(caller, 'set_preference', args);
    const rules = () => w.coordinator(id).preference?.quotaAlerts;
    return { w, id, files, set, rules };
  }

  it('are the file’s, in read_status too, and stay when the Router changes something else', async () => {
    const { w, id, set, rules } = await setup();
    expect(rules()).toEqual(RULES);
    const { text } = w.call(id, 'read_status') as { text: string };
    for (const { agent, below, instructions } of RULES) {
      expect(text).toContain(`${agent} below ${below}%`);
      expect(text).toContain(instructions.split('\n')[0]!);
    }
    expect(await set({ worker: { models: ['opus'] } })).toMatchObject({ ok: true });
    expect(rules()).toEqual(RULES);
  });

  it('cannot be set by the Router', async () => {
    const { set, rules } = await setup();
    expect(await set({ quota_alerts: [] })).toMatchObject({
      ok: false,
      reason: expect.stringContaining('quota_alerts'),
    });
    expect(await set({ guideline: { text: 'x' }, quota_alerts: [] })).toMatchObject({ ok: false });
    expect(rules()).toEqual(RULES);
  });

  it('are read again on reload', async () => {
    const { files, set, rules } = await setup();
    files.write(path, 'coordinator: {models: [sonnet]}\nquota_alerts: [{agent: codex, below: 9, instructions: Stop.}]');
    expect(await set({ reload: true })).toMatchObject({ ok: true });
    expect(rules()).toEqual([{ agent: 'codex', below: 9, instructions: 'Stop.' }]);
    files.write(path, 'coordinator: {models: [sonnet]}');
    expect(await set({ reload: true })).toMatchObject({ ok: true });
    expect(rules()).toEqual([]);
  });

  it('a snapshot of before has none and is read and changed as before', async () => {
    const { w, id, set } = await setup();
    const { quotaAlerts: _, ...before } = w.coordinator(id).preference!;
    w.db.transaction((tx) => updateCoordinator(tx, id, { preference: before }));
    expect((w.call(id, 'read_status') as { text: string }).text).not.toContain('Quota alerts');
    expect(await set({ worker: { models: ['opus'] } })).toMatchObject({ ok: true });
    expect(w.coordinator(id).preference?.quotaAlerts ?? []).toEqual([]);
  });
});
