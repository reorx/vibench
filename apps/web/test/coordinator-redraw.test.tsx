import { QueryClientProvider } from '@tanstack/react-query';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { afterEach, expect, test, vi } from 'vitest';
import { cdp, page } from 'vitest/browser';
import { waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { routes } from '@/app/routes.tsx';
import { ThemeProvider } from '@/app/theme.tsx';
import type { DeckAttentionResponse } from '@/lib/api/types.ts';
import { workerDraftKey } from '@/lib/coordinator-draft.ts';
import { queryKeys } from '@/lib/query-keys.ts';
import { RECENT_KEY } from '@/lib/recent-coordinators.ts';
import { forgetRedraws, redraws } from '@/lib/redraws.ts';
import {
  idle,
  itemsOf,
  question,
  routerCall,
  routerReply,
  userSays,
  worker,
  workerMessage,
} from '@/storybook/coordinator/build.ts';
import { appStart } from '@/storybook/coordinator/home-demo.ts';
import { demoStartFailed, routerAt } from '@/storybook/coordinator/work-demo.ts';
import { coordinatorOf, playCoordinator } from '@/storybook/fake-server/coordinators.ts';
import {
  answerDrafts,
  coordinatorDrafts,
  openVersions,
  queryClient,
  server,
  stream,
  sync,
} from '@/storybook/runtime.ts';
import { LONG_THREAD_ID as ID, longThreadCoordinator } from '@/storybook/scenes/coordinator-long-thread.ts';
import { coordinatorWorld } from '@/storybook/scenes/coordinators.ts';
import '@/index.css';

// The work page redraws only what changed (kb/plans/2026-12-18-coordinator-page-render-cost.md): counted runs of
// the page (`Opened`), of the Thread's blocks (`ThreadPiece`) and of the Markdown replies (`Rich`), by
// lib/redraws.ts, not time. And the other way round: what did change is drawn anew.

const LONG = { timeout: 4000 };
const ROUTER = '对 Coordinator 说，或用 @名字 对某个 Worker 说';
const WORKER = 'search-api';
/** Finished blocks from the long Thread's data; then one with long words, then the one being worked on. */
const DONE = 4;
const WORDS = DONE + 1;
const LAST = DONE + 2;

const session = () => cdp() as unknown as { send: (method: string, params?: object) => Promise<unknown> };
const insert = (text: string) => session().send('Input.insertText', { text });
/** What the last change set off has gone through the page. */
const settled = async () => {
  for (let i = 0; i < 3; i += 1) await new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
};

async function startCounting() {
  await settled();
  forgetRedraws();
}

let mounted: { root: Root; host: HTMLElement } | undefined;

afterEach(() => {
  mounted?.root.unmount();
  mounted?.host.remove();
  mounted = undefined;
  stream.stop();
  sync.dispose();
  queryClient.clear();
  coordinatorDrafts.clear();
  answerDrafts.clearAll();
  vi.useRealTimers();
});

/**
 * Finished blocks with Markdown replies, the next with a Worker's long words, a Question to the user and
 * a reply naming a Worker not opened yet, and a last one the Router is working on; beside it the three
 * Coordinators of the home page.
 */
function world(alreadyRead: boolean) {
  const record = longThreadCoordinator(DONE);
  const { work } = record.demo;
  const at = record.demo.now.toISOString();
  let seq = work.entries.at(-1)!.seq;
  const said = workerMessage(++seq, at, { id: `as_${WORKER}`, n: 1, who: WORKER }, 1, '一行话\n'.repeat(20));
  work.entries = [
    ...work.entries,
    { ...said, placement: { ...said.placement, inBatch: WORDS } },
    routerCall(++seq, at, WORDS, 'ask_user', {}, ['Q1']),
    routerReply(++seq, at, WORDS, '下一步交给 late-worker 去做。'),
    userSays(++seq, at, '再看看测试', LAST),
  ];
  work.questions = [question(1, '评论要不要一起搜？', { askedEntry: seq - 1, createdAt: at })];
  work.blocks = [...work.blocks, { n: WORDS, state: 'done' }, { n: LAST, state: 'processing' }];
  work.router = { ...routerAt('processing', at, { n: 1, id: 'as_router' }), currentBlock: LAST };
  // A read receipt changes Opened independently of typing. Start the input test at the end
  // so useThreadRead cannot schedule a change while we count, even with the Question panel open.
  if (alreadyRead) record.readSeq = seq;
  const held = coordinatorWorld({ coordinators: [record, ...appStart().coordinators] });
  held.answers = Object.fromEntries(Object.keys(server.api).map((call) => [call, { delayMs: 0 }]));
  return held;
}

async function mount(url: string, alreadyRead: boolean, phone = false, state?: object) {
  if (phone) await page.viewport(390, 844);
  else await page.viewport(1440, 900);
  // Another test's visits would draw whole pages in the background during these counts.
  localStorage.removeItem(RECENT_KEY);
  server.reset(world(alreadyRead));
  openVersions();
  stream.start();
  const host = document.createElement('div');
  host.style.height = '100vh';
  document.body.append(host);
  const root = createRoot(host);
  mounted = { root, host };
  root.render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <RouterProvider
          router={createMemoryRouter(routes, { initialEntries: [state ? { pathname: url, state } : url] })}
        />
      </ThemeProvider>
    </QueryClientProvider>,
  );
  return within(host);
}

async function app(url: string, alreadyRead: boolean) {
  const canvas = await mount(url, alreadyRead);
  return { canvas, thread: within(await canvas.findByRole('main', { name: 'Thread' }, LONG)) };
}

for (const name of ['CoordinatorRow', 'PhoneRow']) {
  test(`${name}：别处改名只重画改名的行，没变化的推送不重画任何行`, async () => {
    const phone = name === 'PhoneRow';
    await mount(phone ? paths.coordinators() : paths.coordinator(ID), true, phone);
    const label = () => document.querySelector('[data-key="c-search"] .sb-hit .nm')?.textContent;
    await expect.poll(label, LONG).toBeTruthy();
    await expect.poll(() => queryClient.isFetching(), LONG).toBe(0);
    await startCounting();
    playCoordinator(server, 'c-search', (demo) => ({ ...demo, work: { ...demo.work, title: '搜索二期' } }));
    await expect.poll(label, LONG).toBe('搜索二期');
    await settled();
    expect.soft(redraws(name)).toEqual(['c-search']);
    expect.soft(redraws('RowLink')).toEqual(['c-search']);
    forgetRedraws();
    playCoordinator(server, 'c-search', (demo) => demo);
    await settled();
    await expect.poll(() => queryClient.isFetching(), LONG).toBe(0);
    await settled();
    expect(redraws(name)).toEqual([]);
    expect(redraws('RowLink')).toEqual([]);
  });
}

for (const next of [false, true]) {
  test(`手机工作页：待办里改名的 Coordinator ${next ? '是下一件，更新名字' : '不在本轮，整页不重画'}`, async () => {
    const round = { current: 'c-search:done', remaining: next ? ['c-proc:'] : [], skipped: [] };
    await mount(paths.coordinator('c-search'), true, true, { round });
    const label = () => document.querySelector('.mob-next-go b')?.textContent;
    await expect.poll(label, LONG).toBeTruthy();
    await expect.poll(() => sync.coordinators.detail('c-search')?.detail.readSeq, LONG).toBeTypeOf('number');
    await expect.poll(() => queryClient.isFetching(), LONG).toBe(0);
    await startCounting();
    playCoordinator(server, 'c-proc', (demo) => ({ ...demo, work: { ...demo.work, title: '新的进程管理' } }));
    const updated = () =>
      queryClient
        .getQueryData<DeckAttentionResponse>(queryKeys.deck.attention(null))
        ?.rows.some((row) => row.coordinatorTitle === '新的进程管理');
    await expect.poll(updated, LONG).toBe(true);
    await settled();
    if (next) expect(label()).toBe('新的进程管理');
    else expect(redraws('Opened')).toEqual([]);
  });
}

/** The long Thread opened, read in and drawn; the counts start from here. */
async function opened({ url = paths.coordinator(ID), alreadyRead = false } = {}) {
  const page = await app(url, alreadyRead);
  await page.thread.findByText('再看看测试', undefined, LONG);
  await waitFor(() => expect(redraws('Rich').length).toBeGreaterThanOrEqual(WORDS), LONG);
  // For an unread Thread, wait for the receipt to reach the cache before counting redraws.
  await expect.poll(() => sync.coordinators.detail(ID)?.detail.readSeq, LONG).toBeTypeOf('number');
  await startCounting();
  return page;
}

const counts = () => ({
  Opened: redraws('Opened'),
  ThreadPiece: redraws('ThreadPiece'),
  Rich: redraws('Rich'),
});
/** The blocks before the one the Router is on. */
const earlier = () => redraws('ThreadPiece').filter((key) => /^b\d+$/.test(key) && key !== `b${LAST}`);
const NONE = { Opened: [], ThreadPiece: [], Rich: [] };

for (const phone of [false, true]) {
  test(`${phone ? '手机' : '桌面'}输入第二个字时，样式重算不遍历整条 Thread`, async () => {
    const canvas = await mount(paths.coordinator(ID), true, phone);
    const input = await canvas.findByRole<HTMLTextAreaElement>('textbox', { name: ROUTER }, LONG);
    input.focus();
    await insert('甲');
    if (phone) await expect.poll(() => document.querySelector('.ph-space'), LONG).toBeNull();
    await expect.poll(() => queryClient.isFetching(), LONG).toBe(0);
    // A slow connection can show the line briefly. Even after it disappears Chromium
    // remembers that a descendant's style depended on body:has(...).
    const line = document.createElement('div');
    line.className = 'connection-line';
    document.body.append(line);
    void getComputedStyle(line).display;
    line.remove();
    await startCounting();
    const client = cdp() as unknown as {
      send: (method: string, params?: object) => Promise<unknown>;
      on: (name: string, listener: (event: TraceBatch) => void) => void;
      off: (name: string, listener: (event: TraceBatch) => void) => void;
    };
    // Tracing also sees other tests' frames. Only this file's document contains the Thread being typed in.
    type Frame = { frame: { id: string; url: string }; childFrames?: Frame[] };
    const { frameTree } = (await client.send('Page.getFrameTree')) as { frameTree: Frame };
    const here = [frameTree, ...(frameTree.childFrames ?? [])].find(({ frame }) => frame.url === location.href);
    expect(here).toBeDefined();
    type TraceBatch = {
      value: { name: string; args: { data?: { frame?: string; nodeName?: string; reason?: string } } }[];
    };
    const invalidated: string[] = [];
    let traced = false;
    const collect = ({ value }: TraceBatch) => {
      for (const event of value) {
        const data = event.args.data;
        if (data?.frame !== here!.frame.id) continue;
        if (event.name === 'StyleRecalcInvalidationTracking') traced = true;
        if (
          event.name === 'StyleInvalidatorInvalidationTracking' &&
          data?.reason === 'Invalidation set invalidates subtree' &&
          data.nodeName
        )
          invalidated.push(data.nodeName);
      }
    };
    const done = Promise.withResolvers<void>();
    const finish = () => done.resolve();
    client.on('Tracing.dataCollected', collect);
    client.on('Tracing.tracingComplete', finish);
    try {
      await client.send('Tracing.start', {
        transferMode: 'ReportEvents',
        categories: 'devtools.timeline,disabled-by-default-devtools.timeline.invalidationTracking',
      });
      await insert('乙');
      await settled();
    } finally {
      await client.send('Tracing.end');
      await done.promise;
      client.off('Tracing.dataCollected', collect);
      client.off('Tracing.tracingComplete', finish);
    }
    expect(input.value).toBe('甲乙');
    expect(redraws('ThreadPiece')).toEqual([]);
    expect(traced).toBe(true);
    expect(invalidated).not.toContainEqual(expect.stringMatching(/^(BODY|MAIN)\b/));
  });
}

test('在 Coordinator、Worker 的输入框和回答面板里打字，别的 Coordinator 的推送、右栏会话来一条输出、时钟走 30 秒：Thread 不重画', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  coordinatorDrafts.edit(ID, '甲');
  coordinatorDrafts.edit(workerDraftKey(ID, WORKER), '乙');
  const { canvas, thread } = await opened({
    url: `${paths.coordinator(ID, { target: { kind: 'question', n: 1 } })}&worker=${WORKER}`,
    alreadyRead: true,
  });
  await expect.poll(() => queryClient.isFetching(), LONG).toBe(0);
  // Each step counted from nothing, once what came before it has gone through; soft, so that the old code
  // shows every one of them failing.
  const router = thread.getByRole<HTMLTextAreaElement>('textbox', { name: ROUTER });
  router.focus();
  await startCounting();
  await insert('x');
  await expect.poll(() => router.value).toBe('x甲');
  expect(coordinatorDrafts.get(ID).text).toBe('x甲');
  await settled();
  expect.soft(counts(), 'Coordinator 的输入框').toEqual(NONE);

  const words = await canvas.findByRole<HTMLTextAreaElement>('textbox', { name: `对 ${WORKER} 说` }, LONG);
  words.focus();
  await startCounting();
  await insert('y');
  await expect.poll(() => words.value).toBe('y乙');
  expect(coordinatorDrafts.get(workerDraftKey(ID, WORKER)).text).toBe('y乙');
  await settled();
  expect.soft(counts(), 'Worker 的输入框').toEqual(NONE);

  // A Coordinator not on the page: the list changes, the count of those waiting does not.
  await startCounting();
  playCoordinator(server, 'c-search', (demo) => demo);
  await settled();
  expect.soft(redraws('Opened'), '别的 Coordinator 的推送').toEqual([]);

  forgetRedraws();
  const steps = itemsOf(`as_${WORKER}`, 500);
  server.push({
    type: 'session.item.created',
    sessionId: `as_${WORKER}`,
    item: steps.text(new Date().toISOString(), '还在写'),
  });
  await within(canvas.getByRole('complementary', { name: 'Workers' })).findByText('还在写', undefined, LONG);
  await settled();
  expect.soft(counts(), '右栏会话的输出只更新会话区').toEqual(NONE);

  // The page itself may follow the answer as it is written down; the Thread does not.
  const panel = within(canvas.getByRole('region', { name: '回答问题' }));
  panel.getByRole('button', { name: '写一段话' }).click();
  const answer = within(panel.getByRole('region', { name: 'Question Q1' })).getByRole<HTMLTextAreaElement>('textbox', {
    name: '自己写回答',
  });
  await expect.poll(() => document.activeElement).toBe(answer);
  await settled();
  forgetRedraws();
  await insert('我来定');
  await expect.poll(() => answer.value).toBe('我来定');
  await settled();
  expect.soft(counts().ThreadPiece, '回答面板').toEqual([]);
  expect.soft(counts().Rich, '回答面板').toEqual([]);

  forgetRedraws();
  vi.advanceTimersByTime(30_000);
  await settled();
  expect(redraws('Opened').length).toBeGreaterThan(0);
  expect.soft(counts().ThreadPiece, '时钟').toEqual([]);
  expect.soft(counts().Rich, '时钟').toEqual([]);

  // Always showing the times is the page's attribute and CSS alone.
  canvas.getByRole('button', { name: '界面设置' }).click();
  // The dialog stands in the body.
  const always = await within(document.body).findByRole('checkbox', { name: '总是显示时间' });
  for (const shown of ['always', null]) {
    forgetRedraws();
    always.click();
    await expect.poll(() => document.querySelector('[data-times]')?.getAttribute('data-times') ?? null).toBe(shown);
    await settled();
    expect.soft(counts().ThreadPiece, `总是显示时间 ${shown}`).toEqual([]);
    expect.soft(counts().Rich, `总是显示时间 ${shown}`).toEqual([]);
  }
});

test('选一条自己的消息、一条 Coordinator 的回复来回复：只有这两个 ↩ 变，块和 Markdown 不重画', async () => {
  const { thread } = await opened({ alreadyRead: true });
  const own = thread.getAllByRole('button', { name: '回复自己的这条消息' }).at(-1)!;
  const reply = thread.getAllByRole('button', { name: '回复 Coordinator 的这条回复' }).at(-1)!;
  for (const button of [own, reply]) {
    await startCounting();
    button.click();
    await waitFor(() => expect(button).toHaveAttribute('aria-pressed', 'true'), LONG);
    await settled();
    expect.soft(counts().ThreadPiece).toEqual([]);
    expect.soft(counts().Rich).toEqual([]);
  }
  expect(own).toHaveAttribute('aria-pressed', 'false');
});

test('来一条新记录只画它所在的块；状态、新开的 Worker、收起调用细节、展开全文照常更新', async () => {
  const { thread } = await opened();
  const at = new Date().toISOString();
  const last = () => document.querySelector<HTMLElement>(`article[data-block="${LAST}"]`)!;
  expect(last().textContent).toContain('处理中');

  // The Router stops on the last block: its status line says so.
  playCoordinator(server, ID, (demo) => demoStartFailed(demo, '起不来', false));
  await waitFor(() => expect(last().textContent).not.toContain('处理中'), LONG);
  expect(last().textContent).toContain('起不来');
  await settled();
  expect.soft(earlier(), '状态变了').toEqual([]);
  expect.soft(redraws('Rich'), '状态变了').toEqual([]);

  // Its reply comes: the earlier blocks are left alone, only the new reply is drawn.
  forgetRedraws();
  playCoordinator(server, ID, (demo) => {
    const seq = Math.max(...demo.work.entries.map((entry) => entry.seq)) + 1;
    return {
      ...demo,
      work: {
        ...demo.work,
        router: routerAt('idle', at, { n: 1, id: 'as_router' }),
        entries: [...demo.work.entries, routerReply(seq, at, LAST, '最后一轮做完了。')],
        blocks: demo.work.blocks.map((block) => (block.n === LAST ? { ...block, state: 'done' } : block)),
      },
    };
  });
  await thread.findByText('最后一轮做完了。', undefined, LONG);
  await settled();
  // The last block took its reply; what waits for the Router says how it is now. The blocks before: nothing.
  expect.soft(earlier(), '新记录').toEqual([]);
  expect(redraws('ThreadPiece')).toContain(`b${LAST}`);
  expect.soft(new Set(redraws('Rich')), '新记录').toEqual(new Set(['最后一轮做完了。']));

  // A Worker opened after it was named: the name in the earlier reply becomes a reference.
  expect(thread.queryByRole('button', { name: /late-worker/ })).toBeNull();
  playCoordinator(server, ID, (demo) => ({
    ...demo,
    work: { ...demo.work, workers: [...demo.work.workers, worker('late-worker', idle(at))] },
  }));
  await thread.findByRole('button', { name: /late-worker/ }, LONG);

  // Folding the calls folds them in every block, unfolding opens them all again.
  const calls = () => document.querySelectorAll('.th-scroll .th-acts [data-call]').length;
  const folds = () => document.querySelectorAll('.th-scroll .th-fold').length;
  const unfolded = calls();
  thread.getByRole('button', { name: '收起调用细节' }).click();
  await waitFor(() => expect(folds()).toBeGreaterThanOrEqual(WORDS));
  thread.getByRole('button', { name: '展开调用细节' }).click();
  await waitFor(() => expect(folds()).toBe(0));
  expect(calls()).toBe(unfolded);

  // A Worker's long words open in place.
  const long = within(document.querySelector<HTMLElement>(`article[data-block="${WORDS}"]`)!);
  const more = long.getByRole('button', { name: '展开全文' });
  more.click();
  await waitFor(() => expect(long.getByRole('button', { name: '收起' })).toHaveAttribute('aria-expanded', 'true'));
});

const CODEX = { agent: 'codex', model: 'gpt-6.1-sol', effort: null } as const;
const PI = { agent: 'pi', model: 'openrouter/z-ai/glm-5', effort: null } as const;

test('Coordinator 的 Codex 连不上模型：只有正在处理的那一块换字，时间自己走，不重画任何一块；Pi 的不提 ChatGPT；恢复后写回处理中', async () => {
  // The clock too: it moves only as told.
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
  await opened();
  // The words of the last line, without its button.
  const live = () => document.querySelector(`article[data-block="${LAST}"] .th-live > span:not(.dots)`)?.textContent;
  const plays = (retrying: { cause: string; since: string } | null, choice: typeof CODEX | typeof PI = CODEX) => {
    const record = coordinatorOf(server, ID);
    record.routerChoice = { sessionId: record.demo.work.router.session!.id, choice };
    playCoordinator(server, ID, (demo) => ({
      ...demo,
      work: { ...demo.work, router: { ...demo.work.router, retrying } },
    }));
  };
  expect(live()).toBe('处理中');

  await startCounting();
  plays({ cause: 'unreachable', since: new Date(Date.now() - 165_000).toISOString() });
  await expect.poll(live, LONG).toBe('连不上 ChatGPT，正在重连 · 2 分钟');
  await settled();
  expect.soft(earlier(), '开始重试').toEqual([]);
  expect.soft(redraws('Rich'), '开始重试').toEqual([]);

  forgetRedraws();
  vi.advanceTimersByTime(30_000);
  await expect.poll(live, LONG).toBe('连不上 ChatGPT，正在重连 · 3 分钟');
  await settled();
  expect.soft(counts().ThreadPiece, '时钟').toEqual([]);

  plays({ cause: 'unreachable', since: new Date(Date.now() - 65_000).toISOString() }, PI);
  await expect.poll(live, LONG).toBe('连不上模型服务，正在重连 · 1 分钟');

  plays(null);
  await expect.poll(live, LONG).toBe('处理中');
});

test('来一条内容没变的推送和随后的读取：整页、Thread 的块和 Markdown 都不重画', async () => {
  await opened();
  // The round the push asks for has read to its end: what it read is in the cache.
  let rounds = 0;
  sync.coordinators.observe({ asked: () => {}, round: () => () => void (rounds += 1) });
  try {
    playCoordinator(server, ID, (demo) => demo);
    await waitFor(() => expect(rounds).toBeGreaterThan(0), LONG);
    await settled();
    expect(counts()).toEqual(NONE);
  } finally {
    sync.coordinators.observe(undefined);
  }
});

test('排着的互发消息增加，只重画队尾，不收走正在读的消息', async () => {
  const { thread } = await opened();
  const append = (count: number) =>
    playCoordinator(server, ID, (demo) => {
      const at = new Date(demo.now.getTime() + 1000).toISOString();
      // After the batch was taken. At the very same millisecond its placement (block.after) changes.
      const first = demo.work.entries.at(-1)!.seq + 1;
      const lines = Array.from({ length: count }, (_, i) =>
        workerMessage(first + i, at, { id: 'as_a', who: 'a', n: 1 }, 1, '第 ' + (first + i) + ' 条\n补充说明', {
          id: 'as_b',
          who: 'b',
          n: 1,
        }),
      );
      return { ...demo, work: { ...demo.work, entries: [...demo.work.entries, ...lines] } };
    });
  append(9);
  await thread.findByText('中间还有 3 条消息', undefined, LONG);
  const reading = document.querySelectorAll<HTMLElement>('.peer-line .words')[3]!;
  reading.click();
  await waitFor(() => expect(reading.getAttribute('aria-expanded')).toBe('true'));
  await startCounting();
  append(1);
  await waitFor(() => expect(document.querySelectorAll('.peer-line')).toHaveLength(7), LONG);
  expect(document.querySelector('.peer-line.open')?.textContent).toContain(reading.textContent);
  expect(new Set(redraws('ThreadPiece'))).toEqual(new Set(['queued']));
});

test('换地址、打字、时钟走 30 秒，后台页不重画，不报已读或正在看', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  await opened({ alreadyRead: true });
  const old = document.querySelector('.th-scroll')!;
  document.querySelector<HTMLAnchorElement>('[data-key="c-search"] .sb-hit')!.click();
  await expect.poll(() => old.closest('[data-kept-hidden]') !== null, LONG).toBe(true);
  const field = () => document.querySelector<HTMLTextAreaElement>('.center textarea:not([data-kept-hidden] *)');
  await expect.poll(field, LONG).toBeTruthy();
  await expect.poll(() => queryClient.isFetching(), LONG).toBe(0);
  const read = vi.spyOn(server.api, 'markCoordinatorRead');
  const active = vi.spyOn(server.api, 'markCoordinatorActive');
  await startCounting();
  field()!.focus();
  await insert('字');
  await settled();
  vi.advanceTimersByTime(30_000);
  await settled();
  document.querySelector<HTMLAnchorElement>('[data-key="c-proc"] .sb-hit')!.click();
  await expect
    .poll(() => document.querySelector('[data-key="c-proc"] [aria-current="page"]') !== null, LONG)
    .toBe(true);
  await settled();
  expect(redraws('Opened')).not.toContain(ID);
  expect(old.isConnected).toBe(true);
  for (const mark of [read, active]) expect(mark.mock.calls.some(([id]) => id === ID)).toBe(false);
  read.mockRestore();
  active.mockRestore();
});
