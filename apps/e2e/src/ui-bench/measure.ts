// The steps a bench times on one side (one checkout's Server and page): opening a page, going to a Coordinator and
// back, coming back after minutes, typing. Each resolves to plain numbers.
import type { BrowserContext } from 'playwright';
import { sleep } from '../wait.ts';
import type { Chosen } from './data.ts';
import { BenchPage, type Conditions, type Request, SHOWN } from './page.ts';

/** Past the five minutes after which an unwatched read is dropped by default. */
const AWAY_MS = 6 * 60_000;
const TYPED = 'the quick brown fox';
const KEY_EVERY_MS = 60;

/** Where a side's pages are opened. */
export interface Place {
  conditions: Conditions;
  /** The page's origin. */
  origin: string;
  /** Puts the conditions' network between the page and its Server, or takes it away; only while the page is idle. */
  hinder(on: boolean): void;
  /** A logged-in browser with nothing cached; the caller closes it. */
  context(): Promise<BrowserContext>;
  /** The hosted page's requests, as its host logged them, and the bytes that came through the relay, since `mark`. */
  tunnel?: { mark(): void; requests(): Request[]; bytes(): number; lastActivity(): number };
}

export interface Opened {
  /** From the start of the page to its content, painted. */
  contentMs: number;
  /** To the first thing painted. */
  paintMs: number;
  /** CPU time of the page's main thread until the page was done. */
  cpuMs: number;
  /** Tasks over 50 ms until the page was done, their sum and the longest. */
  longTasks: number;
  longMs: number;
  longestMs: number;
  /** Elements in the page as its content showed, and once it was done. */
  elementsShown: number;
  elements: number;
  apiRequests: number;
  /** Of the API's answers: as read, and as sent. */
  apiBytes: number;
  apiWireBytes: number;
  /** The page's own files that were not cached. */
  fileBytes: number;
}

/** One step within a page: until its content was painted, and what it took until all was done. */
export interface Step {
  ms: number;
  cpuMs: number;
  requests: number;
}

/**
 * From the press on its row to the Coordinator, back on the home page at once, to the Coordinator a second time, and
 * back on the home page after six minutes.
 */
export type Visited = Record<'open' | 'back' | 'again' | 'away', Step>;

export interface Typed {
  /** From a key to its character painted. */
  keyMs: number;
  slowestKeyMs: number;
  /** CPU time of the page's main thread per key. */
  cpuPerKeyMs: number;
}

/** Opens `path` in a tab of its own, which the caller closes. */
export async function open(
  place: Place,
  context: BrowserContext,
  path: string,
  shown: string,
): Promise<{ tab: BenchPage; opened: Opened; requests: Request[] }> {
  const tab = await BenchPage.open(context, place.conditions, place.tunnel?.lastActivity);
  place.tunnel?.mark();
  await tab.page.goto(place.origin + path, { waitUntil: 'commit' });
  const content = await tab.until(shown);
  await tab.settle();
  const seen = await tab.page.evaluate(() => ({
    paint: performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? 0,
    long: window.bench.long,
    elements: document.getElementsByTagName('*').length,
    started: performance.timeOrigin,
  }));
  const files = tab.requests().filter((request) => !isApi(request));
  const requests = asked(place, tab, seen.started);
  return {
    tab,
    requests,
    opened: {
      contentMs: content.ms,
      paintMs: seen.paint,
      cpuMs: await tab.cpuMs(),
      longTasks: seen.long.length,
      longMs: sum(seen.long),
      longestMs: Math.max(0, ...seen.long),
      elementsShown: content.elements,
      elements: seen.elements,
      apiRequests: requests.length,
      apiBytes: sum(requests.map((request) => request.body)),
      apiWireBytes: place.tunnel?.bytes() ?? sum(requests.map((request) => request.wire)),
      fileBytes: sum(files.map((request) => request.wire)),
    },
  };
}

const isApi = ({ path }: Request) => path.startsWith('/api/');

/** The API requests since the last mark. The host logs a tunnel's on this Mac's clock: counted from the page's start. */
function asked(place: Place, tab: BenchPage, started = 0): Request[] {
  const from = (at: number | null) => (at === null ? null : Math.round(at - started));
  return (
    place.tunnel?.requests().map((request) => ({ ...request, at: from(request.at)!, end: from(request.end) })) ??
    tab.requests().filter(isApi)
  );
}

/** From an open home page: a Coordinator, home, the Coordinator again, and home after minutes away. */
export async function visit(place: Place, tab: BenchPage, to: Chosen): Promise<Visited> {
  const touch = place.conditions.hasTouch ?? false;
  const step = async (go: () => Promise<number>): Promise<Step> => {
    tab.mark();
    place.tunnel?.mark();
    const before = await tab.cpuMs();
    const ms = await go();
    await tab.settle();
    return { ms, cpuMs: (await tab.cpuMs()) - before, requests: asked(place, tab).length };
  };
  const press = () => step(() => tab.press(to, touch, SHOWN.work(to.id)));
  const back = () =>
    step(async () => {
      const from = await tab.page.evaluate(() => {
        const now = performance.now();
        history.back();
        return now;
      });
      return (await tab.until(SHOWN.home, from)).ms;
    });
  const [first, atOnce, again] = [await press(), await back(), await press()];
  await tab.page.evaluate((ms) => window.bench.pass(ms), AWAY_MS);
  await tab.settle();
  return { open: first, back: atOnce, again, away: await back() };
}

export async function pressKeys(tab: BenchPage): Promise<void> {
  for (const key of TYPED) {
    await tab.page.keyboard.press(key === ' ' ? 'Space' : key);
    await sleep(KEY_EVERY_MS);
  }
}

/** Types into an open Coordinator's input. */
export async function type(tab: BenchPage): Promise<Typed> {
  const box = tab.page.locator('textarea:visible, [contenteditable=true]:visible').last();
  await box.click();
  await tab.page.evaluate(() => (window.bench.keys.length = 0));
  const before = await tab.cpuMs();
  await pressKeys(tab);
  const cpuPerKeyMs = ((await tab.cpuMs()) - before) / TYPED.length;
  await tab.settle();
  const keys = await tab.page.evaluate(() => window.bench.keys);
  // Keys under 16 ms are not reported by the browser.
  const all = [...keys, ...Array<number>(Math.max(0, TYPED.length - keys.length)).fill(16)];
  await box.press('ControlOrMeta+A');
  await box.press('Backspace');
  return { keyMs: median(all), slowestKeyMs: Math.max(...all), cpuPerKeyMs };
}

export function median(values: number[]): number {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}
