import { QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { fireEvent, waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { routes } from '@/app/routes.tsx';
import { ThemeProvider } from '@/app/theme.tsx';
import { type LargePicture, PictureLayer } from '@/features/coordinator/PagePicture.tsx';
import { keepOpen } from '@/storybook/rails.ts';
import { openVersions, queryClient, server, stream, sync } from '@/storybook/runtime.ts';
import { MODELS, PAGES_ID, pagesWorld } from '@/storybook/scenes/coordinator-acceptance-page.ts';
import '@/index.css';

// A picture large over the viewer (features/coordinator/PagePicture.tsx): a press on the shadow round it closes it and
// leaves the viewer open, and the buttons at its sides show the others. The mouse is the browser's own: what a drag ends
// on is for the browser to say, and a simulated click says nothing of it.

const LONG = { timeout: 5000 };
const body = within(document.body);
let mounted: { root: Root; host: HTMLElement } | undefined;

beforeEach(async () => {
  // Narrower than the picture, which is 1156 wide: it is made smaller to fit.
  await page.viewport(1100, 860);
  server.reset(pagesWorld('all'));
  keepOpen('components');
  openVersions();
  stream.start();
  const router = createMemoryRouter(routes, { initialEntries: [paths.coordinator(PAGES_ID)] });
  const host = document.createElement('div');
  host.style.height = '100vh';
  document.body.append(host);
  mounted = { root: createRoot(host), host };
  mounted.root.render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <RouterProvider router={router} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
});

afterEach(() => {
  mounted?.root.unmount();
  mounted?.host.remove();
  mounted = undefined;
  stream.stop();
  sync.dispose();
  queryClient.clear();
  keepOpen();
});

const viewer = () => document.querySelector<HTMLElement>('[role="dialog"]:has([data-acceptance-page])');
const layer = () => document.querySelector<HTMLElement>('.ap-large');
const area = () => layer()!.querySelector<HTMLElement>('.ap-large-area')!;
const image = () => area().querySelector<HTMLImageElement>('.ap-large-one:not([aria-hidden]) img')!;
const atOwnSize = () => image().getBoundingClientRect().width === image().naturalWidth;

/** Opens the viewer over the work page. */
async function openViewer() {
  const row = await waitFor(() => {
    const found = document.querySelector<HTMLElement>(`[data-artifact="${MODELS.split('-')[0]}"]`);
    expect(found).not.toBeNull();
    return found!;
  }, LONG);
  await userEvent.click(row);
}

/** Opens the picture of the viewer's first item large, and says where to press in it. */
async function openLarge() {
  const picture = await waitFor(() => {
    expect(viewer()?.querySelector('.ap-main')).toBeTruthy();
    expect(viewer()!.querySelector('.measuring')).toBeNull();
    const item = viewer()!.querySelector<HTMLElement>('[data-item="C1"]')!;
    return within(item).getByRole('button', { name: /^看大图.*，以前$/ });
  }, LONG);
  await userEvent.click(picture);
  await waitFor(() => expect(image().getBoundingClientRect().width).toBeGreaterThan(100), LONG);
  // The picture is wide and low: the shadow is over it and under it.
  const { top, height } = area().getBoundingClientRect();
  expect(image().getBoundingClientRect().top - top).toBeGreaterThan(80);
  return { x: 200, over: 30, middle: height / 2 };
}

const closed = async () => {
  await waitFor(() => expect(layer()).toBeNull(), LONG);
  expect(viewer()).toBeVisible();
};

test('点图片外的阴影：只关放大的图片，查看器还开着；再点开，按原来的大小看时也一样', async () => {
  await openViewer();
  const { x, over } = await openLarge();
  await userEvent.click(area(), { position: { x, y: over } });
  await closed();

  const { middle } = await openLarge();
  await userEvent.click(area(), { position: { x, y: middle } });
  await waitFor(() => expect(atOwnSize()).toBe(true));
  await userEvent.click(area(), { position: { x, y: over } });
  await closed();
});

test('点图片：换成原来的大小，再点缩回去；点标题和「现在」：都不关', async () => {
  await openViewer();
  const { x, middle } = await openLarge();
  expect(atOwnSize()).toBe(false);
  await userEvent.click(area(), { position: { x, y: middle } });
  await waitFor(() => expect(atOwnSize()).toBe(true));
  await userEvent.click(area(), { position: { x, y: middle } });
  await waitFor(() => expect(atOwnSize()).toBe(false));

  await userEvent.click(body.getByRole('heading', { name: /有就能点更新/ }));
  await userEvent.click(within(layer()!).getByRole('button', { name: '现在' }));
  await waitFor(() =>
    expect(within(layer()!).getByRole('button', { name: '现在' })).toHaveAttribute('aria-pressed', 'true'),
  );
  expect(layer()).toBeVisible();
});

test('拖动不算点：从图片上拖到阴影里松手、在阴影里拖一段，都不关，也不换大小', async () => {
  await openViewer();
  const { x, over, middle } = await openLarge();
  const drag = (from: { x: number; y: number }, to: { x: number; y: number }) =>
    userEvent.dragAndDrop(area(), area(), { sourcePosition: from, targetPosition: to });
  await drag({ x, y: middle }, { x, y: over });
  expect(layer()).toBeVisible();
  expect(atOwnSize()).toBe(false);
  await drag({ x, y: over }, { x: x + 300, y: over });
  expect(layer()).toBeVisible();
  await drag({ x, y: over }, { x, y: middle });
  expect(layer()).toBeVisible();
  expect(atOwnSize()).toBe(false);
});

/** Where the picture shown stands, to the pixel. */
const place = () => {
  const { left, top, width } = image().getBoundingClientRect();
  return [left, top, width].map(Math.round);
};
const step = (side: 'prev' | 'next') => layer()!.querySelector<HTMLElement>(`.ap-large-step.${side}`)!;
const seen = (side: 'prev' | 'next') => getComputedStyle(step(side)).pointerEvents === 'auto';
const pressed = () => layer()!.querySelector('.ap-switch [aria-pressed="true"]')!.textContent;
/** The width of the area, and half its height, where the buttons stand. */
const sides = () => {
  const { width, height } = area().getBoundingClientRect();
  return { right: width - 60, left: 60, middle: height / 2 };
};
/** With the mouse, wherever it stands: on the button when there is one. */
const pressAt = (x: number, y: number) => {
  const view = layer()!.querySelector<HTMLElement>('.ap-large-view')!;
  return userEvent.click(view, { position: { x, y } });
};

test('鼠标移到一侧才有那一侧的按钮，写着要去的那张；在同一处点两下，去了又回来，图不跳，不放大也不关', async () => {
  await openViewer();
  await openLarge();
  const { left, right, middle } = sides();
  await userEvent.hover(area(), { position: { x: 550, y: 30 } });
  await waitFor(() => expect([seen('prev'), seen('next')]).toEqual([false, false]));
  await userEvent.hover(area(), { position: { x: right, y: 30 } });
  await waitFor(() => expect([seen('prev'), seen('next')]).toEqual([false, true]));
  expect(step('next')).toHaveTextContent('现在');
  expect(step('next')).toHaveAccessibleName('下一张：现在');

  // Taken at half the scale, it is as wide as the other all the same.
  const before = place();
  await pressAt(right, middle);
  await waitFor(() => expect(pressed()).toBe('现在'));
  await waitFor(() => expect(image().alt).toMatch(/，现在$/));
  expect(place()).toEqual(before);
  expect(step('next')).toHaveTextContent('以前');
  await pressAt(right, middle);
  await waitFor(() => expect(pressed()).toBe('以前'));
  expect(place()).toEqual(before);
  await userEvent.hover(area(), { position: { x: left, y: 30 } });
  await waitFor(() => expect([seen('prev'), seen('next')]).toEqual([true, false]));
  await pressAt(left, middle);
  await waitFor(() => expect(pressed()).toBe('现在'));
  expect(layer()).toBeVisible();

  // Beside the button the shadow is still the shadow.
  await userEvent.click(area(), { position: { x: right, y: 30 } });
  await closed();
});

test('放大到原来的大小时换过去：还是原来的大小，停在同一处；← → 到头接着从头来', async () => {
  await openViewer();
  await openLarge();
  const { middle } = sides();
  await userEvent.click(area(), { position: { x: 800, y: middle } });
  await waitFor(() => expect(area()).toHaveClass('full'));
  await waitFor(() => expect(area().scrollLeft).toBeGreaterThan(0));
  const [at, stood] = [area().scrollLeft, place()];
  for (const name of ['现在', '以前']) {
    await userEvent.keyboard('{ArrowRight}');
    await waitFor(() => expect(pressed()).toBe(name));
    expect(area()).toHaveClass('full');
    expect([area().scrollLeft, place()]).toEqual([at, stood]);
  }
  await userEvent.keyboard('{ArrowLeft}');
  await waitFor(() => expect(pressed()).toBe('现在'));
});

test('这一项只有一张图：没有按钮，也没有切换', async () => {
  await openViewer();
  const item = await waitFor(() => {
    const found = viewer()?.querySelector<HTMLElement>('[data-item="C2"]');
    expect(found).toBeTruthy();
    return found!;
  }, LONG);
  await userEvent.click(within(item).getByRole('button', { name: /更新前先确认/ }));
  await userEvent.click(await within(item).findByRole('button', { name: /^看大图/ }, LONG));
  await waitFor(() => expect(image().getBoundingClientRect().width).toBeGreaterThan(100), LONG);
  expect(layer()!.querySelector('.ap-large-step, .ap-switch, .ap-large-count')).toBeNull();
});

/** The layer alone, over pictures of its own. */
function lay(pictures: readonly LargePicture[], first: number, onClose = () => undefined as void) {
  function Shown() {
    const [at, setAt] = useState(first);
    return <PictureLayer title="意见里的图" pictures={pictures} at={at} onAt={setAt} onClose={onClose} />;
  }
  mounted!.root.render(<Shown />);
}
const drawing = (name: string, width: number, height: number): LargePicture => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#89a"/></svg>`;
  return { name: null, title: name, source: { url: `data:image/svg+xml,${encodeURIComponent(svg)}`, mime: '', alt: name, own: true } };
};
const FOUR = [
  drawing('设置页.png', 400, 300),
  { name: null, title: '手机上.png', source: null },
  drawing('搜索结果.png', 1600, 500),
  drawing('点了结果以后跳到那一条.png', 700, 300),
];

test('没有「以前」「现在」的几张：标题是这张的名字，写着第几张；不在了的留着位置；不一样的图从整张看起', async () => {
  lay(FOUR, 0);
  await waitFor(() => expect(image().getBoundingClientRect().width).toBe(400), LONG);
  const says = () => [
    within(layer()!).getByRole('heading').textContent,
    layer()!.querySelector('.ap-large-count')!.textContent,
    step('prev').textContent,
    step('next').textContent,
  ];
  expect(says()).toEqual(['设置页.png', '1 / 4', '点了结果以后跳到那一条.png', '手机上.png']);
  await userEvent.keyboard('{ArrowRight}');
  expect(says()).toEqual(['手机上.png', '2 / 4', '设置页.png', '搜索结果.png']);
  expect(area()).toHaveTextContent('图不在了');
  await userEvent.keyboard('{ArrowRight}');
  await waitFor(() => expect(image().getBoundingClientRect().width).toBe(1068), LONG);
  await userEvent.click(image());
  await waitFor(() => expect(atOwnSize()).toBe(true));
  await userEvent.keyboard('{ArrowRight}');
  expect(area()).not.toHaveClass('full');
  expect(image().getBoundingClientRect().width).toBe(700);
  await userEvent.keyboard('{ArrowLeft}');
  expect(image().getBoundingClientRect().width).toBe(1068);
});

test('鼠标停在按钮上滚动，滚的是图', async () => {
  lay([drawing('长图.png', 500, 3000), drawing('另一张.png', 500, 400)], 0);
  await waitFor(() => expect(image().getBoundingClientRect().height).toBeGreaterThan(100), LONG);
  await userEvent.click(image());
  await waitFor(() => expect(area()).toHaveClass('full'));
  const { scrollTop } = area();
  fireEvent.wheel(step('next'), { deltaY: 120 });
  expect(area().scrollTop).toBe(scrollTop + 120);
});

test('手机上：没有按钮，左右滑换一张，不当成点图；放大到原来的大小时手指是移动图片，不换', async () => {
  await page.viewport(390, 844);
  lay([drawing('一.png', 1200, 800), drawing('二.png', 1200, 800), drawing('三.png', 1200, 800)], 0);
  await waitFor(() => expect(image().getBoundingClientRect().width).toBe(390), LONG);
  expect(layer()!.querySelector('.ap-large-step')).toBeNull();
  const title = () => within(layer()!).getByRole('heading').textContent;
  const slide = (from: [number, number], to: [number, number]) => {
    const at = ([clientX, clientY]: [number, number]) => ({ clientX, clientY, pointerType: 'touch', isPrimary: true, pointerId: 7 });
    fireEvent.pointerDown(image(), at(from));
    fireEvent.pointerUp(image(), at(to));
    fireEvent.click(image(), at(to));
  };
  slide([300, 400], [200, 410]);
  await waitFor(() => expect(title()).toBe('二.png'));
  expect(area()).not.toHaveClass('full');
  slide([100, 400], [220, 380]);
  await waitFor(() => expect(title()).toBe('一.png'));
  slide([200, 400], [202, 401]);
  await waitFor(() => expect(area()).toHaveClass('full'));
  const drag = { pointerType: 'touch', isPrimary: true, pointerId: 8 };
  fireEvent.pointerDown(image(), { clientX: 300, clientY: 400, ...drag });
  fireEvent.pointerUp(image(), { clientX: 200, clientY: 400, ...drag });
  expect(title()).toBe('一.png');
});
