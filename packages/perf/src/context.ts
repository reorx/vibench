import { AsyncLocalStorage } from 'node:async_hooks';
import type { Operation } from './recorder.ts';

const context = new AsyncLocalStorage<Operation>();

export function currentOperation(): Operation | undefined {
  const op = context.getStore();
  return op?.ended ? undefined : op;
}

export function inOperation<T>(operation: Operation, call: () => T): T {
  return context.run(operation, call);
}
