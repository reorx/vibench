import { composeStory } from '@storybook/react-vite';
import { afterEach, expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';
import { userEvent, waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import meta from '@/pages/CoordinatorPages.stories.tsx';
import { server, stream } from '@/storybook/runtime.ts';
import { LONG_ID, longWorld } from '@/storybook/scenes/coordinators.ts';

// The two Coordinator pages while the push channel does not get through, as with the server out of
// reach or a half open connection: they say the page may be out of date, in a notice over the page
// (app/ConnectionSignals.tsx) that moves nothing, with a line at the top of the window since they have
// no top bar. Its grace of two seconds passes on a fake clock.

const Long = composeStory({ parameters: { url: paths.coordinator(LONG_ID), world: longWorld() } }, meta);

const frames = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
const LONG = { timeout: 4000 };
const said = () => within(document.body).queryByText(/页面可能不是最新的/);

function channel(to: 'open' | 'connecting'): void {
  server.world.stream = to;
  stream.reconnect();
}

/** Loses the channel and answers with the notice, which is not there before its two seconds are over. */
async function lose(): Promise<HTMLElement> {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  channel('connecting');
  await frames();
  await vi.advanceTimersByTimeAsync(1999);
  await frames();
  expect(said()).toBeNull();
  await vi.advanceTimersByTimeAsync(1);
  await frames();
  vi.useRealTimers();
  expect(said()).not.toBeNull();
  return said()!;
}

async function recover(): Promise<void> {
  channel('open');
  await waitFor(() => expect(said()).toBeNull(), LONG);
  await frames();
}

afterEach(() => {
  vi.useRealTimers();
});

test('推送连不上：工作页和首页都说页面可能不是最新的，恢复后撤掉；不遮页面、不动读的位置和草稿', async () => {
  await page.viewport(1440, 900);
  await Long.run();
  const canvas = within(document.body);
  await canvas.findByText('第 60 个回答', undefined, LONG);
  await waitFor(() => expect(stream.state).toBe('open'), LONG);
  const main = canvas.getByRole('main', { name: 'Thread' });
  const view = main.querySelector<HTMLElement>('.scroll')!;
  const below = () => view.scrollHeight - view.clientHeight - view.scrollTop;
  const input = within(main).getByRole<HTMLTextAreaElement>('textbox', { name: '对 Coordinator 说，或用 @名字 对某个 Worker 说' });
  await userEvent.type(input, '没发出去的草稿');
  await waitFor(() => expect(below()).toBeLessThanOrEqual(2));
  const { top, bottom } = main.getBoundingClientRect();

  // At the end.
  await lose();
  expect(main.getBoundingClientRect().top).toBe(top);
  expect(main.getBoundingClientRect().bottom).toBe(bottom);
  expect(getComputedStyle(document.querySelector('[data-slot="connection-line"]')!).display).not.toBe('none');
  // The notice lies over the page, under the columns' headers: their buttons are still hit.
  for (const button of document.querySelectorAll(
    '.crd:not([data-kept-hidden] *) .head button, .crd:not([data-kept-hidden] *) .head a',
  )) {
    const box = button.getBoundingClientRect();
    if (!box.width) continue;
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    expect(button.contains(hit), button.textContent ?? '').toBe(true);
  }
  await waitFor(() => expect(below()).toBeLessThanOrEqual(2));
  await recover();
  await waitFor(() => expect(below()).toBeLessThanOrEqual(2));
  expect(input.value).toBe('没发出去的草稿');

  // Reading further up.
  view.scrollTop = 200;
  await frames();
  await lose();
  expect(view.scrollTop).toBe(200);
  await recover();
  expect(view.scrollTop).toBe(200);

  await userEvent.click(canvas.getByRole('link', { name: '首页' }));
  await canvas.findByRole('heading', { name: '首页' }, LONG);
  await waitFor(() => expect(stream.state).toBe('open'), LONG);
  await lose();
  await recover();
});
