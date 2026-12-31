import { composeStory } from '@storybook/react-vite';
import { waitFor, within } from 'storybook/test';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { paths } from '@/app/paths.ts';
import { parseRails, RAILS_KEY } from '@/lib/work-rails.ts';
import meta from '@/pages/CoordinatorPages.stories.tsx';
import { keepOpen } from '@/storybook/rails.ts';
import { storyRouter } from '@/storybook/route.ts';
import { coordinatorWorld, LONG_ID, longCoordinator } from '@/storybook/scenes/coordinators.ts';
import { appStart } from '@/storybook/coordinator/home-demo.ts';

// The two columns beside the Thread on a desktop (kb/plans/2026-12-30-desktop-frame/index.md 验收标准 3–7, 9): the lines
// between the three, the buttons that open and close them, pulling them, and the room left for the window's own buttons
// where its title bar is put away.

const LONG = { timeout: 4000 };
const world = () => coordinatorWorld({ coordinators: [longCoordinator(), ...appStart().coordinators] });
const Work = composeStory({ parameters: { url: paths.coordinator(LONG_ID), world: world() } }, meta);

const frames = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
const body = () => within(document.body);
const element = (selector: string) => document.querySelector<HTMLElement>(selector)!;
const box = (selector: string) => element(selector).getBoundingClientRect();
const thread = () => element('main[aria-label="Thread"] .scroll');
const widths = () => [box('.crd .col.left').width, box('.crd .col.center').width, box('.crd .col.right').width];
const kept = () => parseRails(localStorage.getItem(RAILS_KEY)).widths;
const grip = (name: '左栏的宽度' | 'Workers 栏的宽度') => body().getByRole('separator', { name });
const toggle = (words: string) => body().findByRole('button', { name: words }, LONG);

beforeEach(async () => {
  await page.viewport(1620, 900);
});
afterEach(() => {
  keepOpen();
  document.documentElement.removeAttribute('style');
});

async function open(...sides: Parameters<typeof keepOpen>) {
  await Work.run();
  keepOpen(...sides);
  await storyRouter.current!.navigate(paths.coordinator('c-search'));
  await storyRouter.current!.navigate(paths.coordinator(LONG_ID));
  await body().findByRole('main', { name: 'Thread' }, LONG);
  await waitFor(() => expect(thread().scrollHeight).toBeGreaterThan(thread().clientHeight), LONG);
  await frames();
}

function pull(name: Parameters<typeof grip>[0], by: number, { cancel = false, steps = 4 } = {}) {
  const target = grip(name);
  const at = target.getBoundingClientRect();
  const from = at.left + at.width / 2;
  const send = (type: string, x: number) =>
    target.dispatchEvent(
      new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', button: 0, clientX: x, clientY: 400 }),
    );
  send('pointerdown', from);
  for (let step = 1; step <= steps; step++) send('pointermove', from + (by * step) / steps);
  return () => send(cancel ? 'pointercancel' : 'pointerup', from + by);
}

/** The Thread's first line in view and where it is. */
function place() {
  const top = thread().getBoundingClientRect().top;
  const first = [...thread().querySelectorAll<HTMLElement>('[data-anchor]')].find(
    (each) => each.getBoundingClientRect().bottom > top,
  )!;
  return { key: first.dataset.anchor!, top: first.getBoundingClientRect().top - top };
}
const topOf = (key: string) =>
  element(`[data-anchor="${key}"]`).getBoundingClientRect().top - thread().getBoundingClientRect().top;

test('点开关两栏的按钮，按钮不动；标题栏收掉后也不动，并让开窗口自己的按钮', async () => {
  await open();
  for (const bare of [false, true]) {
    if (bare)
      for (const [name, value] of [['--win-l', '86px'], ['--win-r', '112px'], ['--win-h', '38px']] as const)
        document.documentElement.style.setProperty(name, value);
    const seen: Record<string, number[][]> = { 左栏: [], ' Workers': [] };
    for (let round = 0; round < 2; round++)
      for (const side of Object.keys(seen))
        for (const act of ['展开', '收起']) {
          const button = await toggle(`${act}${side}`);
          await frames();
          const { left, top, width, height } = button.getBoundingClientRect();
          seen[side]!.push([left, top, width, height]);
          expect(button.contains(document.elementFromPoint(left + width / 2, top + height / 2))).toBe(true);
          await userEvent.click(button);
        }
    const top = bare ? 6 : 8;
    const end = bare ? 118 : 12;
    expect(new Set(seen['左栏']!.map(String))).toEqual(new Set([String([276 + 12, top, 28, 28])]));
    expect(new Set(seen[' Workers']!.map(String))).toEqual(new Set([String([1620 - end - 28, top, 28, 28])]));
  }
});

test('四种开合下三个头部一样高，提醒的灰底和两边的竖线相接', async () => {
  await open();
  for (const sides of [[], ['components'], ['workers'], ['components', 'workers']] as const) {
    for (const [name, words] of [['components', '左栏'], ['workers', ' Workers']] as const) {
      const shown = element('.crd[data-rails]').dataset.rails!.split(' ').includes(name);
      if (shown !== (sides as readonly string[]).includes(name))
        await userEvent.click(await toggle(`${shown ? '收起' : '展开'}${words}`));
    }
    await frames();
    const [left, center, right] = widths();
    expect([left, right]).toEqual([
      (sides as readonly string[]).includes('components') ? 280 : 52,
      (sides as readonly string[]).includes('workers') ? 440 : 52,
    ]);
    expect(left! + center! + right!).toBe(1620 - 276);
    for (const side of ['left', 'center', 'right']) expect(box(`.crd .col.${side} > .head`).height).toBe(44);
    // Within the lines on both sides, which are a pixel each.
    expect(box('.crd .col.center > .head').width).toBe(center! - 2);
  }
});

test('拖栏边：线跟着鼠标，停在最窄、最宽和对话剩 500 的地方；松手才记下，双击回到默认，刷新和换 Coordinator 后还在', async () => {
  await open('components', 'workers');
  thread().scrollTop = thread().scrollHeight / 2;
  await frames();
  await frames();
  const before = place();
  const reading = thread();

  let drop = pull('左栏的宽度', 60);
  await frames();
  expect(widths()[0]).toBe(340);
  expect(box('.rail-grip.of-components').left + 4).toBe(276 + 340);
  expect(kept().components).toBe(280);
  drop();
  await waitFor(() => expect(kept().components).toBe(340));

  drop = pull('Workers 栏的宽度', -40);
  await frames();
  expect(widths()[2]).toBe(480);
  expect(box('.rail-grip.of-workers').right - 4).toBe(1620 - 480);
  drop();
  await waitFor(() => expect(kept()).toEqual({ components: 340, workers: 480 }));
  // 1344 - 340 - 500 is as wide as it goes.
  pull('Workers 栏的宽度', -400)();
  await waitFor(() => expect(widths()).toEqual([340, 500, 504]));
  pull('左栏的宽度', -400)();
  await waitFor(() => expect(widths()[0]).toBe(220));
  pull('Workers 栏的宽度', 400)();
  await waitFor(() => expect(widths()[2]).toBe(320));
  // Nothing is kept of a pull that was broken off, or of a press.
  pull('左栏的宽度', 90, { cancel: true })();
  pull('左栏的宽度', 0)();
  await frames();
  expect(widths()[0]).toBe(220);
  expect(kept()).toEqual({ components: 220, workers: 320 });

  // The Thread is the same one, where it was read.
  expect(thread()).toBe(reading);
  await frames();
  expect(Math.abs(topOf(before.key) - before.top)).toBeLessThanOrEqual(1);

  await userEvent.dblClick(grip('左栏的宽度'));
  await waitFor(() => expect(widths()[0]).toBe(280));
  grip('Workers 栏的宽度').focus();
  await userEvent.keyboard('{ArrowLeft}{ArrowLeft}');
  await waitFor(() => expect(widths()[2]).toBe(336));
  await userEvent.keyboard('{ArrowRight}');
  await waitFor(() => expect(kept()).toEqual({ components: 280, workers: 328 }));

  await storyRouter.current!.navigate(paths.coordinator('c-search'));
  await body().findByRole('button', { name: /Issue 全文搜索/, expanded: false }, LONG);
  await waitFor(() => expect(widths()[2]).toBe(328));
});

test('窗口变窄：两栏先一起变窄，还不够才收起先打开的那一栏；拉回去恢复原来的宽度，挤窄时拖一栏松手不跳', async () => {
  await open('components', 'workers');
  const at = async (width: number) => {
    await page.viewport(width, 900);
    await frames();
    return [element('.crd[data-rails]').dataset.rails, ...widths()];
  };
  expect(await at(1496)).toEqual(['components workers', 280, 500, 440]);
  expect(await at(1406)).toEqual(['components workers', 250, 500, 380]);
  expect(await at(1316)).toEqual(['components workers', 220, 500, 320]);
  expect(await at(1315)).toEqual(['workers', 52, 547, 440]);
  expect(await at(1406)).toEqual(['components workers', 250, 500, 380]);

  const drop = pull('左栏的宽度', -20);
  await frames();
  expect(widths()).toEqual([230, 520, 380]);
  drop();
  await waitFor(() => expect(kept().components).toBe(230));
  await frames();
  expect(widths()).toEqual([230, 520, 380]);
  // There is no more room than this, so back to the usual is as far as it goes.
  await userEvent.dblClick(grip('左栏的宽度'));
  await waitFor(() => expect(kept().components).toBe(280));
  await frames();
  expect(widths()[1]).toBe(500);
  expect((await at(1620))[1]).toBe(280);
});
