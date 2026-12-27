import { describe, expect, it } from '@vibench/test-kit';
import { workRefusalText } from '@vibench/prompts';
import type { AgentCatalog } from '../src/host.ts';
import { WorkRuleError } from '../src/refusal.ts';
import type { AgentChoice } from '../src/types.ts';
import { chooseAgent } from '../src/workers/registry.ts';

// What open_worker's agent, model and effort mean once the device has Pi, row by row as the user approved it
// (kb/plans/2026-12-25-pi-support/coordinator.md「开 Worker 时怎么选」). Without Pi: workers.test.ts.

const LEVELS = ['off', 'low', 'medium', 'high'];
const pi = {
  'anthropic/claude-haiku-5-5': LEVELS,
  'anthropic/claude-opus-5-5': LEVELS,
  'anthropic/claude-opus-5-6': LEVELS,
  'openai/gpt-5.4-mini': LEVELS,
  'openai/gpt-4o-mini': [],
  'openai/gpt-6.2-sol': LEVELS,
};
const catalog: AgentCatalog = {
  claude: { 'claude-opus-5-6': ['high', 'max'], opus: ['high'] },
  codex: { 'gpt-6.2-sol': ['high'] },
  agy: false,
  pi,
};
const several = { ...catalog, pi: { ...pi, 'openrouter/anthropic/claude-opus-5.6': LEVELS } };
const claude: AgentChoice = { agent: 'claude', provider: 'subscription', model: 'claude-opus-5-6', effort: 'max' };
const onPi: AgentChoice = { agent: 'pi', model: 'openai/gpt-6.2-sol', effort: 'medium' };
type Call = Parameters<typeof chooseAgent>[1];

const chosen = (base: AgentChoice, call: Call, given = catalog) => {
  const { agent, model, effort } = chooseAgent(base, call, given, claude);
  return [agent, model, effort];
};
function refusal(base: AgentChoice, call: Call, given = catalog) {
  try {
    chooseAgent(base, call, given, claude);
  } catch (error) {
    if (error instanceof WorkRuleError) return error.reason;
    throw error;
  }
  throw new Error('not refused');
}

describe('a call that names Pi', () => {
  it.each<[string, Call, (string | null)[]]>([
    ['the Agent and a short name', { agent: 'pi', model: 'opus', effort: 'high' }, ['anthropic/claude-opus-5-6', 'high']],
    ['pi/ and the effort in the name', { model: 'pi/opus:high' }, ['anthropic/claude-opus-5-6', 'high']],
    ['both ways at once', { agent: 'pi', model: 'pi/opus:high' }, ['anthropic/claude-opus-5-6', 'high']],
    ['an effort in the name and one beside it', { model: 'pi/opus:high', effort: 'low' }, ['anthropic/claude-opus-5-6', 'low']],
    ['a wrong effort in the name and a right one beside it', { model: 'pi/opus:max', effort: 'low' }, ['anthropic/claude-opus-5-6', 'low']],
    ['no effort', { model: 'pi/opus-5-5' }, ['anthropic/claude-opus-5-5', null]],
    ['the whole name', { model: 'pi/openai/gpt-4o-mini' }, ['openai/gpt-4o-mini', null]],
  ])('takes %s, whatever the role runs on', (_, call, [model, effort]) => {
    for (const base of [claude, onPi]) expect(chosen(base, call)).toEqual(['pi', model, effort]);
  });

  it('leaves the model to Pi when only the Agent is named', () => {
    expect(chosen(claude, { agent: 'pi' })).toEqual(['pi', null, null]);
    expect(chosen(onPi, { agent: 'pi' })).toEqual(['pi', 'openai/gpt-6.2-sol', 'medium']);
  });

  it('refuses it with another Agent beside it', () => {
    const reason = refusal(claude, { agent: 'claude', model: 'pi/opus' });
    expect(reason).toEqual({ kind: 'agent_mismatch', agent: 'claude', model: 'pi/opus' });
  });
});

describe('a role that runs on Pi', () => {
  it('keeps its model, and another effort of it', () => {
    expect(chosen(onPi, {})).toEqual(['pi', 'openai/gpt-6.2-sol', 'medium']);
    expect(chosen(onPi, { effort: 'off' })).toEqual(['pi', 'openai/gpt-6.2-sol', 'off']);
    expect(refusal(onPi, { effort: 'max' })).toEqual({ kind: 'unsupported_effort', choices: LEVELS });
    // No answer from Pi yet: as with the others, nothing is known against it.
    expect(chosen(onPi, { effort: 'max' }, { ...catalog, pi: undefined })).toEqual(['pi', onPi.model, 'max']);
  });

  it.each<[string, string]>([
    ['opus', 'pi/opus'],
    ['opus:high', 'pi/opus:high'],
    ['opus/high', 'pi/opus:high'],
    // One of Claude Code's to the letter: it is not taken for Pi's either.
    ['claude-opus-5-6', 'pi/claude-opus-5-6'],
    ['anthropic/opus', 'pi/anthropic/opus'],
  ])('asks whose %s is meant', (model, write) => {
    expect(refusal(onPi, { model })).toEqual({ kind: 'pi_prefix', model, write });
  });

  it('takes the whole name with its provider, which is Pi’s alone', () => {
    const opus = 'anthropic/claude-opus-5-6';
    expect(chosen(onPi, { model: opus })).toEqual(['pi', opus, null]);
    expect(chosen(onPi, { model: opus + ':low' })).toEqual(['pi', opus, 'low']);
    expect(chosen(onPi, { model: opus, effort: 'high' })).toEqual(['pi', opus, 'high']);
  });

  it('opens another Agent’s when that is named', () => {
    expect(chosen(onPi, { agent: 'claude', model: 'opus' })).toEqual(['claude', 'opus', null]);
    expect(chosen(onPi, { agent: 'codex' })).toEqual(['codex', null, null]);
  });
});

it('never takes a name without pi/ for one of Pi’s when the role runs on another Agent', () => {
  for (const model of ['sol', 'anthropic/claude-opus-5-6'])
    expect(refusal(claude, { model })).toEqual({ kind: 'unknown_model', choices: ['claude-opus-5-6', 'opus'] });
});

describe('what cannot be opened on Pi', () => {
  it.each<[string, Call, AgentCatalog, object]>([
    [
      'several models have the name',
      { model: 'pi/mini' },
      catalog,
      { kind: 'unknown_model', choices: ['pi/openai/gpt-5.4-mini', 'pi/openai/gpt-4o-mini'] },
    ],
    [
      'several providers have it',
      { agent: 'pi', model: 'opus' },
      several,
      { kind: 'unknown_model', choices: ['pi/anthropic/claude-opus-5-6', 'pi/openrouter/anthropic/claude-opus-5.6'] },
    ],
    [
      'none has it',
      { model: 'pi/neon' },
      catalog,
      {
        kind: 'unknown_model',
        choices: [
          'pi/anthropic/claude-haiku-5-5',
          'pi/anthropic/claude-opus-5-6',
          'pi/openai/gpt-5.4-mini',
          'pi/openai/gpt-4o-mini',
          'pi/openai/gpt-6.2-sol',
        ],
        more: 0,
      },
    ],
    ['the effort stands after a slash', { model: 'pi/opus/high' }, catalog, { kind: 'slash_effort', write: 'pi/opus:high' }],
    ['the same with the Agent named', { agent: 'pi', model: 'opus/high' }, catalog, { kind: 'slash_effort', write: 'opus:high' }],
    ['the effort is not the model’s', { model: 'pi/opus:max' }, catalog, { kind: 'unsupported_effort', choices: LEVELS }],
    ['Pi has not answered', { model: 'pi/opus' }, { ...catalog, pi: undefined }, { kind: 'unknown_model', choices: [] }],
    ['Pi cannot run', { model: 'pi/opus' }, { ...catalog, pi: false }, { kind: 'unavailable_agent', choices: ['claude', 'codex'] }],
    ['a role’s Pi cannot run', { model: 'opus' }, { ...catalog, pi: false }, { kind: 'unavailable_agent', choices: ['claude', 'codex'] }],
  ])('says what to do when %s', (_, call, given, reason) => {
    expect(refusal(onPi, call, given)).toEqual(reason as never);
  });

  it('gives the newest of each family and says how many are left out', () => {
    const many = Object.fromEntries(Array.from({ length: 47 }, (_, i) => [`openrouter/m${'x'.repeat(i)}-${i}`, []]));
    const reason = refusal(claude, { model: 'pi/neon' }, { ...catalog, pi: many });
    expect(reason).toMatchObject({ kind: 'unknown_model', more: 7 });
    expect((reason as { choices: string[] }).choices).toHaveLength(40);
  });

  it('is not offered in place of another Agent: it is used only when it is named', () => {
    const reason = refusal(claude, { agent: 'agy' });
    expect(reason).toEqual({ kind: 'unavailable_agent', choices: ['claude', 'codex'] });
  });

  it('has the words for it', async () => {
    const reasons = [
      refusal(claude, { agent: 'claude', model: 'pi/opus' }),
      refusal(onPi, { model: 'opus' }),
      refusal(claude, { model: 'pi/opus/high' }),
      refusal(claude, { model: 'pi/mini' }),
      { ...refusal(claude, { model: 'pi/neon' }), more: 12 } as ReturnType<typeof refusal>,
      refusal(claude, { agent: 'pi', model: 'openrouter/opus' }),
    ];
    await expect(reasons.map(workRefusalText).join('\n') + '\n').toMatchFileSnapshot('./messages/pi-refusals.txt');
  });
});
