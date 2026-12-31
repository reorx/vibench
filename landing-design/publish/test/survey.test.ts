import test from 'node:test';
import assert from 'node:assert/strict';
import form from '../../survey/form.json' with { type: 'json' };
import { validate } from '../worker/validate.ts';

const sample = {
  version: form.version,
  ...(form.version >= 2 ? { consent: true } : {}),
  email: ' name@example.org ',
  website: '',
  elapsed_ms: 3000,
  answers: {
    tools: [],
    orchestration: [],
    personal_agents: ['none'],
    personal_agent_intent: 'yes',
    os: 'linux',
    machines: { mac: '0', windows: '0', linux: '1' },
    permission: 'all',
    sandbox: 'none',
  },
};
test('v8 requires fresh consent and distinct option IDs', () => {
  assert.equal(form.version, 8);
  assert.deepEqual(validate({ ...sample, version: 7 }), ['form']);
  assert.deepEqual(validate({ ...sample, version: 6 }), ['form']);
  assert.deepEqual(validate({ ...sample, version: 5 }), ['form']);
  assert.deepEqual(validate({ ...sample, version: 3 }), ['form']);
  assert.deepEqual(validate({ ...sample, version: 2 }), ['form']);
  assert.deepEqual(validate({ ...sample, consent: false }), ['form']);
  const answers = {
    ...sample.answers,
    tools: ['pi', 'grok-build', 'dsh', 'ampcode'],
    orchestration: ['t3-code', 'herdr', 'alma'],
  };
  assert.deepEqual(validate({ ...sample, answers }), []);
  const machines = { 'mac-arm': '1', 'mac-intel': '0', windows: '0', linux: '0' };
  assert.deepEqual(validate({ ...sample, answers: { ...answers, machines } }), ['machines']);
});
test('multi-select wire format, exclusivity and conditional details', () => {
  const check = (change: Record<string, unknown>) => validate({ ...sample, answers: { ...sample.answers, ...change } });
  assert.deepEqual(Object.keys(form.questions.personal_agents.options), [
    'openai-dots',
    'claude-duet',
    'grok-bot',
    'gemini-agent',
    'hermes-agent',
    'openclaw',
    'other',
    'none',
  ]);
  for (const id of ['tools', 'orchestration', 'personal_agents']) {
    const required = id === 'personal_agents';
    assert.deepEqual(check({ [id]: [] }), required ? [id] : []);
    assert.deepEqual(check({ [id]: ['none'] }), required ? [] : [id]);
    for (const value of [undefined, null, 'other', ['unknown'], ['other', 'other'], ['none', 'other']])
      assert.deepEqual(check({ [id]: value }), [id]);
    const detail = id + '_other';
    assert.deepEqual(check({ [detail]: 'hidden' }), ['answers']);
    for (const length of [0, 100, 101])
      assert.deepEqual(check({ [id]: ['other'], [detail]: '文'.repeat(length) }), length > 100 ? [id] : []);
  }
  assert.deepEqual(check({ personal_agent_intent: undefined }), ['personal_agent_intent']);
  for (const personal_agent_intent of ['yes', 'unsure', 'no']) assert.deepEqual(check({ personal_agent_intent }), []);
});
test('no Mac, optional other and message, exclusive none and bounded text', () => {
  assert.deepEqual(validate(sample), []);
  for (const answers of [
    { tools: ['none', 'other'] },
    { tools: ['other', 'other'] },
    { tools_other: 'hidden' },
    { orchestration_other: '文'.repeat(101) },
    { message: '文'.repeat(1001) },
    { machines: { ...sample.answers.machines, linux: '0' } },
    { extra: true },
  ])
    assert.ok(validate({ ...sample, answers: { ...sample.answers, ...answers } }).length);
  for (const email of ['a@', 'a @b.com', 'a@b..com', 'x\ny@example.org'])
    assert.deepEqual(validate({ ...sample, email }), ['email']);
});
test('seed 417: every permitted combination passes, corrupting one answer identifies it', () => {
  let seed = 417;
  const pick = (keys: string[]) => keys[(seed = (seed * 16807) % 2147483647) % keys.length];
  for (let i = 0; i < 200; i++) {
    const answers: Record<string, unknown> = {};
    for (const [key, q] of Object.entries(form.questions)) {
      const keys = Object.keys(q.options);
      const value = pick(keys);
      answers[key] =
        q.type === 'multi'
          ? value === 'none' || (q.required && pick(['single', 'many']) === 'single')
            ? [value]
            : keys.filter((k) => k !== 'none' && ((q.required && k === value) || pick(['0', '1', '2']) === '0'))
          : q.type === 'counts'
            ? Object.fromEntries(keys.map((k, j) => [k, pick(j ? form.counts : form.counts.slice(1))]))
            : value;
    }
    assert.deepEqual(validate({ ...sample, answers }), []);
    const key = pick(Object.keys(answers));
    assert.deepEqual(validate({ ...sample, answers: { ...answers, [key]: 'constructor' } }), [key]);
  }
});
