import { legacy } from '../../src/preference/runtime.ts';
import { updateCoordinator } from '../../src/store.ts';
import type { Seam, Scripted } from './world.ts';

// A project may still configure its own read-only role with the whole Thread.
export function configureAdvisor(w: Seam | Scripted, id: string) {
  const row = w.coordinator(id);
  const preference = row.preference ?? legacy(row, row.createdAt);
  preference.roles.push({
    name: 'advisor',
    description: 'Answer the Router’s questions about the project and advise it on difficulties.',
    instructions: '',
    readOnly: true,
    fullContext: true,
    canWriteTasks: false,
    independentCheck: false,
    models: [],
  });
  updateCoordinator(w.db, id, { preference });
}
