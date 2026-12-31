import { describe, expect, it } from '@vibench/test-kit';
import { CoordinatorsError, isNoticeMuted } from '../src/index.ts';
import { recordNotice, updateCoordinator } from '../src/store.ts';
import type { NoticeEvent } from '../src/types.ts';
import { deputyWorld } from './support/deputy.ts';
import { fc } from './support/property.ts';
import { reviewWorld } from './support/reviews.ts';
import { scripted } from './support/world.ts';

// The user mutes a Coordinator (kb/plans/2026-12-25-notification-sound/coordinator-mute.md): none of its notices is
// told until then, and nothing else about it changes. What the Server makes of it: apps/server/test/notice-mute.test.ts.

const MIN = 60_000;
const HOUR = 60 * MIN;
const EVENTS: NoticeEvent[] = ['question', 'review', 'question_reminder', 'router_stopped', 'reply', 'flag'];

/** Something of each of the six kinds waits, and `record` notes one more notice of a kind. */
async function waiting() {
  const t = await reviewWorld();
  const { w, id } = t;
  await t.submit('a.md');
  const request = t.asked(['A1-1']);
  const question = { question: 'Which?', impact: 'It waits.', options: [{ name: 'a' }, { name: 'b' }], recommend: 'a' };
  expect(w.call(id, 'ask_user', { questions: [question] }).ok).toBe(true);
  expect(w.call(id, 'create_task', { title: 'Pay', content: 'Pay.' }).ok).toBe(true);
  expect(w.call(id, 'open_flag', { title: 'Risk', impact: 'Big', blocking: true, links: ['T1'] }).ok).toBe(true);
  const stop = t.thread().at(-1)!.seq;
  updateCoordinator(w.db, id, {
    routerState: 'stopped',
    routerReason: { code: 'turn_error', entry: stop, final: true } as never,
  });
  const about: Record<NoticeEvent, { ref: string; payload: object }> = {
    question: { ref: 'Q1', payload: { question: 'Which?', forWorker: null, askedEntry: 1 } },
    review: { ref: 'E:' + request, payload: {} },
    question_reminder: { ref: 'Q1', payload: { question: 'Which?', forWorker: null, askedEntry: 1 } },
    router_stopped: { ref: 'E:' + stop, payload: { code: 'turn_error', batch: 1, attempt: 1 } },
    reply: { ref: 'E:' + stop, payload: { why: 'answer', worker: null, text: 'Done.' } },
    flag: { ref: 'F1', payload: { title: 'Risk' } },
  };
  let occurrence = 1_000_000;
  const record = (event: NoticeEvent) => {
    const at = w.clock.now().toISOString();
    recordNotice(w.db, { coordinatorId: id, event, occurrence: ++occurrence, at, ...about[event] } as never);
    return w.coordinators.notices.open().findLast((n) => n.coordinatorId === id && n.event === event)!.id;
  };
  /** After the wait for the user to act. */
  const check = (n: number, ms = MIN) => w.coordinators.notices.check(id, n, new Date(w.clock.now().getTime() + ms));
  const until = (ms: number) => new Date(w.clock.now().getTime() + ms).toISOString();
  return { ...t, record, check, until };
}

describe('the notices of a muted Coordinator', () => {
  it.each(EVENTS)('%s: muted until then; one recorded after it is told as ever', async (event) => {
    const { w, id, record, check, until } = await waiting();
    const before = record(event);
    expect(check(before)).toBe('live');
    w.coordinators.setNoticeMute(id, { until: until(HOUR) });
    const blocked = event === 'question_reminder' ? 'obsolete' : 'muted';
    // Also one that waited to be sent when it was muted.
    expect(check(before)).toBe(blocked);
    const during = record(event);
    expect(check(during, 0)).toBe(blocked);
    w.clock.advance(HOUR - 1);
    expect(check(record(event), 0)).toBe(blocked);
    w.clock.advance(1);
    expect(check(record(event))).toBe('live');
    w.coordinators.setNoticeMute(id, { until: null });
    const later = record(event);
    for (const ms of [0, MIN, HOUR, 100 * 24 * HOUR]) expect(check(later, ms)).toBe(blocked);
    w.coordinators.setNoticeMute(id, null);
    expect(check(record(event))).toBe('live');
  });

  it('what no longer holds is obsolete all the same, and other Coordinators are told of', async () => {
    const { w, id, record, check, lgtm } = await waiting();
    const review = record('review');
    const other = w.create();
    recordNotice(w.db, {
      coordinatorId: other,
      event: 'reply',
      ref: 'E:1',
      occurrence: 1,
      payload: { why: 'answer', worker: null, text: 'Done.' },
      at: w.clock.now().toISOString(),
    });
    const told = w.coordinators.notices.open().find((n) => n.coordinatorId === other)!;
    w.coordinators.setNoticeMute(id, { until: null });
    expect(check(review)).toBe('muted');
    lgtm('A1-1');
    expect(check(review)).toBe('obsolete');
    const in1 = new Date(w.clock.now().getTime() + MIN);
    expect(w.coordinators.notices.check(other, told.id, in1)).toBe('live');
  });

  it('a Question the deputy still looks at is muted too: it is not told once the deputy leaves it', async () => {
    const t = await deputyWorld({ off: true });
    await t.ask(2);
    const [notice] = t.questionNotices();
    t.w.clock.advance(MIN);
    t.set({ level: 'low' });
    await t.w.settle();
    const check = () => t.w.coordinators.notices.check(t.id, notice!.id, t.w.clock.now());
    expect(check()).toBe('judging');
    t.w.coordinators.setNoticeMute(t.id, { until: null });
    expect(check()).toBe('muted');
  });
});

describe('setNoticeMute', () => {
  const world = async () => {
    const w = await scripted();
    const id = w.create();
    w.say(id, 'Start');
    await w.settle();
    const changes: string[] = [];
    w.coordinators.onChange((changed) => changes.push(changed));
    const at = (ms: number) => new Date(w.clock.now().getTime() + ms).toISOString();
    const mute = () => w.coordinator(id).noticeMute;
    return { w, id, changes, at, mute };
  };

  it('keeps until when and since when, tells the readers, and neither the Thread nor the Router', async () => {
    const { w, id, changes, at, mute } = await world();
    const before = { thread: w.thread(id), sent: w.router.sent.length, row: w.coordinator(id) };
    expect(mute()).toBeNull();
    const since = at(0);
    w.coordinators.setNoticeMute(id, { until: at(HOUR) });
    await w.settle();
    expect(changes).toEqual([id]);
    expect(mute()).toEqual({ until: at(HOUR), since });
    // Another time from now on, in whatever way it is written.
    w.clock.advance(MIN);
    const day = new Date(w.clock.now().getTime() + 24 * HOUR).toISOString();
    w.coordinators.setNoticeMute(id, { until: day.replace('Z', '+00:00') });
    expect(mute()).toEqual({ until: day, since: at(0) });
    w.coordinators.setNoticeMute(id, { until: null });
    expect(mute()).toEqual({ until: null, since: at(0) });
    await w.settle();
    changes.length = 0;
    w.coordinators.setNoticeMute(id, null);
    await w.settle();
    expect(changes).toEqual([id]);
    expect(w.coordinator(id)).toEqual(before.row);
    expect(w.thread(id)).toEqual(before.thread);
    expect(w.router.sent).toHaveLength(before.sent);
  });

  it('refuses a time that is none or not to come, an ended Coordinator and an unknown one, and changes nothing', async () => {
    const { w, id, changes, at, mute } = await world();
    w.coordinators.setNoticeMute(id, { until: at(HOUR) });
    const was = mute();
    changes.length = 0;
    const refused = (to: string, until: string) => {
      try {
        w.coordinators.setNoticeMute(to, { until });
      } catch (error) {
        return error instanceof CoordinatorsError ? [error.code, error.refusal] : error;
      }
      return 'done';
    };
    for (const until of [at(0), at(-1), '', 'tomorrow']) expect(refused(id, until)).toEqual(['invalid_notice_mute', undefined]);
    expect(refused('nobody', at(HOUR))).toEqual(['not_found', undefined]);
    expect([mute(), changes]).toEqual([was, []]);
    w.coordinators.end(id);
    expect(refused(id, at(HOUR))).toEqual(['not_allowed', 'coordinator_ended']);
    expect(mute()).toEqual(was);
  });

  it('a mute that is over stays as it was set: the reader compares', async () => {
    const { w, id, at, mute } = await world();
    const until = at(HOUR);
    w.coordinators.setNoticeMute(id, { until });
    w.clock.advance(2 * HOUR);
    await w.settle();
    expect(mute()?.until).toBe(until);
    expect(isNoticeMuted(mute(), w.clock.now())).toBe(false);
  });
});

it('isNoticeMuted: until turned off, or while its time is to come', () => {
  const now = new Date('2026-12-25T10:27:00.000Z');
  expect(isNoticeMuted(null, now)).toBe(false);
  expect(isNoticeMuted({ until: now.toISOString() }, now)).toBe(false);
  const time = fc.date({ min: new Date(0), max: new Date('9999-12-31T23:59:59.999Z'), noInvalidDate: true });
  fc.assert(
    fc.property(fc.option(time), time, (until, at) => {
      const muted = isNoticeMuted({ until: until && until.toISOString() }, at);
      expect(muted).toBe(until === null || until.getTime() > at.getTime());
    }),
  );
});
