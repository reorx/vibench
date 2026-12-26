import { test as bunTest } from 'bun:test';

/**
 * `test` for cases that start a process with node:child_process and wait for its 'exit': it calls them from inside the
 * event loop. The Dispatcher's own code always runs in there.
 *
 * `bun test` (1.4.5) itself calls a case from outside. When a child ends before Bun.spawn returned, as happens on a
 * busy machine, Bun reports its exit inside spawn(), and out there it also runs nextTick at once: 'exit' and 'close'
 * are emitted before anybody could listen, and never come again.
 */
export const test = Object.assign((name: string, body: () => unknown) => bunTest(name, insideEventLoop(body)), { each });

function each<Row extends [unknown, ...unknown[]]>(rows: Row[]): (name: string, body: (...row: Row) => unknown) => void;
function each<Value>(rows: Value[]): (name: string, body: (value: Value) => unknown) => void;
function each(rows: unknown[]) {
  return (name: string, body: (...row: never[]) => unknown) => bunTest.each(rows)(name, insideEventLoop(body) as never);
}

function insideEventLoop<Args extends unknown[]>(body: (...args: Args) => unknown) {
  return (...args: Args) =>
    new Promise<void>((resolve, reject) => {
      setImmediate(() => void (async () => void (await body(...args)))().then(resolve, reject));
    });
}
