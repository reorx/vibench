import { crdNotices } from '@vibench/coordinator';
import { expect, it } from '@vibench/test-kit';
import { claude } from '@vibench/sessions/testing';
import { flagWaits } from '../../web/src/lib/coordinator-flags.ts';
import { eq } from 'drizzle-orm';
import { coordinatorProject } from './support/coordinator.ts';
import { fc } from './support/property.ts';
import { reviewing } from './support/reviews.ts';

it('keeps blocking independent of attention across user actions, delivery, updates and closure (fixed seed)', async () => {
  const env = await coordinatorProject();
  const { server, dispatcher, host, user, coordinators } = env;
  const { router, id, call } = await reviewing(env);
  expect(call('create_task', { title: 'Release', content: 'Ship' }).ok).toBe(true);
  const { db } = server.runtime;
  server.runtime.coordinatorNotices.halt();
  const bit = fc.constantFrom(true, false, undefined);
  const change = fc.record({ blocking: bit, can_act_now: bit });
  const action = fc.oneof(fc.constantFrom('shelve', 'undo', 'report', 'cancel', 'turn'), change);
  let n = 0;
  await fc.assert(
    fc.asyncProperty(fc.array(action, { minLength: 8, maxLength: 16 }), async (steps) => {
      const flag = 'F' + ++n;
      expect(call('open_flag', { title: '试用新版', impact: '发布等它', blocking: true, links: ['T1'] }).ok).toBe(true);
      const notices = () =>
        db
          .select()
          .from(crdNotices)
          .where(eq(crdNotices.coordinatorId, id))
          .all()
          .filter((row) => row.event === 'flag' && row.ref === flag);
      let previous = host.detail(id, user).flags[n - 1]!;
      let count = notices().length;
      let lastRead = 0;
      for (const op of [...steps, 'close' as const]) {
        const before = previous;
        server.clock.advance(1000);
        const mark = before.shelved ?? before.reported;
        if (op === 'turn') {
          lastRead = host.say(id, { text: '进展呢' }, user).entry.seq;
          const sends = dispatcher.commandsNamed('session.send');
          const inputId = sends.at(-1)!.payload.inputId!;
          for (const event of claude.turn({ inputs: [inputId], reply: '收到' })) {
            const fixture =
              event.name === 'session.message' ? 'event.session.message.assistant' : `event.${event.name}`;
            const sent = dispatcher.emit(fixture, {
              sessionId: router,
              name: event.name,
              payload: event.payload,
            } as never);
            await dispatcher.waitForAck(router, sent.seq);
          }
          await dispatcher.waitForCommand('session.send', sends.length);
        } else if (op === 'close') {
          expect(call('update_flag', { id: flag, status: 'closed' }).ok).toBe(true);
        } else if (typeof op === 'object') {
          expect(call('update_flag', { id: flag, state: '进展', ...op }).ok).toBe(true);
        } else {
          if (op === 'report') host.say(id, { text: '', handled: flag }, user);
          if (op === 'cancel' && mark && mark.entry > lastRead) host.cancelMessage(id, mark.entry);
          if ((op === 'shelve' && flagWaits(before)) || (op === 'undo' && before.shelved))
            host.say(id, { text: '', shelve: { flag, on: op === 'shelve' } }, user);
        }
        const recorded = notices();
        if (typeof op === 'string' && op !== 'close' && op !== 'turn') expect(recorded).toHaveLength(count);
        count = recorded.length;
        const { flags, summary } = host.detail(id, user);
        const row = flags[n - 1]!;
        const waiting = row.status === 'open' && row.canActSince !== null && !row.shelved && !row.reported;
        expect(row.blocking).toBe(
          op === 'close' ? false : typeof op === 'object' ? (op.blocking ?? before.blocking) : before.blocking,
        );
        if (typeof op === 'object') {
          const can = op.can_act_now ?? op.blocking;
          expect(!!row.canActSince).toBe(can ?? !!before.canActSince);
          expect(row.shelved).toEqual(can === undefined ? before.shelved : null);
        }
        if (row.shelved) expect(row).toMatchObject({ status: 'open', reported: null, canActSince: expect.any(String) });
        expect(flagWaits(row)).toBe(waiting);
        expect(summary.attention.some((x) => x.kind === 'flag' && x.n === n)).toBe(waiting);
        previous = row;
        const alive = recorded.filter((x) => coordinators.notices.check(id, x.id, server.clock.now()) === 'live');
        expect(alive).toHaveLength(waiting ? 1 : 0);
      }
    }),
    { numRuns: Number(process.env.VIBENCH_PROPERTY_RUNS) || 10, endOnFailure: true },
  );
});
