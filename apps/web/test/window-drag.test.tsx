import { QueryClientProvider } from '@tanstack/react-query';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { afterEach, expect, test } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { routes } from '@/app/routes.tsx';
import { ThemeProvider } from '@/app/theme.tsx';
import { SIDEBAR_KEY } from '@/lib/sidebar-list.ts';
import { appStart } from '@/storybook/coordinator/home-demo.ts';
import { keepOpen } from '@/storybook/rails.ts';
import { annotationDrafts, openVersions, queryClient, server, stream, sync } from '@/storybook/runtime.ts';
import { MODELS, PAGES_ID, pagesWorld } from '@/storybook/scenes/coordinator-acceptance-page.ts';
import { PLANS_ID, plansWorld, SEARCH } from '@/storybook/scenes/coordinator-plan-page.ts';
import { coordinatorWorld } from '@/storybook/scenes/coordinators.ts';
import '@/index.css';

// What moves the window once its title bar is put away (src/app/window-frame.css): the blank of the heads, and nothing
// that is pressed or scrolls (kb/plans/2026-12-30-app-window-drag/index.md). Chromium has no such window here, and a
// click of the test's goes to the page without asking the window, so that it would pass whatever the styles say: the
// styles are turned on by hand, and what the window takes is reckoned as Chrome does it.

const LONG = { timeout: 5000 };
const body = within(document.body);
const BARE = '(display-mode: window-controls-overlay)';
const ROOM = { l: '86px', r: '78px', h: '38px' };
let mounted: { root: Root; host: HTMLElement } | undefined;
let router: ReturnType<typeof createMemoryRouter>;
let restore = () => {};

afterEach(() => {
  restore();
  mounted?.root.unmount();
  mounted?.host.remove();
  mounted = undefined;
  router.dispose();
  stream.stop();
  sync.dispose();
  queryClient.clear();
  annotationDrafts.clear();
  keepOpen();
  localStorage.removeItem(SIDEBAR_KEY);
});

function mediaRules(rules: CSSRuleList): CSSMediaRule[] {
  return [...rules].flatMap((rule) => [
    ...(rule instanceof CSSMediaRule ? [rule] : []),
    ...('cssRules' in rule ? mediaRules(rule.cssRules as CSSRuleList) : []),
  ]);
}

/** As in a window whose title bar is put away. */
function putTitleBarAway() {
  const rules = [...document.styleSheets]
    .flatMap((sheet) => mediaRules(sheet.cssRules))
    .filter(({ media }) => media.mediaText.includes(BARE));
  expect(rules.length).toBeGreaterThan(0);
  const before = rules.map(({ media }) => media.mediaText);
  for (const { media } of rules) media.mediaText = media.mediaText.replace(BARE, '(min-width: 1px)');
  const names = (['win', 'all'] as const).flatMap((of) =>
    Object.entries(ROOM).map(([side, room]) => [`--${of}-${side}`, room] as const),
  );
  for (const [name, room] of names) document.documentElement.style.setProperty(name, room);
  restore = () => {
    rules.forEach(({ media }, at) => (media.mediaText = before[at]!));
    for (const [name] of names) document.documentElement.style.removeProperty(name);
    restore = () => {};
  };
}

async function open(world: ReturnType<typeof plansWorld>, address: string) {
  await page.viewport(1620, 760);
  server.reset(coordinatorWorld({ ...world, coordinators: [...appStart().coordinators, ...world.coordinators!] }));
  keepOpen('components', 'workers');
  openVersions();
  stream.start();
  router = createMemoryRouter(routes, { initialEntries: [address] });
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
  putTitleBarAway();
}

const there = (selector: string) =>
  waitFor(() => {
    const found = document.querySelector<HTMLElement>(selector);
    expect(found, selector).not.toBeNull();
    return found!;
  }, LONG);

/** What has a say in where the window is moved from, in the order of the document. */
const regions = () =>
  [...document.querySelectorAll<HTMLElement>('*')].flatMap((node) => {
    const style = getComputedStyle(node);
    const says = style.getPropertyValue('app-region') || style.getPropertyValue('-webkit-app-region');
    if (says !== 'drag' && says !== 'no-drag') return [];
    if (style.visibility !== 'visible' || style.display === 'none' || style.display === 'inline') return [];
    return [{ node, drag: says === 'drag' }];
  });

/**
 * Whether the window takes what is done at a point. As in Chrome 159 (`LocalFrameView::CollectDraggableRegions`,
 * `gfx::DraggableRegionsToSkRegion`): each adds or takes away its whole box, the later one over the earlier, wherever it
 * is scrolled to and whatever lies on it.
 */
function windowTakes(of: ReturnType<typeof regions>) {
  const boxes = of.map(({ node, drag }) => ({ drag, box: node.getBoundingClientRect() }));
  return (x: number, y: number) =>
    boxes.findLast(({ box }) => x >= box.left && x < box.right && y >= box.top && y < box.bottom)?.drag ?? false;
}

const named = (node: Element) =>
  `${node.localName}.${node.getAttribute('class')?.split(' ')[0] ?? ''}「${(node.getAttribute('aria-label') ?? node.textContent!).trim().slice(0, 20)}」`;

/** What is seen and pressed, but goes to the window. */
function outOfReach(takes: ReturnType<typeof windowTakes>) {
  return [...document.querySelectorAll('button, a[href], input, textarea, select, label')].flatMap((node) => {
    const { left, top, width, height } = node.getBoundingClientRect();
    const held = [0.1, 0.5, 0.9]
      .map((part) => [left + width * part, top + height / 2] as const)
      .some(([x, y]) => node.contains(document.elementFromPoint(x, y)) && takes(x, y));
    return held ? [named(node)] : [];
  });
}

/** How many points of the blank of a head there are, and how many of them do not move the window. */
function blankOf(head: Element, takes: ReturnType<typeof windowTakes>, but: string) {
  const { left, top, right, bottom } = head.getBoundingClientRect();
  let all = 0;
  let still = 0;
  for (let x = left + 4; x < right; x += 8)
    for (let y = top + 4; y < bottom; y += 8) {
      const seen = document.elementFromPoint(x, y);
      if (!seen || !head.contains(seen) || seen.closest(but)) continue;
      all++;
      if (!takes(x, y)) still++;
    }
  return { all, still };
}

/** What moves the window and scrolls: it would go on doing so out of sight, over what is there. */
const scrolling = () =>
  regions()
    .filter(({ drag }) => drag)
    .filter(({ node }) => {
      for (let over = node.parentElement; over; over = over.parentElement)
        if (/auto|scroll/.test(getComputedStyle(over).overflowY) && over.scrollHeight > over.clientHeight + 1)
          return true;
      return false;
    })
    .map(({ node }) => named(node));

/** From the top of the file to its end. */
function sweep() {
  const scroller = document.querySelector<HTMLElement>('.ap')!;
  const head = document.querySelector('.vw-head')!;
  const end = scroller.scrollHeight - scroller.clientHeight;
  expect(end).toBeGreaterThan(200);
  const of = regions();
  const missed = new Set<string>();
  const stuck: number[] = [];
  for (let at = 0; at < end + 10; at += 10) {
    scroller.scrollTop = at;
    const takes = windowTakes(of);
    for (const each of outOfReach(takes)) missed.add(each);
    const { all, still } = blankOf(head, takes, 'a, button, h2, h3, p, .ver');
    expect(all).toBeGreaterThan(20);
    if (still) stuck.push(at);
  }
  scroller.scrollTop = 0;
  expect([...missed], '点不中的').toEqual([]);
  expect(stuck, '头部的空白处拖不动窗口的滚动位置').toEqual([]);
  expect(scrolling(), '会滚动的拖动区').toEqual([]);
}

test.for([
  ['方案页', () => open(plansWorld('all'), paths.coordinatorArtifact(PLANS_ID, SEARCH))],
  ['结果页', () => open(pagesWorld('all'), paths.coordinatorArtifact(PAGES_ID, MODELS))],
] as const)('%s滚到哪里，看得见的按钮都点得中，头部的空白处都能拖动窗口', async ([, start]) => {
  await start();
  await there('.ap-main');
  await waitFor(() => expect(document.querySelector('.measuring')).toBeNull(), LONG);
  const folds = () => [...document.querySelectorAll<HTMLElement>('.ap-main button.head')];
  expect(folds().length).toBeGreaterThan(0);
  sweep();

  for (const fold of folds()) if (fold.ariaExpanded === 'false') await userEvent.click(fold);
  expect(folds().map(({ ariaExpanded }) => ariaExpanded)).not.toContain('false');
  await userEvent.click(body.getByRole('button', { name: '最大化' }));
  await waitFor(() => expect(document.querySelector('.measuring')).toBeNull(), LONG);
  sweep();
});

test.for([
  ['首页', paths.home(), ['.mn .dk-head']],
  ['项目页', paths.projects(), ['.mn .pm-head']],
  ['Coordinator', paths.coordinator(PLANS_ID), ['.mn .left > .head', '.mn .center > .head', '.mn .right > .head']],
] as const)('%s：头部的空白处能拖动窗口，里面的按钮和搜索框不会', async ([name, address, heads]) => {
  await open(plansWorld('all'), address);
  for (const head of heads) await there(head);
  if (name === '项目页') await there('.pm-head label input');
  const takes = windowTakes(regions());
  expect(outOfReach(takes)).toEqual([]);
  for (const selector of heads) {
    const { all, still } = blankOf(
      document.querySelector(selector)!,
      takes,
      'a, button, input, label, [role="status"]',
    );
    expect(all, selector).toBeGreaterThan(5);
    expect(still, selector).toBe(0);
  }
  const top = blankOf(document.querySelector('.sb .win-name')!, takes, 'a, button');
  expect(top.all).toBeGreaterThan(5);
  expect(top.still).toBe(0);
  expect(scrolling()).toEqual([]);
});
