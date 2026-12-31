import {
  btwFirstInput,
  btwForRouter,
  composePointedMessage,
  composeDeckStart,
  deckIssue,
  coordinatorComments,
  guidelinesChangedText,
  ownGuidelinesPrompt,
  ownGuidelinesResult,
  questionAnswersText,
  withQuotes,
  workerFirst,
  workerMessage,
  workerPeerMessage,
  workerNotificationText,
  workerSwitchInput,
  workerTurnText,
} from '../src/index.ts';
import { describe, expect, it } from '@vibench/test-kit';
import { fc } from './support/property.ts';
import { attachmentName, attachmentPlaceholder } from '@vibench/connection/attachments';
import { type Delivered, UNREFERENCED_ATTACHMENTS, composePrompt } from '../src/blocks/attachments.ts';
import type { TemplateFacts } from '../src/blocks/facts.ts';
import { composeRevision, quoteBlock } from '../src/blocks/plan-review.ts';
import { type InitialInput, composeLaunch, composeSessionNote, renderIssueTree } from '../src/index.ts';
import { renderPrompt, renderSegments } from '../src/render.ts';
import { batchEntryText, composeDoneCalls, composeRouterBatch } from '../src/coordinator/batch.ts';
import { briefBlock, briefTag, composeBrief, routerBriefHead, workerBriefHead } from '../src/coordinator/brief.ts';

// Property tests of the rule "what the user wrote is sent as written" (kb/docs/agent-messages.md):
// generated text, with the whitespace, braces, `$` patterns and placeholders that a rewrite or a
// second rendering pass would damage, has to come out of each entry unchanged. The examples and the
// exact wording are in the other tests of this package and the server's snapshots.

/** Text a second pass, a string-pattern replace or a trim would change. */
const hostile = fc.constantFrom(
  '{{issueDescription}}',
  '{{a}}',
  '{{ b }}',
  '$&',
  '$1',
  '$`',
  "$'",
  '$$',
  '![[shot.png]]',
  '![[',
  ']]',
  '  ',
  '\n',
  '\t',
  '> ',
);
const userText = fc.oneof(
  fc.string({ unit: 'binary', maxLength: 80 }),
  fc
    .array(fc.oneof(hostile, fc.string({ unit: 'binary', maxLength: 8 })), { maxLength: 12 })
    .map((parts) => parts.join('')),
);

it('keeps questions, quoted messages and the side answer verbatim', () => {
  fc.assert(
    fc.property(userText, userText, (text, answer) => {
      expect(btwFirstInput({ text, quote: answer })).toContain(text);
      expect(btwForRouter({ questions: [text], answer })).toContain(text);
      expect(btwForRouter({ questions: [text], answer })).toContain(answer);
    }),
  );
});

it('preserves the body and every annotation exactly once, leaving unpointed words untouched', () => {
  const id = fc.integer({ min: 1, max: 9999 });
  const ref = fc.oneof(
    fc.record({ to: id.map((n) => 'E:' + n), from: fc.constant('notes'), excerpt: userText }),
    fc.record({ to: id.map((n) => 'A' + n + '-1'), quote: userText.map((s) => '选' + s), text: userText }),
    fc.record({
      to: id.map((n) => 'A' + n + '-1'),
      item: id.map((n) => 'C' + n),
      title: userText.map((s) => '标题' + s),
      text: userText,
    }),
  );
  fc.assert(
    fc.property(userText, fc.array(ref, { minLength: 1, maxLength: 50 }), (raw, refs) => {
      expect(composePointedMessage(raw)).toBe(raw);
      expect(composePointedMessage(raw, [])).toBe(raw);
      const handled = composePointedMessage(raw, [], [], { flag: 'F1', title: 'x' });
      expect(handled.startsWith(raw)).toBe(true);
      expect(handled.slice(raw.length)).toMatch(/^(\n\n)?\[System: the user reports F1 “x” as handled\]$/);
      // Distinguish equal and empty inputs from occurrences in the generated headings or quotations.
      const text = ' \n【正文】' + raw + '，！\n ';
      const tagged = refs.map((r, i) => ('text' in r ? { ...r, text: ' 【批注' + i + '】' + r.text + '\n ' } : r));
      const result = composePointedMessage(text, tagged);
      expect(result.split(text)).toHaveLength(2);
      for (const r of tagged) if ('text' in r) expect(result.split(r.text)).toHaveLength(2);
    }),
  );
});

it('writes every picture of a message once, those of a comment right after its words, numbered as they come', () => {
  const pictures = fc.record({
    raw: userText,
    offset: fc.integer({ min: 0, max: 5 }),
    // Which comment each is in; none: it is the message's own.
    at: fc.array(fc.option(fc.integer({ min: 0, max: 3 }), { nil: null }), { minLength: 1, maxLength: 20 }),
    native: fc.array(fc.boolean(), { minLength: 20, maxLength: 20 }),
    said: fc.array(userText, { minLength: 4, maxLength: 4 }),
  });
  fc.assert(
    fc.property(pictures, ({ raw, offset, at, native, said }) => {
      const attachments = at.map((_, n) => ({
        itemId: `cfl_${n}`,
        name: `${n}.png`,
        mime: 'image/png',
        size: 1,
        path: `/d/${n}!`,
        native: native[n]!,
      }));
      const on = said.map((_, k) => attachments.filter((_, n) => at[n] === k));
      const { text, images, shown } = composePrompt({
        description: raw,
        attachments,
        imageOffset: offset,
        shown: on.flat(),
      });
      const words = said.map((each, k) => (on[k]!.length ? each : `有字${each}`));
      // Every other one is on a spot, and its first picture the one taken of it. What the file says of itself is
      // whatever the file says.
      const refs = words.map((text, k) => {
        const its = on[k]!.map(({ itemId }) => shown!.get(itemId)!);
        const to = `A${k + 1}-1`;
        if (k % 2 === 0) return { to, text, pictures: its };
        const [shot = null, ...pictures] = its;
        const element = { words: said[0]!, selector: said[2]! };
        return { to, text: text || '有字', pictures, spot: { element, rect: { x: 0, y: 0, w: 1, h: 1 }, shot } };
      });
      const head = (ref: (typeof refs)[number]) => {
        if (!('spot' in ref)) return `[System: comment on ${ref.to} as a whole]`;
        const [words, selector] = [said[0]!, said[2]!].map((each) => each.replace(/\s+/gu, ' ').trim());
        const shot = ref.spot!.shot ? `screenshot ${ref.spot!.shot}` : 'no screenshot';
        return `[System: comment on a spot of ${ref.to}, ${words && `“${words}” `}(${selector}), ${shot}]`;
      };
      const result = composePointedMessage(text, refs);
      expect(result.startsWith(raw)).toBe(true);
      const written = result.slice(raw.length);
      for (const { path } of attachments) expect(written.split(`: ${path}]`)).toHaveLength(2);
      const numbers = [...written.matchAll(/\[Image #(\d+): \/d\/\d+!\]/g)].map((found) => Number(found[1]));
      expect(numbers).toEqual(images.map((_, n) => offset + n + 1));
      // Each comment to the letter: its words, then its own pictures and no other's.
      let from = raw.length;
      for (const ref of refs) {
        const { text, pictures } = ref;
        const block = [head(ref), ...(text ? [text] : []), ...pictures].join('\n');
        const found = result.indexOf(block, from);
        expect(found).toBeGreaterThanOrEqual(from);
        from = found + block.length;
      }
      expect(from).toBe(result.length);
    }),
  );
});

it('keeps the ordered selection separate from arbitrary first words and hand-written lookalikes', () => {
  fc.assert(
    fc.property(
      fc.array(fc.integer({ min: 1, max: 999999 }), { maxLength: 20 }),
      fc.oneof(userText, fc.constantFrom('', '  ', 'Work on #34, #12.\n\n🦊', '\r\n{{a}}$&')),
      (numbers, text) => {
        const result = composeDeckStart(numbers, text);
        const prefix = numbers.length ? 'Work on #' + numbers.join(', #') + '.' : '';
        const separator = prefix && text ? '\n\n' : '';
        expect(result.text).toBe(prefix + separator + text);
        expect(result.prefixEnd).toBe(prefix.length);
        expect(result.userTextStart).toBe(prefix.length + separator.length);
        expect(result.text.slice(result.userTextStart)).toBe(text);
      },
    ),
  );
});

it('adds quoted entries after the text, each as written, and nothing without any', () => {
  const quote = fc.record({ id: fc.constant('E:12'), worker: fc.constantFrom(null, 'guide'), text: userText });
  fc.assert(
    fc.property(userText, fc.array(quote, { maxLength: 4 }), (text, quotes) => {
      let rest = withQuotes(text, quotes);
      if (!quotes.length || text.trim() !== '') {
        expect(rest.startsWith(text)).toBe(true);
        rest = rest.slice(text.length);
      } else rest = '\n\n' + rest;
      for (const { worker, text } of quotes) {
        const said = `\n\n${worker ? 'Worker guide' : 'User'} (E:12): ${text}`;
        expect(rest.startsWith(said)).toBe(true);
        rest = rest.slice(said.length);
      }
      expect(rest).toBe('');
    }),
  );
});

it('keeps the same description, requirements and comments in the full and shortened Issue views', () => {
  fc.assert(
    fc.property(userText, userText, userText, (description, extraRequirements, text) => {
      const issue = {
        number: 1,
        title: 'One',
        state: 'open',
        workspace: 'main',
        worktree: null,
        description,
        extraRequirements,
        dependsOn: [],
        history: [],
      } as const;
      const tree = {
        number: 1,
        full: true,
        type: null,
        attachments: null,
        plan: null,
        artifacts: null,
        verifications: null,
        reviews: null,
      };
      const comments = coordinatorComments([{ at: 'now', author: { type: 'user' }, text }]);
      for (const notice of [undefined, 'Preview']) {
        const body = deckIssue(issue, comments, tree, [], notice);
        expect(body).toContain('Description:\n' + description + '\n');
        if (extraRequirements) expect(body).toContain('Extra acceptance requirements:\n' + extraRequirements + '\n');
        expect(body).toContain((notice ?? 'Comments (oldest first): 1') + '\nnow User\n' + text + '\n');
      }
    }),
  );
});

it('keeps every comment verbatim and in order for both previews and device snapshots', () => {
  fc.assert(
    fc.property(fc.array(userText, { minLength: 1, maxLength: 12 }), (texts) => {
      const lines = coordinatorComments(texts.map((text) => ({ at: 'now', author: { type: 'user' }, text })));
      expect(lines.map((line) => line.slice(line.indexOf('\n') + 1))).toEqual(texts);
    }),
    { seed: 409 },
  );
});

it('preserves the complete free text alongside the Question and selected option', () => {
  fc.assert(
    fc.property(userText, userText, userText, (first, last, note) => {
      expect(
        questionAnswersText(
          [
            { ref: 'Q1', option: 'go', text: first },
            { ref: 'Q2', skipped: true },
            { ref: 'Q3', text: last },
          ],
          note,
        ),
      ).toBe(
        `Q1\nOption: go\n${first}\n\nQ2\n(No answer provided)\n\nQ3\n${last}${note.trim() ? `\n\nGroup note:\n${note}` : ''}`,
      );
      expect(
        questionAnswersText(
          [
            { ref: 'Q1', question: 'Release?', option: 'go', text: first },
            { ref: 'Q2', question: 'When?', skipped: true },
          ],
          note,
        ),
      ).toBe(
        `Q1 · Release?\nOption: go\n${first}\n\nQ2 · When?\n(No answer provided)${note.trim() ? `\n\nGroup note:\n${note}` : ''}`,
      );
    }),
    { seed: 0xd301 },
  );
});

it('renders historical single answers exactly as before', () => {
  for (const [option, text, expected] of [
    ['go', undefined, 'Q2\nOption: go'],
    [undefined, '  two\nlines  ', 'Q2\n  two\nlines  '],
    ['go', '  {{a}}$&  ', 'Q2\nOption: go\n  {{a}}$&  '],
    ['go', '', 'Q2\nOption: go\n'],
  ] as const) {
    expect(questionAnswersText([{ ref: 'Q2', option, text }])).toBe(expected);
  }
});

const facts = (description: string): TemplateFacts => ({
  issue: { id: 'iss_1', number: 7, title: '登录', description, extraRequirements: '返回 401' },
  planVersion: null,
  main: null,
  projectPath: '/p',
  lastVerificationReport: null,
  reworkNumber: 1,
});
const initial = (description: string, input: Partial<InitialInput> = {}) =>
  composeLaunch({
    message: {
      kind: 'initial',
      initialKind: 'default',
      planMode: false,
      facts: facts(description),
      designSkills: false,
      ...input,
    },
  });

describe('renderPrompt 的性质', () => {
  const NAMES = ['a', 'b', 'issueDescription'] as const;
  type Part = { literal: string } | { name: string; written: string };
  // Literals cannot form a variable with what follows: no braces, or a near miss sealed with a letter.
  const literal = fc
    .oneof(
      fc.string({ unit: 'binary', maxLength: 20 }).filter((value) => !/[{}]/.test(value)),
      fc.constantFrom('{{ }}x', '{{1a}}x', '{a}x', '{{a b}}x', '{ {a} }x'),
    )
    .map((value): Part => ({ literal: value }));
  const variable = fc
    .tuple(fc.constantFrom(...NAMES, 'unknown'), fc.constantFrom('', ' ', '  '))
    .map(([name, space]): Part => ({ name, written: `{{${space}${name}${space}}}` }));
  const values = fc.dictionary(fc.constantFrom(...NAMES), fc.option(userText, { nil: null }));

  it('只填一遍：值原样放进去，值里的 {{…}} 和 $ 不再处理；没有值的名字照原样留着；分段拼回去一字不差', () => {
    fc.assert(
      fc.property(fc.array(fc.oneof(literal, variable), { maxLength: 12 }), values, (parts, given) => {
        const template = parts.map((part) => ('literal' in part ? part.literal : part.written)).join('');
        const expected = parts
          .map((part) => {
            if ('literal' in part) return part.literal;
            return Object.hasOwn(given, part.name) ? (given[part.name] ?? '') : part.written;
          })
          .join('');
        expect(renderPrompt(template, given)).toBe(expected);
        const segments = renderSegments(template, given);
        expect(segments.map((segment) => ('text' in segment ? segment.text : segment.value)).join('')).toBe(expected);
        for (const segment of segments)
          if ('variable' in segment) expect(segment.value).toBe(given[segment.variable] ?? '');
      }),
    );
  });
});

describe('首条消息：用户写的原样发出', () => {
  it('手动会话和默认初始会话（没有附件）：一字不差', () => {
    fc.assert(
      fc.property(userText, (written) => {
        expect(composeLaunch({ message: { kind: 'manual', text: written } }).text).toBe(written);
        expect(initial(written).text).toBe(written);
        expect(initial(written, { initialKind: 'planning', planMode: true }).text).toBe(written);
      }),
    );
  });

  it('材料树：标题和文件名除控制字符外原样，每项一行；经会话说明不再渲染 {{…}}', () => {
    const control = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
    fc.assert(
      fc.property(userText, userText, (title, name) => {
        const tree = renderIssueTree({
          number: 7,
          full: true,
          type: 'artifact',
          attachments: null,
          plan: null,
          verifications: null,
          reviews: null,
          artifacts: {
            submissions: [
              { number: 1, title, files: { count: 1, listed: [{ name, artifact: { name, version: 1 } }] } },
            ],
            unsubmitted: { count: 0, listed: [] },
          },
        });
        const lines = tree.split('\n');
        expect(lines).toHaveLength(4);
        if (!control.test(title)) expect(lines[2]).toBe(`    └── #1${title ? ` ${title}` : ''}/ (1 file)`);
        if (!control.test(name)) expect(lines[3]).toBe(`        └── ${name} (v1)`);
        const materials = {
          number: 7,
          full: false,
          type: null,
          attachments: [name],
          plan: [],
          artifacts: null,
          verifications: [],
          reviews: [],
        };
        const note = {
          issue: { id: 'iss_1', number: 7, title: 't' },
          project: { name: 'p' },
          session: { name: 'n', title: null, prompt: '', deviceId: 'd' },
          earlier: [],
          cli: null,
          usage: {},
        };
        expect(composeSessionNote({ ...note, materials, template: '{{issueMaterials}}' })).toBe(
          renderIssueTree(materials),
        );
      }),
    );
  });

  it('关 plan mode 的规划和设计：描述完整出现在提示词里', () => {
    fc.assert(
      fc.property(userText, (written) => {
        expect(initial(written, { initialKind: 'planning', planMode: false }).text).toContain(written);
        expect(initial(written, { initialKind: 'design' }).text).toContain(written);
      }),
    );
  });
});

describe('composePrompt 的性质', () => {
  it('continues image numbers across messages, following first references then upload order', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 17 }), fc.array(fc.integer({ min: 0, max: 2 })), (imageOffset, refs) => {
        const attachments = [0, 1, 2].map((i) => ({
          itemId: String(i),
          name: i + '.png',
          path: '/d/' + i,
          mime: 'image/png',
          native: true,
          size: 12,
        }));
        const order = [...new Set([...refs, 0, 1, 2])];
        const description = refs.map((i) => attachmentPlaceholder(i + '.png')).join(' ');
        const result = composePrompt({ description, attachments, imageOffset });
        expect(result.images.map((image) => image.path)).toEqual(order.map((i) => '/d/' + i));
        const markers = result.text.match(/\[Image #\d+: \/d\/\d\]/g);
        expect(markers).toEqual(
          [...refs, ...order.filter((i) => !refs.includes(i))].map(
            (i) => `[Image #${imageOffset + order.indexOf(i) + 1}: /d/${i}]`,
          ),
        );
      }),
    );
  });

  const names = fc.uniqueArray(fc.string({ unit: 'binary', minLength: 1, maxLength: 12 }).map(attachmentName), {
    minLength: 1,
    maxLength: 3,
  });
  const delivered = (name: string, index: number): Delivered => ({
    itemId: `att_${index}`,
    name,
    mime: index % 2 ? 'image/png' : 'application/pdf',
    size: 1,
    path: `/d/${index}`,
    native: false,
  });
  const reference = (attachment: Delivered) =>
    `[${attachment.mime === 'image/png' ? 'Image' : 'File'}: ${attachment.path}]`;

  it('和「逐个名字整串替换」的写法结果相同；占位符以外的文字不动', () => {
    fc.assert(
      fc.property(names, fc.array(fc.oneof(userText, fc.nat({ max: 5 })), { maxLength: 8 }), (taken, pieces) => {
        const attachments = taken.map(delivered);
        const description = pieces
          .map((piece) => (typeof piece === 'string' ? piece : attachmentPlaceholder(taken[piece % taken.length]!)))
          .join('');
        // The plain way: each name's placeholder replaced as a whole string. Paths have no `!`, so one
        // replacement cannot make another's placeholder.
        let expected = description;
        for (const attachment of attachments)
          expected = expected.replaceAll(attachmentPlaceholder(attachment.name), () => reference(attachment));
        const rest = attachments.filter((attachment) => !description.includes(attachmentPlaceholder(attachment.name)));
        if (rest.length) expected += UNREFERENCED_ATTACHMENTS + rest.map(reference).join('\n');
        expect(composePrompt({ description, attachments }).text).toBe(expected);
      }),
    );
  });
});

describe('发回 plan 的性质', () => {
  const annotation = fc.record({
    quote: userText,
    start: fc.nat({ max: 50 }),
    end: fc.nat({ max: 50 }),
    comment: userText,
  });

  it('整体意见在最前、最后一条批注的评论在最后，都一字不差', () => {
    fc.assert(
      fc.property(
        fc.array(annotation, { maxLength: 4 }),
        fc.option(userText, { nil: undefined }),
        (annotations, comment) => {
          const revision = composeRevision({ annotations, comment });
          if (comment !== undefined) expect(revision.startsWith(comment)).toBe(true);
          const last = [...annotations].sort((a, b) => a.start - b.start || a.end - b.end).at(-1);
          if (last) expect(revision.endsWith(`${quoteBlock(last.quote)}\n${last.comment}`)).toBe(true);
          for (const each of annotations) expect(revision).toContain(`${quoteBlock(each.quote)}\n${each.comment}`);
        },
      ),
    );
  });

  it('引用块每行以 > 开头、行尾没有空白、首尾没有空行', () => {
    fc.assert(
      fc.property(userText, (quote) => {
        const lines = quoteBlock(quote).split('\n');
        if (lines.length === 1 && lines[0] === '') return;
        for (const line of lines) expect(line === '>' || (line.startsWith('> ') && line === line.trimEnd())).toBe(true);
        expect(lines[0]).not.toBe('>');
        expect(lines.at(-1)).not.toBe('>');
      }),
    );
  });
});

describe('Coordinator 的 batch：用户的话原样发出', () => {
  const sentAt = '2026-12-01T10:00:00.000Z';
  const suffix = 'k2x9q0';
  const headers = (texts: string[]) =>
    texts.map((_, n) => ({
      id: `E:${n + 1}`,
      kind: 'user.message',
      from: 'user',
      to: null,
      at: sentAt,
      expects: 'reply' as const,
    }));
  const batch = (texts: string[]) =>
    composeRouterBatch({
      sentAt,
      suffix,
      entries: headers(texts).map((header, i) => ({ ...header, text: texts[i]! })),
    });
  const opening = (n: number) => `id="E:${n + 1}"`;
  const legacyOpening = (n: number) =>
    `<entry-${suffix} ${opening(n)} kind="user.message" from="user" at="${sentAt}" expects="reply">\n`;
  const legacySeparator = (n: number) => `\n</entry-${suffix}>\n\n${legacyOpening(n)}`;

  it('每条在自己的标签之间一字不差，按顺序；后面附上已经做过的调用也不动它', () => {
    fc.assert(
      fc.property(
        fc.array(userText, { minLength: 1, maxLength: 4 }),
        fc.array(fc.record({ tool: fc.constantFrom('write_status', 'record_decision'), args: userText }), {
          maxLength: 3,
        }),
        (texts, calls) => {
          const sent = [
            batch(texts),
            composeDoneCalls(
              calls.map((call) => ({ tool: call.tool, args: JSON.stringify(call.args), returned: ['D1'] })),
            ),
          ]
            .filter(Boolean)
            .join('\n\n');
          let from = 0;
          texts.forEach((text, n) => {
            const open = sent.indexOf(opening(n), from);
            expect(open).toBeGreaterThanOrEqual(0);
            const start = sent.indexOf('>\n', open) + 2;
            const end = start + text.length;
            expect(sent.slice(start, end)).toBe(text);
            expect(sent.startsWith('\n</entry-k2x9q0>', end)).toBe(true);
            from = end;
          });
        },
      ),
    );
  });

  it('按 entry ID 取回完整正文，即使正文带有首选标签的完整分隔段', () => {
    fc.assert(
      fc.property(fc.array(fc.tuple(userText, userText), { minLength: 1, maxLength: 4 }), (parts) => {
        const texts = parts.map(
          ([before, after], n) => `${before}${legacySeparator(n + 1)}<entry-${suffix}1>\n${after}`,
        );
        const saved = batch(texts);
        const entries = headers(texts);
        expect(saved).toContain(`<entry-${suffix}2> tags.`);
        texts.forEach((text, n) => expect(batchEntryText(saved, entries[n]!.id, entries)).toBe(text));
        expect(batchEntryText(saved, `E:${texts.length + 1}`, entries)).toBeUndefined();
      }),
    );
  });

  it('旧批只回读取两头都唯一的正文，孤立的开标签和别处的歧义不影响结果', () => {
    const texts = [`前文\n\n${legacyOpening(1)}后文\n `, `前文${legacySeparator(2)}后文`, ''];
    const saved = batch(texts).replaceAll(`entry-${suffix}1`, `entry-${suffix}`);
    const entries = headers(texts);
    expect(batchEntryText(saved, 'E:1', entries)).toBe(texts[0]);
    expect(batchEntryText(saved, 'E:2', entries)).toBeUndefined();
    expect(batchEntryText(saved, 'E:3', entries)).toBeUndefined();
    expect(batchEntryText(batch(['']), 'E:1', headers(['']))).toBe('');
  });
});
it('keeps the complete instruction, task and reply with Unicode and surrounding whitespace', () => {
  fc.assert(
    fc.property(userText, userText, (text, content) => {
      const task = { n: 3, title: 'task', content };
      const first = workerFirst({ name: 'guide', role: null, canWriteTasks: false }, [], text, task);
      expect(first).toContain(content + '\n\nRouter message:\n' + text + '\n\n');
      expect(workerPeerMessage('guide', text).split('\n').slice(1).join('\n')).toBe(text);
      expect(workerMessage(text)).toBe(text);
      const followup = workerMessage(text, task);
      expect(followup).toBe(workerMessage(text, { ...task, content: 'different' }));
      expect(followup.slice(0, text.length)).toBe(text);
      expect(followup.slice(text.length)).toMatch(/^\n\n[^\n]*T3: task[^\n]*read[^\n]*$/);
      expect(workerTurnText(text, {})).toBe(text);
      expect(workerNotificationText(text)).toBe(workerNotificationText('') + text);
    }),
  );
});

describe('Coordinator 的简报：用户的话原样放进去', () => {
  const at = '2026-12-01T10:00:00.000Z';
  it('每条在简报自己的标签之间一字不差，标签不出现在任何一条里', () => {
    fc.assert(
      fc.property(
        fc.array(userText, { minLength: 1, maxLength: 4 }),
        fc.constantFrom('k2x9q0', 'abc123'),
        fc.boolean(),
        (texts, suffix, worker) => {
          // A body that already has the preferred tag: the brief takes another.
          const bodies = [...texts, `</brief-${suffix}>`];
          const tag = briefTag(suffix, bodies);
          for (const body of bodies) expect(body.includes(`<${tag}>`) || body.includes(`</${tag}>`)).toBe(false);
          const blocks = bodies.map((text, n) =>
            briefBlock(tag, { id: `E:${n + 1}`, kind: 'user.message', from: 'user', at, expects: 'reply' }, text),
          );
          const head = worker ? workerBriefHead(['Name: guide']) : routerBriefHead('Status of this Coordinator:');
          const brief = composeBrief({ head, sections: [{ title: 'History:', items: blocks }] });
          const expected = bodies
            .map(
              (text, n) =>
                `<${tag} id="E:${n + 1}" kind="user.message" from="user" at="${at}" expects="reply">\n${text}\n</${tag}>`,
            )
            .join('\n');
          expect(brief).toBe([...head, `History:\n${expected}`].join('\n\n'));
        },
      ),
      { seed: 0xb41ef },
    );
  });
});

it('the user\'s own guidelines stand numbered, each as written with the lines after its first indented', () => {
  fc.assert(
    fc.property(fc.array(userText, { minLength: 1, maxLength: 4 }), (lines) => {
      const texts = [ownGuidelinesPrompt(lines)[0]!, ownGuidelinesResult(lines), guidelinesChangedText('user', lines)];
      for (const text of texts) {
        const list = text.slice(text.indexOf('\n1. ') + 1).replace(/(\r\n|[\r\n\u2028\u2029]) {2}/gu, '$1');
        expect(list).toBe(lines.map((line, i) => `${i + 1}. ${line}`).join('\n'));
      }
    }),
    { seed: 0x6f3a },
  );
});

it('a new Worker session takes the messages still for it after the brief, each as sent, in order', () => {
  fc.assert(
    fc.property(userText, fc.array(userText, { maxLength: 4 }), (brief, messages) => {
      const text = workerSwitchInput(brief, messages);
      expect(text.startsWith(`${brief}\n\n`)).toBe(true);
      if (!messages.length) return;
      const header = '## Messages for you not handled yet, oldest first';
      expect(text.slice(brief.length)).toBe(`\n\n${header}\n\n${messages.join('\n\n---\n\n')}`);
    }),
    { seed: 0x5e1d },
  );
});
