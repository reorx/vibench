import { it, expect } from '@vibench/test-kit';
import { z } from 'zod';
import { scripted } from './support/world.ts';
import { availableTask } from '../src/components/tasks.ts';
it('renders a work rule refusal without logging a tool fault', async () => {
  const w = await scripted({
    tools: [
      {
        name: 'probe',
        args: z.object({}),
        description: 'test',
        scope: 'local',
        sideEffect: true,
        handler(tx, { caller }) {
          availableTask(tx, caller.coordinatorId, 7);
          return { text: 'ok' };
        },
      },
    ],
  });
  const id = w.create();
  w.say(id, 'start');
  await w.settle();
  expect(w.call(w.router.unplayed()[0]!, 'probe')).toEqual({
    ok: false,
    reason: 'T7 is missing or dropped. List Tasks and choose one that has not been dropped.',
  });
  expect(w.logs.filter((l) => l.level === 'error')).toEqual([]);
  expect(w.thread(id).at(-1)?.rejected).toBe(true);
});
