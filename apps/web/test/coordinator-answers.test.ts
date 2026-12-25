import { describe, expect, it } from 'vitest';
import { fc } from '../../../packages/connection/test/support/property.ts';
import {
  groupInput,
  collapsedWords,
  isAnswered,
  nextToExpand,
  type PanelDraft,
  pick,
  progress,
  skip,
  submission,
  write,
} from '../src/lib/coordinator-answers.ts';
import { isBlank } from '../src/lib/forms.ts';
import { question } from '../src/storybook/coordinator/build.ts';

// The answer panel's draft (kb/plans/2026-12-04-coordinator-questions-and-models/grouped-questions.md
// 「答题面板」): choosing, writing, skipping and going back, what counts as answered, which Question
// opens next, and what goes to the server when the group is submitted.

const group = (statuses: Array<'open' | 'cancelled'> = ['open', 'open', 'open']) =>
  statuses.map((status, index) => question(index + 1, `第 ${index + 1} 题？`, { status }));

describe('面板里的选择', () => {
  it('一到四题，空白备注省略，其他原样随开放题交一次', () => {
    fc.assert(
      fc.property(
        fc.array(fc.boolean(), { minLength: 1, maxLength: 4 }),
        fc.oneof(fc.string(), fc.constantFrom(' \n ', '  备注\n第二行  ')),
        (cancelled, note) => {
          const questions = group(cancelled.map((gone) => (gone ? 'cancelled' : 'open')));
          const draft = questions.reduce<PanelDraft>((d, q) => write(d, q.n, ' 原话 '), { note });
          expect(groupInput(questions, draft)).toEqual({
            answers: questions.filter((q) => q.status === 'open').map(({ n }) => ({ n, text: ' 原话 ' })),
            ...(!isBlank(note) && { note }),
          });
        },
      ),
      { seed: 121205 },
    );
  });

  it('选项和写的话都留着、一起交；只写话也算答了；空白的话不算', () => {
    let draft: PanelDraft = {};
    draft = write(draft, 1, '  先这样\n\n再看  ');
    draft = pick(draft, 1, '是');
    draft = write(draft, 2, '只写话');
    draft = write(draft, 3, ' \n ');
    expect(isAnswered(draft, 3)).toBe(false);
    expect(submission(group(), draft)).toEqual([
      { n: 1, option: '是', text: '  先这样\n\n再看  ' },
      { n: 2, text: '只写话' },
    ]);
  });

  it('跳过丢掉已选的和已写的；之后能直接改选', () => {
    let draft = write(pick({}, 1, '是'), 1, '附一句');
    draft = skip(draft, 1);
    expect(draft[1]).toEqual({ text: '', skipped: true });
    expect(submission(group(), draft)).toEqual([]);
    expect(submission(group(), pick(draft, 1, '否'))).toEqual([{ n: 1, option: '否' }]);
    // Choosing or writing takes the mark away by itself.
    expect(pick(skip({}, 2), 2, '是')[2]).toEqual({ option: '是', text: '', skipped: false });
    expect(write(skip({}, 2), 2, '写点')[2]).toEqual({ text: '写点', skipped: false });
  });

  it('下一个展开还没处理的题：先往后，后面没有再回头，已取消的略过；都处理了就都收起', () => {
    const questions = group(['open', 'cancelled', 'open', 'open']);
    expect(nextToExpand(questions, {}, 0)).toBe(1);
    expect(nextToExpand(questions, pick({}, 1, '是'), 1)).toBe(3);
    expect(nextToExpand(questions, skip(pick({}, 4, '是'), 3), 3)).toBe(1);
    expect(nextToExpand(questions, skip(pick(pick({}, 1, '是'), 4, '是'), 3), 4)).toBeNull();
  });

  it('进度只数还 open 的题', () => {
    const questions = group(['open', 'open', 'cancelled']);
    expect(progress(questions, {})).toMatchObject({ answered: 0, total: 2 });
    expect(progress(questions, pick({}, 1, '是'))).toMatchObject({ answered: 1, total: 2 });
    // What was chosen for a Question cancelled since counts for nothing.
    expect(progress(questions, pick({}, 3, '是'))).toMatchObject({ answered: 0, total: 2 });
  });

  it('收起的一行说选了什么或写了什么、跳过、还没动', () => {
    expect(collapsedWords(pick({}, 1, '后台和 Agent 都做'), 1)).toBe('后台和 Agent 都做');
    expect(collapsedWords(write({}, 1, '先别做\n下周再说'), 1)).toBe('先别做');
    expect(collapsedWords(write(pick({}, 1, '是'), 1, '加开关'), 1)).toBe('是　加开关');
    expect(collapsedWords(skip({}, 1), 1)).toBe('跳过');
    expect(collapsedWords({}, 1)).toBeNull();
  });

  type Op =
    | { kind: 'pick'; n: number; option: string }
    | { kind: 'write'; n: number; text: string }
    | { kind: 'skip'; n: number };
  const n = fc.integer({ min: 1, max: 4 });
  const text = fc.oneof(fc.string(), fc.constantFrom('', '  \n\t', '  保留\r\n原文  ', '　'));
  const op: fc.Arbitrary<Op> = fc.oneof(
    fc.record({ kind: fc.constant('pick' as const), n, option: fc.constantFrom('是', '否') }),
    fc.record({ kind: fc.constant('write' as const), n, text }),
    fc.record({ kind: fc.constant('skip' as const), n }),
  );
  const apply = (draft: PanelDraft, step: Op): PanelDraft => {
    if (step.kind === 'pick') return pick(draft, step.n, step.option);
    if (step.kind === 'write') return write(draft, step.n, step.text);
    return skip(draft, step.n);
  };

  it('任意一串操作之后：提交里没有跳过的和取消的，写的话逐字相同，已答加没答等于 open 的题数', () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom('open' as const, 'cancelled' as const), { minLength: 4, maxLength: 4 }),
        fc.array(op, { maxLength: 24 }),
        (statuses, steps) => {
          const questions = group(statuses);
          let draft: PanelDraft = {};
          // What a plain reading of the steps says is held.
          const model = new Map<number, { option?: string; text: string; skipped: boolean }>();
          for (const step of steps) {
            draft = apply(draft, step);
            const held = model.get(step.n) ?? { text: '', skipped: false };
            if (step.kind === 'pick') model.set(step.n, { ...held, option: step.option, skipped: false });
            else if (step.kind === 'write') model.set(step.n, { ...held, text: step.text, skipped: false });
            else model.set(step.n, { text: '', skipped: true });
          }
          const open = questions.filter((each) => each.status === 'open');
          const expected = open.flatMap(({ n }) => {
            const held = model.get(n);
            if (!held || held.skipped) return [];
            const answer = {
              n,
              ...(held.option === undefined ? {} : { option: held.option }),
              ...(isBlank(held.text) ? {} : { text: held.text }),
            };
            return Object.keys(answer).length > 1 ? [answer] : [];
          });
          expect(submission(questions, draft)).toStrictEqual(expected);
          const { answered, total } = progress(questions, draft);
          expect(total).toBe(open.length);
          expect(answered).toBe(expected.length);
        },
      ),
    );
  });
});
