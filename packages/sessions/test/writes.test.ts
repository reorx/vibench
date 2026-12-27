import { DatabaseSync } from 'node:sqlite';
import { expect, it } from '@vibench/test-kit';
import { freezeRead, watchWrites } from '../src/writes.ts';

it('直接写入只报告关心的列，撤销前不复用，撤销后允许重读', () => {
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE t(id TEXT, x INTEGER, y INTEGER); INSERT INTO t VALUES ('a', 1, 0)");
  const writes = watchWrites(db, true);
  const seen: unknown[] = [];
  writes.watch(
    [{ table: 't', on: 'update', of: ['x'], part: "'x'", key: 'NEW.id', n: 'NEW.x' }],
    (...args) => seen.push(args),
    () => seen.push('all'),
  );
  db.exec('UPDATE t SET y=1; BEGIN; UPDATE t SET x=2');
  expect(writes.settled()).toBe(false);
  db.exec('ROLLBACK');
  expect(writes.settled()).toBe(true);
  expect(seen).toEqual([['x', 'a', 2]]);
  db.close();
});

it('核对模式也不能改 Map 和 Set 里的值', () => {
  const map = freezeRead(new Map([[1, new Set(['old'])]]));
  expect(() => map.get(1)!.add('new')).toThrow();
  expect(() => map.delete(1)).toThrow();
});

it('核对模式拒绝未声明的表，包括重复使用的语句', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE as_example(i INTEGER)');
  const writes = watchWrites(db, true);
  const statement = db.prepare('SELECT * FROM as_example');
  expect(() => writes.check('example', [], () => statement.all())).toThrow('as_example');
  db.close();
});
