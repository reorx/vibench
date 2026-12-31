import { crdDeputyPreferences } from '../src/schema.ts';
import { expect, it } from '@vibench/test-kit';
import { fc, runs } from './support/property.ts';
import { deputyWorld } from './support/deputy.ts';

it('edits only a unique passage and publishes the exact change across Coordinators', async () => {
  const { w, id, other, ask, up, inputs, look, session } = await deputyWorld();
  const api = w.coordinators;
  const original = '# Choices\n\n- test α\n- test β\n';
  api.setDeputyPreferences(original, '');
  await ask();
  await up();
  const first = session();
  await look([{ id: 'Q1' }]);
  w.say(other, 'Start');
  await w.settle();
  const edit = (change: object) =>
    api.callToolAsync({ coordinatorId: other, sessionId: w.current(other) }, 'set_preference', {
      deputy_preferences: change,
    });
  expect(await edit({})).toMatchObject({ ok: true, text: original });
  for (const old of ['test', 'missing', '']) expect((await edit({ old, new: 'bad' })).ok).toBe(false);
  expect((await edit({ new: 'a'.repeat(10000) })).ok).toBe(false);
  expect(api.autopilotSettings().preferences).toBe(original);
  expect((await edit({ old: 'test α', new: '  test Ω  ' })).ok).toBe(true);
  const next = original.replace('test α', '  test Ω  ');
  expect(api.autopilotSettings().preferences).toBe(next);
  expect(w.db.select().from(crdDeputyPreferences).all()).toMatchObject([
    { n: 1, by: 'user', text: original },
    { n: 2, by: 'router', coordinatorId: other, text: next },
  ]);
  expect(w.thread(other).filter((e) => e.content.event === 'deputy_preferences_changed')).toMatchObject([
    { content: { old: 'test α', new: '  test Ω  ' } },
  ]);
  expect(() => api.setDeputyPreferences('overwrite', original)).toThrow();
  await ask();
  expect(session()).toBe(first);
  expect(inputs().at(-1)).toContain(next);
});

it('preserves every character outside the passage through add, replace and delete', async () => {
  const t = await deputyWorld();
  const api = t.w.coordinators;
  const edit = async (change: object) => {
    const result = await api.callToolAsync({ coordinatorId: t.id, sessionId: t.w.current(t.id) }, 'set_preference', {
      deputy_preferences: change,
    });
    expect(result.ok).toBe(true);
    return api.autopilotSettings().preferences;
  };
  await fc.assert(
    fc.asyncProperty(fc.string(), fc.string(), async (left, right) => {
      const text = left + '🍏' + right;
      api.setDeputyPreferences(text, api.autopilotSettings().preferences);
      expect(await edit({ new: '🚥' })).toBe(text + '🚥');
      expect(await edit({ old: '🍏', new: '🫐' })).toBe(left + '🫐' + right + '🚥');
      expect(await edit({ old: '🫐', new: '' })).toBe(left + right + '🚥');
    }),
    { numRuns: runs(25) },
  );
});
