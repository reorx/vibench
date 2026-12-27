import { expect, it } from '@vibench/test-kit';
import { BUILTIN_PREFERENCE_YAML as builtin } from '@vibench/prompts';
import { effectivePreference } from '../src/preference/effective.ts';
import { applyPreference, previewModels } from '../src/preference/runtime.ts';
import { ROUTER_AGENTS } from '../src/index.ts';
import { seam, RUNTIME } from './support/world.ts';

const agents = ['claude', 'codex', 'agy'] as const;
const catalog = {
  claude: { 'claude-sonnet-5-5': ['high'], 'claude-opus-5-5': ['high', 'xhigh'], 'claude-fable-5-2': ['high'] },
  codex: { 'gpt-6.3-astra': ['high', 'medium'], 'gpt-6.2-sol': ['high', 'medium'] },
  agy: { 'gemini-4-neon': ['high', 'medium'], 'gemini-pro-orchestrator-neon': [], 'gemini-4-hydrogen': ['high'] },
};
function preference(mask: number) {
  return effectivePreference([], {
    builtin,
    appliedAt: 'today',
    catalog: Object.fromEntries(agents.map((a, i) => [a, mask & (1 << i) ? catalog[a] : false])),
  });
}

it('selects every role for all seven login combinations and opens only with agent-specific settings', async () => {
  const enabled = ROUTER_AGENTS as (typeof agents)[number][];
  const previous = enabled.splice(0, enabled.length, ...agents);
  try {
    const c =
      'sonnet sonnet fable:high opus:xhigh fable:high opus:high opus:high opus:xhigh opus:high sonnet:high sonnet:high';
    const x =
      'sol:medium sol:medium astra:high astra:high astra:high astra:medium astra:medium astra:high astra:high sol:high sol:high';
    const both =
      'sonnet sonnet fable:high opus:xhigh fable:high astra:medium opus:high astra:high opus:high sonnet:high sonnet:high';
    const g =
      'neon:medium neon:medium neon:high neon:high neon:high neon:medium neon:medium neon:high hydrogen:high hydrogen:high hydrogen:high';
    for (const [i, expected] of [c, x, both, g, c, x, both].entries()) {
      const p = preference(i + 1);
      const models = previewModels(p)!;
      const selected = [models.coordinator, models.worker, ...models.roles.map((r) => r.choice)];
      expect(
        selected
          .map((m) =>
            [m.model?.replace(/^claude-(\w+)-.*|^(?:gpt|gemini)-[.\d]+-(\w+)$/, '$1$2'), m.effort]
              .filter(Boolean)
              .join(':'),
          )
          .join(' '),
      ).toBe(expected);
    }
    for (const [i, agent] of agents.entries()) {
      const p = preference(1 << i);
      const w = await seam();
      const id = w.create({ preference: p });
      w.say(id, 'hello');
      await w.settle();
      const start = w.runner.of('start')[0]?.payload;
      expect(start).toMatchObject({ agent, builtinTools: 'none', mcpStrict: true, loadSettings: false });
      if (agent === 'claude') expect(start).toMatchObject({ claudeRuntime: RUNTIME });
      else {
        expect(start).not.toHaveProperty('claudeRuntime');
        expect(start).not.toHaveProperty('claudeAuth');
        expect(applyPreference(p, 'api').defaults.router.provider).toBeUndefined();
      }
    }
    const p = preference(2);
    p.worker.models = [];
    p.roles[0]!.models = [];
    const models = previewModels(p)!;
    expect(models.worker).toEqual(models.coordinator);
    expect(models.roles[0]?.choice).toEqual(models.coordinator);
  } finally {
    enabled.splice(0, enabled.length, ...previous);
  }
});
