import { fc } from '../../../packages/connection/test/support/property.ts';
import { describe, expect, it } from 'vitest';
import {
  asksFirst,
  handBackProgress,
  HAND_BACK_LINE,
  takeoverRow,
  updateOffer,
  INTERRUPT_TITLE,
  interruptTitle,
  PAST_SESSION_NOTE,
  pastSessionTarget,
  reactivateQuestion,
  sentDirectNote,
  talkCancelsNote,
  talkLabel,
  talkLine,
  talkPlaceholder,
  unsentTalk,
} from '../src/lib/coordinator-talk.ts';
import type { ThreadEntry } from '../src/lib/coordinator-thread.ts';
import {
  idle,
  itemsOf,
  systemEvent,
  workerReply,
  question,
  userMentions,
  userSays,
  userTalks,
  worker,
} from '../src/storybook/coordinator/build.ts';

// Talking with a Worker in its session (web.md P5–P7): the state line and the hand-back, what the input
// says, the confirmation of an archived one's reactivation. Words come from prd.md 5.5, 5.6.

const AT = (minute: number) => new Date(Date.UTC(2026, 11, 3, 7, minute)).toISOString();

/** A session the user talked in: their words, the Worker's answer, the turn's end. */
function talked() {
  const items = itemsOf('as_b');
  const said = items.input(AT(1), '先跑一下迁移');
  delete said.origin;
  return { items, held: [said, items.text(AT(2), '跑过了'), items.end(AT(2))] };
}

describe('顺便问的 Worker（/btw）', () => {
  const btw = worker('btw', idle(AT(1)), { role: 'btw' });
  const docs = worker('docs', idle(AT(1)));

  it('只能接着问，不接管；归档了也不用确认，占位文字不提重新启用', () => {
    expect(takeoverRow(btw, true, false, null)).toEqual({ action: null, title: expect.stringContaining('在这里接着问') });
    const archived = { ...btw, status: 'archived' } as const;
    expect([asksFirst(archived), asksFirst({ ...docs, status: 'archived' }), asksFirst(docs)]).toEqual([false, true, false]);
    expect(talkPlaceholder(archived)).toBe('接着问 btw，它记得前面的问答');
  });

  it('打断它不说 Coordinator 会知道', () => {
    expect(interruptTitle(btw)).toContain('这个问题就不再回答');
    expect(interruptTitle(docs)).toBe(INTERRUPT_TITLE);
  });
});

describe('pastSessionTarget：看的是以前的会话时，说话、交回和打断都去当前会话（审阅 B B1）', () => {
  const held = (n: number, ended = false) => ({
    n,
    id: `as_b${n}`,
    startedAt: AT(n),
    endedAt: ended ? AT(n + 1) : null,
    endedReason: ended ? ('tokens' as const) : null,
  });
  const worker = { currentSession: { n: 2, id: 'as_b2' }, sessions: [held(1, true), held(2)] };

  it('看着当前会话：就在这里说，不用去别处', () => {
    expect(pastSessionTarget(worker, 'as_b2')).toBeNull();
  });

  it('看着以前的会话：给出当前会话的编号，页面在这里不放输入框、交回和打断', () => {
    expect(pastSessionTarget(worker, 'as_b1')).toBe(2);
    expect(PAST_SESSION_NOTE).toBe('这是以前的会话。说话、交回和打断都在当前会话里');
  });

  it('归档的没有当前会话：最后一条照常能说（重新启用回到它），更早的去最后一条', () => {
    const archived = { currentSession: null, sessions: [held(1, true), held(2, true)] };
    expect(pastSessionTarget(archived, 'as_b2')).toBeNull();
    expect(pastSessionTarget(archived, 'as_b1')).toBe(2);
  });

  it('还没读到会话：不算以前的', () => {
    expect(pastSessionTarget(worker, undefined)).toBeNull();
  });
});

it('只凭交回记录说已发起，只有同一人回指这次交回的总结在成功批次中才算送达', () => {
  const sent = systemEvent(5, AT(1), { event: 'handed_back', worker: 'b' });
  const { items } = talked();
  const input = { ...items.input(AT(2), '总结'), origin: 'coordinator_handback' as const };
  const summary = { ...workerReply(7, AT(3), 'b', '结论', { inBatch: 8 }), links: ['b', 'E:5'] };
  const done = [{ n: 8, state: 'done' }];
  expect(handBackProgress('b', [sent], done, [])).toBe('已发起交回');
  expect(handBackProgress('b', [sent], done, [input])).toBe('正在给 Coordinator 写总结');
  const dropped = { ...sent, placement: { ...sent.placement, held: 'dropped' as const } };
  expect(handBackProgress('b', [dropped], done, null)).toContain('没送到');
  expect(handBackProgress('b', [sent], done, [{ ...input, delivery: 'failed' }])).toContain('没送到');
  expect(handBackProgress('b', [sent, summary], [{ n: 8, state: 'processing' }], [])).toContain('等待');
  expect(handBackProgress('b', [sent, summary], done, [])).toBe('Coordinator 已收到总结');
  for (const wrong of [{ from: 'other' }, { links: ['E:4'] }, { expects: null }])
    expect(handBackProgress('b', [sent, { ...summary, ...wrong }], done, [])).toBe('已发起交回');
  expect(handBackProgress('a', [sent, summary], done, [])).toBeNull();
});

it('交回的会话先结束、Thread 后补到总结时，进度不退回已发起，也不提前报送达', () => {
  const at = (time: string) => '2026-12-12T10:54:' + time + 'Z';
  const sent = systemEvent(30, at('35.325'), { event: 'handed_back', worker: 'notes' });
  const items = itemsOf('as_notes', 0, 6);
  const input = { ...items.input(at('35.328'), '总结'), origin: 'coordinator_handback' as const };
  const ended = [input, items.text(at('39.553'), '结论'), items.end(at('39.566'))];
  const nextTurn = [...ended, items.input(at('39.700'), '后续工作')];
  const summary = { ...workerReply(31, at('39.566'), 'notes', '结论', { inBatch: 8 }), links: ['notes', 'E:30'] };
  const thread = [sent, summary];
  expect([
    handBackProgress('notes', [sent], [], [input]),
    handBackProgress('notes', [sent], [], ended),
    handBackProgress('notes', [sent], [], nextTurn),
    handBackProgress('notes', thread, [{ n: 8, state: 'processing' }], ended),
    handBackProgress('notes', thread, [{ n: 8, state: 'done' }], ended),
  ]).toEqual([
    '正在给 Coordinator 写总结',
    '写总结的回合已结束，等待确认结果',
    '写总结的回合已结束，等待确认结果',
    '总结已写好，等待 Coordinator 接收',
    'Coordinator 已收到总结',
  ]);
  const nextRequest = systemEvent(35, at('55.000'), { event: 'handed_back', worker: 'notes' });
  expect(handBackProgress('notes', [...thread, nextRequest], [], nextTurn)).toBe('已发起交回');
});

it('private receipt before overview requires a choice, even when markers share a timestamp', () => {
  const worker = { name: 'b', status: 'active' as const, takeover: { since: AT(1), talked: false } };
  const taken = systemEvent(1, AT(1), { event: 'taken_over', worker: 'b' });
  const said = userTalks(2, AT(1), 'b', 'ok');
  expect(takeoverRow(worker, true, false, null, [taken, said])).toMatchObject({ choose: true });
  expect(takeoverRow(worker, true, false, null, [taken, said, { ...taken, seq: 3 }])).toMatchObject({ choose: false });
});

it('任意次发送和收起，包含过期的首次发送回执，也只在第一次成功时提示', () => {
  fc.assert(
    fc.property(fc.array(fc.constantFrom('first' as const, 'sent' as const, 'dismiss' as const)), (events) => {
      let state: boolean | undefined;
      for (const [i, event] of events.entries()) {
        state = updateOffer(state, event);
        expect(state).toBe(i === 0 && event === 'first');
      }
    }),
    { seed: 20261216 },
  );
});

describe('talkLine：输入框上方的状态行', () => {
  it('接管后说明 Coordinator 看不到对话', () => {
    const { held } = talked();
    expect(talkLine({ takeover: { since: AT(1), talked: true } }, held)).toBe('talking');
    expect(HAND_BACK_LINE.talking).toBe('你已接管，Coordinator 看不到这段对话');
  });

  it('交回之后，交回的那个回合没结束：在写总结；回合结束就没有这一行', () => {
    const { items, held } = talked();
    const handBack = {
      ...items.input(AT(3), '请把你们谈定的事总结给 Router'),
      origin: 'coordinator_handback' as const,
    };
    const writing = [...held, handBack, items.step(AT(3), 'Read', 'README.md', 'running')];
    expect(talkLine({ takeover: null }, writing)).toBe('handing');
    expect(HAND_BACK_LINE.handing).toBe('已交回，正在给 Coordinator 写总结');
    expect(talkLine({ takeover: null }, [...writing, items.text(AT(4), '总结'), items.end(AT(4))])).toBeNull();
  });

  it('都不是：没在直接谈、最后的回合不是交回的，或者会话还没读到', () => {
    const { items, held } = talked();
    expect(talkLine({ takeover: null }, held)).toBeNull();
    const router = items.input(AT(5), 'Router 派的活');
    expect(talkLine({ takeover: null }, [...held, router])).toBeNull();
    expect(talkLine({ takeover: null }, null)).toBeNull();
  });

  it('写总结时重新接管，以接管为准', () => {
    const { items, held } = talked();
    const handBack = { ...items.input(AT(3), '总结给 Router'), origin: 'coordinator_handback' as const };
    expect(talkLine({ takeover: { since: AT(1), talked: true } }, [...held, handBack])).toBe('talking');
  });

  it('首句成功才提示，再发、拒绝、别处接管后收起', () => {
    expect(updateOffer(undefined, 'first')).toBe(true);
    expect(updateOffer(undefined, 'sent')).toBe(false);
    expect(updateOffer(true, 'dismiss')).toBe(false);
    expect(updateOffer(false, 'first')).toBe(false);
    const worker = { name: 'notes', status: 'active' as const, takeover: null };
    expect(takeoverRow(worker, false, false, null)).toBeNull();
    expect(takeoverRow({ ...worker, status: 'archived' }, true, true, null)).toBeNull();
    expect(takeoverRow(worker, true, true, null)).toMatchObject({ action: '接管', title: '要由你接管 notes 吗？' });
    expect(takeoverRow(worker, true, false, null)).toMatchObject({
      action: '接管',
      title: 'Coordinator 看得到你在这里说的话',
    });
    // While the summary is written, the row says how it goes instead of a second line about it.
    expect(takeoverRow(worker, true, false, '正在给 Coordinator 写总结')).toMatchObject({
      action: '接管',
      title: '正在给 Coordinator 写总结',
    });
    for (const talked of [true, false]) {
      expect(takeoverRow({ ...worker, takeover: { since: AT(1), talked } }, true, true, null)).toMatchObject({
        action: '交回',
        choose: talked,
        title: '你已接管，Coordinator 看不到这段对话',
      });
    }
    expect(
      handBackProgress('b', [systemEvent(1, AT(1), { event: 'handed_back', worker: 'b', summary: false })], [], null),
    ).toBeNull();
  });
});

describe('在 Worker 的会话里说话的输入框', () => {
  it('名字和空着时的提示：归档的写说话会重新启用它', () => {
    expect(talkLabel('builder')).toBe('对 builder 说');
    expect(talkPlaceholder({ name: 'builder', status: 'active' })).toBe('对 builder 说');
    expect(talkPlaceholder({ name: 'builder', status: 'archived' })).toBe('builder 已归档。在这里说话会重新启用它');
  });

  it('重新启用前的确认', () => {
    expect(reactivateQuestion('builder')).toBe(
      '重新启用 builder 并发送这句话？Coordinator 看得到这句话。原来交给它的 Task 不会自动回来。',
    );
  });

  it('替它问的 open 的 Question：说话会取消几个、是哪几个；别人的、不 open 的不算', () => {
    const questions = [
      question(4, '要不要拆表？', { forWorker: 'builder' }),
      question(3, '先做哪一个？', { forWorker: 'builder' }),
      question(5, '用哪个库？', { forWorker: 'helper' }),
      question(6, '发布吗？', { forWorker: 'builder', status: 'answered' }),
      question(7, '要通知谁？'),
    ];
    expect(talkCancelsNote('builder', questions)).toBe(
      '在这里说话会取消替它问的 2 个问题（Q3、Q4）。要回答就点上面的问题。',
    );
    expect(talkCancelsNote('nobody', questions)).toBeNull();
  });

  it('打断的悬停说明', () => {
    expect(INTERRUPT_TITLE).toBe('让它停下正在进行的这一轮。Coordinator 下一批会知道，不会因此被叫醒。');
  });
});

describe('unsentTalk：给这个 Worker 的话还没进它的会话（API 101 的 placement.held）', () => {
  const held = (entry: ThreadEntry, how: ThreadEntry['placement']['held']): ThreadEntry => ({
    ...entry,
    placement: { ...entry.placement, held: how },
  });
  const seqs = (entries: readonly ThreadEntry[]) => entries.map((entry) => entry.seq);

  it('附件还在送、在等前一句的列出来，会话里说的和 @名字 的都算，按先后；已经送进去的不列', () => {
    const entries = [
      held(userTalks(4, AT(4), 'builder', '再看看这张图'), 'worker'),
      userTalks(1, AT(1), 'builder', '先跑一下迁移', true),
      held(userTalks(2, AT(2), 'builder', '![[a.png]]'), 'attachments'),
      held(userMentions(3, AT(3), 'builder', '@builder 还有这个'), 'attachments'),
    ];
    expect(seqs(unsentTalk(entries, 'builder'))).toEqual([2, 3, 4]);
  });

  it('没送出的只列最后送进去的那句之后的：后来又送进去一句，以前没送出的就不再挂在会话底下', () => {
    const dropped = held(userTalks(2, AT(2), 'builder', '![[a.png]]'), 'dropped');
    expect(seqs(unsentTalk([userTalks(1, AT(1), 'builder', '先跑一下迁移', true), dropped], 'builder'))).toEqual([2]);
    expect(seqs(unsentTalk([dropped, userTalks(3, AT(3), 'builder', '重发一次')], 'builder'))).toEqual([]);
    // Words still waiting do not count as gone in.
    expect(seqs(unsentTalk([dropped, held(userTalks(3, AT(3), 'builder', '重发'), 'attachments')], 'builder'))).toEqual(
      [2, 3],
    );
  });

  it('别的 Worker 的、给 Router 的不算', () => {
    const entries = [
      held(userTalks(1, AT(1), 'helper', '![[a.png]]'), 'attachments'),
      held(userSays(2, AT(2), '![[b.png]]'), 'attachments'),
    ];
    expect(unsentTalk(entries, 'builder')).toEqual([]);
  });
});

describe('sentDirectNote：Router 输入框发出 @名字 之后', () => {
  it('说直接发给了谁、Router 下一批会看到', () => {
    expect(sentDirectNote('search-api')).toBe('直接发给了 search-api。Coordinator 下一批会看到这句话');
  });
});

describe('取消了的话不算说过（API 121）', () => {
  const cancel = (entry: ThreadEntry): ThreadEntry => ({
    ...entry,
    placement: { ...entry.placement, held: 'dropped', heldDetail: { kind: 'cancelled', at: AT(9) } },
  });

  it('接管后唯一一句取消了，交回时不再问要不要总结', () => {
    const worker = { name: 'notes', status: 'active', takeover: { since: AT(1), talked: false } } as const;
    const taken = { ...systemEvent(1, AT(1), { event: 'taken_over', worker: 'notes' }) };
    const said = userTalks(2, AT(2), 'notes', '补充');
    expect(takeoverRow(worker, true, false, null, [taken, said])).toMatchObject({ choose: true });
    expect(takeoverRow(worker, true, false, null, [taken, cancel(said)])).toMatchObject({ choose: false });
  });

  it('交回以后说的一句取消了，总结写到哪照旧显示', () => {
    const sent = systemEvent(1, AT(1), { event: 'handed_back', worker: 'notes' });
    const said = userTalks(2, AT(2), 'notes', '再补一句');
    expect(handBackProgress('notes', [sent, said], [], null)).toBeNull();
    expect(handBackProgress('notes', [sent, cancel(said)], [], null)).toBe('已发起交回');
  });

  it('会话底部照样列出来，让它收成一行；后来又送进去一句就不挂了', () => {
    const gone = cancel(userTalks(1, AT(1), 'notes', '不要了'));
    expect(unsentTalk([gone], 'notes')).toEqual([gone]);
    expect(unsentTalk([gone, userTalks(2, AT(2), 'notes', '这句要')], 'notes')).toEqual([]);
  });
});
