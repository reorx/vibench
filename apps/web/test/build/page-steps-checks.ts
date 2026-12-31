import { markDocument } from '@vibench/connection/mark-document';
import type { Browser, BrowserType, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';

// The steps of a page's own and the browser's back (packages/connection page/history.ts,
// kb/plans/2026-12-30-prototype-back/index.md), in the engines themselves: what a frame adds to the history of the tab, and
// what the browser tells of going back over it, is theirs. The viewer's part: test/coordinator-viewer-back.test.tsx.

const AT = 'http://steps.test';
/** Its frame is at an address of its own, as on the host's page, or in a blob: page, as in the sandbox's shell. */
type Kind = 'direct' | 'shell';

const PROTO = markDocument(`<!doctype html><style>p { height: 1500px; margin: 0 }</style>
  <button id="push" onclick="n++; history.pushState({ n }, '', '#p' + n)">push</button>
  <button id="bare" onclick="n++; history.pushState({ n }, '')">bare</button>
  <button id="hash" onclick="n++; location.hash = 'h' + n">hash</button>
  <button id="back" onclick="history.back()">back</button>
  <a id="link1" href="#one">1</a> <a id="link2" href="#two">2</a> <a id="link3" href="#">3</a> <a id="own" href="#own">own</a>
  <p>0</p><p id="one">1</p><p id="two">2</p><script>
    let n = 0;
    window.heard = [];
    addEventListener('popstate', ({ state }) => heard.push(['popstate', state, location.hash]), true);
    onhashchange = ({ newURL }) => heard.push(['hashchange', newURL.split('#')[1] ?? null]);
    addEventListener('click', (event) => { if (event.target.id === 'own') event.preventDefault(); });
  </script>`);
const SHELL = `<!doctype html><body><script>
  let inner;
  addEventListener('message', ({ data, source }) => {
    if (inner && source === inner.contentWindow) return parent.postMessage(data, '*');
    inner = document.createElement('iframe');
    inner.setAttribute('sandbox', 'allow-scripts');
    inner.src = URL.createObjectURL(new Blob([data], { type: 'text/html;charset=utf-8' }));
    document.body.append(inner);
  });
</script>`;
/** Goes on back as the viewer does (features/files/markable.ts). */
const TOP = `<!doctype html><body><script>
  let ready = false;
  addEventListener('message', ({ data }) => {
    if (data?.vibenchMark?.type === 'ready') ready = true;
    if (data?.vibenchMark?.type === 'steppedBack') history.back();
  });
</script>`;

/** In a file for each engine, so that they run side by side. */
export const checkPageSteps = (engine: BrowserType) => {
  let browser: Browser;
  let page: Page;
  beforeAll(async () => {
    browser = await engine.launch();
  }, 60_000);
  afterAll(() => browser?.close());
  afterEach(() => page?.close());

  /** Under /list, /viewer and /desk. */
  async function opened(kind: Kind, html = PROTO) {
    page = await browser.newPage({ viewport: { width: 700, height: 600 } });
    await page.route(`${AT}/**`, (route) => {
      const { pathname } = new URL(route.request().url());
      const body = pathname === '/proto' ? html : pathname === '/shell' ? SHELL : TOP;
      return route.fulfill({ body, contentType: 'text/html; charset=utf-8' });
    });
    await page.goto(`${AT}/start`);
    await page.evaluate(
      ([kind, html]) => {
        for (const path of ['/list', '/viewer', '/desk']) history.pushState(null, '', path);
        const frame = document.createElement('iframe');
        frame.width = '600';
        frame.height = '400';
        frame.setAttribute('sandbox', kind === 'shell' ? 'allow-scripts allow-same-origin' : 'allow-scripts');
        frame.onload = () => kind === 'shell' && frame.contentWindow!.postMessage(html, '*');
        frame.src = kind === 'shell' ? '/shell' : '/proto';
        document.body.append(frame);
      },
      [kind, html] as const,
    );
    await page.waitForFunction('ready');
    const proto = page.frames()[kind === 'shell' ? 2 : 1]!;
    return {
      proto,
      press: async (...ids: string[]) => {
        for (const id of ids) {
          await proto.evaluate((id) => document.getElementById(id)!.click(), id);
          await settled();
        }
      },
      /** What the page is at, and what it was told since the last look. */
      look: () =>
        proto.evaluate(() => {
          const { heard } = globalThis as unknown as { heard: unknown[] };
          return { hash: location.hash, y: Math.round(scrollY), state: history.state as unknown, heard: heard.splice(0) };
        }),
      scroll: async (y: number) => {
        await proto.evaluate((y) => scrollTo(0, y), y);
        await settled();
      },
    };
  }
  /** Every frame had its turn, twice over: what one says to the next has come through. */
  async function settled(): Promise<void> {
    for (let n = 0; n < 2; n++)
      await Promise.all(
        page.frames().map((frame) =>
          frame.evaluate(() => new Promise((done) => requestAnimationFrame(() => setTimeout(done)))),
        ),
      );
  }
  const length = () => page.evaluate(() => history.length);
  const path = () => new URL(page.url()).pathname;
  /** Goes by so many as the browser's own buttons do, until nothing goes on any more. */
  async function go(by: number, to: string): Promise<void> {
    await page.evaluate((by) => history.go(by), by);
    await expect.poll(path).toBe(to);
    await settled();
    expect(path()).toBe(to);
  }

  const WAYS = [
    ['direct', 'pushState', ['push', 'push', 'bare'], 0],
    ['direct', '页内链接', ['link1', 'link2', 'link3'], 0],
    ['direct', 'location.hash', ['hash', 'hash', 'hash'], 3],
    ['shell', 'pushState', ['push', 'push', 'bare'], 0],
    ['shell', '页内链接', ['link1', 'link2', 'link3'], 0],
  ] as const;
  it.each(WAYS)('%s · %s：走三步，按一次返回就离开这一层，原型停在原处，什么都没听到', async (kind, _, ids, adds) => {
    const { press, look, scroll } = await opened(kind);
    const before = await length();
    await press(...ids);
    expect(await length()).toBe(before + adds);
    await scroll(700);
    const { heard, ...was } = await look();
    expect(heard.length).toBeGreaterThan(ids[0] === 'push' ? -1 : 5);
    expect(was.y).toBe(700);
    await go(-1, '/viewer');
    expect(await look()).toEqual({ ...was, heard: [] });
    // And again: the page is used as before.
    await press('push');
    await go(-1, '/list');
  });

  it('退到以后再前进，原型不动，也不把人退回来；再按一次返回照样离开', async () => {
    const { press, look } = await opened('direct');
    await press('hash', 'hash', 'hash');
    const { heard: _, ...was } = await look();
    await go(-1, '/viewer');
    await go(1, '/desk');
    await page.evaluate(() => history.forward());
    await settled();
    expect(await look()).toEqual({ ...was, heard: [] });
    await go(-1, '/viewer');
  });

  it.each(['direct', 'shell'] as const)('%s · 原型自己的返回：退它的上一屏和滚到的位置，到第一屏再按没有变化', async (kind) => {
    const { proto, press, look, scroll } = await opened(kind);
    const lengthThere = () => proto.evaluate(() => history.length);
    const first = await lengthThere();
    await scroll(300);
    await press('push');
    await scroll(900);
    await press('push');
    expect(await lengthThere()).toBe(first + 2);
    expect(await look()).toEqual({ hash: '#p2', y: 900, state: { n: 2 }, heard: [] });
    await press('back');
    const back = [['popstate', { n: 1 }, '#p1'], ['hashchange', 'p1']]; // prettier-ignore
    expect(await look()).toEqual({ hash: '#p1', y: 900, state: { n: 1 }, heard: back });
    await press('back');
    expect(await look()).toMatchObject({ hash: '', y: 300, state: null, heard: [['popstate', null, ''], ['hashchange', null]] }); // prettier-ignore
    await press('back');
    expect(await look()).toEqual({ hash: '', y: 300, state: null, heard: [] });
    expect(path()).toBe('/desk');
    await proto.evaluate(() => history.go(2));
    await settled();
    expect(await look()).toMatchObject({ hash: '#p2', state: { n: 2 } });
    // It scrolls by itself, and is told what it said.
    await proto.evaluate(() => (history.scrollRestoration = 'manual'));
    await press('back');
    expect((await look()).y).toBe(900);
    expect(await proto.evaluate(() => history.scrollRestoration)).toBe('manual');
    // What it may not do is refused as ever, and is no step.
    expect(
      await proto.evaluate(() => {
        try {
          return void history.pushState(null, '', 'https://example.invalid/');
        } catch (error) {
          return (error as Error).name;
        }
      }),
    ).toBe('SecurityError');
    expect(await look()).toMatchObject({ hash: '#p1', state: { n: 1 } });
  });

  it.each(['direct', 'shell'] as const)('%s · 页内链接滚到那一节，原型自己处理的不跟；它的返回回到点之前的位置', async (kind) => {
    const { press, look, scroll } = await opened(kind);
    await scroll(200);
    await press('link2');
    const there = await look();
    expect(there).toMatchObject({ hash: '#two', state: null });
    expect(there.y).toBeGreaterThan(2500);
    expect(there.heard).toEqual([['popstate', null, '#two'], ['hashchange', 'two']]); // prettier-ignore
    await press('own');
    expect(await look()).toMatchObject({ hash: '#two', heard: [] });
    // To where it is already: it only scrolls there again.
    await scroll(0);
    await press('link2');
    expect((await look()).y).toBe(there.y);
    await press('back');
    expect(await look()).toMatchObject({ hash: '', y: 200 });
  });

  it('原型里再嵌一层 srcdoc：里面走过几步，按一次也离开；里面的页内链接滚得到', async () => {
    const inner = `<!doctype html><a href="#there">a</a><p style="height:1500px"></p><p id="there">b</p>`;
    const { proto, press } = await opened('direct', PROTO.replace('<p>0</p>', `<iframe srcdoc='${inner}'></iframe><p>0</p>`));
    const child = proto.childFrames()[0]!;
    await child.waitForFunction(() => document.readyState === 'complete');
    const before = await length();
    await press('push');
    await child.evaluate(() => document.querySelector('a')!.click());
    await settled();
    expect(await child.evaluate(() => [location.href, scrollY > 1000])).toEqual(['about:srcdoc#there', true]);
    await child.evaluate(() => history.pushState(1, ''));
    expect(await length()).toBe(before);
    await go(-1, '/viewer');
    expect(await child.evaluate(() => [location.href, scrollY > 1000])).toEqual(['about:srcdoc#there', true]);
  });
};
