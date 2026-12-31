import { expect, it } from '@vibench/test-kit';
import type { AgentCatalog, AgentQuotaWindow } from '../src/host.ts';
import { effectivePreference, patchPreference } from '../src/preference/effective.ts';
import { followPreference } from '../src/preference/follow.ts';
import { type Model, quotaSuccessor } from '../src/preference/quota-switch.ts';
import { applyPreference } from '../src/preference/runtime.ts';
import { FakeFiles, FakeDeviceFiles } from './support/files.ts';
import { fc } from './support/property.ts';
import { scripted } from './support/world.ts';

const catalog = {
  claude: { 'claude-opus-5-5': ['high'], 'claude-sonnet-5-6': ['high'] },
  codex: { 'gpt-6.3-astra': ['medium'], 'gpt-6.2-sol': ['high'] },
  agy: { 'gemini-helium': [] },
};
const sonnet = { agent: 'claude', model: 'claude-sonnet-5-6', effort: null } as const;
const astra = { agent: 'codex', model: 'gpt-6.3-astra', effort: 'medium' } as const;
const helium = { agent: 'agy', model: 'gemini-helium', effort: null } as const;
const opus = { agent: 'claude', model: 'claude-opus-5-5', effort: null } as const;
const end = { failed: 'usage_limit', sawTurnEnd: true } as const;
const pref = (models: string) =>
  effectivePreference([], {
    builtin: `router: {models: [${models}]}\nworker: {models: [opus]}`,
    catalog,
    appliedAt: 'start',
  });
const reading = (agent: Model['agent'], window: string, left: number): AgentQuotaWindow => ({
  agent,
  window,
  usedPercent: 100 - left,
  exhausted: !left,
  resetsAt: null,
});
const readings = [
  reading('codex', 'codex:300', 96),
  reading('codex', 'codex:10080', 80),
  reading('agy', 'gemini-5h', 99),
  reading('agy', 'gemini-weekly', 45),
];

it('compares only applicable active windows, excludes unavailable agents before ranking and preserves table order', () => {
  const select = (windows: AgentQuotaWindow[], directory: AgentCatalog = catalog, window: string | null = null) =>
    quotaSuccessor(
      pref('opus'),
      opus,
      opus,
      [{ choice: opus, automatic: false, exhausted: { window, resetsAt: null } }],
      directory,
      windows,
      0,
      () => true,
    );
  expect(select(readings)).toEqual(astra);
  expect(select([...readings, reading('codex', 'astra:300', 0)])).toEqual(helium);
  expect(select([...readings, reading('codex', 'sol:300', 0)])).toEqual(astra);
  expect(select(readings, { ...catalog, codex: { 'gpt-6.3-astra': ['high'] } })).toEqual(helium);
  expect(select(readings, { agy: catalog.agy })).toEqual(helium);
  expect(select(readings, { codex: false })).toBeNull();
  expect(select([])).toEqual(astra);
  expect(select([reading('agy', 'gemini-5h', 1)])).toEqual(helium);
  expect(select([{ ...reading('agy', 'gemini-5h', 99), resetsAt: new Date(0).toISOString() }])).toEqual(astra);
  expect(select([reading('claude', 'seven_day_opus', 0)], catalog, 'seven_day_opus')).toEqual(sonnet);
  expect(select([reading('claude', 'seven_day', 0)], catalog, 'seven_day_opus')).toEqual(astra);
  expect(select([], catalog, 'seven_day')).toEqual(astra);
  expect(select([], catalog, 'unknown')).toEqual(astra);
});

it('uses the original list across manual changes, never inventing it for legacy overrides', () => {
  const set = (p: ReturnType<typeof pref>, text: string) =>
    patchPreference(p, { router: { models: [text] } }, catalog, 'user');
  const p = set(set(pref('opus,sonnet,missing,sol:high'), 'opus'), 'sonnet');
  const pick = () =>
    quotaSuccessor(p, sonnet, sonnet, [{ choice: sonnet, automatic: false }], catalog, [], 0, () => true);
  expect(pick()?.model).toBe('gpt-6.2-sol');
  expect(patchPreference(p, { router: { models: ['opus'] } }, catalog).router.fileModels).toBeUndefined();
  const manual = set(pref('astra:medium,sonnet'), 'sonnet');
  const refreshed = followPreference(manual, { ...catalog, codex: { 'gpt-6.2-sol': ['high'] } });
  expect(refreshed.preference.router.fileModels?.[0]?.problem).toBeTruthy();
  expect(refreshed.skipped[0]?.usedBy).toEqual([]);
  delete p.router.fileModels;
  expect(pick()).toBeNull();
  expect(set(p, 'opus').router.fileModels).toBeUndefined();
});

it('takes exactly the first usable successor regardless of duplicates, invalid entries and efforts', () => {
  fc.assert(
    fc.property(
      fc.array(fc.constantFrom('missing', 'sonnet', 'sonnet:high', 'sol:high', 'astra:medium', 'helium'), {
        minLength: 1,
      }),
      fc.boolean(),
      (tail, offline) => {
        const p = pref('sonnet,' + tail.join(','));
        const next = quotaSuccessor(
          p,
          sonnet,
          sonnet,
          [{ choice: sonnet, automatic: false }],
          catalog,
          [],
          0,
          (m) => !offline || m.agent !== 'codex',
        );
        const first = tail.find((x) => x === 'helium' || (!offline && (x === 'sol:high' || x === 'astra:medium')));
        expect(next?.model).toBe(
          first === 'helium' ? helium.model : first === 'sol:high' ? 'gpt-6.2-sol' : first ? astra.model : undefined,
        );
      },
    ),
  );
});

it('does not reuse a service under a newly resolved alias, or mix a paid route into the fallback list', () => {
  const p = pref('opus');
  const next = quotaSuccessor(
    p,
    astra,
    opus,
    [
      { choice: opus, automatic: false, exhausted: { window: 'seven_day', resetsAt: null } },
      { choice: astra, automatic: true },
    ],
    { ...catalog, codex: { 'gpt-6.4-astra': ['medium'] } },
    readings,
    0,
    () => true,
  );
  expect(next).toEqual(helium);
  const many = pref('opus,sonnet,sol:high');
  many.router.models.splice(1, 0, { text: 'pi/sol', problem: null, choice: { ...astra, agent: 'pi' } });
  many.router.models[2]!.choice = { ...sonnet, provider: 'api' };
  expect(
    quotaSuccessor(
      many,
      opus,
      opus,
      [{ choice: opus, automatic: false }],
      { ...catalog, pi: catalog.codex },
      [],
      0,
      () => true,
    )?.model,
  ).toBe('gpt-6.2-sol');
});

async function begin(models = 'sonnet') {
  const files = new FakeFiles();
  const w = await scripted({ agentCatalog: () => catalog, deviceFiles: new FakeDeviceFiles(), files });
  const id = w.create(applyPreference(pref(models), 'subscription'));
  w.coordinators.say(id, '  接着整理  ', {
    attachments: [{ ...files.keep(id, 'a.png', 'image'), width: 580, height: 310 }],
  });
  await w.settle();
  return { w, id };
}

it('rolls back, transfers one request and image with the decision, survives restart, stops on the last limit', async () => {
  const { w, id } = await begin();
  const first = w.router.play({
    calls: [{ tool: 'record_decision', args: { chose: 'Stripe', why: 'already used' } }],
    end,
    rollback: true,
  });
  expect(w.attempts(id)).toHaveLength(1);
  w.router.play({ end });
  const second = w.router.unplayed()[0]!;
  expect(second.choice).toEqual(astra);
  expect(second.images).toHaveLength(1);
  expect(second.images).toEqual(first.images);
  expect(second.text).toContain('Stripe');
  expect(second.text.split('  接着整理  ')).toHaveLength(2);
  w.reopen();
  w.router.play({ end }, first);
  expect(w.router.unplayed()).toHaveLength(1);
  w.router.play({ end });
  expect(w.router.unplayed()[0]?.choice).toEqual(helium);
  w.router.play({ end });
  expect(w.coordinator(id)).toMatchObject({ routerState: 'waiting', routerReason: { manual: true } });
  expect(w.attempts(id)).toHaveLength(3);
  expect(w.batches(id)[0]!.autoRetries).toBe(0);
  expect(w.thread(id).filter((e) => e.content.event === 'session_switched')).toHaveLength(2);
});

it('keeps the handoff through an ordinary failure and replacement, then honors a return to the configured model', async () => {
  const { w, id } = await begin();
  w.router.play({ end });
  w.router.play({ end: { failed: 'turn_error', sawTurnEnd: false } });
  await w.tick(1000);
  expect(w.router.unplayed()[0]?.choice).toEqual(astra);
  expect(w.batches(id)[0]!.autoRetries).toBe(1);
  await w.coordinators.switchRouterModel(id, { model: sonnet }, 'user');
  w.router.play({ end });
  expect(w.router.unplayed()[0]?.choice).toEqual(sonnet);
  expect(
    w
      .thread(id)
      .filter((e) => e.content.event === 'session_switched')
      .map((e) => e.content.reason),
  ).toEqual(['usage_limit', 'requested']);
});

it('distinguishes an automatic session outside the list from a manual one on a later batch', async () => {
  const { w, id } = await begin();
  w.router.play({ end });
  w.router.play();
  await w.settle();
  w.say(id, '下一批');
  await w.settle();
  w.host.agentQuota = () => [reading('claude', 'seven_day', 0)];
  w.router.play({ end });
  expect(w.router.unplayed()[0]?.choice).toEqual(helium);
  expect(w.batches(id)).toHaveLength(2);
});

it('lets an interrupt win over a simultaneous limit and leaves the next batch alone', async () => {
  const { w, id } = await begin();
  expect(w.coordinators.interruptRouter(id, 1)).toEqual({ interrupting: true });
  w.router.play({ end });
  expect(w.batches(id)[0]?.state).toBe('interrupted');
  expect(w.router.sent).toHaveLength(1);
  expect(w.thread(id).some((e) => e.content.event === 'session_switched')).toBe(false);
});

it('does not send later words in the brief and never wakes the old batch at its reset', async () => {
  const { w, id } = await begin();
  const until = new Date(w.clock.at + 60_000).toISOString();
  w.say(id, '留到下一轮');
  w.router.play({
    end: { ...end, limit: { resetsAt: until, continueAt: until, manual: false, manualReason: null, rearms: 0 } },
  });
  const handoff = w.router.unplayed()[0]!;
  expect(handoff.text).not.toContain('留到下一轮');
  w.router.play();
  await w.settle();
  expect(w.router.unplayed()[0]).toMatchObject({
    batch: 2,
    choice: astra,
    text: expect.stringContaining('留到下一轮'),
  });
  await w.tick(120_000);
  expect(w.router.sent).toHaveLength(3);
});

it('waits when the host blocks every candidate', async () => {
  const { w, id } = await begin();
  w.host.canStartRouter = () => false;
  w.router.play({ end });
  expect(w.coordinator(id).routerState).toBe('waiting');
  expect(w.router.sent).toHaveLength(1);
});

it('prioritizes an explicit target over ranking and never expands an out-of-list manual choice', async () => {
  const { w, id } = await begin();
  await w.coordinators.switchRouterModel(id, { model: helium }, 'user');
  w.router.play({ end });
  expect(w.router.unplayed()[0]?.choice).toEqual(helium);
  w.router.play({ end });
  expect(w.coordinator(id).routerState).toBe('waiting');
});
