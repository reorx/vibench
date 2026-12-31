import { configureAdvisor } from './support/advisor.ts';
import { describe, expect, it } from '@vibench/test-kit';
import { entryBody } from '../src/composer/batch.ts';
import { routerBrief } from '../src/composer/brief.ts';
import { makeCtx } from '../src/context.ts';
import type { ToolResult } from '../src/index.ts';
import { currentSession } from '../src/workers/sessions.ts';
import { fc, runs } from './support/property.ts';
import { scripted, seam } from './support/world.ts';

const MINUTE = 60_000;

function reply(result: ToolResult): string {
  if (!result.ok) throw new Error(result.reason);
  return result.text;
}

async function story(truncateLimit?: number) {
  const w = await scripted({ clockEveryMs: 0, truncateLimit });
  const id = w.create();
  w.say(id, 'Check on CI later.');
  await w.settle();
  const sent = w.router.sent[0]!;
  const call = (tool: string, args: unknown = {}) => w.call(sent, tool, args);
  const set = (after_minutes: number, text = 'Check CI') => call('set_reminder', { after_minutes, text });
  const cancel = (id: string) => call('cancel_reminder', { id });
  const due = () => w.thread(id).filter((entry) => entry.content.event === 'reminder_due');
  const at = (ms = 0) => new Date(w.clock.at + ms).toISOString();
  return { w, id, sent, call, set, cancel, due, at };
}

describe('the Router’s reminders', () => {
  it('survives a package restart and wakes the Router exactly once at the due time', async () => {
    const { w, id, due, at } = await story();
    const dueAt = at(2 * MINUTE);
    w.router.play({ calls: [{ tool: 'set_reminder', args: { after_minutes: 2, text: 'Check CI' } }] });
    await w.settle();
    await w.tick(MINUTE);
    w.coordinators.close();
    w.reopen().recover();
    await w.tick(MINUTE - 1);
    expect(due()).toEqual([]);
    await w.tick(1);
    expect(due()).toEqual([
      expect.objectContaining({
        kind: 'system.event',
        expects: 'act',
        at: dueAt,
        links: [],
        inBatch: 2,
        content: { event: 'reminder_due', reminders: [{ id: 'R1', text: 'Check CI', dueAt }] },
      }),
    ]);
    expect(w.router.sent[1]!.text).toContain(`R1 · ${dueAt} · Check CI`);
    await w.tick();
    w.coordinators.close();
    w.reopen().recover();
    await w.tick(MINUTE);
    expect(due()).toHaveLength(1);
    expect(w.router.sent).toHaveLength(2);
  });

  it('does not wake for a cancelled reminder and never reuses its ID', async () => {
    const { w, due, set, cancel } = await story();
    expect(reply(set(1))).toContain('R1');
    expect(reply(cancel('R1'))).toContain('R1');
    expect(reply(set(2))).toContain('R2');
    w.router.play();
    await w.tick(MINUTE);
    expect(due()).toEqual([]);
    expect(w.router.sent).toHaveLength(1);
    await w.tick(MINUTE);
    expect(due()[0]?.content.reminders).toEqual([expect.objectContaining({ id: 'R2' })]);
  });

  it.each(['cancel', 'tick'] as const)(
    '%s wins when cancellation and firing occur at the same instant',
    async (first) => {
      const { w, set, call, cancel, due } = await story();
      expect(set(1).ok).toBe(true);
      w.router.play();
      w.clock.advance(MINUTE);
      if (first === 'cancel') {
        expect(cancel('R1').ok).toBe(true);
        await w.tick();
        expect(due()).toEqual([]);
        expect(reply(call('read', { id: 'R1' }))).toContain('status: cancelled');
      } else {
        await w.tick();
        expect(cancel('R1')).toMatchObject({ ok: false, reason: expect.stringMatching(/already fired/) });
        expect(due()).toHaveLength(1);
        expect(reply(call('read', { id: 'R1' }))).toContain('status: fired');
      }
    },
  );

  it('wakes with one entry and one batch for all reminders that became due while ended', async () => {
    const { w, id, set, due, at } = await story();
    const reminders = [
      { id: 'R2', text: 'Earlier', dueAt: at(MINUTE) },
      { id: 'R1', text: 'Later', dueAt: at(2 * MINUTE) },
      { id: 'R3', text: 'Same time', dueAt: at(2 * MINUTE) },
    ];
    expect(set(2, 'Later').ok).toBe(true);
    expect(set(1, 'Earlier').ok).toBe(true);
    expect(set(2, 'Same time').ok).toBe(true);
    w.router.play();
    w.coordinators.end(id);
    await w.tick(3 * MINUTE);
    expect(due()).toEqual([]);
    w.coordinators.reopen(id);
    await w.tick();
    expect(due()).toEqual([
      expect.objectContaining({
        at: at(),
        inBatch: w.router.sent[1]!.batch,
        content: { event: 'reminder_due', reminders },
      }),
    ]);
    expect(w.router.sent).toHaveLength(2);
    for (const reminder of reminders) expect(w.router.sent[1]!.text).toContain(reminder.text);
  });

  it.each([6_000, 80])('gives every merged reminder whole with truncateLimit %i', async (limit) => {
    const { w, id, set, due, at } = await story(limit);
    const notes = Array.from({ length: 20 }, (_, i) => `item-${i + 1} `.padEnd(500, 'x'));
    const dueAt = at(MINUTE);
    for (const text of notes) reply(set(1, text));
    w.router.play();
    await w.settle();
    await w.tick(MINUTE);
    const [entry, ...more] = due();
    expect(more).toEqual([]);
    expect(entry!.content.reminders).toHaveLength(20);
    expect(w.coordinators.reminders(id)).toEqual([]);
    expect(w.router.sent).toHaveLength(2);
    const next = w.router.sent[1]!;
    const read = reply(w.call(next, 'read', { id: `E:${entry!.seq}` }));
    const brief = routerBrief(makeCtx(w.host), w.db, w.coordinator(id));
    const missing = (text: string) =>
      notes.flatMap((note, i) => (text.includes(`R${i + 1} · ${dueAt} · ${note}`) ? [] : [`R${i + 1}`]));
    expect({ batch: missing(next.text), read: missing(read), brief: missing(brief) }).toEqual({
      batch: [],
      read: [],
      brief: [],
    });
  });

  it('keeps generated reminder bodies verbatim at any truncation limit', async () => {
    const { w, set, due } = await story();
    reply(set(1));
    w.router.play();
    await w.tick(MINUTE);
    const entry = due()[0]!;
    const dueAt = entry.at;
    const note = fc.array(fc.constantFrom('a', '𠮷', '😀', '\n', ' '), { maxLength: 499 });
    fc.assert(
      fc.property(
        fc.array(note, { minLength: 1, maxLength: 4 }),
        fc.integer({ min: 1, max: 6_000 }),
        (notes, limit) => {
          const reminders = notes.map((chars, i) => ({ id: `R${i + 1}`, dueAt, text: `a${chars.join('')}` }));
          const body = entryBody(w.db, { ...entry, content: { event: 'reminder_due', reminders } }, limit);
          for (const { id, text } of reminders) expect(body).toContain(`${id} · ${dueAt} · ${text}`);
        },
      ),
    );
  });

  it('keeps a reminder pending if writing the due entry rolls back', async () => {
    const { w, id, set, due } = await story();
    expect(set(1).ok).toBe(true);
    w.router.play();
    w.client.exec(`
      CREATE TRIGGER reject_reminder_entry BEFORE INSERT ON crd_entries
      WHEN json_extract(NEW.content, '$.event') = 'reminder_due'
      BEGIN SELECT RAISE(ABORT, 'test reminder entry failure'); END
    `);
    await w.tick(MINUTE);
    expect(due()).toEqual([]);
    expect(w.coordinators.reminders(id).map((r) => r.id)).toEqual(['R1']);
    expect(w.logs).toContainEqual(
      expect.objectContaining({ level: 'error', fields: expect.objectContaining({ clock: 'reminders' }) }),
    );
    w.client.exec('DROP TRIGGER reject_reminder_entry');
    await w.tick();
    expect(due()).toHaveLength(1);
    expect(w.coordinators.reminders(id)).toEqual([]);
  });

  it('reports both successful writes as already done when a Router attempt is retried', async () => {
    const { w, id, sent } = await story();
    w.router.play({
      calls: [
        { tool: 'set_reminder', args: { after_minutes: 2, text: 'Check CI' } },
        { tool: 'cancel_reminder', args: { id: 'R1' } },
        { tool: 'cancel_reminder', args: { id: 'R2' } },
      ],
      end: { failed: 'turn_error', sawTurnEnd: true },
    });
    await w.tick();
    const retried = w.router.sent[1]!;
    expect(retried.batch).toBe(sent.batch);
    expect(retried.text).toContain('set_reminder {"after_minutes":2,"text":"Check CI"} → R1');
    expect(retried.text).toContain('cancel_reminder {"id":"R1"} → R1');
    expect(retried.text).not.toContain('cancel_reminder {"id":"R2"}');
    expect(w.coordinators.reminders(id)).toEqual([]);
  });

  it('includes pending reminders in the Status of a new Router session’s brief', async () => {
    const { w, id, set, call, at } = await story();
    const dueAt = at(3 * MINUTE);
    expect(set(3, 'Check the deploy').ok).toBe(true);
    const status = reply(call('read_status'));
    const next = w.say(id, 'Use a fresh session.');
    const brief = routerBrief(makeCtx(w.host), w.db, w.coordinator(id), { before: next });
    const section = `## reminders\nR1 · ${dueAt} · Check the deploy`;
    expect(status).toContain(section);
    expect(brief).toContain(section);
  });

  it('lists only pending reminders for this Coordinator in due order and reads each state by ID', async () => {
    const { w, id, set, call, cancel, at, due } = await story();
    const createdAt = at();
    const earlier = at(2 * MINUTE);
    const later = at(3 * MINUTE);
    expect(set(3, 'Later').ok).toBe(true);
    expect(set(2, 'Earlier').ok).toBe(true);
    expect(set(1, 'Due').ok).toBe(true);
    expect(set(1, 'Cancelled').ok).toBe(true);
    expect(cancel('R4').ok).toBe(true);
    w.router.play();
    const other = w.create();
    w.say(other, 'Another Coordinator.');
    await w.settle();
    const otherSent = w.router.unplayed()[0]!;
    expect(w.call(otherSent, 'set_reminder', { after_minutes: 1, text: 'Separate R1' }).ok).toBe(true);
    await w.tick(MINUTE);
    expect(due()[0]?.content.reminders).toEqual([{ id: 'R3', dueAt: at(), text: 'Due' }]);
    expect(w.coordinators.reminders(id)).toEqual([
      { id: 'R2', dueAt: earlier, text: 'Earlier', createdAt },
      { id: 'R1', dueAt: later, text: 'Later', createdAt },
    ]);
    expect(w.coordinators.reminders(other)).toEqual([]);
    expect(reply(call('list', { what: 'reminders' }))).toBe(`R2 · ${earlier} · Earlier\nR1 · ${later} · Later`);
    expect(reply(call('read', { id: 'R1' }))).toContain('status: pending');
    expect(reply(call('read', { id: 'R3' }))).toContain('status: fired');
    expect(reply(call('read', { id: 'R4' }))).toContain('status: cancelled');
  });

  it('accepts both duration limits and fractions, and rejects values outside the interval', async () => {
    const { w, id, call, at } = await story();
    for (const invalid of [0.999, 10080.001, '1', Infinity, NaN]) {
      expect(call('set_reminder', { after_minutes: invalid, text: 'Check CI' })).toMatchObject({
        ok: false,
        reason: expect.stringMatching(/after_minutes/),
      });
    }
    for (const valid of [1, 1.25, 10080])
      expect(reply(call('set_reminder', { after_minutes: valid, text: 'Check CI' }))).toContain(at(valid * MINUTE));
    expect(w.coordinators.reminders(id).map((r) => r.id)).toEqual(['R1', 'R2', 'R3']);
  });

  it('checks the text limit in code points and keeps accepted text verbatim', async () => {
    const { w, id, set } = await story();
    for (const invalid of ['', '\t\n\u3000', '😀'.repeat(501)])
      expect(set(1, invalid)).toMatchObject({ ok: false, reason: expect.stringMatching(/text/) });
    const text = ` ${'😀'.repeat(497)}\nZ`;
    expect(set(1, text).ok).toBe(true);
    expect(w.coordinators.reminders(id)).toEqual([expect.objectContaining({ id: 'R1', text })]);
  });

  it('applies the same text rule to generated strings with varying UTF-16 widths', async () => {
    const { set } = await story();
    const chunks = fc.array(
      fc.tuple(fc.constantFrom('a', '𠮷', '😀', '\t', '\n', '\u3000'), fc.integer({ min: 1, max: 510 })),
      { minLength: 1, maxLength: 3 },
    );
    fc.assert(
      fc.property(chunks, (sample) => {
        const text = sample.map(([character, count]) => character.repeat(count)).join('');
        const length = sample.reduce((sum, [, count]) => sum + count, 0);
        const nonblank = sample.some(([character]) => character.trim() !== '');
        expect(set(1, text).ok).toBe(nonblank && length <= 500);
      }),
      { numRuns: runs(80) },
    );
  });

  it('reports missing, fired and previously cancelled reminders separately', async () => {
    const { w, set, cancel } = await story();
    expect(set(1).ok).toBe(true);
    expect(set(2).ok).toBe(true);
    expect(cancel('R2').ok).toBe(true);
    await w.tick(MINUTE);
    expect(cancel('R3')).toMatchObject({ ok: false, reason: expect.stringMatching(/No reminder R3/) });
    expect(cancel('R1')).toMatchObject({ ok: false, reason: expect.stringMatching(/R1 has already fired/) });
    expect(cancel('R2')).toMatchObject({ ok: false, reason: expect.stringMatching(/R2 was already cancelled/) });
  });

  it('rejects a reminder ID in links supplied to record_decision', async () => {
    const { set, call } = await story();
    expect(set(1).ok).toBe(true);
    expect(call('record_decision', { chose: 'Wait for CI', why: 'CI is running', links: ['R1'] })).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/links/),
    });
  });

  it('keeps reminders out of Worker tools, reads, and Status, including for advisors', async () => {
    const w = await seam({ clockEveryMs: 0 });
    const id = w.create();
    configureAdvisor(w, id);
    w.say(id, 'Check on CI later.');
    await w.settle();
    await w.started(id);
    const text = 'Private reminder to check CI';
    expect(w.call(id, 'set_reminder', { after_minutes: 1, text }).ok).toBe(true);
    const setEntry = w.thread(id).find((entry) => entry.content.tool === 'set_reminder')!;
    for (const { name, role } of [
      { name: 'builder', role: 'execute' },
      { name: 'guide', role: 'advisor' },
    ]) {
      expect(w.call(id, 'open_worker', { name, role, message: 'Help with the build' }).ok).toBe(true);
      const sessionId = currentSession(w.db, id, name)!.sessionId;
      await w.started(id, { sessionId });
      const tools = w.coordinators.toolsFor({ coordinatorId: id, sessionId }).map((tool) => tool.name);
      expect(tools).not.toContain('set_reminder');
      expect(tools).not.toContain('cancel_reminder');
      expect(w.call(id, 'list', { what: 'reminders' }, sessionId).ok).toBe(false);
      expect(reply(w.call(id, 'list', { what: 'workers' }, sessionId))).not.toContain(text);
      const status = reply(w.call(id, 'read_status', {}, sessionId));
      expect(status).not.toContain(text);
      expect(status).not.toContain('reminders:');
      expect(w.call(id, 'read', { id: 'R1' }, sessionId)).toMatchObject({
        ok: false,
        reason: expect.stringMatching(/Unavailable.*R1/),
      });
      expect(w.call(id, 'read', { id: `E:${setEntry.seq}` }, sessionId).ok).toBe(false);
    }
    await w.tick(MINUTE);
    const due = w.thread(id).find((entry) => entry.content.event === 'reminder_due')!;
    const advisor = currentSession(w.db, id, 'guide')!.sessionId;
    expect(w.call(id, 'read', { id: `E:${due.seq}` }, advisor).ok).toBe(false);
  });
});
