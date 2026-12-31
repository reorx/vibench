import { QueryClientProvider } from '@tanstack/react-query';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { afterEach, expect, test } from 'vitest';
import { page } from 'vitest/browser';
import { waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { routes } from '@/app/routes.tsx';
import { ThemeProvider } from '@/app/theme.tsx';
import { coordinatorDrafts, openVersions, queryClient, server, stream, sync } from '@/storybook/runtime.ts';
import { OWN, ownWordsWorld, POINTED_ID } from '@/storybook/scenes/coordinator-pointed.ts';
import '@/index.css';

// What stands over and under the user's own words (features/coordinator/Reply.tsx AboutBox, OwnFoot) as the page gets
// narrower and wider: all of it stays in the column, none over another, and the boxes over a bubble from its left edge or further out.

const LONG = { timeout: 4000 };

// Loaded here, not within the time a test waits for the page.
await import('@/pages/CoordinatorPage.tsx');

let mounted: { root: Root; host: HTMLElement } | undefined;

afterEach(() => {
  mounted?.root.unmount();
  mounted?.host.remove();
  mounted = undefined;
  stream.stop();
  sync.dispose();
  queryClient.clear();
  coordinatorDrafts.clear();
});

test('窗口 1440、1024、1440：小框在气泡上面，字、按钮和时间都在栏里，互不重叠，时间一直在最右', async () => {
  await page.viewport(1440, 900);
  server.reset(ownWordsWorld());
  openVersions();
  stream.start();
  const host = document.createElement('div');
  host.style.height = '100vh';
  document.body.append(host);
  const root = createRoot(host);
  mounted = { root, host };
  root.render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <RouterProvider router={createMemoryRouter(routes, { initialEntries: [paths.coordinator(POINTED_ID)] })} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
  const thread = await within(host).findByRole('main', { name: 'Thread' }, LONG);
  const line = (seq: number) => thread.querySelector<HTMLElement>(`.th-entry[data-anchor="${seq}"] .ub-foot`);
  await waitFor(() => expect(line(OWN.waiting)).not.toBeNull(), LONG);
  const widths: number[] = [];
  for (const width of [1440, 1024, 1440]) {
    await page.viewport(width, 900);
    await waitFor(() => expect(thread.ownerDocument.documentElement.clientWidth).toBe(width));
    const column = thread.querySelector('.th')!.getBoundingClientRect();
    widths.push(column.width);
    for (const seq of [OWN.answer, OWN.direct, OWN.both]) {
      const main = line(seq)!.parentElement!;
      const bubble = main.querySelector('.ub')!.getBoundingClientRect();
      for (const about of main.querySelectorAll('.refbox')) {
        const box = about.getBoundingClientRect();
        expect(box.left, `${width} ${seq}`).toBeGreaterThanOrEqual(column.left);
        expect(box.left, `${width} ${seq}`).toBeLessThanOrEqual(bubble.left);
        expect(box.right, `${width} ${seq}`).toBeLessThanOrEqual(column.right);
        expect(box.bottom, `${width} ${seq}`).toBeLessThanOrEqual(bubble.top);
      }
    }
    const ends = Object.values(OWN).map((seq) => {
      const parts = ['.words', '.rp', '.cp', '.tm'].flatMap((part) => line(seq)!.querySelector(part) ?? []);
      const boxes = parts.map((part) => part.getBoundingClientRect()).filter((box) => box.width > 0);
      for (const [index, box] of boxes.entries()) {
        expect(box.left, `${width} ${seq}`).toBeGreaterThanOrEqual(column.left);
        expect(box.right, `${width} ${seq}`).toBeLessThanOrEqual(column.right);
        const next = boxes[index + 1];
        // Side by side, or the words on the line above.
        if (next) expect(box.right <= next.left || box.bottom <= next.top, `${width} ${seq}`).toBe(true);
      }
      return boxes.at(-1)!.right;
    });
    expect(new Set(ends).size, `${width}`).toBe(1);
  }
  expect(widths[1]).toBeLessThan(widths[0]!);
  expect(widths[2]).toBe(widths[0]);
});
