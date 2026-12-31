import { expect, it } from '@vibench/test-kit';
import { updateCoordinator } from '../src/store.ts';
import { fc, runs } from './support/property.ts';
import { NAME } from './support/direct.ts';
import { expectNoLeak, MARKERS, REPLY, routerSees, story, USER } from './support/leak.ts';

// A story a test: ten in one came near its five seconds on a slow machine.
const transitions = [true, false].flatMap((first) => Array.from({ length: 10 }, (_, nth) => ({ first, nth })));
it.each(transitions)(
  'private speech never reaches Router reads across arbitrary transitions, taken over first: $first, $nth',
  async ({ first, nth }) => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.constantFrom('take', 'say', 'release', 'reply', 'peer', 'notify'), { minLength: 6, maxLength: 22 }),
        async (then) => {
          const actions = first ? ['take', ...then] : then;
          const t = await story(undefined, { owl: false });
          updateCoordinator(t.w.db, t.id, { features: { notify_router: true } });
          const sage = t.w.coordinators.worker(t.id, 'sage')!.sessions[0]!.sessionId;
          let mixed = false;
          let taken = false;
          const hidden: number[] = [];
          const pending: string[] = [];
          for (const action of actions) {
            if (action === 'notify') {
              expect(t.w.call(t.id, 'notify_router', { message: 'public' }, t.session()).ok).toBe(true);
              await t.w.settle();
              await t.answer();
            }
            if (action === 'peer') {
              const before = t.thread().length;
              const result = t.w.call(t.id, 'message_worker', { name: NAME, message: 'public' }, sage);
              expect(result.ok).toBe(!taken);
              if (taken) expect(t.thread()).toHaveLength(before);
              else {
                pending.push(t.thread().at(-1)!.inputId!);
                mixed = true;
              }
            }
            if (action === 'take' && !taken) {
              t.take();
              taken = true;
            }
            if (action === 'release' && taken) {
              t.release();
              taken = false;
            }
            if (action === 'say') {
              const seq = t.speak(taken ? USER : 'public');
              if (taken) hidden.push(seq);
              pending.push(t.sent(seq));
            }
            if (action === 'reply' && pending.length) {
              await t.reply(taken && !mixed ? REPLY : 'ok', { inputs: pending.splice(0) });
              if (taken && !mixed) hidden.push(t.turnEnds().at(-1)!.seq);
              mixed = false;
              await t.answer();
            }
          }
          expectNoLeak(await routerSees(t.w, t.id, t.router, []), { markers: MARKERS, seqs: hidden });
        },
      ),
      // A path of one number starts at that story of the seed's.
      { numRuns: runs(1), path: String(nth) },
    );
  },
);
