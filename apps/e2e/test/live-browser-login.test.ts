import { errors, type Page } from 'playwright';
import { expect, it } from 'vitest';
import { logIn } from '../src/live-browser-login.ts';
import { versionStop } from '../src/live-browser-parts.ts';

const origin = 'https://example.test';
const downloading = '正在下载新版本\n网页 API 148 · 隧道 1\n主机 API 149 · 隧道 1\n暂时不能使用';
const failed = '网页还没有新版本\n暂时不能使用';
const app = '导航与账号';
const login = '用通行密钥登录';

// Each entry replaces the page, including the blank document during a reload.
// A wait runs through the remaining entries or times out without sleeping.
function fakePage(text: string, ...next: string[]) {
  const waits: number[] = [];
  const clicks: string[] = [];
  function locator(matches: () => boolean) {
    return {
      first() {
        return this;
      },
      isVisible: matches,
      innerText: () => text,
      or: (other: { isVisible(): boolean }) => locator(() => matches() || other.isVisible()),
      filter: ({ has, hasNotText }: { has: { isVisible(): boolean }; hasNotText: RegExp }) =>
        locator(() => has.isVisible() && !hasNotText.test(text)),
      waitFor({ timeout }: { timeout: number }) {
        waits.push(timeout);
        while (!matches()) {
          if (!next.length) throw new errors.TimeoutError('no more pages');
          text = next.shift()!;
        }
      },
      click() {
        clicks.push(text);
        text = app;
      },
    };
  }
  const page = {
    url: () => origin,
    locator: () => locator(() => true),
    getByRole: (role: string, { name = role } = {}) => locator(() => text.includes(name)),
  } as unknown as Page;
  return { page, waits, clicks };
}

it('等旧网页自己刷新，已登录时不再点通行密钥', async () => {
  const { page, waits, clicks } = fakePage(downloading, '', app);
  await logIn(page);
  expect(waits).toEqual([60_000, 30_000]);
  expect(clicks).toEqual([]);
});

it('换页后出现登录按钮才点击', async () => {
  const { page, clicks } = fakePage(downloading, '', login);
  await logIn(page);
  expect(clicks).toEqual([login]);
});

it('换页超时仍报原来的版本和站点，即使旧页面已经消失', async () => {
  const { page, waits } = fakePage(downloading, '');
  expect(await logIn(page).catch((error) => error.message)).toBe(versionStop(origin, downloading));
  expect(waits).toEqual([60_000, 30_000]);
});

it('下载失败时按新的停用原因报错', async () => {
  const { page } = fakePage(downloading, failed);
  expect(await logIn(page).catch((error) => error.message)).toBe(versionStop(origin, failed));
});

it('网站没有新版时仍立即报错', async () => {
  const { page, waits } = fakePage(failed, app);
  expect(await logIn(page).catch((error) => error.message)).toBe(versionStop(origin, failed));
  expect(waits).toEqual([60_000]);
});

it('新版独立的换页提示沿用原来的等待时间', async () => {
  const { page, waits } = fakePage('正在换成和 Mac 配套的网页', app);
  await logIn(page);
  expect(waits).toEqual([60_000]);
});
