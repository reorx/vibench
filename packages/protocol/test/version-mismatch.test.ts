import { expect, it } from '@vibench/test-kit';
import { parseVersionMismatch, versionMismatchReason } from '../src/index.ts';

it('round trips the version and grants only explicit permission', () => {
  expect(versionMismatchReason(58, false)).toBe('server speaks protocol version 58');
  expect(versionMismatchReason(58, true)).toBe('server speaks protocol version 58; claude_proxy allowed');
  let seed = 197;
  for (let i = 0; i < 256; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    for (const allowed of [true, false]) {
      const version = seed + 1;
      expect(parseVersionMismatch(versionMismatchReason(version, allowed))).toEqual({ version, allowed });
    }
  }
});

it.each(['0', '-1', '01', '9007199254740992', '9; claude_proxy allowed!', '9; proxy allowed'])(
  'does not trust %s',
  (suffix) => {
    expect(parseVersionMismatch('server speaks protocol version ' + suffix)).toBeUndefined();
  },
);
