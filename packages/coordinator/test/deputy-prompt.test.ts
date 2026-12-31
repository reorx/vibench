import { DEPUTY_PROMPT, DEPUTY_PROMPT_TAIL, deputySystemPrompt } from '@vibench/prompts';
import { describe, expect, it } from '@vibench/test-kit';
import { readSettings } from '../src/autopilot/settings.ts';
import { crdDeputyPrompts, crdSettings, crdWorkerSessions } from '../src/schema.ts';
import { recordPrompt } from '../src/store.ts';
import { CATALOG, type DeputyWorld, deputyWorld, MIN } from './support/deputy.ts';
import { item, planPageOf, submitPage } from './support/pages.ts';
import { reviewWorld } from './support/reviews.ts';
import { scripted } from './support/world.ts';

// The deputy's system prompt that the user can change (kb/plans/2026-12-31-autopilot-launch/index.md): which version is
// in force, when a session takes it, and what an update of Vibench's own does. How it is filled is in
// packages/prompts/test/deputy.test.ts.

const MINE = '  Mine: $& {{other}} at {{rate}}%.\n\n{{preferences}}\n\n  ';

type Api = DeputyWorld['w']['coordinators'];
const save = (api: Api, text: string) => api.setDeputyPrompt(text, api.deputyPrompt().text);
const versions = (t: DeputyWorld) => t.sessions().map(({ prompt }) => prompt);
/** The same database as a version of Vibench with another prompt of its own left it. */
const updated = (w: { db: DeputyWorld['w']['db'] }, at: string) =>
  recordPrompt(w.db, { text: 'What an older Vibench had.', by: 'builtin', at });

describe('which version is in force', () => {
  it('Vibench’s own until the user changes it, and again once they put it back word for word', async () => {
    const { w } = await deputyWorld({ off: true });
    const api = w.coordinators;
    const own = { text: DEPUTY_PROMPT, builtin: DEPUTY_PROMPT, changedAt: null, outdated: false };
    expect(api.deputyPrompt()).toMatchObject(own);
    expect(api.deputyPrompt().fixed.at(-1)).toBe(DEPUTY_PROMPT_TAIL);
    save(api, DEPUTY_PROMPT);
    expect(w.db.select().from(crdDeputyPrompts).all()).toHaveLength(1);
    save(api, MINE);
    expect(api.deputyPrompt()).toMatchObject({ ...own, text: MINE, changedAt: w.clock.now().toISOString() });
    save(api, DEPUTY_PROMPT);
    expect(api.deputyPrompt()).toMatchObject(own);
    expect(
      w.db
        .select()
        .from(crdDeputyPrompts)
        .all()
        .map(({ by }) => by),
    ).toEqual(['builtin', 'user', 'builtin']);
  });

  it('a save over a text the user has not seen, an empty one and one too long change nothing', async () => {
    const { w } = await deputyWorld({ off: true });
    const api = w.coordinators;
    save(api, MINE);
    const refused = [
      [() => api.setDeputyPrompt('Theirs', DEPUTY_PROMPT), 'deputy_prompt_changed'],
      [() => save(api, ' \n\t'), 'invalid_deputy_prompt'],
      [() => save(api, '字'.repeat(20_001)), 'invalid_deputy_prompt'],
    ] as const;
    for (const [run, code] of refused) {
      let error: unknown;
      try {
        run();
      } catch (thrown) {
        error = thrown;
      }
      expect([(error as { code?: string }).code, (error as { refusal?: string }).refusal]).toContain(code);
      expect(api.deputyPrompt().text).toBe(MINE);
    }
    // Counted as a person counts them.
    save(api, '😀'.repeat(20_000));
  });

  it('is kept when the hours, the preferences and the trials change, and changes none of them', async () => {
    const { w } = await deputyWorld({ off: true });
    const api = w.coordinators;
    save(api, MINE);
    const day = [{ from: '00:00', rest: 'off' as const }];
    api.setAutopilotDay(day, api.autopilotSettings().day);
    api.setDeputyPreferences('mine', '');
    api.setDeputyAlways(true);
    expect(api.deputyPrompt().text).toBe(MINE);
    save(api, `${MINE}more`);
    expect(readSettings(w.db)).toMatchObject({
      day,
      preferences: 'mine',
      preferencesBy: { by: 'user' },
      deputyAlways: true,
    });
  });

  it('an update brings Vibench’s new one to who changed nothing, and only says so to who did', async () => {
    for (const changed of [false, true]) {
      const w = await scripted({ agentCatalog: () => CATALOG });
      w.coordinators.close();
      w.db.delete(crdDeputyPrompts).run();
      updated(w, '2026-11-01T00:00:00.000Z');
      if (changed) {
        const deputyPrompt = recordPrompt(w.db, { text: MINE, by: 'user', at: '2026-11-02T00:00:00.000Z' });
        w.db.insert(crdSettings).values({ id: 1, day: [], deputyPrompt }).run();
      }
      const api = w.reopen();
      expect(api.deputyPrompt()).toMatchObject(
        changed ? { text: MINE, outdated: true } : { text: DEPUTY_PROMPT, changedAt: null, outdated: false },
      );
      // Saved again as it is: they have seen it.
      if (changed) save(api, MINE);
      expect(api.deputyPrompt().outdated).toBe(false);
      api.close();
      expect(w.reopen().deputyPrompt().outdated).toBe(false);
      expect(w.db.select().from(crdDeputyPrompts).all()).toHaveLength(changed ? 4 : 2);
    }
  });
});

describe('a session keeps the version it started with', () => {
  it('the next Question of each Coordinator goes to a new session with the new text; what was taken stays', async () => {
    const t = await deputyWorld();
    const api = t.w.coordinators;
    api.setDeputyPreferences('mine {{rate}}', '');
    await t.ask();
    await t.look([{ id: 'Q1' }]);
    const first = t.session();
    const taken = t.questions()[0];
    save(api, MINE);
    await t.w.settle();
    // Not before there is something to judge.
    expect(t.session()).toBe(first);
    await t.ask();
    expect(t.session()).not.toBe(first);
    expect(t.start().systemPrompt).toBe(deputySystemPrompt(75, 'mine {{rate}}', MINE));
    await t.look([{ id: 'Q2' }]);
    expect(t.questions()[0]).toEqual(taken);
    expect(t.questions()[1]).toMatchObject({ answeredBy: 'deputy' });
    // The same version: the same session.
    await t.ask();
    expect(versions(t)).toEqual([1, 2]);
    await t.look([{ id: 'Q3' }]);
    save(api, DEPUTY_PROMPT);
    await t.ask();
    expect(t.start().systemPrompt).toBe(deputySystemPrompt(75, 'mine {{rate}}'));
    expect(versions(t)).toEqual([1, 2, 3]);
  });

  it('asked while it still judges: both go to the new session, the old one ends', async () => {
    const t = await deputyWorld();
    await t.ask();
    await t.begin();
    const old = t.session();
    save(t.w.coordinators, MINE);
    await t.ask();
    expect(versions(t)).toEqual([1, 2]);
    await t.up();
    const [input] = t.inputs();
    expect(input).toContain('### Q1');
    expect(input).toContain('### Q2');
    expect(t.w.runner.of('stop', old)).toHaveLength(1);
    await t.look([{ id: 'Q1' }, { id: 'Q2' }]);
    expect(t.questions().map(({ answeredBy }) => answeredBy)).toEqual(['deputy', 'deputy']);
  });

  it('a judgement on its way when the user saves still counts', async () => {
    const t = await deputyWorld();
    await t.ask();
    await t.begin();
    save(t.w.coordinators, MINE);
    expect(t.judge([{ id: 'Q1' }]).ok).toBe(true);
    expect(t.questions()[0]).toMatchObject({ answeredBy: 'deputy' });
  });

  it('brought back after autopilot was off', async () => {
    const t = await deputyWorld();
    await t.ask();
    await t.look([{ id: 'Q1' }]);
    t.set({ level: 'off' });
    save(t.w.coordinators, MINE);
    t.set({ level: 'low' });
    await t.w.settle();
    await t.ask();
    expect(versions(t)).toEqual([1, 2]);
    expect(t.only().status).toBe('active');
    expect(t.start().systemPrompt).toBe(deputySystemPrompt(75, '', MINE));
  });

  it('a trial, which nobody waits for', async () => {
    const t = await deputyWorld({ off: true });
    const api = t.w.coordinators;
    api.setDeputyAlways(true);
    await t.ask();
    await t.look([{ id: 'Q1' }]);
    save(api, MINE);
    await t.ask();
    await t.look([{ id: 'Q2' }]);
    expect(versions(t)).toEqual([1, 2]);
    expect(t.questions()[1]!.deputy).toMatchObject({ state: 'left', sessionId: t.session(), touches: 'easy' });
  });

  it('a session from before versions were kept is taken for another one', async () => {
    const t = await deputyWorld();
    await t.ask();
    await t.look([{ id: 'Q1' }]);
    t.w.db.update(crdWorkerSessions).set({ prompt: null }).run();
    await t.ask();
    expect(versions(t)).toEqual([null, 1]);
  });

  it('a plan to look at', async () => {
    const t = await reviewWorld({ task: true, agentCatalog: () => CATALOG });
    const { id, w } = t;
    const api = w.coordinators;
    const page = (n: number) => planPageOf(item('C2', 'needs_user', { title: `Pay ${n}`, note: 'Check this.' }));
    const submit = async (n: number) => {
      expect(await submitPage(t, page(n))).toMatchObject({ ok: true });
      t.asked([`A1-${n}`]);
      await w.settle();
      return api.worker(id, 'deputy')!.sessions;
    };
    api.setAutopilot(id, { level: 'mid' });
    const [first] = await submit(1);
    await w.started(id, { sessionId: first!.sessionId });
    api.callTool({ coordinatorId: id, sessionId: first!.sessionId }, 'review_file', { id: 'A1-1', choices: [] });
    save(api, MINE);
    const next = (await submit(2)).find(({ sessionId }) => sessionId !== first!.sessionId)!;
    await w.started(id, { sessionId: next.sessionId });
    await w.settle();
    expect(w.inputs(id, next.sessionId).at(-1)!.text).toContain('A1-2');
    expect(t.state(1)?.deputy).toMatchObject({ state: 'looking', version: 2 });
  });
});

it('counts only the version in force: from 0 after a change, and again after going back', async () => {
  const t = await deputyWorld({ off: true });
  const api = t.w.coordinators;
  api.setDeputyAlways(true);
  const answered = async () => {
    await t.ask();
    const { n, askedEntry, recommend } = t.questions().at(-1)!;
    await t.look([{ id: `Q${n}` }]);
    api.answerGroup(t.id, askedEntry, [{ n, option: recommend }], 'user-1');
    await t.w.tick(MIN);
    return api.deputyAccuracy().counted;
  };
  expect(await answered()).toBe(1);
  expect(await answered()).toBe(2);
  for (const text of [MINE, DEPUTY_PROMPT]) {
    save(api, text);
    expect(api.deputyAccuracy()).toMatchObject({ counted: 0, since: null });
    expect(await answered()).toBe(1);
  }
});
