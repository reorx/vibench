import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEPUTY_PROMPT, deputyEvaluation, deputySystemPrompt } from '@vibench/prompts';
import { expect, it } from '@vibench/test-kit';
import { coordinatorProject, started } from './support/coordinator.ts';
import { removeAfter, startFileTestServer } from './support/harness.ts';
import { reviewing } from './support/reviews.ts';
import { fc } from './support/property.ts';
import { exportSamples, type Sample } from '../src/cli/deputy-samples.ts';
import { measure, prepare } from '../src/cli/deputy-measure.ts';
import { parseVerdict, score } from '../src/cli/deputy-score.ts';

const temporary = () => removeAfter(mkdtempSync(join(tmpdir(), 'deputy-test-')));
const example = { question: 'Choose?', impact: 'Display', options: [{ name: 'a' }, { name: 'b' }], recommend: 'a' };
const verdict = { why: 'reason', touches: 'easy' as const, sure: 70 };
const sample = (n: number): Sample => ({
  ...example,
  key: 'c#Q' + n,
  coordinatorId: 'c',
  n,
  project: 'demo',
  title: null,
  askedEntry: 3,
  askedAt: '2026-01-01',
  status: 'answered',
  statusSince: '2026-01-02',
  answeredBy: 'user',
  answer: { option: 'b', text: 'secret' },
  note: null,
  decisions: [],
  guidelines: null,
  ownGuidelines: null,
  feedback: null,
  deputy: null,
  sessionId: null,
  model: null,
  prompt: null,
  promptBy: null,
});

it('exports a read-only snapshot and scores identical judgements exactly like the accuracy endpoint', async () => {
  const dir = temporary();
  const db = join(dir, 'test.sqlite');
  const env = await coordinatorProject(await startFileTestServer(db));
  const {
    server: { api },
    dispatcher,
    coordinators,
  } = env;
  const { id, path, call } = await reviewing(env);
  coordinators.setDeputyAlways(true);
  const before = dispatcher.commandsNamed('session.start').length;
  expect(
    call('ask_user', { questions: Array.from({ length: 5 }, (_, i) => ({ ...example, question: 'Item ' + i })) }).ok,
  ).toBe(true);
  const group = coordinators.questions(id)[0]!.askedEntry;
  const sid = (await dispatcher.waitForCommand('session.start', before)).payload.sessionId as string;
  await started(dispatcher, sid);
  const answers = [69, 70, 80, 90, 95].map((sure, i) => ({
    ...verdict,
    id: 'Q' + (i + 1),
    sure,
    touches: ['easy', 'easy', 'dev', 'live', 'yours'][i]!,
  }));
  expect(coordinators.callTool({ coordinatorId: id, sessionId: sid }, 'answer_questions', { answers }).ok).toBe(true);
  const version = coordinators.addDeputyPassage(id, 3, '  wording  ', null);
  expect(
    (
      await api.post(path + '/question-groups/' + group + '/answer', {
        note: 'group note',
        answers: answers.map((_, i) => ({
          n: i + 1,
          option: i === 0 ? 'a' : 'b',
          ...(i === 2 && { why: 'private', differs: 'idea' }),
        })),
      })
    ).status,
  ).toBe(200);
  expect((await api.patch(path + '/questions/4/feedback', { deputy: 'right' })).status).toBe(200);
  const output = join(dir, 'export');
  expect(exportSamples(db, output)).toBe(5);
  const rows: Sample[] = readFileSync(join(output, 'samples.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  expect(rows[2]).toMatchObject({
    sessionId: sid,
    askedEntry: group,
    note: 'group note',
    feedback: { why: 'private', preferences: [{ version, text: '  wording  ' }] },
    deputy: { sure: 80, look: 'always' },
    prompt: 1,
    promptBy: 'builtin',
  });
  expect(rows[2]!.model).toBeTruthy();
  expect(
    score(rows.map((q, i) => ({ sample: q, verdict: parseVerdict(JSON.stringify([answers[i]]), 'Q' + q.n) }))),
  ).toEqual((await api.get('/api/autopilot/accuracy')).body);
  expect(() => exportSamples(db, output)).toThrow();
});

it('excludes tuned examples and preference sources before quoting or running, and never sends answers', async () => {
  const dir = temporary();
  const files = {
    samples: join(dir, 'samples.jsonl'),
    prompt: join(dir, 'prompt'),
    preferences: join(dir, 'preferences'),
    model: 'opus',
  };
  const rows = [1, 2, 3, 4, 5, 6].map(sample);
  rows[3]!.status = 'skipped';
  rows[4]!.answeredBy = 'deputy';
  rows[5]!.deputy = { state: 'left', ...verdict, look: 'always', prompted: true };
  writeFileSync(files.samples, rows.map((q) => JSON.stringify(q)).join('\n'));
  writeFileSync(files.prompt, 'Instructions, {{rate}}%');
  writeFileSync(files.preferences, '  guidance  ');
  writeFileSync(join(dir, 'tuned.keys'), 'c#Q1\n');
  expect(() => prepare(files)).toThrow(/keys/);
  writeFileSync(files.preferences + '.keys', 'c#Q2\n');
  const events: string[] = [];
  const output = join(dir, 'results');
  const run = async (system: string, input: string) => {
    events.push('called');
    expect(system).toContain('  guidance  ');
    expect(system.startsWith('Instructions, 40%')).toBe(true);
    expect(input).not.toMatch(/secret|private/);
    expect(input).toContain('Q3');
    const instead = system.includes('add instead') ? 'b, guidance' : undefined;
    return { result: JSON.stringify([{ id: 'Q3', ...verdict, instead }]), cost: 0.02 };
  };
  await measure({ ...files, out: output, dryRun: true }, run, (s) => events.push(s));
  expect(events[0]).toMatch(/1 题.*USD/);
  expect(events).not.toContain('called');
  expect(existsSync(output)).toBe(false);
  await expect(measure({ ...files, out: output, rate: 40.5 }, run)).rejects.toThrow('--rate');
  await measure({ ...files, out: output, compareInstead: true, rate: 40 }, run, (s) => events.push(s));
  expect(events.filter((e) => e === 'called')).toHaveLength(2);
  expect(readFileSync(join(output, 'result.md'), 'utf8')).toContain('1/1');
  expect(events.join('')).not.toContain('secret');
  expect(readFileSync(join(output, 'result.md'), 'utf8')).toContain('| 加 instead | 1 | 1 |');
});

it('keeps the comparison instruction with the preferences and leaves an empty prompt arm unchanged', () => {
  const prompt = DEPUTY_PROMPT;
  const render = (pref: string, instead: boolean) => deputyEvaluation(prompt, pref, sample(1), instead, 77);
  expect(render('', true)).toEqual(render('', false));
  const plain = render('sample rule', false);
  expect(plain.input).toContain('  - a: \n  - b: \n');
  expect(
    plain.system.startsWith(deputySystemPrompt(77, 'sample rule').split('\n\nAnswer with answer_questions')[0]!),
  ).toBe(true);
  const changed = render('sample rule', true);
  expect(changed.input).toEqual(plain.input);
  expect(changed.system).toMatch(/<\/preferences>[^]*add instead[^]*Plans and designs/);
});

it('rejects malformed answers and ignores instead for every level', () => {
  expect(() => parseVerdict(JSON.stringify([{ ...verdict, id: 'Q2' }]), 'Q1')).toThrow();
  expect(() => parseVerdict(JSON.stringify([{ ...verdict, id: 'Q1', sure: 101 }]), 'Q1')).toThrow();
  fc.assert(
    fc.property(
      fc.string(),
      fc.integer({ min: 0, max: 100 }),
      fc.constantFrom('easy' as const, 'dev' as const, 'live' as const, 'yours' as const),
      (instead, sure, touches) => {
        const q = sample(1);
        const v = { ...verdict, sure, touches };
        const changed = { ...v, instead };
        expect(score([{ sample: q, verdict: changed }])).toEqual(score([{ sample: q, verdict: v }]));
      },
    ),
  );
});
