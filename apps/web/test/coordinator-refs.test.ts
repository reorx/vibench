import { describe, expect, it } from 'vitest';
import { fc } from '../../../packages/connection/test/support/property.ts';
import { createDraftStore, createKeptDraftStore, sendButton } from '../src/lib/coordinator-draft.ts';
import {
  quotedMessages,
  replyHold,
  replyLabel,
  type ReplyTarget,
  replyTarget,
  replyTo,
} from '../src/lib/coordinator-refs.ts';
import { isWaiting, onlyShelved, type ThreadEntry } from '../src/lib/coordinator-thread.ts';
import { mineNote, myMessages } from '../src/lib/coordinator-my-messages.ts';
import {
  question,
  routerReply,
  systemEvent,
  userAnswers,
  userGroupAnswers,
  userHandled,
  userOverview,
  userPoints,
  userRecap,
  userReplies,
  userReviews,
  userSays,
  userTalks,
  workerMessage,
  workerReply,
} from '../src/storybook/coordinator/build.ts';

const AT = '2026-12-22T06:00:00.000Z';
const CLI: ReplyTarget = { seq: 25, who: 'search-cli', words: '--json 要不要' };
const API: ReplyTarget = { seq: 40, who: 'search-api', words: 'plan 改好了' };
const OWN: ReplyTarget = { seq: 12, who: 'user', words: '先按时间排' };
const FILE = { fileId: 'f', mime: 'image/png', size: 1, width: null, height: null, delivered: true };
const cancelled = (entry: ThreadEntry): ThreadEntry => ({
  ...entry,
  placement: { ...entry.placement, held: 'dropped', heldDetail: { kind: 'cancelled', at: AT } },
});
const session = { n: 1, id: 'as_1', who: 'search-cli' };

describe('哪些消息能回复，写成什么', () => {
  it('Coordinator 的回复、Worker 交回的、Worker 回合中发来的；开头一句去掉记号', () => {
    expect(replyTarget(routerReply(3, AT, 1, '\n**好**，`T1` 给它\n第二行'))).toEqual({
      seq: 3,
      who: null,
      words: '好，T1 给它',
    });
    expect(replyTarget(workerReply(4, AT, 'search-cli', '做完了'))).toEqual({
      seq: 4,
      who: 'search-cli',
      words: '做完了',
    });
    expect(replyTarget(workerMessage(5, AT, session, 1, '先问一句'))).toEqual({
      seq: 5,
      who: 'search-cli',
      words: '先问一句',
    });
  });

  it('自己的话：写开头一行；@名字 直接发的也能；附件写文件名；只处理了文件或 Flag 的写做了什么', () => {
    const words = (entry: ThreadEntry) => {
      const target = replyTarget(entry);
      expect(target).toMatchObject({ seq: entry.seq, who: 'user' });
      return target!.words;
    };
    expect(words(userSays(1, AT, '\n先搜 `标题`\n再搜正文', 1))).toBe('先搜 标题');
    expect(words({ ...userSays(3, AT, '@search-cli 加 --json', 1), to: 'search-cli' })).toBe('@search-cli 加 --json');
    const attachments = ['截图.png', 'a.md'].map((name) => ({ ...FILE, name }));
    expect(words({ ...userSays(4, AT, '', 1), attachments })).toBe('截图.png、a.md');
    expect(words({ ...userSays(5, AT, '看 ![[截图.png]] 这里', 1), attachments })).toBe('看 截图.png 这里');
    expect(words(userReviews(userSays(6, AT, '', 1), [{ artifact: 'A3-2', verdict: 'lgtm' }]))).toBe('LGTM A3-2');
    expect(words(userReviews(userSays(7, AT, '照这样做', 1), [{ artifact: 'A3-2', verdict: 'lgtm' }]))).toBe('照这样做');
    expect(words(userPoints(userSays(8, AT, '', 1), [{ to: 'A3-2', quote: '索引', text: '改' }]))).toBe(
      '给 A3-2 提了 1 条意见',
    );
    expect(words(userHandled(9, AT, { flag: 'F13', title: '证书过期' }, '换好了', 1))).toBe('已处理 F13 证书过期');
  });

  it('自己的回答：写第一题的那一行，带选项的字母', () => {
    const questions = [question(3, '搜什么？', { options: [{ name: '按标题和正文搜' }, { name: '评论也搜' }] })];
    const group = userGroupAnswers(5, AT, [{ n: 3, option: '按标题和正文搜' }, { n: 4, text: '两个字起' }]);
    expect(replyTarget(group, questions)).toEqual({ seq: 5, who: 'user', words: 'Q3 A：按标题和正文搜' });
    expect(replyTarget(userAnswers(6, AT, 3, { text: '都搜' }), questions)?.words).toBe('都搜');
  });

  it('自己的话里不能回复的：还在等的、取消了的、命令、只搁置了文件的', () => {
    const held = (what: 'attachments' | 'worker'): ThreadEntry => {
      const said = { ...userSays(5, AT, '@search-cli 看图'), to: 'search-cli' };
      return { ...said, placement: { ...said.placement, held: what } };
    };
    for (const entry of [
      userSays(6, AT, '还排着'),
      held('attachments'),
      held('worker'),
      cancelled(userSays(1, AT, '算了')),
      userRecap(2, AT, '/recap'),
      userOverview(3, AT, '/overview'),
      userReviews(userSays(4, AT, ''), [{ artifact: 'A8-1', verdict: 'shelved' }]),
    ])
      expect(replyTarget(entry)).toBeNull();
  });

  it('能回复的自己的话就是「我的消息」列出的那些，只少搁置的和还在等的', () => {
    const shelves = [{ artifact: 'A8-1', verdict: 'shelved' as const }];
    const entry = fc
      .record({
        text: fc.constantFrom('', '话', '/recap', '两行\n话'),
        make: fc.constantFrom('says', 'talks', 'answers', 'recap', 'overview', 'shelves', 'lgtm', 'handled', 'router'),
        gone: fc.boolean(),
        given: fc.boolean(),
      })
      .map(({ text, make, gone, given }) => {
        const said = {
          says: () => userSays(1, AT, text),
          talks: () => userTalks(1, AT, 'search-cli', text),
          answers: () => userAnswers(1, AT, 1, { text: '好' }),
          recap: () => userRecap(1, AT, text),
          overview: () => userOverview(1, AT, text),
          shelves: () => userReviews(userSays(1, AT, text), shelves),
          lgtm: () => userReviews(userSays(1, AT, text), [{ artifact: 'A3-2', verdict: 'lgtm' }]),
          handled: () => userHandled(1, AT, { flag: 'F1', title: 't' }, text),
          router: () => routerReply(1, AT, 1, text),
        }[make]();
        const placed = given ? { ...said, placement: { ...said.placement, inBatch: 1 } } : said;
        return gone && placed.kind === 'user.message' ? cancelled(placed) : placed;
      });
    fc.assert(
      fc.property(entry, (said) => {
        const own = replyTarget(said)?.who === 'user';
        expect(own).toBe(myMessages([said]).length === 1 && !onlyShelved(said) && !isWaiting(said));
      }),
    );
  });

  it('系统记录、Worker 之间的消息、只有你谈出来的回合：没有', () => {
    const hidden = { ...workerReply(6, AT, 'search-cli', '私下说的'), expects: null } as ThreadEntry;
    for (const entry of [
      userTalks(2, AT, 'search-cli', '私下'),
      systemEvent(3, AT, { event: 'started' } as never),
      workerMessage(5, AT, session, 1, '给同伴', { n: 1, id: 'as_2', who: 'search-api' }),
      hidden,
    ])
      expect(replyTarget(entry)).toBeNull();
  });

  it('称呼：Router 写 Coordinator，自己写自己', () => {
    expect(replyLabel({ who: 'user' })).toBe('回复自己');
    expect(replyLabel({ who: null })).toBe('回复 Coordinator');
    expect(replyLabel(CLI)).toBe('回复 search-cli');
  });
});

describe('回复的目标跟着输入框的草稿', () => {
  it('选了就在这份草稿里，不动字；换一条就换，取消就没有；别的草稿没有', () => {
    const store = createDraftStore();
    store.edit('a', '写了一半');
    store.reply('a', CLI);
    expect(store.get('a')).toMatchObject({ text: '写了一半', reply: CLI });
    store.reply('a', API);
    expect(store.get('a').reply).toEqual(API);
    expect(store.get('b').reply).toBeUndefined();
    store.reply('a', null);
    expect(store.get('a').reply).toBeUndefined();
    expect(store.get('a').text).toBe('写了一半');
  });

  it('和字一起取走，取走就离开草稿；下一句不再带着', () => {
    const store = createDraftStore();
    store.edit('a', '要');
    store.reply('a', CLI);
    expect(store.take('a')).toEqual({ text: '要', attachments: [], reply: CLI });
    expect(store.get('a').reply).toBeUndefined();
    store.edit('a', '再说');
    expect(store.take('a')).toEqual({ text: '再说', attachments: [] });
  });

  it('放回：字和目标都回来；其间又选了一条，留后选的', () => {
    const store = createDraftStore();
    const went = { text: '要', attachments: [], reply: CLI };
    store.putBack('a', went);
    expect(store.take('a')).toEqual(went);
    store.reply('a', API);
    store.putBack('a', went);
    expect(store.get('a')).toMatchObject({ text: '要', reply: API });
  });

  it('只选了目标没写字：不能发', () => {
    const store = createDraftStore();
    store.reply('a', CLI);
    expect(store.take('a')).toBeNull();
  });

  it('开头是 @名字：不发，写明原因；取消回复后照旧发', () => {
    const store = createDraftStore();
    store.edit('a', '@search-cli 要');
    expect(replyHold(store.get('a'))).toBeUndefined();
    store.reply('a', CLI);
    expect(replyHold(store.get('a'))).toBe('回复只发给 Coordinator。要直接对 search-cli 说，先取消回复');
    expect(store.take('a')).toBeNull();
    store.reply('a', null);
    expect(store.take('a')).toEqual({ text: '@search-cli 要', attachments: [] });
  });

  it('带附件时的发送按钮也一样按不动', () => {
    const file = { key: 'k', name: 'a.png', mime: 'image/png', size: 1, status: 'done' as const };
    const draft = { text: '@search-cli 看', attachments: [file], edit: 1, front: 0 };
    expect(sendButton(draft)).toEqual({ disabled: false });
    expect(sendButton({ ...draft, reply: CLI })).toEqual({ disabled: true });
  });

  it('版本刷新时一起交接：有字没字都在，形状不对的不收', () => {
    let current: (() => unknown) | undefined;
    const shelf = (kept?: unknown) => ({
      keep: (_key: string, read: () => unknown) => {
        current = read;
        return () => undefined;
      },
      take: <T,>(_key: string, recognise: (value: unknown) => T | undefined) => (kept ? recognise(kept) : undefined),
    });
    const store = createKeptDraftStore(shelf());
    store.edit('a', '写了一半');
    store.reply('a', CLI);
    store.reply('b', API);
    store.reply('d', OWN);
    store.edit('c', '没有目标');
    const written = JSON.parse(JSON.stringify(current!()));
    expect(written.c).toBe('没有目标');
    const next = createKeptDraftStore(shelf(written));
    expect(next.get('a')).toMatchObject({ text: '写了一半', reply: CLI });
    expect(next.get('b')).toMatchObject({ text: '', reply: API });
    expect(next.get('d').reply).toEqual(OWN);
    const bad = createKeptDraftStore(shelf({ a: { text: '字还在', attachments: [], reply: { seq: 'x' } } }));
    expect(bad.get('a').text).toBe('字还在');
    expect(bad.get('a').reply).toBeUndefined();
  });
});

describe('发出后指着谁', () => {
  it('从已读到的条目里找原消息；没读到的不在里面', () => {
    const entries = [
      workerReply(4, AT, 'search-cli', '做完了\n细节'),
      userReplies(7, AT, '好', 4),
      userReplies(8, AT, '更早那条', 2),
    ];
    expect(replyTo(entries[1]!)).toBe(4);
    expect(replyTo(entries[0]!)).toBeNull();
    expect(quotedMessages(entries)).toEqual({ 4: { seq: 4, who: 'search-cli', words: '做完了' } });
  });

  it('回复自己的话；那句后来取消了，只说取消了', () => {
    const said = userSays(4, AT, '先按时间排');
    const reply = userReplies(7, AT, '倒序', 4);
    expect(quotedMessages([said, reply])).toEqual({ 4: { seq: 4, who: 'user', words: '先按时间排' } });
    expect(quotedMessages([cancelled(said), reply])).toEqual({ 4: { seq: 4, who: 'user', words: '这条已取消' } });
    expect(myMessages([said, reply]).map(mineNote)).toEqual(['', '回复自己']);
  });

  it('「我的消息」的附注写回复了谁；原消息没读到时不编名字', () => {
    const list = myMessages([
      workerReply(4, AT, 'search-cli', '做完了'),
      routerReply(5, AT, 1, '收到'),
      userReplies(7, AT, '好', 4),
      userReplies(8, AT, '嗯', 5),
      userReplies(9, AT, '更早那条', 2),
      userSays(10, AT, '普通的话'),
    ]);
    expect(list.map(mineNote)).toEqual(['回复 search-cli', '回复 Coordinator', '回复较早的一条消息', '']);
  });
});
