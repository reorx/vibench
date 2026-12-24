import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { API_VERSION } from '@vibench/connection/version';
import { type Browser, type BrowserContext, chromium, type Page, webkit } from 'playwright';
import { build } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { HOSTED_RELAY_URL, hostedCsp, shellManifest } from '../../build/web-build.ts';
import { CHANGE_FAILED, upgradeNotice } from '../../src/lib/connection/version-notice.ts';
import { serveStatic, type StaticSite } from './static-site.ts';

// The page goes with its Mac's versions, whatever is on the site: the acceptance criteria of
// kb/plans/2026-12-24-continuous-release/phone-page.md in both engines, with the real service worker and the real
// reload (change-page.ts). Pairing (criterion 2) needs a host: apps/e2e/test/hosted.test.ts.

const web = path.resolve(import.meta.dirname, '../..');
const root = mkdtempSync(path.join(tmpdir(), 'page-change-'));
const [A, B, C] = [API_VERSION, API_VERSION + 1, API_VERSION + 2];
const CSP = hostedCsp(HOSTED_RELAY_URL);

/** A build with that API version: change-page.ts (or old-page.ts), and the package's own service worker. */
async function release(id: string, api: number, source = 'change-page'): Promise<string> {
  const outDir = path.join(root, id);
  for (const name of ['page', 'sw']) {
    const entry = path.join(web, name === 'sw' ? 'sw/sw.ts' : `test/build/${source}.ts`);
    await build({
      configFile: false,
      envFile: false,
      publicDir: false,
      logLevel: 'error',
      resolve: { alias: { '@': path.join(web, 'src') } },
      define: {
        __VIBENCH_WEB__: JSON.stringify({ mode: 'hosted', build: id, relayUrl: HOSTED_RELAY_URL }),
        __VIBENCH_SHELL__: JSON.stringify(name === 'sw' ? shellManifest(outDir, id) : null),
      },
      plugins: [
        {
          name: 'test-version',
          enforce: 'pre',
          transform(code, file) {
            if (file.endsWith('/connection/src/version.ts'))
              return code.replace(/export const API_VERSION = \d+;/, 'export const API_VERSION = ' + api + ';');
          },
        },
      ],
      build: { outDir, emptyOutDir: false, lib: { entry, formats: ['iife'], name, fileName: () => name + '.js' } },
    });
    if (name === 'page')
      writeFileSync(path.join(outDir, 'index.html'), '<input><button>check</button><script src="/page.js"></script>');
  }
  const { files } = shellManifest(outDir, id);
  writeFileSync(
    path.join(outDir, 'build.json'),
    JSON.stringify({ build: id, apiVersion: api, tunnelVersion: 1, csp: CSP, files }),
  );
  return outDir;
}

let a: string, b: string, c: string, fixed: string, old: string;
beforeAll(async () => {
  [a, b, c, fixed, old] = await Promise.all([
    release('a', A),
    release('b', B),
    release('c', C),
    release('b-fixed', B),
    release('old', A, 'old-page'),
  ]);
}, 60_000);
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe.each([
  ['chromium', chromium],
  ['webkit', webkit],
] as const)('%s', (_, engine) => {
  let browser: Browser;
  let site: StaticSite;
  let context: BrowserContext;
  beforeAll(async () => {
    browser = await engine.launch();
  });
  afterAll(() => browser.close());
  beforeEach(async () => {
    site = await serveStatic(a, CSP);
    site.publish(a);
    context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  });
  afterEach(async () => {
    await context.close();
    await site.close();
  });

  /** The page opened anew, as the build `data-build` names; `loads` are its loads from then on. */
  async function open(mac: number): Promise<{ page: Page; loads: string[]; at: () => Promise<string | null> }> {
    const page = await context.newPage();
    const loads: string[] = [];
    await page.addInitScript((api) => {
      localStorage.mac ??= String(api);
    }, mac);
    await page.goto(site.url);
    await page.waitForSelector('body[data-build]');
    page.on('framenavigated', (frame) => loads.push(frame.url()));
    return { page, loads, at: () => page.getAttribute('body', 'data-build') };
  }

  /** The Mac is at another version from now on, and this page looks again. */
  async function macAt(page: Page, mac: number) {
    await page.evaluate((api) => {
      localStorage.mac = String(api);
    }, mac);
    await page.click('button');
  }

  /** The browser finds the site's sw.js, and its worker is through installing and taking over (or failed to). */
  const newWorker = (page: Page) =>
    page.evaluate(async () => {
      const registration = await navigator.serviceWorker.ready;
      await registration.update();
      const next = registration.installing ?? registration.waiting;
      if (!next) return 'none';
      return new Promise<string>((resolve) => {
        const done = () => {
          if (next.state === 'redundant' || next.state === 'activated') resolve(next.state);
        };
        next.addEventListener('statechange', done);
        done();
      });
    });

  it('1, 6: the Mac goes from A to B while the site is at C: the page ends at B after one reload, what was typed is still there', async () => {
    const before = await open(A);
    await newWorker(before.page);
    expect(await before.at()).toBe('a');
    site.publish(b);
    site.publish(c);
    // The site's newest worker takes over, and keeps the page the Mac still goes with.
    expect(await newWorker(before.page)).toBe('activated');
    await before.page.close();
    const { page, loads, at } = await open(A);
    expect(await at()).toBe('a');

    await page.fill('input', '还没发出');
    await macAt(page, B);

    await page.waitForSelector('body[data-build=b]');
    expect(await page.inputValue('input')).toBe('还没发出');
    expect(await page.getAttribute('body', 'data-said')).toBe('');
    await page.waitForTimeout(500);
    expect(loads).toHaveLength(1);
    // A fix for the same versions comes by itself.
    site.publish(fixed);
    expect(await newWorker(page)).toBe('activated');
    expect(loads).toHaveLength(1);
    await page.close();
    expect(await (await open(B)).at()).toBe('b-fixed');
  });

  it('a phone that never opened the site, its Mac at B, the site at C: one reload, then B', async () => {
    site.publish(b);
    site.publish(c);
    const page = await context.newPage();
    const loads: string[] = [];
    page.on('load', () => loads.push(page.url()));
    await page.addInitScript((api) => {
      localStorage.mac ??= String(api);
    }, B);
    await page.goto(site.url);
    await page.waitForSelector('body[data-build=b]');
    await page.waitForTimeout(500);
    expect(await page.getAttribute('body', 'data-said')).toBe('');
    expect(loads).toHaveLength(2);
  });

  it('a page from before it could ask, the Mac from A to B, the site at C: the worker looks after it, one reload, then B', async () => {
    site.publish(old);
    const before = await open(A);
    await newWorker(before.page);
    site.publish(b);
    site.publish(c);
    // The site's newest worker is there already: the page finds no other when it looks for one.
    expect(await newWorker(before.page)).toBe('activated');
    await before.page.close();

    const page = await context.newPage();
    const loads: string[] = [];
    page.on('load', () => loads.push(page.url()));
    await page.addInitScript((api) => {
      localStorage.mac = String(api);
    }, B);
    await page.goto(site.url);

    await page.waitForSelector('body[data-build=b]');
    await page.waitForTimeout(500);
    expect(await page.getAttribute('body', 'data-said')).toBe('');
    expect(loads).toHaveLength(2);
  });

  it('3: the Mac goes back from C to B: the page goes back to B; and to C again with it', async () => {
    site.publish(b);
    site.publish(c);
    const { page, loads } = await open(C);
    await newWorker(page);

    await macAt(page, B);
    await page.waitForSelector('body[data-build=b]');
    expect(loads).toHaveLength(1);

    await macAt(page, C);
    await page.waitForSelector('body[data-build=c]');
    await page.waitForTimeout(500);
    expect(loads).toHaveLength(2);
  });

  it('4: the site has no page for B: it says to update the Mac and never reloads; once the Mac is at C it works', async () => {
    site.publish(c);
    const { page, loads, at } = await open(C);
    await newWorker(page);

    await macAt(page, B);

    const { title } = upgradeNotice('host_older', { noPage: true });
    await page.waitForSelector(`body[data-said="${title}"]`);
    await page.click('button');
    await page.waitForTimeout(500);
    expect([await at(), await page.getAttribute('body', 'data-said'), loads]).toEqual(['c', title, []]);
    await macAt(page, C);
    await page.waitForSelector('body[data-said=""]');
    expect(loads).toEqual([]);
  });

  // WebKit leaves the first worker installing for good when the only tab closes meanwhile, until the browser ends.
  it('4, on a phone whose first worker never gets installed: it says to update the Mac all the same, at once', async () => {
    site.publish(c);
    let scripts = 0;
    // The page's own request is answered, its worker's is not.
    site.fault = (pathname) => (pathname === '/page.js' && ++scripts > 1 ? 'hang' : undefined);

    const { page, loads, at } = await open(B);

    const { title } = upgradeNotice('host_older', { noPage: true });
    await page.waitForSelector(`body[data-said="${title}"]`, { timeout: 5000 });
    expect(await page.evaluate(() => navigator.serviceWorker.controller)).toBeNull();
    expect([await at(), loads]).toEqual(['c', []]);
  });

  it('5: the network goes while the page changes: it says so and stays, opens again without the site, and changes when asked later', async () => {
    const { page, loads, at } = await open(A);
    await newWorker(page);
    site.publish(b);
    // Its record comes, its script does not.
    site.fault = (pathname) => (pathname === '/pages/b/page.js' ? 'drop' : undefined);

    await macAt(page, B);

    await page.waitForSelector(`body[data-said="${CHANGE_FAILED}"]`);
    expect([await at(), loads]).toEqual(['a', []]);
    site.down = true;
    const again = await open(B);
    expect(await again.at()).toBe('a');
    await again.page.waitForSelector(`body[data-said="${CHANGE_FAILED}"]`);

    site.down = false;
    site.fault = () => undefined;
    await again.page.click('button');
    await again.page.waitForSelector('body[data-build=b]');
    expect(again.loads).toHaveLength(1);
  });
});
