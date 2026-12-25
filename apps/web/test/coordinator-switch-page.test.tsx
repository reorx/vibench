import { QueryClientProvider } from '@tanstack/react-query';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { paths } from '@/app/paths.ts';
import { routes } from '@/app/routes.tsx';
import { ThemeProvider } from '@/app/theme.tsx';
import { COORDINATOR_LIST_KEY } from '@/lib/coordinator-list.ts';
import { forgetRedraws, redraws } from '@/lib/redraws.ts';
import { appStart } from '@/storybook/coordinator/home-demo.ts';
import { demoAnswer } from '@/storybook/coordinator/work-demo.ts';
import { playCoordinator } from '@/storybook/fake-server/coordinators.ts';
import { dock, openVersions, queryClient, server, stream, sync } from '@/storybook/runtime.ts';
import { ASKING_ID, askingCoordinator } from '@/storybook/scenes/coordinator-questions.ts';
import { REVIEW_ID, reviewWorld, SHOTS } from '@/storybook/scenes/coordinator-review.ts';
import { coordinatorWorld } from '@/storybook/scenes/coordinators.ts';
import '@/index.css';

// From one Coordinator to another (kb/docs/coordinator/ui/02-work.md「换到另一个 Coordinator」), by the app's own route
// table: the page before stays until the next one's overview is let through, with the clock in the test's hands. How
// long it stays at most is coordinator-switch.test.ts's.

const SEARCH = 'Issue 全文搜索';
const PROC = 'Dispatcher 进程登记重构';

let root: Root | undefined;
let router: ReturnType<typeof createMemoryRouter>;
let gates: Map<string, PromiseWithResolvers<void>>;
let watch: MutationObserver | undefined;

beforeEach(() => {
  stream.stop();
  sync.dispose();
  queryClient.clear();
  dock.reset();
  const reviewing = reviewWorld('one');
  const world = coordinatorWorld({
    ...reviewing,
    coordinators: [...appStart().coordinators, askingCoordinator(), ...reviewing.coordinators!],
  });
  world.answers = Object.fromEntries(Object.keys(server.api).map((call) => [call, { delayMs: 0 }]));
  server.reset(world);
  openVersions();
  gates = new Map();
  const read = server.api.getCoordinator;
  vi.spyOn(server.api, 'getCoordinator').mockImplementation(async (id, ...rest) => {
    await gates.get(id)?.promise;
    return read(id, ...rest);
  });
  localStorage.setItem(COORDINATOR_LIST_KEY, 'true');
});
afterEach(() => {
  watch?.disconnect();
  vi.restoreAllMocks();
  vi.useRealTimers();
  localStorage.removeItem(COORDINATOR_LIST_KEY);
  root?.unmount();
  router.dispose();
  stream.stop();
  sync.dispose();
  dock.reset();
  queryClient.clear();
  document.body.replaceChildren();
});

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

/** Until it is so, `step` milliseconds of the page's clock at a time. */
async function until(what: string, so: () => unknown, step = 1) {
  for (let tries = 0; tries < 300; tries += 1) {
    if (so()) return;
    await frame();
    await pass(step);
  }
  expect.fail(`没等到：${what}\n${document.body.innerText.slice(0, 600)}`);
}
/** What was set off has gone through the page, with next to none of its clock. */
async function settled() {
  for (let time = 0; time < 4; time += 1) {
    await frame();
    await pass(1);
  }
}

const one = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector);
const title = () => one('.center .title-name')?.textContent;
/** The work page of this one, its Thread included. */
const shows = (name: string) => one('main[aria-label="Thread"]') !== null && title() === name;
const waiting = () => one('[data-slot="coordinator-waiting"]');
const leaving = () => one('[data-leaving]');
const row = (text: RegExp) => {
  const found = [...document.querySelectorAll<HTMLElement>('.clist a')].find((each) => text.test(each.textContent!));
  return found ?? expect.fail(`列表里没有 ${text}`);
};
/** The row of the Coordinator itself, not of something of it that waits. */
const rowOf = (id: string) => one(`.clist a[href="${paths.coordinator(id)}"]`)!;
const at = () => router.state.location.pathname + router.state.location.search;
/** Whether what came is on its way up from the faded, or was as it came. */
const comesUp = () => one('.center > .th-view')!.getAnimations().length > 0;

async function open(url: string, there: () => unknown, width = 1440) {
  await page.viewport(width, 900);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] });
  router = createMemoryRouter(routes, { initialEntries: [url] });
  const host = document.createElement('div');
  host.style.height = '100vh';
  document.body.append(host);
  root = createRoot(host);
  root.render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider initial="light">
        <RouterProvider router={router} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
  await until('第一页', there, 20);
  // A push before that would be lost.
  await until('推送连上', () => stream.state === 'open', 20);
  await settled();
}
const openSearch = () => open(paths.coordinator('c-search'), () => shows(SEARCH) && one('.clist a[href*="c-proc"]'));

function hold(id: string) {
  const gate = Promise.withResolvers<void>();
  gates.set(id, gate);
  return () => {
    gates.delete(id);
    gate.resolve();
  };
}

/** Whether any of these were on the screen from here on, however briefly. */
function seen(...selectors: string[]) {
  const found = new Set<string>();
  const look = () => {
    for (const each of selectors) if (one(each)) found.add(each);
  };
  watch = new MutationObserver(look);
  watch.observe(document.body, { subtree: true, childList: true, attributes: true });
  return () => {
    look();
    return [...found];
  };
}

it('内容到之前旧的那一个还在、点不到，列表的高亮先移过去；到了直接换上，中间没有占位', async () => {
  await openSearch();
  const letThrough = hold('c-proc');
  const standIns = seen('[data-slot="coordinator-waiting"]', '.wt-thread');
  forgetRedraws();
  rowOf('c-proc').click();
  await until('变淡', leaving);
  await settled();

  expect(shows(SEARCH)).toBe(true);
  expect(at()).toBe(paths.coordinator('c-search'));
  expect(one('main[aria-label="Thread"]')!.closest('[inert]')).toBe(leaving());
  expect(rowOf('c-proc').closest('[inert]')).toBeNull();
  expect(rowOf('c-proc').getAttribute('aria-current')).toBe('true');
  expect(rowOf('c-search').getAttribute('aria-current')).toBeNull();
  // The page before is only faded, not drawn again.
  expect(redraws('Opened')).toEqual([]);

  letThrough();
  await until('换上，由淡变清楚', () => shows(PROC) && comesUp());
  expect(at()).toBe(paths.coordinator('c-proc'));
  expect(leaving()).toBeNull();
  expect(standIns()).toEqual([]);
  // Read on the way here: the page asks for nothing again.
  await pass(1000);
  await settled();
  expect(vi.mocked(server.api.getCoordinator).mock.calls.filter(([id]) => id === 'c-proc')).toHaveLength(1);
});

it('点 Flag：列表留到内容到了，再让给左栏', async () => {
  await openSearch();
  const letThrough = hold('c-proc');
  row(/F2.*node 连不上/).click();
  await until('变淡', leaving);
  await settled();
  expect(one('.clist')).not.toBeNull();
  letThrough();
  await until('换上', () => shows(PROC));
  await until('列表让开', () => !one('.clist'));
  await until('Flag 的弹窗', () => one('[role="dialog"]')?.textContent?.includes('node 连不上'));
});

it('点 Flag，0.6 秒没到：列表仍在，左栏有了内容才让开', async () => {
  await openSearch();
  const letThrough = hold('c-proc');
  row(/F2.*node 连不上/).click();
  await until('变淡', leaving);
  await pass(600);
  await until('占位', waiting);
  await settled();
  expect(one('.clist')).not.toBeNull();
  letThrough();
  await until('换上', () => shows(PROC));
  await until('列表让开', () => !one('.clist'));
});

it('等的时候又点了另一行：去后点的那一个，先点的到了也不换', async () => {
  await openSearch();
  const first = hold('c-proc');
  const second = hold(ASKING_ID);
  rowOf('c-proc').click();
  await until('变淡', leaving);
  row(/中文分词/).click();
  await settled();
  first();
  await settled();
  expect(shows(SEARCH)).toBe(true);
  expect(leaving()).not.toBeNull();
  second();
  await until('换上', () => router.state.location.pathname === paths.coordinator(ASKING_ID));
});

it('等的时候点回现在这一个：不去了，变淡的恢复', async () => {
  await openSearch();
  hold('c-proc');
  rowOf('c-proc').click();
  await until('变淡', leaving);
  rowOf('c-search').click();
  await until('恢复', () => !leaving());
  await pass(1000);
  await settled();
  expect(shows(SEARCH)).toBe(true);
  expect(at()).toBe(paths.coordinator('c-search'));
});

it('等的时候，旧的那一页要看的问题答完了：它不改地址，照样去点的那一个', async () => {
  await open(paths.coordinator(ASKING_ID, { target: { kind: 'question', n: 1 } }), () =>
    one('.clist a[href*="c-proc"]'),
  );
  await until('问题', () => one('[aria-label="问题组 Q1"], [aria-label="回答问题"]'));
  // Two reads that pushes ask for start a second apart at least: the answer's is to come within the hold.
  await pass(1500);
  await settled();
  const letThrough = hold('c-proc');
  rowOf('c-proc').click();
  await until('变淡', leaving);
  const { askedEntry } = server.world.coordinators!.find((each) => each.id === ASKING_ID)!.demo.work.questions[0]!;
  playCoordinator(server, ASKING_ID, (demo) => demoAnswer(demo, askedEntry, [{ n: 1, option: 'trigram' }]));
  await until('答完', () => sync.coordinators.detail(ASKING_ID)?.detail.questions.find(({ n }) => n === 1)?.answer);
  await settled();
  expect(router.state.navigation.location?.pathname).toBe(paths.coordinator('c-proc'));
  letThrough();
  await until('换上', () => shows(PROC));
});

it('0.6 秒没到：换成新的标题和占位，2 秒前不出字；到了填进来', async () => {
  await openSearch();
  const letThrough = hold('c-proc');
  rowOf('c-proc').click();
  await until('变淡', leaving);
  await pass(600);
  await until('占位', waiting);
  expect(title()).toBe(PROC);
  expect(one('.center .title-project')!.textContent).toBe('vibench');
  expect(one('.clist')).not.toBeNull();
  expect(one('.wt-words')!.textContent).toBe('');
  await pass(1000);
  await settled();
  expect(one('.wt-words')!.textContent).toBe('');
  await pass(400);
  await until('还在读', () => one('.wt-words')?.textContent === `还在读「${PROC}」的内容…`);
  letThrough();
  await until('填进来', () => shows(PROC) && !waiting());
});

it('读不到：标题和列表都在，说原因，「再读一次」能读出来', async () => {
  await openSearch();
  const fail = { status: 500, code: 'internal_error', message: '服务器出错' } as const;
  server.world.answers.getCoordinator = { fail };
  rowOf('c-proc').click();
  await until('读不到', () => one('.wt-error'), 20);
  expect(title()).toBe(PROC);
  expect(one('.clist')).not.toBeNull();
  expect(one('.wt-error')!.textContent).toContain(`读不到「${PROC}」`);
  expect(one('.wt-error [role="alert"]')!.textContent).toBe('服务器出错');
  server.world.answers.getCoordinator = { delayMs: 0 };
  one('.wt-error button')!.click();
  await until('读出来', () => shows(PROC));
});

it('点的是文件：到了直接铺满窗口，不先出它的工作页；关掉后在它所在的 Coordinator', async () => {
  await openSearch();
  const letThrough = hold(REVIEW_ID);
  row(new RegExp(SHOTS)).click();
  await until('变淡', leaving);
  const before = seen('[data-slot="coordinator-waiting"]', '.wt-doc');
  letThrough();
  await until('查看器', () => one('.rv-viewer'));
  expect(at()).toContain(`artifact=${SHOTS}`);
  expect(one('.center')).toBeNull();
  expect(before()).toEqual([]);
  one('.rv-viewer .rv-x')!.click();
  await until('它的工作页', () => one('main[aria-label="Thread"]'));
  expect(at()).toBe(paths.coordinator(REVIEW_ID));
});

it('点的是文件，0.6 秒没到：先出查看器的顶栏，有编号和标题；这时也能关', async () => {
  await openSearch();
  const letThrough = hold(REVIEW_ID);
  const pressed = row(new RegExp(SHOTS));
  pressed.click();
  await until('变淡', leaving);
  await pass(600);
  await until('查看器的占位', () => one('.wt-doc'));
  expect(one('.rv-head .ver')!.textContent).toBe(SHOTS);
  expect(pressed.textContent).toContain(one('.rv-head h3')!.textContent);
  expect(one('.rv-head h3')!.textContent).not.toBe('');
  one('.rv-x')!.click();
  await until('它的工作页的占位', waiting);
  expect(at()).toBe(paths.coordinator(REVIEW_ID));
  letThrough();
  await until('它的工作页', () => one('main[aria-label="Thread"]'));
});

it('从首页点进来：首页变淡、点不到，到了再换', async () => {
  await open(paths.deck(), () => one('a.row'));
  const letThrough = hold('c-proc');
  const standIns = seen('[data-slot="coordinator-waiting"]', '.wt-thread');
  const pressed = [...document.querySelectorAll<HTMLElement>('a.row')].find((each) => each.textContent!.includes(PROC));
  pressed!.click();
  await until('变淡', leaving);
  await settled();
  expect(pressed!.isConnected).toBe(true);
  expect(leaving()!.closest('[inert]')).not.toBeNull();
  expect(router.state.location.pathname).toBe(paths.deck());
  letThrough();
  await until('换上，由淡变清楚', () => shows(PROC) && comesUp());
  expect(standIns()).toEqual([]);
});

it('手机：点下去马上进到新的一屏，返回和名字都在', async () => {
  await open(paths.coordinators(), () => [...document.querySelectorAll('a, button')].some(isProc), 390);
  const letThrough = hold('c-proc');
  [...document.querySelectorAll<HTMLElement>('a, button')].find(isProc)!.click();
  await until('新的一屏', waiting);
  expect(router.state.location.pathname).toBe(paths.coordinator('c-proc'));
  expect(title()).toBe(PROC);
  letThrough();
  await until('内容', () => shows(PROC) && !waiting());
});
const isProc = (each: Element) => each.textContent!.includes(PROC);

it('手机：内容还没到就点返回，回到列表；内容随后到了也不再过去', async () => {
  await open(paths.coordinators(), () => [...document.querySelectorAll('a, button')].some(isProc), 390);
  const { key } = router.state.location;
  const letThrough = hold('c-proc');
  [...document.querySelectorAll<HTMLElement>('a, button')].find(isProc)!.click();
  await until('新的一屏', waiting);
  one('[aria-label="回待办首页"]')!.click();
  await until('列表', () => !waiting() && router.state.location.key === key);
  letThrough();
  await settled();
  expect(router.state.location.key).toBe(key);
  expect(one('main[aria-label="Thread"]')).toBeNull();
});

it('直接打开地址：名字还不知道，先是同一个外壳，不出「正在读」', async () => {
  const letThrough = hold('c-search');
  await open(paths.coordinator('c-search'), waiting);
  expect(document.body.textContent).not.toContain('正在读');
  letThrough();
  await until('内容', () => shows(SEARCH));
});
