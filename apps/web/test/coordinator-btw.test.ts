import { describe, expect, it } from 'vitest';
import { fc } from '../../../packages/connection/test/support/property.ts';
import type { CoordinatorSearchHit } from '../src/lib/api/types.ts';
import {
  askedAgain,
  btwQuestion,
  btwWaiting,
  countedSpan,
  emptyBtw,
  questionLine,
  unanswered,
  waitingWords,
} from '../src/lib/coordinator-btw.ts';
import { mentionCandidates, slashCandidates } from '../src/lib/coordinator-mention.ts';
import { mineNote, myMessages } from '../src/lib/coordinator-my-messages.ts';
import { foundLanding, foundWhole, hitLine } from '../src/lib/coordinator-search.ts';
import { type AsideEntry, type ThreadEntry, threadView } from '../src/lib/coordinator-thread.ts';
import {
  btwFailed,
  btwReply,
  idle,
  routerReply,
  userAsks,
  userSays,
  worker,
  workerReply,
  working,
} from '../src/storybook/coordinator/build.ts';

const AT = '2026-12-30T01:26:00.000Z';
const now = (seconds: number) => Date.parse(AT) + seconds * 1000;
const load = (path: string) => import(new URL(`../../../${path}`, import.meta.url).pathname);
const server = await load('packages/coordinator/src/components/btw.ts');
const btw = (name: string, state = working(AT)) => worker(name, state, { role: 'btw' });
const asks = (seq: number, name: string, text = '/btw 端口是多少') => userAsks(seq, AT, name, text);
const seqs = (entries: readonly ThreadEntry[]) => entries.map(({ seq }) => seq);
const cancelled = (entry: ThreadEntry): ThreadEntry => ({
  ...entry,
  placement: { ...entry.placement, held: 'dropped', heldDetail: { kind: 'cancelled', at: AT } },
});

describe('btwQuestion：哪些话是顺便问', () => {
  it.each([
    ['/btw 端口是多少', '端口是多少'],
    ['/BTW\n端口', '端口'],
    ['/btw', ''],
    ['/btw   ', ''],
    ['/btwx', null],
    [' /btw why', null],
    ['/btw?', null],
    ['/btw/', null],
    ['顺便 /btw', null],
  ])('%j', (text, question) => {
    expect(btwQuestion(text)).toBe(question);
    expect(emptyBtw(text)).toBe(question === '');
  });

  it('任何文字都和 Server 认得一样', () => {
    const head = fc.constantFrom('/btw', '/BTW', '/Btw', '/bt', '/btww', ' /btw', '@btw', '');
    const gap = fc.constantFrom('', ' ', '\n', '\t', '\u3000', '\u00a0', '?', ' \n ');
    fc.assert(
      fc.property(head, gap, fc.string({ unit: 'binary' }), (start, space, rest) => {
        const text = start + space + rest;
        expect(btwQuestion(text)).toBe(server.btwQuestion(text));
      }),
      { seed: 1230, numRuns: 500 },
    );
  });
});

describe('threadView：问答是一张卡片，问题不单独画', () => {
  it('等着的问题不在消息里，也不算排着；答完在答完的位置，不进 Coordinator 的块', () => {
    const waiting = [userSays(1, AT, '做搜索', 1), asks(2, 'btw')];
    expect(threadView(waiting, []).map(({ kind }) => kind)).toEqual(['block']);
    const answered = [
      ...waiting,
      btwReply(3, AT, 'btw', '4620', [2], { inBatch: 2 }),
      routerReply(4, AT, 1, '做完了'),
      userSays(5, AT, '再来', 2),
    ];
    const blocks = [
      { n: 1, state: 'done' },
      { n: 2, state: 'done', inputs: { firstSeq: 3, lastSeq: 5, count: 2 } },
    ];
    const view = threadView(answered, blocks);
    expect(view).toMatchObject([
      { kind: 'block', n: 1 },
      { kind: 'aside', entry: { seq: 3 }, asked: [{ seq: 2 }] },
      // The one message of its batch besides the answer: no caption, and none said to be unread.
      { kind: 'block', n: 2, caption: null, inputs: [{ seq: 5 }] },
    ]);
  });

  it('没答成的、会话没启动起来的也是一张卡片；还没读到的问题先空着；取消的问题留一行', () => {
    const view = threadView(
      [
        asks(2, 'btw'),
        btwReply(3, AT, 'btw', '', [2], { outcome: 'interrupted' }),
        btwFailed(5, AT, 'btw-2', [1], 'start_failed', 'spawn failed'),
        cancelled(asks(6, 'btw-3')),
      ],
      [],
    );
    expect(view).toMatchObject([
      { kind: 'aside', asked: [{ seq: 2 }] },
      { kind: 'aside', asked: [] },
      { kind: 'cancelled', entries: [{ seq: 6 }] },
    ]);
    expect(view.map((item) => item.kind === 'aside' && unanswered(item.entry))).toEqual([
      '你打断了它',
      'Worker 没能启动：spawn failed',
      false,
    ]);
  });

  it('别的 Worker 的交回照旧', () => {
    expect(threadView([workerReply(2, AT, 'docs', '好了')], [])).toMatchObject([{ kind: 'queued' }]);
    expect(unanswered(btwReply(3, AT, 'btw', '4620', [2]) as AsideEntry)).toBeNull();
  });
});

describe('btwWaiting：输入框上方那几行', () => {
  const two = [asks(2, 'btw'), asks(3, 'btw-2', '/btw 谁建的')];

  it('先问的在上面，答完、没答成、取消的都不在', () => {
    const workers = [btw('btw'), btw('btw-2')];
    expect(seqs(btwWaiting([...two].reverse(), workers, 1))).toEqual([2, 3]);
    expect(seqs(btwWaiting([...two, btwReply(4, AT, 'btw-2', '你', [3])], workers, 1))).toEqual([2]);
    expect(btwWaiting([...two, btwFailed(4, AT, 'btw', [2, 3], 'ended')], workers, 1)).toEqual([]);
    expect(seqs(btwWaiting([cancelled(two[0]!), two[1]!], workers, 1))).toEqual([3]);
  });

  it('回答可能在没读到的那一段里时，只看它的 Worker 是不是还在答最后一问', () => {
    const later = userAsks(9, AT, 'btw', '那 live 呢', { via: 'session' });
    expect(btwWaiting(two, [btw('btw', idle(AT)), btw('btw-2', idle(AT))], 4)).toEqual([]);
    expect(seqs(btwWaiting([...two, later], [btw('btw'), btw('btw-2')], 9))).toEqual([3, 9]);
    expect(seqs(btwWaiting(two, [btw('btw')], undefined))).toEqual([2]);
  });

  it('写明答到哪了：数秒、等额度、附件还在送', () => {
    const limited = {
      state: 'waiting_system',
      since: AT,
      reason: { kind: 'usage_limit', continueAt: '2026-12-30T06:00:00.000Z', resetsAt: null },
    } as unknown as NonNullable<ReturnType<typeof btw>['state']>;
    expect(waitingWords(two[0]!, btw('btw'), now(24))).toEqual({ text: '正在回答 24 秒', going: true });
    expect(waitingWords(two[0]!, undefined, now(-3)).text).toBe('正在回答 0 秒');
    expect(waitingWords(two[0]!, btw('btw', limited), now(24)).text).toMatch(/^等额度，\d\d:00 恢复$/);
    const held = { ...two[0]!, placement: { ...two[0]!.placement, held: 'attachments' as const } };
    expect(waitingWords(held, btw('btw'), now(24))).toEqual({ text: '附件还在送', going: false });
    expect([59, 60, 3599, 3600, 7325].map((s) => countedSpan(s * 1000))).toEqual([
      '59 秒',
      '1 分 0 秒',
      '59 分 59 秒',
      '1 小时 0 分',
      '2 小时 2 分',
    ]);
  });

  it('问题写成一行，不带命令；只有附件时写文件名', () => {
    const question = two[0]!;
    if (question.kind !== 'user.message') throw new Error();
    expect(questionLine(question.content.text)).toBe('端口是多少');
    expect(questionLine('/btw\n\n**怎么** 起\n第二行')).toBe('怎么 起');
  });
});

describe('别处怎么认它', () => {
  it('打 / 时 /btw 大小写都认，写全了不再提示', () => {
    const names = (text: string) => slashCandidates(text, text.length).map(({ name }) => name);
    expect(names('/')).toEqual(['/recap', '/overview', '/btw', '/broadcast_model']);
    expect([names('/b'), names('/B')]).toEqual([['/btw', '/broadcast_model'], ['/btw']]);
    expect([names('/btw'), names('/BTW'), names('/BTX')]).toEqual([[], [], []]);
  });

  it('@ 的候选里没有它', () => {
    expect(mentionCandidates([btw('btw'), worker('build', idle(AT))], 'b')).toEqual([{ name: 'build', role: null }]);
  });

  it('「我的消息」里有问题和追问，注明是顺便问的', () => {
    const list = myMessages([asks(2, 'btw'), userAsks(5, AT, 'btw', '为什么', { via: 'session' })]);
    expect(list.map((item) => [item.text, mineNote(item)])).toEqual([
      ['/btw 端口是多少', '顺便问'],
      ['为什么', '顺便问'],
    ]);
  });

  it('搜到了去它的卡片，还没答完就打开它的会话', () => {
    const hit = {
      key: 'E:2',
      seq: 2,
      kind: 'user.message',
      from: 'user',
      to: 'btw',
      viaSession: true,
      btw: true,
      links: [],
    } as unknown as CoordinatorSearchHit;
    const landing = (entries: ThreadEntry[]) =>
      foundLanding(hit, { entries, items: threadView(entries, []), gaps: [], hasNewer: false });
    expect(hitLine(hit)).toEqual({ who: '你', what: '顺便问' });
    expect(foundWhole(hit)).toBe(true);
    expect(landing([])).toEqual({ read: 2 });
    expect(landing([asks(2, 'btw')])).toMatchObject({ worker: 'btw' });
    expect(landing([asks(2, 'btw'), btwReply(3, AT, 'btw', '4620', [2])])).toEqual({ entry: 2 });
  });

  it('再问一次不丢正在写的，同一句不重复放', () => {
    expect(askedAgain(' ', '端口')).toBe('端口');
    expect(askedAgain('谁建的\n', '端口')).toBe('谁建的\n端口');
    expect(askedAgain('端口是多少', '端口是多少')).toBe('端口是多少');
  });
});
