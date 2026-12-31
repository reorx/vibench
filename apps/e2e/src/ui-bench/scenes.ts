// Each sample starts on a settled page. Never use the cost of the profiling build for timing comparisons.
import type {
  CoordinatorListResponse,
  CoordinatorThreadPage,
  CoordinatorWorkerItemsResponse,
} from '../../../../packages/http/src/coordinators.ts';
import type { Page } from 'playwright';
import { VERSION_HEADERS } from '../version.ts';
import { sleep } from '../wait.ts';
import { type Chosen, longestWorkerSession } from './data.ts';
import { type Place, open, pressKeys } from './measure.ts';
import { type BenchPage, SHOWN } from './page.ts';
import { profileScript } from './profile.ts';
import type { RenderScene } from './report.ts';

type Memory = RenderScene['memory'];
type Worker = NonNullable<ReturnType<typeof longestWorkerSession>>;

export async function sample({ page, cdp }: BenchPage, step: number, memory: Memory) {
  await cdp.send('HeapProfiler.collectGarbage');
  const { usedSize } = await cdp.send('Runtime.getHeapUsage');
  const { jsEventListeners } = await cdp.send('Memory.getDOMCounters');
  const elements = await page.evaluate(() => document.getElementsByTagName('*').length);
  memory.push({ step, elements, listeners: jsEventListeners, heapBytes: usedSize });
}

async function backToList(tab: BenchPage) {
  await tab.page.locator('button.mob-icon[aria-label="返回"]').tap();
  await tab.until(SHOWN.home, await tab.page.evaluate(() => window.bench.pressed));
}

async function switchPages(tab: BenchPage, big: Chosen, small: Chosen, phone: boolean, memory: Memory) {
  await sample(tab, 0, memory);
  for (let step = 1; step <= 20; step++) {
    if (phone) await backToList(tab);
    const to = step % 2 ? small : big;
    if (phone) {
      await tab.page.locator(`a.sb-hit[href="/coordinators/${to.id}"]`).tap();
      await tab.until(SHOWN.work(to.id), await tab.page.evaluate(() => window.bench.pressed));
    } else await tab.sidebar(to.id);
    await tab.settle();
    // Compare the same page every time: the large Coordinator.
    if (step % 2 === 0) await sample(tab, step, memory);
  }
}

/** Count by the actual page boundaries, not by how many entries are visible after the UI groups them. */
export async function readOlder(tab: BenchPage, big: Chosen, memory?: Memory, goal = 900): Promise<number> {
  let entries = 0;
  let pages = 0;
  if (memory) await sample(tab, 0, memory);
  const earlier = tab.page.locator('.th:visible > .th-more > button').getByText('更早的', { exact: true });
  if (!(await earlier.count())) {
    if (big.entries <= 50) return big.entries;
    throw new Error('找不到读旧记录的按钮');
  }
  while (entries < goal) {
    const [response] = await Promise.all([
      tab.page.waitForResponse((res) => {
        const url = new URL(res.url());
        return url.pathname === '/api/coordinators/' + big.id + '/thread' && url.searchParams.has('before');
      }),
      earlier.click(),
    ]);
    if (!response.ok()) throw new Error('读旧记录失败 ' + response.status());
    const { entries: older, lastSeq, hasBefore }: CoordinatorThreadPage = await response.json();
    if (!older.length || !lastSeq) throw new Error('没有读到更早的记录');
    const next = lastSeq - older[0]!.seq + 1;
    if (next <= entries) throw new Error('旧记录没有增加');
    entries = next;
    await tab.settle();
    pages++;
    if (memory && (pages % 5 === 0 || entries >= goal || !hasBefore)) await sample(tab, pages, memory);
    if (!hasBefore) break;
  }
  return entries;
}

async function rename(tab: BenchPage, origin: string, small: Chosen, visible: boolean) {
  for (let i = 1; i <= 10; i++) {
    // Different titles even when the phone runs on the desktop's copy.
    const title = 'ui-bench ' + i;
    const res = await tab.page.request.patch(origin + '/api/coordinators/' + small.id, {
      headers: { ...VERSION_HEADERS, Origin: origin },
      data: { title },
    });
    if (!res.ok()) throw new Error('副本改名失败 ' + res.status());
    const { rev } = await res.json();
    await tab.page.waitForFunction((n) => (window.benchRevision ?? -1) >= n, rev);
    if (visible) await tab.page.locator(`[data-key="${small.id}"] .sb-hit`).getByText(title, { exact: true }).waitFor();
    await tab.settle();
  }
}

/** Same summary, fresh delivery. Wait for the detail read, not just for the event listener to return. */
export async function unchanged(tab: BenchPage, origin: string, big: Chosen) {
  const response = await tab.page.request.get(origin + '/api/coordinators', { headers: VERSION_HEADERS });
  const { rev, coordinators }: CoordinatorListResponse = await response.json();
  const summary = coordinators.find((row) => row.id === big.id);
  if (!summary) throw new Error('找不到当前 Coordinator 的摘要');
  await Promise.all([
    tab.page.waitForResponse((res) => new URL(res.url()).pathname === '/api/coordinators/' + big.id),
    tab.page.evaluate(
      (data) => window.benchStream.dispatchEvent(new MessageEvent('message', { data })),
      JSON.stringify({ type: 'coordinator.updated', rev, summary }),
    ),
  ]);
}

async function openWorker(page: Page, worker: Worker, phone: boolean) {
  if (phone) {
    const expand = page.getByRole('button', { name: '展开进展' });
    if (await expand.isVisible()) await expand.tap();
    await page.locator('button.mob-more').tap();
  } else {
    const expand = page.locator('.right .wr-toggle[aria-expanded=false]');
    if (await expand.isVisible()) await expand.click();
  }
  await page.locator('.wklist').waitFor();
  const archived = page.locator('.wklist .folded .sec-h');
  if (await archived.isVisible()) await archived.click();
  const index = await page
    .locator('.wklist button.w .nm')
    .evaluateAll((nodes, name) => nodes.findIndex((node) => node.textContent === name), worker.name);
  if (index < 0) throw new Error('列表里找不到最长会话所属的 Worker');
  await page.locator('.wklist button.w').nth(index).click();
  await page.locator('.bc-name').click();
  const sessions = page.locator('.wc-session select');
  await page.locator('.wc-session').waitFor();
  if ((await sessions.isVisible()) && (await sessions.inputValue()) !== String(worker.n))
    await sessions.selectOption(String(worker.n));
  else await page.keyboard.press('Escape');
  await page.locator('.wc-session').waitFor({ state: 'hidden' });
  await page.locator('.session-scroll .sturn').first().waitFor();
}

/** Replay one output in chunks, in the tab only. Use the original item id so it ends on the original text. */
async function replayOutput(page: Page, origin: string, big: Chosen, worker: Worker) {
  const url =
    origin +
    '/api/coordinators/' +
    big.id +
    '/workers/' +
    encodeURIComponent(worker.name) +
    '/items?limit=20&session=' +
    worker.n;
  const response = await page.request.get(url, { headers: VERSION_HEADERS });
  if (!response.ok()) throw new Error('读 Worker 会话失败 ' + response.status());
  const { items, sessionId }: CoordinatorWorkerItemsResponse = await response.json();
  const item = items.findLast(
    (row) => row.kind === 'assistant_text' && 'text' in row && typeof row.text === 'string' && row.text.length >= 10,
  );
  if (!item || !('text' in item) || typeof item.text !== 'string') return false;
  const text = [...item.text];
  for (let i = 1; i <= 10; i++) {
    const update = {
      ...item,
      text: text.slice(0, Math.ceil((i * text.length) / 10)).join(''),
      updatedAt: new Date(Date.now() + i).toISOString(),
    };
    await page.evaluate(
      (data) =>
        new Promise<void>((done) => {
          window.benchStream.dispatchEvent(new MessageEvent('message', { data }));
          requestAnimationFrame(() => requestAnimationFrame(() => done()));
        }),
      JSON.stringify({ type: 'session.item.updated', sessionId, item: update }),
    );
  }
  return true;
}

export async function renderScenes(place: Place, coordinators: Chosen[], data: string, say: (scene: string) => void) {
  const [big, small] = coordinators;
  if (!big || !small) throw new Error('数重画需要两个有名字、已有记录且开着的 Coordinator');
  const worker = longestWorkerSession(data, big.id);
  if (!worker?.items) throw new Error('最大的 Coordinator 里没有可读的 Worker 会话');
  const context = await place.context();
  await context.addInitScript(await profileScript());
  const { tab } = await open(place, context, '/coordinators/' + big.id, SHOWN.work(big.id));
  const { page } = tab;
  const phone = !!place.conditions.hasTouch;
  const result: RenderScene[] = [];
  async function record(scene: string, run: (memory: Memory) => Promise<void>) {
    say(scene);
    const memory: Memory = [];
    await tab.settle();
    await page.evaluate(() => window.renders.reset());
    await run(memory);
    await tab.settle();
    await page.evaluate(
      () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
    );
    result.push({ scene, rows: await page.evaluate(() => window.renders.take()), memory });
  }
  async function typing(label: string) {
    const box = page.locator('textarea[aria-label^="对 Coordinator 说"]');
    await box.click();
    await record(label, () => pressKeys(tab));
    await box.fill('');
    await box.blur();
  }
  await record('放着不动 60 秒', () => sleep(60_000));
  await record('内容没变的推送', () => unchanged(tab, place.origin, big));
  await record('别处改名 10 次', () => rename(tab, place.origin, small, !phone));
  await typing('刚打开时打字');
  await record('切换 20 次', (memory) => switchPages(tab, big, small, phone, memory));
  let entries = 0;
  await record('读旧记录', async (memory) => {
    entries = await readOlder(tab, big, memory);
  });
  await typing('读进 ' + entries + ' 条后打字');
  await record('打开最长的 Worker 会话（' + worker.items + ' 条）', () => openWorker(page, worker, phone));
  let replayed = false;
  await record('重放 Worker 输出 10 段', async () => {
    replayed = await replayOutput(page, place.origin, big, worker);
  });
  if (!replayed) result.at(-1)!.scene = '未重放 Worker 输出（最近一页没有足够长的文字）';
  await record('关闭 Worker 会话', async () => {
    if (phone) await page.getByRole('button', { name: '关闭Worker' }).tap();
    else await page.locator('.right .bc button').first().click();
    await page.locator('.session-scroll').waitFor({ state: 'hidden' });
  });
  if (phone) {
    await backToList(tab);
    await record('手机列表打开时别处改名 10 次', () => rename(tab, place.origin, small, true));
  }
  await context.close();
  return result;
}
