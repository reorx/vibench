import { composeStory } from '@storybook/react-vite';
import { expect, test } from 'vitest';
import { page } from 'vitest/browser';
import { userEvent, waitFor, within } from 'storybook/test';
import autopilotMeta, { Mid } from '@/pages/CoordinatorAutopilot.stories.tsx';
import meta, { Work } from '@/pages/CoordinatorOverview.stories.tsx';
// The viewer brings these in on the work page as well: here on purpose, however the page comes to load them.
import '@/features/coordinator/acceptance-page.css';

// The line under the input on the desktop: Autopilot is as wide as what is in it, the commands follow it, and the
// room left over is before the search. An acceptance page's styles once stretched Autopilot over that room.
// Only a browser lays this out.

test('输入框下面这一行：Autopilot 不被撑宽，Recap、Overview 紧跟着它，空出来的在搜索前面', async () => {
  await page.viewport(1440, 800);
  await composeStory({ ...Work, parameters: { ...meta.parameters, ...Work.parameters } }, meta).run();
  const button = (name: string | RegExp) => within(document.body).findByRole('button', { name }, { timeout: 4000 });
  const recap = await button('Recap');
  const line = recap.closest<HTMLElement>('.under')!;
  const [autopilot, overview, search] = [line.firstElementChild!, await button('Overview'), await button(/搜索/)];
  const end = (element: Element) => element.getBoundingClientRect().right;
  const start = (element: Element) => element.getBoundingClientRect().left;
  const capsule = autopilot.querySelector('.au-capsule')!;
  expect(end(autopilot) - end(capsule), '胶囊后面的空白').toBeCloseTo(0, 0);
  expect(start(recap) - end(autopilot), 'Autopilot 到 Recap').toBeCloseTo(10, 0);
  expect(start(overview) - end(recap), 'Recap 到 Overview').toBeCloseTo(8, 0);
  expect(start(search) - end(overview), 'Overview 到搜索').toBeGreaterThan(100);
});

test('Autopilot 换到哪一档都一样宽：四个按钮都在，位置不动', async () => {
  await page.viewport(1280, 860);
  await composeStory(Mid, autopilotMeta).run();
  const body = within(document.body);
  const slider = await body.findByRole('slider', { name: 'Autopilot 开到哪一档' }, { timeout: 4000 });
  const line = document.querySelector<HTMLElement>('.under')!;
  const places = () =>
    ['Recap', 'Overview', '顺便问', '广播模型'].map(
      (name) => within(line).getByText(name).closest('button')!.getBoundingClientRect().x,
    );
  const lit = () => Number(line.querySelector<HTMLElement>('.au-capsule')!.dataset.n);
  const at = places();
  expect(at.every((x) => x > 0), '四个按钮都看得见').toBe(true);
  expect(lit()).toBe(2);
  slider.focus();
  for (const [key, level] of [['{End}', 3], ['{Home}', 0], ['{ArrowRight}', 1]] as const) {
    await userEvent.keyboard(key);
    await waitFor(() => expect(lit()).toBe(level));
    expect(places(), `第 ${level} 档`).toEqual(at);
  }
});
