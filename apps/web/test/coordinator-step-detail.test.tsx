import { composeStory } from '@storybook/react-vite';
import { waitFor } from 'storybook/test';
import { expect, test } from 'vitest';
import { page } from 'vitest/browser';
import meta, { CompletedWhilePinned } from '@/pages/CoordinatorSteps.stories.tsx';

const completed = composeStory(CompletedWhilePinned, meta);

test('固定后运行结束，原步骤已收进工具行，换到手机再回到小桌面仍能读到结果', async () => {
  await page.viewport(1440, 900);
  await completed.run();
  await page.viewport(390, 844);
  await waitFor(() =>
    expect(document.querySelector('.worker-sheet .step-output')?.textContent).toBe('12 tests passed'),
  );
  await page.viewport(1200, 690);
  await waitFor(() => {
    const side = document.querySelector<HTMLElement>('.step-side[data-pinned=true]')!;
    expect(side.querySelector('.step-output')?.textContent).toBe('12 tests passed');
    const rect = side.getBoundingClientRect();
    expect(rect.top).toBeGreaterThanOrEqual(0);
    expect(rect.bottom).toBeLessThanOrEqual(window.innerHeight);
    expect(rect.right).toBeLessThan(
      document.querySelector('.crd:not([data-kept-hidden] *) .right')!.getBoundingClientRect().left,
    );
  });
});
