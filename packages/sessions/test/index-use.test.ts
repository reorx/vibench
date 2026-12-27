import { StatementSync } from 'node:sqlite';
import { expect, it, vi } from '@vibench/test-kit';
import { claude } from '../src/testing.ts';
import { proxyDb } from './support/proxy.ts';
import { input, started, world } from './support/device.ts';
import { QUESTION_INPUT, request } from './support/requests.ts';

it('重启、回合结束和进程退出只找待处理的条目，不翻全部历史', async () => {
  const w = await world();
  w.connect();
  for (const id of ['as_turn', 'as_end', 'as_wait']) {
    await started(w, id, { options: { launch: { requests: 'ask' } } });
    expect(input(w, id, w.uuid()).ok).toBe(true);
    await w.settle();
    w.emit(id, [claude.toolCall('tu', 'AskUserQuestion', QUESTION_INPUT)]);
  }
  w.emit('as_wait', [request('q', 'AskUserQuestion', QUESTION_INPUT, 'tu')]);
  await w.settle();
  const plans = (run: () => void) =>
    executedDuring(run)
      .filter((sql) => sql.includes('as_items'))
      .flatMap((sql) =>
        w.store.client
          .prepare(`EXPLAIN QUERY PLAN ${sql}`)
          .all()
          .map(({ detail }) => String(detail)),
      );
  const turn = plans(() => w.emit('as_turn', [claude.result({ reply: 'done' })]));
  const end = plans(() => w.emit('as_end', [claude.ended('lost')]));
  const restart = plans(() => w.restart());
  for (const reads of [turn, end, restart]) {
    expect(reads.filter((line) => /^SCAN as_items\b/.test(line) && !line.includes('as_items_pending'))).toEqual([]);
    expect(reads.filter((line) => /as_items_session \(session_id=\?\)$/.test(line))).toEqual([]);
  }
  for (const reads of [turn, end]) expect(reads.join(' ')).toContain('as_items_running');
  expect(end.join(' ')).toContain('as_items_kind');
  expect(restart.filter((line) => line.includes('as_items_pending'))).toHaveLength(2);
  expect(restart.join(' ')).toContain('as_items_delivery');
});

/** The SQL run executes, each text once. */
function executedDuring(run: () => void): string[] {
  const texts = new Set<string>();
  const spies = (['all', 'get'] as const).map((method) => {
    const execute = StatementSync.prototype[method] as (...values: unknown[]) => unknown;
    return vi.spyOn(StatementSync.prototype, method).mockImplementation(function (
      this: StatementSync,
      ...values: unknown[]
    ) {
      texts.add(this.sourceSQL);
      return execute.apply(this, values);
    } as never);
  });
  try {
    run();
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
  return [...texts];
}

it('第一次打开长会话，数前面的回合只读覆盖索引', async () => {
  const { client } = await proxyDb();
  const plan = client
    .prepare(
      'EXPLAIN QUERY PLAN SELECT kind, lag(kind) OVER (ORDER BY id) FROM as_replica_items WHERE session_id=? AND id<? AND kind NOT IN (?)',
    )
    .all();
  client.close();
  expect(plan.map((line) => line.detail).join(' ')).toContain('COVERING INDEX as_replica_items_kind');
});
