import { describe, expect, it } from '@vibench/test-kit';
import { attachedTexts } from '../src/index.ts';
import { headAndTail } from '../src/fold.ts';
import { fc } from './support/property.ts';

// What the text files of a message say, after it, for an agent that cannot open files
// (kb/plans/2026-12-25-long-paste/index.md「Coordinator 读到什么」).

const KB = 1024;
const bytes = (text: string) => new TextEncoder().encode(text).length;
/** Lines numbered from 1, each `width` bytes with its line end. */
const log = (lines: number, width = 64) =>
  Array.from({ length: lines }, (_, n) => `${n + 1} `.padEnd(width - 1, '.') + '\n').join('');
const file = (name: string, text: string) => ({ name, text });

describe('attachedTexts', () => {
  it('is nothing without files, and each whole under its name with them', () => {
    expect(attachedTexts([])).toBe('');
    expect(attachedTexts([file('a.txt', '  1\n2'), file('b.txt', '3\n')])).toBe(
      [
        '[System: text of a.txt, included because you cannot open files]\n  1\n2\n[System: end of a.txt]',
        '[System: text of b.txt, included because you cannot open files]\n3\n[System: end of b.txt]',
      ].join('\n\n'),
    );
  });

  it('keeps 16 KB whole, and of more only the first 2 KB and the last 6 KB, on whole lines', () => {
    const whole = log((16 * KB) / 64);
    expect(attachedTexts([file('a.log', whole)])).toContain(whole);
    const text = whole + 'x\n';
    const said = attachedTexts([file('a.log', text)]);
    const [head, rest] = said.split('\n[… ');
    const [note, tail] = rest!.split(' …]\n');
    expect(note).toMatch(/^\d+ chars omitted, a Worker can read the whole file at its path$/);
    const first = head!.split('\n').slice(1);
    expect(first[0]).toMatch(/^1 \.+$/);
    expect(first).toEqual(text.split('\n').slice(0, first.length));
    expect(bytes(first.join('\n'))).toBeLessThanOrEqual(2 * KB);
    expect(bytes(first.join('\n'))).toBeGreaterThan(2 * KB - 65);
    const last = tail!.split('\n[System: end of a.log]')[0]!;
    expect(text.trimEnd().endsWith(last)).toBe(true);
    expect(text.split('\n')).toContain(last.split('\n')[0]!);
    expect(bytes(last)).toBeGreaterThan(6 * KB - 130);
  });

  it('counts the files of a message together, and still gives a small one whole', () => {
    const [small, large] = [log(20), log(250)];
    expect(attachedTexts([file('large.log', large)])).toContain(large);
    const both = attachedTexts([file('small.log', small), file('large.log', large)]);
    expect(both).toContain(small);
    expect(both).not.toContain(large);
    expect(both.match(/chars omitted/g)).toHaveLength(1);
  });
});

it('headAndTail keeps the two ends as written, within their bytes, no grapheme cut, and counts the rest', () => {
  const token = fc.constantFrom('中', '👩🏽‍💻', 'e\u0301', 'a', '。', ' ', '\n', '\r\n', '\uD800');
  const graphemes = (text: string) => new Set([...new Intl.Segmenter().segment(text)].map(({ index }) => index));
  fc.assert(
    fc.property(
      fc.array(token, { minLength: 1, maxLength: 80 }),
      fc.integer({ min: 1, max: 40 }),
      fc.integer({ min: 30, max: 120 }),
      fc.integer({ min: 30, max: 300 }),
      (tokens, times, headBytes, tailBytes) => {
        const text = tokens.join('').repeat(times);
        const ends = headAndTail(text, headBytes, tailBytes);
        expect(ends === null).toBe(bytes(text) <= headBytes + tailBytes);
        if (!ends) return;
        const { head, tail, omitted } = ends;
        expect(text.startsWith(head) && text.endsWith(tail)).toBe(true);
        expect(bytes(head)).toBeLessThanOrEqual(headBytes);
        expect(bytes(tail)).toBeLessThanOrEqual(tailBytes);
        const edges = graphemes(text).add(text.length);
        expect(edges.has(head.length) && edges.has(text.length - tail.length)).toBe(true);
        expect(omitted).toBe([...text].length - [...head].length - [...tail].length);
        // On whole lines, unless that would leave less than half of what there is room for.
        if (!/[\r\n]/.test(text[head.length]!)) {
          const line = Math.max(text.lastIndexOf('\n', head.length), 0);
          expect(bytes(text.slice(0, line).replace(/\r$/, ''))).toBeLessThan(headBytes / 2);
        }
      },
    ),
  );
});
