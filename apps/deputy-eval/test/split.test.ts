// A system prompt cut for editing has to come back, filled again, exactly as it was sent.
import { expect, it } from '@vibench/test-kit';
import { filled } from '@vibench/prompts';
import fc from 'fast-check';
import { assemble, splitPrompt, TAIL_MARKS } from '../src/import/split.ts';

const TAIL = 'Answer with a JSON array, one object each.';

it('puts the placeholders back and keeps how to answer apart', () => {
  const told = 'They like the short way.';
  const system = `Sure from 70%.\n\n${told}\n\nThe end.\n\n${TAIL}`;
  const parts = splitPrompt(system, 70, told);
  expect(parts).toEqual({ text: 'Sure from {{rate}}%.\n\n{{preferences}}\n\nThe end.', tail: TAIL, literal: false });
  expect(assemble(parts, 70, told)).toBe(system);
  expect(assemble(parts, 80, '')).toBe(`Sure from 80%.\n\nThe end.\n\n${TAIL}`);
});

it('keeps the text as sent when the placeholders cannot be told from its own words', () => {
  const system = `Sure from 70%, and 70% again.\n\n${TAIL}`;
  const parts = splitPrompt(system, 70, '');
  expect(parts.literal).toBe(false);
  expect(assemble(parts, 70, '')).toBe(system);
  const told = 'Twice said.';
  const twice = `${told} and ${told}\n\n${TAIL}`;
  expect(splitPrompt(twice, null, told)).toMatchObject({ literal: true });
  expect(assemble(splitPrompt(twice, null, told), null, told)).toBe(twice);
});

const chunk = fc.constantFrom('Words.', ' ', '\n\n', '{{rate}}%', '{{preferences}}', '70%', 'Told: kept.', '%', '{{');

it('gives back the very same text for any made-up template, with the placeholders none, one or many times', () => {
  fc.assert(
    fc.property(
      fc.array(chunk, { maxLength: 8 }),
      fc.constantFrom(70, 7, 100),
      fc.constantFrom('', 'Told: kept.'),
      fc.constantFrom('', ...TAIL_MARKS.map((mark) => mark + ' and so on')),
      (chunks, rate, told, tail) => {
        const system = filled(chunks.join(''), rate, told) + tail;
        expect(assemble(splitPrompt(system, rate, told), rate, told)).toBe(system);
      },
    ),
    { seed: 20261118, numRuns: 500 },
  );
});
