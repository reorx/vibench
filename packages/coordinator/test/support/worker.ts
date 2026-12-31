import { type Ctx, makeCtx } from '../../src/context.ts';
import type { CoordinatorsHost } from '../../src/host.ts';
import type { WorkerComposer } from '../../src/workers/registry.ts';
// A segment-A fixture. The production Composer and its wording arrive in segment B.
export const workerInput: WorkerComposer = {
  open: ({ message }) => ({
    text: message,
    launch: {},
    autoInput: {
      resume: { text: 'resume', textWithLost: 'resume {count}', origin: 'auto_resume' },
      continue: { text: 'continue', origin: 'usage_limit_auto' },
    },
  }),
  message: (message, task) => (task ? message + '\n' + task.content : message),
};

/**
 * A context for calling the work layer directly (openWorker, messageWorker) on a world's host: its limits
 * and log, with no look registered (the package's own looks run on its own events).
 */
export function testCtx(w: { host: CoordinatorsHost }): Ctx {
  return {
    ...makeCtx(w.host),
    kick: () => {},
    changed: () => {},
    router: undefined as never,
    clocks: [],
    hostClocks: [],
  };
}
