import { describe, expect, it } from '@vibench/test-kit';
import { BUILTIN_PREFERENCE_YAML, toColon, toSlash } from '@vibench/prompts';
import { CORE_SCHEMA, load } from 'js-yaml';
import { rewriteModels, spacedModels } from '../../src/preference/rewrite-models.ts';
import { fc } from '../support/property.ts';

// The rules of rewriting a coordinator.yaml a person wrote by hand (kb/plans/2026-12-25-pi-support/notation.md
//「怎么换」): the signs before the efforts of the models change, and not one byte besides.

const NAMES = ['opus', 'claude/opus', 'Codex/Sol', 'opus-5-5', 'agy/gemini-neon', 'opus[1m]'];
const ENTRIES = [
  'opus/high',
  'opus',
  'Codex/Sol/Medium',
  'opus/hgih',
  'pi/opus',
  'claude/us.opus-v1:0',
  'a/b/c',
  'sol/max',
];
const entry = fc.oneof(
  fc.constantFrom(...ENTRIES),
  fc.tuple(fc.constantFrom(...NAMES), fc.constantFrom('/low', '/HIGH', '/xhigh', '')).map((words) => words.join('')),
);
/** Around it, what must not be taken for it: the same words in a comment, a description, a guideline. */
const remark = fc.constantFrom('', '', ' # opus/high', ' # or sol/max: cheaper', '   ');

const scalar = fc
  .tuple(entry, fc.constantFrom('plain', 'single', 'double', 'folded'))
  .map(([text, how]) => ({ text, how }));
type Scalar = { text: string; how: string };
const inline = ({ text, how }: Scalar) => {
  // [1m] ends a flow list unless it is quoted.
  if (how === 'single') return `'${text}'`;
  return how === 'double' || /[[\]]/.test(text) ? `"${text}"` : text;
};
const block = ({ text, how }: Scalar, indent: string) =>
  how === 'folded' ? `>-\n${indent}    ${text}` : how === 'plain' ? text : inline({ text, how });

/** `models:` and what follows it, at `indent`. */
const models = (indent: string) =>
  fc.oneof(
    fc
      .array(fc.tuple(scalar, remark, fc.boolean()), { minLength: 1, maxLength: 4 })
      .map((items) =>
        items
          .map(([each, after, commentAbove]) => {
            const above = commentAbove ? `${indent}  # opus/high was here\n` : '';
            // A folded text goes on to the end of its line: a remark would be part of it.
            return `${above}${indent}  - ${block(each, indent)}${each.how === 'folded' ? '' : after}`;
          })
          .join('\n'),
      )
      .map((list) => `${indent}models:\n${list}\n`),
    fc
      .tuple(fc.array(scalar, { maxLength: 4 }), remark, fc.constantFrom(', ', ' ,', ',\n' + indent + '    '))
      .map(([items, after, comma]) => `${indent}models: [${items.map(inline).join(comma)}]${after}\n`),
  );

const shared = fc.record({ list: fc.array(scalar, { minLength: 1, maxLength: 3 }), one: scalar });
const file = fc
  .record({
    coordinator: fc.constantFrom('coordinator', 'router'),
    lead: models('  '),
    worker: models('  '),
    deputy: fc.option(models('  ')),
    roles: fc.array(models('    '), { maxLength: 3 }),
    shared: fc.option(shared),
    guidelines: fc.constantFrom('', 'guidelines: |\n  Use opus/high first, not sol/max.\n', 'guidelines: opus/high\n'),
    crlf: fc.boolean(),
    bom: fc.boolean(),
    end: fc.boolean(),
  })
  .map((f) => {
    const roles = f.roles.map((each, i) => `  - name: r${i}\n    description: Uses opus/high.\n${each}`);
    // The same list, and the same entry, in two places.
    if (f.shared) {
      const { list, one } = f.shared;
      roles.push(
        `  - name: a\n    description: x\n    models: &list [${list.map(inline).join(', ')}, &one ${inline(one)}]\n`,
      );
      roles.push(
        '  - { name: b, description: x, models: *list }\n',
        '  - { name: c, description: x, models: [*one] }\n',
      );
    }
    const text =
      `# opus/high everywhere\n${f.coordinator}:\n${f.lead}worker:\n${f.worker}` +
      (f.deputy ? `deputy:\n${f.deputy}` : '') +
      f.guidelines +
      (roles.length ? `roles:\n${roles.join('')}` : '');
    const ended = f.end ? text : text.replace(/\n$/, '');
    return (f.bom ? '\uFEFF' : '') + (f.crlf ? ended.replaceAll('\n', '\r\n') : ended);
  });

type Lists = { models?: string[] | null };
const listsOf = (text: string) => {
  const root = load(text, { schema: CORE_SCHEMA }) as Record<string, Lists> & { roles?: Lists[] };
  return [root.coordinator, root.router, root.worker, root.deputy, ...(root.roles ?? [])].map(
    (each) => each?.models ?? [],
  );
};
/** The data without the models: nothing of it may change. */
const restOf = (text: string) =>
  JSON.stringify(load(text, { schema: CORE_SCHEMA }), (key, value) => (key === 'models' ? null : value));

describe('a coordinator.yaml rewritten', () => {
  it('has every effort after a colon, and differs in those signs only', () => {
    fc.assert(
      fc.property(file, (text) => {
        const done = rewriteModels(text, toColon);
        const next = done?.text ?? text;
        expect(listsOf(next)).toEqual(listsOf(text).map((list) => list.map(toColon)));
        expect(restOf(next)).toBe(restOf(text));
        expect(next.length).toBe(text.length);
        const places = [...text].flatMap((char, i) => (char === next[i] ? [] : [char + next[i]]));
        expect(places.length).toBe(done?.changed ?? 0);
        expect(places.every((pair) => pair === '/:')).toBe(true);
      }),
      { numRuns: 1000 },
    );
  });

  it('comes back byte for byte, and a second time changes nothing', () => {
    fc.assert(
      fc.property(file, (text) => {
        const next = rewriteModels(text, toColon)?.text ?? text;
        expect(rewriteModels(next, toColon)).toBeNull();
        expect(rewriteModels(next, toSlash)?.text ?? next).toBe(text);
        expect(rewriteModels(text, toSlash)).toBeNull();
      }),
      { numRuns: 1000 },
    );
  });
});

describe('a coordinator.yaml by example', () => {
  it('turns the built-in configuration into slashes and back', () => {
    const before = rewriteModels(BUILTIN_PREFERENCE_YAML, toSlash)!;
    expect(before.text).toContain('models: [sonnet, sol/medium, gemini-neon/medium, gemini-hydrogen/high]');
    expect(rewriteModels(before.text, toColon)).toEqual({ text: BUILTIN_PREFERENCE_YAML, changed: before.changed });
  });

  it.each([
    ['nothing in it', '# nothing\n'],
    ['nothing at all', ''],
    ['no models', 'guidelines: opus/high\n'],
    ['only what is right already', 'worker: { models: [opus:high, sonnet] }\n'],
    ['models that are not a list', 'worker: { models: opus/high }\n'],
    ['a list that is no file of ours', '- opus/high\n'],
  ])('has nothing to change: %s', (_, text) => {
    expect(rewriteModels(text, toColon)).toBeNull();
  });

  it.each([
    ['it does not read', 'worker: { models: [opus/high }\n'],
    ['it goes round in a circle', 'worker: &a { models: [opus/high], again: *a }\n'],
    ['the slash is written as an escape', 'worker: { models: ["opus\\/high", sol/max] }\n'],
    ['the entry stands where nobody looks', 'x: &x opus/high\nworker: { models: [*x] }\n'],
  ])('throws when %s', (_, text) => {
    expect(() => rewriteModels(text, toColon)).toThrow();
  });

  it('leaves `opus: high`, which an older version cannot read at all, and names it', () => {
    const text = 'worker:\n  models:\n    - opus: high\n    - sol:max\n    - pi/opus: xhigh\n';
    expect(rewriteModels(text, toSlash)).toEqual({ text: text.replace('sol:max', 'sol/max'), changed: 1 });
    expect(spacedModels(text)).toEqual(['opus: high', 'pi/opus: xhigh']);
    expect(spacedModels('worker: { models: [opus:high] }\n')).toEqual([]);
  });
});
