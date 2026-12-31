import { fc } from '../../../packages/connection/test/support/property.ts';
import { expect, it } from 'vitest';
import { begun, chosen, stepped } from '../src/lib/coordinator-switcher.ts';

const rows = [...'abcdef'].map((id) => ({ id }));
const down = { by: 1, hold: 'Meta' } as const;
const up = { by: -1, hold: 'Meta' } as const;

it('按下选中第二行，也就是上一个；往上是最后一行', () => {
  expect(chosen(begun(rows, 'a', down)!)).toBe('b');
  expect(chosen(begun(rows, 'a', up)!)).toBe('f');
});

it('首页上没有当前的，先选中第一行', () => {
  expect(chosen(begun(rows, null, down)!)).toBe('a');
  expect(chosen(begun(rows, null, up)!)).toBe('f');
});

it('一个都没有就不开；只有当前这个，松开哪里也不去', () => {
  expect(begun([], null, down)).toBeNull();
  expect(chosen(begun([{ id: 'a' }], 'a', down)!)).toBeNull();
});

it('按下时不出列表，按第二下马上出来；到底了回到第一行，那是当前的，哪里也不去', () => {
  let held = begun(rows, 'a', down)!;
  expect(held.shown).toBe(false);
  held = stepped(held, 1);
  expect(held).toMatchObject({ shown: true, at: 2, hold: 'Meta' });
  for (let n = 0; n < 4; n++) held = stepped(held, 1);
  expect(held.at).toBe(0);
  expect(chosen(held)).toBeNull();
  expect(stepped(held, -1).at).toBe(5);
});

it('随便怎么按，选中的总在行里，按 n 下等于从当前往下数 n 行', () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 1, max: 6 }),
      fc.array(fc.constantFrom(1 as const, -1 as const), { minLength: 1, maxLength: 40 }),
      (count, presses) => {
        const some = rows.slice(0, count);
        const [first, ...rest] = presses;
        const held = rest.reduce(stepped, begun(some, 'a', { by: first!, hold: 'Control' })!);
        const sum = presses.reduce<number>((a, b) => a + b, 0);
        expect(held.at).toBe(((sum % count) + count) % count);
        expect(chosen(held)).toBe(held.at === 0 ? null : some[held.at]!.id);
      },
    ),
  );
});
