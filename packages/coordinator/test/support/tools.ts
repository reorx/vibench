import { z } from 'zod';
import { type ToolDef, ToolRejection } from '../../src/index.ts';
import { insertEntry, updateCoordinator } from '../../src/store.ts';

// Tools registered by the tests only (createCoordinators(host, { tools })).

/** It changes nothing, and says so. */
export const probe: ToolDef = {
  name: 'probe',
  description: 'A tool of the tests.',
  args: z.looseObject({}),
  scope: 'local',
  sideEffect: true,
  handler: () => ({ text: 'probed' }),
};

/** It writes a row of the coordinator and an entry, then refuses: neither may stay. */
export const leaky: ToolDef = {
  name: 'leaky',
  description: 'A tool of the tests that writes, then refuses.',
  args: z.object({}),
  scope: 'local',
  sideEffect: true,
  handler(tx, context) {
    updateCoordinator(tx, context.caller.coordinatorId, { goal: 'leaked' });
    insertEntry(tx, context.caller.coordinatorId, {
      at: 'leaked',
      kind: 'system.event',
      from: 'system',
      to: null,
      expects: null,
      links: [],
      content: { leaked: true },
      byBatch: null,
      byAttempt: null,
      sessionId: null,
      turn: null,
      source: null,
    });
    throw new ToolRejection('no, after all');
  },
};

/** It breaks in a way nobody meant. */
export const broken: ToolDef = {
  name: 'broken',
  description: 'A tool of the tests that throws.',
  args: z.object({}),
  scope: 'local',
  sideEffect: true,
  handler() {
    throw new TypeError('cannot read properties of undefined');
  },
};
