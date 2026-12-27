import { resolveModel } from '@vibench/coordinator';
import { describe, expect, it } from '@vibench/test-kit';
import { latestModel } from '../src/domain/latest-model.ts';
import { fc } from './support/property.ts';

// A name without a version is the newest model of that name the device has, by the Coordinator's own rule; a name with
// one is that model or nothing (kb/plans/2026-12-23-issue-default-model「方案」). For any list of models.

const model = fc
  .tuple(
    fc.constantFrom('opus', 'sonnet', 'haiku', 'opus-mini'),
    fc.constantFrom('', '-4', '-5', '-5-5', '-5-6', '-5-10', '-6', '-5-20261001'),
    fc.constantFrom('', '', '', '[1m]'),
  )
  .map(([family, version, suffix]) => `claude-${family}${version}${suffix}`);
const lists = fc.uniqueArray(model, { maxLength: 8 }).map((ids) => ids.map((id) => ({ id, efforts: ['low', 'high'] })));
const plain = fc.constantFrom('opus', 'sonnet', 'haiku', 'claude-opus', 'Opus', 'opus[1m]', 'claude', 'missing', '');
const versioned = fc.oneof(
  model.filter((id) => /\d/.test(id.replace(/\[.*$/, ''))),
  fc.constantFrom('opus-5', 'claude-opus-5', 'sonnet-5-5', 'gpt-6.1-sol', 'o3', 'opus5'),
);

describe('latestModel', () => {
  it('a name without a version: what the Coordinator takes for it, always a model of the list', () => {
    fc.assert(
      fc.property(plain, lists, (name, models) => {
        const found = latestModel('claude', name, models);
        const catalog = { claude: Object.fromEntries(models.map(({ id, efforts }) => [id, efforts])) };
        expect(found?.id).toBe(resolveModel(`claude/${name}`, catalog).choice?.model);
        if (found) expect(models).toContain(found);
      }),
    );
  });

  it('a name with a version is never taken for another model', () => {
    fc.assert(
      fc.property(versioned, lists, (name, models) => {
        expect(latestModel('claude', name, models)).toBeUndefined();
      }),
    );
  });

  it('the numbers of a version are compared as numbers; an effort in the name is no name', () => {
    const models = ['claude-opus-5-9', 'claude-opus-5-10', 'claude-sonnet-6'].map((id) => ({ id, efforts: ['high'] }));
    expect(latestModel('claude', 'opus', models)?.id).toBe('claude-opus-5-10');
    expect(latestModel('claude', 'opus:high', models)).toBeUndefined();
    expect(latestModel('claude', 'opus/high', models)).toBeUndefined();
    expect(latestModel('codex', 'opus', models)?.id).toBe('claude-opus-5-10');
  });
});
