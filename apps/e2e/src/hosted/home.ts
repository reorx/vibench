import type { Page } from 'playwright';

const SHORT = { timeout: 15_000 };

/** Wait for the signed-in root to have read its data. The headers and the sidebar mount earlier. */
export async function home(page: Page) {
  const viewport = page.viewportSize();
  if (viewport && viewport.width < 768) {
    // The phone's lists: one of a Coordinator, or what they say with none.
    await page.locator('.ph-list').locator('.sb-hit, .sb-none, .dk-zero').first().waitFor(SHORT);
    return;
  }

  const empty = page.getByRole('heading', { name: '先添加一个项目', exact: true });
  // There also when the window is too narrow for the numbers to show.
  const projects = page.locator('aside[aria-label="统计"] .dk-table a');
  await empty.or(projects).first().waitFor({ ...SHORT, state: 'attached' });
}

export async function signalBox(page: Page) {
  if (new URL(page.url()).pathname !== '/v1') {
    await page.getByRole('button', { name: '导航与账号', exact: true }).click(SHORT);
    await page.getByRole('menuitem', { name: /Signal Box/ }).click(SHORT);
  }
  await page.getByRole('region', { name: '轮到你', exact: true }).waitFor(SHORT);
}

/** Leave the Signal Box menu open so its device count keeps reflecting the stream. */
export async function openDeviceCount(page: Page) {
  await signalBox(page);
  await page.getByRole('button', { name: '导航与账号', exact: true }).click(SHORT);
  return page.getByRole('menuitem', { name: /^设备/ }).locator('span').last();
}
