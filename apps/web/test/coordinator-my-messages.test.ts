import { describe, expect, it } from 'vitest';
import { fc } from '../../../packages/connection/test/support/property.ts';
import type { ThreadEntry } from '../src/lib/coordinator-thread.ts';
import { mineNote, myMessages, newBelow, railSlots } from '../src/lib/coordinator-my-messages.ts';
import {
  question,
  routerReply,
  systemEvent,
  userAnswers,
  userGroupAnswers,
  userHandled,
  userMentions,
  userOverview,
  userPoints,
  userReviews,
  userRecap,
  userSays,
  userTalks,
  workerReply,
} from '../src/storybook/coordinator/build.ts';

const AT = '2026-12-21T06:00:00.000Z';
const cancelled = (entry: ThreadEntry): ThreadEntry => ({
  ...entry,
  placement: { ...entry.placement, heldDetail: { kind: 'cancelled', at: AT } as never },
});

describe('我的消息：从已读到的条目里取', () => {
  it('你的话和回答；去掉取消的、Recap 和 Overview 命令、在 Worker 会话里直接谈的', () => {
    const list = myMessages([
      userSays(1, AT, '先查搜索为什么慢', 1),
      routerReply(2, AT, 1, '好'),
      cancelled(userSays(3, AT, '算了')),
      userRecap(4, AT, '/recap'),
      userOverview(5, AT),
      userTalks(6, AT, 'search-fix', '你那边怎样', true),
      userAnswers(7, AT, 2, { option: '是' }, 2),
      userSays(8, AT, '还排着的这句'),
    ]);
    expect(list.map((item) => [item.seq, item.answer])).toEqual([
      [1, false],
      [7, true],
      [8, false],
    ]);
  });

  it('指向别的东西的话：说明里写回复了谁、对哪一版做了什么', () => {
    const list = myMessages([
      userPoints(userSays(1, AT, '', 1), [
        { to: 'A3-2', quote: '一段', text: '改' },
        { to: 'A3-2', quote: '另一段', text: '也改' },
      ]),
      userSays(2, AT, '只是一句话', 1),
      userReviews(userSays(3, AT, '', 1), [{ artifact: 'A5-1', verdict: 'lgtm' }]),
      userReviews(userPoints(userSays(4, AT, '', 1), [{ to: 'A3-2', text: '等数据' }]), [
        { artifact: 'A3-2', verdict: 'shelved' },
      ]),
    ]);
    expect(list.map(mineNote)).toEqual(['给 A3-2 提了 2 条意见', '', 'LGTM A5-1', '搁置了 A3-2']);
  });

  it('报告 Flag 已处理：正文是附言，说明里写是哪一个', () => {
    const [item] = myMessages([userHandled(1, AT, { flag: 'F13', title: '各试一次' }, '前两步过了')]);
    expect([item!.text, mineNote(item!)]).toEqual(['前两步过了', '已处理 F13 各试一次']);
  });

  it('回答按题拼成几行，带题号范围；整组的补充在最后', () => {
    const questions = [question(1, '用哪个分词'), question(2, '要不要迁移')];
    const [item] = myMessages(
      [
        userGroupAnswers(
          3,
          AT,
          [
            { n: 1, option: '是' },
            { n: 2, skipped: true },
          ],
          1,
          '先这样',
        ),
      ],
      questions,
    );
    expect(item).toMatchObject({ answer: true, range: 'Q1–Q2', text: 'Q1 A：是\nQ2 没回答\n整组补充 先这样' });
  });

  it('附件个数、直接发给了谁；只有附件的话正文是空的', () => {
    const files = { ...userMentions(4, AT, 'search-fix', '', 1), attachments: [{}, {}] } as unknown as ThreadEntry;
    expect(myMessages([files])[0]).toMatchObject({ text: '', files: 2, to: 'search-fix', range: null });
  });

  it('从 Deck 开始的第一条只取你自己写的', () => {
    const text = '请处理这些 Issue：#3\n\n先看搜索慢在哪';
    const entry: ThreadEntry = {
      ...userSays(4, AT, text, 1),
      deckStart: { issues: [], firstSeq: 4, prefixEnd: 14, userTextStart: 16 },
    };
    expect(myMessages([entry])[0]!.text).toBe('先看搜索慢在哪');
  });

  it('按 seq 递增、不重复，只有你的话和回答', () => {
    const kinds = fc.constantFrom('says', 'answer', 'cancelled', 'recap', 'talk', 'reply', 'worker', 'system');
    fc.assert(
      fc.property(fc.array(fc.tuple(kinds, fc.integer({ min: 1, max: 60 })), { maxLength: 30 }), (plan) => {
        const entries = plan.map(([kind, seq]): ThreadEntry => {
          if (kind === 'says') return userSays(seq, AT, `第 ${seq} 句`);
          if (kind === 'answer') return userAnswers(seq, AT, 1, { text: '好' });
          if (kind === 'cancelled') return cancelled(userSays(seq, AT, '不要了'));
          if (kind === 'recap') return userRecap(seq, AT, '/recap');
          if (kind === 'talk') return userTalks(seq, AT, 'w', '嗨');
          if (kind === 'reply') return routerReply(seq, AT, 1, '好');
          if (kind === 'worker') return workerReply(seq, AT, 'w', '做完了');
          return systemEvent(seq, AT, { event: 'worker_archived', worker: 'w' } as never);
        });
        const list = myMessages(entries);
        const seqs = list.map((item) => item.seq);
        expect(seqs).toEqual([...new Set(seqs)].sort((a, b) => a - b));
        for (const item of list) {
          const from = entries.find((entry) => entry.seq === item.seq && myMessages([entry]).length > 0);
          expect(from?.kind === 'user.message' || from?.kind === 'user.answer').toBe(true);
        }
      }),
    );
  });
});

describe('刻度条的格子', () => {
  it('放得下时 11px 一格，全显示', () => {
    expect(railSlots(10, 400)).toEqual({ slot: 11, shown: 10, more: false });
  });
  it('多了压到最小 5px，再放不下只留最近的几句', () => {
    expect(railSlots(50, 400)).toEqual({ slot: 8, shown: 50, more: false });
    expect(railSlots(100, 400)).toEqual({ slot: 5, shown: 80, more: true });
  });
  it('格高在 5–11 之间，显示的句数乘格高不超过可用高度，放得下就全显示', () => {
    fc.assert(
      fc.property(fc.nat(500), fc.nat(1200), (count, room) => {
        const { slot, shown, more } = railSlots(count, room);
        expect(slot).toBeGreaterThanOrEqual(5);
        expect(slot).toBeLessThanOrEqual(11);
        expect(shown * slot).toBeLessThanOrEqual(room);
        expect(shown).toBeLessThanOrEqual(count);
        expect(more).toBe(shown < count);
        if (count * 5 <= room) expect(shown).toBe(count);
      }),
    );
  });
});

describe('离开底部以后有没有新内容', () => {
  const entries = [userSays(1, AT, '做', 1), routerReply(2, AT, 1, '好'), userSays(3, AT, '再做')];
  it('只有你自己发的不算', () => {
    expect(newBelow(entries, 2)).toBe(false);
  });
  it('之后来了别的就算', () => {
    expect(newBelow([...entries, workerReply(4, AT, 'w', '做完了')], 2)).toBe(true);
    expect(newBelow(entries, 1)).toBe(true);
  });
});
