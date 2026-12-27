import { describe, expect, it } from '@vibench/test-kit';
import { batchEntryHeader, entryText } from '../src/composer/batch.ts';
import { routerBrief } from '../src/composer/brief.ts';
import { makeCtx } from '../src/context.ts';
import type { AgentCatalog } from '../src/host.ts';
import { effectivePreference } from '../src/preference/effective.ts';
import { followPreference } from '../src/preference/follow.ts';
import { applyPreference } from '../src/preference/runtime.ts';
import { type Seam, seam } from './support/world.ts';

// An alias follows the device's models (kb/plans/2026-12-22-model-refresh, phase 1). The rules that hold for
// any catalog are in follow-models.property.test.ts.

const all = ['low', 'high', 'xhigh'];
const claude = { 'claude-opus-5-5': all, 'claude-sonnet-5-5': all };
const codex = { 'gpt-6.2-sol': ['medium', 'high'] };
const before: AgentCatalog = { claude, codex, agy: false };
const after: AgentCatalog = {
  ...before,
  claude: { 'claude-opus-5-6': ['low', 'high'], 'claude-sonnet-5-6': all, ...claude },
};
const YAML = `router: {models: [sonnet:high]}
worker: {models: [opus:high, sonnet]}
roles:
  - {name: design, description: Design, models: [opus:xhigh, sol:high]}
  - {name: review, description: Review, models: [sol:high, opus:xhigh]}
  - {name: pinned, description: Pinned, models: [claude/claude-opus-5-5:high]}`;

const preferenceOf = (yaml = YAML, catalog = before) =>
  effectivePreference([], { catalog, builtin: yaml, appliedAt: 'start' });

describe('the rule', () => {
  it('moves an alias to the newest version, gives way where the effort is gone, leaves whole names', () => {
    const { preference, moved, skipped } = followPreference(preferenceOf(), after);
    expect(moved).toEqual([
      { alias: 'sonnet', from: 'claude-sonnet-5-5', to: 'claude-sonnet-5-6' },
      { alias: 'opus', from: 'claude-opus-5-5', to: 'claude-opus-5-6' },
    ]);
    // review has it only as a spare: not one of those who used it.
    expect(skipped).toEqual([
      { text: 'opus:xhigh', problem: 'unsupported_effort', model: 'claude-opus-5-6', usedBy: ['design'] },
    ]);
    expect(applyPreference(preference, 'subscription').defaults).toMatchObject({
      router: { model: 'claude-sonnet-5-6', effort: 'high' },
      default: { model: 'claude-opus-5-6', effort: 'high' },
      design: { agent: 'codex', model: 'gpt-6.2-sol' },
      review: { agent: 'codex', model: 'gpt-6.2-sol' },
      pinned: { model: 'claude-opus-5-5', effort: 'high' },
    });
  });

  it('names the model that is gone, and what works now without having worked before', () => {
    const start = preferenceOf('router: {models: [sonnet]}\nworker: {models: [claude-opus-5-5, agy/neon]}');
    const { moved, skipped } = followPreference(start, {
      claude: { 'claude-sonnet-5-5': all },
      codex,
      agy: { 'gemini-4-neon': [] },
    });
    expect(moved).toEqual([{ alias: 'neon', from: null, to: 'gemini-4-neon' }]);
    expect(skipped).toEqual([
      { text: 'claude-opus-5-5', problem: 'unknown_model', model: 'claude-opus-5-5', usedBy: ['default'] },
    ]);
  });

  it('leaves an entry an older version kept from the Router until the file is read again', () => {
    const start = preferenceOf();
    for (const problem of ['claude_only', 'router_unsupported'] as const) {
      start.router.models = [{ text: 'sol', choice: null, problem }, ...preferenceOf().router.models];
      expect(followPreference(start, after).preference.router.models.map((m) => m.problem)).toEqual([problem, null]);
    }
  });
});

describe('a name of Pi’s', () => {
  const anthropic = { 'anthropic/claude-opus-5-5': all, 'anthropic/claude-sonnet-5-5': all };
  const start = preferenceOf('router: {models: [sonnet]}\nworker: {models: [pi/opus:high, sonnet]}', {
    ...before,
    pi: anthropic,
  });
  const follow = (pi: AgentCatalog['pi']) => {
    const { preference, moved, skipped } = followPreference(start, { ...before, pi });
    return { used: applyPreference(preference, 'subscription').defaults.default, moved, skipped };
  };

  it('moves to the version Pi has now', () => {
    expect(follow({ ...anthropic, 'anthropic/claude-opus-5-6': all })).toEqual({
      used: { agent: 'pi', model: 'anthropic/claude-opus-5-6', effort: 'high' },
      moved: [{ alias: 'pi/opus', from: 'anthropic/claude-opus-5-5', to: 'anthropic/claude-opus-5-6' }],
      skipped: [],
    });
  });

  it('gives way when the new version has no such effort, and names that version', () => {
    expect(follow({ ...anthropic, 'anthropic/claude-opus-5-6': ['low'] }).skipped).toEqual([
      { text: 'pi/opus:high', problem: 'unsupported_effort', model: 'anthropic/claude-opus-5-6', usedBy: ['default'] },
    ]);
  });

  it('gives way when another provider has it too: nobody but the user says which one pays', () => {
    expect(follow({ ...anthropic, 'openrouter/anthropic/claude-opus-5.5': all })).toEqual({
      used: { agent: 'claude', model: 'claude-sonnet-5-5', effort: null },
      moved: [],
      skipped: [
        { text: 'pi/opus:high', problem: 'ambiguous_provider', model: 'anthropic/claude-opus-5-5', usedBy: ['default'] },
      ],
    });
  });

  it('gives way when its provider is logged out, and stays when Pi has none left or does not answer', () => {
    expect(follow({ 'openai/gpt-6.2-sol': all }).skipped).toEqual([
      { text: 'pi/opus:high', problem: 'unknown_model', model: 'anthropic/claude-opus-5-5', usedBy: ['default'] },
    ]);
    // As for the others: that an Agent cannot be asked says nothing against its models.
    for (const pi of [false as const, undefined])
      expect(follow(pi)).toEqual({
        used: { agent: 'pi', model: 'anthropic/claude-opus-5-5', effort: 'high' },
        moved: [],
        skipped: [],
      });
  });
});

async function setup(yaml = YAML) {
  const w = await seam();
  let catalog = before;
  w.host.agentCatalog = () => catalog;
  const id = w.create(applyPreference(preferenceOf(yaml), 'subscription'));
  const events = () =>
    w
      .thread(id)
      .filter((entry) => entry.kind === 'system.event')
      .map((entry) => entry.content.event);
  return {
    w,
    id,
    events,
    /** The device answers with other models; the host then tells the open Coordinators. */
    answers: (next: AgentCatalog) => (catalog = next),
  };
}

const said = async (w: Seam, id: string) => {
  w.say(id, 'go');
  await w.settle();
  await w.started(id);
};

describe('followCatalog', () => {
  it('stores the new models and records it for reference, without waking the Router', async () => {
    const { w, id } = await setup();
    w.clock.advance(1000);
    const result = w.coordinators.followCatalog(id, after);
    expect(result.moved.map((m) => m.to)).toEqual(['claude-sonnet-5-6', 'claude-opus-5-6']);
    const row = w.coordinator(id);
    expect(row.defaults).toMatchObject({
      router: { model: 'claude-sonnet-5-6' },
      default: { model: 'claude-opus-5-6' },
      design: { model: 'gpt-6.2-sol' },
    });
    const [entry, ...others] = w.thread(id);
    expect(others).toEqual([]);
    expect(entry).toMatchObject({ kind: 'system.event', from: 'system', to: 'router', expects: 'info' });
    expect(entry!.content).toEqual({ event: 'models_changed', ...result, preference: row.preference });
    await w.settle();
    expect(w.batches(id)).toEqual([]);
    expect(row.routerState).toBe('idle');
  });

  it('writes nothing when nothing changes, when it ended, or on a row from before preferences', async () => {
    const { w, id } = await setup();
    const legacy = w.create();
    const unchanged = (coordinator: string, catalog: AgentCatalog) => {
      const row = w.coordinator(coordinator);
      const thread = w.thread(coordinator);
      expect(w.coordinators.followCatalog(coordinator, catalog)).toEqual({ moved: [], skipped: [] });
      expect(w.coordinator(coordinator)).toEqual(row);
      expect(w.thread(coordinator)).toEqual(thread);
    };
    w.clock.advance(1000);
    for (const catalog of [before, {}, { ...before, claude: false as const }]) unchanged(id, catalog);
    unchanged(legacy, after);
    w.coordinators.followCatalog(id, after);
    unchanged(id, after);
    w.coordinators.end(id);
    unchanged(id, before);
  });

  it('changes nothing at all when the Router would have no model left', async () => {
    const { w, id } = await setup('router: {models: [opus:xhigh]}\nworker: {models: [sonnet]}');
    const row = w.coordinator(id);
    expect(w.coordinators.followCatalog(id, after)).toEqual({ moved: [], skipped: [] });
    expect(w.coordinator(id)).toEqual(row);
    expect(w.thread(id)).toEqual([]);
  });

  it('leaves running Workers and the Router’s session, and opens later ones on the new model', async () => {
    const { w, id, answers } = await setup();
    await said(w, id);
    const session = w.current(id);
    const model = (name: string) => w.coordinators.worker(id, name)?.model;
    expect(w.call(id, 'open_worker', { name: 'early', message: 'go' })).toMatchObject({ ok: true });
    answers(after);
    w.coordinators.followCatalog(id, after);
    expect(w.call(id, 'open_worker', { name: 'late', message: 'go' })).toMatchObject({ ok: true });
    expect(w.call(id, 'open_worker', { name: 'pinned', role: 'pinned', message: 'go' })).toMatchObject({ ok: true });
    expect([model('early'), model('late'), model('pinned')]).toEqual([
      'claude-opus-5-5',
      'claude-opus-5-6',
      'claude-opus-5-5',
    ]);
    expect(w.current(id)).toBe(session);
    expect(w.routerSessions(id)).toHaveLength(1);
  });

  it('keeps what was changed for this Coordinator, by the Router or the user', async () => {
    const { w, id, answers } = await setup();
    await said(w, id);
    const caller = { coordinatorId: id, sessionId: w.current(id) };
    const patch = {
      roles: [{ name: 'design', models: ['sonnet:low'], instructions: 'Draw first.' }],
      guideline: { text: 'Mine' },
    };
    expect(await w.coordinators.callToolAsync(caller, 'set_preference', patch)).toMatchObject({ ok: true });
    const user = { agent: 'claude', model: 'claude-opus-5-5', effort: 'low' } as const;
    await w.coordinators.switchRouterModel(id, { model: user }, 'user');
    const { overrides } = w.coordinator(id).preference!;
    answers(after);
    w.coordinators.followCatalog(id, after);
    const row = w.coordinator(id);
    expect(row.defaults).toMatchObject({ router: user, design: { model: 'claude-sonnet-5-6', effort: 'low' } });
    expect(row.preference).toMatchObject({ overrides });
    expect(row.ownGuidelines).toEqual(['Mine']);
    expect(row.preference!.roles[0]).toMatchObject({ name: 'design', instructions: 'Draw first.' });
  });
});

describe('reopen', () => {
  it('follows what the device has by then, before the Router gets a session', async () => {
    const { w, id, answers, events } = await setup();
    await said(w, id);
    w.coordinators.end(id);
    answers(after);
    w.coordinators.followCatalog(id, after);
    expect(events()).not.toContain('models_changed');
    w.coordinators.reopen(id);
    expect(events().slice(-2)).toEqual(['coordinator_reopened', 'models_changed']);
    expect(w.coordinator(id).defaults.default.model).toBe('claude-opus-5-6');
    await w.settle();
    const start = w.runner.of('start').at(-1)!.payload as { model?: string };
    expect(w.routerSessions(id)).toHaveLength(2);
    expect(start.model).toBe('claude-sonnet-5-6');
  });

  it('records nothing when the models are the same', async () => {
    const { w, id, events } = await setup();
    w.coordinators.end(id);
    w.coordinators.reopen(id);
    expect(events()).toEqual(['coordinator_ended', 'coordinator_reopened']);
  });
});

it('tells the Router what the words name now, who uses another entry, and from when (snapshot)', async () => {
  const { w, id } = await setup(
    [
      'router: {models: [sonnet:xhigh, sol:high]}',
      'worker: {models: [opus:xhigh]}',
      'roles:',
      '  - {name: design, description: Design, models: [opus:xhigh, sol:high]}',
      '  - {name: review, description: Review, models: [sol:high, claude-opus-5-5]}',
      '  - {name: scout, description: Scout, models: [agy/neon]}',
    ].join('\n'),
  );
  w.coordinators.followCatalog(id, {
    claude: { 'claude-opus-5-6': ['high'], 'claude-sonnet-5-6': all },
    codex,
    agy: { 'gemini-4-neon': [] },
  });
  const entry = w.thread(id).at(-1)!;
  expect(batchEntryHeader(entry)).toMatchObject({ kind: 'system.event' });
  const brief = routerBrief(makeCtx(w.host), w.db, w.coordinator(id));
  const text = entryText(entry);
  await expect(
    [text, brief.slice(brief.indexOf('sonnet now'))].join('\n\n--- in a brief ---\n') + '\n',
  ).toMatchFileSnapshot('./messages/models-changed.txt');
});
