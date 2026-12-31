// One page under measurement: the conditions it runs in (a desktop, a phone), what it notes about itself, and the
// requests it sends. Everything read from it is a number or an address without ids (the page's own `pagePattern`).
import type { BrowserContext, CDPSession, Page } from 'playwright';
import { pagePattern } from '../../../web/src/lib/traffic-recorder.ts';
import { sleep } from '../wait.ts';
import type { Link } from './slow-link.ts';

export interface Conditions {
  viewport: { width: number; height: number };
  isMobile?: boolean;
  hasTouch?: boolean;
  /** How many times slower than this Mac. */
  cpu: number;
  /** What is between the page and its Server; without it, nothing. A relay side only takes its delay. */
  link?: Link;
}

/** A phone: a mid-range one's CPU, and a round trip as through a relay some way off. */
export const CONDITIONS = {
  desk: { viewport: { width: 1440, height: 900 }, cpu: 1 },
  phone: {
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    cpu: 4,
    link: { delayMs: 150, down: 10e6 / 8, up: 5e6 / 8 },
  },
} satisfies Record<string, Conditions>;

/** How long nothing may be on its way before a page counts as done, and how long that is waited for. */
const QUIET_MS = 400;
const SETTLE_LIMIT_MS = 5000;

/** What a page shows once it has its content, not a stand-in. In the page: `document` is its own. */
export const SHOWN = {
  // The phone's list, and the one before 2026-12-29; the desktop's sidebar with the page's own numbers beside it; and the desktop's list before the
  // sidebar (2026-12-29), for `--compare`.
  home: `location.pathname === '/' && (document.querySelector('.ph-list .sb-hit, .home .rows .row, .dk-execution .rows a.row') !== null
    || document.querySelector('.sb-list .sb-hit') !== null && document.querySelector('.dk-panel .dk-scroll a') !== null)`,
  work: (id: string) =>
    `location.pathname.endsWith(${JSON.stringify(id)}) && !window.bench.leaving?.getClientRects().length
      && [...document.querySelectorAll('[data-block]')].some(block => block.getClientRects().length)`,
};

interface Instruments {
  long: number[];
  keys: number[];
  pressed: number;
  leaving?: Element;
  until(shown: string, from: number): Promise<{ ms: number; elements: number }>;
  pass(ms: number): void;
}

declare global {
  interface Window {
    /** In a page under measurement (instrument). */
    bench: Instruments;
  }
}

/** Runs in the page before anything of it does. */
function instrument(limitMs: number): void {
  const long: number[] = [];
  const keys: number[] = [];
  const watch = (type: string, options: object, note: (entry: PerformanceEntry) => void) =>
    new PerformanceObserver((list) => list.getEntries().forEach(note)).observe({ type, buffered: true, ...options });
  watch('longtask', {}, (entry) => long.push(entry.duration));
  watch('event', { durationThreshold: 16 }, (entry) => entry.name === 'keydown' && keys.push(entry.duration));

  // Minutes away without waiting them: the clock jumps, and only the timers of a minute and more that are due by
  // then run. Shorter ones (frames, the push channel's silence) go on as they were, as they would have.
  const RealDate = Date;
  let ahead = 0;
  window.Date = class extends RealDate {
    constructor(...args: unknown[]) {
      super(...((args.length ? args : [RealDate.now() + ahead]) as []));
    }
    static override now() {
      return RealDate.now() + ahead;
    }
  } as DateConstructor;
  const late = new Map<number, { due: number; run: () => void }>();
  const { setTimeout: set, clearTimeout: clear } = window;
  window.setTimeout = ((run: (...args: unknown[]) => void, ms = 0, ...args: unknown[]) => {
    const id = set(run, ms, ...args);
    if (ms >= 60_000 && ms < 2 ** 31) late.set(id, { due: Date.now() + ms, run: () => run(...args) });
    return id;
  }) as typeof window.setTimeout;
  window.clearTimeout = (id) => {
    late.delete(id as number);
    clear(id);
  };

  const bench: Instruments = {
    long,
    keys,
    pressed: 0,
    until: (shown, from) =>
      new Promise((done, failed) => {
        const test = new Function(`return ${shown}`) as () => boolean;
        const look = () => {
          if (document.body && test()) {
            const elements = document.getElementsByTagName('*').length;
            // Once what the test saw has been painted.
            requestAnimationFrame(() => set(() => done({ ms: performance.now() - from, elements })));
          } else if (performance.now() - from > limitMs) failed(new Error(`nothing shown after ${limitMs} ms`));
          else requestAnimationFrame(look);
        };
        look();
      }),
    pass: (ms) => {
      ahead += ms;
      for (const [id, { due, run }] of [...late].sort(([, a], [, b]) => a.due - b.due)) {
        if (due > Date.now() || !late.delete(id)) continue;
        clear(id);
        run();
      }
    },
  };
  addEventListener('pointerdown', (event) => (bench.pressed = event.timeStamp), { capture: true });
  window.bench = bench;
}

/** Every page of the context notes what the bench reads. */
export async function prepare(context: BrowserContext): Promise<void> {
  await context.addInitScript(instrument, 20_000);
}

export interface Request {
  method: string;
  path: string;
  status: number;
  /** From the page's start (or from the step that sent it), in milliseconds. */
  at: number;
  firstByte: number | null;
  end: number | null;
  /** Bytes of the body as read, and as sent. */
  body: number;
  wire: number;
}

type Sent = Omit<Request, 'path'> & { url: string };

export class BenchPage {
  readonly page: Page;
  readonly cdp: CDPSession;
  private readonly sent = new Map<string, Sent>();
  private lastActivity = Date.now();
  /** The hosted page's traffic goes through a tunnel the browser cannot look into: its last activity. */
  private readonly elsewhere: () => number;

  private constructor(page: Page, cdp: CDPSession, elsewhere: () => number) {
    this.page = page;
    this.cdp = cdp;
    this.elsewhere = elsewhere;
    cdp.on('Network.requestWillBeSent', ({ requestId, request, timestamp }) => {
      const { url, method } = request;
      this.sent.set(requestId, { url, method, at: timestamp, status: 0, firstByte: null, end: null, body: 0, wire: 0 });
      this.lastActivity = Date.now();
    });
    const note = (id: string, change: (sent: Sent) => void) => {
      const sent = this.sent.get(id);
      if (!sent) return;
      change(sent);
      if (!isStream(sent)) this.lastActivity = Date.now();
    };
    cdp.on('Network.responseReceived', ({ requestId, response, timestamp }) =>
      note(requestId, (sent) => Object.assign(sent, { firstByte: timestamp, status: response.status })),
    );
    cdp.on('Network.dataReceived', ({ requestId, dataLength }) => note(requestId, (sent) => (sent.body += dataLength)));
    cdp.on('Network.loadingFinished', ({ requestId, timestamp, encodedDataLength }) =>
      note(requestId, (sent) => Object.assign(sent, { end: timestamp, wire: encodedDataLength })),
    );
    cdp.on('Network.loadingFailed', ({ requestId, timestamp }) => note(requestId, (sent) => (sent.end = timestamp)));
  }

  static async open(context: BrowserContext, { cpu }: Conditions, elsewhere = () => 0): Promise<BenchPage> {
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    const opened = new BenchPage(page, cdp, elsewhere);
    await cdp.send('Network.enable');
    await cdp.send('Performance.enable', { timeDomain: 'threadTicks' });
    if (cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpu });
    return opened;
  }

  /**
   * CPU time the page's main thread has used, in milliseconds. Unlike the times on the clock it hardly depends on
   * what else this Mac is doing.
   */
  async cpuMs(): Promise<number> {
    const { metrics } = await this.cdp.send('Performance.getMetrics');
    return metrics.find(({ name }) => name === 'ThreadTime')!.value * 1000;
  }

  /** Milliseconds from `from` (the page's own clock; 0 is its start) until it shows `shown`. */
  async until(shown: string, from = 0): Promise<{ ms: number; elements: number }> {
    try {
      return await this.page.evaluate(([shown, from]) => window.bench.until(shown, from), [shown, from] as const);
    } catch (error) {
      const requests = this.requests().filter(({ path }) => path.startsWith('/api/'));
      const lines = requests.map(
        ({ method, path, status, at, end }) => `  ${at}–${end ?? '…'} ms ${status} ${method} ${path}`,
      );
      const reason = error instanceof Error ? error.message.split('\n')[0] : String(error);
      throw new Error(`${pagePattern(this.page.url())} 没有出现内容（${reason}）。接口请求：\n${lines.join('\n')}`);
    }
  }

  /** The address can change while the previous Thread is still the only visible one. */
  async sidebar(id: string): Promise<number> {
    await this.page.locator('.th-scroll:visible').evaluate((thread) => {
      window.bench.leaving = thread;
    });
    try {
      await this.page.locator('a.sb-hit[href="/coordinators/' + id + '"]').click();
      return (await this.until(SHOWN.work(id), await this.page.evaluate(() => window.bench.pressed))).ms;
    } finally {
      await this.page.evaluate(() => {
        delete window.bench.leaving;
      });
    }
  }

  /** Presses what the pointer is on or the finger touches, and waits from that press until `shown`. */
  async press(find: { id: string; title: string }, touch: boolean, shown: string): Promise<number> {
    const named = this.page.locator('button.row').filter({ has: this.page.getByText(find.title, { exact: true }) });
    const row = this.page.locator(`a:is(.row, .sb-hit)[href*="${find.id}"]`).or(named).first();
    if (touch) await row.tap();
    else {
      // A hand gets there before it presses.
      await row.hover();
      await sleep(150);
      await this.page.mouse.down();
      await this.page.mouse.up();
    }
    return (await this.until(shown, await this.page.evaluate(() => window.bench.pressed))).ms;
  }

  /** Until nothing but the push channel has been on its way for a moment, so that one step's work is not the next one's. */
  async settle(): Promise<void> {
    const limit = Date.now() + SETTLE_LIMIT_MS;
    for (;;) {
      const waiting = [...this.sent.values()].some((sent) => sent.end === null && !isStream(sent));
      const quiet = Date.now() - Math.max(this.lastActivity, this.elsewhere());
      if ((!waiting && quiet >= QUIET_MS) || Date.now() > limit) return;
      await sleep(50);
    }
  }

  /** The requests since `mark()`, in the order they were sent; times from the first of them. */
  requests(): Request[] {
    const sent = [...this.sent.values()];
    const start = Math.min(...sent.map(({ at }) => at));
    const since = (at: number | null) => (at === null ? null : Math.round((at - start) * 1000));
    return sent.map(({ url, at, firstByte, end, ...rest }) => ({
      ...rest,
      path: pagePattern(url),
      at: since(at)!,
      firstByte: since(firstByte),
      end: since(end),
    }));
  }

  mark(): void {
    this.sent.clear();
  }
}

function isStream({ url }: Sent): boolean {
  return new URL(url).pathname === '/api/stream';
}
