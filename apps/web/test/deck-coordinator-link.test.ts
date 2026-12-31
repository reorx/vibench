import { expect, it } from 'vitest';
import { middleLink } from '../src/features/coordinator/window.ts';
import { deckCoordinatorLink } from '../src/features/deck/coordinator-link.ts';

it('keeps the all-projects origin explicit and encodes the Coordinator id', () => {
  expect(deckCoordinatorLink('c/1', null)).toEqual({
    to: '/coordinators/c%2F1',
    state: { deck: { projectId: null }, fromHome: true },
    onAuxClick: middleLink,
  });
});

it('carries the source scope independently of the focus query', () => {
  for (const kind of ['flag', 'question', 'task', 'reply', 'router'] as const) {
    const target = kind === 'router' ? { kind } : { kind, n: 7 };
    expect(deckCoordinatorLink('c', 'source', target)).toEqual({
      to: '/coordinators/c?' + (kind === 'router' ? 'focus=router' : kind + '=7'),
      state: { deck: { projectId: 'source' }, fromHome: true },
      onAuxClick: middleLink,
    });
  }
});
