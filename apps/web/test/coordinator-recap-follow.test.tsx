import { composeStory } from '@storybook/react-vite';
import { expect, test } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { waitFor, within } from 'storybook/test';
import meta, { Work } from '@/pages/CoordinatorRecap.stories.tsx';
import { demoSend, replyAdvance } from '@/storybook/coordinator/work-demo.ts';
import { playCoordinator } from '@/storybook/fake-server/coordinators.ts';
import { queryKeys } from '@/lib/query-keys.ts';
import { queryClient, server, sync } from '@/storybook/runtime.ts';
import { RECAP_ID, recapWorld } from '@/storybook/scenes/coordinator-recap.ts';

// Someone coming back reads from where they left off, not at the end. A Recap they ask for there is what they
// want to see: the Thread goes to its end and stays while the card is made. Other words of theirs do not pull
// them down (coordinator-thread-follow.test.tsx).

const body = () => within(document.body);
const LONG = { timeout: 4000 };
const scroller = () => document.querySelector<HTMLElement>('main[aria-label="Thread"] .scroll')!;
const below = () => scroller().scrollHeight - scroller().clientHeight - scroller().scrollTop;
const frames = async () => {
  await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  await new Promise<void>((resolve) => setTimeout(resolve));
};

/** The page with the reader 200 px above its end. */
async function reading(width: number, height: number) {
  await page.viewport(width, height);
  await composeStory({ ...Work, parameters: { ...meta.parameters, world: recapWorld() } }, meta).run();
  await body().findByText(/旧版界面叫 Signal Box/, undefined, LONG);
  await waitFor(() => expect(scroller().scrollHeight).toBeGreaterThan(scroller().clientHeight + 250));
  await frames();
  scroller().scrollTop = scroller().scrollHeight - scroller().clientHeight - 200;
  await frames();
  expect(below()).toBeGreaterThan(150);
}

async function made() {
  await waitFor(() => expect(server.coordinatorWrites.some(({ call }) => call === 'send')).toBe(true));
  await waitFor(() => expect(below(), 'sent').toBeLessThanOrEqual(2));
  playCoordinator(server, RECAP_ID, (demo) => replyAdvance(demo));
  await body().findByText('演示：这段时间的事都在这里。', undefined, LONG);
  await waitFor(() => expect(below(), 'written').toBeLessThanOrEqual(2));
}

for (const [name, width, height] of [
  ['桌面', 1440, 600],
  ['手机', 390, 700],
] as const) {
  test(`${name}：往上读时点 Recap 发出，带到末尾，卡片写好后仍看得到`, async () => {
    await reading(width, height);
    // On a phone Recap is in the 「命令」 menu.
    if (width < 600) {
      await userEvent.click(body().getByRole('button', { name: '命令' }));
      await userEvent.click(await body().findByRole('menuitem', { name: /Recap/ }));
    } else await userEvent.click(body().getByRole('button', { name: 'Recap' }));
    await userEvent.click(await body().findByRole('button', { name: '发出' }, LONG));
    await made();
  });
}

test('往上读时手打 /recap：一样带到末尾', async () => {
  await reading(1440, 600);
  await userEvent.type(body().getByRole('textbox', { name: /对 Coordinator 说/ }), '/recap 只说 agy{Enter}');
  await made();

  // The same message disappears from the cache, then comes back when its page is read again.
  const held = sync.coordinators.thread(RECAP_ID);
  const key = queryKeys.coordinatorThread(RECAP_ID);
  const entries = new Map(held.entries);
  const own = [...entries.values()].findLast(
    ({ value }) => value.kind === 'user.message' && value.content.recap,
  )!.value;
  entries.delete(own.seq);
  scroller().scrollTop = 0;
  await frames();
  queryClient.setQueryData(key, { ...held, entries });
  await waitFor(() => expect(body().queryByText('/recap 只说 agy')).toBeNull());
  queryClient.setQueryData(key, held);
  await body().findByText('/recap 只说 agy');
  await frames();
  expect(below()).toBeGreaterThan(150);
});

test('别处发出的 /recap：不拉正在往上读的人', async () => {
  await reading(1440, 600);
  const before = scroller().scrollTop;
  playCoordinator(server, RECAP_ID, (demo) => demoSend(demo, '/recap'));
  await waitFor(() => expect(body().getAllByText('/recap').length).toBeGreaterThan(1));
  await frames();
  expect(Math.abs(scroller().scrollTop - before)).toBeLessThanOrEqual(2);
});
