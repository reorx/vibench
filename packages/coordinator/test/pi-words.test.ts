import { describe, expect, it } from '@vibench/test-kit';
import { initialInstructions, modelList, quotaAlertText } from '@vibench/prompts';
import type { AgentCatalog } from '../src/host.ts';
import { effectivePreference } from '../src/preference/effective.ts';
import { shownModels } from '../src/preference/pi-names.ts';
import { applyPreference, type PreferenceError } from '../src/preference/runtime.ts';
import { seam } from './support/world.ts';

// What the Router is told of Pi: nothing on a device that cannot run it, and there everything stays as it was
// (kb/plans/2026-12-25-pi-support/coordinator.md「告诉 Coordinator 的话」).

const three: AgentCatalog = { claude: { sonnet: ['low', 'high'] }, codex: { sol: ['medium'] }, agy: false };
const pi = {
  'anthropic/claude-opus-5-5': ['off', 'high'],
  'anthropic/claude-opus-5-6': ['off', 'high'],
  'openai/gpt-4.1': [],
  'openrouter/openai/gpt-4.1': [],
};
const WITHOUT: [string, AgentCatalog][] = [
  ['not installed or not logged in', { ...three, pi: false }],
  ['not asked yet', { ...three, pi: undefined }],
];
const yaml = 'coordinator: {models: [sonnet]}\nworker: {models: [sonnet]}';
const alerts = '\nquota_alerts: [{agent: claude, below: 5, instructions: Pause Opus.}]';
const guidance = { source: 'builtin', files: [], roles: [], guidelines: '' };

/** Everything that names models or Agents to the Router. */
async function told(catalog: AgentCatalog, builtin = yaml) {
  const w = await seam({ agentCatalog: () => catalog });
  const id = w.create({ preference: effectivePreference([], { catalog, builtin, appliedAt: 'today' }) });
  w.say(id, 'go');
  await w.settle();
  await w.started(id);
  const caller = { coordinatorId: id, sessionId: w.current(id) };
  const text = async (tool: string) => {
    const result = await w.coordinators.callToolAsync(caller, tool, {});
    if (!result.ok) throw new Error(result.reason);
    return result.text;
  };
  const tools = w.coordinators.toolsFor(caller);
  return {
    status: (await text('read_status')).replaceAll(id, 'crd'),
    instructions: await text('initial_instructions'),
    tools: JSON.stringify(tools, null, 2),
    schema: tools.find((tool) => tool.name === 'open_worker')!.inputSchema,
  };
}

describe('on a device that cannot run Pi', () => {
  it.each(WITHOUT)('%s: every word stays as it was', async (_, catalog) => {
    expect(await told(catalog)).toEqual(await told(three));
    const words = await told(catalog, yaml + alerts);
    expect(words.status).toContain('Pause Opus.');
    expect(JSON.stringify(words)).not.toMatch(/\bpi\b/i);
    for (const agent of ['claude', 'codex', 'agy']) {
      const alert = quotaAlertText({
        agent,
        quota: 'seven_day',
        below: 5,
        left: 1,
        resetsAt: null,
        instructions: 'Stop.',
      });
      expect(alert).not.toMatch(/\bpi\b/i);
    }
    // Whether a Coordinator may run on Pi changes nothing there either.
    const models = shownModels(catalog);
    expect(initialInstructions(guidance, models, ['claude', 'pi'])).toBe(
      initialInstructions(guidance, models, ['claude']),
    );
  });
});

describe('on a device with Pi', () => {
  const catalog = { ...three, pi };

  it('says how its models are written and that it is used only when it is named', async () => {
    const { status, instructions, schema } = await told(
      catalog,
      'coordinator: {models: [sonnet]}\nworker: {models: [pi/neon, pi/gemini/neon, pi/gpt-4.1, pi/opus/high, sonnet]}' +
        alerts,
    );
    const properties = schema.properties as Record<string, unknown>;
    const parts = [
      instructions.split('\n\n').find((part) => part.startsWith('All keys are optional'))!,
      instructions.slice(instructions.indexOf('Available models:')).split('\n\n')[0]!,
      status.slice(status.indexOf('## Preference')).split('\n\n')[0]!,
      status.slice(status.indexOf('## Available models')).split('\n\n')[0]!,
      JSON.stringify({ agent: properties.agent, model: properties.model }, null, 2),
    ];
    await expect(parts.join('\n\n') + '\n').toMatchFileSnapshot('./messages/pi-words.txt');
    expect(initialInstructions(guidance, shownModels(catalog), ['claude', 'pi'])).toContain('Coordinator agents: claude, pi.');
  });

  it('lists the newest of 40 families at most and says how many more there are', async () => {
    const many = Object.fromEntries(
      Array.from({ length: 48 }, (_, i) => 'x'.repeat(i + 1)).flatMap((name) => [
        [`openrouter/${name}-1`, []],
        [`openrouter/${name}-2`, ['high']],
      ]),
    );
    const list = modelList(shownModels({ ...three, pi: many }));
    await expect(list + '\n').toMatchFileSnapshot('./messages/pi-many-models.txt');
    expect(list.match(/openrouter\//g)).toHaveLength(40);
    expect(list).not.toContain('-1');
  });

  it('writes no more of them into a refusal either', () => {
    const many = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`openrouter/m${'x'.repeat(i)}`, []]));
    const refused = (given: AgentCatalog) => {
      const p = effectivePreference([], { catalog: {}, builtin: 'coordinator: {models: [pi/opus/high]}', appliedAt: '' });
      try {
        applyPreference(p, null, given);
      } catch (error) {
        return error as PreferenceError;
      }
      throw new Error('not refused');
    };
    const { message, userMessage } = refused({ ...three, pi: many });
    expect(message).toContain('pi/opus/high (改成 pi/opus:high)');
    for (const text of [message, userMessage]) expect(text.match(/openrouter\//g)).toHaveLength(40);
    expect(refused({ ...three, pi: false }).message).toBe(refused(three).message);
  });
});
