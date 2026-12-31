import { composeStory } from '@storybook/react-vite';
import { expect, test } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { waitFor, within } from 'storybook/test';
import meta from '@/pages/CoordinatorQuota.stories.tsx';
import { server } from '@/storybook/runtime.ts';
import {
  agyLeft,
  bothAgents,
  claudeLeft,
  claudeOnly,
  codexLeft,
  quotaWorld,
  threeAgents,
} from '@/storybook/scenes/coordinator-quota.ts';

// The work page's head with the quota button, at every width the page gives it (plan 2026-12-16-topbar-quota B):
// one line, nothing past its edge, the title still to be read, and what is on the right whole and pressable.
// The project after the title is whole, cut with enough of it left to read, or not there at all.
// The panel stays within the window. Only a browser lays this out.

const canvas = () => within(document.body);
const LONG = { timeout: 4000 };
const frames = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

/** How much of the project shows in the title's line, and how much there is of it. */
function projectShown(head: HTMLElement) {
  const line = head.querySelector<HTMLElement>('.title-line')!.getBoundingClientRect();
  const project = head.querySelector<HTMLElement>('.title-project')!;
  const box = project.getBoundingClientRect();
  const high = Math.min(box.bottom, line.bottom) - Math.max(box.top, line.top);
  const wide = Math.min(box.right, line.right) - Math.max(box.left, line.left);
  const words = document.createRange();
  words.selectNodeContents(project);
  return { shown: high > 0.5 ? Math.max(0, wide) : 0, whole: words.getBoundingClientRect().width };
}

const AGENTS = [claudeLeft(100, 100), codexLeft(100), agyLeft(91)];
const WORKERS = [claudeOnly, bothAgents, threeAgents];

for (const [index, workers] of WORKERS.entries()) {
  const count = index + 1;
  test(`${count} 种 Agent：1440、1280、1024 和手机 390，顶栏一行放得下，标题看得到开头，面板不出窗口`, async () => {
    await page.viewport(1440, 800);
    const world = quotaWorld({ agents: AGENTS, workers: workers() });
    await composeStory({ parameters: { ...meta.parameters, world, rails: ['workers'] } }, meta).run();
    const wrong: string[] = [];
    for (const width of [1440, 1280, 1024, 390]) {
      await page.viewport(width, 800);
      // The phone's page is drawn anew: not the head of the width before.
      await waitFor(() => expect(!!document.querySelector('.crd:not([data-kept-hidden] *).mobile')).toBe(width < 768));
      await frames();
      const button = await canvas().findByRole('button', { name: /^剩余额度/ }, LONG);
      const head = button.closest<HTMLElement>('.head')!;
      await waitFor(() => expect(head.querySelector('.title-project')).not.toBeNull(), LONG);
      const edge = head.getBoundingClientRect();
      const title = head.querySelector<HTMLElement>('.title-name')!.getBoundingClientRect();
      if (button.querySelectorAll('.q').length !== count) wrong.push(`${width} 读数不是 ${count} 个`);
      if (head.scrollWidth > head.clientWidth) wrong.push(`${width} 顶栏溢出 ${head.scrollWidth - head.clientWidth}`);
      if (title.width < 48) wrong.push(`${width} 标题只剩 ${title.width}`);
      const { shown, whole } = projectShown(head);
      if (shown > 0 && shown < Math.min(44, whole) - 0.5) wrong.push(`${width} 项目名只露出 ${shown}`);
      if ((width === 1440 || (width === 390 && count === 2)) && shown < whole - 0.5)
        wrong.push(`${width} 项目名不完整：${shown} / ${whole}`);
      let end = edge.left;
      for (const item of head.querySelectorAll<HTMLElement>('.title-btn, .rstate, .qt, .head-r > .ib, .mob-icon')) {
        const box = item.getBoundingClientRect();
        if (item.matches('.mob-icon:first-child')) {
          end = box.right;
          continue;
        }
        if (box.left < end - 0.5 || box.right > edge.right + 0.5) wrong.push(`${width} ${item.className} 叠住或出界`);
        end = box.right;
      }
      for (const number of button.querySelectorAll<HTMLElement>('.n'))
        if (number.getClientRects().length > 1) wrong.push(`${width} 数字换行`);

      await userEvent.click(button);
      const panel = await canvas().findByRole('dialog', { name: '剩余额度' }, LONG);
      await Promise.all(panel.getAnimations().map((animation) => animation.finished));
      const box = panel.getBoundingClientRect();
      if (box.left < 0 || box.right > window.innerWidth || box.bottom > window.innerHeight)
        wrong.push(`${width} 面板出窗口`);
      if (panel.scrollWidth > panel.clientWidth) wrong.push(`${width} 面板横向溢出`);
      if (width === 390) {
        const beside = canvas().getByRole('button', { name: '关掉剩余额度' });
        await userEvent.click(beside, { position: { x: 5, y: 700 } });
      } else await userEvent.keyboard('{Escape}');
    }
    expect(wrong).toEqual([]);
  });
}

test('手机从 760 缩到 320：项目名消失以后不再冒出来，一直没有半截的', async () => {
  await page.viewport(760, 800);
  await composeStory({ parameters: { ...meta.parameters, world: quotaWorld() } }, meta).run();
  await waitFor(() => expect(document.querySelector('.title-project')).not.toBeNull(), LONG);
  const head = document.querySelector<HTMLElement>('.col.center > .head')!;
  const wrong: string[] = [];
  let goneAt: number | null = null;
  for (let width = 760; width >= 320; width -= 8) {
    await page.viewport(width, 800);
    await frames();
    const { shown, whole } = projectShown(head);
    if (shown > 0 && shown < Math.min(44, whole) - 0.5) wrong.push(`${width} 只露出 ${shown}`);
    if (shown > 0 && goneAt !== null) wrong.push(`${goneAt} 已经消失，${width} 又出现`);
    if (shown === 0) goneAt ??= width;
  }
  expect(wrong).toEqual([]);
  expect(goneAt).not.toBeNull();
});

test('项目列表还没读到时，顶栏和标题菜单都不写项目，也不拿项目 ID 顶上；读到了再写', async () => {
  await page.viewport(1440, 800);
  const world = quotaWorld();
  world.answers = { ...world.answers, listProjects: { holdResponse: true } };
  await composeStory({ parameters: { ...meta.parameters, world } }, meta).run();
  await waitFor(() => expect(server.responseHeld('listProjects')).toBe(true), LONG);
  // The placeholder already has a title, but it is a heading rather than the menu button.
  const button = await waitFor(() => {
    const found = document.querySelector<HTMLButtonElement>('button.title-btn:not([data-kept-hidden] *)');
    expect(found).not.toBeNull();
    return found!;
  }, LONG);
  const title = button.querySelector('.title-name')!.textContent!;
  expect(title).not.toBe('');
  expect(button).toHaveAccessibleName(title);
  await userEvent.click(button);
  const menu = await canvas().findByRole('dialog', { name: 'Coordinator 的菜单' }, LONG);
  expect(menu.textContent).not.toMatch(/p-vibench|vibench ·/);

  server.releaseResponse('listProjects');
  await waitFor(() => expect(button).toHaveAccessibleName(`${title} vibench`), LONG);
  expect(menu.textContent).toContain('vibench ·');
});
