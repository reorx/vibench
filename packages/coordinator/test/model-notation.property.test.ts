import { describe, expect, it } from '@vibench/test-kit';
import { modelText, toColon, toSlash } from '@vibench/prompts';
import type { AgentCatalog } from '../src/host.ts';
import { resolveModel } from '../src/preference/resolve.ts';
import { fc } from './support/property.ts';
import { resolveSlashed } from './support/slash-notation.ts';

// The rules of writing a model as [agent/]model[:effort], and of turning what was written before into it
// (kb/plans/2026-12-25-pi-support/notation.md「怎么读」「怎么换」), for any catalog.

const EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
const MODELS = {
  claude: ['claude-opus-5-5', 'claude-opus-5-6', 'claude-sonnet-5-6', 'claude-opus-5-6[1m]', 'claude-opus-v1:0'],
  // `neon` is a name of two Agents, `codex` that of a model too.
  codex: ['gpt-6.2-sol', 'gpt-6.3-sol', 'gpt-6.2-neon', 'gpt-6.3-codex'],
  agy: ['gemini-4-neon', 'gemini-4.5-neon'],
};
const NAMES = [
  'opus',
  'Sonnet',
  'sol',
  'neon',
  'gemini-neon',
  'claude-opus-5-5',
  'opus-5-6',
  'opus[1m]',
  'opus-v1:0',
  'claude',
  'codex',
  'missing',
  '',
];

/** An effort as someone may write it: OPUS/High was read as well. */
const effort = fc
  .tuple(fc.constantFrom(...EFFORTS), fc.constantFrom('', 'upper', 'first'))
  .map(([word, how]) =>
    how === 'upper' ? word.toUpperCase() : how === 'first' ? word[0]!.toUpperCase() + word.slice(1) : word,
  );
const modelsOf = (agent: keyof typeof MODELS) =>
  fc
    .subarray(MODELS[agent])
    .chain((ids) =>
      fc
        .tuple(...ids.map(() => fc.subarray(EFFORTS)))
        .map((lists): Record<string, string[]> => Object.fromEntries(ids.map((id, i) => [id, lists[i]!]))),
    );
const answer = (agent: keyof typeof MODELS) =>
  fc.oneof({ arbitrary: modelsOf(agent), weight: 6 }, fc.constant(false as const), fc.constant(undefined));
const catalogs: fc.Arbitrary<AgentCatalog> = fc.record({
  claude: answer('claude'),
  codex: answer('codex'),
  agy: answer('agy'),
});

const prefix = fc.constantFrom('', '', '', 'claude/', 'Codex/', 'agy/', 'elsewhere/');
const name = fc.tuple(prefix, fc.constantFrom(...NAMES)).map((words) => words.join(''));
const withEffort = fc.tuple(name, effort).map(([words, word]) => `${words}/${word}`);
/** Everything the notation of before could say, right or wrong. */
const slashed = fc.oneof(
  { arbitrary: withEffort, weight: 4 },
  name,
  fc.tuple(name, fc.constantFrom('hgih', '', 'x/high')).map((words) => words.join('/')),
  fc.string().filter((text) => toSlash(text) === text),
);
/** Where the old reading took any other word for an effort, or a colon stood in it: only the reason for skipping it may differ. */
const isEffort = (text: string) => EFFORTS.includes(text.slice(text.lastIndexOf('/') + 1).toLowerCase());

describe('a model as it is written', () => {
  it('names the same after the update as before it', () => {
    fc.assert(
      fc.property(slashed, catalogs, fc.boolean(), (text, catalog, router) => {
        const before = resolveSlashed(text, catalog, router);
        const after = resolveModel(toColon(text), catalog, router);
        expect(after.text).toBe(toColon(text));
        expect(after.choice).toEqual(before.choice);
        if (isEffort(text) || !/[/:]/.test(text)) expect(after.problem).toBe(before.problem);
        else expect(after.problem === null).toBe(before.problem === null);
      }),
      { numRuns: 2000 },
    );
  });

  it('never gives a model with the effort after a slash, and says that this is why', () => {
    fc.assert(
      fc.property(withEffort, catalogs, fc.boolean(), (text, catalog, router) => {
        const read = resolveModel(text, catalog, router);
        expect(read.choice).toBeNull();
        // claude/high, /high: there is no model before the slash, so it was no effort either.
        const model = text.slice(0, text.lastIndexOf('/'));
        if (model && !/^(claude|codex|agy|elsewhere)$/i.test(model)) expect(read.problem).toBe('slash_effort');
      }),
      { numRuns: 1000 },
    );
  });

  it('is what it was after there and back, and turned once however often it is done', () => {
    fc.assert(
      fc.property(slashed, (text) => {
        const colon = toColon(text);
        expect(toColon(colon)).toBe(colon);
        expect(toSlash(colon)).toBe(text);
        expect(toSlash(toSlash(colon))).toBe(text);
        // One sign for another, nothing else.
        const changed = [...colon].flatMap((char, i) => (char === [...text][i] ? [] : [[[...text][i], char]]));
        expect(changed.length).toBeLessThan(2);
        if (changed.length) expect(changed).toEqual([['/', ':']]);
      }),
      { numRuns: 1000 },
    );
  });

  it('leaves what the versions with a slash never knew: pi/…', () => {
    fc.assert(
      fc.property(fc.constantFrom('pi/', 'Pi/'), name, effort, fc.constantFrom('/', ':'), (pi, words, word, sign) => {
        const text = pi + words + sign + word;
        expect([toColon(text), toSlash(text)]).toEqual([text, text]);
      }),
    );
  });

  it('comes back as the same choice from its text', () => {
    const chosen = catalogs.chain((catalog) => {
      const all = Object.entries(catalog).flatMap(([agent, models]) =>
        Object.entries(models || {}).flatMap(([model, efforts]) =>
          [null, ...efforts].map((each) => ({ agent, model, effort: each })),
        ),
      );
      return fc.record({ catalog: fc.constant(catalog), choice: fc.constantFrom(null, ...all) });
    });
    fc.assert(
      fc.property(chosen, ({ catalog, choice }) => {
        if (choice) expect(resolveModel(modelText(choice), catalog)).toMatchObject({ choice, problem: null });
      }),
      { numRuns: 500 },
    );
  });
});

describe('a model by example', () => {
  const catalog: AgentCatalog = {
    claude: { 'claude-opus-5-6': ['high', 'max'], 'claude-opus-v1:0': ['high'] },
    codex: { 'gpt-6.2-sol': ['medium'] },
    agy: false,
  };
  const read = (text: string) => {
    const { choice, problem } = resolveModel(text, catalog);
    return choice ? [choice.agent, choice.model, choice.effort] : problem;
  };
  it.each([
    ['opus-5', ['claude', 'claude-opus-5-6', null]],
    ['opus-5:high', ['claude', 'claude-opus-5-6', 'high']],
    ['Claude/Opus-5:HIGH', ['claude', 'claude-opus-5-6', 'high']],
    ['codex/sol:medium', ['codex', 'gpt-6.2-sol', 'medium']],
    ['opus-v1:0', ['claude', 'claude-opus-v1:0', null]],
    ['opus-v1:0:high', ['claude', 'claude-opus-v1:0', 'high']],
    ['sol:hgih', 'unsupported_effort'],
    ['sol:high', 'unsupported_effort'],
    ['agy/neon:high', 'agent_unavailable'],
    ['opus-5/high', 'slash_effort'],
    ['nothing/high', 'slash_effort'],
    ['codex/sol/medium', 'slash_effort'],
    ['opus-5/hgih', 'unknown_model'],
    ['codex/high', 'unknown_model'],
    ['opus-5:', 'unknown_model'],
    [':high', 'unknown_model'],
    ['', 'unknown_model'],
    ['opus-5:high:low', 'unknown_model'],
    ['opus-5/high:low', 'unknown_model'],
    ['codex/gpt-6.2/sol', 'unknown_model'],
  ])('reads %j', (text, expected) => {
    expect(read(text)).toEqual(expected);
  });

  it('writes the Agent, the model and, when there is one, the effort', () => {
    expect(modelText({ agent: 'claude', model: 'claude-opus-5-6', effort: 'high' })).toBe(
      'claude/claude-opus-5-6:high',
    );
    expect(modelText({ agent: 'codex', model: 'gpt-6.2-sol', effort: null })).toBe('codex/gpt-6.2-sol');
    expect(modelText({ agent: 'claude', model: null, effort: null })).toBe('claude');
  });
});
