import { markDocument } from '@vibench/connection/mark-document';
import {
  ERROR_LIMIT,
  ERRORS,
  type PageMark,
  type PagePlace,
  type PageSays,
  type ViewerSays,
} from '@vibench/connection/page-marks';
import type { Browser, BrowserType, Frame, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';

// The marking script (packages/connection/page) in the engines it runs in, in a frame like the viewer's: at an opaque
// origin, heard and told only through messages (kb/plans/2026-12-23-viewer-annotation/index.md 功能 2–4). The messages
// themselves and what they are checked for: packages/connection/test/page-marks.test.ts.

type Said<T extends PageSays['type']> = Extract<PageSays, { type: T }>;

const TABS = `<!doctype html><html lang="zh"><head><style>
  :root { --ink: rgb(20, 40, 60) } html { font-size: 62.5% } body { margin: 0; font: 1.6rem/2rem sans-serif; color: var(--ink) }
  header { position: sticky; top: 0; height: 40px; background: rgb(0, 128, 0) }
  main { padding: 20px } .view[hidden] { display: none } .space { height: 1500px }
  button { width: 80px; height: 30px } .inner { height: 100px; overflow: auto } .inner p { height: 80px; margin: 0 }
</style></head><body><header id="bar">Bar</header><main>
  <nav><button id="one">读者</button><button id="two">馆员</button></nav>
  <section class="view" id="reader"><p>到期提醒</p><div class="foot"><button class="save">保存</button></div></section>
  <section class="view" id="staff" hidden><p>逾期通知</p><div class="foot"><button class="save" @click="x" :class="y">保存</button></div></section>
  <div class="inner"><p>一</p><p>二</p><p style="background: rgb(200, 0, 200)">三</p></div>
  <div class="space"></div><p id="end" style="width: 200px; height: 30px; background: rgb(0, 0, 255); color: transparent">最后</p>
</main><script>
  window.clicks = 0;
  document.addEventListener('click', () => { window.clicks++ });
  document.addEventListener('pointerdown', () => { window.clicks++ });
  const show = (id) => { for (const view of document.querySelectorAll('.view')) view.hidden = view.id !== id };
  one.onclick = () => show('reader'); two.onclick = () => show('staff');
</script></body></html>`;

/** In a file for each engine, so that they run side by side. */
export const checkPageMarks = (engine: BrowserType) => {
  let browser: Browser;
  let page: Page;
  let turns = 0;
  beforeAll(async () => {
    browser = await engine.launch();
  }, 60_000);
  afterAll(() => browser?.close());
  afterEach(() => page?.close());

  /** The page in a frame, 600 by 500 in the corner of the window. */
  async function opened(html = TABS): Promise<Frame> {
    page = await browser.newPage({ viewport: { width: 700, height: 600 } });
    await page.setContent('<body style="margin:0"><script>window.said = []</script>');
    await page.evaluate((srcdoc) => {
      const frame = document.createElement('iframe');
      frame.setAttribute('sandbox', 'allow-scripts');
      frame.style.cssText = 'border:0;width:600px;height:500px';
      window.addEventListener('message', (event) => {
        if (event.source !== frame.contentWindow) return;
        (window as unknown as { said: unknown[] }).said.push(event.data.vibenchMark);
      });
      frame.srcdoc = srcdoc;
      document.body.append(frame);
    }, markDocument(html));
    await heard('ready');
    return page.frames()[1]!;
  }
  const tell = (says: ViewerSays) =>
    page.evaluate((vibenchMarks) => window.frames[0]!.postMessage({ vibenchMarks }, '*'), says as never);
  const aim = (touch = false) => tell({ type: 'aim', on: true, touch });
  const all = <T extends PageSays['type']>(type: T) =>
    page.evaluate(
      (type) => (window as unknown as { said: PageSays[] }).said.filter((each) => each.type === type),
      type as string,
    ) as Promise<Said<T>[]>;
  /** The latest it said of this kind, once it has said so many. */
  async function heard<T extends PageSays['type']>(type: T, count = 1): Promise<Said<T>> {
    await page.waitForFunction(
      ([type, count]) =>
        (window as unknown as { said: PageSays[] }).said.filter((each) => each.type === type).length >= Number(count),
      [type, count] as const,
    );
    return (await all(type)).at(-1)!;
  }
  /** Once what a key has the script say, after the page had its turn, was heard: a word of the page's own comes behind it. */
  async function turned(frame: Frame): Promise<void> {
    const word = `turned ${++turns}`;
    await frame.evaluate((word) => setTimeout(() => parent.postMessage({ vibenchMark: { type: word } }, '*')), word);
    await heard(word as PageSays['type']);
  }
  const clicks = (frame: Frame) => frame.evaluate(() => (window as unknown as { clicks: number }).clicks);
  const middle = (frame: Frame, selector: string) =>
    frame.locator(selector).evaluate((el) => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return [x + width / 2, y + height / 2] as [number, number];
    });
  async function pick(frame: Frame, selector: string, nth = 1): Promise<PagePlace> {
    await page.mouse.click(...(await middle(frame, selector)));
    const { place, fresh } = await heard('picked', nth);
    expect(fresh).toBe(true);
    return place;
  }
  const mark = (id: string, place: PagePlace, sent = false): PageMark => ({ id, n: Number(id), sent, place });
  /** The colours of the picture at these points of it, in CSS pixels. */
  async function shot(place: PagePlace, points: readonly (readonly [number, number])[], request = 'r1') {
    await tell({ type: 'shoot', request, place });
    await page.waitForFunction(
      (request) => (window as unknown as { said: { request?: string }[] }).said.some((each) => each.request === request),
      request,
    );
    return page.evaluate(
      async ([request, points]) => {
        const said = (window as unknown as { said: Said<'shot'>[] }).said.find((each) => each.request === request)!;
        if (!said.png) return null;
        const bitmap = await createImageBitmap(new Blob([said.png], { type: 'image/png' }));
        const canvas = document.createElement('canvas');
        [canvas.width, canvas.height] = [bitmap.width, bitmap.height];
        const pen = canvas.getContext('2d')!;
        pen.drawImage(bitmap, 0, 0);
        const colours = points.map(([x, y]) => [...pen.getImageData(x * 2, y * 2, 1, 1).data.slice(0, 3)]);
        return { width: said.width, height: said.height, partial: said.partial, size: [bitmap.width, bitmap.height], colours };
      },
      [request, points] as const,
    );
  }

  const inner = `<!doctype html><style>body{margin:0;height:1200px;background:#00c}
    button{position:absolute;left:50px;top:60px;width:150px;height:60px;background:#0c0}
    @media(max-width:350px){body{background:#c00}}</style><button id="title">海边散步</button>`;
  const proto = `<!doctype html><style>body{margin:0;background:#fc0;height:1200px}
    iframe{position:absolute;top:55px;left:35px;width:400px;height:300px;border:2px solid;padding:3px}</style>
    <iframe id="view" srcdoc='${inner}'></iframe>`;
  async function markingInside() {
    const outer = await opened(proto);
    await aim();
    await outer.frameLocator('#view').locator('vibench-marks').waitFor({ state: 'attached' });
    await expect.poll(() => outer.evaluate(() => document.elementFromPoint(140, 140)?.id)).toBe('view');
    return outer;
  }
  async function drag(x: number, y: number, toX: number, toY: number) {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(toX, toY, { steps: 4 });
    await page.mouse.up();
  }

  it('深色屏幕截图保留深色样式和配色', async () => {
    const frame = await opened(`<!doctype html><style>:root{color-scheme:light dark}
      body{margin:0;background:#fff} @media(prefers-color-scheme:dark){body{background:#123}}
      button{width:120px;height:60px;background:light-dark(white,#345)}</style><button>海边散步</button>`);
    await page.emulateMedia({ colorScheme: 'dark' });
    await aim();
    const place = await pick(frame, 'button');
    expect(
      (
        await shot(place, [
          [10, 10],
          [140, 10],
        ])
      )?.colours,
    ).toEqual([
      [51, 68, 85],
      [17, 34, 51],
    ]);
  });

  it('内层的标题、滚轮、画箭头、换页再回来、Esc', async () => {
    const outer = await markingInside();
    const child = outer.childFrames()[0]!;
    await page.mouse.click(140, 140);
    const { place, box } = await heard('picked');
    expect(place).toMatchObject({ words: '海边散步', selector: 'iframe#view >>> button#title', pageWidth: 400 });
    expect(box).toEqual({ x: 87, y: 117, w: 156, h: 66 });
    await tell({ type: 'marks', marks: [mark('1', place)], open: { id: '1', place, tool: 'arrow' } });
    expect((await heard('moved')).box).toEqual(box);
    await drag(215, 135, 115, 135);
    const drawn = (await heard('picked', 2)).place;
    expect(drawn.selector).toBe(place.selector);
    expect(drawn.strokes).toHaveLength(1);
    const picture = await shot(drawn, [
      [25, 25],
      [70, 50],
      [40, 80],
      [100, 58],
    ]);
    expect(picture?.partial).toBe(false);
    expect(picture?.colours.slice(0, 2)).toEqual([
      [0, 0, 204],
      [0, 204, 0],
    ]);
    for (const colour of picture!.colours.slice(2)) expect(colour[0]).toBeGreaterThan(200);
    await page.mouse.wheel(0, 30);
    await expect.poll(async () => (await all('moved')).at(-1)?.box?.y).toBe(87);
    await outer.evaluate(() => window.scrollBy(0, 15));
    await expect.poll(async () => (await all('moved')).at(-1)?.box?.y).toBe(72);
    const switchTo = (html: string) =>
      outer.locator('iframe').evaluate((el: HTMLIFrameElement, html) => (el.srcdoc = html), html);
    await switchTo('<p>文章详情</p>');
    await expect.poll(async () => (await all('moved')).at(-1)?.away).toEqual(['1']);
    await switchTo(inner);
    await expect.poll(async () => (await all('moved')).at(-1)?.box?.y).toBe(102);
    expect((await all('moved')).at(-1)?.away).toEqual([]);
    await child.locator('button').focus();
    await page.keyboard.press('Escape');
    await heard('escaped');
    await tell({ type: 'marks', marks: [], open: null });
    await tell({ type: 'aim', on: false, touch: false });
    await child.locator('vibench-marks').waitFor({ state: 'detached' });
    await page.keyboard.press('Escape');
    await heard('escaped', 2);
  });

  it('跨边界往两个方向拖，框里外都有画面', async () => {
    await markingInside();
    for (const n of [1, 2]) {
      if (n === 1) await drag(60, 20, 270, 200);
      else await drag(270, 200, 60, 20);
      const { place, box } = await heard('picked', n);
      expect(place.anchor.frames).toBeUndefined();
      expect(box).toEqual({ x: 60, y: 20, w: 210, h: 180 });
      expect(
        await shot(
          place,
          [
            [100, 30],
            [100, 100],
            [100, 130],
          ],
          String(n),
        ),
      ).toMatchObject({
        partial: false,
        colours: [
          [255, 204, 0],
          [0, 0, 204],
          [0, 204, 0],
        ],
      });
    }
  });

  it('内层宽度和比例变化，位置和截图都按现在的尺寸，外层盖上来的按钮也能选', async () => {
    const outer = await markingInside();
    let n = 0;
    for (const width of [500, 320]) {
      await outer.locator('iframe').evaluate((el, width) => {
        Object.assign(el.style, { width: width + 'px', transform: 'scale(.5)', transformOrigin: '0 0' });
      }, width);
      await outer.childFrames()[0]!.waitForFunction((width) => window.innerWidth === width, width);
      await page.mouse.click(100, 100);
      const { box, place } = await heard('picked', ++n);
      expect(place.pageWidth).toBe(width);
      expect(box).toEqual({ x: 61, y: 86, w: 78, h: 33 });
      expect((await shot(place, [[25, 25]], String(n)))?.colours).toEqual([width === 320 ? [204, 0, 0] : [0, 0, 204]]);
    }
    await outer.evaluate(() =>
      document.body.insertAdjacentHTML(
        'beforeend',
        '<div role="dialog" style="position:absolute;top:80px;left:80px"><button style="width:100px;height:60px">关闭</button></div>',
      ),
    );
    await expect.poll(() => outer.evaluate(() => document.elementFromPoint(100, 100)?.localName)).toBe('vibench-marks');
    await page.mouse.click(100, 100);
    expect((await heard('picked', 3)).place.words).toBe('关闭');
  });

  it('内层滚到头继续滚外层，内层的 Esc 被页面自己用掉时不报告', async () => {
    const outer = await markingInside();
    const child = outer.childFrames()[0]!;
    await child.evaluate(() => window.scrollTo(0, 900));
    await page.mouse.move(150, 130);
    await page.mouse.wheel(0, 50);
    await expect.poll(() => outer.evaluate(() => window.scrollY)).toBe(50);
    await tell({ type: 'aim', on: false, touch: false });
    await child.locator('vibench-marks').waitFor({ state: 'detached' });
    await child.locator('button').focus();
    await child.evaluate(() => document.addEventListener('keydown', (event) => event.preventDefault(), { once: true }));
    await page.keyboard.press('Escape');
    await turned(outer);
    expect(await all('escaped')).toEqual([]);
  });

  it('标签、赋值、innerHTML、复制、嵌套，每个 srcdoc 只运行一次，网页听不到标注消息', async () => {
    const content = '<!doctype html><script>parent.postMessage({ran:true},"*")</script><button>文章详情</button>';
    const tag = `<iframe srcdoc='${content}'></iframe>`;
    const js = (text: string) => JSON.stringify(text).replaceAll('</', '<\\/');
    const outer = await opened(`<!doctype html><script>
      window.runs = 0; window.loads = 0; window.leaked = 0;
      addEventListener("message", ({data}) => {
        if (data.ran) runs++;
        if (data.vibenchMark || data.vibenchMarks) leaked++;
      });
      document.addEventListener('load', ({target}) => { if (target.tagName === 'IFRAME') loads++ }, true);
      </script><body>${tag}<div id="slot"></div><script>
      const add = html => { const el = document.createElement('iframe'); el.srcdoc = html; document.body.append(el) };
      add(${js(content)});
      slot.innerHTML = ${js(tag)};
      add(${js('<!doctype html>' + tag)});
      document.addEventListener('DOMContentLoaded', () => document.body.append(document.querySelector('iframe').cloneNode()));
      </script>`);
    await aim();
    await outer.waitForFunction('window.loads >= 5 && window.runs >= 4');
    for (const frame of page.frames().slice(1)) {
      await frame.locator('vibench-marks').waitFor({ state: 'attached' });
      expect(await frame.evaluate(() => document.compatMode)).toBe('CSS1Compat');
    }
    expect(await outer.evaluate('[window.runs, window.loads, window.leaked]')).toEqual([4, 5, 0]);
    expect(outer.childFrames().flatMap((frame) => frame.childFrames())).toHaveLength(1);
  });

  it('嵌入的其它网站和没有回答的内层画成斜纹，限时到了不再等', async () => {
    const outer = await markingInside();
    await outer.evaluate(() => {
      const start = window.setTimeout;
      window.setTimeout = ((fn: TimerHandler, ms?: number) => start(fn, ms === 3000 ? 0 : ms)) as typeof setTimeout;
      document.body.insertAdjacentHTML('beforeend', '<iframe style="top:365px" src="data:text/html,abc"></iframe>');
    });
    await outer.childFrames()[0]!.evaluate(() => {
      // The script of this page has said ready, but can no longer draw.
      HTMLCanvasElement.prototype.toBlob = () => {};
    });
    await drag(60, 20, 300, 465);
    const { place } = await heard('picked');
    const got = await shot(place, [
      [90, 95],
      [90, 400],
    ]);
    expect(got?.partial).toBe(true);
    for (const [r, g, b] of got!.colours) {
      expect(r).toBeGreaterThan(160);
      expect(b! - g!).toBeLessThan(16);
    }
  });

  /** WebKit keeps to itself what a script threw at an opaque origin, though not what a promise was rejected with. */
  const isSilent = engine.name() === 'webkit';
  const thrown = (...texts: string[]) => (isSilent ? ['Script error.'] : texts);

  it('没人处理的报错告诉查看器，同一句只说一次；页面自己处理的、不碍事的不说', async () => {
    const frame = await opened(`<!doctype html><script>
      addEventListener('error', (event) => { if (event.message.includes('handled here')) event.preventDefault() });
      const fail = (text) => setTimeout(() => { throw new TypeError(text) });
      fail('early'); early.missing;
      </script><script>const broken = ;</script><button onclick="nothing.here()">按</button>`);
    const texts = async () => (await all('failed')).map(({ text }) => text);
    // The first ones come while the page is read, and are told of once the viewer has heard of the page.
    const early = thrown('ReferenceError: early', 'SyntaxError: ', 'TypeError: early');
    await expect.poll(async () => (await texts()).length).toBe(early.length);
    (await texts()).sort().forEach((text, at) => expect(text).toContain(early[at]));
    const said = await page.evaluate(() => (window as unknown as { said: PageSays[] }).said);
    expect(said[0]).toEqual({ type: 'ready', started: true });
    await frame.locator('button').click();
    await frame.locator('button').click();
    const before = thrown('ReferenceError: early', 'SyntaxError: ', 'TypeError: early', 'ReferenceError: nothing').length;
    await expect.poll(async () => (await texts()).length).toBe(before);
    await frame.evaluate(() => {
      setTimeout(() => {
        throw new Error('handled here');
      });
      window.dispatchEvent(new ErrorEvent('error', { message: 'ResizeObserver loop limit exceeded' }));
      void Promise.reject(new RangeError('too far'));
      void Promise.reject('no');
    });
    await heard('failed', before + 2);
    await turned(frame);
    expect((await texts()).slice(before).sort()).toEqual(['(in promise) no', 'RangeError: too far']);
    // A page that never stops: no more than so many, and none too long.
    await frame.evaluate(() => {
      for (let n = 0; n < 50; n++) void Promise.reject(new Error(`${n} ${'x'.repeat(5000)}`));
    });
    await heard('failed', ERRORS);
    await turned(frame);
    expect(await all('failed')).toHaveLength(ERRORS);
    expect((await texts()).at(-1)).toHaveLength(ERROR_LIMIT);
  });

  it('原型的两层：外层去动内层被沙箱拦下，和内层自己的报错，都告诉查看器', async () => {
    const outer = await opened(proto);
    const child = outer.childFrames()[0]!;
    await expect.poll(() => child.evaluate(() => document.readyState)).toBe('complete');
    await outer.evaluate(() => {
      setTimeout(() => {
        (document.querySelector('iframe')!.contentWindow as unknown as { ICONS: object }).ICONS = {};
      });
    });
    expect((await heard('failed')).text).toMatch(isSilent ? /^Script error\.$/ : /^SecurityError: /);
    await child.evaluate(() => void Promise.reject(new Error('inside')));
    expect((await heard('failed', 2)).text).toBe('Error: inside');
  });

  it('按下标注之前什么都不加，页面照常能点；标注时点一处选中它，页面自己的点击不触发，结束后照常', async () => {
    const frame = await opened();
    expect(await frame.locator('vibench-marks').count()).toBe(0);
    await page.mouse.click(...(await middle(frame, '#two')));
    expect(await frame.locator('#staff').isVisible()).toBe(true);
    const before = await clicks(frame);
    await aim();
    await heard('ready', 2);
    const place = await pick(frame, '#one');
    expect(place).toMatchObject({
      anchor: { words: '读者', near: '读者馆员' },
      words: '读者',
      selector: 'button#one',
      rect: { x: -3, y: -3, w: 86, h: 36 },
      pageWidth: 600,
    });
    expect(await frame.locator('#staff').isVisible()).toBe(true);
    expect(await clicks(frame)).toBe(before);
    await tell({ type: 'aim', on: false, touch: false });
    await heard('ready', 3);
    await expect.poll(() => frame.locator('vibench-marks').count()).toBe(0);
    await page.mouse.click(...(await middle(frame, '#one')));
    expect(await frame.locator('#reader').isVisible()).toBe(true);
  });

  it('拖一个框：框里有字的归框里的，框在一处里面归外面那一处；一块空的地方也能点', async () => {
    const frame = await opened();
    await aim();
    const [x, y] = await middle(frame, '#reader .save');
    const drag = async (from: [number, number], to: [number, number]) => {
      await page.mouse.move(...from);
      await page.mouse.down();
      await page.mouse.move(from[0] + 10, from[1] + 10);
      await page.mouse.move(...to);
      await page.mouse.up();
    };
    await drag([x - 60, y - 25], [x + 70, y + 25]);
    const { place, box } = await heard('picked');
    expect(place).toMatchObject({ words: '保存', rect: { x: -20, y: -10, w: 130, h: 50 } });
    expect(box).toEqual({ x: x - 60, y: y - 25, w: 130, h: 50 });
    // Beside it, in the same row: that row, whose words would not say where.
    await drag([x + 100, y - 5], [x + 160, y + 5]);
    expect((await heard('picked', 2)).place.selector).toBe('section#reader > div.foot');
    await page.mouse.click(300, 460);
    const blank = (await heard('picked', 3)).place;
    expect(blank).toMatchObject({ words: '', rect: { w: 110, h: 48 } });
  });

  it('滚动后框跟着走；另一个标签里同名的按钮不认错，切回来还在', async () => {
    const frame = await opened();
    await aim();
    const place = await pick(frame, '#reader .save');
    await tell({ type: 'marks', marks: [mark('1', place)], open: { id: '1', place, tool: null } });
    const { box } = await heard('moved');
    await frame.evaluate(() => window.scrollBy(0, 30));
    await expect.poll(async () => (await all('moved')).at(-1)!.box?.y).toBe(box!.y - 30);
    await frame.evaluate("show('staff')");
    await expect.poll(async () => (await all('moved')).at(-1)).toEqual({ type: 'moved', box: null, away: ['1'] });
    // Its picture is not taken of the wrong one.
    expect(await shot(place, [])).toBeNull();
    await frame.evaluate("show('reader')");
    await expect.poll(async () => (await all('moved')).at(-1)!.away).toEqual([]);
  });

  it('不在标注时只有编号，点编号打开那一条，不触发页面', async () => {
    const frame = await opened();
    await aim();
    const place = await pick(frame, '#reader .save');
    await tell({ type: 'aim', on: false, touch: false });
    await tell({ type: 'marks', marks: [mark('7', place)], open: null });
    await expect.poll(() => frame.locator('vibench-marks').count()).toBe(1);
    const before = await clicks(frame);
    const [x, y] = await middle(frame, '#reader .save');
    await expect
      .poll(async () => {
        await page.mouse.click(x - 40 - 3 - 10, y - 15 - 3 - 2);
        return (await all('opened')).length;
      })
      .toBeGreaterThan(0);
    expect((await all('opened'))[0]).toEqual({ type: 'opened', id: '7', box: expect.objectContaining({ w: expect.any(Number) }) });
    // The number takes the click, not the press before it.
    expect(await frame.locator('#reader').isVisible()).toBe(true);
    await page.mouse.click(x, y);
    expect(await clicks(frame)).toBeGreaterThan(before);
  });

  it('拉角改大小，画箭头，都留在同一处上；截图里有框、有画的线、有页面自己的样子', async () => {
    const frame = await opened();
    await aim();
    const place = await pick(frame, '#reader .save');
    await tell({ type: 'marks', marks: [], open: { id: null, place, tool: null } });
    const { box } = await heard('moved');
    await page.mouse.move(box!.x + box!.w, box!.y + box!.h);
    await page.mouse.down();
    await page.mouse.move(box!.x + box!.w + 20, box!.y + box!.h + 10);
    await page.mouse.up();
    const wider = await heard('picked', 2);
    expect(wider).toMatchObject({ fresh: false, place: { anchor: place.anchor, rect: { x: -3, y: -3, w: 106, h: 46 } } });
    await tell({ type: 'marks', marks: [], open: { id: null, place: wider.place, tool: 'arrow' } });
    await page.mouse.move(box!.x + 200, box!.y + 18);
    await page.mouse.down();
    await page.mouse.move(box!.x + 170, box!.y + 18);
    await page.mouse.move(box!.x + 130, box!.y + 18);
    await page.mouse.up();
    const drawn = (await heard('picked', 3)).place;
    expect(drawn.strokes).toEqual([{ tool: 'arrow', points: [[197, 15], [127, 15]] }]); // prettier-ignore
    // 40 px around the box; the arrow makes it wider.
    const left = Math.min(40, box!.x);
    const seen = await shot(drawn, [
      [left + 30, 40],
      [left + 165, 40 + 18],
      [left + 165, 40 + 40],
    ]);
    const [edge, arrow, ground] = seen!.colours;
    for (const colour of [edge, arrow]) {
      expect(colour![0]).toBeGreaterThan(200);
      expect(colour![1]).toBeLessThan(110);
    }
    expect(ground).toEqual([255, 255, 255]);
    expect(seen!.partial).toBe(false);
    expect(seen!.size).toEqual([seen!.width, seen!.height]);
    expect(seen!.width).toBe(2 * (left + 200 + 40));
  });

  it('滚动后截：吸在顶上的栏在顶上，里面自己滚动的部分是滚到的样子', async () => {
    const frame = await opened();
    await aim();
    await frame.evaluate(() => {
      window.scrollTo(0, document.documentElement.scrollHeight);
    });
    const end = await pick(frame, '#end');
    const [x, y] = await middle(frame, '#end');
    const { box } = await heard('picked');
    expect((await shot(end, [[Math.min(40, box.x) + 60, 40 + 18]]))!.colours).toEqual([[0, 0, 255]]);
    // The bar at the top of the window, over what is scrolled under it.
    expect(y).toBeGreaterThan(100);
    await page.mouse.click(x, 20);
    const bar = (await heard('picked', 2)).place;
    expect(bar.selector).toContain('header#bar');
    expect((await shot(bar, [[50, 20]], 'r2'))!.colours).toEqual([[0, 128, 0]]);

    await frame.evaluate(() => window.scrollTo(0, 0));
    const [ix, iy] = await middle(frame, '.inner');
    await page.mouse.move(ix, iy);
    // The page does not get the wheel, but what is under it scrolls.
    await page.mouse.wheel(0, 500);
    await expect.poll(() => frame.locator('.inner').evaluate((el) => el.scrollTop)).toBe(140);
    const third = await pick(frame, '.inner', 3);
    expect(third.anchor.words).toBe('三');
    const colours = (await shot(third, [[50, 60]], 'r3'))!.colours;
    expect(colours).toEqual([[200, 0, 200]]);
  });

  it('手机上两根手指：先滚页面里能滚的，滚不动的那一份告诉查看器，由它挪动外面的画面；没在标注时什么都不说', async () => {
    const frame = await opened();
    const [x, y] = await middle(frame, '.inner');
    /** Two fingers go on together, as the script hears of them: the frame itself may move under them meanwhile. */
    const fingers = (type: string, by: [number, number]) =>
      frame.evaluate(
        ([type, x, y, across, down]) => {
          for (const pointerId of [1, 2]) {
            const at = { clientX: x, clientY: y, screenX: 100 + across, screenY: 100 + down };
            const event = { ...at, pointerId, pointerType: 'touch', button: 0, bubbles: true, cancelable: true };
            document.elementFromPoint(x, y)!.dispatchEvent(new PointerEvent(type, event));
          }
        },
        [type, x, y, ...by] as [string, number, number, number, number],
      );
    await fingers('pointerdown', [0, 0]);
    await fingers('pointermove', [-30, -30]);
    await fingers('pointerup', [-30, -30]);
    await turned(frame);
    expect(await all('panned')).toEqual([]);

    await aim(true);
    await heard('ready', 2);
    await fingers('pointerdown', [0, 0]);
    // Up and to the left: the box takes what is down in it, and nothing scrolls across.
    await fingers('pointermove', [-60, -40]);
    const sum = (said: Said<'panned'>[], way: 'left' | 'top') => said.reduce((all, each) => all + each[way], 0);
    await expect.poll(async () => sum(await all('panned'), 'left')).toBe(60);
    expect(sum(await all('panned'), 'top')).toBe(0);
    expect(await frame.locator('.inner').evaluate((el) => el.scrollTop)).toBe(40);
    await fingers('pointerup', [-60, -40]);
    expect(await all('picked')).toEqual([]);
  });

  it('打开着的对话框也能标，截到的是它和暗下去的背后', async () => {
    const frame = await opened(
      `<!doctype html><style>body { margin: 0; background: #fff } dialog { width: 200px; height: 100px; border: 0; padding: 0; background: rgb(0, 200, 0) } dialog::backdrop { background: rgb(0, 0, 0) }</style><button onclick="d.showModal()">打开</button><dialog id="d"><p style="margin: 0">确定吗</p><button onclick="d.close()">好</button></dialog>`,
    );
    await page.mouse.click(...(await middle(frame, 'body > button')));
    await aim();
    await heard('ready', 2);
    const [x, y] = await middle(frame, 'dialog');
    await page.mouse.click(x, y);
    const { place } = await heard('picked');
    expect(place.selector).toContain('dialog#d');
    expect(await frame.locator('dialog').evaluate((el) => (el as HTMLDialogElement).open)).toBe(true);
    expect((await shot(place, [[143, 93], [20, 20]]))!.colours).toEqual([[0, 200, 0], [0, 0, 0]]); // prettier-ignore
  });

  it('比窗口高的一处分几段画，画到一半页面在滚动，下一段照样接得上', async () => {
    const bands = Array.from({ length: 12 }, (_, n) => `<div style="height:100px;background:rgb(${n * 20},0,0)"></div>`);
    const frame = await opened(`<!doctype html><style>body, p { margin: 0 }</style><p style="height:50px">字</p>${bands.join('')}`);
    await aim();
    const place = await pick(frame, 'p');
    await frame.evaluate(() => {
      const decode = Image.prototype.decode;
      Image.prototype.decode = function () {
        return decode.call(this).then(() => window.scrollBy(0, 50));
      };
    });
    const tall = { ...place, rect: { x: 0, y: 0, w: 100, h: 800 } };
    expect((await shot(tall, [[30, 420], [30, 620]]))!.colours).toEqual([[60, 0, 0], [100, 0, 0]]); // prettier-ignore
  });

  it.each(['"data:image/gif;base64,R0lGODlhAQABAAAAACw="', "'#shape'", 'data:image/gif;base64,R0lGODlhAQABAAAAACw='])(
    '写在页面里的图不算读不到：url(%s)',
    async (url) => {
      const frame = await opened(`<!doctype html><style>p { background: url(${url}) }</style><p>有字</p>`);
      await aim();
      expect((await shot(await pick(frame, 'p'), []))!.partial).toBe(false);
    },
  );

  it('读不到的样式：照样截，说一声可能不一样；密码不进截图说的话里', async () => {
    const frame = await opened(
      '<!doctype html><style>p { background: url(https://example.invalid/a.png) }</style><p>有字</p><input type="password" value="hunter2">',
    );
    await aim();
    const place = await pick(frame, 'p');
    expect((await shot(place, []))!.partial).toBe(true);
    expect((await pick(frame, 'input', 2)).words).toBe('');
  });

  it('手机：一根手指点选，两根手指滚动，不留下框', async () => {
    const frame = await opened();
    await aim(true);
    await heard('ready', 2);
    const touch = (type: string, pointerId: number, x: number, y: number) =>
      frame.evaluate(
        ([type, pointerId, clientX, clientY]) => {
          const options = { pointerId: +pointerId!, clientX: +clientX!, clientY: +clientY!, screenX: +clientX!, screenY: +clientY!, pointerType: 'touch', bubbles: true, cancelable: true }; // prettier-ignore
          window.document.body.dispatchEvent(new PointerEvent(`${type}`, options));
        },
        [type, pointerId, x, y] as const,
      );
    await touch('pointerdown', 1, 200, 400);
    await touch('pointermove', 1, 200, 380);
    await touch('pointerdown', 2, 260, 400);
    for (const y of [360, 320, 300]) {
      await touch('pointermove', 1, 200, y);
      await touch('pointermove', 2, 260, y);
    }
    await touch('pointerup', 1, 200, 300);
    await touch('pointerup', 2, 260, 300);
    expect(await frame.evaluate(() => window.scrollY)).toBeGreaterThan(60);
    expect(await all('picked')).toEqual([]);
    await frame.evaluate(() => window.scrollTo(0, 0));
    const [x, y] = await middle(frame, '#one');
    await touch('pointerdown', 3, x, y);
    await touch('pointerup', 3, x, y);
    expect((await heard('picked')).place.words).toBe('读者');
  });

  // A page seldom says that it had a use for Escape (preventDefault): that it changed shows it.
  const LAYERS = `<!doctype html><body><p id="text">正文</p><input id="field" value="写了一半">
    <div id="layer">自己的弹层</div><dialog id="native">浏览器的弹窗</dialog><script>
      addEventListener('keydown', (event) => { if (event.key === 'Escape') layer.hidden = true });
      native.addEventListener('keydown', (event) => event.stopPropagation());
      text.onclick = () => native.showModal();
      layer.onclick = () => addEventListener('keydown', (event) => event.preventDefault());
    </script>`;

  it('没在标注时按 Esc：页面自己先用，关掉它自己的弹层；没有可关的了，才告诉查看器', async () => {
    const frame = await opened(LAYERS);
    const escaped = async () => {
      await page.keyboard.press('Escape');
      await turned(frame);
      return (await all('escaped')).length;
    };
    await frame.locator('#field').click();
    expect(await escaped()).toBe(0);
    expect(await frame.locator('#layer').isVisible()).toBe(false);
    // In a field it only leaves the field.
    expect(await frame.evaluate(() => document.activeElement?.id)).toBe('field');
    expect(await escaped()).toBe(0);
    expect(await frame.evaluate(() => document.activeElement?.id)).toBe('');
    expect(await frame.locator('#field').inputValue()).toBe('写了一半');
    expect(await escaped()).toBe(1);

    await frame.locator('#text').click();
    expect(await frame.locator('#native').isVisible()).toBe(true);
    expect(await escaped()).toBe(1);
    expect(await frame.locator('#native').isVisible()).toBe(false);
    expect(await escaped()).toBe(2);

    await frame.evaluate(() => {
      const layer = document.querySelector<HTMLElement>('#layer')!;
      layer.hidden = false;
    });
    await frame.locator('#layer').click();
    expect(await escaped()).toBe(2);
    expect(await escaped()).toBe(2);
  });

  it('切换 Coordinator 的键：页面收不到，按下、再按、松开都告诉查看器，按住不放只算一下；内层的也一样', async () => {
    const inner = '<!doctype html><p>里面</p>';
    const frame = await opened(`<!doctype html><p id="text">正文</p><iframe id="view" srcdoc="${inner}"></iframe><script>
      window.keys = []; addEventListener('keydown', (event) => keys.push(event.key), true)</script>`);
    await frame.locator('#text').click();
    await page.keyboard.down('Control');
    await page.keyboard.down('Tab');
    await page.keyboard.down('Tab');
    await page.keyboard.up('Tab');
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.up('Control');
    await heard('letGo');
    expect(await all('switch')).toEqual([
      { type: 'switch', by: 1, hold: 'Control' },
      { type: 'switch', by: -1, hold: 'Control' },
    ]);
    expect(await all('letGo')).toEqual([{ type: 'letGo', hold: 'Control' }]);
    expect(await frame.evaluate(() => (window as unknown as { keys: string[] }).keys)).toEqual(['Control', 'Shift']);

    const hold = (await page.evaluate(() => navigator.platform)).startsWith('Mac') ? 'Meta' : 'Control';
    await frame.frameLocator('#view').locator('p').click();
    await page.keyboard.down(hold);
    await page.keyboard.press('e');
    expect(await heard('switch', 3)).toEqual({ type: 'switch', by: 1, hold });
    // The viewer's page takes the keyboard from the frame, and hears the rest itself.
    await page.evaluate(() => {
      const heard = ((window as unknown as { heard: string[] }).heard = [] as string[]);
      for (const type of ['keydown', 'keyup'] as const)
        window.addEventListener(type, ({ key }) => heard.push(`${type} ${key}`));
      document.querySelector('iframe')!.blur();
      window.focus();
    });
    await page.keyboard.press('e');
    await page.keyboard.up(hold);
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { heard: string[] }).heard))
      .toEqual(['keydown e', 'keyup e', `keyup ${hold}`]);
    expect(await all('switch')).toHaveLength(3);
    // And gives it back.
    await page.evaluate(() => document.querySelector('iframe')!.focus());
    await page.keyboard.press('Control+Tab');
    await heard('switch', 4);
  });

  it('标注时按 Esc：页面收不到，只告诉查看器一次', async () => {
    const frame = await opened(LAYERS);
    await frame.locator('#field').click();
    await aim();
    await heard('ready', 2);
    await page.keyboard.press('Escape');
    await turned(frame);
    expect(await all('escaped')).toHaveLength(1);
    expect(await frame.locator('#layer').isVisible()).toBe(true);
  });
};
