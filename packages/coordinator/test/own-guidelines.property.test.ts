import { expect, it } from '@vibench/test-kit';
import { editGuidelines, type GuidelineChange, guidelineChanges } from '@vibench/prompts';
import { fc } from './support/property.ts';

// Few different lines, so that a list has the same one twice and an edit writes what is there already.
const line: fc.Arbitrary<string> = fc.constantFrom('a', 'b', ' a', 'c\nd');
const list = fc.array(line, { maxLength: 6 });
const step = fc.record({ kind: fc.constantFrom('add', 'change', 'remove'), at: fc.nat(), text: line });

/** A change put on a list as its words say it: 「第 n 条」 is where the line stands, or stood when it is gone. */
function apply(lines: readonly string[], changes: readonly GuidelineChange[]): string[] {
  const next: (string | null)[] = [...lines];
  for (const { kind, n, text, from } of changes) {
    if (kind === 'added') {
      expect(n).toBeLessThanOrEqual(next.length + 1);
      next.splice(n - 1, 0, text);
      continue;
    }
    expect(next[n - 1]).toBe(kind === 'changed' ? from : text);
    next[n - 1] = kind === 'changed' ? text : null;
  }
  return next.filter((each) => each !== null);
}

it('any run of adds, changes and removals comes to what each does in turn, with the other lines untouched', () => {
  fc.assert(
    fc.property(list, fc.array(step, { maxLength: 8 }), (start, steps) => {
      let lines = start;
      for (const { kind, at, text } of steps) {
        const before = lines;
        if (kind === 'add') {
          lines = editGuidelines(before, { text })!;
          expect(lines).toEqual([...before, text]);
        } else {
          const n = before.length ? (at % before.length) + 1 : 1;
          const edited = editGuidelines(before, { n, text: kind === 'remove' ? '' : text });
          if (!before.length) {
            expect(edited).toBeNull();
            continue;
          }
          lines = edited!;
          expect(lines.slice(0, n - 1)).toEqual(before.slice(0, n - 1));
          expect(lines.slice(kind === 'remove' ? n - 1 : n)).toEqual(before.slice(n));
          expect(lines[n - 1]).toBe(kind === 'remove' ? before[n] : text);
        }
        // One edit is one change, or none when it wrote what was there.
        const changes = guidelineChanges(before, lines);
        expect(changes).toHaveLength(String(before) === String(lines) && before.length === lines.length ? 0 : 1);
        expect(apply(before, changes)).toEqual(lines);
      }
    }),
  );
});

it('the changes between any two lists make the one of the other', () => {
  fc.assert(
    fc.property(list, list, (was, lines) => {
      expect(apply(was, guidelineChanges(was, lines))).toEqual(lines);
    }),
  );
});
