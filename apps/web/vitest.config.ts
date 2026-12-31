import '../../scripts/test-guard.ts';
import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { playwright } from '@vitest/browser-playwright';
import { configDefaults, defineConfig } from 'vitest/config';
import { fakeRuntime } from './.storybook/fake-runtime.ts';
import { stepsPage } from './test/support/steps-page.ts';

// Each story entry has its own Chromium instance. All instances share one Vite server. A page keeps
// the real mouse where its last file left it, and the stories, which move a simulated one, would find it over what
// they open (test/stories-page.test.ts, kb/notes/2026-12-22-quota-panel-flaky.md).
const STORIES_FILE = 'test/stories.test.tsx';
const shards = process.env.VIBENCH_STORY_SHARDS;
if (shards !== undefined && shards !== '3') throw new Error('VIBENCH_STORY_SHARDS must be 3 or unset');
const filtered = Boolean(process.env.STORIES?.trim());
const pages = [1, 2, 3].map((n) => ({
  browser: 'chromium' as const,
  name: `stories ${n} (chromium)`,
  include: [`test/stories-${n}.test.tsx`],
}));
const stories =
  shards && !filtered && process.env.VITEST_MAX_WORKERS !== '1'
    ? pages
    : [{ browser: 'chromium' as const, include: [STORIES_FILE] }];
const otherBrowserTests = {
  browser: 'chromium' as const,
  name: 'browser tests (chromium)',
  exclude: [...configDefaults.exclude, STORIES_FILE, ...pages.flatMap((page) => page.include)],
  // The instances run side by side; with one worker (--quiet) they take turns, for one page at a time.
  // Vitest 5.0.2 applies `sequence` to an instance though its types leave it out there.
  sequence: { groupOrder: process.env.VITEST_MAX_WORKERS === '1' ? 1 : 0 },
};

export default defineConfig({
  resolve: {
    alias: { '@': path.resolve(import.meta.dirname, 'src') },
  },
  test: {
    projects: [
      // Data and logic, in Node.
      {
        extends: true,
        // Half the cores, as the Server's: just as fast alone (KI-130), and the root pnpm test runs it beside the Server.
        test: {
          name: 'logic',
          include: ['test/**/*.test.ts'],
          exclude: [...configDefaults.exclude, 'test/build/**'],
          environment: 'node',
          maxWorkers: '50%',
        },
      },
      // The builds themselves: local and hosted built with the package's scripts, the hosted shell in Chromium.
      {
        extends: true,
        test: { name: 'build', include: ['test/build/**/*.test.ts'], environment: 'node', testTimeout: 60_000 },
      },
      // Every Storybook story and the other browser tests, in Chromium, against the pretend server.
      {
        extends: true,
        plugins: [react(), tailwindcss(), fakeRuntime(), stepsPage()],
        optimizeDeps: { include: ['react-router/dom', 'react-resizable-panels'] },
        // Which story files test/stories.test.tsx loads, e.g. STORIES=IssuePage,features/workbench/.
        define: { __STORIES__: JSON.stringify(process.env.STORIES ?? '') },
        test: {
          name: 'stories',
          include: ['test/**/*.test.tsx'],
          setupFiles: ['./.storybook/vitest.setup.ts'],
          browser: {
            enabled: true,
            headless: true,
            provider: playwright(),
            viewport: { width: 390, height: 844 },
            instances: filtered ? stories : [...stories, otherBrowserTests],
          },
        },
      },
    ],
  },
});
