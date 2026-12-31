// How live-browser recognizes the hosted page after opening the agent's profile.
import { errors, type Page } from 'playwright';
import { VERSION_STOP, versionStop } from './live-browser-parts.ts';

export const LONG = 60_000;
const CHANGING = /正在下载新版本|正在换成和 Mac 配套的网页/;
const REVOKED =
  '主机不认识这把通行密钥：它在账号页被删掉了。不要自己重建，先问用户。用户同意后：pnpm live-browser forget，再 setup。';

export const loggedIn = (page: Page) => page.getByRole('button', { name: '导航与账号' }).first();

/** Waits for the app itself, logging in with the passkey when the login page shows. */
export async function logIn(page: Page): Promise<void> {
  const app = loggedIn(page);
  const button = page.getByRole('button', { name: '用通行密钥登录' });
  const unpaired = page.getByRole('heading', { name: '连接你的 Mac' });
  const stopped = page.getByRole('heading', { name: VERSION_STOP });
  const ready = app.or(button).or(unpaired);
  await ready.or(stopped).first().waitFor({ timeout: LONG });
  // Cached pages can show the stop heading even while downloading their replacement.
  // Wait for a usable page or a definitive stop, not just the blank document during navigation.
  if (!(await ready.first().isVisible())) {
    const origin = new URL(page.url()).origin;
    const body = page.locator('body');
    const text = await body.innerText();
    if (text.includes(VERSION_STOP) && !CHANGING.test(text)) throw new Error(versionStop(origin, text));
    const failed = body.filter({ has: stopped, hasNotText: CHANGING });
    try {
      await ready.or(failed).first().waitFor({ timeout: 30_000 });
    } catch (error) {
      if (error instanceof errors.TimeoutError) throw new Error(versionStop(origin, text));
      throw error;
    }
    if (await failed.isVisible()) throw new Error(versionStop(origin, await body.innerText()));
  }
  if (await unpaired.isVisible()) throw new Error('这个浏览器资料没有配对过主机：forget 之后重新 setup（先问用户）。');
  if (await app.isVisible()) return;
  await button.click();
  const alert = page.getByRole('alert').first();
  await app.or(alert).first().waitFor({ timeout: LONG });
  if (await app.isVisible()) return;
  const said = await alert.innerText();
  throw new Error(said.includes('通行密钥') ? `${said}\n${REVOKED}` : said);
}
