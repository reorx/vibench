import { describe, expect, it } from '@vibench/test-kit';
import { modelText } from '@vibench/prompts';
import type { AgentCatalog } from '../src/host.ts';
import { newestPi, resolvePi } from '../src/preference/pi-names.ts';
import { resolveModel } from '../src/preference/resolve.ts';
import { fc } from './support/property.ts';

// What a name after pi/ means, for any directory of models (kb/plans/2026-12-25-pi-support/coordinator.md「Pi 的名字」).
// The names of the overall plan's table are in preference/pi.test.ts.

const EFFORTS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const PROVIDERS = ['anthropic', 'openai', 'openrouter', 'amazon-bedrock'];

/** One piece of an ID: words, versions and a date as Pi's own list has them, effort words among them. */
const piece = fc
  .array(
    fc.constantFrom(
      'claude',
      'opus',
      'gpt',
      'sol',
      'mini',
      'llama',
      'high',
      'latest',
      '4o',
      '5',
      '5.6',
      '6',
      '20251101',
    ),
    { minLength: 1, maxLength: 4 },
  )
  .map((segments) => segments.join('-'));
const id = fc
  .tuple(
    fc.constantFrom(...PROVIDERS),
    fc.array(piece, { minLength: 1, maxLength: 2 }),
    fc.constantFrom('', '', '', ':free', ':batch', ':0', ':high'),
  )
  .map(([provider, pieces, suffix]) => [provider, ...pieces].join('/') + suffix);
const directory = fc
  .uniqueArray(id, { minLength: 1, maxLength: 12 })
  .chain((ids) =>
    fc
      .tuple(...ids.map(() => fc.subarray(EFFORTS)))
      .map((lists): Record<string, string[]> => Object.fromEntries(ids.map((each, i) => [each, lists[i]!]))),
  );
const listed = directory.chain((models) => fc.tuple(fc.constant(models), fc.constantFrom(...Object.keys(models))));
const anyCase = (text: string, upper: boolean) => (upper ? text.toUpperCase() : text);

describe('a name after pi/', () => {
  it('is the model itself when it is written in full, a colon of its own included', () => {
    fc.assert(
      fc.property(listed, fc.constantFrom(null, ...EFFORTS), fc.boolean(), ([models, model], effort, upper) => {
        // The whole comes first: with a model of that very name it is no effort.
        fc.pre(effort === null || !Object.hasOwn(models, `${model}:${effort}`));
        const text = anyCase(effort ? `${model}:${effort}` : model, upper);
        const read = resolvePi(text, models);
        const has = effort === null || models[model]!.includes(effort);
        expect(read).toEqual({
          problem: has ? null : 'unsupported_effort',
          words: anyCase(model, upper),
          model,
          effort: has ? effort : null,
          fits: [],
        });
      }),
      { numRuns: 2000 },
    );
  });

  it('comes back as the same choice from its text', () => {
    fc.assert(
      fc.property(listed, fc.constantFrom(null, ...EFFORTS), ([models, model], effort) => {
        fc.pre(effort === null || (models[model]!.includes(effort) && !Object.hasOwn(models, `${model}:${effort}`)));
        const choice = { agent: 'pi', model, effort };
        expect(resolveModel(modelText(choice), { pi: models })).toMatchObject({ choice, problem: null });
      }),
    );
  });

  it('is told where the effort goes when it stands after a slash, whatever is before it', () => {
    const before = fc.oneof(
      directory.chain((models) => fc.constantFrom(...Object.keys(models))),
      fc.constantFrom('opus', 'openai/sol', 'missing', 'gpt-5.6'),
    );
    fc.assert(
      fc.property(directory, before, fc.constantFrom(...EFFORTS), fc.boolean(), (models, name, effort, upper) => {
        const text = `${name}/${effort}`;
        fc.pre(!Object.hasOwn(models, text));
        expect(resolvePi(anyCase(text, upper), models)).toMatchObject({ problem: 'slash_effort', model: null });
      }),
      { numRuns: 1000 },
    );
  });

  it('never leaves the provider that is written, logged in or not', () => {
    const words = fc.oneof(
      piece,
      fc.tuple(piece, piece).map((pieces) => pieces.join('/')),
    );
    const effort = fc.constantFrom('', ':high', ':free', ':free:high');
    fc.assert(
      fc.property(listed, fc.option(fc.constantFrom(...PROVIDERS)), words, effort, ([all, model], out, name, end) => {
        // As when one of them is logged out: what it had is not looked for with the others.
        const models = Object.fromEntries(Object.entries(all).filter(([each]) => !each.startsWith(out + '/')));
        const texts = [model.replace(/:.*/, ''), model.slice(0, model.indexOf('/') + 1) + name, name];
        for (const text of texts.filter((each) => each.includes('/'))) {
          const read = resolvePi(text + end, models);
          const written = text.slice(0, text.indexOf('/') + 1);
          for (const each of [read.model, ...read.fits]) if (each) expect(each.startsWith(written)).toBe(true);
          expect(read.problem).not.toBe('ambiguous_provider');
        }
      }),
      { numRuns: 2000 },
    );
  });

  it('is that model when only the provider is left out, or fits several, in the models of one provider', () => {
    const one = listed.map(([models, model]) => {
      const provider = model.slice(0, model.indexOf('/') + 1);
      const own = Object.entries(models).filter(([each]) => each.startsWith(provider));
      return [Object.fromEntries(own), model, model.slice(provider.length)] as const;
    });
    fc.assert(
      fc.property(one, fc.boolean(), ([models, model, name], upper) => {
        // openrouter/anthropic/opus: without openrouter it is Anthropic's own.
        fc.pre(!name.includes('/'));
        const read = resolvePi(anyCase(name, upper), models);
        if (read.problem === null) expect(read.model).toBe(model);
        else expect(read.problem).toBe('ambiguous_model');
      }),
      { numRuns: 2000 },
    );
  });

  it('keeps its model or becomes ambiguous when one more provider is logged in', () => {
    /** The end of a name in the list, with its versions or without, and the same words as the new provider has them. */
    const words = (name: string, versions: boolean) =>
      name
        .split(/[/:]/)[1]!
        .split('-')
        .filter((segment) => versions || !/^[\d.]+$/.test(segment))
        .join('-');
    let kept = 0;
    let ambiguous = 0;
    fc.assert(
      fc.property(listed, directory, fc.boolean(), fc.boolean(), ([mine, model], more, versions, sold) => {
        const text = words(model, versions);
        fc.pre(!!text && !Object.keys(mine).some((each) => each.startsWith('vercel/')));
        const theirs = Object.fromEntries(
          Object.entries(more).map(([each, efforts]) => [each.replace(/^[^/]+/, 'vercel'), efforts]),
        );
        if (sold) theirs[`vercel/~openai/${text}-latest`] = [];
        const before = resolvePi(text, mine);
        fc.pre(before.problem === null);
        const after = resolvePi(text, { ...mine, ...theirs });
        if (after.problem === null) kept++;
        else ambiguous++;
        if (after.problem === null) expect(after.model).toBe(before.model);
        else expect(after.problem).toBe('ambiguous_provider');
      }),
      { numRuns: 2000 },
    );
    expect(Math.min(kept, ambiguous)).toBeGreaterThan(100);
  });

  it('gives a model of the list or says why not, with the ones it could be', () => {
    fc.assert(
      fc.property(directory, fc.oneof(piece, id, fc.string()), (models, text) => {
        const { problem, model, effort, fits } = resolvePi(text, models);
        if (model !== null) expect(models[model]).toBeDefined();
        if (problem === null) expect(effort === null || models[model!]!.includes(effort)).toBe(true);
        expect(problem === null || problem === 'unsupported_effort').toBe(model !== null);
        // Each of them, written in full, is one of them.
        expect(fits.length > 1).toBe(problem === 'ambiguous_model' || problem === 'ambiguous_provider');
        for (const each of fits) expect(resolvePi(each, models).model).toBe(each);
        if (problem === 'ambiguous_provider')
          expect(new Set(fits.map((each) => each.split('/')[0])).size).toBeGreaterThan(1);
      }),
      { numRuns: 2000 },
    );
  });
});

describe('a name without pi/', () => {
  it('is the same with Pi’s models and without them', () => {
    const others: fc.Arbitrary<AgentCatalog> = fc.record({
      claude: fc.constantFrom(undefined, false as const, { 'claude-opus-5-6': ['high'], 'claude-opus-5': [] }),
      codex: fc.constantFrom(undefined, false as const, { 'gpt-6-sol': ['high', 'max'], 'gpt-5.6-mini': [] }),
      agy: fc.constantFrom(undefined, false as const, { 'gemini-4-opus': ['high'] }),
    });
    const text = fc
      .oneof(
        fc.tuple(fc.oneof(piece, id), fc.constantFrom('', ':high', '/high', ':off')).map((parts) => parts.join('')),
        fc.constantFrom('pi', 'pi:high', 'pi-opus', 'claude/pi/opus', ' pi/opus', 'opus:high', 'codex/sol:max'),
        fc.string(),
      )
      .filter((words) => !/^pi\//i.test(words));
    fc.assert(
      fc.property(
        text,
        others,
        fc.oneof(directory, fc.constant(false as const)),
        fc.boolean(),
        (words, catalog, pi, router) => {
          expect(resolveModel(words, { ...catalog, pi }, router)).toEqual(resolveModel(words, catalog, router));
        },
      ),
      { numRuns: 2000 },
    );
  });
});

describe('the newest of every name', () => {
  it('names each family once, by a model that is not older than another of it', () => {
    fc.assert(
      fc.property(directory, fc.integer({ min: 1, max: 12 }), (models, limit) => {
        const all = newestPi(models, Infinity);
        expect(all.more).toBe(0);
        expect(Object.keys(models)).toEqual(expect.arrayContaining(Object.keys(all.models)));
        const shown = newestPi(models, limit);
        expect(Object.entries(shown.models)).toEqual(Object.entries(all.models).slice(0, limit));
        expect(shown.more).toBe(Math.max(0, Object.keys(all.models).length - limit));
        // Taken alone they are as many: none of them is a version of another.
        expect(Object.keys(newestPi(all.models, Infinity).models)).toEqual(Object.keys(all.models));
      }),
    );
  });
});
