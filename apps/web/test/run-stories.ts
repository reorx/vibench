import { composeStories } from '@storybook/react-vite';
import { describe, expect, test } from 'vitest';
import { page } from 'vitest/browser';
import { pickStoryFiles, storyPage } from './story-filter.ts';

// Every story of src/, rendered in Chromium; a story's play function holds its checks.
// Runs in the `stories` project of vitest.config.ts; see kb/docs/storybook.md.
// STORIES (set in vitest.config.ts) narrows the files: only those are imported and built.

type StoryModule = Parameters<typeof composeStories>[0] & Record<string, { name?: string }>;

interface Screen {
  styles: { width: string; height: string };
}

declare const __STORIES__: string;

const loaders = import.meta.glob<StoryModule>('../src/**/*.stories.tsx');
export async function runStories(shard?: 1 | 2 | 3) {
  const selected = pickStoryFiles(Object.keys(loaders), __STORIES__);
  const picked = shard ? storyPage(selected, shard) : selected;
  const modules = await Promise.all(picked.map(async (file) => [file, await loaders[file]!()] as const));

  // The stories move a simulated mouse. A real one, left in this page by another test file, hovers whatever a story opens
  // under it: a panel that closes when the mouse leaves then stays, and only that story fails, now and then.
  // vitest.config.ts gives the stories a page of their own; test/stories-page.test.ts checks which files share one.
  test('故事的页面里没有别的测试文件留下的真鼠标', async () => {
    await page.viewport(2000, 1500); // Larger than any test's, so the mouse is under the cover wherever it was left.
    const cover = document.createElement('div');
    cover.style.cssText = 'position:fixed;inset:0';
    document.body.append(cover);
    // Chromium looks up what is under a resting mouse again in a frame after the layout changed.
    for (let frame = 0; frame < 5; frame++) await new Promise(requestAnimationFrame);
    const hovered = cover.matches(':hover');
    cover.remove();
    expect(hovered, '真鼠标停在故事的页面里，见 vitest.config.ts 的 stories').toBe(false);
  });

  for (const [file, module] of modules) {
    // A story tagged `!test` is a manual entry (CoordinatorLongThread.stories.tsx), as in Storybook's own test runner;
    // a file of only those has no suite, which Vitest would count as a failure.
    const stories = Object.entries(composeStories(module)).filter(([, story]) => story.tags.includes('test'));
    if (stories.length === 0) continue;
    describe(module.default.title ?? file, () => {
      for (const [name, story] of stories) {
        // The export name (for `-t`), then the name shown in Storybook.
        const shown = module[name]?.name;
        test(shown ? `${name} ${shown}` : name, async () => {
          // The screen the story asks for (`globals.viewport`), the phone unless it says otherwise.
          const screens = story.parameters.viewport?.options as Record<string, Screen> | undefined;
          const screen = screens?.[story.globals.viewport?.value ?? 'phone'] ?? screens?.phone;
          if (screen) await page.viewport(Number.parseInt(screen.styles.width), Number.parseInt(screen.styles.height));
          await story.run();
        });
      }
    });
  }
}
