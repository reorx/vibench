import { describe, expect, it } from '@vibench/test-kit';
import { routerBrief } from '../src/composer/brief.ts';
import { entryText } from '../src/composer/batch.ts';
import { routerLaunch } from '../src/composer/launch.ts';
import { makeCtx } from '../src/context.ts';
import { hiddenFromRouter } from '../src/entries.ts';
import { effectivePreference } from '../src/preference/effective.ts';
import { FakeDeviceFiles } from './support/files.ts';
import { seam } from './support/world.ts';

// The guidelines a Coordinator has of its own (kb/plans/2026-12-24-autopilot/guidelines.md). What a list of edits
// comes to: own-guidelines.property.test.ts. The words: messages/own-guidelines.txt.

const catalog = { claude: { sonnet: [], haiku: [] }, codex: false } as const;
const path = '/home/.agents/coordinator.yaml';
const yaml = 'router: {models: [sonnet]}\nworker: {models: [sonnet]}\nguidelines: "file rule"';
const preference = effectivePreference([], { catalog, builtin: yaml, appliedAt: 'today' });

async function setup({ legacy = false } = {}) {
  const files = new FakeDeviceFiles();
  files.write(path, yaml);
  const w = await seam({ deviceFiles: files, deviceHome: '/home' });
  w.host.agentCatalog = () => catalog;
  const id = w.create(legacy ? {} : { preference });
  w.say(id, 'go');
  await w.settle();
  await w.started(id);
  const set = (args: unknown) =>
    w.coordinators.callToolAsync({ coordinatorId: id, sessionId: w.current(id) }, 'set_preference', args);
  const own = (of = id) => w.coordinator(of).ownGuidelines ?? [];
  const user = (lines: string[], was = own()) => w.coordinators.setGuidelines(id, lines, was);
  const changes = () => w.thread(id).filter((e) => e.content.event === 'guidelines_changed');
  return { w, id, files, set, own, user, changes };
}

describe('the user', () => {
  it('adds, changes and removes a line, the others as they were, each a record for the Router', async () => {
    const { user, own, changes } = await setup();
    user(['  Ask before UI text.  ']);
    user([...own(), 'Tests\nare yours.', 'Third']);
    user(['  Ask before UI text.  ', 'Tests are mine.', 'Third']);
    user(['Tests are mine.', 'Third']);
    expect(own()).toEqual(['Tests are mine.', 'Third']);
    expect(changes().map((e) => e.content)).toEqual([
      {
        event: 'guidelines_changed',
        by: 'user',
        lines: ['  Ask before UI text.  '],
        changes: [{ kind: 'added', n: 1, text: '  Ask before UI text.  ' }],
      },
      expect.objectContaining({
        changes: [
          { kind: 'added', n: 2, text: 'Tests\nare yours.' },
          { kind: 'added', n: 3, text: 'Third' },
        ],
      }),
      expect.objectContaining({
        changes: [{ kind: 'changed', n: 2, text: 'Tests are mine.', from: 'Tests\nare yours.' }],
      }),
      expect.objectContaining({
        lines: ['Tests are mine.', 'Third'],
        changes: [{ kind: 'removed', n: 1, text: '  Ask before UI text.  ' }],
      }),
    ]);
    for (const entry of changes()) {
      expect(entry).toMatchObject({ kind: 'system.event', from: 'system', to: 'router', expects: 'info' });
      expect(hiddenFromRouter(entry)).toBe(false);
    }
  });

  it('is refused what the list has no room for, a blank line and an ended Coordinator; the same list writes nothing', async () => {
    const { w, id, user, own, changes } = await setup();
    const refused = (lines: string[], code: string) => {
      expect(() => user(lines)).toThrow(expect.objectContaining({ code }));
      expect(own()).toEqual([]);
    };
    refused(['fine', ' \n '], 'invalid_guidelines');
    refused(Array(21).fill('x'), 'invalid_guidelines');
    refused(['字'.repeat(4001)], 'invalid_guidelines');
    user([]);
    expect(changes()).toEqual([]);
    // Counted as the user sees them: an emoji is one.
    user(['😀'.repeat(2000), '字'.repeat(2000)]);
    user(own());
    expect(changes()).toHaveLength(1);
    w.coordinators.end(id);
    expect(() => user([])).toThrow(expect.objectContaining({ refusal: 'coordinator_ended' }));
  });

  it('is refused when the list is not the one they saw, and nothing changes', async () => {
    const { user, own, changes } = await setup();
    user(['from the phone']);
    expect(() => user(['from the desk'], [])).toThrow(expect.objectContaining({ refusal: 'guidelines_changed' }));
    expect(own()).toEqual(['from the phone']);
    expect(changes()).toHaveLength(1);
  });
});

describe('the Router', () => {
  it('adds, changes and removes one line at a time and gets the whole list back; the record is not for it', async () => {
    const { set, own, changes } = await setup();
    const results = [
      await set({ guideline: { text: '界面改动先给我看截图' } }),
      await set({ guideline: { text: 'second' } }),
      await set({ guideline: { n: 1, text: '界面改动先给我看' } }),
      await set({ guideline: { n: 2, text: '' } }),
    ];
    expect(results.map((r) => r.ok)).toEqual([true, true, true, true]);
    expect(results[2]).toMatchObject({ text: expect.stringContaining('1. 界面改动先给我看\n2. second') });
    expect(own()).toEqual(['界面改动先给我看']);
    expect(changes().map((e) => [e.to, e.expects, e.content.by, hiddenFromRouter(e)])).toEqual(
      Array(4).fill([null, null, 'router', true]),
    );
  });

  it('is told how many there are when it names none of them or there is no room, and nothing changes', async () => {
    const { set, own, user } = await setup();
    const reasons = async (args: unknown) => {
      const before = own();
      const result = await set(args);
      expect(own()).toEqual(before);
      return result.ok ? null : result.reason;
    };
    expect(await reasons({ guideline: { n: 1, text: 'x' } })).toContain('has none');
    user(['only one']);
    expect(await reasons({ guideline: { n: 2, text: 'x' } })).toContain('has 1');
    expect(await reasons({ guideline: { text: '  ' } })).toContain('n');
    expect(await reasons({ guideline: { n: 1, text: '字'.repeat(4001) } })).toContain('4000');
    expect(await reasons({ reload: true, guideline: { text: 'x' } })).toBeTruthy();
    // The whole text can no longer be replaced.
    expect(await reasons({ guidelines: 'all of it' })).toBeTruthy();
    user(Array.from({ length: 20 }, (_, i) => 'rule ' + i));
    expect(await reasons({ guideline: { text: 'x' } })).toContain('20');
  });

  it('writes it with other settings, both or neither', async () => {
    const { w, id, set, own } = await setup();
    expect(await set({ guideline: { text: 'x' }, router: { models: ['missing'] } })).toMatchObject({ ok: false });
    expect(own()).toEqual([]);
    expect(await set({ guideline: { text: 'x' }, router: { models: ['haiku'] } })).toMatchObject({ ok: true });
    expect(own()).toEqual(['x']);
    expect(w.coordinator(id).defaults.router.model).toBe('haiku');
  });
});

it('keeps the lines through a reload, a new session, an End and a Reopen, and a restart; the files and others as they were', async () => {
  const { w, id, files, set, own, user } = await setup();
  const other = w.create({ preference });
  user(['mine']);
  expect(await set({ reload: true })).toMatchObject({ ok: true });
  await w.coordinators.reloadPreference(id);
  expect(own()).toEqual(['mine']);
  expect(w.coordinator(id).preference).toMatchObject({ guidelines: 'file rule', overrides: [] });
  w.coordinators.switchRouterSession(id, 'user');
  w.coordinators.end(id);
  w.coordinators.reopen(id);
  w.restart();
  expect(own()).toEqual(['mine']);
  expect(own(other)).toEqual([]);
  expect(w.coordinator(other).preference).toEqual(preference);
  expect(new TextDecoder().decode((await read(files)).bytes)).toBe(yaml);
});

async function read(files: FakeDeviceFiles) {
  const result = await files.readFile('mac', path, { maxBytes: 1000, deadlineMs: 1000 });
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

it('gives a new session and read_status the lines after those of the file, and Workers none', async () => {
  const { w, id, user } = await setup();
  user(['first', 'over\ntwo lines']);
  const prompt = routerLaunch(w.coordinator(id), 'isolated', '/work', undefined).launch!.systemPrompt!;
  expect(prompt.indexOf('file rule')).toBeLessThan(prompt.indexOf('1. first\n2. over\n  two lines'));
  expect(prompt.endsWith('1. first\n2. over\n  two lines')).toBe(true);
  const status = w.call(id, 'read_status');
  expect(status).toMatchObject({
    text: expect.stringMatching(/file rule[\s\S]*1\. first\n2\. over[\s\S]*## Preference/),
  });
  expect(await openedWorkerText(w, id)).not.toContain('two lines');
});

async function openedWorkerText(w: Awaited<ReturnType<typeof setup>>['w'], id: string) {
  expect(w.call(id, 'open_worker', { name: 'foo', message: 'go' })).toMatchObject({ ok: true });
  await w.settle();
  return JSON.stringify(w.coordinators.worker(id, 'foo')) + JSON.stringify(w.thread(id).at(-1));
}

it('has them on a Coordinator from before config files too, whose settings stay as they were', async () => {
  const { w, id, set, own } = await setup({ legacy: true });
  expect(w.coordinator(id).preference).toBeNull();
  expect(await set({ guideline: { text: 'mine' } })).toMatchObject({
    ok: true,
    text: expect.stringContaining('1. mine'),
  });
  expect(own()).toEqual(['mine']);
  expect(w.coordinator(id).preference).toBeNull();
  expect(routerLaunch(w.coordinator(id), 'isolated', '/work', undefined).launch?.systemPrompt).toContain('1. mine');
  expect(w.call(id, 'read_status')).toMatchObject({ text: expect.stringContaining('1. mine') });
});

it('gives the Router the list as it is now, and a brief only that it changed', async () => {
  const { w, id, user, changes } = await setup();
  await w.turn(id, { reply: 'ok' });
  user(['old rule']);
  user(['new rule']);
  user([]);
  const [added, changed, emptied] = changes().map(entryText);
  expect(added).toContain('1. old rule');
  expect(changed).toContain('1. new rule');
  expect(changed).not.toContain('old rule');
  expect(emptied).not.toMatch(/rule/);
  user(['newest rule']);
  w.say(id, 'next');
  await w.settle();
  expect(w.inputs(id).at(-1)!.text).toContain('1. newest rule');
  // A brief says how things stand once: an older list among its entries would read as still in force.
  const brief = routerBrief(makeCtx(w.host), w.db, w.coordinator(id));
  expect(brief.split('newest rule')).toHaveLength(2);
  expect(brief).not.toMatch(/old rule|new rule/);
});

it('says it in these words', async () => {
  const { w, id, set, user, changes } = await setup();
  const parts: string[] = [];
  const say = (title: string, text: string) => parts.push(`### ${title}\n${text}`);
  const tool = async (args: unknown) => {
    const result = await set(args);
    say('set_preference ' + JSON.stringify(args), result.ok ? result.text : `(rejected) ${result.reason}`);
  };
  await tool({ guideline: { n: 1, text: 'x' } });
  await tool({ guideline: { text: ' ' } });
  await tool({ guideline: { text: '界面改动先给我看截图' } });
  user(['界面改动先给我看截图', '测试怎么跑不用问我\n除非要花钱']);
  say('the record of a change by the user', entryText(changes().at(-1)!));
  const prompt = routerLaunch(w.coordinator(id), 'isolated', '/work', undefined).launch!.systemPrompt!;
  say('the end of the system prompt', prompt.slice(prompt.indexOf("The user's guidelines for this Coordinator.")));
  await tool({ guideline: { n: 3, text: 'x' } });
  await tool({ guideline: { n: 1, text: '' } });
  user([]);
  say('the record of the last one removed', entryText(changes().at(-1)!));
  user(Array.from({ length: 20 }, (_, i) => 'rule ' + (i + 1)));
  await tool({ guideline: { text: 'one more' } });
  await expect(parts.join('\n\n') + '\n').toMatchFileSnapshot('./messages/own-guidelines.txt');
});
