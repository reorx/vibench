import { createHash } from 'node:crypto';
import { describe, expect, it } from '@vibench/test-kit';
import {
  DEPUTY_MEASURED,
  DEPUTY_PROMPT,
  DEPUTY_PROMPT_FIXED,
  DEPUTY_PROMPT_TAIL,
  deputyEvaluation,
  deputyPreferencesText,
  deputySystemPrompt,
} from '../src/index.ts';
import { fc } from './support/property.ts';

// The deputy's system prompt, which the user can change (kb/plans/2026-12-31-autopilot-launch/index.md). The wording
// itself is in packages/coordinator/test/messages/deputy.txt.

/** Text a second pass, a string-pattern replace or a trim would change. */
const words = fc
  .array(
    fc.oneof(
      fc.constantFrom('{{rate}}', '{{preferences}}', '{{ rate }}', '{{x}}', '$&', '$1', '$$', ' ', '\n'),
      fc.string(),
    ),
  )
  .map((parts) => parts.join(''));
/** The same without the two placeholders. */
const plain = words.filter((text) => !/\{\{(rate|preferences)\}\}/.test(text));

it('the numbers on the page are those of these very words', () => {
  const prompt = createHash('sha256').update([DEPUTY_PROMPT, ...DEPUTY_PROMPT_FIXED].join('\n\n'));
  // Another prompt: measure it again (kb/docs/server-cli.md), put what came out in DEPUTY_MEASURED, then change both.
  expect({ prompt: prompt.digest('hex'), measured: DEPUTY_MEASURED }).toEqual({
    prompt: '934ae99e706cf1cdd27a5cfba549e5d3edea462b66d443d52011b6cc33eb8635',
    measured:
      '内置的这份拿 Vibench 作者答过的 319 道旧题试过：「少问我」会替作者定 107 道，其中 20 道和作者选的不同。该留给作者的也会漏：删了找不回的 11 道漏了 2 道，点名要等作者的发布 3 道漏了 2 道。',
  });
});

describe('the template', () => {
  it('leaves no gap where there are no preferences', () => {
    expect(deputySystemPrompt(75, '', 'a\n\n{{preferences}}\n\nb {{rate}}%')).toBe(
      `a\n\nb 75%\n\n${DEPUTY_PROMPT_TAIL}`,
    );
    expect(deputySystemPrompt(75)).not.toContain('{{');
  });

  it('has the preferences at its end when it does not place them', () => {
    expect(deputySystemPrompt(75, 'mine', 'a')).toBe(
      ['a', deputyPreferencesText('mine'), DEPUTY_PROMPT_TAIL].join('\n\n'),
    );
  });

  it('is sent as the user wrote it, and what is filled in is not filled again', () => {
    fc.assert(
      fc.property(plain, plain, plain, words, fc.integer({ min: 0, max: 100 }), (a, b, c, preferences, rate) => {
        const told = preferences && deputyPreferencesText(preferences);
        const placed = `${a}|{{rate}}|${b}|{{preferences}}|${c}`;
        expect(deputySystemPrompt(rate, preferences, placed)).toBe(
          `${a}|${rate}|${b}|${told}|${c}\n\n${DEPUTY_PROMPT_TAIL}`,
        );
        expect(deputySystemPrompt(rate, preferences, a)).toBe(
          [a, ...(told ? [told] : []), DEPUTY_PROMPT_TAIL].join('\n\n'),
        );
      }),
    );
  });

  it('copied out of the window, can be measured: filled the same way', () => {
    const question = { n: 1, question: 'Which?', impact: 'x', options: [{ name: 'a' }], recommend: 'a' };
    const { system } = deputyEvaluation(
      DEPUTY_PROMPT,
      'mine',
      { ...question, project: null, decisions: [] },
      false,
      40,
    );
    expect(system.startsWith(deputySystemPrompt(40, 'mine').slice(0, -DEPUTY_PROMPT_TAIL.length))).toBe(true);
  });
});
