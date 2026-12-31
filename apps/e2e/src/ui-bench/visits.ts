// Extra visit scenes. Use one plain production tab for switching, a separate one for replay.
import type { BrowserContext } from 'playwright';
import type { CoordinatorOverviewRead, CoordinatorThreadPage } from '../../../../packages/http/src/coordinators.ts';
import { VERSION_HEADERS } from '../version.ts';
import type { Chosen } from './data.ts';
import { open, type Place, type Typed, type as typeKeys } from './measure.ts';
import { BenchPage, SHOWN } from './page.ts';
import type { RenderScene } from './report.ts';
import { readOlder, sample, unchanged } from './scenes.ts';

export interface Switches {
  direct?: number;
  history?: number;
  five?: Typed;
  growth?: RenderScene['memory'];
  afterGrowth?: Typed;
}

async function sidebar(tab: BenchPage, id: string) {
  const ms = await tab.sidebar(id);
  await tab.settle();
  return ms;
}

async function switching(place: Place, context: BrowserContext, big: Chosen, small: Chosen, run: Switches) {
  const { tab } = await open(place, context, '/coordinators/' + big.id, SHOWN.work(big.id));
  try {
    await sidebar(tab, small.id);
    run.direct = await sidebar(tab, big.id);
    if (big.entries >= 500) {
      await readOlder(tab, big, undefined, 500);
      await sidebar(tab, small.id);
      run.history = await sidebar(tab, big.id);
    }
    const others = await tab.page
      .locator('a.sb-hit[href^="/coordinators/"]')
      .evaluateAll(
        (links, id) =>
          [...new Set(links.map((link) => (link as HTMLAnchorElement).pathname.split('/')[2]!))].filter(
            (other) => other !== id,
          ),
        big.id,
      );
    if (others.length >= 5) {
      for (const id of others.slice(0, 5)) await sidebar(tab, id);
      await sidebar(tab, big.id);
      run.five = await typeKeys(tab);
    }
  } finally {
    await tab.page.close();
  }
}

function head(page: Pick<CoordinatorThreadPage, 'stableSeq'>, lastSeq: number) {
  return { lastSeq, stableSeq: Math.min(page.stableSeq ?? 0, lastSeq) };
}

export function replayPage<E extends { seq: number }>(
  page: { entries: E[]; stableSeq: number | null; hasAfter: boolean },
  end: number,
) {
  const entries = page.entries.filter((entry) => entry.seq <= end);
  return { ...page, ...head(page, end), entries, hasAfter: page.hasAfter && (entries.at(-1)?.seq ?? end) < end };
}

/** Show the last thousand real entries a hundred at a time. Only this tab sees the earlier watermarks. */
async function growing(place: Place, context: BrowserContext, big: Chosen, run: Switches) {
  const path = '/api/coordinators/' + big.id;
  const response = await context.request.get(place.origin + path, { headers: VERSION_HEADERS });
  const { lastSeq }: CoordinatorOverviewRead = await response.json();
  if (!lastSeq || lastSeq < 1050) return;
  const tab = await BenchPage.open(context, place.conditions);
  const { page } = tab;
  try {
    let end = lastSeq - 1000;
    await page.addInitScript(() => {
      window.EventSource = class extends EventSource {
        constructor(url: string | URL, options?: EventSourceInit) {
          super(url, options);
          if (new URL(this.url).pathname === '/api/stream') window.benchStream = this;
        }
      };
    });
    await page.route(
      (url) => url.pathname === path || url.pathname === path + '/thread',
      async (route) => {
        if (route.request().method() !== 'GET') return route.continue();
        const url = new URL(route.request().url());
        const thread = url.pathname !== path;
        const through = end;
        if (thread && !url.searchParams.has('after') && !url.searchParams.has('before'))
          url.searchParams.set('before', String(through + 1));
        const original = await route.fetch({ url: url.href });
        if (!original.ok()) return route.fulfill({ response: original });
        const data = await original.json();
        const json = thread
          ? replayPage(data as CoordinatorThreadPage, through)
          : { ...data, ...head(data, through), readSeq: Math.min(data.readSeq ?? 0, through) };
        await route.fulfill({ response: original, json });
      },
    );
    await page.goto(place.origin + '/coordinators/' + big.id, { waitUntil: 'commit' });
    await tab.until(SHOWN.work(big.id));
    await tab.settle();
    const memory: RenderScene['memory'] = [];
    await sample(tab, 0, memory);
    for (let step = 100; step <= 1000; step += 100) {
      end += 100;
      await Promise.all([
        page.waitForResponse((res) => {
          const url = new URL(res.url());
          return url.pathname === path + '/thread' && url.searchParams.has('after');
        }),
        unchanged(tab, place.origin, big),
      ]);
      await tab.settle();
      await sample(tab, step, memory);
    }
    run.growth = memory;
    run.afterGrowth = await typeKeys(tab);
  } finally {
    await page.close();
  }
}

export async function switches(place: Place, context: BrowserContext, big: Chosen, small?: Chosen) {
  const run: Switches = {};
  if (small && !place.conditions.hasTouch) await switching(place, context, big, small, run);
  if (big.entries >= 1050) await growing(place, context, big, run);
  return run;
}
