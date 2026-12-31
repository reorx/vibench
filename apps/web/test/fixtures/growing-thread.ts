import { composeStory } from '@storybook/react-vite';
import { expect } from 'vitest';
import { page } from 'vitest/browser';
import { waitFor } from 'storybook/test';
import meta, { Latest } from '@/pages/CoordinatorLongThread.stories.tsx';
import { playCoordinator } from '@/storybook/fake-server/coordinators.ts';
import { server, stream, sync } from '@/storybook/runtime.ts';
import {
  LONG_THREAD_ID as id,
  longThreadCoordinator,
  longThreadWorld,
} from '@/storybook/scenes/coordinator-long-thread.ts';

export const cache = () => sync.coordinators.thread(id);
export const frame = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
export async function open(width: number, blocks = 20) {
  await page.viewport(width, 740);
  const world = longThreadWorld(blocks);
  world.answers = Object.fromEntries(Object.keys(server.api).map((call) => [call, { delayMs: 0 }]));
  await composeStory(
    { ...Latest, parameters: { ...meta.parameters, world } },
    { ...meta, beforeEach: undefined },
  ).run();
  await waitFor(() => expect(document.querySelector('[data-block]')).toBeTruthy());
  await waitFor(() => expect(stream.state).toBe('open'));
  // The lazy PhoneShell initially reserves a 52 px toolbar. Work pages have their own header.
  if (width < 600) await waitFor(() => expect(document.querySelector('.ph-space')).toBeNull());
  await document.fonts.ready;
  await frame();
  return document.querySelector<HTMLElement>('.th-scroll')!;
}

export async function grow(blocks: number) {
  const { demo } = longThreadCoordinator(blocks);
  playCoordinator(server, id, () => demo, { quiet: true });
  await sync.coordinators.refresh(id);
  await waitFor(() => expect(document.querySelector('[data-block="' + blocks + '"]')).toBeTruthy());
  await frame();
}
