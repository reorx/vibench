import { routerBrief } from '../src/composer/brief.ts';
import { entryText } from '../src/composer/batch.ts';
import { makeCtx } from '../src/context.ts';
import { expect, it } from '@vibench/test-kit';
import { routerLaunch } from '../src/composer/launch.ts';
import { routerSystemPrompt } from '@vibench/prompts';
import { seam } from './support/world.ts';
import { FakeDeviceFiles } from './support/files.ts';
import { parsePreference } from '../src/preference/parse.ts';
import { effectivePreference } from '../src/preference/effective.ts';
import { currentSession } from '../src/workers/sessions.ts';
import { updateCoordinator } from '../src/store.ts';
const catalog = { claude: { sonnet: [], haiku: [] }, codex: false } as const;
const yaml =
  'router: {models: [sonnet]}\nworker: {models: [sonnet]}\nroles: [{name: scout, description: Explore, read_only: true}]\nguidelines: "  literal  "';
const path = '/home/.agents/coordinator.yaml';
const preference = effectivePreference([], { catalog, builtin: yaml, appliedAt: 'today' }, { notify: false });
async function setup() {
  const files = new FakeDeviceFiles();
  const w = await seam({ deviceFiles: files, deviceHome: '/home' });
  w.host.agentCatalog = () => catalog;
  const id = w.create({ preference });
  w.say(id, 'go');
  await w.settle();
  await w.started(id);
  const caller = { coordinatorId: id, sessionId: w.current(id) };
  const set = (args: unknown) => w.coordinators.callToolAsync(caller, 'set_preference', args);
  return { w, id, files, set, caller };
}
it('keeps claude_only in a saved snapshot until the user reloads the file', async () => {
  const { w, id, files } = await setup();
  w.db.transaction((tx) =>
    updateCoordinator(tx, id, {
      preference: {
        ...preference,
        router: {
          ...preference.router,
          models: [{ text: 'sol', choice: null, problem: 'claude_only' }, ...preference.router.models],
        },
      },
    }),
  );
  expect(w.coordinator(id).preference?.router.models[0]?.problem).toBe('claude_only');
  files.write(path, 'coordinator: {models: [haiku]}');
  await w.coordinators.reloadPreference(id);
  expect(w.coordinator(id).defaults.router.model).toBe('haiku');
  expect(w.coordinator(id).preference?.router.models.map((m) => m.problem)).toEqual([null]);
});
it('treats blank and comment-only documents as defaults', () => {
  for (const s of ['', ' # comment\n']) expect(parsePreference(s).data).toEqual({});
});
it('keeps the legacy Router launch and ends configured instructions with verbatim guidelines', async () => {
  const w = await seam();
  const legacy = w.coordinator(w.create());
  const configured = w.coordinator(w.create({ preference }));
  for (const mode of ['isolated', 'in-project'] as const) {
    const old = routerLaunch(legacy, mode, '/work', undefined, 'context');
    expect(old.launch?.systemPrompt).toBe(routerSystemPrompt(mode) + '\n\ncontext');
    const next = routerLaunch(
      { ...configured, id: legacy.id, defaults: legacy.defaults },
      mode,
      '/work',
      undefined,
      'context',
    );
    expect(next.launch?.systemPrompt?.endsWith(preference.guidelines)).toBe(true);
    expect({ ...next, launch: { ...next.launch, systemPrompt: old.launch?.systemPrompt } }).toEqual(old);
  }
});
it('describes only available roles and keeps guidelines verbatim', () => {
  const prompt = routerSystemPrompt('isolated', preference);
  expect(prompt).not.toMatch(/advisor|execute Worker|verify or review|plan Worker/);
  expect(prompt.endsWith('  literal  ')).toBe(true);
  expect(prompt).toContain('initial_instructions');
});
it('offers configuration only to Router and copies behavior and words to new Workers', async () => {
  const { w, id, caller } = await setup();
  expect(await w.coordinators.callToolAsync(caller, 'initial_instructions', {})).toMatchObject({
    ok: true,
    text: expect.stringMatching(/coordinator: .*models/),
  });
  expect(w.call(id, 'read_status')).toMatchObject({ text: expect.stringContaining('  literal  ') });
  expect(w.call(id, 'open_worker', { role: 'advisor', name: 'foo', message: 'go' })).toMatchObject({
    ok: false,
    reason: expect.stringContaining('scout'),
  });
  expect(w.call(id, 'open_worker', { role: 'scout', name: 'foo', message: 'go' })).toMatchObject({ ok: true });
  const sessionId = currentSession(w.db, id, 'foo')!.sessionId;
  expect(
    w.coordinators
      .toolsFor({ ...caller, sessionId })
      .map((t) => t.name)
      .filter((n) => ['initial_instructions', 'set_preference'].includes(n)),
  ).toEqual([]);
  expect(w.coordinators.worker(id, 'foo')).toMatchObject({ readOnly: true, roleDescription: 'Explore' });
});
it('applies patches atomically, falls back for exhausted roles and reloads with only start overrides', async () => {
  const { w, id, files, set } = await setup();
  expect(w.coordinator(id).features.notify_router).toBe(false);
  for (const args of [
    {},
    { reload: true, worker: { models: ['haiku'] } },
    { guidelines: 'no' },
    { roles: [{ name: 'new' }] },
    { router: { models: ['missing'] } },
    { reload: true },
  ]) {
    expect(await set(args)).toMatchObject({ ok: false });
    expect(w.coordinator(id).preference).toEqual(preference);
  }
  expect(
    await set({ roles: [{ name: 'scout', models: ['missing'] }], worker: { models: ['sonnet'] } }),
  ).toMatchObject({ ok: true });
  expect(w.call(id, 'open_worker', { role: 'scout', name: 'foo', message: 'go' })).toMatchObject({
    ok: true,
  });
  expect(w.coordinators.worker(id, 'foo')).toMatchObject({ agent: 'claude', model: 'sonnet' });
  files.write(path, 'router: {models: [haiku]}');
  const before = w.coordinator(id).preference;
  for (const code of ['dispatcher_offline', 'command_timeout']) {
    files.fail('read', code);
    expect(await set({ reload: true })).toMatchObject({ ok: false });
    expect(w.coordinator(id).preference).toEqual(before);
  }
  expect(await set({ reload: true })).toMatchObject({ ok: true });
  expect(w.coordinator(id)).toMatchObject({
    features: { notify_router: false },
    defaults: { router: { model: 'haiku' } },
    preference: { source: 'global', guidelines: '' },
  });
  expect(w.thread(id).at(-1)?.content).toMatchObject({
    event: 'preference_changed',
    dropped: ['roles.scout', 'worker.models'],
  });
});

it('renders configuration once, keeping models in the tools and reload notice only', async () => {
  const { w, id, files, caller, set } = await setup();
  const brief = () => routerBrief(makeCtx(w.host), w.db, w.coordinator(id));
  const header = brief().split('The Thread before')[0]!;
  expect(header.split('  literal  ')).toHaveLength(2);
  expect(header).toContain('## Guidelines\n  literal  \n\n## Preference\n');
  expect(header).toContain('Changed for this Coordinator only: router.notify');
  expect(header).toContain('- scout: Explore');
  expect(header).not.toMatch(/sonnet|Models:|Available models|\{"source"/);
  for (const result of [
    w.call(id, 'read_status'),
    await w.coordinators.callToolAsync(caller, 'initial_instructions', {}),
  ]) {
    expect(result).toMatchObject({ text: expect.stringMatching(/Available models:?\n- claude: sonnet, haiku/) });
  }
  files.write(path, yaml);
  const result = await set({ reload: true });
  const notice = entryText(w.thread(id).at(-1)!);
  for (const value of [notice, result.ok && result.text]) {
    expect(value).toContain('Config file: ' + path + ' (global)');
    expect(value).toContain('- scout: Explore\n  Models:');
    expect(value).not.toContain('"roles"');
  }
  expect(brief().split('  literal  ')).toHaveLength(2);
});

const userModel = { agent: 'claude', model: 'haiku', effort: null } as const;
for (const by of ['start', 'user', 'session'] as const) {
  for (const available of [true, false]) {
    it('reloads ' + by + ' with available=' + available, async () => {
      const { w, id, files } = await setup();
      files.write(path, yaml);
      const saved = effectivePreference(
        [],
        { catalog, builtin: yaml, appliedAt: 'today' },
        { models: ['haiku'], notify: false },
      );
      saved.overrides.find((o) => o.path === 'router.models')!.by = by;
      w.db.transaction((tx) => updateCoordinator(tx, id, { preference: saved }));
      if (!available) w.host.agentCatalog = () => ({ claude: { sonnet: [] } });
      const keep = available && by !== 'session';
      expect(await w.coordinators.reloadPreference(id)).toEqual(keep ? [] : ['router.models']);
      const row = w.coordinator(id);
      expect(row.defaults.router.model).toBe(keep ? 'haiku' : 'sonnet');
      expect(row.preference?.overrides.find((o) => o.path === 'router.models')?.by).toBe(keep ? by : undefined);
      expect(row.features.notify_router).toBe(false);
    });
  }
}
it('preserves user choice across tool reload and follows only the file model on request', async () => {
  const { w, id, files, set } = await setup();
  files.write(path, yaml);
  const change = () => w.coordinators.switchRouterModel(id, { model: userModel }, 'user');
  await change();
  expect(await set({ worker: { models: ['haiku'] } })).toMatchObject({ ok: true });
  expect(await set({ reload: true })).toMatchObject({ ok: true });
  expect(w.call(id, 'read_status')).toMatchObject({
    ok: true,
    text: expect.stringContaining('router.models (chosen by the user)'),
  });
  expect(w.coordinator(id).preference?.worker.models[0]?.text).toBe('sonnet');
  expect(await set({ router: { models: ['sonnet'] }, worker: { models: ['haiku'] } })).toMatchObject({ ok: true });
  expect(w.coordinator(id).preference?.overrides).toContainEqual({ path: 'router.models', by: 'session' });
  await change();
  expect(entryText(w.thread(id).at(-1)!)).toContain('haiku');
  const follow = () => w.coordinators.switchRouterModel(id, { followFile: true }, 'user');
  files.fail('read', 'dispatcher_offline');
  const before = w.coordinator(id);
  await expect(follow()).rejects.toMatchObject({ code: 'offline' });
  expect(w.coordinator(id)).toEqual(before);
  expect(await follow()).toEqual({ switched: 'next' });
  expect(w.coordinator(id)).toMatchObject({
    defaults: { router: { model: 'sonnet' } },
    preference: { worker: { models: [{ text: 'haiku' }] } },
  });
  expect(w.coordinator(id).preference?.overrides).toEqual(
    before.preference!.overrides.filter((o) => o.path !== 'router.models'),
  );
  expect(w.thread(id).at(-1)?.content).toMatchObject({ event: 'switch_requested', followsFile: true });
});

it('keeps a text replaced whole before API 201 until the files are read again', async () => {
  const { w, id, files, set } = await setup();
  files.write(path, yaml);
  const replaced = {
    ...preference,
    guidelines: 'replaced',
    overrides: [...preference.overrides, { path: 'guidelines', by: 'session' as const }],
  };
  w.db.transaction((tx) => updateCoordinator(tx, id, { preference: replaced }));
  expect(await set({ worker: { models: ['haiku'] } })).toMatchObject({ ok: true });
  expect(w.coordinator(id).preference).toMatchObject({
    guidelines: 'replaced',
    overrides: expect.arrayContaining([{ path: 'guidelines', by: 'session' }]),
  });
  expect(await w.coordinators.reloadPreference(id)).toEqual(['guidelines', 'worker.models']);
  expect(w.coordinator(id).preference?.guidelines).toBe('  literal  ');
});

it('rejects a Router edit to the file-only context limit', async () => {
  const { set } = await setup();
  expect(await set({ router: { context_limit: 10000 } })).toMatchObject({ ok: false });
});

it.each([20000, null])('uses the reloaded limit %s on delivery while preserving session edits', async (limit) => {
  const { w, id, files, caller } = await setup();
  await w.turn(id, { reply: 'ok' });
  await w.tick(4000);
  const usage = { usedTokens: 25000, windowTokens: 100000, at: new Date(w.clock.at).toISOString() };
  w.client.prepare('UPDATE as_sessions SET context_usage = ? WHERE id = ?').run(JSON.stringify(usage), caller.sessionId);
  const reload = async (value: number | null) => {
    files.write(path, value ? 'coordinator: {context_limit: ' + value + '}' : '{}');
    await w.coordinators.reloadPreference(id);
  };
  const save = (tokens: number | null, expectedOverrideTokens: number | null) =>
    w.coordinators.setRouterSwitchThreshold(id, { sessionId: caller.sessionId, windowTokens: 100000, tokens, expectedOverrideTokens });
  await reload(30000);
  save(30000, null);
  expect(w.routerSessions(id)[0]?.contextLimitOverride).toBeNull();
  save(10000, null);
  await reload(limit);
  expect(w.coordinator(id).preference?.router.contextLimit).toBe(limit);
  expect(makeCtx(w.host).limits.advisorContextLimit).toBe(400000);
  save(null, 10000);
  w.say(id, 'next');
  await w.settle();
  expect(w.attempts(id)[1]?.via).toBe(limit ? 'replace' : 'deliver');
});
