import { describe, expect, it } from '@vibench/test-kit';
import type { AgentCatalog } from '../../src/host.ts';
import { newestPi, resolvePi } from '../../src/preference/pi-names.ts';
import { firstChoice, resolveModel } from '../../src/preference/resolve.ts';
import { ROUTER_AGENTS } from '../../src/preference/router-agents.ts';

// How a model is written, row by row as the user approved it (kb/plans/2026-12-25-pi-support/index.md「模型名字怎么写」),
// and why one of Pi's is passed over. What holds for any directory is in ../pi-names.property.test.ts.

const LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
/** A part of what Pi has with a key of Anthropic's and one of OpenAI's. */
const pi = {
  'anthropic/claude-haiku-4-5': LEVELS,
  'anthropic/claude-haiku-4-5-20251001': LEVELS,
  'anthropic/claude-haiku-5-5': LEVELS,
  'anthropic/claude-opus-5': LEVELS,
  'anthropic/claude-opus-5-5': LEVELS,
  'anthropic/claude-opus-5-6': LEVELS,
  'openai/gpt-4.1': [],
  'openai/gpt-4.1-mini': [],
  'openai/gpt-4o-mini': [],
  'openai/gpt-5.4-mini': LEVELS,
  'openai/gpt-6.1-sol': LEVELS,
  'openai/gpt-6.2-sol': LEVELS,
  'openai/gpt-6.2-sol-healthcare': LEVELS,
};
const catalog: AgentCatalog = {
  claude: { 'claude-opus-5-5': ['low', 'high'], 'claude-opus-5-6': ['low', 'high', 'xhigh'] },
  codex: { 'gpt-6.1-sol': ['medium'], 'gpt-6.2-sol': ['medium', 'high'] },
  agy: false,
  pi,
};
/** With a key of OpenRouter's as well: the same models at other prices, and names with slashes and colons. */
const several = {
  ...pi,
  'openrouter/anthropic/claude-opus-5': LEVELS,
  'openrouter/anthropic/claude-opus-5.5': LEVELS,
  'openrouter/anthropic/claude-opus-5.6': LEVELS,
  'openrouter/openai/gpt-6.2-sol': LEVELS,
  'openrouter/~openai/gpt-sol-latest': LEVELS,
  'openrouter/qwen/qwen3-coder': LEVELS,
  'openrouter/qwen/qwen3-coder:free': LEVELS,
  'openrouter/qwen/qwen4-coder': LEVELS,
};
const read = (text: string, given: AgentCatalog = catalog, router = false) => {
  const { choice, problem } = resolveModel(text, given, router);
  return choice ? [choice.agent, choice.model, choice.effort] : problem;
};

describe('the names of the plan', () => {
  it.each([
    ['opus', ['claude', 'claude-opus-5-6', null]],
    ['opus:high', ['claude', 'claude-opus-5-6', 'high']],
    ['codex/sol:medium', ['codex', 'gpt-6.2-sol', 'medium']],
    ['pi/opus', ['pi', 'anthropic/claude-opus-5-6', null]],
    ['PI/Opus', ['pi', 'anthropic/claude-opus-5-6', null]],
    ['pi/opus:high', ['pi', 'anthropic/claude-opus-5-6', 'high']],
    ['pi/opus-5-5:high', ['pi', 'anthropic/claude-opus-5-5', 'high']],
    ['pi/sol', ['pi', 'openai/gpt-6.2-sol', null]],
    ['pi/anthropic/opus:high', ['pi', 'anthropic/claude-opus-5-6', 'high']],
    ['pi/anthropic/claude-opus-5-6:high', ['pi', 'anthropic/claude-opus-5-6', 'high']],
    ['opus/high', 'slash_effort'],
    ['codex/sol/medium', 'slash_effort'],
  ])('reads %j', (text, expected) => {
    expect(read(text)).toEqual(expected);
  });

  it.each([
    ['pi/anthropic/claude-opus-5', ['pi', 'anthropic/claude-opus-5', null]],
    // The whole name is that model; a part of it is the newest it fits.
    ['pi/claude-opus-5', ['pi', 'anthropic/claude-opus-5', null]],
    ['pi/Claude-Haiku-4-5:high', ['pi', 'anthropic/claude-haiku-4-5', 'high']],
    ['pi/opus-5', ['pi', 'anthropic/claude-opus-5-6', null]],
    ['pi/opus-5.5', ['pi', 'anthropic/claude-opus-5-5', null]],
    ['pi/haiku', ['pi', 'anthropic/claude-haiku-5-5', null]],
    ['pi/haiku-4-5', ['pi', 'anthropic/claude-haiku-4-5-20251001', null]],
    ['pi/sol-healthcare:OFF', ['pi', 'openai/gpt-6.2-sol-healthcare', 'off']],
    ['pi/gpt-sol', ['pi', 'openai/gpt-6.2-sol', null]],
    ['pi/gpt-4.1', ['pi', 'openai/gpt-4.1', null]],
  ])('reads %j as well', (text, expected) => {
    expect(read(text)).toEqual(expected);
  });

  it('goes by the provider where several have the name, and takes a variant only where it is written', () => {
    const given = { ...catalog, pi: several };
    expect(read('pi/opus', given)).toBe('ambiguous_provider');
    expect(read('pi/anthropic/opus', given)).toEqual(['pi', 'anthropic/claude-opus-5-6', null]);
    expect(read('pi/openrouter/opus:high', given)).toEqual(['pi', 'openrouter/anthropic/claude-opus-5.6', 'high']);
    expect(read('pi/openrouter/claude-opus-5', given)).toEqual([
      'pi',
      'openrouter/anthropic/claude-opus-5',
      null,
    ]);
    expect(read('pi/openrouter/openai/sol', given)).toEqual(['pi', 'openrouter/openai/gpt-6.2-sol', null]);
    expect(read('pi/openrouter/qwen/qwen3-coder', given)).toEqual(['pi', 'openrouter/qwen/qwen3-coder', null]);
    expect(read('pi/qwen3-coder:free', given)).toEqual(['pi', 'openrouter/qwen/qwen3-coder:free', null]);
    expect(read('pi/qwen3-coder:free:high', given)).toEqual(['pi', 'openrouter/qwen/qwen3-coder:free', 'high']);
    expect(read('pi/coder', given)).toBe('ambiguous_model');
  });

  it('takes what stands before a slash for the provider, and no other’s model for it', () => {
    const loggedOut = Object.fromEntries(Object.entries(several).filter(([id]) => !id.startsWith('anthropic/')));
    const given = { ...catalog, pi: loggedOut };
    expect(read('pi/opus', given)).toEqual(['pi', 'openrouter/anthropic/claude-opus-5.6', null]);
    for (const text of ['pi/anthropic/opus', 'pi/anthropic/claude-opus-5-6:high', 'pi/qwen/qwen3-coder'])
      expect(read(text, given)).toBe('unknown_model');
  });

  it.each([
    ['the whole name, which one of them has to the letter', 'pi/claude-opus-5-6'],
    ['a version one of them writes with a dot', 'pi/opus-5-5'],
    ['words that fit one of them without its version', 'pi/gpt-sol'],
  ])('does not settle by %s whose it is', (_, text) => {
    expect(read(text)).toMatchObject(['pi', expect.any(String), null]);
    expect(read(text, { ...catalog, pi: several })).toBe('ambiguous_provider');
  });
});

describe('one of Pi’s that cannot be used', () => {
  it.each<[string, AgentCatalog, string]>([
    ['pi/opus:high', { ...catalog, pi: false }, 'agent_unavailable'],
    ['pi/opus:high', { ...catalog, pi: undefined }, 'catalog_unknown'],
    ['pi/neon:high', catalog, 'unknown_model'],
    ['pi/mini', catalog, 'ambiguous_model'],
    ['pi/opus', { ...catalog, pi: several }, 'ambiguous_provider'],
    ['pi/opus:ultra', catalog, 'unsupported_effort'],
    ['pi/gpt-4.1:high', catalog, 'unsupported_effort'],
    ['pi/opus/high', catalog, 'slash_effort'],
    ['pi/anthropic/opus/off', catalog, 'slash_effort'],
    ['pi/opus/high', { ...catalog, pi: false }, 'slash_effort'],
    ['pi/', catalog, 'unknown_model'],
    ['pi/high', catalog, 'unknown_model'],
    ['pi/opus:', catalog, 'unknown_model'],
    ['pi/:high', catalog, 'unknown_model'],
    ['pi//opus', catalog, 'unknown_model'],
    ['pi/opus/high:low', catalog, 'unknown_model'],
  ])('says why %j is passed over, and goes on with the next', (text, given, problem) => {
    const models = [text, 'opus:high'].map((each) => resolveModel(each, given));
    expect(models[0]).toEqual({ text, choice: null, problem });
    expect(firstChoice(models)).toEqual({ agent: 'claude', model: 'claude-opus-5-6', effort: 'high' });
  });

  it('is not taken from Pi when Claude Code cannot be used', () => {
    expect(read('opus', { ...catalog, claude: false })).toBe('unknown_model');
    expect(read('opus', { pi })).toBe('catalog_unknown');
  });

  it('gives those the name could be, the newest of each family', () => {
    expect(resolvePi('mini', pi).fits).toEqual(['openai/gpt-5.4-mini', 'openai/gpt-4o-mini']);
    expect(resolvePi('opus', several).fits).toEqual([
      'anthropic/claude-opus-5-6',
      'openrouter/anthropic/claude-opus-5.6',
    ]);
  });

  it('shows the newest of each family where the whole directory would be too long', () => {
    expect(newestPi(pi, 3)).toEqual({
      models: {
        'anthropic/claude-haiku-5-5': LEVELS,
        'anthropic/claude-opus-5-6': LEVELS,
        'openai/gpt-4.1': [],
      },
      more: 4,
    });
  });

  // One line in router-agents.ts decides it: both answers have to be right.
  it('runs a Coordinator only when Pi may', () => {
    const may = ROUTER_AGENTS.includes('pi');
    expect(read('pi/opus:high', catalog, true)).toEqual(
      may ? ['pi', 'anthropic/claude-opus-5-6', 'high'] : 'router_unsupported',
    );
    // Without a word of its models: nobody waits for them then.
    expect(read('pi/opus:high', {}, true)).toBe(may ? 'catalog_unknown' : 'router_unsupported');
    expect(read('pi/opus/high', catalog, true)).toBe('slash_effort');
  });
});
