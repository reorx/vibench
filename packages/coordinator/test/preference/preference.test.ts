import { ROUTER_AGENTS } from '../../src/index.ts';
import { readFileSync } from 'node:fs';
import { expect, it } from '@vibench/test-kit';
import { BUILTIN_PREFERENCE_YAML } from '../../../prompts/src/coordinator/builtin-preference.ts';
import { fc } from '../support/property.ts';
import { parsePreference } from '../../src/preference/parse.ts';
import { effectivePreference, patchPreference } from '../../src/preference/effective.ts';
import { loadPreferences } from '../../src/preference/load.ts';
import { resolveModel, firstChoice } from '../../src/preference/resolve.ts';

const claude = {
  'claude-sonnet-5-5': ['high'],
  'claude-fable-5-2': ['high'],
  'claude-opus-5-5': ['high', 'xhigh'],
  'claude-opus-5-1': ['low'],
};
const codex = {
  'gpt-6-astra': [],
  'gpt-6.3-astra': ['medium', 'high'],
  'gpt-6.2-sol': ['high'],
};
const catalog = { claude, codex, agy: { 'gemini-4-neon': ['low', 'high'], 'gemini-pro-orchestrator-neon': [] } };

it('resolves Gemini with or without the agy prefix respecting Router availability', () => {
  const model = 'gemini-4-neon';
  expect(resolveModel(model, catalog).choice).toEqual({ agent: 'agy', model, effort: null });
  expect(resolveModel('agy/gemini-4-neon:high', catalog).choice).toEqual({ agent: 'agy', model, effort: 'high' });
  expect(resolveModel(model, catalog, true).problem).toBe(ROUTER_AGENTS.includes('agy') ? null : 'router_unsupported');
});
const paths = {
  project: { deviceId: 'p', path: '/project/.agents/coordinator.yaml' },
  global: { deviceId: 'g', path: '/home/.agents/coordinator.yaml' },
};
async function files(project?: string, global?: string) {
  return loadPreferences(
    paths,
    async (device, path, options) => {
      const text = device === 'p' ? project : global;
      if (path !== paths[device === 'p' ? 'project' : 'global'].path || options.maxBytes !== 65536)
        throw new Error('wrong location or limit');
      if (text === undefined) return { ok: false, error: { code: 'path_not_found', message: '', retryable: false } };
      if (text === 'offline') throw new Error('offline');
      const bytes = new TextEncoder().encode(text);
      return { ok: true, value: { bytes, size: bytes.length, sha256: '', modifiedAt: '' } };
    },
    5000,
  );
}
const options = { builtin: BUILTIN_PREFERENCE_YAML, catalog, appliedAt: '2026-12-16T00:00:00Z' };

it('locates the back edge even when its anchor is still being parsed', () => {
  const result = parsePreference('extra: &abc\n  nested: *abc');
  expect(result.data).toBeNull();
  expect(result.problems[0]?.line).toBe(2);
});

it('reports independent field errors, duplicates and unknown keys on their own lines', () => {
  const result = parsePreference(
    [
      'roles:',
      '  - name: a',
      '    read_only: 1',
      '  - name: a',
      '    description: ""',
      '  - name: router',
      '    description: ok',
      'router: { notify: 1 }',
      'typo: 1',
    ].join('\n'),
  );
  expect(result.data).toBeNull();
  expect(result.problems.map((p) => p.line).sort()).toEqual([2, 3, 4, 5, 6, 8, 9]);
  const warn = parsePreference('router:\n  typo: true\nguidelines: 2026-12-16');
  expect(warn.problems[0]?.line).toBe(2);
  expect(warn.data?.guidelines).toBe('2026-12-16');
});
it('reads an effort with a space before it, and says where a model is written wrong', () => {
  const read = (models: string) => {
    const { data, problems } = parsePreference('worker:\n  models:\n' + models);
    return data ? data.worker?.models : problems;
  };
  expect(read('    - sonnet\n    - opus: high\n    - codex/sol: Medium')).toEqual([
    'sonnet',
    'opus:high',
    'codex/sol:Medium',
  ]);
  expect(read('    - sonnet\n    - opus:')).toMatchObject([
    { line: 4, message: expect.stringContaining('冒号后面没有写 effort') },
  ]);
  for (const wrong of ['1', '[opus, high]', '{opus: high, sol: high}', '{opus: 1}'])
    expect(read('    - sonnet\n    - ' + wrong)).toMatchObject([
      { line: 4, message: expect.stringContaining('写成 型号:effort，例如 opus:high') },
    ]);
  // Read, and passed over when the device is looked at.
  expect(read('    - opus:high:low\n    - opus/high:low\n    - opus/high')).toEqual([
    'opus:high:low',
    'opus/high:low',
    'opus/high',
  ]);
});
it('passes over an entry with the effort after a slash, and goes on with the others', async () => {
  const p = effectivePreference(
    await files('worker: {models: [opus/high, opus:high:low, opus/high:low, sonnet: high]}'),
    options,
  );
  expect(p.files[0]?.state).toBe('ok');
  expect(p.worker.models.map(({ problem }) => problem)).toEqual([
    'slash_effort',
    'unknown_model',
    'unknown_model',
    null,
  ]);
  expect(firstChoice(p.worker.models)).toMatchObject({ model: 'claude-sonnet-5-5', effort: 'high' });
});
it('rejects syntax, cycles, invalid names, types and all size violations', () => {
  for (const text of [
    'router: {}\nrouter: {}',
    'roles: &loop [*loop]',
    'roles: [',
    'roles: [{name: Bad, description: ok}]',
    'worker: {models: [1]}',
    '#' + '中'.repeat(22000),
    'guidelines: ' + 'a'.repeat(8001),
    'roles:\n' + Array.from({ length: 31 }, (_, i) => '  - {name: a' + i + ', description: ok}').join('\n'),
    'roles: [{name: a, description: ' + 'x'.repeat(501) + '}]',
    'roles: [{name: a, description: ok, instructions: ' + 'x'.repeat(2001) + '}]',
  ]) {
    const result = parsePreference(text);
    expect(result.data).toBeNull();
    expect(result.problems[0]?.line).toBeGreaterThan(0);
  }
});
it('always parses or gives a located explanation', () => {
  fc.assert(
    fc.property(fc.oneof(fc.string(), fc.json()), (text) => {
      const { data, problems } = parsePreference(text);
      expect(data !== null || problems.length > 0).toBe(true);
      for (const p of problems) expect(p.line > 0 && !!p.message).toBe(true);
    }),
  );
});
it('falls back by file state and preserves both diagnostics', async () => {
  const bad = 'router: false';
  for (const [p, g, source, states] of [
    ['{}', bad, 'project', ['ok', 'invalid']],
    [bad, '{}', 'global', ['invalid', 'ok']],
    [undefined, '{}', 'global', ['missing', 'ok']],
    [bad, 'offline', 'builtin', ['invalid', 'unreadable']],
    [undefined, undefined, 'builtin', ['missing', 'missing']],
  ] as const) {
    const result = effectivePreference(await files(p, g), options);
    expect(result.source).toBe(source);
    expect(result.files.map((f) => f.state)).toEqual(states);
    if (p === bad) expect(result.files[0]?.problems[0]).toContain('1');
  }
});
it('never fills project omissions from global', async () => {
  await fc.assert(
    fc.asyncProperty(fc.string(), fc.boolean(), async (guidelines, notify) => {
      const p = JSON.stringify({ router: { notify } });
      const g = JSON.stringify({ guidelines, roles: [], router: { read_project: true } });
      const { files: _, ...a } = effectivePreference(await files(p, g), options);
      const { files: __, ...b } = effectivePreference(await files(p), options);
      expect(a).toEqual(b);
      expect(a.roles.length).toBe(8);
      expect(a.router.notify).toBe(notify);
    }),
  );
});
it('reads the models of the deputy; its name is no role of the user, and without the key nothing is set', async () => {
  const base = effectivePreference(await files(undefined, 'deputy: {models: [fable, opus:high]}'), options, {});
  expect(base.deputy?.models.map((m) => m.choice?.model)).toEqual(['claude-fable-5-2', 'claude-opus-5-5']);
  expect(effectivePreference(await files(undefined, 'worker: {models: [opus]}'), options, {}).deputy).toBeUndefined();
  const builtin = effectivePreference(await files(), options, {});
  expect(builtin.deputy?.models.map((m) => m.text)).toEqual(['opus:high']);
  expect(builtin.roles.map((r) => r.name)).not.toContain('advisor');
  expect(builtin.roles.map((r) => r.name)).not.toContain('deputy');

  const reserved = parsePreference('worker: {models: [opus]}\nroles:\n  - {name: deputy, description: Mine}');
  expect(reserved.data).toBeNull();
  expect(reserved.problems).toMatchObject([{ line: 3, message: expect.stringContaining('保留名称') }]);
  const unknown = parsePreference('deputy: {models: [opus], line: 80}');
  expect(unknown.data).toMatchObject({ deputy: { models: ['opus'] } });
  expect(unknown.problems).toMatchObject([{ line: 1 }]);

  const next = patchPreference(base, { deputy: { models: ['opus:high'] } }, catalog);
  expect(next.deputy?.models.map((m) => m.text)).toEqual(['opus:high']);
  expect(next.overrides).toEqual([{ path: 'deputy.models', by: 'session' }]);
  expect(patchPreference(next, { worker: { models: ['opus'] } }, catalog).deputy).toEqual(next.deputy);
});
it('patches only named fields, preserves pinned versions and tracks superseded start choices', async () => {
  const base = effectivePreference(await files('roles: [{name: advisor, description: ok}]'), options, {
    models: ['opus'],
    notify: false,
    read_project: true,
  });
  expect(base.roles[0]).toMatchObject({ models: [], readOnly: false, fullContext: false });
  const next = patchPreference(
    base,
    {
      router: { notify: true },
      worker: { models: ['opus'] },
      roles: [
        { name: 'advisor', read_only: true },
        { name: 'new', description: 'ok', full_context: true },
      ],
    },
    { ...catalog, claude: { 'claude-opus-7': [] } },
  );
  expect(next.router).toMatchObject({ notify: true, readProject: true });
  expect(firstChoice(next.router.models)?.model).toBe('claude-opus-5-5');
  expect(next.guidelines).toBe(base.guidelines);
  expect(next.roles.map((r) => [r.name, r.readOnly, r.fullContext])).toEqual([
    ['advisor', true, false],
    ['new', false, true],
  ]);
  expect(next.overrides.filter((o) => o.path === 'router.notify')).toEqual([{ path: 'router.notify', by: 'session' }]);
  expect(next.overrides).toContainEqual({ path: 'router.models', by: 'start' });
  expect(base.router.notify).toBe(false);
});
it('resolves the original nine-role draft, leaving unsupported Neon in place', async () => {
  const draft = readFileSync(import.meta.dirname + '/draft.yaml', 'utf8');
  const loaded = await files(undefined, draft);
  const p = effectivePreference(loaded, { ...options, catalog: { claude, codex, agy: false } });
  const current = effectivePreference(loaded, options);
  expect(current.roles.map((r) => firstChoice(r.models))).toEqual(p.roles.map((r) => firstChoice(r.models)));
  expect(current.roles[6]?.models[0]?.problem).toBe('ambiguous_model');
  expect(p.source).toBe('global');
  expect(p.roles.map((r) => r.name)).toEqual([
    'plan',
    'design',
    'advisor',
    'develop',
    'ui-develop',
    'core-develop',
    'review',
    'verify',
    'chore',
  ]);
  expect(p.roles[6]?.models[0]).toEqual({ text: 'neon:high', choice: null, problem: 'unknown_model' });
  expect(firstChoice(p.roles[6]!.models)?.model).toBe('gpt-6.3-astra');
  expect(p.roles[8]?.models[1]?.choice?.model).toBe('gpt-6.2-sol');
  expect(firstChoice(p.router.models)?.model).toBe('claude-sonnet-5-5');
});
it('builtin review has a distinct usable alternative even with Claude alone', async () => {
  for (const agents of [catalog, { claude, codex: false as const }]) {
    const p = effectivePreference(await files(), { ...options, catalog: agents });
    const dev = p.roles.find((r) => r.name === 'develop')!;
    const review = p.roles.find((r) => r.name === 'review')!;
    const model = firstChoice(dev.models)?.model;
    expect(model).toBeTruthy();
    expect(review.models.some((m) => m.choice && m.choice.model !== model)).toBe(true);
    expect(p.roles[4]?.instructions).toBe(dev.instructions);
    expect(review.independentCheck).toBe(true);
  }
});
it('matches whole segments, numeric versions, dates, variants and exact pins', () => {
  const newer = { ...codex, 'gpt-6.9-astra': [], 'gpt-6.10-astra': [] };
  expect(resolveModel('ASTRA', { codex: newer }).choice?.model).toBe('gpt-6.10-astra');
  expect(resolveModel('gpt-6-astra', catalog).choice?.model).toBe('gpt-6-astra');
  expect(resolveModel('op', catalog).problem).toBe('unknown_model');
  expect(resolveModel('opus-5:LOW', catalog).problem).toBe('unsupported_effort');
  const variants = { claude: { 'claude-opus-5-20260101': [], 'claude-opus-5-20260301': [], 'claude-opus-6[1m]': [] } };
  expect(resolveModel('opus', variants).choice?.model).toBe('claude-opus-5-20260301');
  expect(resolveModel('opus[1m]', variants).choice?.model).toBe('claude-opus-6[1m]');
});
it('disambiguates agents and distinguishes absence, unknown catalogs and router restrictions', () => {
  const both = { claude: { 'claude-astra-7': [] }, codex };
  expect(resolveModel('astra', both).problem).toBe('ambiguous_model');
  expect(resolveModel('codex/astra:HIGH', both).choice).toEqual({
    agent: 'codex',
    model: 'gpt-6.3-astra',
    effort: 'high',
  });
  expect(resolveModel('gpt', catalog).problem).toBe('ambiguous_model');
  expect(resolveModel('astra', catalog, true).problem).toBe(
    ROUTER_AGENTS.includes('codex') ? null : 'router_unsupported',
  );
  expect(resolveModel('codex/astra', { claude, codex: false }).problem).toBe('agent_unavailable');
  expect(resolveModel('astra', { claude }).problem).toBe('catalog_unknown');
  expect(resolveModel('opus', { claude }).problem).toBeNull();
});
it('Router 只考虑支持的 Agent 的未知目录', () => {
  expect(resolveModel('opus-9', { claude }, true).problem).toBe(
    ROUTER_AGENTS.some((a) => a !== 'claude') ? 'catalog_unknown' : 'unknown_model',
  );
  expect(resolveModel('opus-9', { codex }, true).problem).toBe('catalog_unknown');
  expect(resolveModel('claude/opus-9', {}, true).problem).toBe('catalog_unknown');
});
it('always picks the first available listed choice without affecting file validity', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.oneof(fc.string(), fc.constantFrom('opus', 'astra:high', 'gpt', 'sol'))),
      async (models) => {
        const p = effectivePreference(await files(JSON.stringify({ worker: { models } })), options);
        expect(p.files[0]?.state).toBe('ok');
        const chosen = firstChoice(p.worker.models);
        expect(chosen).toEqual(p.worker.models.find((m) => !m.problem)?.choice ?? null);
        if (chosen) expect(Object.keys(catalog[chosen.agent as keyof typeof catalog])).toContain(chosen.model);
      },
    ),
  );
});
it('adding older versions or an unrelated agent cannot change an alias', () => {
  fc.assert(
    fc.property(fc.integer({ min: 1, max: 999 }), (n) => {
      const models = { ['gpt-6.' + n + '-astra']: [] };
      expect(resolveModel('astra', { codex: models })).toEqual(
        resolveModel('astra', { claude, codex: { ...models, ['gpt-6.' + (n - 1) + '-astra']: [] } }),
      );
    }),
  );
});

it('accepts both spellings and ignores even an invalid superseded router section', () => {
  const data = { router: { notify: false } };
  for (const key of ['router', 'coordinator']) {
    expect(parsePreference(key + ': {notify: false}')).toEqual({ data, problems: [] });
    expect(parsePreference(key + ':\n  notify: invalid').problems[0]?.line).toBe(2);
  }
  expect(parsePreference('coordinator: {notify: false}\nrouter: invalid')).toMatchObject({
    data,
    problems: [
      { line: 2, warning: true, message: expect.stringContaining('router 已改名为 coordinator，这一段没有使用') },
    ],
  });
});

it('preserves contiguous aliases and exact pins while accepting a missing numeric version', () => {
  fc.assert(
    fc.property(fc.integer({ min: 1, max: 999 }), fc.constantFrom('neon', 'hydrogen'), (n, line) => {
      const pin = 'gemini-' + n + '-' + line;
      const newer = 'gemini-' + (n + 1) + '-' + line;
      const models = { agy: { [pin]: [], [newer]: [], ['gemini-pro-orchestrator-' + line]: [] } };
      expect(resolveModel(pin, models).choice?.model).toBe(pin);
      expect(resolveModel('gemini-' + line, models).choice?.model).toBe(newer);
      const contiguous = 'gemini-' + line + '-1';
      expect(resolveModel('gemini-' + line, { agy: { ...models.agy, [contiguous]: [] } }).choice?.model).toBe(
        contiguous,
      );
    }),
  );
});

it('accepts integer context limits including non-round values without warnings', () => {
  const check = (context_limit: number) => {
    const result = parsePreference('coordinator:\n  context_limit: ' + context_limit);
    expect(result.problems).toEqual([]);
    expect(result.data?.router?.context_limit).toBe(context_limit);
  };
  fc.assert(fc.property(fc.integer({ min: 1000, max: 10_000_000 }), check), {
    examples: [[1000], [12345], [10_000_000]],
  });
});

const checks = (yaml: string) => parsePreference('coordinator:\n  checks:\n    ' + yaml);

it('reads the spans of the checks as a number and m, h or d', () => {
  const units = { m: 1, h: 60, d: 24 * 60 };
  const spans = {
    task_after: [5, 24 * 60],
    flag_every: [60, 24 * 60],
    file_every: [15, 24 * 60],
    mute_task_max: [1, 30 * 24 * 60],
    mute_flag_max: [1, 30 * 24 * 60],
  } as const;
  const file = fc.record({
    name: fc.constantFrom('task_after', 'flag_every', 'file_every', 'mute_task_max', 'mute_flag_max'),
    count: fc.integer({ min: 0, max: 50_000 }),
    unit: fc.constantFrom('m', 'h', 'd'),
  });
  fc.assert(
    fc.property(file, ({ name, count, unit }) => {
      const minutes = count * units[unit];
      const [least, most] = spans[name];
      const { data, problems } = checks(`${name}: ${count}${unit}`);
      if (count === 0 || minutes < least || minutes > most) {
        expect(data).toBeNull();
        expect(problems[0]).toMatchObject({ line: 3 });
        return;
      }
      expect(problems).toEqual([]);
      const made = effectivePreference([], {
        catalog,
        builtin: `coordinator: {checks: {${name}: ${count}${unit}}}`,
        appliedAt: 'x',
      });
      const key = {
        task_after: 'taskAfterMs',
        flag_every: 'flagEveryMs',
        file_every: 'fileEveryMs',
        mute_task_max: 'muteTaskMaxMs',
        mute_flag_max: 'muteFlagMaxMs',
      }[name];
      const none = {
        taskAfterMs: null,
        flagEveryMs: null,
        fileEveryMs: null,
        muteTaskMaxMs: null,
        muteFlagMaxMs: null,
      };
      expect(made.router.checks).toEqual({ ...none, [key]: minutes * 60_000 });
    }),
  );
});

it.each(['20', '"20 m"', '20s', '1.5h', '-5m', '4m', '25h', '[20m]', 'true'])(
  'rejects task_after %s on its line',
  (value) => {
    const result = checks('task_after: ' + value);
    expect(result.data).toBeNull();
    expect(result.problems[0]?.line).toBe(3);
  },
);

it('reads the working hours as they are written; none written, the default is left to the host', () => {
  const made = (router: string) =>
    effectivePreference([], { catalog, builtin: `coordinator: {${router}}`, appliedAt: 'x' }).router.workHours;
  expect(made('work_hours: ["9:00-12:30", 22:00-02:00]')).toEqual(['9:00-12:30', '22:00-02:00']);
  expect(made('work_hours: []')).toEqual([]);
  expect(made('notify: false')).toBeNull();
});

it.each([
  ['work_hours: 09:00-13:00', 2],
  ['work_hours:', 2],
  ['work_hours: [9]', 2],
  ['work_hours:\n    - 09:00-13:00\n    - 15-23', 4],
  ['work_hours:\n    - 09:00-09:00', 3],
])('rejects %j on its line', (yaml, line) => {
  const { data, problems } = parsePreference('coordinator:\n  ' + yaml);
  expect(data).toBeNull();
  expect(problems).toMatchObject([{ line, message: expect.stringContaining('09:00-13:00') }]);
});

it('keeps the working hours and the checks through a change made on the way', () => {
  const builtin = 'coordinator: {models: [sonnet], work_hours: ["10:00-12:00"], checks: {flag_every: 2h}}';
  const before = effectivePreference([], { catalog, builtin, appliedAt: 'x' });
  const { router } = patchPreference(before, { router: { notify: true } }, catalog);
  expect(router).toMatchObject({ notify: true, workHours: ['10:00-12:00'], checks: { flagEveryMs: 7_200_000 } });
});

it('warns of a name under checks it does not know, and keeps the rest', () => {
  const { data, problems } = checks('task_afer: 10m\n    mute_task_max: 2h');
  expect(data?.router?.checks).toEqual({ mute_task_max: '2h' });
  expect(problems).toMatchObject([{ line: 3, warning: true }]);
});

it.each(['999', '10000001', '1234.5', '"350K"'])('rejects context_limit %s on its line', (value) => {
  const result = parsePreference('coordinator:\n  context_limit: ' + value);
  expect(result.data).toBeNull();
  expect(result.problems[0]?.line).toBe(2);
});
