import { describe, expect, it } from '@vibench/test-kit';
import type { AgentCatalog, CatalogInspection } from '../../src/host.ts';
import { ROUTER_AGENTS } from '../../src/preference/router-agents.ts';
import { FakeDeviceFiles } from '../support/files.ts';
import { seam } from '../support/world.ts';

// Pi is asked for its models with the others and waited for only where the configuration names it
// (kb/plans/2026-12-25-pi-support/coordinator.md「接进现有的解析」).

const three: AgentCatalog = { claude: { opus: ['high'], sonnet: [] }, codex: { sol: ['medium'] }, agy: false };
const pi = { 'anthropic/claude-opus-5-6': ['high'] };
const target = { deviceId: 'dev', createdBy: 'user-1', cwd: '/repo' };
const GLOBAL = '/home/.agents/coordinator.yaml';
const PROJECT = '/repo/.agents/coordinator.yaml';

/** Both answers of router-agents.ts, whichever it gives now. */
async function whenPiMay(run: boolean, body: () => Promise<void>) {
  const agents = ROUTER_AGENTS as (typeof ROUTER_AGENTS)[number][];
  const saved = agents.splice(0, agents.length, 'claude', 'codex', 'agy', ...(run ? (['pi'] as const) : []));
  try {
    await body();
  } finally {
    agents.splice(0, agents.length, ...saved);
  }
}

/** last: what Pi said before. own: what it says when it is waited for; never: nothing. */
async function world(files: Record<string, string>, own?: CatalogInspection, last?: AgentCatalog['pi']) {
  const deviceFiles = new FakeDeviceFiles();
  for (const [path, text] of Object.entries(files)) deviceFiles.write(path, text);
  const w = await seam({ deviceFiles, deviceHome: '/home' });
  const asked: string[] = [];
  const inspect = (check: string, only?: readonly string[]): Promise<CatalogInspection> => {
    asked.push([check, ...(only ?? [])].join(' '));
    if (!only) return Promise.resolve({ catalog: { ...three, ...(last !== undefined && { pi: last }) }, unasked: ['pi'] });
    return own ? Promise.resolve(own) : new Promise(() => {});
  };
  w.host.inspectCatalog = (_device, _user, _provider, check, only) => inspect(check, only);
  const { preparePreference, previewPreference } = w.coordinators;
  const start = (models?: string[]) => preparePreference(target, null, models ? { models } : {});
  return { w, asked, inspect, start, preview: previewPreference, deviceFiles };
}
const problems = (models: { text: string; problem: string | null }[]) => models.map(({ text, problem }) => [text, problem]);

describe('a configuration without pi/', () => {
  it.each([
    ['no file at all', {}],
    ['a file without it', { [GLOBAL]: 'coordinator: {models: [opus:high]}\nworker: {models: [sol]}' }],
    [
      'a global file with it that the project’s replaces',
      { [GLOBAL]: 'worker: {models: [pi/opus]}', [PROJECT]: 'worker: {models: [sol]}' },
    ],
    ['a file that cannot be read as one', { [GLOBAL]: 'worker: [pi/opus' }],
  ])('starts without a word from Pi: %s', async (_, files) => {
    const { asked, start } = await world(files);
    expect((await start()).defaults.router.agent).toBe('claude');
    expect(asked).toEqual(['known']);
  });

  it('is read again and previewed without waiting either', async () => {
    const { w, asked, inspect, start, preview, deviceFiles } = await world({ [GLOBAL]: 'worker: {models: [pi/opus]}' }, { catalog: { pi }, unasked: [] });
    const id = w.create(await start());
    asked.length = 0;
    deviceFiles.write(GLOBAL, 'worker: {models: [sol]}');
    await w.coordinators.reloadPreference(id);
    expect((await preview(target, (only) => inspect('own', only))).worker.models[0]!.problem).toBeNull();
    expect(asked).toEqual(['live', 'own']);
  });
});

describe('a configuration with pi/', () => {
  const lists = {
    worker: 'worker: {models: [pi/opus:high, sol]}',
    deputy: 'deputy: {models: [pi/opus:high, sol]}',
    role: 'roles: [{name: scout, description: Find, models: [pi/opus:high, sol]}]',
  };
  it.each(Object.entries(lists))('waits for Pi when it is in the list of a %s', async (_, text) => {
    const { asked, start } = await world({ [GLOBAL]: text }, { catalog: { pi }, unasked: [] });
    const { preference } = await start();
    const all = [preference.worker, preference.deputy, ...preference.roles].flatMap((list) => list?.models ?? []);
    expect(all.find(({ text }) => text === 'pi/opus:high')).toMatchObject({ choice: { agent: 'pi' }, problem: null });
    expect(asked).toEqual(['known', 'known pi']);
  });

  it('goes by what Pi says now and not by what it said before', async () => {
    const files = { [GLOBAL]: lists.worker };
    const loggedOut = await (await world(files, { catalog: { pi: false }, unasked: [] }, pi)).start();
    expect(problems(loggedOut.preference.worker.models)[0]).toEqual(['pi/opus:high', 'agent_unavailable']);
    const silent = await (await world(files, { catalog: {}, unasked: [] }, pi)).start();
    expect(problems(silent.preference.worker.models)[0]).toEqual(['pi/opus:high', 'catalog_unknown']);
    expect(silent.defaults.default).toMatchObject({ agent: 'codex', model: 'sol' });
  });

  it.each([true, false])('waits for a Coordinator’s own entry only where Pi may run one: %s', (may) =>
    whenPiMay(may, async () => {
      const own = { catalog: { pi }, unasked: [] };
      const inFile = await world({ [GLOBAL]: 'coordinator: {models: [pi/opus, opus]}' }, own);
      const chosen = await world({}, own);
      const agent = may ? 'pi' : 'claude';
      expect((await inFile.start()).defaults.router.agent).toBe(agent);
      expect((await chosen.start(['pi/opus', 'opus'])).defaults.router.agent).toBe(agent);
      for (const { asked } of [inFile, chosen]) expect(asked).toEqual(may ? ['known', 'known pi'] : ['known']);
    }));

  it('is refused without a word from Pi when it names other models and none can be used', () =>
    whenPiMay(true, async () => {
      const { asked, start } = await world({ [GLOBAL]: 'coordinator: {models: [neon]}' });
      await expect(start()).rejects.toMatchObject({ code: 'unavailable' });
      expect(asked).toEqual(['known']);
    }));
});
