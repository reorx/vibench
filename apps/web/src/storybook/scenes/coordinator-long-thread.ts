import type { CoordinatorEntryVNext } from '../../lib/api/types.ts';
import {
  idle,
  routerCall,
  routerReply,
  systemEvent,
  task,
  userSays,
  worker,
  workerMessage,
  workerReply,
  workerTaskOp,
  working,
} from '../coordinator/build.ts';
import { freshCoordinator, type DemoCoordinator } from '../coordinator/home-demo.ts';
import type { World } from '../fake-server.ts';
import { coordinatorWorld } from './coordinators.ts';

// A Coordinator with a long Thread, for measuring what the work page costs as the Thread grows
// (kb/plans/2026-12-18-coordinator-page-render-cost.md). Made from a fixed seed, so every run draws the
// same Thread. The mix follows a live Coordinator's last 935 entries (2026-12-18): per block about two
// of the Router's calls and one Markdown reply of some 660 characters, and what the block took in: mostly
// a Worker's turn end, else the user's words or a Worker's words in its turn; now and then a Worker's
// write between blocks and a record of the system.

export const LONG_THREAD_ID = 'crd_long_thread';

const WORKERS = ['search-index', 'search-api', 'web-results', 'cli-search', 'review-search', 'docs-search'];
const START = Date.UTC(2026, 11, 18, 1, 0);

/** The same numbers in the same order for one seed (mulberry32). */
function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PHRASES = [
  '索引在写入时同步更新，删掉的 Issue 也从索引里拿掉',
  '中文按两个字一组切，单个字搜不到，这是 trigram 的限制',
  '排序先看标题命中，再看正文命中的次数，最后按更新时间',
  '接口的分页沿用列表的游标，不另起一套',
  '迁移在启动时执行，旧库升级不需要手动操作',
  '结果页的高亮只标第一处命中，长正文截到前后各四十个字',
  '命令行的输出和网页一致，加 --json 出机器读的格式',
  '测试覆盖了空查询、特殊字符、超长查询和并发写入',
];

/** A reply of the Router's about the size live ones have, with what Markdown they use. */
function reply(next: () => number, n: number): string {
  const pick = <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]!;
  const name = pick(WORKERS);
  const other = pick(WORKERS);
  const t = 1 + Math.floor(next() * 40);
  const lines = [
    `第 ${n} 轮：\`${name}\` 交了 T${t}，${pick(PHRASES)}。**下一步**交给 ${other} 接着做 T${t + 1}。`,
    '',
    `- ${pick(PHRASES)}`,
    `- ${pick(PHRASES)}（见 \`apps/server/src/search/query.ts\`）`,
    `- ${pick(PHRASES)}`,
    '',
    `${pick(PHRASES)}；${pick(PHRASES)}。等 ${name} 回报之后再定 T${t + 2} 要不要拆开。`,
  ];
  if (next() < 0.15)
    lines.push(
      '',
      '| Task | 谁 | 状态 |',
      '|---|---|---|',
      `| T${t} | ${name} | 已交 |`,
      `| T${t + 1} | ${other} | 在做 |`,
    );
  return lines.join('\n');
}

/** What a Worker's turn end says: long, as live ones are; the Thread shows its first line. */
function workerWords(next: () => number): string {
  return Array.from({ length: 8 }, () => PHRASES[Math.floor(next() * PHRASES.length)]).join('。\n');
}

/** `blocks` blocks of the Router's, each with what it took in, its calls and its reply. */
export function longThreadEntries(blocks: number, seed = 20261218): CoordinatorEntryVNext[] {
  const next = random(seed);
  const entries: CoordinatorEntryVNext[] = [];
  let seq = 0;
  let minute = 0;
  const at = () => new Date(START + minute++ * 60_000).toISOString();
  for (let n = 1; n <= blocks; n++) {
    const name = WORKERS[Math.floor(next() * WORKERS.length)]!;
    const t = `T${1 + Math.floor(next() * 40)}`;
    const roll = next();
    if (roll < 0.25) entries.push(workerTaskOp(++seq, at(), name, 'create_task', [t]));
    // A normal Worker switch asks nothing of the Router (workers/switch.ts).
    if (roll > 0.75)
      entries.push({
        ...systemEvent(++seq, at(), { event: 'session_switched', who: name, reason: 'tokens', from: 1, to: 2 }),
        to: null,
        expects: null,
        links: [name],
      });
    const input = next();
    if (input < 0.6)
      entries.push(workerReply(++seq, at(), name, workerWords(next), { inBatch: n, task: t, role: 'execute' }));
    else if (input < 0.8) entries.push(userSays(++seq, at(), `${name} 那边先停一下，T${n % 40} 的接口改了再说`, n));
    else {
      const session = { id: `as_${name}`, n: 1, who: name };
      const said = workerMessage(++seq, at(), session, 1, workerWords(next));
      entries.push({ ...said, placement: { ...said.placement, inBatch: n } });
    }
    const calls = 1 + Math.floor(next() * 3);
    for (let call = 0; call < calls; call++)
      entries.push(routerCall(++seq, at(), n, 'set_task_status', { id: t, status: 'doing' }, [t]));
    entries.push(routerReply(++seq, at(), n, reply(next, n)));
    // Now and then a pause of an hour or more, and a night: the Thread's time marks have something to show.
    if (n % 7 === 0) minute += 75;
    if (n % 30 === 0) minute += 14 * 60;
  }
  return entries;
}

export function longThreadCoordinator(blocks: number): DemoCoordinator {
  const where = { project: 'vibench', device: 'Atlas', cwd: '~/code/vibench' };
  const created = new Date(START);
  const record = freshCoordinator(LONG_THREAD_ID, 'p-vibench', 'dev_local', where, created);
  const entries = longThreadEntries(blocks);
  const last = entries.at(-1)!.at;
  return {
    ...record,
    script: 'none',
    demo: {
      ...record.demo,
      now: new Date(Date.parse(last) + 60_000),
      work: {
        ...record.demo.work,
        title: '很长的 Thread（量性能用）',
        workers: WORKERS.map((name, index) =>
          worker(name, index === 1 ? working(last) : idle(last), { role: 'execute' }),
        ),
        tasks: Array.from({ length: 40 }, (_, index) => task(index + 1, `第 ${index + 1} 件事`, { status: 'doing' })),
        entries,
        blocks: Array.from({ length: blocks }, (_, index) => ({ n: index + 1, state: 'done' })),
      },
    },
  };
}

/** About 900 entries: the page first reads the latest 50, the rest as the user asks for older ones. */
export const longThreadWorld = (blocks = 190): World =>
  coordinatorWorld({ coordinators: [longThreadCoordinator(blocks)] });
