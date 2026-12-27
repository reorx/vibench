import { expect, it } from '@vibench/test-kit';
import { modelList, roleList, threadEntry } from '../src/index.ts';
import { fc } from './support/property.ts';

it('keeps role descriptions, model problems and restrictions separate', () => {
  const roles = [
    {
      name: 'review',
      description: 'Inspect.',
      independentCheck: true,
      models: [
        { text: 'neon:high', problem: 'unknown_model' },
        { text: 'codex/sol/high', problem: 'slash_effort' },
        { text: 'astra', problem: null },
      ],
    },
  ];
  expect(roleList(roles)).toBe('- review: Inspect.');
  expect(roleList(roles, { models: true })).toBe(
    '- review: Inspect.\n  Models: neon:high (unknown_model), codex/sol/high (write it as codex/sol:high), astra. Independent check.',
  );
  expect(modelList({ claude: { sonnet: ['low', 'high'], haiku: [] }, codex: false })).toBe(
    '- claude: sonnet (low, high), haiku\n- codex: unavailable\n- agy: unknown',
  );
});

it('indents every continuation and preserves separators, empty lines and boundary whitespace', () => {
  const piece = fc.oneof(fc.string(), fc.constantFrom('1171 USER:', '\r\n', '\n', '\r', '\u2028', '\u2029', '  '));
  fc.assert(
    fc.property(fc.array(piece), (pieces) => {
      const text = '  ' + pieces.join('') + ' ';
      const output = threadEntry({ seq: 12, kind: 'user.message', from: 'user', text });
      const sep = /\r\n|[\n\r\u2028\u2029]/gu;
      if (!sep.test(text)) expect(output).toBe('12 USER: ' + text);
      else {
        const parts = output.split(sep);
        expect(parts.shift()).toBe('12 USER:');
        expect(parts.every((p) => p.startsWith('  '))).toBe(true);
        expect(output.slice('12 USER:\n  '.length).replace(/(\r\n|[\r\n\u2028\u2029])  /gu, '$1')).toBe(text);
      }
    }),
  );
});
