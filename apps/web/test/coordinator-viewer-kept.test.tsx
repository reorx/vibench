import { QueryClientProvider } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { routes } from '@/app/routes.tsx';
import { ThemeProvider } from '@/app/theme.tsx';
import { FileDialog } from '@/features/files/FileViewer.tsx';
import type { FileRef } from '@/lib/api/types.ts';
import type { DraftMark } from '@/lib/coordinator-annotations.ts';
import { PreviewLoader } from '@/lib/tunnel/preview.ts';
import { keepOpen } from '@/storybook/rails.ts';
import { annotationDrafts, artifacts, openVersions, queryClient, server, stream, sync } from '@/storybook/runtime.ts';
import {
  eightWorld,
  ITEMS,
  MARKS_ID,
  MORE_PAGES,
  PAGE,
  PICTURE,
  PLAN,
  saying,
  TEXT,
} from '@/storybook/scenes/coordinator-marks.ts';
import '@/index.css';

// The files looked at stay as they were left until the viewer closes (kb/plans/2026-12-30-artifact-switch/index.md):
// whether a page was loaded anew is told by its frame, the same element that loads no second time, and on the hosted
// page by what is read. That what is in a frame stays where it was is the browser's: the plan,「方案」.

const LONG = { timeout: 6000 };
const body = within(document.body);
let mounted: { root: Root; host: HTMLElement } | undefined;
let loaded: EventTarget[] = [];
let listening = new AbortController();

beforeEach(() => {
  listening = new AbortController();
  loaded = [];
  document.addEventListener('load', ({ target }) => loaded.push(target!), { capture: true, signal: listening.signal });
});
afterEach(() => {
  listening.abort();
  mounted?.root.unmount();
  mounted?.host.remove();
  mounted = undefined;
  stream.stop();
  sync.dispose();
  queryClient.clear();
  annotationDrafts.clear();
  artifacts.access = { kind: 'url' };
  keepOpen();
});

const DESKTOP = [1400, 860] as const;
const PHONE = [390, 800] as const;

function mount(drawn: ReactNode) {
  const host = document.createElement('div');
  host.style.height = '100vh';
  document.body.append(host);
  mounted = { root: createRoot(host), host };
  mounted.root.render(<QueryClientProvider client={queryClient}>{drawn}</QueryClientProvider>);
}

async function start([width, height]: readonly [number, number] = DESKTOP) {
  await page.viewport(width, height);
  server.reset(eightWorld());
  keepOpen('components');
  openVersions();
  stream.start();
  const router = createMemoryRouter(routes, { initialEntries: [paths.coordinator(MARKS_ID)] });
  mount(
    <ThemeProvider>
      <RouterProvider router={router} />
    </ThemeProvider>,
  );
}

const viewer = () => document.querySelector<HTMLElement>('.rv-viewer');
const seen = (element: Element) => (element as HTMLElement).checkVisibility();
/** What of the file shown now is this. */
const all = <T extends Element = HTMLElement>(selector: string) =>
  [...document.querySelectorAll<T>(`.rv-body > .file ${selector}`)].filter(seen);
const there = <T extends Element = HTMLElement>(selector: string) =>
  waitFor(() => {
    const [found] = all<T>(selector);
    expect(found, selector).toBeDefined();
    return found!;
  }, LONG);
const frame = () => there<HTMLIFrameElement>('iframe');
const loads = (of: Element) => loaded.filter((target) => target === of).length;
const picturesRead = () =>
  waitFor(() => {
    const pictures = all<HTMLImageElement>('img');
    expect(pictures.length).toBeGreaterThan(0);
    expect(pictures.every(({ complete, naturalWidth }) => complete && naturalWidth > 0)).toBe(true);
    return pictures;
  }, LONG);

async function review() {
  await userEvent.click(await body.findByRole('button', { name: '去审阅' }, LONG));
  await waitFor(() => expect(viewer()?.querySelector('.rv-tab')).not.toBeNull(), LONG);
}
const shown = (id: string) => !!viewer()?.querySelector('[data-viewer-head]')?.textContent!.includes(id);
async function to(id: string) {
  const tab = await waitFor(() => {
    const found = [...document.querySelectorAll<HTMLElement>('.rv-tab')].find((each) => each.textContent!.includes(id));
    expect(found).toBeDefined();
    return found!;
  }, LONG);
  await userEvent.click(tab);
  await waitFor(() => expect(shown(id)).toBe(true), LONG);
}
async function read(id: string) {
  await to(id);
  if (id === PAGE || MORE_PAGES.includes(id)) {
    const held = await frame();
    await waitFor(() => expect(loads(held)).toBeGreaterThan(0), LONG);
    return held;
  }
  if (id === TEXT) await there('.an-doc h1');
  await picturesRead();
  return (await there('img')) as HTMLElement;
}
const openSpec = async () => {
  await userEvent.click(await there('.ap-foot .whole'));
  await there('.an-doc h1');
};

const onItem = (id: string, words: string): DraftMark => ({
  ...{ id, strokes: [], shot: null, text: words },
  spot: { picture: { item: 'C1', side: 'now' }, rect: { x: 0.1, y: 0.4, w: 0.4, h: 0.1 } },
});

for (const [size, screen] of [
  ['电脑上', DESKTOP],
  ['手机上', PHONE],
] as const)
  test(`${size}方案和原型来回切十次：都没有重新加载，切过来的第一眼就是完整的，方案停在滚到的地方、展开着点开的项`, async () => {
    await start(screen);
    await review();
    const held = await read(PAGE);
    await read(PLAN);
    const pictures = await picturesRead();
    const plan = await there('.ap');
    const folded = () =>
      plan.querySelector<HTMLElement>('[data-item="C3"] button.head')!;
    await userEvent.click(folded());
    plan.scrollTop = 240;
    const left = plan.scrollTop;
    expect(left).toBeGreaterThan(0);
    const before = loads(held);
    for (let time = 0; time < 5; time += 1) {
      await to(PAGE);
      expect(all('iframe')).toEqual([held]);
      expect(all('[aria-label="读取中"], .ap')).toEqual([]);
      await to(PLAN);
      expect(all('.ap')).toEqual([plan]);
      expect(all('img')).toEqual(pictures);
      expect(all('[aria-label="读取中"], [aria-label="图片读取中"], .measuring, iframe')).toEqual([]);
      expect(plan.scrollTop).toBe(left);
      expect(folded()).toHaveAttribute('aria-expanded', 'true');
    }
    expect(loads(held)).toBe(before);
  });

test('方案页打开 spec，返回，再进去：两边都停在原处，不再读一遍', async () => {
  await start();
  await review();
  await read(PLAN);
  await openSpec();
  const text = await there('.md');
  text.scrollTop = 500;
  await userEvent.click(body.getByRole('button', { name: '返回方案' }));
  await there('.ap');
  expect(all('.md')).toEqual([]);
  server.fileReads.length = 0;
  await openSpec();
  expect(all('.md')).toEqual([text]);
  expect(text.scrollTop).toBe(500);
  expect(server.fileReads).toEqual([]);
});

test('焦点在文件里时按方向键换文件，还能接着按', async () => {
  await start();
  await review();
  await read(TEXT);
  await userEvent.click(await there('.an-doc h1'));
  expect(document.activeElement?.closest('.md')).not.toBeNull();
  await userEvent.keyboard('{ArrowRight}');
  await waitFor(() => expect(shown(PICTURE)).toBe(true), LONG);
  // The browser takes the focus off what is no longer drawn only with the next frame.
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  await userEvent.keyboard('{ArrowRight}');
  await waitFor(() => expect(shown(ITEMS)).toBe(true), LONG);
});

test('结果页和方案页都有 C1，各标一处：编号只在各自的图上；从列表点另一个文件上的标注，会过去亮一下，方案页不跟着动', async () => {
  await start();
  await review();
  annotationDrafts.addMark(MARKS_ID, ITEMS, onItem('m-items', '再短一点'));
  annotationDrafts.addMark(MARKS_ID, PLAN, {
    ...onItem('m-plan', '字再大一点'),
    spot: { ...onItem('', '').spot, picture: { item: 'C1', side: 'after' as never } },
  });
  annotationDrafts.addMark(MARKS_ID, PLAN, {
    ...onItem('m-spec', '这里也是'),
    spot: { file: 'plan/now.webp', rect: { x: 0.1, y: 0.4, w: 0.4, h: 0.1 } },
  });
  // The tabs say it now, and are called otherwise.
  await waitFor(() => expect(viewer()!.querySelectorAll('.rv-tab .mark > *')).toHaveLength(2), LONG);
  const pins = () => all('.mk-pin').map((pin) => pin.getAttribute('aria-label'));
  await read(ITEMS);
  await waitFor(() => expect(pins()).toEqual(['第 1 条标注：再短一点']), LONG);
  await read(PLAN);
  await waitFor(() => expect(pins()).toEqual(['第 1 条标注：字再大一点']), LONG);
  await to(ITEMS);
  await waitFor(() => expect(pins()).toEqual(['第 1 条标注：再短一点']), LONG);
  await to(PLAN);
  await openSpec();
  await picturesRead();
  await userEvent.click(body.getByRole('button', { name: '返回方案' }));
  const plan = await there('.ap');
  plan.scrollTop = 0;

  const list = document.querySelector<HTMLElement>('[aria-label="没发的标注"]')!;
  await userEvent.click(
    within(list.querySelector<HTMLElement>('[data-annotation="m-spec"]')!).getAllByRole('button')[0]!,
  );
  await waitFor(() => expect(all('.mk-spot.lit')).toHaveLength(1), LONG);
  await userEvent.click(body.getByRole('button', { name: '返回方案' }));
  await there('.ap');
  expect(plan.scrollTop).toBe(0);
  expect(all('.mk-spot.lit')).toEqual([]);
});

test('藏着的原型报错、按 Esc：正在看的文件上什么都没有，查看器不关；原型自己的报错切回来还在，关掉过的不再出来', async () => {
  await start();
  await review();
  const held = (await read(PAGE)) as HTMLIFrameElement;
  const other = (await read(MORE_PAGES[0]!)) as HTMLIFrameElement;
  const note = () => all('.pg-err').map((each) => each.textContent!);
  saying(other, { type: 'failed', text: 'ReferenceError: b' });
  await waitFor(() => expect(note()).toHaveLength(1), LONG);
  expect(note()[0]).toContain('ReferenceError: b');

  await to(PAGE);
  expect(note()).toEqual([]);
  saying(other, { type: 'failed', text: 'ReferenceError: c' });
  saying(other, { type: 'escaped' });
  // Said after them: once this is heard, they were.
  saying(held, { type: 'failed', text: 'ReferenceError: a' });
  await waitFor(() => expect(note()).toHaveLength(1), LONG);
  expect(note()[0]).toContain('ReferenceError: a');
  expect(note()[0]).not.toMatch(/ReferenceError: [bc]/);
  expect(viewer()).toBeVisible();
  await userEvent.click(body.getByRole('button', { name: '关闭提示' }));

  await to(MORE_PAGES[0]!);
  await waitFor(() => expect(note()[0]).toContain('ReferenceError: b'), LONG);
  await to(PAGE);
  expect(note()).toEqual([]);
  // It still answers the marking script's side.
  const marking = body.getByRole('button', { name: '标注' });
  await waitFor(() => expect(marking).toBeEnabled(), LONG);
});

test('切走以后拉窄再拉宽：回来时批注的黄底还在那句话上，标注的编号还在图上那一处', async () => {
  await start();
  await review();
  const quote = '逾期的不能关，页面上写明原因。';
  await read(TEXT);
  const words = (await there('.an-doc')).textContent!;
  const from = words.indexOf(quote);
  annotationDrafts.add(MARKS_ID, TEXT, { id: 'n-1', quote, start: from, end: from + quote.length, text: '写在哪里' });
  annotationDrafts.addMark(MARKS_ID, TEXT, {
    ...onItem('m-text', '这里也是'),
    spot: { file: 'now.webp', rect: { x: 0.5, y: 0.5, w: 0.2, h: 0.2 } },
  });
  const placed = () => {
    const [ground] = all('.r6o-annotation');
    expect(ground).toBeDefined();
    const paragraph = all('.an-doc p')
      .find((each) => each.textContent!.includes(quote))!
      .getBoundingClientRect();
    const box = ground!.getBoundingClientRect();
    expect(box.width).toBeGreaterThan(50);
    expect(box.top).toBeGreaterThan(paragraph.top - 6);
    expect(box.bottom).toBeLessThan(paragraph.bottom + 6);
    const picture = all('img')[0]!.getBoundingClientRect();
    const spot = all('.mk-spot')[0]!.getBoundingClientRect();
    expect(spot.left).toBeCloseTo(picture.left + picture.width / 2, -1);
    expect(spot.width).toBeCloseTo(picture.width / 5, -1);
  };
  await waitFor(placed, LONG);
  await to(PAGE);
  await page.viewport(900, 700);
  await new Promise((resolve) => setTimeout(resolve, 60));
  await page.viewport(1100, 860);
  await to(TEXT);
  await waitFor(placed, LONG);
});

test('电脑上看过 7 份：最早没再看的那份重新加载，后面 6 份都不是；手机上留 3 份', async () => {
  await start();
  await review();
  const seven = [PAGE, TEXT, PICTURE, ITEMS, PLAN, MORE_PAGES[0]!, MORE_PAGES[1]!];
  const held: Element[] = [];
  for (const id of seven) held.push(await read(id));
  for (const [at, id] of seven.entries()) {
    if (at === 0) continue;
    await to(id);
    expect(all(at === 0 || at > 4 ? 'iframe' : 'img')[0], id).toBe(held[at]);
  }
  expect(held[0]!.isConnected).toBe(false);
  expect(await read(PAGE)).not.toBe(held[0]);

  await page.viewport(...PHONE);
  for (const id of [TEXT, PICTURE, ITEMS]) await read(id);
  expect(document.querySelectorAll('.kept-file')).toHaveLength(3);
});

// ---- the hosted page ----

/** Answers as the sandbox's shell does (sandbox/frame.ts), and as the marking script in the page would. */
const SHELL = `<!doctype html><script>
const say = (said) => parent.postMessage({ v: 1, ...said }, '*');
addEventListener('message', ({ data }) => {
  if (data.type === 'render') { document.body.textContent = innerWidth > 0 ? 'drawn in sight' : 'drawn out of sight'; say({ type: 'rendered' }); say({ type: 'mark', vibenchMark: { type: 'ready', started: true } }); }
  if (data.type === 'marks' && data.vibenchMarks.type === 'aim') say({ type: 'mark', vibenchMark: { type: 'ready' } });
});
onload = () => say({ type: 'ready' });
</script><body></body>`;

function throughTunnel() {
  const reads: string[] = [];
  const blobs = new Set<string>();
  let hold: Promise<void> | undefined;
  const shell = URL.createObjectURL(new Blob([SHELL], { type: 'text/html' }));
  listening.signal.addEventListener('abort', () => URL.revokeObjectURL(shell));
  artifacts.access = {
    kind: 'tunnel',
    previews: new PreviewLoader({
      fetch: async (address, init) => {
        reads.push(String(address));
        await hold;
        return fetch(address, init);
      },
      createObjectURL: (blob) => {
        const made = URL.createObjectURL(blob);
        blobs.add(made);
        return made;
      },
      revokeObjectURL: (address) => {
        blobs.delete(address);
        URL.revokeObjectURL(address);
      },
      rasterize: () => Promise.reject(new Error('no SVG here')),
    }),
    downloads: {
      start: () => {
        throw new Error('nothing is downloaded here');
      },
      abortAll: () => {},
    },
    sandbox: { origin: location.origin, frame: shell, timeout: 1200 },
  };
  return { reads, blobs, wait: (until: Promise<void> | undefined) => (hold = until) };
}

const rendered = () => there('[data-page-sandbox="rendered"] iframe');

test('经中转：来回切十次一个文件都不再读，沙箱没有重开，标注照常能用；关掉查看器，内存里的图全放掉', async () => {
  const { reads, blobs } = throughTunnel();
  await start();
  await review();
  await to(PAGE);
  const held = await rendered();
  await to(PLAN);
  const pictures = await picturesRead();
  const before = reads.length;
  const times = loads(held);
  // The prototype and the picture in sight.
  expect(before).toBeGreaterThan(1);
  for (let time = 0; time < 5; time += 1) {
    await to(PAGE);
    expect(all('iframe')).toEqual([held]);
    await to(PLAN);
    expect(all('img')).toEqual(pictures);
  }
  await to(PAGE);
  // Past the time the shell has to answer: a sandbox opened anew would say by now that it cannot.
  await new Promise((resolve) => setTimeout(resolve, 1400));
  expect(all('iframe')).toEqual([held]);
  expect(loads(held)).toBe(times);
  expect(reads).toHaveLength(before);
  await waitFor(() => expect(body.getByRole('button', { name: '标注' })).toBeEnabled(), LONG);

  expect(blobs.size).toBeGreaterThan(0);
  await userEvent.click(within(viewer()!).getByRole('button', { name: '关闭' }));
  await waitFor(() => expect(viewer()).toBeNull(), LONG);
  await waitFor(() => expect(blobs.size).toBe(0), LONG);
});

test('原型还没读完就切走：等切回来才运行，不会在看不见的地方按 0 宽排版', async () => {
  const { wait } = throughTunnel();
  await start();
  let go!: () => void;
  wait(new Promise<void>((resolve) => (go = resolve)));
  await review();
  await to(PAGE);
  const held = await there<HTMLIFrameElement>('iframe');
  await to(TEXT);
  go();
  await picturesRead();
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(held.contentDocument!.body.textContent).toBe('');
  await to(PAGE);
  await rendered();
  expect(held.contentDocument!.body.textContent).toBe('drawn in sight');
});

// ---- an Issue's files ----

test('Issue 里看文件不变：换到别的文件再回来，重新加载', async () => {
  await page.viewport(...DESKTOP);
  const world = eightWorld();
  const html = (n: number) => URL.createObjectURL(new Blob([`<h1>${n}</h1>`], { type: 'text/html' }));
  server.reset(world);
  openVersions();
  const urls: Record<string, string> = { 'f-1': html(1), 'f-2': html(2) };
  const { fileUrl, pageUrl } = server.api;
  server.api.fileUrl = server.api.pageUrl = (_, id) => urls[id]!;
  listening.signal.addEventListener('abort', () => Object.assign(server.api, { fileUrl, pageUrl }));
  const files = [1, 2].map(
    (n) =>
      ({
        id: `f-${n}`,
        name: `${n}.html`,
        mime: 'text/html',
        size: 20,
        stored: true,
        path: null,
      }) as unknown as FileRef,
  );
  let show!: (index: number) => void;
  const Opened = () => {
    const [index, setIndex] = useState(0);
    show = setIndex;
    return <FileDialog issueId="iss" files={files} index={index} onIndex={setIndex} onClose={() => {}} />;
  };
  mount(<Opened />);
  const only = () =>
    waitFor(() => {
      const frames = document.querySelectorAll('[role="dialog"] iframe');
      expect(frames).toHaveLength(1);
      return frames[0]!;
    }, LONG);
  const first = await only();
  show(1);
  await waitFor(async () => expect(await only()).toHaveAttribute('title', '2.html 的页面'), LONG);
  show(0);
  await waitFor(async () => expect(await only()).toHaveAttribute('title', '1.html 的页面'), LONG);
  expect(first.isConnected).toBe(false);
});
