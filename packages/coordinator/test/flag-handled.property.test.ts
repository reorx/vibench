import { and, asc, eq } from 'drizzle-orm';
import { describe, expect, it } from '@vibench/test-kit';
import { crdNotices } from '../src/schema.ts';
import { directWorld } from './support/direct.ts';
import { fc, runs } from './support/property.ts';

// A Flag the user reports as handled, whatever is said, updated, closed, cancelled and answered in between
// (kb/plans/2026-12-24-flag-handled/index.md): it waits for the user exactly while it is open, blocks and has no report
// that nothing came of yet, the notices agree, and a report read and not said to be verified is over two turns later.

type Op =
  | { op: 'report'; text: string }
  | { op: 'say' }
  | { op: 'cancel'; back: number }
  | { op: 'update'; checking?: boolean; blocking?: boolean; state?: string }
  | { op: 'close' }
  | { op: 'turn' };

const some = <T>(value: fc.Arbitrary<T>) => fc.option(value, { nil: undefined });
const op: fc.Arbitrary<Op> = fc.oneof(
  {
    weight: 5,
    arbitrary: fc.record({ op: fc.constant('report' as const), text: fc.constantFrom('', '还差一步', '@notes 看') }),
  },
  { weight: 2, arbitrary: fc.constant({ op: 'say' as const }) },
  { weight: 2, arbitrary: fc.record({ op: fc.constant('cancel' as const), back: fc.nat({ max: 1 }) }) },
  {
    weight: 4,
    arbitrary: fc.record({
      op: fc.constant('update' as const),
      checking: some(fc.boolean()),
      blocking: some(fc.boolean()),
      state: some(fc.constant('新的情况')),
    }),
  },
  { weight: 1, arbitrary: fc.constant({ op: 'close' as const }) },
  { weight: 7, arbitrary: fc.constant({ op: 'turn' as const }) },
);

/** The report that nothing came of yet. turns: those that ended after it was read. */
type Report = { seq: number; checking: boolean; turns: number } | null;

describe('a Flag the user reports as handled (property, fixed seed)', () => {
  const seen = new Set<string>();
  // A few worlds a test: one test with all of them runs out of time when the machine is busy.
  const parts = [0, 4, 8, 12, 16, 20, 24, 28, 32, 36];
  it.each(parts)('%i: waits for the user exactly while no report is on hand, and none is on hand for ever', async (from) => {
    await fc.assert(
      fc.asyncProperty(fc.array(op, { minLength: 4, maxLength: 24 }), async (ops) => {
        const t = await directWorld({ task: true });
        const { w, id } = t;
        const call = (tool: string, args: unknown) => w.call(id, tool, args).ok;
        expect(call('open_flag', { title: '试一次', impact: '等它', blocking: true, links: ['T1'] })).toBe(true);
        const flag = () => w.coordinators.flags(id)[0]!;
        const isRead = (seq: number) => t.entry(seq).inBatch !== null;
        const reports: number[] = [];
        let report: Report = null;
        let open = true;
        let blocking = true;
        for (const step of ops) {
          switch (step.op) {
            case 'report': {
              const seq = w.coordinators.say(id, step.text, { handled: 'F1' });
              reports.push(seq);
              if (open) report = { seq, checking: false, turns: 0 };
              break;
            }
            case 'say':
              w.say(id, '别的事');
              break;
            case 'cancel': {
              const seq = reports.at(-1 - step.back);
              if (seq === undefined || isRead(seq)) break;
              w.coordinators.cancelMessage(id, seq);
              if (report?.seq === seq) [report] = [null, seen.add('cancelled')];
              break;
            }
            case 'update': {
              const { op: _, ...patch } = step;
              const read = report !== null && isRead(report.seq);
              const says = patch.blocking !== undefined || patch.state !== undefined;
              const taken = open && (step.checking ? report !== null : says || (step.checking === false && read));
              expect(call('update_flag', { id: 'F1', ...patch })).toBe(taken);
              if (!taken) break;
              blocking = step.blocking ?? blocking;
              if (!read) break;
              if (step.checking) report!.checking = true;
              else report = null;
              seen.add(step.checking ? 'verified' : 'asked again');
              break;
            }
            case 'close':
              expect(call('update_flag', { id: 'F1', status: 'closed' })).toBe(open);
              [open, blocking, report] = [false, false, null];
              break;
            case 'turn': {
              const over = report && !report.checking && isRead(report.seq) && t.router.unplayed().length > 0;
              await t.answer();
              if (over && ++report!.turns === 2) [report] = [null, seen.add('passed over')];
              break;
            }
          }
          await w.settle();
          expect(flag().status).toBe(open ? 'open' : 'closed');
          expect(flag().reported).toEqual(
            report && { entry: report.seq, at: t.entry(report.seq).at, checking: report.checking },
          );
          const live = w.db
            .select()
            .from(crdNotices)
            .where(and(eq(crdNotices.coordinatorId, id), eq(crdNotices.event, 'flag')))
            .orderBy(asc(crdNotices.id))
            .all()
            .filter((n) => w.coordinators.notices.check(id, n.id, w.clock.now()) === 'live');
          expect(live).toHaveLength(open && blocking && !report ? 1 : 0);
        }
        // Everything read: two turns at most, and only one said to be verified is still on hand.
        for (let i = 0; i < 4; i++) await t.answer();
        expect(flag().reported === null || flag().reported!.checking).toBe(true);
        w.coordinators.end(id);
      }),
      // A path of one number starts at that story of the seed's.
      { numRuns: runs(4), path: String(from) },
    );
  });

  it('met every way a report can go', () => {
    expect([...seen].sort()).toEqual(['asked again', 'cancelled', 'passed over', 'verified']);
  });
});
