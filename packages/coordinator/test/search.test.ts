import { configureAdvisor } from './support/advisor.ts';
import { describe, expect, it } from '@vibench/test-kit';
import type { SaidText } from '@vibench/sessions';
import { claude } from '@vibench/sessions/testing';
import { localTime } from '../src/components/recap.ts';
import { hiddenFromRouter, isReminderEntry } from '../src/entries.ts';
import { readThread } from '../src/reads.ts';
import { crdEntries, crdWorkerSessions, type EntryRow } from '../src/schema.ts';
import {
  entryText,
  localSpan,
  SEARCHED_CALLS,
  type NarrowedInput,
  searchHistory,
  searchSlices,
  type SearchHit,
  type SearchInput,
  type SearchScope,
  type SearchStart,
  type SearchViewer,
  searchThread,
  terms,
  UNSEARCHED_CALLS,
} from '../src/search.ts';
import { and, eq } from 'drizzle-orm';
import { insertEntry, type NewEntry } from '../src/store.ts';
import { currentSession } from '../src/workers/sessions.ts';
import { memoryDb } from './support/db.ts';
import { directWorld, NAME } from './support/direct.ts';
import { fc, runs } from './support/property.ts';
import { scripted, seam } from './support/world.ts';

// The search of a Thread (kb/plans/2026-12-22-message-search/thread-search.md「测试与验证」): what of each entry
// can be found and in which scope, by examples; the rules that hold for any Thread and any query, by property;
// the table of calls against the tools there are.

const { db } = await memoryDb();
const SCOPES: SearchScope[] = ['mine', 'received', 'all'];
let threads = 0;

type Written = Partial<NewEntry> & Pick<NewEntry, 'kind' | 'content'>;

const FROM: Partial<Record<EntryRow['kind'], string>> = {
  'user.message': 'user',
  'user.answer': 'user',
  'system.event': 'system',
  'router.call': 'router',
  'router.turn_end': 'router',
};

const WRITTEN = {
  at: '2026-12-22T00:00:00.000Z',
  from: 'user',
  to: null,
  expects: null,
  links: [],
  byBatch: null,
  byAttempt: null,
  sessionId: null,
  turn: null,
  source: null,
};

/** A Thread of its own in the one database. */
function thread(...entries: Written[]): string {
  const id = 'crd_' + ++threads;
  for (const entry of entries)
    insertEntry(db, id, {
      ...WRITTEN,
      from: FROM[entry.kind] ?? 'build',
      expects: entry.kind === 'user.message' ? 'reply' : null,
      ...entry,
    });
  return id;
}

const search = (id: string, input: Partial<NarrowedInput> = {}, start?: SearchStart) =>
  searchThread(db, { coordinatorId: id, input: { query: '', scope: 'all', ...input }, viewer: 'user', start });
const seqs = async (id: string, input: Partial<NarrowedInput> = {}) =>
  (await search(id, input)).hits.map((hit) => hit.entry.seq);

const said = (text: string, more: Partial<Written> = {}): Written => ({
  kind: 'user.message',
  content: { text },
  ...more,
});
const CANCELLED = { held: 'dropped', heldDetail: { kind: 'cancelled', at: '2026-12-22T00:00:01.000Z' } } as const;
const call = (tool: string, args: unknown, more: Partial<Written> = {}): Written => ({
  kind: 'router.call',
  content: { tool, args, result: 'ok' },
  ...more,
});
const workerCall = (tool: string, args: unknown): Written => ({ ...call(tool, args), kind: 'worker.call' });
const found = (entry: Written) => {
  const id = thread(entry);
  return entryText(readThread(db, id)[0]!);
};

describe('what of an entry can be searched', () => {
  const examples: [string, Written, ReturnType<typeof entryText>][] = [
    ['words to the Router', said('先看方案'), { scope: 'mine', text: '先看方案' }],
    ['words with only files', said('', { content: { text: '', attachments: ['cfl_1'] } }), { scope: 'mine', text: '' }],
    [
      'words straight to a Worker',
      said('@build go', { to: 'build', expects: 'info' }),
      { scope: 'mine', text: '@build go' },
    ],
    [
      'words in a Worker’s session taken over',
      said('只对你说', { to: 'build', expects: null, content: { text: '只对你说', via: 'session' } }),
      { scope: 'all', text: '只对你说' },
    ],
    ['a command', said('/recap', { content: { text: '/recap', recap: true } }), { scope: 'all', text: '/recap' }],
    [
      'another',
      said('/overview', { content: { text: '/overview', overview: true } }),
      { scope: 'all', text: '/overview' },
    ],
    [
      'a question on the side',
      said('/btw 端口是多少', { to: 'btw', expects: null, content: { text: '/btw 端口是多少', btw: true } }),
      { scope: 'mine', text: '/btw 端口是多少' },
    ],
    [
      'one asked again in its session',
      said('为什么', { to: 'btw', expects: null, content: { text: '为什么', via: 'session', btw: true } }),
      { scope: 'mine', text: '为什么' },
    ],
    ['cancelled words', said('算了', CANCELLED), null],
    [
      'words dropped for their files',
      said('看图', { held: 'dropped', heldDetail: { kind: 'attachments_failed', code: 'x', at: '' } }),
      { scope: 'mine', text: '看图' },
    ],
    [
      'an answer to a group',
      {
        kind: 'user.answer',
        content: {
          answers: [
            { n: 3, option: '现在做' },
            { n: 4, option: '分期', text: '先后端' },
            { n: 5, skipped: true },
          ],
          note: '尽快',
        },
      },
      { scope: 'mine', text: 'Q3 现在做\nQ4 分期\n先后端\nQ5 没回答\n整组补充 尽快' },
    ],
    [
      'an answer from before groups',
      { kind: 'user.answer', links: ['Q1'], content: { option: 'Yes', text: 'but later' } },
      { scope: 'mine', text: 'Yes\nbut later' },
    ],
    ['a reply', { kind: 'router.turn_end', content: { reply: '好的' } }, { scope: 'received', text: '好的' }],
    ['no reply', { kind: 'router.turn_end', content: { reply: ' \n' } }, null],
    [
      'a Worker’s',
      { kind: 'worker.turn_end', content: { reply: 'Done', error: 'oops' } },
      { scope: 'received', text: 'Done' },
    ],
    ['a Worker’s without words', { kind: 'worker.turn_end', content: { reply: '' } }, null],
    [
      'a notification',
      { kind: 'worker.message', to: 'router', content: { text: '找到了' } },
      { scope: 'received', text: '找到了' },
    ],
    [
      'one to a Worker',
      { kind: 'worker.message', to: 'web', content: { text: '共用文件' } },
      { scope: 'all', text: '共用文件' },
    ],
    [
      'a system record',
      { kind: 'system.event', content: { event: 'reminder_due', reminders: [{ text: '看结果' }] } },
      null,
    ],
    [
      'a call to a Worker',
      call('message_worker', { name: 'build', message: '接着做' }),
      { scope: 'all', text: '接着做' },
    ],
    ['an opened Worker', call('open_worker', { name: 'build', message: '做 T1' }), { scope: 'all', text: '做 T1' }],
    [
      'one opened on a new Task',
      call('open_worker', {
        name: 'build',
        message: '开始',
        task: 'T1',
        new_task: { title: '补测试', content: '三条' },
      }),
      { scope: 'all', text: '开始\n补测试\n三条' },
    ],
    [
      'Questions',
      call('ask_user', {
        for_worker: 'build',
        questions: [
          {
            question: '做吗',
            impact: '晚一天',
            options: [{ name: '做', description: '今天' }, { name: '不做' }],
            recommend: '做',
          },
          { question: '谁做', impact: '', options: [], recommend: 'build' },
        ],
      }),
      { scope: 'all', text: '做吗\n晚一天\n做\n做\n今天\n不做\n谁做\nbuild' },
    ],
    [
      'Questions a Worker proposes',
      workerCall('propose_questions', {
        questions: [
          { question: '用哪种', impact: '影响首页', options: [{ name: '左' }, { name: '右' }], recommend: '左' },
        ],
      }),
      { scope: 'all', text: '用哪种\n影响首页\n左\n左\n右' },
    ],
    ['their release by number, which has no words of its own', call('ask_user', { release: ['Q1', 'Q2'] }), null],
    [
      'a Task’s status with a note',
      call('set_task_status', { id: 'T1', status: 'done', note: '验过' }),
      { scope: 'all', text: '验过' },
    ],
    ['one without', call('set_task_status', { id: 'T1', status: 'done' }), null],
    ['an archived Worker', call('archive_worker', { name: 'build' }), null],
    ['a rejected call', call('create_task', { title: 'a', content: 'b' }, { rejected: true }), null],
    [
      'a built-in tool of the same name',
      { kind: 'router.call', content: { tool: 'create_task', builtin: true, args: { title: 'a' }, at: '', item: 1 } },
      null,
    ],
    ['a tool nobody decided about', call('send_fax', { text: 'hello' }), null],
    ['the Status', call('write_status', { next: '发布', goal: '搜索' }), { scope: 'all', text: '搜索\n发布' }],
    [
      'a Recap',
      call('write_recap', {
        headline: '做完了',
        outcome: { text: '能搜了', refs: ['E:1'] },
        waiting: [{ text: '等你看', refs: ['Q2'] }],
        running: [{ text: '还在测', refs: ['T3'] }],
      }),
      { scope: 'all', text: '做完了\n能搜了\n等你看\n还在测' },
    ],
    [
      'an Overview: the card as saved, not the arguments',
      call(
        'write_overview',
        { highlight: '两件事 E:7', lines: '搜索 | T1' },
        {
          content: {
            tool: 'write_overview',
            args: { highlight: '两件事 E:7', lines: '搜索 | T1' },
            result: 'ok',
            overview: {
              highlight: { text: '两件事', refs: ['E:7'] },
              waiting: [{ text: '选一个', refs: ['Q1'], tasks: [] }],
              lines: [
                { name: '搜索', now: { text: '写后端', refs: [] }, rows: [{ text: '接口', refs: [], tasks: [1] }] },
              ],
              unplaced: [],
              tasks: [{ n: 1, status: 'doing', workers: ['build'] }],
              cited: { Q1: '哪一种' },
            },
          },
        },
      ),
      { scope: 'all', text: '两件事\n选一个\n搜索\n写后端\n接口' },
    ],
    [
      'an Artifact',
      workerCall('submit_artifact', { path: 'kb/a.md', title: '方案' }),
      { scope: 'all', text: '方案\nkb/a.md' },
    ],
    [
      'a Worker’s Task',
      workerCall('create_task', { title: '补测试', content: '三条' }),
      { scope: 'all', text: '补测试\n三条' },
    ],
    ['the Router’s tool called by a Worker', workerCall('record_decision', { chose: 'a', why: 'b' }), null],
  ];
  for (const [name, entry, expected] of examples)
    it(name, () => {
      expect(found(entry)).toEqual(expected);
    });

  it('says what belongs to a direct talk in a Worker’s session, taken over or not', async () => {
    const id = thread(
      said('路过说一句', { to: 'build', expects: 'info', content: { text: '路过说一句', via: 'session' } }),
      said('只对你说', { to: 'build', expects: null, content: { text: '只对你说', via: 'session' } }),
      { kind: 'worker.turn_end', expects: null, content: { reply: '好' } },
      { kind: 'worker.turn_end', expects: 'act', content: { reply: '交回' } },
      said('@build go', { to: 'build', expects: 'info' }),
      call('create_task', { title: 'a', content: 'b' }),
    );
    const { hits, totals } = await search(id);
    expect(hits.map((hit) => hit.inSession)).toEqual([false, false, false, true, true, true]);
    expect(totals).toEqual({ mine: 2, received: 2, all: 6 });
  });

  it('of the first words of a Coordinator started from Issues, only what the user wrote', async () => {
    const prefix = 'Work on #12.\n\n';
    const id = thread(said(prefix + '先看方案 Work'), said(prefix + '别的'));
    const start = { seq: 1, userTextStart: prefix.length };
    expect((await search(id, {}, start)).hits.map((hit) => hit.text)).toEqual([prefix + '别的', '先看方案 Work']);
    expect((await search(id, { query: 'work' }, start)).hits.at(-1)).toMatchObject({ hits: [[5, 9]], hitCount: 1 });
    expect((await search(id, { query: '#12' }, start)).totals).toEqual({ mine: 1, received: 0, all: 1 });
    // Started without a word: it is listed all the same, as words with only files are.
    const silent = thread(said('Work on #12.'));
    expect((await search(silent, {}, { seq: 1, userTextStart: 12 })).hits).toMatchObject([
      { text: '', cutStart: false, cutEnd: false },
    ]);
  });
});

describe('the words looked for', () => {
  it('are split at blanks, once each, ASCII letters lowered, eight at most', () => {
    expect(terms('')).toEqual([]);
    expect(terms(' \n\u3000')).toEqual([]);
    expect(terms('  Plan 方案\u3000PLAN\tÉ ')).toEqual(['plan', '方案', 'É']);
    expect(terms('a b c d e f g h i j')).toHaveLength(8);
    // Half a character is in no text: SQLite and JavaScript would not agree about it.
    expect(terms('\ud83d')).toEqual(['\ufffd']);
  });

  it('are all in one entry, in any order, in what was written and not in the fields around it', async () => {
    const id = thread(
      said('先做 Search 再发布'),
      { kind: 'router.turn_end', content: { reply: '发布了，SEARCH 也好了' } },
      call('open_worker', { name: 'search-dev', message: '发布' }),
      { kind: 'worker.turn_end', content: { reply: '好', cwd: '/search/发布' } },
      { kind: 'user.answer', content: { answers: [{ n: 12, option: '发布' }], note: '小心' } },
    );
    expect(await seqs(id, { query: '发布 search' })).toEqual([2, 1]);
    expect(await seqs(id, { query: '发布' })).toEqual([5, 3, 2, 1]);
    expect(await search(id, { query: '发布', scope: 'received' })).toMatchObject({
      totals: { mine: 2, received: 1, all: 4 },
    });
    // The number of a Question is not in what is stored: the text of an answer is put together.
    for (const query of ['q12', '整组补充']) expect(await seqs(id, { query })).toEqual([5]);
    expect(await seqs(id, { query: 'reply' })).toEqual([]);
  });

  it('are found through the escapes of the stored JSON', async () => {
    const id = thread(said('say "hi" at C:\\tmp'), said('\\n is not a line'));
    expect(await seqs(id, { query: '"HI"' })).toEqual([1]);
    expect(await seqs(id, { query: 'c:\\TMP' })).toEqual([1]);
    expect(await seqs(id, { query: '\\n' })).toEqual([2]);
    expect(await seqs(id, { query: '%' })).toEqual([]);
  });

  it('bring up the Status, which is not listed without any', async () => {
    const id = thread(
      said('开始'),
      call('write_status', { summary: '在写后端' }),
      call('create_task', { title: 'a', content: 'b' }),
    );
    expect(await search(id)).toMatchObject({
      totals: { mine: 1, received: 0, all: 2 },
      hits: [{ entry: { seq: 3 } }, { entry: { seq: 1 } }],
    });
    expect(await search(id, { query: '后端' })).toMatchObject({
      totals: { mine: 0, received: 0, all: 1 },
      hits: [{ entry: { seq: 2 } }],
    });
  });
});

describe('the stretch shown', () => {
  it('is the beginning without words, 300 characters at most', async () => {
    const id = thread(said('短'), said('😀'.repeat(301)));
    expect((await search(id)).hits).toMatchObject([
      { text: '😀'.repeat(300), cutStart: false, cutEnd: true, hits: [], hitCount: 0 },
      { text: '短', cutStart: false, cutEnd: false, hits: [], hitCount: 0 },
    ]);
  });

  it('starts 20 characters before the first place, and counts the places beyond it', async () => {
    const id = thread(said('😀'.repeat(50) + 'Plan' + '字'.repeat(400) + 'plan'));
    const [hit] = (await search(id, { query: 'plan' })).hits;
    expect(hit).toMatchObject({ cutStart: true, cutEnd: true, hits: [[40, 44]], hitCount: 2 });
    expect(hit!.text).toBe('😀'.repeat(20) + 'Plan' + '字'.repeat(276));
  });

  it('holds the whole first place, and marks no character twice', async () => {
    const long = 'x'.repeat(256);
    const id = thread(said('字'.repeat(100) + long), said('abcab'));
    expect((await search(id, { query: long })).hits[0]).toMatchObject({ hits: [[20, 276]], hitCount: 1 });
    expect((await search(id, { query: 'b ab bc' })).hits[0]).toMatchObject({
      hits: [
        [0, 2],
        [3, 5],
      ],
      hitCount: 2,
    });
  });
});

describe('a page', () => {
  it('is what is older than the cursor, which need not be there any more', async () => {
    const id = thread(said('1'), said('2', CANCELLED), said('3'), said('4'));
    const first = await search(id, { limit: 1 });
    expect(first).toMatchObject({ hits: [{ entry: { seq: 4 } }], before: 'E:4' });
    expect(await search(id, { limit: 1, before: 'E:4' })).toMatchObject({
      hits: [{ entry: { seq: 3 } }],
      before: 'E:3',
    });
    expect(await search(id, { limit: 1, before: 'E:3' })).toMatchObject({
      hits: [{ entry: { seq: 1 } }],
      before: null,
    });
    expect(await search(id, { before: 'E:2' })).toMatchObject({
      hits: [{ entry: { seq: 1 } }],
      before: null,
      totals: { all: 3 },
    });
    expect(await search(id, { before: 'E:1' })).toMatchObject({ hits: [], before: null });
  });

  it('is refused for a cursor, a size or a query that is none', async () => {
    const id = thread(said('1'));
    for (const input of [
      { before: '4' },
      { before: 'E:0' },
      { limit: 0 },
      { limit: 101 },
      { limit: 1.5 },
      { query: 'x'.repeat(257) },
    ])
      expect(await search(id, input).catch((e) => e), JSON.stringify(input)).toBeInstanceOf(RangeError);
  });
});

// Pieces that are hard for the two halves of the search to agree about: escapes of JSON, letters whose case
// only one of them would change, characters of two units, the names of the fields.
const piece = fc.constantFrom(
  ...[
    'a',
    'B',
    'aB',
    '方案',
    '搜索',
    '"',
    '\\',
    '\\n',
    '\n',
    '\t',
    '\u0001',
    'é',
    'É',
    'İ',
    'ß',
    '😀',
    '\ud83d',
    '\u2028',
  ],
  ...['Q1', '%', '_', "'", 'text', 'reply', ' ', '\u3000'],
);
const text = fc.oneof(
  { weight: 6, arbitrary: fc.array(piece, { maxLength: 12 }).map((pieces) => pieces.join('')) },
  {
    weight: 1,
    arbitrary: fc
      .tuple(fc.nat({ max: 330 }), piece, fc.nat({ max: 330 }), piece)
      .map(([before, one, after, two]) => '😀'.repeat(before) + one + '字'.repeat(after) + two),
  },
);
const entry: fc.Arbitrary<Written> = fc.oneof(
  fc
    .record({
      text,
      expects: fc.constantFrom('reply' as const, 'info' as const, null),
      more: fc.constantFrom({}, {}, { via: 'session' }, { recap: true }, { overview: true }),
    })
    .map(({ text, expects, more }) => said(text, { expects, content: { text, ...more } })),
  fc
    .array(fc.record({ n: fc.nat({ max: 12 }), option: text }), { maxLength: 3 })
    .chain((answers) =>
      fc
        .option(text)
        .map((note) => ({ kind: 'user.answer' as const, content: { answers, ...(note ? { note } : {}) } })),
    ),
  text.map((option) => ({ kind: 'user.answer' as const, content: { option } })),
  fc
    .tuple(fc.constantFrom('router.turn_end' as const, 'worker.turn_end' as const), text)
    .map(([kind, reply]) => ({ kind, content: { reply, error: 'aB 方案' } })),
  fc
    .tuple(fc.constantFrom('router', 'web'), text)
    .map(([to, text]) => ({ kind: 'worker.message' as const, to, content: { text } })),
  fc
    .tuple(
      fc.constantFrom('create_task', 'open_worker', 'write_status', 'archive_worker', 'send_fax'),
      text,
      text,
      fc.boolean(),
    )
    .map(([tool, title, content, rejected]) =>
      call(tool, { title, content, summary: content, name: 'aB', new_task: { title, content } }, { rejected }),
    ),
  text.map((text) => workerCall('comment_issue', { issue: 1, text })),
  text.map((text) => ({ kind: 'system.event' as const, content: { event: 'reminder_due', reminders: [{ text }] } })),
);
/** A Thread and a query for it: words of any pieces, or cut out of one of its entries, as shown and as stored. */
const asked = (most: number) =>
  fc
    .record({
      entries: fc.array(entry, { minLength: 1, maxLength: most }),
      words: fc.array(fc.array(piece, { minLength: 1, maxLength: 2 }), { maxLength: 2 }),
      from: fc.nat({ max: 11 }),
      cuts: fc.array(
        fc.record({
          stored: fc.nat({ max: 3 }).map((n) => n === 0),
          at: fc.nat({ max: 60 }),
          length: fc.integer({ min: 1, max: 3 }),
        }),
        { minLength: 1, maxLength: 2 },
      ),
      any: fc.nat({ max: 3 }).map((n) => n === 0),
      gap: fc.constantFrom(' ', '\u3000'),
    })
    .map(({ entries, words, from, cuts, any, gap }) => {
      const { content } = entries[from % entries.length]!;
      const stored = JSON.stringify(content);
      const shown = Object.values(content).find((value) => typeof value === 'string' && value !== '') ?? stored;
      const cut = cuts.map(({ stored: raw, at, length }) => {
        const whole = raw ? stored : String(shown);
        return whole.slice(at % whole.length, (at % whole.length) + length);
      });
      return { entries, query: (any ? words.map((pieces) => pieces.join('')) : cut).join(gap) };
    });

const lowered = (text: string) => text.replace(/[A-Z]/g, (letter) => letter.toLowerCase());

it('分段搜索与一次读完的结果、顺序、计数和游标相同', async () => {
  await fc.assert(
    fc.asyncProperty(asked(24), async ({ entries, query }) => {
      const coordinatorId = thread(...entries);
      const input = { query, scope: 'all' as const, limit: 2 };
      const scan = (size: number) => searchThread(db, { coordinatorId, input, viewer: 'router' }, searchSlices(size));
      const whole = await scan(Infinity);
      for (const size of [1, 7, 200]) expect(await scan(size)).toEqual(whole);
    }),
    { numRuns: runs(40) },
  );
});

it('没有命中的段也让出主线程，搜索中写入的回复留到下一次', async () => {
  const { id, of, sessions } = history(
    [said('one'), said('two'), said('three')],
    [{ session: 'as_1', turn: 1, text: 'needle' }],
  );
  let yields = 0,
    time = 0;
  const slices = searchSlices(
    1,
    () => (time += 20),
    async () => {
      if (++yields === 1) insertEntry(db, id, { ...WRITTEN, ...handedBack('needle', of('as_1'), 1) } as NewEntry);
    },
  );
  const result = await searchHistory(
    db,
    sessions,
    { coordinatorId: id, input: { query: 'needle', scope: 'all' } },
    slices,
  );
  expect(yields).toBeGreaterThanOrEqual(6);
  expect(result.hits).toMatchObject([{ seq: null, text: 'needle' }]);
});

describe('for any Thread and any query', () => {
  it('the search finds what reading every entry finds, and shows where', async () => {
    let matched = 0;
    await fc.assert(
      fc.asyncProperty(asked(12), async ({ entries, query }) => {
        const id = thread(...entries);
        const words = terms(query);
        // Slowly: every entry read, its text looked at, nothing left out by the database.
        const slow = readThread(db, id)
          .reverse()
          .flatMap((row) => {
            const part = entryText(row);
            const quiet = !words.length && row.content.tool === 'write_status';
            return part && !quiet && words.every((word) => lowered(part.text).includes(word))
              ? [{ seq: row.seq, ...part }]
              : [];
          });
        const by = Object.fromEntries(
          await Promise.all(
            SCOPES.map(async (scope) => [scope, await search(id, { query, scope, limit: 100 })] as const),
          ),
        );
        const numbers = (scope: SearchScope) => by[scope]!.hits.map((hit) => hit.entry.seq);
        expect(numbers('all')).toEqual(slow.map((hit) => hit.seq));
        for (const scope of ['mine', 'received'] as const)
          expect(numbers(scope)).toEqual(slow.filter((hit) => hit.scope === scope).map((hit) => hit.seq));
        const totals = Object.fromEntries(SCOPES.map((scope) => [scope, numbers(scope).length]));
        for (const scope of SCOPES) expect(by[scope]!.totals).toEqual(totals as Record<SearchScope, number>);
        if (words.length) matched += slow.length;

        for (const { entry, text, cutStart, cutEnd, hits, hitCount } of by.all!.hits) {
          const whole = slow.find((hit) => hit.seq === entry.seq)!.text;
          if (!cutStart) expect(whole.startsWith(text)).toBe(true);
          if (!cutEnd) expect(whole.endsWith(text)).toBe(true);
          expect(whole).toContain(text);
          expect(text.length < whole.length).toBe(cutStart || cutEnd);
          if (whole.isWellFormed()) expect(text.isWellFormed()).toBe(true);
          for (const [start, end] of hits) expect(words).toContain(lowered(text.slice(start, end)));
          for (const [n, [start]] of hits.entries()) expect(start).toBeGreaterThanOrEqual(hits[n - 1]?.[1] ?? 0);
          expect(hits.length > 0).toBe(words.length > 0);
          expect(hitCount).toBeGreaterThanOrEqual(hits.length);
        }
      }),
    );
    expect(matched).toBeGreaterThan(100);
  });

  it('its pages put together are the whole, once each', async () => {
    await fc.assert(
      fc.asyncProperty(
        asked(12),
        fc.constantFrom(...SCOPES),
        fc.integer({ min: 1, max: 7 }),
        async ({ entries, query }, scope, limit) => {
          const id = thread(...entries);
          const whole = await search(id, { query, scope, limit: 100 });
          const pages = [];
          for (let before: string | undefined, more = true; more; ) {
            const page = await search(id, { query, scope, limit, before });
            expect(page.totals).toEqual(whole.totals);
            expect(page.hits.length).toBeLessThanOrEqual(limit);
            pages.push(...page.hits);
            expect(pages.length).toBeLessThanOrEqual(whole.hits.length);
            more = page.before !== null;
            before = page.before ?? undefined;
          }
          expect(pages).toEqual(whole.hits);
        },
      ),
    );
  });

  it('cancelled words are in no result', async () => {
    const MARK = 'qzx';
    await fc.assert(
      fc.asyncProperty(
        asked(12),
        fc.array(fc.boolean(), { minLength: 12, maxLength: 12 }),
        fc.boolean(),
        async ({ entries, query: other }, gone, marked) => {
          const query = marked ? MARK : other;
          const id = thread(...entries.map((entry, n) => (gone[n] ? said(MARK + ' aB 方案', CANCELLED) : entry)));
          for (const scope of SCOPES) {
            const result = await search(id, { query, scope, limit: 100 });
            expect(result.hits.filter((hit) => hit.text.includes(MARK))).toEqual([]);
            if (query === MARK) expect(result.totals).toEqual({ mine: 0, received: 0, all: 0 });
          }
        },
      ),
    );
  });
});

/** What a Worker wrote in a session of its own on the way: the session, its turn, the words. */
interface Passage {
  session: string;
  turn: number | null;
  text: string;
  at?: string;
}

/**
 * A Thread whose Workers have sessions: `as_1`, `as_2` of build and `as_3` of web are its own, any other is not
 * (another Coordinator's, the Router's). The sessions package's `said`, over these passages.
 */
function history(entries: Written[], passages: Passage[]) {
  const id = thread(...entries);
  const of = (session: string) => `${id}-${session}`;
  const registered = [
    ['build', 1, 'as_1'],
    ['build', 2, 'as_2'],
    ['web', 1, 'as_3'],
  ] as const;
  for (const [name, n, session] of registered)
    db.insert(crdWorkerSessions)
      .values({ coordinatorId: id, name, n, sessionId: of(session), startedAt: WRITTEN.at })
      .run();
  for (const row of readThread(db, id).filter((row) => row.sessionId))
    db.update(crdEntries)
      .set({ sessionId: of(row.sessionId!) })
      .where(and(eq(crdEntries.coordinatorId, id), eq(crdEntries.seq, row.seq)))
      .run();
  const items: SaidText[] = passages.map(({ session, turn, text, at = WRITTEN.at }, n) => ({
    sessionId: of(session),
    id: n + 1,
    turn,
    at,
    text,
  }));
  const sessions = {
    said: (ids: readonly string[], words: readonly string[]) =>
      items.filter((item) => ids.includes(item.sessionId) && words.every((word) => lowered(item.text).includes(word))),
  };
  const find = (input: Partial<SearchInput> = {}) =>
    searchHistory(db, sessions, { coordinatorId: id, input: { query: '', scope: 'all', limit: 100, ...input } });
  /** Each result in a word: an entry by its seq, a passage by its text. */
  const names = async (input: Partial<SearchInput> = {}) =>
    (await find(input)).hits.map((hit) => ('entry' in hit ? hit.entry.seq : hit.text));
  return { id, of, items, find, names, sessions };
}
const handedBack = (reply: string, session: string, turn: number, more: Partial<Written> = {}): Written => ({
  kind: 'worker.turn_end',
  from: session === 'as_3' ? 'web' : 'build',
  expects: 'act',
  content: { reply },
  sessionId: session,
  turn,
  ...more,
});

const hour = (n: number) => `2026-12-22T${String(n).padStart(2, '0')}:00:00.000Z`;

describe('what the Workers wrote in their sessions', () => {
  it('is found by its words, in 「all」 only, each with the reply of its turn', async () => {
    const { of, find, names } = history(
      [said('plan'), handedBack('done', 'as_1', 1), handedBack('plan done', 'as_3', 1), said('plan again')],
      [
        { session: 'as_1', turn: 1, text: 'my PLAN: read first', at: '2026-12-22T01:00:00.000Z' },
        { session: 'as_1', turn: 1, text: 'nothing of it' },
        { session: 'as_3', turn: 1, text: 'the plan holds' },
        { session: 'as_other', turn: 1, text: 'the plan of another' },
      ],
    );
    const totals = { mine: 2, received: 1, all: 5 };
    expect((await find({ query: 'plan' })).totals).toEqual(totals);
    expect((await find({ query: 'plan', scope: 'mine' })).totals).toEqual(totals);
    expect(await names({ query: 'plan', scope: 'mine' })).toEqual([4, 1]);
    expect(await names({ query: 'plan', scope: 'received' })).toEqual([3]);
    // Under the reply of its turn, whether that is found too or not.
    expect(await names({ query: 'plan' })).toEqual([4, 3, 'the plan holds', 'my PLAN: read first', 1]);
    expect((await find({ query: 'plan' })).hits[3]).toEqual({
      said: { worker: 'build', n: 1, sessionId: of('as_1'), item: 1, turn: 1, at: '2026-12-22T01:00:00.000Z' },
      seq: 2,
      inSession: false,
      text: 'my PLAN: read first',
      cutStart: false,
      cutEnd: false,
      hits: [[3, 7]],
      hitCount: 1,
    });
  });

  it('is not listed without any words, nor counted', async () => {
    const { find, names } = history([said('plan')], [{ session: 'as_1', turn: 1, text: 'my plan' }]);
    expect(await names()).toEqual([1]);
    expect((await find({ query: ' \n' })).totals).toEqual({ mine: 1, received: 0, all: 1 });
  });

  it('is left out where it is what the Worker replied with: that is in the Thread', async () => {
    const { names } = history(
      [handedBack('the plan is done', 'as_1', 1), handedBack('the plan is done', 'as_1', 2)],
      [
        { session: 'as_1', turn: 1, text: 'the plan' },
        { session: 'as_1', turn: 1, text: 'the plan is done' },
        { session: 'as_1', turn: 3, text: 'the plan is done' },
      ],
    );
    expect(await names({ query: 'plan' })).toEqual(['the plan is done', 2, 1, 'the plan']);
  });

  it('stands by its own time among the rest while its turn has no reply in the Thread', async () => {
    const { find, names } = history(
      [
        said('plan 1', { at: hour(1) }),
        handedBack('plan 2', 'as_1', 1, { at: hour(5) }),
        handedBack('not found', 'as_1', 2, { at: hour(7) }),
        said('plan 4', { at: hour(8) }),
      ],
      [
        { session: 'as_1', turn: 3, text: 'plan at 9', at: hour(9) },
        // At the very time of an entry: not older than it.
        { session: 'as_1', turn: 3, text: 'plan at 8', at: hour(8) },
        { session: 'as_3', turn: 1, text: 'plan at 6', at: hour(6) },
        { session: 'as_1', turn: null, text: 'plan at 3', at: hour(3) },
        { session: 'as_3', turn: 1, text: 'plan at 0', at: hour(0) },
        // On the way to a reply: under it, with those of the others by their times.
        { session: 'as_1', turn: 1, text: 'plan at 4, handed back at 5', at: hour(4) },
        { session: 'as_1', turn: 1, text: 'plan at 2, handed back at 5', at: hour(2) },
        { session: 'as_1', turn: 2, text: 'plan at 6.5, handed back at 7', at: hour(6).replace(':00', ':30') },
      ],
    );
    const listed = [
      'plan at 9',
      'plan at 8',
      4,
      'plan at 6.5, handed back at 7',
      'plan at 6',
      2,
      'plan at 4, handed back at 5',
      'plan at 3',
      'plan at 2, handed back at 5',
      1,
      'plan at 0',
    ];
    expect(await names({ query: 'plan' })).toEqual(listed);
    expect((await find({ query: 'plan at' })).hits.map((hit) => ('said' in hit ? hit.seq : 'entry'))).toEqual([
      null,
      null,
      3,
      null,
      2,
      null,
      2,
      null,
    ]);
  });

  it('keeps the order of the Thread where the clock went back in it', async () => {
    const { names } = history(
      [5, 4, 3, 6].map((at, n) => said(`plan ${n + 1}`, { at: hour(at) })),
      [2, 3, 4, 5, 6].map((at) => ({ session: 'as_1', turn: 1, text: `plan at ${at}`, at: hour(at) })),
    );
    // Those of 2 to 4 are older than entry 1, so than all after it as well.
    expect(await names({ query: 'plan' })).toEqual([
      'plan at 6',
      4,
      'plan at 5',
      3,
      2,
      1,
      'plan at 4',
      'plan at 3',
      'plan at 2',
    ]);
  });

  it('says when its turn was only talk between the user and the Worker', async () => {
    const { find } = history(
      [handedBack('told', 'as_1', 1, { expects: null })],
      [{ session: 'as_1', turn: 1, text: 'my plan' }],
    );
    expect((await find({ query: 'plan' })).hits).toMatchObject([{ seq: 1, inSession: true }]);
  });

  it('is neither missed nor listed twice when its turn gets its reply between two pages', async () => {
    const passages = [1, 3, 4].map((at) => ({ session: 'as_1', turn: 1, text: `plan at ${at}`, at: hour(at) }));
    const { id, of, items, find, names } = history(
      [said('plan 1', { at: hour(0) }), said('plan 2', { at: hour(2) }), said('plan 3', { at: hour(5) })],
      passages,
    );
    const listed = [3, 'plan at 4', 'plan at 3', 2, 'plan at 1', 1];
    expect(await names({ query: 'plan' })).toEqual(listed);
    const firsts = await Promise.all(listed.map((_, n) => find({ query: 'plan', limit: n + 1 })));
    // It says again what was in one of them, after more that the words are in.
    insertEntry(db, id, { ...WRITTEN, ...said('plan 4', { at: hour(6) }) } as NewEntry);
    insertEntry(db, id, { ...WRITTEN, ...handedBack('plan at 3', of('as_1'), 1, { at: hour(7) }) } as NewEntry);
    items.push({ sessionId: of('as_1'), id: 9, turn: 2, at: hour(8), text: 'plan at 8' });
    for (const [n, first] of firsts.entries()) {
      if (n === listed.length - 1) expect(first.before).toBeNull();
      else expect(await names({ query: 'plan', before: first.before! })).toEqual(listed.slice(n + 1));
    }
    // Asked anew, they are where the reply is, which the one it repeats is not listed beside.
    expect(await names({ query: 'plan' })).toEqual(['plan at 8', 5, 'plan at 4', 'plan at 1', 4, 3, 2, 1]);
  });

  it('is not missed when what it stood under is cancelled between two pages', async () => {
    const { id, find, names } = history(
      [said('plan 1', { at: hour(0) }), said('plan 2', { at: hour(5) })],
      [1, 2].map((at) => ({ session: 'as_1', turn: 1, text: `plan at ${at}`, at: hour(at) })),
    );
    const { before } = await find({ query: 'plan', limit: 2 });
    db.update(crdEntries)
      .set(CANCELLED)
      .where(and(eq(crdEntries.coordinatorId, id), eq(crdEntries.seq, 2)))
      .run();
    expect(await names({ query: 'plan', before: before! })).toEqual(['plan at 1', 1]);
  });

  it('refuses a cursor that is none', async () => {
    const { find } = history([said('plan')], [{ session: 'as_1', turn: 1, text: 'my plan' }]);
    for (const before of ['', '~', '@1', 'E:1~', 'E:1@', 'E:1@x', 'E:1~a~b', 'S:1', '~a~b~0'])
      expect(await find({ query: 'plan', before }).catch((e) => e), before).toBeInstanceOf(RangeError);
  });

  it('for any Thread, passages and query: what looking at each finds, in pages that put together are the whole', async () => {
    const words = text.filter((text) => text.trim() !== '');
    const work = fc.record({
      session: fc.constantFrom('as_1', 'as_2', 'as_3', 'as_4'),
      turn: fc.option(fc.integer({ min: 1, max: 3 })),
      texts: fc.array(words, { minLength: 2, maxLength: 4 }),
      reply: fc.constantFrom(null, null, 'the last text', 'the last text', 'aB 方案'),
      at: fc.nat(5),
    });
    let [found, dropped, among, late] = [0, 0, 0, 0];
    await fc.assert(
      fc.asyncProperty(
        asked(8),
        fc.uniqueArray(work, {
          minLength: 1,
          maxLength: 6,
          size: 'max',
          selector: (work) => `${work.session} ${work.turn}`,
        }),
        fc.option(fc.record({ from: fc.nat(17), at: fc.nat(60), length: fc.integer({ min: 1, max: 3 }) }), { freq: 5 }),
        fc.constantFrom(...SCOPES, 'all' as const, 'all' as const),
        fc.integer({ min: 1, max: 5 }),
        fc.array(fc.constantFrom(0, 0, 1, 1, -1), { minLength: 22, maxLength: 22 }),
        fc.boolean(),
        async ({ entries, query: other }, works, cut, scope, limit, steps, back) => {
          let clock = 1;
          const times = steps.map((step) => hour((clock = Math.max(0, clock + (back ? step : Math.abs(step))))));
          const passages = works.flatMap(({ texts, at, ...rest }) =>
            texts.map((text, n) => ({ ...rest, text, at: hour(at + n) })),
          );
          const backs = works.flatMap(({ session, turn, reply, texts }) =>
            reply === null || turn === null || session === 'as_4'
              ? []
              : [handedBack(reply === 'the last text' ? texts.at(-1)! : reply, session, turn)],
          );
          const whence = cut && passages[cut.from % passages.length]!.text;
          const query = whence ? whence.slice(cut.at % whence.length, (cut.at % whence.length) + cut.length) : other;
          // The user says the words again after each, so that there is something for the passages to be among.
          const thread = [...entries.flatMap((entry) => [entry, said(query)]), ...backs].map((entry, n) => ({
            ...entry,
            at: times[n]!,
          }));
          const { id, of, items, find } = history(thread, passages);
          const words = terms(query);
          const whole = await find({ query, scope });
          const inThread = whole.hits.filter((hit) => 'entry' in hit);
          expect(inThread).toEqual((await search(id, { query, scope, limit: 100 })).hits);
          const rows = readThread(db, id);
          const expected = items.flatMap((item) => {
            const end = rows.find(
              (row) => row.kind === 'worker.turn_end' && row.sessionId === item.sessionId && row.turn === item.turn,
            );
            if (!words.length || item.sessionId.endsWith('as_4')) return [];
            if (!words.every((word) => lowered(item.text).includes(word))) return [];
            const repeated = end?.content.reply === item.text;
            if (repeated) dropped++;
            return repeated ? [] : [{ item: item.id, seq: end?.seq ?? null }];
          });
          expect(whole.totals.all).toBe((await search(id, { query, limit: 100 })).totals.all + expected.length);
          const listed = whole.hits.flatMap((hit) => ('said' in hit ? [{ item: hit.said.item, seq: hit.seq }] : []));
          expect([...listed].sort((a, b) => a.item - b.item)).toEqual(scope === 'all' ? expected : []);
          // By the entry each stands at; those with none by their time, so with all of these in their order by it.
          const at = whole.hits.map((hit) => ('entry' in hit ? hit.entry.seq : hit.seq));
          const placed = at.filter((seq) => seq !== null);
          expect(placed).toEqual([...placed].sort((a, b) => b - a));
          const time = (hit: SearchHit) => ('entry' in hit ? hit.entry.at : hit.said.at);
          for (const [n, hit] of whole.hits.entries()) {
            if (at[n] !== null) continue;
            const [above, below] = [whole.hits.slice(0, n), whole.hits.slice(n + 1)].map((hits) =>
              hits.filter((hit) => 'entry' in hit || hit.seq === null).map(time),
            );
            // Nothing below is later than it. Above, something may be older only where the clock went back.
            expect(below!.filter((other) => other > time(hit))).toEqual([]);
            if (!back) expect(above!.filter((other) => other < time(hit))).toEqual([]);
            if (above!.length && below!.length) among++;
          }
          found += expected.length;

          const pages: typeof whole.hits = [];
          // Whatever comes into the Thread once the first is read: the replies still out, and what the user says.
          const coming = works.flatMap(({ session, turn, reply, texts }) =>
            reply === null && turn !== null && session !== 'as_4' ? [handedBack(texts[0]!, of(session), turn)] : [],
          );
          for (let before: string | undefined, more = true; more; ) {
            const page = await find({ query, scope, limit, before });
            expect(page.totals).toEqual(whole.totals);
            pages.push(...page.hits);
            expect(pages.length).toBeLessThanOrEqual(whole.hits.length);
            more = page.before !== null;
            before = page.before ?? undefined;
            const next = coming.pop();
            if (!more || !next) continue;
            late++;
            for (const entry of [next, said(query)])
              insertEntry(db, id, { ...WRITTEN, from: 'user', ...entry, at: hour(20) } as NewEntry);
          }
          expect(pages).toEqual(whole.hits);
        },
      ),
    );
    expect(found).toBeGreaterThan(100);
    expect(dropped).toBeGreaterThan(20);
    expect(among).toBeGreaterThan(20);
    expect(late).toBeGreaterThan(20);
  });
});

describe('for the Router and the advisors', () => {
  const all = (id: string, input: Partial<NarrowedInput>, viewer: SearchViewer, beforeSeq?: number) =>
    searchThread(db, {
      coordinatorId: id,
      input: { query: '', scope: 'all', limit: 100, ...input },
      viewer,
      beforeSeq,
    });
  const numbers = async (...args: Parameters<typeof all>) => (await all(...args)).hits.map((hit) => hit.entry.seq);

  it('the search finds what the user’s does, but for what is hidden from each of them', async () => {
    let [found, hidden, reminders] = [0, 0, 0];
    const reminder = text.chain((text) =>
      fc.constantFrom(
        call('set_reminder', { after_minutes: 5, text }, { links: ['R1'] }),
        call('cancel_question', { id: 'Q1', reason: text }, { links: ['Q1'] }),
        call('create_task', { title: text, content: 'aB 方案' }, { links: ['T1', 'R2'] }),
      ),
    );
    await fc.assert(
      fc.asyncProperty(asked(12), fc.array(reminder, { maxLength: 6 }), async ({ entries, query }, more) => {
        const id = thread(...entries, ...more);
        const rows = new Map(readThread(db, id).map((row) => [row.seq, row]));
        const user = await numbers(id, { query }, 'user');
        const router = user.filter((seq) => !hiddenFromRouter(rows.get(seq)!));
        const advisor = router.filter((seq) => !isReminderEntry(rows.get(seq)!));
        expect(await numbers(id, { query }, 'router')).toEqual(router);
        expect(await numbers(id, { query }, 'advisor')).toEqual(advisor);
        found += router.length;
        hidden += user.length - router.length;
        reminders += router.length - advisor.length;
      }),
    );
    expect(found).toBeGreaterThan(100);
    expect(hidden).toBeGreaterThan(20);
    expect(reminders).toBeGreaterThan(20);
  });

  it('and on a Thread with nothing hidden, exactly what the user’s does', async () => {
    let found = 0;
    await fc.assert(
      fc.asyncProperty(asked(12), async ({ entries, query }) => {
        const id = thread(...entries.map((entry) => ({ ...entry, expects: entry.expects ?? ('info' as const) })));
        expect(await numbers(id, { query }, 'router')).toEqual(await numbers(id, { query }, 'user'));
        found += (await numbers(id, { query }, 'router')).length;
      }),
    );
    expect(found).toBeGreaterThan(100);
  });

  it('is narrowed by who and when, and counts by who', async () => {
    const at = (day: number, hour = 12) => new Date(2026, 11, day, hour, 30, 45).toISOString();
    const id = thread(
      said('plan 1', { at: at(1) }),
      { kind: 'router.turn_end', content: { reply: 'plan 2' }, at: at(2) },
      { kind: 'worker.turn_end', expects: 'act', content: { reply: 'plan 3' }, at: at(3) },
      { kind: 'worker.message', to: 'build', from: 'web', content: { text: 'plan 4' }, at: at(3, 23) },
      { ...workerCall('create_task', { title: 'plan 5', content: '' }), at: at(4, 0) },
      call('create_task', { title: 'plan 6', content: '' }, { at: at(5) }),
      { kind: 'user.answer', content: { answers: [{ n: 1, option: 'plan 7' }] }, at: at(6) },
    );
    const by = (input: Partial<NarrowedInput>) => numbers(id, { query: 'plan', ...input }, 'router');
    expect(await by({ from: 'user' })).toEqual([7, 1]);
    expect(await by({ from: 'router' })).toEqual([6, 2]);
    expect(await by({ from: 'build' })).toEqual([5, 3]);
    expect(await by({ from: 'web' })).toEqual([4]);
    expect(await by({ from: 'nobody' })).toEqual([]);
    const span = (day: string) => localSpan(day)!;
    expect(await by({ since: span('2026-12-03').from, until: span('2026-12-03').to })).toEqual([4, 3]);
    expect(await by({ since: span('2026-12-03T12:30').from })).toEqual([7, 6, 5, 4, 3]);
    // The minute given is in, with its seconds.
    expect(await by({ until: span('2026-12-03 12:30').to })).toEqual([3, 2, 1]);
    expect(await by({ until: span('2026-12-03 12:29').to })).toEqual([2, 1]);
    const speakers = new Map([
      ['user', 2],
      ['router', 2],
      ['build', 2],
      ['web', 1],
    ]);
    expect((await all(id, { query: 'plan' }, 'router')).speakers).toEqual(speakers);
    expect(await all(id, { query: 'plan', before: 'E:4', since: span('2026-12-02').from }, 'router')).toMatchObject({
      speakers: speakers.set('user', 1),
      hits: [{ entry: { seq: 3 } }, { entry: { seq: 2 } }],
    });
    expect(await numbers(id, { query: 'plan' }, 'router', 3)).toEqual([2, 1]);
  });

  it('takes a local day or minute, as the entries’ times are shown, and nothing else', () => {
    for (const text of [
      '2026-02-30',
      '2026-13-01',
      '2026-12-18T24:01',
      '2026-12-18T10',
      '12-18',
      'today',
      '2026-12-18T10:00Z',
    ])
      expect(localSpan(text), text).toBeUndefined();
    fc.assert(
      fc.property(fc.date({ min: new Date(2020, 0, 1), max: new Date(2035, 0, 1), noInvalidDate: true }), (date) => {
        const shown = localTime(date.toISOString()).slice(0, 16);
        for (const text of [shown, shown.replace(' ', 'T'), shown.slice(0, 10)]) {
          const { from, to } = localSpan(text)!;
          expect(localTime(from).slice(0, text.length)).toBe(shown.slice(0, text.length));
          expect(from <= date.toISOString() && date.toISOString() < to).toBe(true);
        }
      }),
    );
  });
});

describe('Coordinators.search', () => {
  it('reads one Coordinator, also an ended one, and writes nothing', async () => {
    const w = await scripted();
    const [id, other] = [w.create(), w.create()];
    w.say(id, 'find the plan');
    w.coordinators.cancelMessage(id, w.say(id, 'never mind the plan'));
    w.say(other, 'another plan');
    await w.settle();
    w.coordinators.end(id);
    const before = w.thread(id);
    const result = await w.coordinators.search(id, { query: 'plan', scope: 'mine' }, 'user');
    expect(result.hits.map((hit) => hit.text)).toEqual(['find the plan']);
    expect(w.thread(id)).toEqual(before);
  });

  it('finds for the user what a Worker wrote in its session, during its turn and after', async () => {
    const t = await directWorld();
    const { w, id } = t;
    const sessions = () => w.coordinators.worker(id, NAME)!.sessions;
    expect(w.call(id, 'message_worker', { name: NAME, message: 'Next.' }).ok).toBe(true);
    await w.settle();
    const input = t.lastInput().inputId;
    w.device.emitAll(t.session(), [
      ...claude.taken(input),
      claude.text('halfway: qzx-working'),
      claude.toolCall('tool-1', 'Bash', { command: 'cat qzx-working' }),
      claude.toolResult('tool-1', 'qzx-working'),
    ]);
    await w.settle();
    const find = (viewer: SearchViewer) => w.coordinators.search(id, { query: 'qzx-working', scope: 'all' }, viewer);
    const { n, sessionId } = sessions().at(-1)!;
    expect((await find('user')).hits).toMatchObject([
      { seq: null, text: 'halfway: qzx-working', said: { worker: NAME, n, sessionId } },
    ]);
    w.device.emitAll(t.session(), [claude.text('All done.'), claude.result({ inputs: [input], reply: 'All done.' })]);
    await w.settle();
    const end = t.turnEnds().at(-1)!;
    expect(end.content.reply).toBe('All done.');
    expect((await find('user')).hits).toMatchObject([{ seq: end.seq, said: { turn: end.turn } }]);
    expect((await find('user')).totals).toEqual({ mine: 0, received: 0, all: 1 });
    for (const viewer of ['router', 'advisor'] as const) expect((await find(viewer)).totals.all).toBe(0);
    expect((await w.coordinators.search(id, { query: 'All done.', scope: 'all' }, 'user')).hits).toMatchObject([
      { entry: { seq: end.seq } },
    ]);
  });

  it('leaves out for the Router what is hidden from it', async () => {
    const w = await scripted();
    const id = w.create();
    w.say(id, 'find the plan');
    insertEntry(w.db, id, {
      ...WRITTEN,
      ...said('the private plan', {
        to: 'build',
        expects: null,
        content: { text: 'the private plan', via: 'session' },
      }),
    } as NewEntry);
    const texts = async (viewer: SearchViewer) =>
      (await w.coordinators.search(id, { query: 'plan', scope: 'all' }, viewer)).hits.map((hit) => hit.text);
    expect(await texts('user')).toEqual(['the private plan', 'find the plan']);
    expect(await texts('router')).toEqual(['find the plan']);
    // Not one of the talk the world's end knows about.
    w.db.delete(crdEntries).where(eq(crdEntries.seq, 2)).run();
  });

  it('knows about every tool of the package: what of its calls can be searched, or that nothing can', async () => {
    const w = await seam();
    const id = w.create({ features: { notify_router: true, worker_messages: true } });
    w.say(id, 'go');
    await w.settle();
    await w.started(id);
    const names = {
      router: new Set(w.coordinators.routerTools().map((tool) => tool.name)),
      worker: new Set<string>(),
    };
    configureAdvisor(w, id);
    for (const name of ['plan', 'advisor']) {
      expect(w.call(id, 'open_worker', { name, role: name, message: 'go', can_write_tasks: true }).ok).toBe(true);
      const sessionId = currentSession(w.db, id, name)!.sessionId;
      for (const tool of w.coordinators.toolsFor({ coordinatorId: id, sessionId })) names.worker.add(tool.name);
    }
    expect(names.worker.size).toBeGreaterThan(8);
    // A tool that is in neither: decide in src/search.ts whether the user would look for what its calls say.
    for (const who of ['router', 'worker'] as const) {
      const searched = Object.keys(SEARCHED_CALLS[who]);
      const decided = [...searched, ...UNSEARCHED_CALLS[who]];
      expect([...names[who]].filter((name) => !decided.includes(name))).toEqual([]);
      expect(searched.filter((name) => UNSEARCHED_CALLS[who].includes(name))).toEqual([]);
    }
  });
});
