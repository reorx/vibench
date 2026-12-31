import test from 'node:test';
import assert from 'node:assert/strict';
import form from '../../survey/form.json' with { type: 'json' };
import fixture from './access-sync.json' with { type: 'json' };
import { configuredTemplate } from '../worker/mail.ts';
import { TypeID } from 'typeid-js';
import { issue, unseal } from '../worker/access.ts';
import { setup } from './support.ts';

const template = configuredTemplate(form.mail);
test('the personal code is plain text, with expiry, both ways to join and a contact', () => {
  assert.equal(template?.version, 2);
  const { subject, text } = template.render({
    code: fixture.code,
    expiresAt: fixture.claim.response.grants[0].expiresAt,
  });
  assert.equal(subject, '你的 Vibench 中转准入码');
  for (const word of [
    '绑定',
    '邮箱',
    '本人',
    '一台 Mac',
    '请勿转发',
    '先用',
    '设置向导',
    '加入中转',
    '~/.vibench/bin/vibench relay join',
    'UTC',
    form.copy.contact.text,
    '忽略',
  ])
    assert.ok(text.includes(word), word);
  assert.doesNotMatch(text, /https?:|{{|}}/);
});

test('seed 417: 128 random bits survive sealing and the standalone mail line', async (t) => {
  assert.ok(template);
  const { env } = setup();
  Object.assign(env, { ACCESS_CODE_FORMAT: 'typeid' });
  const random = crypto.getRandomValues.bind(crypto);
  const bytes = new Uint8Array(16);
  t.mock.method(crypto, 'getRandomValues', (out: Uint8Array) => {
    if (out.length !== 16) return random(out);
    out.set(bytes);
    return out;
  });
  let seed = 417;
  const next = () => (seed = (seed * 16807) % 2147483647);
  for (let i = 0; i < 100; i++) {
    bytes.set(Array.from(bytes, () => (i < 2 ? i * 255 : next() % 256)));
    const { sealed } = await issue(env, 'grant');
    const issued = await unseal(env, 'grant', sealed);
    assert.ok(/^vb_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/.test(issued));
    assert.deepEqual(TypeID.fromString(issued).toUUIDBytes(), bytes);
    const legacy = 'ri_' + Buffer.from(Array.from({ length: 32 }, () => next() % 256)).toString('base64url');
    for (const code of [issued, legacy, 'ri_' + '-'.repeat(43)]) {
      const expiresAt = new Date(fixture.timestamp + next()).toISOString();
      const input = { code, expiresAt, answers: { message: 'private answer' } };
      const text: string = template.render(input).text;
      assert.ok(text.split('\n').includes(code));
      assert.equal(text.replace(code, '{{code}}').replace(expiresAt, '{{expiresAt}}'), form.mail.text);
      assert.equal(text.split(code).length, 2);
      assert.doesNotMatch(text, /private answer/);
    }
  }
});

test('only the access code template remains', () => assert.ok(!('notices' in form)));
