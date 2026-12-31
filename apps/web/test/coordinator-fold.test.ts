import { fc } from '../../../packages/connection/test/support/property.ts';
import { workerMessage } from '../src/storybook/coordinator/build.ts';
import { peerRuns, splitRun, isPeerMessage } from '../src/lib/coordinator-fold.ts';
import { describe, expect, it } from 'vitest';
import { type CallFold, foldActions, foldPieces, foldWrites, isFold } from '../src/lib/coordinator-fold.ts';
import {
  type ActionRow,
  asksQuestion,
  type DrawnPiece,
  type ThreadEntry,
  threadView,
  withGaps,
} from '../src/lib/coordinator-thread.ts';
import {
  refusedCall,
  routerCall,
  routerReply,
  systemEvent,
  userSays,
  workerReply,
  workerTaskOp,
} from '../src/storybook/coordinator/build.ts';

const AT = '2026-12-16T09:00:00.000Z';

const actionSeqs = (row: ActionRow) => (row.kind === 'tools' ? row.entries : [row.entry]).map((entry) => entry.seq);

/** A fold as 「谁 几次：序号」, anything kept by its seqs. */
const drawn = <Row>(rows: readonly (Row | CallFold<Row>)[], seqs: (row: Row) => number[]) =>
  rows.map((row) => (isFold(row) ? `${row.worker ?? 'router'} ${row.seqs.length}：${row.seqs.join(' ')}` : seqs(row)));

function actionsOf(entries: ThreadEntry[]): ActionRow[] {
  const [block] = threadView(entries, [{ n: 1, state: 'processing' }]);
  if (block?.kind !== 'block') throw new Error('not a block');
  return block.actions;
}

describe('收起 Router 在一块里的调用', () => {
  it('连着的合成一行，一行里的几次调用分开数；被拒的也是调用', () => {
    const rows = actionsOf([
      userSays(1, AT, '开始', 1),
      routerCall(2, AT, 1, 'create_task', {}, ['T34']),
      routerCall(3, AT, 1, 'open_flag', {}, ['F3']),
      routerCall(4, AT, 1, 'open_worker', { name: 'test-lock-exec', message: '做 T34' }),
      routerCall(5, AT, 1, 'message_worker', { name: 'test-lock-exec', message: '先做这个' }),
      routerCall(6, AT, 1, 'archive_worker', { name: 'test-lock-plan' }),
      routerCall(7, AT, 1, 'comment_issue', { issue: 54, text: '好' }, ['#54']),
      refusedCall(8, AT, 'router', 'ask_user', {}, '没有写影响', 1),
    ]);
    expect(rows.map((row) => row.kind)).toEqual([
      'tools',
      'open_worker',
      'message_worker',
      'archive_worker',
      'issue',
      'tools',
    ]);
    expect(drawn(foldActions(rows), actionSeqs)).toEqual(['router 7：2 3 4 5 6 7 8']);
  });

  it('收起的一行写第一次调用的时间', () => {
    const at = (minute: number) => `2026-12-16T09:${String(minute).padStart(2, '0')}:00.000Z`;
    const rows = actionsOf([
      userSays(1, at(0), '开始', 1),
      routerCall(2, at(1), 1, 'create_task', {}, ['T34']),
      routerCall(3, at(5), 1, 'archive_worker', { name: 'test-lock-plan' }),
    ]);
    const [line] = foldActions(rows);
    expect(line !== undefined && isFold(line) && line.at).toBe(at(1));
  });

  it('提问卡片留着，前后的调用各成一行', () => {
    const rows = actionsOf([
      userSays(1, AT, '开始', 1),
      routerCall(2, AT, 1, 'set_preference', {}),
      routerCall(3, AT, 1, 'ask_user', {}, ['Q83', 'Q84']),
      routerCall(4, AT, 1, 'write_status', {}),
    ]);
    expect(drawn(foldActions(rows), actionSeqs)).toEqual(['router 1：2', [3], 'router 1：4']);
  });

  it('请你审阅的卡片也留着；被拒的那次算调用', () => {
    const asks = (seq: number) => routerCall(seq, AT, 1, 'request_review', { artifacts: ['A3-1'] }, ['A3-1']);
    const rows = actionsOf([
      userSays(1, AT, '开始', 1),
      { ...asks(2), rejected: true },
      asks(3),
      routerCall(4, AT, 1, 'write_status', {}),
    ]);
    expect(drawn(foldActions(rows), actionSeqs)).toEqual(['router 1：2', [3], 'router 1：4']);
  });

  it('只有提问、什么都没做：没有收起的行', () => {
    const rows = actionsOf([userSays(1, AT, '开始', 1), routerCall(2, AT, 1, 'ask_user', {}, ['Q1'])]);
    expect(drawn(foldActions(rows), actionSeqs)).toEqual([[2]]);
    expect(foldActions([])).toEqual([]);
  });
});

describe('收起 Worker 的调用和块之间的调用', () => {
  it('交回那一行上面的写上是谁，没有就没有这一行', () => {
    const writes = [27, 28, 29].map((n) => workerTaskOp(n, AT, 'agy-integration-plan', 'create_task', [`T${n}`]));
    expect(foldWrites(writes)).toEqual({
      kind: 'calls',
      worker: 'agy-integration-plan',
      rows: writes,
      seqs: [27, 28, 29],
      at: AT,
    });
    expect(foldWrites([])).toBeNull();
  });

  it('同一个 Worker 连着的合成一行；换了 Worker、系统记录、没读到的一段都隔开', () => {
    const op = (seq: number, name: string) => workerTaskOp(seq, AT, name, 'create_task', [`T${seq}`]);
    const entries = [
      op(1, 'a'),
      op(2, 'a'),
      op(3, 'b'),
      op(4, 'a'),
      systemEvent(5, AT, { event: 'coordinator_reopened' }),
      op(6, 'a'),
      op(9, 'a'),
      routerCall(10, AT, null, 'write_status', {}),
      routerCall(11, AT, null, 'ask_user', {}, ['Q1']),
      routerCall(12, AT, null, 'request_review', { artifacts: ['A3-1'] }, ['A3-1']),
    ].map((entry) => (entry.kind === 'system.event' ? { ...entry, expects: null } : entry));
    const pieces = foldPieces(withGaps(threadView(entries, []), [6]));
    const seqs = (piece: DrawnPiece) =>
      piece.kind === 'between' ? [piece.entry.seq] : piece.kind === 'gap' ? [-piece.after] : [];
    expect(drawn(pieces, seqs)).toEqual([
      'a 2：1 2',
      'b 1：3',
      'a 1：4',
      [5],
      'a 1：6',
      [-6],
      'a 1：9',
      'router 1：10',
      [11],
      [12],
    ]);
  });
});

/** The seqs of everything drawn top to bottom, calls folded or not; a gap by its place, negative. */
function seqsOf(pieces: readonly DrawnPiece[], folded: boolean) {
  const folds: CallFold<unknown>[] = [];
  const kept: number[] = [];
  const all: number[] = [];
  const keep = (seq: number) => {
    kept.push(seq);
    all.push(seq);
  };
  const fold = (each: CallFold<unknown>) => {
    folds.push(each);
    all.push(...each.seqs);
  };
  const row = (each: object) => {
    if ('after' in each) return keep(-(each as { after: number }).after);
    if ('entries' in each) return (each as { entries: ThreadEntry[] }).entries.forEach(({ seq }) => keep(seq));
    const entry = each as ThreadEntry & { writes?: ThreadEntry[] };
    const writes = folded ? foldWrites(entry.writes ?? []) : null;
    if (writes) fold(writes);
    else entry.writes?.forEach(({ seq }) => keep(seq));
    keep(entry.seq);
  };
  for (const piece of folded ? foldPieces(pieces) : pieces) {
    if (isFold(piece)) fold(piece);
    else if (piece.kind === 'block') {
      piece.rows.forEach(row);
      for (const action of folded ? foldActions(piece.actions) : piece.actions)
        if (isFold(action)) fold(action);
        else actionSeqs(action).forEach(keep);
      if (piece.reply) keep(piece.reply.seq);
    } else if (piece.kind === 'queued') piece.rows.forEach(row);
    else if (piece.kind === 'gap') keep(-piece.after);
    else if (piece.kind === 'cancelled') piece.entries.forEach(({ seq }) => keep(seq));
    else keep(piece.entry.seq);
  }
  return { folds, kept, all };
}

describe('property（固定种子）：任意一段记录', () => {
  const TOOLS = ['write_status', 'open_worker', 'message_worker', 'archive_worker', 'comment_issue', 'ask_user'];

  function sample(seed: number) {
    let state = seed;
    const below = (n: number) => {
      state = (state * 1664525 + 1013904223) >>> 0;
      return Math.floor((state / 2 ** 32) * n);
    };
    const entries: ThreadEntry[] = [];
    const gaps: number[] = [];
    const blocks = 1 + below(4);
    const turns = new Map<string, number>();
    let seq = 0;
    const call = (byBatch: number | null) => {
      const tool = TOOLS[below(TOOLS.length)]!;
      return below(6) === 0
        ? refusedCall(seq, AT, 'router', tool, { name: 'a' }, '不行', byBatch)
        : routerCall(seq, AT, byBatch, tool, { name: 'a', message: '做', text: '好' }, ['#5']);
    };
    const make: (() => ThreadEntry)[] = [
      () => userSays(seq, AT, '说', below(3) === 0 ? null : 1 + below(blocks)),
      () => call(1 + below(blocks)),
      () => call(1 + below(blocks)),
      () => call(null),
      () => ({ ...systemEvent(seq, AT, { event: 'coordinator_reopened' }), expects: null }),
      () => {
        const name = below(2) ? 'a' : 'b';
        const session = { n: 1, id: `as_${name}`, who: name };
        const entry = workerTaskOp(seq, AT, name, 'create_task', [`T${seq}`]);
        return below(5) === 0 ? entry : { ...entry, session, turn: turns.get(name) ?? 1 };
      },
      () => {
        const name = below(2) ? 'a' : 'b';
        const turn = turns.get(name) ?? 1;
        turns.set(name, turn + 1);
        const session = { n: 1, id: `as_${name}`, who: name };
        const inBatch = below(2) ? null : 1 + below(blocks);
        return { ...workerReply(seq, AT, name, '好了', { inBatch }), session, turn };
      },
    ];
    for (let left = 5 + below(30); left > 0; left -= 1) {
      seq += 1;
      entries.push(make[below(make.length)]!());
      if (below(12) === 0) {
        gaps.push(seq);
        seq += 1 + below(4);
      }
    }
    for (let n = 1; n <= blocks; n += 1) if (below(2)) entries.push(routerReply((seq += 1), AT, n, '回复'));
    if (gaps.at(-1) === entries.at(-1)!.seq) gaps.pop();
    return { entries, pieces: withGaps(threadView(entries, []), gaps) };
  }

  it('留着的加上各行代表的，恰好是展开时的全部，顺序不变；次数对得上，不同 Worker 不在同一行', () => {
    const seen = { folds: 0, several: 0, workers: 0, questions: 0 };
    for (let seed = 1; seed <= 500; seed += 1) {
      const { entries, pieces } = sample(seed);
      const bySeq = new Map(entries.map((entry) => [entry.seq, entry]));
      const isCall = (seq: number) => {
        const entry = bySeq.get(seq);
        return !!entry && (entry.kind === 'router.call' || entry.kind === 'worker.call') && !asksQuestion(entry);
      };
      const flat = seqsOf(pieces, false).all;
      const { folds, kept, all } = seqsOf(pieces, true);
      expect(all, `seed ${seed}`).toEqual(flat);
      expect(kept, `seed ${seed}`).toEqual(flat.filter((seq) => !isCall(seq)));
      expect(
        folds.reduce((sum, fold) => sum + fold.seqs.length, 0),
        `seed ${seed}`,
      ).toBe(entries.filter(({ seq }) => isCall(seq)).length);
      for (const fold of folds) {
        const callers = new Set(fold.seqs.map((seq) => bySeq.get(seq)!.from));
        expect([...callers], `seed ${seed}`).toEqual([fold.worker ?? 'router']);
        seen.folds += 1;
        if (fold.seqs.length > 1) seen.several += 1;
        if (fold.worker) seen.workers += 1;
      }
      seen.questions += kept.filter((seq) => seq > 0 && asksQuestion(bySeq.get(seq)!)).length;
    }
    // The samples do hold what the rules are about.
    expect(Math.min(...Object.values(seen))).toBeGreaterThan(100);
  });
});

describe('连续互发', () => {
  const from = { who: 'a', id: 'as_a', n: 1 };
  const to = { who: 'b', id: 'as_b', n: 1 };
  const peers = (n: number) =>
    Array.from({ length: n }, (_, i) => workerMessage(i + 1, AT, from, 1, '收到', to)).filter(isPeerMessage);

  it('交回、知会和缺页分开计数，9 条起只留首尾各三条', () => {
    const [first] = peers(1);
    const stop = workerMessage(2, AT, from, 1, '完成');
    for (const boundary of [
      stop,
      workerReply(2, AT, 'a', '完成'),
      { kind: 'gap' as const, after: 1 },
      userSays(2, AT, '继续', 1),
    ]) {
      expect(peerRuns([first!, boundary, first!]).map((row) => row.kind)).toEqual(['peers', boundary.kind, 'peers']);
    }
    for (const n of [8, 9, 22]) expect(splitRun(peers(n)).middle).toHaveLength(n > 8 ? n - 6 : 0);
  });

  it('顺序不变，保护展开的结尾，新增一条不挤掉开头', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 90 }), fc.nat(), (n, seed) => {
        const entries = peers(n);
        const keep = entries[seed % n]!.seq;
        const { head, middle, tail } = splitRun(entries, keep);
        expect([...head, ...middle, ...tail]).toEqual(entries);
        expect(middle.every((e) => e.seq < keep)).toBe(true);
        expect(splitRun(entries).middle.length).toBe(n > 8 ? n - 6 : 0);
        if (n > 8) expect(splitRun(peers(n + 1), keep).head).toEqual(head);
      }),
      { seed: 326 },
    );
  });
});
