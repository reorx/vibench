import { expect, it } from '@vibench/test-kit';
import { CoordinatorsError } from '../src/index.ts';
import { directWorld, NAME } from './support/direct.ts';
import { FakeDeviceFiles, FakeFiles } from './support/files.ts';
import { expectNoLeak, neighbour, routerSees } from './support/leak.ts';
import { fc, runs } from './support/property.ts';

// The user speaking to the Router and to a Worker, with files and without, files arriving or not, words
// cancelled, turns ending and the clock ticking, in any order: words whose files did not fail are either
// given once to whom they were for or cancelled, never both and never neither; cancelled words are in nothing
// any agent is given; what is given keeps the order it was said in.

type Op =
  | { say: 'router' | 'worker'; file: boolean }
  | { cancel: number }
  | { files: 'arrive' | 'offline' | 'refused' }
  | 'routerTurn'
  | 'workerTurn'
  | 'tick';

const op: fc.Arbitrary<Op> = fc.oneof(
  { weight: 5, arbitrary: fc.record({ say: fc.constantFrom('router', 'worker'), file: fc.boolean() }) },
  // How many messages back: the latest ones are those that can still be waiting.
  { weight: 5, arbitrary: fc.record({ cancel: fc.nat({ max: 2 }) }) },
  { weight: 2, arbitrary: fc.record({ files: fc.constantFrom('arrive', 'offline', 'refused') }) },
  { weight: 2, arbitrary: fc.constant('routerTurn' as const) },
  { weight: 1, arbitrary: fc.constant('workerTurn' as const) },
  { weight: 1, arbitrary: fc.constant('tick' as const) },
) as fc.Arbitrary<Op>;

const CODES = { arrive: [], offline: ['dispatcher_offline'], refused: ['invalid_request'] };

async function run(ops: Op[]) {
  const device = new FakeDeviceFiles();
  const files = new FakeFiles();
  const t = await directWorld({ deviceFiles: device, files });
  const { w, id } = t;
  const before = w.inputs(id, t.session()).length;
  const given = () => w.inputs(id, t.session()).slice(before);
  const said: { seq: number; to: 'router' | 'worker'; mark: string; cancelled: boolean }[] = [];
  let read = 0;
  device.hold('deliver');
  for (const step of ops) {
    if (step === 'routerTurn') {
      const [sent] = t.router.unplayed();
      if (sent) t.router.play({}, sent);
    } else if (step === 'workerTurn') {
      const inputs = given().slice(read);
      if (inputs.length) await t.reply('Done.', { inputs: inputs.map((input) => input.inputId) });
      read += inputs.length;
    } else if (step === 'tick') await w.tick(11_000);
    else if ('say' in step) {
      const mark = `qzx-${said.length}-words`;
      const text = step.say === 'worker' ? `@${NAME} ${mark}` : mark;
      const attachments = step.file ? [files.keep(id, `${mark}.md`, 'bytes')] : [];
      const seq = w.coordinators.say(id, text, { attachments });
      said.push({ seq, to: step.say, mark, cancelled: false });
    } else if ('cancel' in step) {
      const message = said.at(-1 - step.cancel);
      if (message)
        try {
          w.coordinators.cancelMessage(id, message.seq);
          message.cancelled = true;
        } catch (error) {
          if (!(error instanceof CoordinatorsError)) throw error;
          const { held, inBatch, inputId } = t.entry(message.seq);
          if (error.refusal === 'message_already_sent')
            expect(held === null && (message.to === 'router' ? inBatch : inputId) !== null).toBe(true);
          else expect([error.refusal, held]).toEqual(['message_not_sent', 'dropped']);
        }
    } else {
      device.fail('deliver', ...CODES[step.files]);
      device.release('deliver');
      await w.settle();
      device.hold('deliver');
    }
    await w.settle();
  }
  // All that can go goes.
  device.release('deliver');
  for (let n = 0; n < 3; n += 1) {
    await w.tick(11_000);
    await t.answer();
  }
  return { t, said, given };
}

const count = (texts: string[], mark: string) => texts.reduce((n, text) => n + text.split(mark).length - 1, 0);

// A draw a test: all fourteen in one went past its five seconds on a busy machine.
const draws = Array.from({ length: 14 }, (_, nth) => nth);
let cancelledInAll = 0;

it.each(draws)('draw %i: the user’s words are given once or cancelled, whatever happens in between', async (nth) => {
  await fc.assert(
    fc.asyncProperty(fc.array(op, { minLength: 8, maxLength: 28 }), async (ops) => {
      const { t, said, given } = await run(ops);
      const batches = t.w.batches(t.id).map((batch) => batch.text);
      const inputs = given().map((input) => input.text);
      const placed: Record<'router' | 'worker', number[]> = { router: [], worker: [] };
      for (const message of said) {
        const entry = t.entry(message.seq);
        const texts = message.to === 'router' ? batches : inputs;
        // The attachment's path has the mark too: only the words themselves are counted.
        const times = count(texts, message.mark) - count(texts, `${message.mark}.md`);
        const failed = entry.heldDetail?.kind === 'attachments_failed';
        expect({ mark: message.mark, times }).toEqual({
          mark: message.mark,
          times: message.cancelled || failed ? 0 : 1,
        });
        if (message.cancelled) expect(entry).toMatchObject({ held: 'dropped', heldDetail: { kind: 'cancelled' } });
        if (times) placed[message.to].push(texts.findIndex((text) => text.includes(message.mark)));
      }
      for (const places of Object.values(placed)) expect(places).toEqual([...places].sort((a, b) => a - b));
      const gone = said.filter((message) => message.cancelled);
      cancelledInAll += gone.length;
      await neighbour(t);
      expectNoLeak(
        [
          ...inputs.map((text, n) => ({ where: `the Worker’s input ${n + 1}`, text })),
          ...(await routerSees(t.w, t.id, t.router)),
        ],
        { markers: gone.map((message) => message.mark), seqs: gone.map((message) => message.seq) },
      );
    }),
    // A path of one number starts at that draw of the seed's.
    { numRuns: runs(1), path: String(nth) },
  );
});

it('the draws above do reach what they are about: words cancelled', () => {
  expect(cancelledInAll).toBeGreaterThan(10);
});
