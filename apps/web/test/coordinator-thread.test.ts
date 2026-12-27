import { describe, expect, it } from 'vitest';
import {
  canCancel,
  cancelledLine,
  cancelledRows,
  countWords,
  excerpt,
  heldWords,
  inlineTokens,
  interruptedWords,
  pendingSwitchRequest,
  retriedStops,
  routerHeadline,
  sentDirectTo,
  systemDetail,
  systemWords,
  systemWraps,
  talkWords,
  type DrawnPiece,
  type ThreadEntry,
  type ThreadGap,
  type ThreadItem,
  threadView,
  toolLabel,
  withGaps,
  workerReplyLine,
} from '../src/lib/coordinator-thread.ts';
import {
  blockSummary,
  routerCall,
  routerReply,
  systemEvent,
  userMentions,
  userPoints,
  userReviews,
  userSays,
  userTalks,
  workerReply,
  workerSubmit,
  workerTaskOp,
  workerWrite,
  worker,
  working,
  idle,
} from '../src/storybook/coordinator/build.ts';

const WORD = /[A-Za-z0-9_-]/;

/** Splits a line into its pieces; the pieces' `raw` put back together is the line itself. */
function referenceTokens(line: string, workerNames: readonly string[]): ReturnType<typeof inlineTokens> {
  const names = [...workerNames].sort((a, b) => b.length - a.length);
  const tokens: ReturnType<typeof inlineTokens> = [];
  let plain = '';
  const push = (token: ReturnType<typeof inlineTokens>[number]) => {
    if (plain) tokens.push({ kind: 'text', text: plain, raw: plain });
    plain = '';
    tokens.push(token);
  };
  // Not part of a longer word, a path or a file name: docs/search-api.md holds no Worker.
  const standsAlone = (at: number, length: number) => {
    const before = line[at - 1] ?? '';
    const after = line[at + length] ?? '';
    const joined = (mark: string, next: string) => (mark === '/' || mark === '.') && WORD.test(next);
    return (
      !WORD.test(before) &&
      before !== '/' &&
      !(before === '.' && WORD.test(line[at - 2] ?? '')) &&
      !WORD.test(after) &&
      !joined(after, line[at + length + 1] ?? '')
    );
  };

  let at = 0;
  while (at < line.length) {
    const rest = line.slice(at);
    const code = /^`([^`\n]+)`/.exec(rest);
    if (code) {
      push({ kind: 'code', text: code[1]!, raw: code[0] });
      at += code[0].length;
      continue;
    }
    const bold = /^\*\*([^*\n]+)\*\*/.exec(rest);
    if (bold) {
      push({ kind: 'bold', text: bold[1]!, raw: bold[0] });
      at += bold[0].length;
      continue;
    }
    const name = names.find((candidate) => rest.startsWith(candidate) && standsAlone(at, candidate.length));
    if (name) {
      push({ kind: 'worker', text: name, raw: name });
      at += name.length;
      continue;
    }
    const ref = /^(?:A[1-9]\d*(?:-[1-9]\d*)?|[TFDQ#][1-9]\d*)/.exec(rest);
    if (ref && standsAlone(at, ref[0].length)) {
      push({ kind: 'ref', text: ref[0], raw: ref[0] });
      at += ref[0].length;
      continue;
    }
    plain += line[at];
    at += 1;
  }
  if (plain) tokens.push({ kind: 'text', text: plain, raw: plain });
  return tokens;
}

it('固定种子对照旧切分，保留边界、优先级和原文', () => {
  const next = rng(20261218);
  const names = ['web', 'web-ui', 'web-ui-test', '查找', 'T7'];
  const pieces = [
    ...names,
    '中文🙂',
    '****',
    '``',
    '**',
    '`',
    '\n',
    ' ',
    '、',
    'T12',
    'A5-2',
    'docs/web-ui.md',
    'web.ts',
    'a.web',
    'web/b',
    '#31',
    'D8',
    'Q2',
    'F9',
  ];
  for (let i = 0; i < 160; i++) {
    const line =
      (i === 0 ? '长行🙂'.repeat(1500) : '') +
      Array.from({ length: 40 }, () => pieces[Math.floor(next() * pieces.length)]).join('');
    expect(inlineTokens(line, names)).toEqual(referenceTokens(line, names));
  }
});
const at = (minute: number) => new Date(Date.UTC(2026, 11, 3, 7, minute)).toISOString();

describe('threadView：一块是 Router 的一个 turn', () => {
  it('一批 → Router 按先后做的事 → 回复，归到同一块', () => {
    const view = threadView(
      [
        userSays(1, at(0), '给 Issue 加全文搜索', 1),
        routerCall(2, at(1), 1, 'create_task', { title: '建索引' }, ['T1']),
        routerCall(
          3,
          at(1),
          1,
          'open_worker',
          { name: 'search-index', role: 'execute', task: 'T1', message: '做 T1' },
          ['search-index', 'T1'],
        ),
        routerReply(4, at(2), 1, '开了 search-index 做 T1。'),
      ],
      [{ n: 1, state: 'done' }],
    );
    expect(view).toHaveLength(1);
    const [block] = view;
    if (block?.kind !== 'block') throw new Error('not a block');
    expect(block.inputs.map((entry) => entry.seq)).toEqual([1]);
    expect(block.actions.map((row) => row.kind)).toEqual(['tools', 'open_worker']);
    expect(block.reply?.seq).toBe(4);
    expect(block.processing).toBe(false);
    expect(block.caption).toBeNull();
  });

  it('开 Worker 时一并建的 Task：和分两次调用一样写出 Task 和消息', () => {
    const newTask = { title: '建索引', content: '先量再建' };
    const args = { name: 'search-index', message: 'User (E:1): 给 Issue 加全文搜索', new_task: newTask, task: 'T1' };
    const [block] = threadView(
      [routerCall(2, at(1), 1, 'open_worker', args, ['search-index', 'T1'])],
      [{ n: 1, state: 'done' }],
    );
    if (block?.kind !== 'block') throw new Error('not a block');
    expect(block.actions).toMatchObject([
      { kind: 'open_worker', name: 'search-index', task: 'T1', message: 'User (E:1): 给 Issue 加全文搜索' },
    ]);
  });

  it('连着的其余工具调用合成一行，被 Worker 的动作隔开就分成两行', () => {
    const [block] = threadView(
      [
        userSays(1, at(0), '开始', 1),
        routerCall(2, at(1), 1, 'set_task_status', {}, ['T2']),
        routerCall(3, at(1), 1, 'record_decision', {}, ['D3']),
        routerCall(4, at(1), 1, 'message_worker', { name: 'search-api', message: '接着写 T3' }, ['search-api']),
        routerCall(5, at(1), 1, 'write_status', {}),
      ],
      [{ n: 1, state: 'processing' }],
    );
    if (block?.kind !== 'block') throw new Error('not a block');
    expect(block.actions.map((row) => row.kind)).toEqual(['tools', 'message_worker', 'tools']);
    const first = block.actions[0];
    expect(first?.kind === 'tools' && first.labels).toEqual(['set_task_status T2', 'record_decision D3']);
    expect(block.processing).toBe(true);
  });

  it('一批不止一条时写收到几条，按 Worker 消息、用户、系统的顺序', () => {
    const [block] = threadView(
      [userSays(1, at(0), '到哪了', 2), workerReply(2, at(1), 'search-index', 'T2 做完了', { inBatch: 2, task: 'T2' })],
      [{ n: 2, state: 'processing' }],
    );
    expect(block?.kind === 'block' && block.caption).toBe('收到 1 条 Worker 消息，1 条用户消息');
  });

  it('还没进 batch、发给 Router 的排在最后；缺少会话的 Task 操作保留原位', () => {
    const view = threadView(
      [
        userSays(1, at(0), '开始', 1),
        workerTaskOp(2, at(1), 'search-split', 'create_task', ['T14', 'T15']),
        userSays(3, at(2), '再加一个 CLI', null),
      ],
      [{ n: 1, state: 'processing' }],
    );
    expect(view.map((item) => item.kind)).toEqual(['block', 'between', 'queued']);
    const queued = view[2];
    expect(queued?.kind === 'queued' && queued.entries.map((entry) => entry.seq)).toEqual([3]);
  });

  it('只搁置、一个字没写的不在排着的里面，自成一行；附了话的照样排着', () => {
    const shelves = (seq: number, words: string) =>
      userReviews(
        userPoints(userSays(seq, at(seq), ''), words ? [{ to: 'A3-1', text: words }] : []),
        [{ artifact: 'A3-1', verdict: 'shelved' }],
      );
    const view = threadView([userSays(1, at(0), '开始', 1), shelves(2, ''), shelves(3, 'T5 做完再说')], []);
    expect(view.map((item) => item.kind)).toEqual(['block', 'between', 'queued']);
  });

  it('请你审阅的那次调用是一张卡片，被拒的只是一次调用', () => {
    const asks = routerCall(2, at(1), 1, 'request_review', { artifacts: ['A3-1'] }, ['A3-1']);
    const kinds = (entry: ThreadEntry) =>
      threadView([userSays(1, at(0), '开始', 1), entry], []).flatMap((item) =>
        item.kind === 'block' ? item.actions.map(({ kind }) => kind) : [],
      );
    expect(kinds(asks)).toEqual(['review']);
    expect(kinds({ ...asks, rejected: true })).toEqual(['tools']);
  });

  it('Worker 交 Artifact 的那次调用不成行，交成的、被拒的都一样；对 Task 的操作照旧', () => {
    const view = threadView(
      [
        userSays(1, at(0), '开始', 1),
        workerSubmit(2, at(1), 'search-web', ['A1-1']),
        workerSubmit(3, at(1), 'search-web', []),
        workerTaskOp(4, at(1), 'search-web', 'create_task', ['T14']),
      ],
      [{ n: 1, state: 'done' }],
    );
    expect(view.map((item) => (item.kind === 'between' ? item.entry.seq : item.kind))).toEqual(['block', 4]);
  });

  it('Worker 提题的那次调用也不成行：回复下的标签写着提了几道', () => {
    const view = threadView(
      [
        userSays(1, at(0), '开始', 1),
        workerWrite(2, at(1), 'home-layout', 'propose_questions', {}, 'Proposed Q1, Q2.', ['Q1', 'Q2']),
        workerTaskOp(3, at(1), 'home-layout', 'create_task', ['T14']),
      ],
      [{ n: 1, state: 'done' }],
    );
    expect(view.map((item) => (item.kind === 'between' ? item.entry.seq : item.kind))).toEqual(['block', 3]);
  });

  it('块的位置按它的第一条输入；输入不在手上时按它最早的那条', () => {
    const view = threadView(
      [
        routerCall(5, at(5), 1, 'write_status', {}),
        routerReply(6, at(6), 1, '好'),
        userSays(7, at(7), '下一件', 2),
        routerReply(8, at(8), 2, '收到'),
      ],
      [
        { n: 1, state: 'done' },
        { n: 2, state: 'done' },
      ],
    );
    expect(view.map((item) => (item.kind === 'block' ? item.n : item.kind))).toEqual([1, 2]);
  });
});

describe('routerHeadline：头部 Router 的状态', () => {
  it('处理中时写还排着几条；空闲不写', () => {
    expect(routerHeadline('processing', 2)).toEqual({ text: '处理中 · 还排着 2 条', tone: 'plain' });
    expect(routerHeadline('processing', 0)).toEqual({ text: '处理中', tone: 'plain' });
    expect(routerHeadline('idle', 0)).toBeNull();
    expect(routerHeadline('stopped', 1)).toEqual({ text: '停下了', tone: 'error' });
  });
});

describe('excerpt：一行摘录', () => {
  it('取第一行非空的，去掉 `代码` 和 **加粗** 的记号', () => {
    expect(excerpt('\nT5 写完了：`vibench search <词>`，**9 个**用例都过了。\n第二行')).toBe(
      'T5 写完了：vibench search <词>，9 个用例都过了。',
    );
  });
});

describe('workerReplyLine：Worker 交回的那一行', () => {
  const error = '401: {"type":"authentication_error","message":"invalid x-api-key"}';

  it('有回复就摘回复，出错的那一轮也一样', () => {
    expect(workerReplyLine({ reply: '改到一半。\n剩下的没做', outcome: 'error', error })).toBe('改到一半。');
    expect(workerReplyLine({ reply: '**改完了**', outcome: 'completed', error: null })).toBe('改完了');
  });

  it('一个字都没说就出错的（Pi 的错误不写进回复），说出错的原文，不留空行', () => {
    expect(workerReplyLine({ reply: '', outcome: 'error', error })).toBe(`这一轮出错了：${error}`);
    expect(workerReplyLine({ reply: ' \n', outcome: 'error', error: null })).toBe('这一轮出错了');
    expect(workerReplyLine({ reply: '', outcome: 'usage_limit', error })).toBe('额度用完了');
    expect(workerReplyLine({ reply: '', outcome: 'interrupted', error: null })).toBe('这一轮被打断了');
  });

  it('正常结束又没有回复的，仍是空的', () => {
    expect(workerReplyLine({ reply: '', outcome: 'completed', error: null })).toBe('');
  });
});

describe('inlineTokens：行内的加粗、代码、Worker 名字和短 ID', () => {
  const names = ['search-api', 'search-index'];

  it('认出 Worker 名字、短 ID、`代码` 和 **加粗**', () => {
    const tokens = inlineTokens('**T2** 交给 search-index，看 `apps/T3.ts` 和 T3、F2', names);
    expect(tokens.map((token) => [token.kind, token.text])).toEqual([
      ['bold', 'T2'],
      ['text', ' 交给 '],
      ['worker', 'search-index'],
      ['text', '，看 '],
      ['code', 'apps/T3.ts'],
      ['text', ' 和 '],
      ['ref', 'T3'],
      ['text', '、'],
      ['ref', 'F2'],
    ]);
  });

  it('A5-2 和 A5 都是整个编号；更长的词、范围和 T3-2 不认', () => {
    const refs = (text: string) =>
      inlineTokens(text, names)
        .filter((token) => token.kind === 'ref')
        .map((token) => token.text);
    expect(refs('A5-2 比 A5-1 好，看 A5，再看A12-10。')).toEqual(['A5-2', 'A5-1', 'A5', 'A12-10']);
    expect(refs('A5-A7 A5-2-3 A5-0 A5-2x A5- A0 docs/A5-2.md T3-2')).toEqual([]);
  });

  it('项目 Issue 编号遵守短 ID 的边界，跳过代码、文件和非正整数', () => {
    const tokens = inlineTokens('见#124、#1。\u0060#23\u0060 #0 #01 docs/#2.md #3a id#4', names);
    expect(tokens.filter((t) => t.kind === 'ref').map((t) => t.text)).toEqual(['#124', '#1']);
  });

  it('名字或 ID 是更长的词的一部分时不认', () => {
    const tokens = inlineTokens('search-api-v2 和 T12x、ST3', names);
    expect(tokens).toEqual([{ kind: 'text', text: 'search-api-v2 和 T12x、ST3', raw: 'search-api-v2 和 T12x、ST3' }]);
  });

  it('路径和文件名里的名字不认：docs/search-api.md', () => {
    const tokens = inlineTokens('按 docs/search-api.md 写，search-api 接着做', names);
    expect(tokens.filter((token) => token.kind === 'worker').map((token) => token.text)).toEqual(['search-api']);
    expect(tokens[0]).toEqual({ kind: 'text', text: '按 docs/search-api.md 写，', raw: '按 docs/search-api.md 写，' });
  });

  it('长名字优先：search-index 不被切成 search-i…', () => {
    const tokens = inlineTokens('search-index', ['search-i', 'search-index']);
    expect(tokens).toEqual([{ kind: 'worker', text: 'search-index', raw: 'search-index' }]);
  });

  // A fixed-seed draw: whatever the text, the tokens put back together are the text itself.
  it('property：各段的 raw 连起来就是原文，没有空段', () => {
    const next = rng(20261203);
    const pieces = [
      'search-api',
      'search-index',
      'T3',
      'F12',
      '#124',
      'D1',
      'A5',
      'A5-2',
      '**',
      '`',
      ' ',
      '、',
      'abc',
      '中文',
      '-',
      'x',
      '\n',
      '*',
    ];
    for (let run = 0; run < 500; run += 1) {
      const length = Math.floor(next() * 14);
      const text = Array.from({ length }, () => pieces[Math.floor(next() * pieces.length)]).join('');
      const tokens = inlineTokens(text, names);
      expect(tokens.map((token) => token.raw).join('')).toBe(text);
      expect(tokens.every((token) => token.raw.length > 0)).toBe(true);
    }
  });
});

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

const waits = (seq: number) => userSays(seq, at(0), `排队的第 ${seq} 条`);

describe('Worker 的 Issue 和 Task 操作跟着本轮交回', () => {
  const session = { who: 'guide', n: 1, id: 'as_guide' };
  const active = worker('guide', working(at(1)));
  const write = {
    ...workerWrite(2, at(2), 'guide', 'comment_issue', {}, 'ok', ['#123']),
    session,
    turn: 1,
  };
  const end = { ...workerReply(5, at(5), 'guide', '好'), session, turn: 1 };

  it('正在工作的这一轮排到末尾，交回后跟进排着的一批，不增加消息数', () => {
    const entries = [waits(1), write, userSays(3, at(3), '开始', 1)];
    const current = { workers: [active] };
    const live = threadView(entries, [], current);
    expect(drawn(live)).toEqual(['b1', 1, 2]);
    expect(live.at(-1)).toMatchObject({ entry: write, inProgress: true });
    const done = threadView([...entries, end], [], current);
    expect(drawn(done)).toEqual(['b1', 1, 5]);
    expect(done.at(-1)).toMatchObject({ entries: [waits(1), { seq: 5, writes: [write] }] });
  });

  it('中途停下、换会话、开始下一轮、只剩后台任务或缺页时，写留在原位', () => {
    const entries = [write, userSays(4, at(4), '下一件', 1)];
    for (const current of [
      { workers: [worker('guide', idle(at(3)))] },
      { workers: [{ ...active, currentSession: { id: 'as_new', n: 2 } }] },
      { workers: [worker('guide', working(at(3)))] },
      { workers: [{ ...active, lastTurnEndedAt: at(3) }] },
      { workers: [active], gaps: [2] },
    ]) {
      const view = threadView(entries, [], current);
      expect(view[0]).toEqual({ kind: 'between', entry: write });
      expect(withGaps(view, [2])).toMatchObject([{ entry: write }, { kind: 'gap', after: 2 }, { n: 1 }]);
    }
  });

  it('直接谈的交回不显示，写仍可见，也不标回合中', () => {
    const view = threadView([userTalks(1, at(0), 'guide', '看看', true), write, { ...end, expects: null }], [], {
      workers: [active],
    });
    expect(view).toEqual([expect.objectContaining({ kind: 'talk' }), { kind: 'between', entry: write }]);
  });

  it('property：会话、回合交错，输入乱序，每次写恰好一次，按序排在对应交回上方', () => {
    const random = rng(20261215);
    for (let run = 0; run < 100; run++) {
      const turns = Array.from({ length: 6 }, (_, i) => {
        const session = { who: 'guide', n: 1 + (i % 3), id: 'as_' + (i % 3) };
        const turn = 1 + Math.floor(i / 3);
        const entries = [
          write,
          workerTaskOp(1, at(1), 'guide', 'create_task', ['T1']),
          workerTaskOp(1, at(1), 'guide', 'drop_task', ['T1']),
          workerReply(1, at(1), 'guide', '好', { inBatch: i % 2 ? 1 : null }),
        ];
        return entries.map((entry) => ({ ...entry, session, turn }));
      });
      const entries: ThreadEntry[] = [];
      while (turns.length) {
        const i = Math.floor(random() * turns.length);
        entries.push({ ...turns[i]!.shift()!, seq: entries.length + 1 });
        if (!turns[i]!.length) turns.splice(i, 1);
      }
      const view = threadView(entries.toReversed(), []);
      expect(view.map((item) => item.kind)).toEqual(['block', 'queued']);
      const replies = view.flatMap((item) =>
        item.kind === 'block' ? item.inputs : item.kind === 'queued' ? item.entries : [],
      );
      expect(replies).toHaveLength(6);
      for (const reply of replies) {
        expect(reply.writes).toEqual(
          entries.filter(
            (entry) =>
              entry.kind === 'worker.call' && entry.session?.id === reply.session?.id && entry.turn === reply.turn,
          ),
        );
      }
    }
  });
});
const span = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => from + index);

/** The pieces top to bottom: a gap as `gap N`, a queued bubble or a record by its seq, a block by `bN`. */
function drawn(pieces: readonly (ThreadItem | DrawnPiece)[]): (string | number)[] {
  return pieces.flatMap((piece) => {
    if (piece.kind === 'gap') return [`gap ${piece.after}`];
    if (piece.kind === 'block') return [`b${piece.n}`];
    if (piece.kind === 'between' || piece.kind === 'talk') return [piece.entry.seq];
    const rows = 'rows' in piece ? piece.rows : piece.entries;
    return rows.map((row) => ('seq' in row ? row.seq : `gap ${(row as ThreadGap).after}`));
  });
}

describe('withGaps：每一段没读的都留一个入口', () => {
  it('排着的消息跨着缺页：入口在缺的那一段前后两条之间', () => {
    const entries = [...span(1, 50), ...span(71, 120)].map(waits);
    expect(drawn(withGaps(threadView(entries, []), [50]))).toEqual([...span(1, 50), 'gap 50', ...span(71, 120)]);
  });

  it('当前块从 1 开始、后面都排着：入口还在', () => {
    const entries = [userSays(1, at(0), '开始', 1), ...[...span(2, 50), ...span(71, 120)].map(waits)];
    expect(drawn(withGaps(threadView(entries, [{ n: 1, state: 'processing' }]), [50]))).toEqual([
      'b1',
      ...span(2, 50),
      'gap 50',
      ...span(71, 120),
    ]);
  });

  it('混合缺口：排着的两条之间夹着一条独立记录，入口仍在排着的组里，只有一个', () => {
    const record = workerTaskOp(5, at(0), 'search-index', 'create_task', ['T5']);
    const entries = [userSays(1, at(0), '开始', 1), waits(2), record, waits(6)];
    expect(drawn(withGaps(threadView(entries, [{ n: 1, state: 'processing' }]), [2]))).toEqual([
      'b1',
      5,
      2,
      'gap 2',
      6,
    ]);
  });

  it('缺页夹在一个块的中间、后面再没有别的：入口跟在这个块后面', () => {
    const entries = [userSays(1, at(0), '开始', 1), routerReply(80, at(1), 1, '好了')];
    expect(drawn(withGaps(threadView(entries, [{ n: 1, state: 'done' }]), [50]))).toEqual(['b1', 'gap 50']);
  });

  it('property（固定种子）：任意归属和任意载入段，每个缺页恰好一个入口，条目不丢不重', () => {
    for (let seed = 1; seed <= 500; seed += 1) {
      let state = seed;
      const below = (n: number) => {
        state = (state * 1664525 + 1013904223) >>> 0;
        return Math.floor((state / 2 ** 32) * n);
      };
      const entries = [];
      const gaps: number[] = [];
      let seq = 1;
      for (let segment = 0, count = 1 + below(4); segment < count; segment += 1) {
        for (let left = 1 + below(6); left > 0; left -= 1, seq += 1) {
          const kind = below(3);
          if (kind === 0) entries.push(waits(seq));
          else if (kind === 1) entries.push(userSays(seq, at(0), `第 ${seq} 条`, 1 + below(3)));
          else entries.push(workerTaskOp(seq, at(0), 'search-index', 'create_task', [`T${seq}`]));
        }
        if (segment < count - 1) {
          gaps.push(seq - 1);
          seq += 1 + below(5);
        }
      }
      const view = threadView(entries, []);
      const pieces = withGaps(view, gaps);
      const marks = drawn(pieces).filter((mark) => typeof mark === 'string' && mark.startsWith('gap'));
      expect(marks.sort(), `seed ${seed}`).toEqual(gaps.map((after) => `gap ${after}`).sort());
      // Inside the queued group a gap sits between what it separates.
      const queued = pieces.find((piece) => piece.kind === 'queued');
      if (queued?.kind === 'queued') {
        let highest = 0;
        let floor = 0;
        for (const row of queued.rows) {
          if ('seq' in row) {
            expect(row.seq, `seed ${seed}`).toBeGreaterThan(floor);
            highest = row.seq;
          } else if (row.kind === 'gap') {
            expect(row.after, `seed ${seed}`).toBeGreaterThanOrEqual(highest);
            floor = row.after;
          }
        }
        expect(queued.entries, `seed ${seed}`).toEqual(view.find((piece) => piece.kind === 'queued')!.entries);
      }
      // A gap with queued messages on both sides is drawn between them, whatever else starts past it.
      if (queued?.kind === 'queued') {
        const inside = queued.rows.flatMap((row) => (row.kind === 'gap' ? [row.after] : []));
        for (const gap of gaps)
          if (gap >= queued.entries[0]!.seq && gap < queued.entries.at(-1)!.seq)
            expect(inside, `seed ${seed}`).toContain(gap);
      }
      // A gap drawn after the queued group is past every bubble in it.
      const position = pieces.findIndex((piece) => piece.kind === 'queued');
      const group = pieces[position];
      if (group?.kind === 'queued')
        for (const piece of pieces.slice(position + 1))
          if (piece.kind === 'gap')
            expect(piece.after, `seed ${seed}`).toBeGreaterThanOrEqual(group.entries.at(-1)!.seq);
      // Apart from the gaps, what is drawn is the view as it was.
      const kept = drawn(pieces).filter((mark) => !String(mark).startsWith('gap'));
      expect(kept, `seed ${seed}`).toEqual(drawn(view));
    }
  });
});

// The real latest page that drew block 7 above block 6 (2026-12-04): it begins past block 6's input,
// inside block 7's, and block 6's reply (143) lies after them. Seqs and ranges are the server's.
const range = (firstSeq: number, lastSeq = firstSeq) => ({ firstSeq, lastSeq });
const REAL_BLOCKS = [
  { n: 6, state: 'done', inputs: range(22), outputs: range(143) },
  { n: 7, state: 'done', inputs: range(23, 142), outputs: range(144) },
  { n: 8, state: 'done', inputs: range(145), outputs: range(146) },
];
const latestPage = [
  userSays(106, at(0), 'HIST-084', 7),
  userSays(142, at(0), 'HIST-120', 7),
  routerReply(143, at(1), 6, '第 6 块的回复'),
  routerReply(144, at(1), 7, '第 7 块的回复'),
  userSays(145, at(2), '接着问', 8),
  routerReply(148, at(2), 8, '第 8 块的回复'),
];

describe('threadView：块的先后不随读到哪一页变', () => {
  it('旧块的输入在这一页之外，它仍排在后一块之前；补读到输入后不换位', () => {
    expect(drawn(threadView(latestPage, REAL_BLOCKS))).toEqual(['b6', 'b7', 'b8']);
    const older = [userSays(22, at(0), '第 6 块的输入', 6), userSays(23, at(0), 'HIST-001', 7)];
    expect(drawn(threadView([...older, ...latestPage], REAL_BLOCKS))).toEqual(['b6', 'b7', 'b8']);
  });

  it('缺页夹在后一块的输入中间：那一段写在它被取走之前，入口在它上面（KI-161）', () => {
    expect(drawn(withGaps(threadView(latestPage, REAL_BLOCKS), [120]))).toEqual(['b6', 'gap 120', 'b7', 'b8']);
  });

  it('property（固定种子）：任意切页，块和记录的先后与读全时一致，缺页入口两边不串', () => {
    for (let seed = 1; seed <= 500; seed += 1) {
      const next = rng(seed);
      const below = (n: number) => Math.floor(next() * n);
      // As the Router goes: a batch takes what waits; while it works more is said, it calls tools, a
      // Worker records a Task; then it replies. What came in during the last batch still waits.
      const all: ThreadEntry[] = [];
      let seq = 0;
      let waiting: number[] = [];
      // Each entry written at its own millisecond; a batch taken in the millisecond of the last one before
      // it. Half the seeds leave `createdAt` out (placed after the last input).
      const timed = below(2) === 0;
      const taken: string[] = [];
      const count = 2 + below(5);
      for (let n = 1; n <= count; n += 1) {
        if (waiting.length === 0 || below(2) === 0) waiting.push(++seq);
        taken.push(ms(seq));
        for (const said of waiting) all.push(userSays(said, ms(said), `第 ${said} 条`, n));
        waiting = [];
        for (let left = below(6); left > 0; left -= 1) {
          const kind = below(3);
          if (kind === 0) waiting.push(++seq);
          else if (kind === 1) all.push(routerCall(++seq, ms(seq), n, 'write_status', {}));
          else all.push(workerTaskOp(++seq, ms(seq), 'search-index', 'create_task', [`T${seq}`]));
        }
        all.push(routerReply(++seq, ms(seq), n, '好了'));
      }
      for (const said of waiting) all.push({ ...waits(said), at: ms(said) });
      all.sort((a, b) => a.seq - b.seq);
      const of = (n: number) => all.filter(({ placement }) => placement.inBatch === n || placement.byBatch === n);
      const blocks = Array.from({ length: count }, (_, index) => ({
        n: index + 1,
        state: 'done',
        ...(timed && { createdAt: taken[index]! }),
        inputs: range(
          of(index + 1).find(({ placement }) => placement.inBatch !== null)!.seq,
          of(index + 1).findLast(({ placement }) => placement.inBatch !== null)!.seq,
        ),
        outputs: range(of(index + 1).find(({ placement }) => placement.byBatch !== null)!.seq),
      }));

      const held: ThreadEntry[] = [];
      const gaps: number[] = [];
      let loading = below(2) === 0;
      for (const entry of all) {
        if (below(4) === 0) loading = !loading;
        if (!loading) continue;
        const last = held.at(-1)?.seq;
        if (last !== undefined && entry.seq > last + 1) gaps.push(last);
        held.push(entry);
      }

      const view = threadView(held, blocks);
      const marks = drawn(view);
      const whole = drawn(threadView(all, blocks));
      expect(marks, `seed ${seed}`).toEqual(whole.filter((mark) => marks.includes(mark)));

      // What waits for the Router is drawn at the bottom whatever its seq.
      const queued = new Set<string | number>(waiting);
      // A block stands where its batch was taken (KI-161): past `after`, the same on every page.
      const places = new Map(view.flatMap((item) => (item.kind === 'block' ? [[`b${item.n}`, item.after]] : [])));
      const startOf = (mark: string | number) => (typeof mark === 'number' ? mark : places.get(mark)!);
      const pieces = drawn(withGaps(view, gaps));
      const starts = (list: (string | number)[]) =>
        list.filter((mark) => !String(mark).startsWith('gap') && !queued.has(mark)).map(startOf);
      for (const gap of gaps) {
        const where = pieces.indexOf(`gap ${gap}`);
        const asked = (list: (string | number)[]) => list.filter((mark): mark is number => queued.has(mark));
        if (asked(pieces).some((said) => said <= gap) && asked(pieces).some((said) => said > gap)) {
          // Queued messages on both sides: it is drawn among them, below every block and record.
          expect(starts(pieces.slice(where + 1)), `seed ${seed}`).toEqual([]);
          expect(Math.max(...asked(pieces.slice(0, where))), `seed ${seed}`).toBeLessThanOrEqual(gap);
          expect(Math.min(...asked(pieces.slice(where + 1))), `seed ${seed}`).toBeGreaterThan(gap);
          continue;
        }
        expect(Math.max(0, ...starts(pieces.slice(0, where))), `seed ${seed}`).toBeLessThanOrEqual(gap);
        expect(Math.min(Infinity, ...starts(pieces.slice(where + 1))), `seed ${seed}`).toBeGreaterThan(gap);
      }
    }
  });
});

// KI-161: a block stands where its batch was taken (the Server's `createdAt`), not at its first input.
const ms = (n: number) => new Date(Date.UTC(2026, 11, 3, 7, 0, 0, n)).toISOString();
const summaryOf = (all: readonly ThreadEntry[], n: number, state: string, createdAt: string) => {
  const range = (list: ThreadEntry[]) => ({
    count: list.length,
    firstSeq: list[0]?.seq ?? null,
    lastSeq: list.at(-1)?.seq ?? null,
  });
  return blockSummary(n, state, {
    createdAt,
    inputs: range(all.filter(({ placement }) => placement.inBatch === n)),
    outputs: range(all.filter(({ placement }) => placement.byBatch === n)),
  });
};

describe('threadView：块按取走那一批的时候定位，回合结束不挪（KI-161）', () => {
  it('上一块处理中到达的记录，排着的话成块后仍在新块前面；取走之后到达的在它后面', () => {
    // Block 1 runs; the user says 3 (it waits), then starts a talk with a Worker (4); block 1 replies (5)
    // and block 2 takes 3. A Task op recorded after that (6) comes after block 2.
    const said = userSays(3, ms(30), '再加一个 CLI');
    const before = [
      userSays(1, ms(10), '开始', 1),
      routerCall(2, ms(20), 1, 'write_status', {}),
      said,
      userTalks(4, ms(40), 'builder', '先看看日志', true),
    ];
    const running = threadView(before, [summaryOf(before, 1, 'processing', ms(10))]);
    expect(drawn(running)).toEqual(['b1', 4, 3]);

    const taken = [
      ...before.filter((entry) => entry !== said),
      { ...said, placement: { ...said.placement, inBatch: 2 } },
      routerReply(5, ms(50), 1, '好'),
      workerTaskOp(6, ms(70), 'builder', 'create_task', ['T6']),
    ].sort((a, b) => a.seq - b.seq);
    const blocks = [summaryOf(taken, 1, 'done', ms(10)), summaryOf(taken, 2, 'processing', ms(60))];
    expect(drawn(threadView(taken, blocks))).toEqual(['b1', 4, 'b2', 6]);
    const replied = [...taken, routerReply(7, ms(80), 2, '加上了')];
    expect(drawn(threadView(replied, [blocks[0]!, summaryOf(replied, 2, 'done', ms(60))]))).toEqual(['b1', 4, 'b2', 6]);
  });

  it('和取走记在同一毫秒的记录算在块前面（取走之前写下的不挪）', () => {
    const entries = [
      userSays(1, ms(10), '开始', 1),
      workerTaskOp(2, ms(10), 'builder', 'create_task', ['T2']),
      routerReply(3, ms(20), 1, '好'),
    ];
    expect(drawn(threadView(entries, [summaryOf(entries, 1, 'done', ms(10))]))).toEqual([2, 'b1']);
  });

  it('property（固定种子）：Router 照常跑，每一步画出来的，两步都在的东西先后不变；Router 换会话的那一行紧挨在它那一批上面', () => {
    for (let seed = 1; seed <= 300; seed += 1) {
      const next = rng(seed);
      const below = (n: number) => Math.floor(next() * n);
      let seq = 0;
      let clock = 0;
      // Several writes can land in one millisecond.
      const tick = () => (clock += below(3) === 0 ? 0 : 1 + below(5));
      const all: ThreadEntry[] = [];
      const created = new Map<number, string>();
      let current: number | null = null;
      let batches = 0;
      let previous: (string | number)[] = [];
      // What the Server knows of each switch of the Router's session: the batch whose attempt it began (it is
      // written only then), and whether that batch had any output yet.
      const switches = new Map<number, { batch: number; early: boolean }>();
      const switchIn = (batch: number) => {
        const early = !all.some(({ placement }) => placement.byBatch === batch);
        switches.set(++seq, { batch, early });
        all.push({
          ...systemEvent(seq, ms(tick()), {
            event: 'session_switched',
            who: 'router',
            reason: 'requested',
            from: 1,
            to: 2,
          }),
          to: null,
          expects: null,
        });
      };
      for (let step = 0; step < 40; step += 1) {
        const roll = below(8);
        if (roll === 0) all.push(userSays(++seq, ms(tick()), `第 ${seq} 条`));
        else if (roll === 1) all.push(workerTaskOp(++seq, ms(tick()), 'builder', 'create_task', [`T${seq}`]));
        else if (roll === 2) all.push(userTalks(++seq, ms(tick()), 'builder', `第 ${seq} 句`, true));
        else if (current !== null && roll === 3) all.push(routerCall(++seq, ms(tick()), current, 'write_status', {}));
        // A turn takes the Router time: it ends past the millisecond its attempt began in.
        else if (current !== null && roll === 4) {
          clock += 1 + below(5);
          all.push(routerReply(++seq, ms(clock), current, '好'));
          current = null;
        } else if (current !== null && roll === 5) {
          // The batch ends with no output: the block stays open-ended below.
          clock += 1 + below(5);
          current = null;
        }
        // Tried again in a new session, before or after the batch had output, later than it was taken; the
        // user's words said while it stood stay waiting for the next batch.
        else if (current !== null && roll === 6) switchIn(current);
        if (current === null) {
          // pump: what waits becomes the next batch, taken now; the same transaction may record a switch.
          const waiting = all.filter((entry) => entry.expects !== null && entry.placement.inBatch === null);
          if (waiting.length > 0) {
            current = ++batches;
            created.set(current, ms(tick()));
            for (const entry of waiting) entry.placement = { ...entry.placement, inBatch: current };
            if (below(3) === 0) switchIn(current);
          }
        }
        const blocks = [...created].map(([n, at]) => summaryOf(all, n, n === current ? 'processing' : 'done', at));
        const now = drawn(threadView(all, blocks));
        // What waited and is now in a block stands for that block: taking a batch moves nothing either.
        const taken = (mark: string | number) => {
          const batch = all.find((entry) => entry.seq === mark)?.placement.inBatch;
          return batch ? `b${batch}` : mark;
        };
        const before = [...new Set(previous.map(taken))];
        const kept = now.filter((mark) => before.includes(mark));
        expect(kept, `seed ${seed} step ${step}`).toEqual(before.filter((mark) => now.includes(mark)));
        previous = now;
        // A switch written before its batch had output is drawn just above that block: between the two only
        // the block's other switches.
        for (const [mark, { batch, early }] of switches) {
          if (!early) continue;
          const own = now.indexOf(mark);
          const block = now.indexOf(`b${batch}`);
          const where = `seed ${seed} step ${step}: switch ${mark} of b${batch} in ${JSON.stringify(now)}`;
          expect(own, where).toBeLessThan(block);
          expect(
            now.slice(own + 1, block).every((other) => switches.get(other as number)?.batch === batch),
            where,
          ).toBe(true);
        }
      }
    }
  });
});

// A1 of the walkthrough fixes: the Router's switch of session goes with the batch it began, above its block.
const switchOf = (seq: number, when: string, who = 'router', to = 2): ThreadEntry => ({
  ...systemEvent(seq, when, { event: 'session_switched', who, reason: 'requested', from: to - 1, to }),
  to: null,
  expects: null,
});
const real = (millis: string) => `2026-12-14T07:53:48.${millis}Z`;

describe('threadView：Router 换会话的那一行画在它带来的那一批上面（走查修复 A1）', () => {
  it('live 上的那一次：输入 .682、取走 .686、换会话 .700，换会话那一行在块上面', () => {
    const entries = [
      userSays(13, real('682'), '接着做', 5),
      switchOf(14, real('700')),
      routerCall(15, real('900'), 5, 'write_status', {}),
      routerCall(16, real('950'), 5, 'write_status', {}),
      routerReply(17, real('990'), 5, '好了'),
    ];
    expect(drawn(threadView(entries, [summaryOf(entries, 5, 'done', real('686'))]))).toEqual([14, 'b5']);
  });

  it('和取走同一毫秒：结果不变', () => {
    const entries = [userSays(1, ms(10), '开始', 1), switchOf(2, ms(12)), routerReply(3, ms(20), 1, '好')];
    expect(drawn(threadView(entries, [summaryOf(entries, 1, 'done', ms(12))]))).toEqual([2, 'b1']);
  });

  it('Worker 换会话的那一行不受影响，照旧按时间', () => {
    const entries = [userSays(1, ms(10), '开始', 1), switchOf(2, ms(14), 'builder'), routerReply(3, ms(20), 1, '好')];
    expect(drawn(threadView(entries, [summaryOf(entries, 1, 'done', ms(10))]))).toEqual(['b1', 2]);
  });

  it('重试到一半才换、这一批已经有输出：画在块下面（有意的）', () => {
    const entries = [
      userSays(1, ms(10), '开始', 1),
      routerCall(2, ms(20), 1, 'write_status', {}),
      switchOf(3, ms(30)),
      routerReply(4, ms(40), 1, '好'),
    ];
    expect(drawn(threadView(entries, [summaryOf(entries, 1, 'done', ms(10))]))).toEqual(['b1', 3]);
  });

  it('前一块没有输出，后一块带着换会话：跟后一块', () => {
    const entries = [
      userSays(1, ms(10), '开始', 1),
      userSays(2, ms(20), '再来', 2),
      switchOf(3, ms(32)),
      routerReply(4, ms(40), 2, '好'),
    ];
    const blocks = [summaryOf(entries, 1, 'done', ms(10)), summaryOf(entries, 2, 'done', ms(30))];
    expect(drawn(threadView(entries, blocks))).toEqual(['b1', 3, 'b2']);
  });

  it('一批停住后用户又说了一句，再换会话重试：跟停住的那一块，不跟后来取走那句话的一块', () => {
    const entries = [
      userSays(1, ms(10), '开始', 1),
      userSays(2, ms(20), '顺便看看日志', 2),
      switchOf(3, ms(30)),
      routerReply(4, ms(40), 1, '好'),
      routerReply(5, ms(60), 2, '看了'),
    ];
    const blocks = [summaryOf(entries, 1, 'done', ms(10)), summaryOf(entries, 2, 'done', ms(50))];
    expect(drawn(threadView(entries, blocks))).toEqual([3, 'b1', 'b2']);
  });

  it('有输出后才换、后一块的话在它之前说的：不跟后一块（后一块在它之后才取走）', () => {
    const entries = [
      userSays(1, ms(10), '开始', 1),
      routerCall(2, ms(20), 1, 'write_status', {}),
      userSays(3, ms(25), '再来', 2),
      switchOf(4, ms(30)),
      workerTaskOp(5, ms(30), 'builder', 'create_task', ['T5']),
      routerReply(6, ms(40), 1, '好'),
      routerReply(7, ms(60), 2, '好'),
    ];
    const blocks = [summaryOf(entries, 1, 'done', ms(10)), summaryOf(entries, 2, 'done', ms(50))];
    expect(drawn(threadView(entries, blocks))).toEqual(['b1', 4, 5, 'b2']);
  });

  it('有输出后才换、更早一块没有输出：不跟那一块', () => {
    const entries = [
      userSays(1, ms(10), '开始', 1),
      userSays(2, ms(20), '再来', 2),
      routerCall(3, ms(30), 2, 'write_status', {}),
      switchOf(4, ms(40)),
      routerReply(5, ms(50), 2, '好'),
    ];
    const blocks = [summaryOf(entries, 1, 'done', ms(10)), summaryOf(entries, 2, 'done', ms(20))];
    expect(drawn(threadView(entries, blocks))).toEqual(['b1', 'b2', 4]);
  });

  it('相邻两块的位置相等：后一块的换会话不跑到前一块上面', () => {
    // Block 1 has no output and its batch was taken after 2 was written: both blocks stand past 2.
    const entries = [
      userSays(1, ms(10), '开始', 1),
      userSays(2, ms(10), '再来', 2),
      switchOf(3, ms(32)),
      routerReply(4, ms(40), 2, '好'),
    ];
    const blocks = [summaryOf(entries, 1, 'done', ms(10)), summaryOf(entries, 2, 'done', ms(30))];
    const view = threadView(entries, blocks);
    expect(view.flatMap((item) => (item.kind === 'block' ? [item.after] : []))).toEqual([2, 2]);
    expect(drawn(view)).toEqual(['b1', 3, 'b2']);
  });

  it('同一块换了两次、entries 倒着给：两行按先后都在块上面', () => {
    const entries = [
      userSays(1, ms(10), '开始', 1),
      switchOf(2, ms(14), 'router', 2),
      switchOf(3, ms(30), 'router', 3),
      routerReply(4, ms(40), 1, '好'),
    ];
    const blocks = [summaryOf(entries, 1, 'done', ms(10))];
    expect(drawn(threadView([...entries].reverse(), blocks))).toEqual([2, 3, 'b1']);
  });

  it('取走和换会话之间夹着别的记录、那一段没读到：缺页入口画在块下面', () => {
    const between = workerTaskOp(2, ms(12), 'builder', 'create_task', ['T2']);
    const all = [userSays(1, ms(10), '开始', 1), between, switchOf(3, ms(14)), routerReply(4, ms(20), 1, '好')];
    const blocks = [summaryOf(all, 1, 'done', ms(10))];
    expect(drawn(threadView(all, blocks))).toEqual([3, 'b1', 2]);
    const held = all.filter((entry) => entry !== between);
    expect(drawn(withGaps(threadView(held, blocks), [1]))).toEqual([3, 'b1', 'gap 1']);
  });
});

describe('threadView：一批只读到一部分时，标题不把读到的条数说成收到的', () => {
  // The real block 7: 120 inputs (#23–#142); the latest page held 37 of them, a page on 48.
  const batch = (count: number) => [
    { n: 7, state: 'done', inputs: { firstSeq: 23, count }, outputs: { firstSeq: 144 } },
  ];
  const said = (from: number, to: number) => span(from, to).map((seq) => userSays(seq, at(0), `第 ${seq} 条`, 7));
  const reply = routerReply(144, at(1), 7, '好了');
  const caption = (entries: ThreadEntry[], count: number) => {
    const [block] = threadView(entries, batch(count));
    return block?.kind === 'block' ? block.caption : undefined;
  };

  it('说总数和这里读到多少', () => {
    expect(caption([...said(106, 142), reply], 120)).toBe('收到 120 条消息，这里读到 37 条');
    expect(caption([...said(95, 142), reply], 120)).toBe('收到 120 条消息，这里读到 48 条');
    expect(caption([reply], 120)).toBe('收到 120 条消息，这里还没读到');
  });

  it('任意总数和读到的条数：没读全说总数，读全了按种类说，一条的批没有标题', () => {
    for (let total = 1; total <= 5; total += 1)
      for (let held = 0; held <= total; held += 1) {
        const got = caption([...said(1, held), reply], total);
        const where = `${held}/${total}`;
        if (total === 1) expect(got, where).toBeNull();
        else if (held === total) expect(got, where).toBe(`收到 ${total} 条用户消息`);
        else expect(got, where).toBe(`收到 ${total} 条消息，这里${held ? `读到 ${held} 条` : '还没读到'}`);
      }
  });
});

describe('带附件的话（API 92）', () => {
  it('没送出（dropped）的话不进「排着」，留在原处；还在送的照旧排着', () => {
    const held = userSays(1, at(0), '看这张图');
    held.placement = { ...held.placement, held: 'attachments', heldDetail: null };
    const dropped = userSays(2, at(1), '还有这个');
    dropped.placement = {
      ...dropped.placement,
      held: 'dropped',
      heldDetail: { kind: 'attachments_failed', code: 'invalid_request', at: at(2) },
    };
    const view = threadView([held, dropped], []);
    expect(
      view.map((item) => [
        item.kind,
        item.kind === 'queued' ? item.entries.map((e) => e.seq) : item.kind === 'between' ? item.entry.seq : null,
      ]),
    ).toEqual([
      ['between', 2],
      ['queued', [1]],
    ]);
  });

  it('附件没能放到设备上的系统记录说是哪个文件，不说页面上看不到的条目号', () => {
    const event = (file: string | null, worker?: string) =>
      ({
        ...userSays(3, at(3), ''),
        kind: 'system.event',
        from: 'system',
        to: null,
        expects: null,
        content: { event: 'attachment_delivery_failed', entry: 2, code: 'invalid_request', file, worker, message: 'x' },
      }) as unknown as ThreadEntry;
    expect(systemWords(event('a.png'))).toBe('a.png 没能放到设备上，带着它的那句话没有送出');
    expect(systemWords(event('a.png', 'notes'))).toBe('a.png 没能放到设备上，给 notes 的那句话没有送出');
    expect(systemWords(event(null))).toBe('附件没能放到设备上，带着它的那句话没有送出');
  });

  it('气泡下面：还在送、上次没送到的原因、没送出；平常什么都不写', () => {
    const words = (held: ThreadEntry['placement']['held'], heldDetail: ThreadEntry['placement']['heldDetail']) => {
      const entry = userSays(1, at(0), '看图');
      entry.placement = { ...entry.placement, held, heldDetail };
      return heldWords(entry);
    };
    expect(words(null, null)).toBeNull();
    expect(words('worker', null)).toEqual({ text: '正在等待送入 Worker 会话', tone: 'plain' });
    expect(words('dropped', { kind: 'worker_archived', code: 'worker_archived', at: at(2) })).toEqual({
      text: '没送出：Worker 已归档',
      tone: 'error',
    });
    expect(words('attachments', null)).toEqual({ text: '附件还在送', tone: 'plain' });
    expect(
      words('attachments', {
        kind: 'retrying',
        code: 'unreachable',
        at: at(1),
        tries: 2,
        file: 'a.png',
        message: 'the device is offline',
      }),
    ).toEqual({ text: '附件还在送。a.png 第 2 次没送到，因为设备离线', tone: 'plain' });
    expect(words('attachments', { kind: 'retrying', code: 'unreachable', at: at(1), tries: 1 })).toEqual({
      text: '附件还在送。第 1 次没送到，因为设备离线',
      tone: 'plain',
    });
    expect(
      words('dropped', {
        kind: 'attachments_failed',
        code: 'invalid_request',
        at: at(2),
        file: 'a.png',
        message: 'bad name',
      }),
    ).toEqual({ text: '没送出：a.png 没能放到设备上。要发就重发一次（报错：bad name）', tone: 'error' });
    expect(words('dropped', null)).toEqual({ text: '没送出：附件没能放到设备上。要发就重发一次', tone: 'error' });
  });

  it('送附件的常见原因说成中文，认不出的把原文放在句末', () => {
    const retrying = (code: string, message?: string) => {
      const entry = userSays(1, at(0), '看图');
      const detail = {
        kind: 'retrying' as const,
        code,
        at: at(1),
        tries: 1,
        file: 'a.png',
        ...(message ? { message } : {}),
      };
      entry.placement = { ...entry.placement, held: 'attachments', heldDetail: detail };
      return heldWords(entry)!.text;
    };
    const dropped = (code: string, message: string) => {
      const entry = userSays(1, at(0), '看图');
      const detail = { kind: 'attachments_failed' as const, code, at: at(1), file: 'drop.txt', message };
      entry.placement = { ...entry.placement, held: 'dropped', heldDetail: detail };
      return heldWords(entry)!.text;
    };
    expect(retrying('dispatcher_offline', 'dispatcher x is offline')).toBe(
      '附件还在送。a.png 第 1 次没送到，因为设备离线',
    );
    expect(retrying('command_timeout', 'no answer in 30 s')).toBe(
      '附件还在送。a.png 第 1 次没送到，因为设备没有按时答复',
    );
    expect(retrying('timeout', 'the deadline passed')).toBe('附件还在送。a.png 第 1 次没送到，因为设备没有按时答复');
    expect(retrying('shutting_down')).toBe('附件还在送。a.png 第 1 次没送到，因为设备上的 Dispatcher 正在退出');
    expect(retrying('weird_code')).toBe('附件还在送。a.png 第 1 次没送到（报错：weird_code）');
    const denied = "EACCES: permission denied, mkdir '/private/var/folders/3n/T/vibench-home/attachments/crd_1/cfl_1'";
    expect(dropped('internal_error', denied)).toBe(
      '没送出：drop.txt 没能放到设备上，因为设备上没有写入权限。要发就重发一次',
    );
    expect(dropped('internal_error', 'EPERM: operation not permitted, open x')).toBe(
      '没送出：drop.txt 没能放到设备上，因为设备上没有写入权限。要发就重发一次',
    );
    expect(dropped('internal_error', 'ENOSPC: no space left on device, write')).toBe(
      '没送出：drop.txt 没能放到设备上，因为设备的磁盘满了。要发就重发一次',
    );
    expect(dropped('checksum_mismatch', 'sha256 differs')).toBe(
      '没送出：drop.txt 没能放到设备上，因为送到设备上的文件和原文件对不上。要发就重发一次',
    );
    expect(dropped('internal_error', 'something odd')).toBe(
      '没送出：drop.txt 没能放到设备上。要发就重发一次（报错：something odd）',
    );
  });
});

describe('Router 停下之后又试过的那条记录：旧记录按时间配对（决定 9）', () => {
  const stopped = (seq: number, when: string, code = 'session_lost') =>
    ({
      ...userSays(seq, when, ''),
      kind: 'system.event',
      from: 'system',
      to: null,
      expects: null,
      content: { event: 'router_stopped', reason: { code } },
    }) as unknown as ThreadEntry;
  const attempt = (
    n: number,
    startedAt: string,
    endedAt: string | null,
    outcome: string | null,
    reason: string | null = null,
  ) => ({
    n,
    routerSession: n,
    via: n === 1 ? 'deliver' : 'replace',
    startedAt,
    endedAt,
    outcome,
    sawTurnEnd: false,
    reason,
    error: null,
  });
  const block = (attempts: ReturnType<typeof attempt>[], state = 'processing') =>
    blockSummary(1, state, { attempts, attemptCount: attempts.length });
  const idle = { state: 'idle', currentBlock: null };

  it('丢了之后有新的一次尝试：写成已重试', () => {
    const lost = stopped(5, at(2));
    const blocks = [
      block([attempt(1, at(0), at(2), 'failed', 'session_lost'), attempt(2, at(2), at(4), 'replied')], 'done'),
    ];
    expect([...retriedStops([lost], blocks, idle)]).toEqual([5]);
    expect(systemWords(lost, true)).toBe('Coordinator 停下了 · Coordinator 的进程没了 · 已重试');
  });

  it('自动的那次又丢了：真正停下的那条照原样', () => {
    const first = stopped(5, at(2));
    const second = stopped(7, at(5));
    const blocks = [
      block([attempt(1, at(0), at(2), 'failed', 'session_lost'), attempt(2, at(2), at(5), 'failed', 'session_lost')]),
    ];
    const retried = retriedStops([first, second], blocks, { state: 'stopped', currentBlock: 1 });
    expect([...retried]).toEqual([5]);
    expect(systemWords(second, retried.has(7))).toBe('Coordinator 停下了');
  });

  it('手动重试之后再丢：不分是程序还是人重试的，后面有尝试的都算已重试', () => {
    const entries = [stopped(5, at(2)), stopped(7, at(5)), stopped(9, at(8))];
    const blocks = [
      block([
        attempt(1, at(0), at(2), 'failed', 'session_lost'),
        attempt(2, at(2), at(5), 'failed', 'session_lost'),
        attempt(3, at(6), at(8), 'failed', 'session_lost'),
        attempt(4, at(8), null, null),
      ]),
    ];
    expect([...retriedStops(entries, blocks, { state: 'processing', currentBlock: 1 })].sort()).toEqual([5, 7, 9]);
  });

  it('块的摘要还没读到新的尝试，Router 已经在处理同一块：也算已自动重试', () => {
    const lost = stopped(5, at(2));
    const blocks = [block([attempt(1, at(0), at(2), 'failed', 'session_lost')])];
    expect([...retriedStops([lost], blocks, { state: 'processing', currentBlock: 1 })]).toEqual([5]);
    expect([...retriedStops([lost], blocks, { state: 'waiting', currentBlock: 1 })]).toEqual([5]);
    expect([...retriedStops([lost], blocks, { state: 'stopped', currentBlock: 1 })]).toEqual([]);
  });

  it('别的原因停下的、尝试没读全的、找不到对应尝试的：照原样', () => {
    const other = stopped(5, at(2), 'session_failed');
    const full = [
      block([attempt(1, at(0), at(2), 'failed', 'session_failed'), attempt(2, at(3), at(4), 'replied')], 'done'),
    ];
    expect([...retriedStops([other], full, idle)]).toEqual([]);
    const lost = stopped(5, at(2));
    const partial = [
      blockSummary(1, 'done', {
        attempts: [attempt(1, at(0), at(2), 'failed', 'session_lost'), attempt(2, at(2), at(4), 'replied')],
        attemptCount: 12,
      }),
    ];
    expect([...retriedStops([lost], partial, idle)]).toEqual([]);
    expect([...retriedStops([lost], [], idle)]).toEqual([]);
    expect(systemWords(lost)).toBe('Coordinator 停下了');
  });

  it('记录比尝试的结束晚几毫秒（两次取时间）：仍对得上', () => {
    const lost = stopped(5, new Date(Date.parse(at(2)) + 3).toISOString());
    const blocks = [
      block([attempt(1, at(0), at(2), 'failed', 'session_lost'), attempt(2, at(2), at(4), 'replied')], 'done'),
    ];
    expect([...retriedStops([lost], blocks, idle)]).toEqual([5]);
  });

  it('之前一块丢过、自动重试成功；后一块的尝试没读到时真正停下：不借前一块的尝试', () => {
    const earlier = stopped(5, at(2));
    const later = stopped(20, at(30));
    const blocks = [
      block([attempt(1, at(0), at(2), 'failed', 'session_lost'), attempt(2, at(2), at(4), 'replied')], 'done'),
    ];
    const router = { state: 'stopped', currentBlock: 2 };
    expect([...retriedStops([earlier, later], blocks, router)]).toEqual([5]);
    // The earlier record not loaded (paged out): the later one still finds nothing of its own.
    expect([...retriedStops([later], blocks, router)]).toEqual([]);
  });

  it('同一块连丢两次停下、摘要还停在第二次进行中：第二条不复用第一次尝试', () => {
    const first = stopped(5, at(2));
    const second = stopped(7, at(5));
    const blocks = [block([attempt(1, at(0), at(2), 'failed', 'session_lost'), attempt(2, at(2), null, null)])];
    const retried = retriedStops([second, first], blocks, { state: 'stopped', currentBlock: 1 });
    expect([...retried]).toEqual([5]);
    expect(systemWords(second, retried.has(7))).toBe('Coordinator 停下了');
  });
});

describe('router_stopped 带 batch 和 attempt 的记录（S5 起）', () => {
  const stopped = (seq: number, when: string, code: string, batch?: number, attempt?: number, errorCode?: string) =>
    ({
      ...userSays(seq, when, ''),
      kind: 'system.event',
      from: 'system',
      to: null,
      expects: null,
      content: {
        event: 'router_stopped',
        reason: { code, entry: 1, ...(errorCode && { errorCode }) },
        ...(batch !== undefined && { batch, attempt }),
      },
    }) as unknown as ThreadEntry;
  const attempt = (n: number, endedAt: string | null, outcome: string | null, reason: string | null = null) => ({
    n,
    routerSession: 1,
    via: n === 1 ? 'deliver' : 'replace',
    startedAt: at(0),
    endedAt,
    outcome,
    sawTurnEnd: false,
    reason,
    error: null,
  });
  const stoppedRouter = { state: 'stopped', currentBlock: 3 };

  it('不确定送到没有：尝试一分钟后才结束，对不上时间也认得出已重试', () => {
    // The attempt ended at the retry, a minute after the record: pairing by time would miss it.
    const record = stopped(5, at(2), 'uncertain', 3, 1);
    const blocks = [
      blockSummary(3, 'processing', {
        attempts: [attempt(1, at(3), 'uncertain', 'uncertain'), attempt(2, null, null)],
        attemptCount: 2,
      }),
    ];
    const retried = retriedStops([record], blocks, { state: 'processing', currentBlock: 3 });
    expect([...retried]).toEqual([5]);
    expect(systemWords(record, true)).toBe('Coordinator 停下了 · 不确定这一批有没有被处理 · 已重试');
  });

  it('同一块有编号更大的尝试才算；只读到前 10 次以后的尝试也能比', () => {
    const blocks = [
      blockSummary(3, 'processing', {
        attempts: [attempt(11, at(2), 'failed', 'turn_error'), attempt(12, at(4), 'failed', 'turn_error')],
        attemptCount: 12,
      }),
    ];
    const first = stopped(5, at(2), 'turn_error', 3, 11);
    const last = stopped(7, at(4), 'turn_error', 3, 12, 'overloaded_error');
    const retried = retriedStops([first, last], blocks, stoppedRouter);
    expect([...retried]).toEqual([5]);
    expect(systemWords(last, retried.has(7))).toBe('Coordinator 停下了 · overloaded_error');
  });

  it('块的摘要还没读到下一次，Router 已经回到这一块：算已重试；块没读到：照原样', () => {
    const record = stopped(5, at(2), 'turn_timeout', 3, 1);
    const behind = [
      blockSummary(3, 'processing', { attempts: [attempt(1, at(2), 'failed', 'turn_timeout')], attemptCount: 1 }),
    ];
    expect([...retriedStops([record], behind, { state: 'processing', currentBlock: 3 })]).toEqual([5]);
    expect([...retriedStops([record], behind, stoppedRouter)]).toEqual([]);
    expect([...retriedStops([record], [], { state: 'processing', currentBlock: 3 })]).toEqual([]);
  });
});

describe('systemWords：换会话（10a）', () => {
  const switched = (who: string, reason: string, to: number, usedTokens?: number) =>
    ({
      ...userSays(9, at(1), ''),
      kind: 'system.event',
      from: 'system',
      to: null,
      expects: null,
      content: { event: 'session_switched', who, reason, from: to - 1, to, usedTokens },
    }) as unknown as ThreadEntry;

  it('写明换前用量和旧会话缺少的工具', () => {
    expect(systemWords(switched('router', 'tokens', 3, 121234))).toBe(
      'Coordinator 第 2 条会话已用 121,234 token，自动换到第 3 条会话',
    );
    expect(systemWords(switched('router', 'recap', 2))).toContain('原会话没有回顾工具');
    expect(systemWords(switched('router', 'overview', 2))).toBe(
      'Coordinator 第 1 条会话，原会话没有 Overview 的工具，已为 /overview 换到第 2 条会话',
    );
  });

  it('Router 和 Worker 各写名字、第几条和四种原因', () => {
    expect(systemWords(switched('router', 'requested', 2))).toBe('Coordinator 换了一条会话（第 2 条）· 你要求的');
    expect(systemWords(switched('search-api', 'tokens', 3))).toBe('search-api 换了一条会话（第 3 条）· 上下文用得多了');
    expect(systemWords(switched('router', 'cache_expired', 4))).toBe(
      'Coordinator 换了一条会话（第 4 条）· 隔得久了，缓存已过期',
    );
    expect(systemWords(switched('helper', 'dead', 2))).toBe('helper 换了一条会话（第 2 条）· 原来那条会话不能用了');
  });
});

describe('in-project 的 Router 调内置工具（10a）', () => {
  const builtin = (seq: number, byBatch: number | null, tool: string, args: Record<string, string>) =>
    ({
      ...routerCall(seq, at(1), byBatch ?? 0, tool, {}),
      placement: { ...routerCall(seq, at(1), byBatch ?? 0, tool, {}).placement, byBatch },
      content: { tool, builtin: true, args, at: at(1), item: seq },
    }) as unknown as ThreadEntry;

  it('块里和 Coordinator 工具一样成行，文字是工具名加各个参数的值', () => {
    const [block] = threadView(
      [
        userSays(1, at(0), '看看 a.ts', 1),
        builtin(2, 1, 'Read', { file_path: 'src/a.ts' }),
        builtin(3, 1, 'Bash', { command: 'git log --oneline' }),
        routerCall(4, at(1), 1, 'write_status', {}),
      ],
      [{ n: 1, state: 'processing' }],
    );
    if (block?.kind !== 'block') throw new Error('not a block');
    const row = block.actions[0];
    expect(row?.kind === 'tools' && row.labels).toEqual(['Read src/a.ts', 'Bash git log --oneline', 'write_status']);
  });

  it('不属于任何一块的那条在块和块之间，文字一样', () => {
    const entry = builtin(5, null, 'Grep', { pattern: 'TODO', path: 'src' });
    const view = threadView([entry], []);
    expect(view).toEqual([{ kind: 'between', entry }]);
    expect(toolLabel(entry)).toBe('Grep TODO src');
    // An Artifact's ID is written in full, one kept from before versions too.
    expect(toolLabel(routerCall(2, at(1), 1, 'open_flag', {}, ['F1', 'A58', 'A5-2', 'E:4']))).toBe(
      'open_flag F1 A58-1 A5-2',
    );
  });

  it('固定种子：处理中只合并本次会话当前回合的内置调用，尝试失败后保留原归属', () => {
    const next = rng(1234);
    const session = { who: 'router', n: 2, id: 'as_current' };
    const attempt = { n: 1, routerSession: 2, startedAt: at(1), endedAt: null, outcome: null, reason: null };
    const block = { n: 3, state: 'processing', attempts: [attempt] };
    const bash = (seq: number) => ({ ...builtin(seq, null, 'Bash', { command: `echo ${seq}` }), session, turn: 4 });
    const outside = [
      { ...bash(2), session: { ...session, n: 1, id: 'as_old' } },
      { ...bash(3), turn: 3 },
      { ...routerCall(4, at(1), null, 'read_status', {}), session, turn: 4 },
    ];
    for (let i = 0; i < 50; i++) {
      const calls = Array.from({ length: 1 + Math.floor(next() * 10) }, (_, j) => {
        const seq = 5 + j;
        return j === 0 || next() < 0.5
          ? bash(seq)
          : { ...routerCall(seq, at(1), 3, 'write_status', {}), session, turn: 4 };
      });
      const entries = [userSays(1, at(0), '继续', 3), ...outside, ...calls];
      const view = threadView([...entries].reverse(), [block]);
      expect(drawn(view)).toEqual(['b3', 2, 3, 4]);
      const first = view[0];
      if (first?.kind !== 'block') throw new Error('not a block');
      expect(first.actions).toMatchObject([{ kind: 'tools', labels: calls.map(toolLabel) }]);
      // No speculative placement in the cache or after the attempt closes without credit.
      const stopped = { ...block, attempts: [{ ...attempt, endedAt: at(2), outcome: 'failed' }] };
      expect(drawn(threadView(entries, [stopped]))).toContain(5);
    }
  });
});

describe('systemWords：时钟的记录（10b）', () => {
  const clock = (content: object) =>
    systemEvent(20, at(30), content as Parameters<typeof systemEvent>[2], 3) as ThreadEntry;
  const stall = {
    event: 'worker_stalled',
    worker: 'search-api',
    session: 1,
    count: 1,
    lastOutputAt: at(15),
    activity: 'Bash ssh node.ts sqlite3 --version',
    usedTokens: null,
    tasks: ['T3'],
    backgroundOnly: false,
  };

  const due = (texts: string[]) =>
    clock({ event: 'reminder_due', reminders: texts.map((text, i) => ({ id: `R${i + 1}`, text, dueAt: at(30) })) });

  it('提醒到点：一个一行的写那句话、折行不截；几个或多行的写个数，每个的全文在下面', () => {
    expect(systemWords(due(['看 CI 跑完没有']))).toBe('提醒到点：看 CI 跑完没有');
    expect(systemWraps(due(['看 CI 跑完没有']))).toBe(true);
    expect(systemDetail(due(['看 CI 跑完没有']))).toEqual([]);
    // Review B4: the second line holds the condition; the Router gets it, so does the page.
    const lines = due(['发布前核对 CI\n只检查，不发布']);
    expect(systemWords(lines)).toBe('提醒到点');
    expect(systemDetail(lines)).toEqual(['发布前核对 CI\n只检查，不发布']);
    const two = due(['看 CI 跑完没有\n跑完了就合并', '问一下 review']);
    expect(systemWords(two)).toBe('2 个提醒到点');
    expect(systemDetail(two)).toEqual(['看 CI 跑完没有\n跑完了就合并', '问一下 review']);
    // Review B4: how much of one line reads whole is the page's width, not a count of characters.
    const long = '把'.repeat(60);
    expect(systemWords(due([long]))).toBe(`提醒到点：${long}`);
    expect(systemDetail(due([long]))).toEqual([]);
    // The other records keep their one line; their words are the program's.
    expect(systemWraps(clock({ ...stall, line: 'silent', since: at(15) }))).toBe(false);
  });

  it('预览截过的记录不把剩下的个数当总数（审阅 B5）', () => {
    const cut = { ...due(['一', '二', '三']), truncated: true };
    expect(systemWords(cut)).toBe('至少 3 个提醒到点');
    expect(systemDetail(cut)).toEqual(['一', '二', '三']);
    const quiet = {
      ...clock({ event: 'quiet', count: 1, tasks: [{ id: 'T3', status: 'doing' }], workers: [] }),
      truncated: true,
    };
    expect(systemWords(quiet)).toBe('没人在工作，至少还有 1 个 Task 没做完');
  });

  it('停滞：两道线各一种说法，从线的起点算到记下的时候；有那一步就接着写', () => {
    expect(systemWords(clock({ ...stall, line: 'silent', since: at(15) }))).toBe(
      'search-api 停滞：15 分钟没有输出，在做 Bash ssh node.ts sqlite3 --version',
    );
    expect(systemWords(clock({ ...stall, line: 'turn', since: at(0), activity: null }))).toBe(
      'search-api 这一轮已经跑了 30 分钟，15 分钟前还有输出',
    );
  });

  it('回合已结束、只剩后台任务时，两道线都说在等后台任务，从回合结束算起，不说停滞（T61）', () => {
    for (const line of ['silent', 'turn'])
      expect(systemWords(clock({ ...stall, line, since: at(15), backgroundOnly: true }))).toBe(
        'search-api 在等后台任务，回合已结束 15 分钟',
      );
  });

  it('等后台任务时只显示可见的描述', () => {
    const backgroundTaskDetails = [{ description: 'Run tests' }, { description: null }];
    expect(systemWords(clock({ ...stall, since: at(15), backgroundOnly: true, backgroundTaskDetails }))).toBe(
      'search-api 在等后台任务，回合已结束 15 分钟：Run tests',
    );
  });

  it('让它检查后台任务：写第几次、最老的跑了多久，算到记下的时候', () => {
    const check = (count: number, oldest: number) =>
      systemWords(
        clock({
          event: 'worker_wait_check',
          worker: 'search-api',
          session: 1,
          count,
          oldestSince: at(oldest),
          tasks: ['T3'],
          backgroundTaskDetails: [{ description: 'Run tests', startedAt: at(oldest), timedOut: false }],
        }),
      );
    expect(check(1, 10)).toBe('已让 search-api 检查后台任务（第 1 次，最老的已运行 20 分钟）');
    expect(check(3, -50)).toBe('已让 search-api 检查后台任务（第 3 次，最老的已运行 1 小时 20 分）');
  });

  it('Task 检查：写哪几个、其中最短的多久没人在做', () => {
    const checked = (id: string, since: number) => ({
      id,
      status: 'doing',
      since: at(since),
      count: 1,
      workers: [],
      assigned: false,
      dependsOn: [],
    });
    const words = (...tasks: ReturnType<typeof checked>[]) => systemWords(clock({ event: 'task_check', tasks }));
    expect(words(checked('T201', 9))).toBe('Task 检查：T201 超过 21 分钟没人在做，已让 Coordinator 看一下');
    expect(words(checked('T201', -50), checked('T238', 10))).toBe(
      'Task 检查：T201、T238 超过 20 分钟没人在做，已让 Coordinator 看一下',
    );
    expect(words(checked('T5', -65))).toBe('Task 检查：T5 超过 1 小时 35 分没人在做，已让 Coordinator 看一下');
  });

  it('Flag 检查：没更新的和 Task 都结束了的分开写，两样都占的只写没更新', () => {
    const flag = (id: string, stale: boolean, finished: { id: string; status: string }[] = []) => ({
      id,
      openedAt: at(-600),
      updatedAt: at(-500),
      stale,
      finished,
    });
    const done = [{ id: 'T1', status: 'done' }];
    const words = (everyMs: number, ...flags: ReturnType<typeof flag>[]) =>
      systemWords(clock({ event: 'flag_check', everyMs, flags }));
    const HOUR = 3_600_000;
    expect(words(3 * HOUR, flag('F15', true, done), flag('F6', true))).toBe(
      'Flag 检查：F15、F6 在工作时段里有 3 小时没更新，已让 Coordinator 看一下',
    );
    expect(words(1.5 * HOUR, flag('F6', true), flag('F2', false, done))).toBe(
      'Flag 检查：F6 在工作时段里有 1 小时 30 分没更新，F2 关联的 Task 都结束了，已让 Coordinator 看一下',
    );
    expect(words(3 * HOUR, flag('F2', false, done), flag('F3', false, done))).toBe(
      'Flag 检查：F2、F3 关联的 Task 都结束了，已让 Coordinator 看一下',
    );
  });

  it('文件检查：写哪几份、过了多少工作时间；很多份时写前几份和一共多少', () => {
    const file = (n: number) => ({ id: `A${n}-1`, page: null, task: null, submittedAt: at(-600), dealt: null });
    const HOUR = 3_600_000;
    const words = (everyMs: number, ...numbers: number[]) =>
      systemWords(clock({ event: 'file_check', everyMs, files: numbers.map(file) }));
    expect(words(HOUR, 124, 9)).toBe(
      '文件检查：A124-1、A9-1 交给你超过 1 个工作小时还没打开过，已让 Coordinator 看一下',
    );
    expect(words(3 * HOUR, 7)).toBe('文件检查：A7-1 交给你超过 3 个工作小时还没打开过，已让 Coordinator 看一下');
    expect(words(HOUR / 2, 7)).toBe('文件检查：A7-1 交给你超过 30 分钟工作时间还没打开过，已让 Coordinator 看一下');
    expect(words(1.5 * HOUR, 7)).toBe(
      '文件检查：A7-1 交给你超过 1 小时 30 分工作时间还没打开过，已让 Coordinator 看一下',
    );
    expect(words(HOUR, 1, 2, 3, 4, 5, 6)).toContain('文件检查：A1-1、A2-1、A3-1、A4-1、A5-1、A6-1 交给你超过');
    // A night of work on its own hands in dozens.
    expect(words(HOUR, 1, 2, 3, 4, 5, 6, 7)).toBe(
      '文件检查：A1-1、A2-1、A3-1、A4-1、A5-1 等 7 份文件交给你超过 1 个工作小时还没打开过，已让 Coordinator 看一下',
    );
    // Three files fill the line before it says what about them.
    expect(systemWraps(clock({ event: 'file_check', everyMs: HOUR, files: [file(7)] }))).toBe(true);
  });

  it('额度提醒：哪种额度、还剩多少、线和重置时间，下面是配置里写的要求；恢复和开关各一行', () => {
    const resets = new Date(2026, 11, 25, 9, 0).toISOString();
    const instructions = '不再用 Opus 开新的 Worker。\n\n  develop 把 astra 放在第一位。\n';
    const alert = (fields: object = {}) =>
      clock({
        event: 'quota_alert',
        agent: 'claude',
        window: 'seven_day',
        left: 4,
        below: 5,
        resetsAt: resets,
        instructions,
        ...fields,
      });
    expect(systemWords(alert())).toBe(
      '额度提醒：Claude 的 7 天额度还剩 4%（低于 5%），12 月 25 日 09:00 重置。已把配置里的要求告诉 Coordinator',
    );
    expect(systemDetail(alert())).toEqual([instructions]);
    expect(systemWraps(alert())).toBe(true);
    // A model's own quota, another Agent's, and one whose reset is not known.
    expect(systemWords(alert({ window: 'seven_day_overage_included', left: 0 }))).toBe(
      '额度提醒：Claude 的「7 天 · Fable」额度还剩 0%（低于 5%），12 月 25 日 09:00 重置。已把配置里的要求告诉 Coordinator',
    );
    expect(systemWords(alert({ agent: 'codex', window: 'codex:10080', resetsAt: null }))).toBe(
      '额度提醒：Codex 的 7 天额度还剩 4%（低于 5%）。已把配置里的要求告诉 Coordinator',
    );
    const recovered = clock({
      event: 'quota_recovered',
      agent: 'claude',
      window: 'seven_day',
      below: 5,
      alertSeq: 12,
    });
    expect(systemWords(recovered)).toBe('Claude 的 7 天额度已重置，已告诉 Coordinator 可以恢复原来的模型');
    expect(systemDetail(recovered)).toEqual([]);
    const switched = (on: boolean) => clock({ event: 'quota_alerts_switched', on, by: 'user', inForce: [] });
    expect(systemWords(switched(false))).toBe('你关闭了额度提醒');
    expect(systemWords(switched(true))).toBe('你打开了额度提醒');
  });

  it('worktree：回收了、没回收、没接回来各一行，写多久没人用、为什么，长了换行', () => {
    const place = {
      name: 'announce',
      path: '/Users/me/.vibench/worktrees/vibench/announce',
      branch: 'vibench/announce',
      target: 'master',
    };
    const since = (days: number, hours = 0) => new Date(Date.parse(clock({}).at) - (days * 24 + hours) * 3_600_000).toISOString();
    const recycled = (fields: object) =>
      clock({ event: 'worktree_recycled', ...place, branchDeleted: true, preservedPath: null, since: since(7, 1), ...fields });
    expect(systemWords(recycled({}))).toBe('worktree announce 有 7 天没人用，已合入 master，系统回收了它');
    expect(systemWords(recycled({ since: since(0, 12), preservedPath: '/Users/me/.vibench/preserved/announce' }))).toBe(
      'worktree announce 有 12 小时没人用，已合入 master，系统回收了它。里面的 tmp/ 存到了 ~/.vibench/preserved/announce',
    );
    const seen = { exists: true, branchExists: true, ahead: 3, dirty: 2, integrated: false };
    const idle = (fields: object) =>
      clock({ event: 'worktree_idle', ...place, since: since(9), seen: { ...seen, ...fields } });
    expect(systemWords(idle({}))).toBe(
      'worktree announce 有 9 天没人用，3 个提交还没合入 master、2 个文件没提交，系统没有回收，已让 Coordinator 处理',
    );
    expect(systemWords(idle({ ahead: 0 }))).toBe(
      'worktree announce 有 9 天没人用，2 个文件没提交，系统没有回收，已让 Coordinator 处理',
    );
    expect(systemWords(idle({ ahead: null, dirty: null, integrated: null }))).toBe(
      'worktree announce 有 9 天没人用，没能确认它已合入 master，系统没有回收，已让 Coordinator 处理',
    );
    const lost = clock({
      event: 'worktree_restore_failed',
      name: 'announce',
      path: place.path,
      workers: ['coder', 'checker'],
      problem: '分支 vibench/announce 已经开在另一个目录里',
    });
    expect(systemWords(lost)).toBe(
      'worktree announce 没能在原处（~/.vibench/worktrees/vibench/announce）接回来，coder、checker 的会话开不了，已让 Coordinator 处理：分支 vibench/announce 已经开在另一个目录里',
    );
    for (const entry of [recycled({}), idle({}), lost]) expect(systemWraps(entry)).toBe(true);
  });

  it('自己的 Guidelines 每次改动写是哪一条，改之前和去掉的原文都在', () => {
    const changed = (changes: object[]) =>
      clock({ event: 'guidelines_changed', by: 'user', lines: [], changes } as never);
    const text = '界面改动先给我看截图';
    const added = changed([{ kind: 'added', n: 3, text }]);
    expect(systemWords(added)).toBe(`Guidelines 加了 1 条：${text}`);
    expect(systemDetail(added)).toEqual([]);
    expect(systemWraps(added)).toBe(true);
    const edited = changed([{ kind: 'changed', n: 2, text, from: '先问我' }]);
    expect(systemWords(edited)).toBe(`Guidelines 改了第 2 条：${text}`);
    expect(systemDetail(edited)).toEqual(['原来是：先问我']);
    const several = [{ kind: 'removed', n: 1, text }, { kind: 'added', n: 4, text: '乙' }];
    expect(systemWords(changed(several))).toBe(`Guidelines 去掉了 1 条：${text}；加了 1 条：乙`);
    // A kind of a later version, and a preview that lost them.
    expect(systemWords(changed([{ kind: 'moved', n: 1, text }]))).toBe('Guidelines 改过了');
    expect(systemWords(changed([]))).toBe('Guidelines 改过了');
  });

  it('空闲写名字和多久，没人在工作写还有几个 Task 没做完', () => {
    expect(systemWords(clock({ event: 'conversation_idle', worker: 'notes', since: at(20), tasks: [] }))).toBe(
      'notes 等你继续说话或交回，已空闲 10 分钟',
    );
    expect(systemWords(clock({ event: 'worker_idle', worker: 'search-index', since: at(20), tasks: [] }))).toBe(
      'search-index 空闲 10 分钟',
    );
    const quiet = clock({
      event: 'quiet',
      count: 2,
      tasks: [
        { id: 'T3', status: 'doing' },
        { id: 'T4', status: 'todo' },
        { id: 'T5', status: 'todo' },
      ],
      workers: [],
    });
    expect(systemWords(quiet)).toBe('没人在工作，还有 3 个 Task 没做完');
    const shelved = { ...quiet, content: { ...quiet.content, shelved: [{ id: 'A3-2', task: 'T5' }] } } as ThreadEntry;
    expect(systemWords(shelved)).toBe('没人在工作，还有 3 个 Task 没做完，你搁置了 A3-2');
  });
});

describe('直接谈和 @名字（直通这一批）', () => {
  const hiddenReply = (seq: number, minute: number) => ({
    ...workerReply(seq, at(minute), 'builder', '看过了'),
    expects: null,
  });

  it('会话里说的话不逐条画：开头那一句画成一行「开始直接谈」，之后说的和只由它引起的回合都不画', () => {
    const opening = userTalks(1, at(0), 'builder', '先看看日志', true);
    const view = threadView(
      [opening, hiddenReply(2, 1), userTalks(3, at(2), 'builder', '再看看配置'), hiddenReply(4, 3)],
      [],
    );
    expect(view).toEqual([{ kind: 'talk', entry: opening, worker: 'builder', session: null }]);
    expect(talkWords('builder')).toBe('你开始和 builder 直接谈');
  });

  it('「看这段对话」带着那句话实际进的会话：之后换了会话，点进去还是原来那条（审阅 B B2）', () => {
    const opening = userTalks(1, at(0), 'builder', '先看看日志', true, { n: 1, id: 'as_b1' });
    expect(threadView([opening], [])).toEqual([{ kind: 'talk', entry: opening, worker: 'builder', session: 1 }]);
    // The opening words themselves switched it: the session they went into is the new one.
    const switched = userTalks(2, at(1), 'builder', '换个思路', true, { n: 2, id: 'as_b2' });
    expect(threadView([switched], [])).toEqual([{ kind: 'talk', entry: switched, worker: 'builder', session: 2 }]);
  });

  it('隔着别的块和记录也按先后排；一条只给参考、在块里的 Worker 回复照常', () => {
    const view = threadView(
      [
        userSays(1, at(0), '开始', 1),
        routerReply(2, at(1), 1, '好'),
        userTalks(3, at(2), 'builder', '你好', true),
        hiddenReply(4, 3),
        workerReply(5, at(4), 'builder', '做完了', { inBatch: 2 }),
      ],
      [blockSummary(1, 'done'), blockSummary(2, 'processing')],
    );
    expect(view.map((item) => (item.kind === 'block' ? `b${item.n}` : item.kind))).toEqual(['b1', 'talk', 'b2']);
  });

  it('countWords 不算会话里说的话和只由它引起的回合', () => {
    expect(
      countWords([
        userSays(1, at(0), '开始'),
        userTalks(2, at(1), 'builder', '你好', true),
        hiddenReply(3, 2),
        workerReply(4, at(3), 'builder', '做完了'),
      ]),
    ).toBe('1 条 Worker 消息，1 条用户消息');
  });

  it('@名字 的话照常是一个气泡、排着等 Router；气泡下方写直接发给了谁，给 Router 的和会话里说的不写', () => {
    const mention = userMentions(1, at(0), 'builder', '@builder 先停一下');
    expect(threadView([mention], [])).toEqual([{ kind: 'queued', entries: [mention] }]);
    expect(sentDirectTo(mention)).toBe('builder');
    expect(sentDirectTo(userSays(2, at(1), '给 Router'))).toBeNull();
    expect(sentDirectTo(userTalks(3, at(2), 'builder', '会话里', true))).toBeNull();
    expect(sentDirectTo(workerReply(4, at(3), 'builder', '回复'))).toBeNull();
  });

  it('systemWords：交回、重新启用、打断、取消替它问的问题', () => {
    expect(sentDirectTo({ ...userTalks(1, at(0), 'builder', '公开'), expects: 'info' })).toBe('builder');
    expect(systemWords(systemEvent(1, at(0), { event: 'taken_over', worker: 'builder' }))).toBe('你接管了 builder');
    expect(systemWords(systemEvent(1, at(0), { event: 'handed_back', worker: 'builder', summary: false }))).toBe(
      '你交回了 builder，没有写总结',
    );
    expect(systemWords(systemEvent(1, at(0), { event: 'handed_back', worker: 'builder' }))).toBe(
      '你交回了 builder，请它写总结',
    );
    expect(systemWords(systemEvent(2, at(0), { event: 'worker_reactivated', worker: 'builder' }))).toBe(
      '你重新启用了 builder',
    );
    // The record is of the request: the turn may end on its own before the interrupt reaches it (审阅 B B3).
    expect(systemWords(systemEvent(3, at(0), { event: 'interrupt_requested', worker: 'builder' }))).toBe(
      '你请求打断 builder',
    );
    expect(
      systemWords(systemEvent(4, at(0), { event: 'questions_cancelled', worker: 'builder', questions: ['Q3', 'Q4'] })),
    ).toBe('你直接对 builder 说了话，替它问的 Q3、Q4 已取消');
    // The page does not name the Router: the reminder is told as what it is about.
    expect(systemWords(systemEvent(5, at(0), { event: 'proposal_reminder' }, null, ['Q5', 'Q6']))).toBe(
      'Worker 提的 Q5、Q6 还没发给你，已提醒 Coordinator 处理',
    );
    const files = [
      { id: 'A33-1', why: 'for_user' as const },
      { id: 'A34-1', why: 'revised' as const },
    ];
    expect(systemWords(systemEvent(6, at(0), { event: 'review_reminder', files }))).toBe(
      'A33-1、A34-1 还没请你审阅，已提醒 Coordinator 处理',
    );
    expect(systemWords(systemEvent(8, at(0), { event: 'flag_reminder' }, null, ['F13']))).toBe(
      'F13 你报告了已处理，已提醒 Coordinator 确认',
    );
    expect(systemWords(systemEvent(9, at(0), { event: 'flag_reminder' }, null, ['F13', 'F15']))).toBe(
      'F13、F15 你报告了已处理，已提醒 Coordinator 确认',
    );
    // What stood in its place until API 178: nothing writes it now, the old Threads have it.
    expect(systemWords(systemEvent(7, at(0), { event: 'approval_reminder' }, null, ['A7-2', 'A8-1']))).toBe(
      'A7-2、A8-1 还没请你审阅，已提醒 Coordinator 处理',
    );
  });
});

it('重新读取了配置：取消了哪些改动，写名字不写路径', () => {
  const changed = (dropped: string[]) =>
    systemWords(systemEvent(5, at(0), { event: 'preference_changed', preference: {} as never, dropped }));
  expect(changed([])).toBe('配置已更新');
  expect(changed(['roles.develop', 'router.readProject'])).toBe(
    '配置已更新，取消了这些改动：读项目、Roles 里的 develop',
  );
});

describe('「你要求给 Coordinator 换一条会话」（走查修复 A2，API 113）', () => {
  const requestOf = (seq: number, when: string): ThreadEntry => ({
    ...systemEvent(seq, when, { event: 'switch_requested', who: 'router' }),
    to: null,
    expects: null,
  });
  const waiting = { switchRequested: true, open: true, atEnd: true };

  it('换模型只给最后一条加生效时间', () => {
    const model = { agent: 'claude', model: 'sonnet', effort: 'high' } as const;
    const a = systemEvent(3, at(1), { event: 'switch_requested', who: 'router', model });
    const b = systemEvent(4, at(2), { event: 'switch_requested', who: 'router', model, followsFile: true });
    expect(pendingSwitchRequest([a, b], waiting)).toBe(4);
    expect(systemWords(a)).toMatch(/换成 .*sonnet.*high$/i);
    expect(systemWords(b, false, true)).toMatch(/换回配置文件里的 .*high · 下一批话生效/);
  });

  it('换成 Pi 的模型写明是 Pi', () => {
    const model = { agent: 'pi', model: 'anthropic/claude-opus-5-6', effort: 'high' } as const;
    expect(systemWords(systemEvent(3, at(1), { event: 'switch_requested', who: 'router', model }))).toBe(
      '你把 Coordinator 的模型换成 Pi · anthropic/claude-opus-5-6 · high',
    );
  });

  it('记录本身一句；要求还没生效时接「· 下一批话生效」', () => {
    expect(systemWords(requestOf(9, at(1)))).toBe('你要求给 Coordinator 换一条会话');
    expect(systemWords(requestOf(9, at(1)), false, true)).toBe('你要求给 Coordinator 换一条会话 · 下一批话生效');
  });

  it('要求还在、Coordinator 开着、读到了末尾、是最后一条：带后半句；缺任何一条都不带', () => {
    const entries = [
      requestOf(3, at(1)),
      userSays(4, at(2), '接着', 2),
      requestOf(7, at(3)),
      routerReply(8, at(4), 2, '好'),
    ];
    // entries come in any order; the last is the one with the highest seq.
    expect(pendingSwitchRequest([...entries].reverse(), waiting)).toBe(7);
    expect(pendingSwitchRequest(entries, { ...waiting, switchRequested: false })).toBeNull();
    expect(pendingSwitchRequest(entries, { ...waiting, open: false })).toBeNull();
    // A page of history only: the last one held may be an old request that took effect long ago.
    expect(pendingSwitchRequest(entries, { ...waiting, atEnd: false })).toBeNull();
    expect(pendingSwitchRequest([userSays(4, at(2), '接着', 2)], waiting)).toBeNull();
  });

  it('后面已经有 Router 换会话记录的要求不带后半句；Worker 换会话不算（审阅 P2-02）', () => {
    // Switched once; later a retry in a new session failed: the request still stands, no new record.
    const entries = [
      requestOf(3, at(1)),
      userSays(4, at(2), '接着', 2),
      switchOf(5, at(2)),
      routerReply(6, at(3), 2, '好'),
    ];
    expect(pendingSwitchRequest(entries, waiting)).toBeNull();
    expect(pendingSwitchRequest([...entries].reverse(), waiting)).toBeNull();
    // A Worker's switch says nothing of the Router's request.
    expect(pendingSwitchRequest([requestOf(3, at(1)), switchOf(4, at(2), 'builder')], waiting)).toBe(3);
    // Asked again after the switch: the new one waits.
    expect(pendingSwitchRequest([...entries, requestOf(7, at(4))], waiting)).toBe(7);
  });

  it('要求换会话后说一句话：依次是「你要求换」、「Coordinator 换了一条会话」、这一批', () => {
    const entries = [
      userSays(11, ms(1), '开始', 5),
      routerReply(12, ms(5), 5, '好'),
      requestOf(13, ms(100)),
      userSays(14, ms(200), '接着做', 6),
      switchOf(15, ms(214)),
      routerCall(16, ms(300), 6, 'write_status', {}),
      routerReply(17, ms(400), 6, '好了'),
    ];
    const blocks = [summaryOf(entries, 5, 'done', ms(1)), summaryOf(entries, 6, 'done', ms(200))];
    expect(drawn(threadView(entries, blocks))).toEqual(['b5', 13, 15, 'b6']);
  });

  it('Router 正在处理一批时点的：画在这一批下面', () => {
    const entries = [
      userSays(1, ms(10), '开始', 1),
      routerCall(2, ms(20), 1, 'write_status', {}),
      requestOf(3, ms(30)),
      routerReply(4, ms(40), 1, '好'),
    ];
    expect(drawn(threadView(entries, [summaryOf(entries, 1, 'done', ms(10))]))).toEqual(['b1', 3]);
    // Clicked before the batch had any output: still under it.
    const early = [userSays(1, ms(10), '开始', 1), requestOf(2, ms(15)), routerReply(3, ms(40), 1, '好')];
    expect(drawn(threadView(early, [summaryOf(early, 1, 'done', ms(10))]))).toEqual(['b1', 2]);
  });

  it('处理中、已有排着的话时点的：画在「排着」下面；那句话成批以后在新会话那批上面（审阅 P2-01）', () => {
    const asked = [userSays(1, ms(10), '开始', 1), userSays(2, ms(20), '再加一个 CLI'), requestOf(3, ms(30))];
    expect(drawn(threadView(asked, [summaryOf(asked, 1, 'processing', ms(10))]))).toEqual(['b1', 2, 3]);
    expect(drawn(threadView([...asked].reverse(), [summaryOf(asked, 1, 'processing', ms(10))]))).toEqual(['b1', 2, 3]);
    // Block 1 ends; the waiting words become block 2, in the new session.
    const later = [
      userSays(1, ms(10), '开始', 1),
      userSays(2, ms(20), '再加一个 CLI', 2),
      requestOf(3, ms(30)),
      routerReply(4, ms(40), 1, '好'),
      switchOf(5, ms(64)),
      routerReply(6, ms(80), 2, '加上了'),
    ];
    const blocks = [summaryOf(later, 1, 'done', ms(10)), summaryOf(later, 2, 'done', ms(50))];
    expect(drawn(threadView(later, blocks))).toEqual(['b1', 3, 5, 'b2']);
    // Said before the words that wait: above them, where it was.
    const first = [userSays(1, ms(10), '开始', 1), requestOf(2, ms(20)), userSays(3, ms(30), '再加一个 CLI')];
    expect(drawn(threadView(first, [summaryOf(first, 1, 'processing', ms(10))]))).toEqual(['b1', 2, 3]);
    // Other records of the system stay above the queued words, as before.
    const other = [userSays(1, ms(10), '开始', 1), userSays(2, ms(20), '再加一个 CLI'), switchOf(3, ms(30), 'builder')];
    expect(drawn(threadView(other, [summaryOf(other, 1, 'processing', ms(10))]))).toEqual(['b1', 3, 2]);
    // One the Router's switch already answered (a retry in a new session since) is not the end any more.
    const answered = [...asked, switchOf(4, ms(40))];
    expect(drawn(threadView(answered, [summaryOf(answered, 1, 'processing', ms(10))]))).toEqual([4, 'b1', 3, 2]);
  });
});

describe('用户打断的那一轮', () => {
  const T = '2026-12-03T07:00:00.000Z';
  const stopped = (seq: number, batch: number, fields: { left?: number[]; words?: number[] } = {}, inBatch: number | null = null) =>
    systemEvent(seq, T, { event: 'router_interrupted', batch, words: [1], calls: [], left: [], ...fields }, inBatch);
  const blockAt = (items: ThreadItem[], n: number) => {
    const block = items.find((item) => item.kind === 'block' && item.n === n);
    if (block?.kind !== 'block') throw new Error(`no block ${n}`);
    return block;
  };

  it('那一块末尾说发给了谁、还有几条会接着处理；记录自己不成行，也不算进排着的', () => {
    const items = threadView(
      [
        userSays(1, T, '每次发布都重建索引', 1),
        workerReply(2, T, 'search-index', '好了', { inBatch: 1 }),
        routerCall(3, T, 1, 'open_worker', { name: 'search-api', message: '重建' }),
        routerCall(4, T, 1, 'message_worker', { name: 'search-web', message: '等等' }),
        routerCall(5, T, 1, 'message_worker', { name: 'search-api', message: '先量' }),
        stopped(6, 1, { left: [2] }),
        workerReply(7, T, 'search-cli', '交了'),
      ],
      [blockSummary(1, 'interrupted')],
    );
    expect(items.map((item) => item.kind)).toEqual(['block', 'queued']);
    expect(blockAt(items, 1)).toMatchObject({
      processing: false,
      interrupted: { workers: ['search-api', 'search-web'], left: 1 },
    });
    expect(items[1]).toMatchObject({ entries: [{ seq: 7 }] });
  });

  it('下一轮收到的条数不算这条记录；只有上一轮剩下的，就说接着处理它们', () => {
    const summary = (n: number, count: number) =>
      blockSummary(n, 'done', { inputs: { count, firstSeq: null, lastSeq: null } });
    const next = (more: ThreadEntry[], left: number[]) =>
      blockAt(
        threadView([stopped(6, 1, { left }, 2), ...more], [blockSummary(1, 'interrupted'), summary(2, more.length + 1)]),
        2,
      );
    expect(next([userSays(7, T, '说错了', 2)], [])).toMatchObject({ caption: null, inputs: [{ seq: 7 }] });
    expect(next([userSays(7, T, '说错了', 2), workerReply(8, T, 'a', 'b', { inBatch: 2 })], [2]).caption).toBe(
      '收到 1 条 Worker 消息，1 条用户消息',
    );
    expect(next([], [2, 3])).toMatchObject({ caption: '接着处理你打断的那一轮里的 2 条消息', inputs: [] });
  });

  it('记录还没读到时也说打断了；没有打断的块没有这一行', () => {
    const items = threadView([userSays(1, T, '甲', 1), userSays(2, T, '乙', 2)], [blockSummary(1, 'interrupted')]);
    expect(blockAt(items, 1).interrupted).toEqual({ workers: [], left: 0 });
    expect(blockAt(items, 2).interrupted).toBeUndefined();
  });

  it('那一行怎么写', () => {
    expect(interruptedWords({ workers: [], left: 0 })).toBe('你打断了这一轮');
    expect(interruptedWords({ workers: ['search-api'], left: 0 })).toBe(
      '你打断了这一轮。已经发给 search-api 的话不会收回',
    );
    expect(interruptedWords({ workers: ['search-api', 'b', 'c'], left: 2 })).toBe(
      '你打断了这一轮。已经发给 search-api 等 3 个 Worker 的话不会收回。这一轮里另外 2 条消息会接着处理',
    );
    expect(interruptedWords({ workers: [], left: 1 })).toBe('你打断了这一轮。这一轮里另外 1 条消息会接着处理');
  });

  it('换会话的原因', () => {
    const switched = systemEvent(9, T, { event: 'session_switched', who: 'router', reason: 'interrupted', from: 1, to: 2 });
    expect(systemWords(switched)).toBe('Coordinator 换了一条会话（第 2 条）· 你打断的那一轮没能停下');
  });
});

describe('取消还没送出的话（API 121）', () => {
  const hold = (entry: ThreadEntry, held: ThreadEntry['placement']['held']): ThreadEntry => ({
    ...entry,
    placement: { ...entry.placement, held },
  });
  const cancel = (entry: ThreadEntry): ThreadEntry => ({
    ...entry,
    placement: { ...entry.placement, held: 'dropped', heldDetail: { kind: 'cancelled', at: at(59) } },
  });
  /** Each piece as drawn, by the seqs of its user's words: a cancelled line as [its seqs]. */
  const drawn = (entries: ThreadEntry[], gaps: number[] = [], blocks: Parameters<typeof threadView>[1] = []) =>
    withGaps(threadView(entries, blocks), gaps).map((piece) => {
      if (piece.kind === 'cancelled') return piece.entries.map(({ seq }) => seq);
      if (piece.kind === 'gap') return `gap ${piece.after}`;
      if (piece.kind === 'talk') return `talk ${piece.entry.seq}`;
      if (piece.kind === 'between') return `between ${piece.entry.seq}`;
      const rows = piece.rows.map((row) =>
        'seq' in row ? row.seq : row.kind === 'gap' ? `gap ${row.after}` : row.entries.map(({ seq }) => seq),
      );
      return piece.kind === 'queued' ? { queued: rows } : { block: rows };
    });

  it('能取消的只有三种：给 Router 的没进一批（附件还在送也算），给 Worker 的附件还在送或在等前一句', () => {
    const toRouter = userSays(1, at(0), '看看');
    const mention = userMentions(2, at(0), 'builder', '@builder 看看');
    const talk = userTalks(3, at(0), 'builder', '看看');
    const held = [null, 'attachments', 'worker', 'dropped'] as const;
    expect(held.map((how) => canCancel(hold(toRouter, how)))).toEqual([true, true, false, false]);
    for (const entry of [mention, talk])
      expect(held.map((how) => canCancel(hold(entry, how)))).toEqual([false, true, true, false]);
    expect(canCancel(userSays(1, at(0), '看看', 3))).toBe(false);
    expect(canCancel(cancel(toRouter))).toBe(false);
    // Not the user's words: an answer, a hand-back that waits.
    expect(canCancel(hold(systemEvent(4, at(0), { event: 'handed_back', worker: 'builder' }), 'worker'))).toBe(false);
  });

  it('那一行写明条数', () => {
    const said = userSays(1, at(0), '一');
    const shelved = userReviews(userSays(2, at(1), ''), [{ artifact: 'A3-1', verdict: 'shelved' }]);
    expect([[said], [said, shelved]].map((entries) => cancelledLine(entries))).toEqual([
      '已取消 1 条消息',
      '已取消 2 条消息',
    ]);
    expect(cancelledLine([said], 'LGTM 和 3 条意见')).toBe('已取消 1 条消息，LGTM 和 3 条意见放回「没发」');
    expect(cancelledLine([shelved])).toBe('已取消搁置，文件回到「需要你审阅」');
    expect(cancelledLine([shelved], '搁置')).toBe('已取消 1 条消息，搁置放回「没发」');
  });

  it('不计入排着的条数，留在原来的位置，相邻的合成一行', () => {
    const entries = [
      userSays(1, at(0), '一'),
      cancel(userSays(2, at(1), '二')),
      cancel(userSays(3, at(2), '三')),
      userSays(4, at(3), '四'),
      cancel(userSays(5, at(4), '五')),
    ];
    const queued = threadView(entries, []).find((item) => item.kind === 'queued')!;
    expect(queued.kind === 'queued' && countWords(queued.entries)).toBe('2 条用户消息');
    expect(drawn(entries)).toEqual([{ queued: [1, [2, 3], 4, [5]] }]);
    // Before everything that waits, and with nothing waiting.
    expect(drawn([cancel(userSays(1, at(0), '一')), userSays(2, at(1), '二')])).toEqual([[1], { queued: [2] }]);
    expect(drawn([cancel(userSays(1, at(0), '一')), cancel(userSays(2, at(1), '二'))])).toEqual([[1, 2]]);
  });

  it('中间隔着别的记录或没读到的一段就不合并', () => {
    const record = { ...systemEvent(2, at(1), { event: 'taken_over', worker: 'builder' }), expects: null };
    const around = [cancel(userSays(1, at(0), '一')), cancel(userSays(3, at(2), '三'))];
    expect(drawn([around[0]!, record, around[1]!])).toEqual([[1], 'between 2', [3]]);
    expect(drawn(around, [1])).toEqual([[1], 'gap 1', [3]]);
    expect(drawn([userSays(0, at(0), '零'), ...around, userSays(4, at(3), '四')], [1])).toEqual([
      { queued: [0, [1], 'gap 1', [3], 4] },
    ]);
  });

  it('排着的话成了一块以后，那一行还在它们中间，不跳到块的上面', () => {
    const entries = [userSays(1, at(0), '一', 1), cancel(userSays(2, at(1), '二')), userSays(3, at(2), '三', 1)];
    const blocks = [blockSummary(1, 'processing', { createdAt: at(5), inputs: { count: 2, firstSeq: 1, lastSeq: 3 } })];
    expect(drawn(entries, [], blocks)).toEqual([{ block: [1, [2], 3] }]);
    // The last one cancelled too; one said after the batch was taken stands below the block.
    const later = [
      userSays(1, at(0), '一', 1),
      cancel(userSays(2, at(1), '二')),
      routerReply(3, at(6), 1, '好'),
      cancel(userSays(4, at(7), '四')),
    ];
    const done = blockSummary(1, 'done', {
      createdAt: at(5),
      inputs: { count: 1, firstSeq: 1, lastSeq: 1 },
      outputs: { count: 1, firstSeq: 3, lastSeq: 3 },
    });
    expect(drawn(later, [], [done])).toEqual([{ block: [1, [2]] }, [4]]);
  });

  it('接管期间说的话取消后，Thread 上照旧什么都没有；谈话的第一句取消了，由下一句开头', () => {
    const first = userTalks(1, at(0), 'builder', '一', true);
    const other = userTalks(2, at(1), 'helper', '别的', false);
    const next = userTalks(3, at(2), 'builder', '二', false);
    expect(drawn([cancel(other)])).toEqual([]);
    expect(drawn([cancel(first)])).toEqual([[1]]);
    expect(drawn([cancel(first), other, next, userTalks(4, at(3), 'builder', '三')])).toEqual([[1], 'talk 3']);
    expect(drawn([first, cancel(next)])).toEqual(['talk 1']);
  });

  it('取消了的不再说为什么没送出', () => {
    expect(heldWords(cancel(userSays(1, at(0), '一')))).toBeNull();
  });

  it('cancelledRows：只把挨着的合起来，别的原样留着', () => {
    const entries = [cancel(userSays(1, at(0), '一')), cancel(userSays(2, at(1), '二')), userSays(3, at(2), '三')];
    expect(cancelledRows(entries)).toEqual([{ kind: 'cancelled', entries: entries.slice(0, 2) }, entries[2]]);
  });
});
