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

async function app(url: string, alreadyRead: boolean) {
  await page.viewport(1440, 900);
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
        <RouterProvider router={createMemoryRouter(routes, { initialEntries: [url] })} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
  const canvas = within(host);
  return { canvas, thread: within(await canvas.findByRole('main', { name: 'Thread' }, LONG)) };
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

test('在 Coordinator、Worker 的输入框和回答面板里打字，别的 Coordinator 的推送、右栏会话来一条输出、时钟走 30 秒：Thread 不重画', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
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
  await expect.poll(() => router.value).toBe('x');
  await settled();
  expect.soft(counts(), 'Coordinator 的输入框').toEqual(NONE);

  const words = await canvas.findByRole<HTMLTextAreaElement>('textbox', { name: `对 ${WORKER} 说` }, LONG);
  words.focus();
  await startCounting();
  await insert('y');
  await expect.poll(() => words.value).toBe('y');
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
  expect.soft(counts().ThreadPiece, '右栏会话的输出').toEqual([]);
  expect.soft(counts().Rich, '右栏会话的输出').toEqual([]);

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
    await expect.poll(() => document.querySelector('.crd')?.getAttribute('data-times') ?? null).toBe(shown);
    await settled();
    expect.soft(counts().ThreadPiece, `总是显示时间 ${shown}`).toEqual([]);
    expect.soft(counts().Rich, `总是显示时间 ${shown}`).toEqual([]);
  }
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
