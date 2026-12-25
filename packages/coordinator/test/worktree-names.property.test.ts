import { describe, expect, it } from '@vibench/test-kit';
import { validWorktreeName, worktreeBranch } from '../src/worktrees/names.ts';
import { fc, runs } from './support/property.ts';

// A name becomes the last part of a branch and a directory beside those of the Issues
// (kb/plans/2026-12-25-coordinator-worktrees.md「位置和分支由系统定」): whatever passes the rule is a branch git takes, and
// can never be the number of an Issue.

/** What `git check-ref-format` refuses, for refs/heads/<branch>. */
function validRef(ref: string): boolean {
  const parts = ref.split('/');
  return (
    parts.every((part) => part !== '' && !part.startsWith('.') && !part.endsWith('.lock')) &&
    !/\.\.|@\{|[\p{Cc} ~^:?*[\\]/u.test(ref) &&
    !ref.endsWith('.')
  );
}

const nearly = fc.string({ unit: fc.constantFrom('a', 'z', 't', '0', '9', '-', '/', '.', 'A', ' ', '~', '_'), maxLength: 34 });

describe('validWorktreeName', () => {
  it('examples: the work, not a number, a Task or anything a path or a branch would read otherwise', () => {
    for (const name of ['announce', 'export-page', 'a-1', 'x2-y', 'a'.repeat(32)]) expect(validWorktreeName(name), name).toBe(true);
    for (const name of ['', '115', '1-page', 't160', 'a/b', 'a.b', 'Page', 'page-', '-page', '..', 'router', 'a'.repeat(33), 'a b', '页'])
      expect(validWorktreeName(name), name).toBe(false);
  });

  it('any name that passes makes a branch git takes, ending in the name, which no Issue has', () => {
    let passed = 0;
    fc.assert(
      fc.property(fc.oneof(nearly, fc.string()), (name) => {
        if (!validWorktreeName(name)) return;
        passed++;
        const branch = worktreeBranch(name);
        expect(validRef('refs/heads/' + branch)).toBe(true);
        expect(branch.split('/').at(-1)).toBe(name);
        expect(branch.startsWith('vibench/')).toBe(true);
        expect(name).toMatch(/^[a-z]/);
        expect(name.length).toBeLessThanOrEqual(32);
      }),
      { numRuns: runs(2000) },
    );
    expect(passed).toBeGreaterThan(20);
  });
});
