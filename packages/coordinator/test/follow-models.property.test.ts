import { describe, expect, it } from '@vibench/test-kit';
import type { AgentCatalog } from '../src/host.ts';
import { effectivePreference } from '../src/preference/effective.ts';
import { followPreference } from '../src/preference/follow.ts';
import { resolveModel } from '../src/preference/resolve.ts';
import type { Preference, PreferredModel } from '../src/preference/schema.ts';
import { fc } from './support/property.ts';

// The rules of following the device's models (kb/plans/2026-12-22-model-refresh「逻辑变动」), for any catalog.

const AGENTS = ['claude', 'codex', 'agy'] as const;
const MODELS = {
  claude: ['claude-opus-5-5', 'claude-opus-5-6', 'claude-sonnet-5-5', 'claude-sonnet-5-6', 'claude-opus-5-6[1m]'],
  // `neon` is a name of two Agents: ambiguous when both answer.
  codex: ['gpt-6.2-sol', 'gpt-6.3-sol', 'gpt-6.2-neon'],
  agy: ['gemini-4-neon', 'gemini-4.5-neon'],
};
const NAMES = ['opus', 'sonnet', 'sol', 'neon', 'gemini-neon', 'claude-opus-5-5', 'gpt-6.2-sol', 'opus-5-6', 'missing'];

const efforts = fc.subarray(['low', 'high', 'xhigh']);
const modelsOf = (agent: (typeof AGENTS)[number]) =>
  fc
    .subarray(MODELS[agent])
    .chain((ids) =>
      fc
        .tuple(...ids.map(() => efforts))
        .map((lists): Record<string, string[]> => Object.fromEntries(ids.map((id, i) => [id, lists[i]!]))),
    );
/** Every Agent answered: what it has, or that it cannot be used. */
const full = fc.record({
  claude: fc.oneof({ arbitrary: modelsOf('claude'), weight: 4 }, fc.constant(false as const)),
  codex: fc.oneof({ arbitrary: modelsOf('codex'), weight: 4 }, fc.constant(false as const)),
  agy: fc.oneof({ arbitrary: modelsOf('agy'), weight: 4 }, fc.constant(false as const)),
});
/** Some Agents were not asked yet, as after a restart of the Server. */
const partial = fc
  .tuple(full, fc.subarray([...AGENTS]))
  .map(([all, asked]): AgentCatalog => Object.fromEntries(asked.map((agent) => [agent, all[agent]])));

const text = fc
  .tuple(
    fc.constantFrom('', '', '', 'claude/', 'codex/'),
    fc.constantFrom(...NAMES),
    fc.constantFrom('', '', ':high', ':xhigh', '/high'),
  )
  .map((parts) => parts.join(''));
const texts = fc.array(text, { maxLength: 4 });
const lists = fc.record({ router: texts, worker: texts, design: texts });
const catalogs = fc.oneof(full, partial);

const made = (
  { router, worker, design }: { router: string[]; worker: string[]; design: string[] },
  catalog: AgentCatalog,
) =>
  effectivePreference([], {
    builtin: JSON.stringify({
      router: { models: router },
      worker: { models: worker },
      roles: [{ name: 'design', description: 'Design', models: design }],
    }),
    catalog,
    appliedAt: 'start',
  });
const entries = (p: Preference): [PreferredModel, boolean][] => [
  ...p.router.models.map((m): [PreferredModel, boolean] => [m, true]),
  ...p.worker.models.map((m): [PreferredModel, boolean] => [m, false]),
  ...p.roles.flatMap((r) => r.models.map((m): [PreferredModel, boolean] => [m, false])),
];

describe('following the device’s models', () => {
  it('leaves what resolving the same words against the catalog gives, once every Agent answered', () => {
    fc.assert(
      fc.property(lists, catalogs, full, (input, before, after) => {
        const start = made(input, before);
        const { preference } = followPreference(start, after);
        entries(preference).forEach(([entry, router], i) => {
          const old = entries(start)[i]![0];
          // What an Agent that cannot be asked had stays as it was.
          const kept = old.choice !== null && after[old.choice.agent as 'claude'] === false;
          const now = resolveModel(old.text, after, router);
          expect(entry).toEqual(kept || now.problem === 'agent_unavailable' ? old : now);
        });
      }),
    );
  });

  it('changes nothing while only some Agents have answered the same as before', () => {
    fc.assert(
      fc.property(lists, full, fc.subarray([...AGENTS]), (input, all, asked) => {
        const start = made(input, all);
        const some: AgentCatalog = Object.fromEntries(asked.map((agent) => [agent, all[agent]]));
        const { preference, moved, skipped } = followPreference(start, some);
        expect({ moved, skipped }).toEqual({ moved: [], skipped: [] });
        expect(entries(preference).map(([m]) => m.choice)).toEqual(entries(start).map(([m]) => m.choice));
      }),
    );
  });

  it('keeps the entries of an Agent the catalog says nothing of', () => {
    fc.assert(
      fc.property(lists, full, catalogs, (input, before, after) => {
        const start = made(input, before);
        const next = entries(followPreference(start, after).preference);
        entries(start).forEach(([old], i) => {
          if (old.choice && !after[old.choice.agent as 'claude']) expect(next[i]![0]).toEqual(old);
        });
      }),
    );
  });

  it('keeps a whole model name that is still there', () => {
    fc.assert(
      fc.property(lists, full, catalogs, (input, before, after) => {
        const start = made(input, before);
        const { moved } = followPreference(start, after);
        for (const { alias, from, to } of moved)
          if (from === alias)
            expect(
              Object.values(after).some((models) => models && Object.keys(models).includes(alias)),
              to,
            ).toBe(false);
      }),
    );
  });

  it('says every change and only changes; a second time there are none', () => {
    fc.assert(
      fc.property(lists, catalogs, catalogs, (input, before, after) => {
        const start = made(input, before);
        const { preference, moved, skipped } = followPreference(start, after);
        const changed = entries(preference).some(([m], i) => m.choice?.model !== entries(start)[i]![0].choice?.model);
        expect(moved.length + skipped.length > 0).toBe(changed);
        expect(new Set(moved.map((m) => JSON.stringify(m))).size).toBe(moved.length);
        // Who is named had it as the first usable one of the list, and uses another entry now.
        for (const { text, usedBy } of skipped)
          for (const name of usedBy) {
            const list = (p: Preference) =>
              name === 'router' ? p.router.models : name === 'default' ? p.worker.models : p.roles[0]!.models;
            expect(list(start).find((m) => m.choice)?.text).toBe(text);
            expect(list(preference).find((m) => m.choice)?.text).not.toBe(text);
          }
        expect(followPreference(preference, after)).toEqual({ preference, moved: [], skipped: [] });
      }),
    );
  });
});
