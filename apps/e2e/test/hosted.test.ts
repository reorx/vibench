// The hosted Web in real browsers against the real relay and Server (src/hosted/harness.ts), faults
// injected where TLS ends (src/tunnel/proxy.ts); no Agent; they run in `pnpm test:hosted`.
// Numbers refer to the acceptance criteria of the hosted PWA plan (kb/plans/2026-10-29-hosted-pwa-relay/index.md
// 「验收标准」); test/tunnel.test.ts has the same criteria for the reference device.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { Page } from 'playwright';
import { RELAY_PROTOCOL, RELAY_SUBPROTOCOL } from '@vibench/connection/relay';
import { API_VERSION } from '@vibench/connection/version';
import {
  DEVICE_RATE_RAISED,
  HOST_NAME,
  HOSTED_DEVICE,
  type HostedHarness,
  type HostedPage,
} from '../src/hosted/harness.ts';
import { seedRunningSessions, stubCodex } from '../src/hosted/session-seed.ts';
import { home, openDeviceCount, signalBox } from '../src/hosted/home.ts';
import { hostedChecks } from '../src/hosted/suite.ts';
import type { HostedBuild } from '../src/hosted/web.ts';
import { TestDevice } from '../src/tunnel/device.ts';
import { parseOffer } from '../src/tunnel/offer.ts';
import { waitFor } from '../src/wait.ts';

const { start, track } = hostedChecks({ relayLimits: DEVICE_RATE_RAISED });

const SHORT = { timeout: 15_000 };
/** Reconnecting backs off up to 30 seconds; a restarted relay takes the host a few seconds more. */
const LONG = { timeout: 60_000 };

const banner = (page: Page, title: string) => page.getByText(title, { exact: true }).first();
/** The connection's notice, whatever it says: by its name, so that a change of words cannot make a wait pass empty. */
const notice = (page: Page) => page.locator('[aria-label="连接提示"]');
/** A fact of the connection page (the menu's first line leads there). */
const fact = (page: Page, name: string) => page.locator(`dt:text-is("${name}") + dd`);
/** Said while away, 已重新连接 on coming back, then nothing. */
async function comesBack(page: Page, title: string): Promise<void> {
  await notice(page).getByText('已重新连接', { exact: true }).waitFor(LONG);
  expect(await banner(page, title).count()).toBe(0);
  await notice(page).waitFor({ state: 'detached', ...SHORT });
}

/** Through the app's own navigation, not a page load: the request goes over the open tunnel. 提示词 is in the account menu. */
async function toPrompts(page: Page): Promise<void> {
  await page.getByRole('button', { name: '导航与账号' }).first().click();
  if (!new URL(page.url()).pathname.startsWith('/v1')) {
    await page.getByRole('menuitem', { name: /Signal Box/ }).click();
    await page.getByRole('button', { name: '导航与账号' }).first().click();
  }
  await page.getByRole('menuitem', { name: '提示词' }).click();
  await page.getByRole('heading', { name: '提示词' }).first().waitFor(SHORT);
}

/** A route change inside the app (React Router follows popstate), not a page load. */
async function goInApp(page: Page, path: string): Promise<void> {
  await page.evaluate((to) => {
    history.pushState({}, '', to);
    dispatchEvent(new PopStateEvent('popstate'));
  }, path);
}

async function templates(h: HostedHarness): Promise<{ id: string; title: string }[]> {
  return (await h.tunnel.localApi('GET', '/api/session-templates')).json.templates;
}

async function newTemplate(page: Page, title: string): Promise<void> {
  await page.getByLabel('模板名').fill(title);
  await page.getByLabel('默认的会话 name').fill('hosted');
  await page.getByRole('textbox', { name: '正文' }).fill(`${title} 的正文`);
}

const contains = (records: { bytes: Uint8Array }[], secret: string) =>
  records.some((record) => Buffer.from(record.bytes).includes(Buffer.from(secret)));

describe('11, 14, 21 · logging in through the hosted page; the relay carries only opaque records', () => {
  it('uses the app with a passkey login, logs out to a passkey-only login page; no request, cookie, token or passkey data on the relay', async () => {
    const h = await start();
    // Registered through the tunnel by the reference device: its link token and passkey data cross the relay too.
    const { session, token, userHandle } = await h.enrolment('secret-device-name');
    const opened = await h.open({ session, path: '/v1/prompts/templates/new' });
    const { page } = opened;
    // A write and a read of what it wrote, over the tunnel.
    await newTemplate(page, 'secret-template-title');
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await page.waitForURL(/\/prompts\/templates\/(?!new)/, SHORT);
    expect((await templates(h)).filter((template) => template.title === 'secret-template-title')).toHaveLength(1);

    // Logging out: the device closes its leg only after the 204's end arrived (Server summary「交给 Web」).
    await page
      .getByRole('button', { name: /导航与账号|e2e/i })
      .first()
      .click();
    await page.getByRole('menuitem', { name: '退出登录' }).click();
    // 21: only passkeys on the hosted page.
    await page.getByRole('button', { name: '用通行密钥登录' }).waitFor(SHORT);
    expect(await page.locator('input[type=password]').count()).toBe(0);
    expect((await h.stored(page))!.session).toBeNull();
    await waitFor(
      'the page to close its leg itself',
      () => h.proxy.closes.some((close) => close.role === 'device' && close.by === 'client'),
      {
        timeoutMs: 4000,
        everyMs: 50,
      },
    );

    const records = h.proxy.records;
    expect(records.length).toBeGreaterThan(20);
    for (const secret of [
      token,
      session.value,
      userHandle,
      'secret-device-name',
      'secret-template-title',
      'vibench_session',
      'vibench_preauth',
      '/api/',
      'clientDataJSON',
      'webauthn',
      '"kind":"versions"',
      '"kind":"request"',
      'set-cookie',
    ])
      expect(contains(records, secret), secret).toBe(false);
    const text = h.proxy.frames
      .filter((frame) => !frame.binary)
      .map((frame) => Buffer.from(frame.bytes).toString())
      .join('\n');
    for (const secret of [token, session.value, 'secret-device-name', '/api/'])
      expect(text.includes(secret), secret).toBe(false);
    // 14: every API call went through the tunnel; the static site was never asked for one.
    expect(h.site.asked.filter((path) => path.startsWith('/api'))).toEqual([]);
    expect(opened.errors).toEqual([]);
  });

  // A4-W's page (pairing-login-spec「配对信封与本地解析」): the fragment goes before anything else, the host
  // names itself over the tunnel, one system verification registers and logs in, then the page reloads to /.
  it('pairs and registers a passkey from an #offer= link in a browser never paired, then uses the app; no token or passkey data on the relay', async () => {
    const h = await start();
    const opened = await h.open({ pair: false });
    const { page } = opened;
    await h.authenticator(page);
    const link = await h.pairingLink();
    const { token } = parseOffer(link, h.origin);
    const requests: string[] = [];
    const logged: string[] = [];
    page.on('request', (request) =>
      requests.push(`${request.url()} ${JSON.stringify(request.headers())} ${request.postData() ?? ''}`),
    );
    page.on('console', (message) => logged.push(message.text()));
    // A visit from outside the page, not a fragment change of the open document.
    await page.goto('about:blank');
    await page.goto(link);
    // The fragment is gone before anything else happens; the host confirmed its name over the tunnel.
    expect(new URL(page.url()).hash).toBe('');
    await page.getByRole('heading', { name: `连接 ${HOST_NAME}` }).waitFor(SHORT);
    expect(await page.getByRole('textbox', { name: '这台设备的名字' }).inputValue()).not.toBe('');
    await page.getByRole('textbox', { name: '这台设备的名字' }).fill('secret-page-device');
    await page.getByRole('button', { name: '添加通行密钥并连接' }).click();
    await home(page);
    expect(new URL(page.url()).pathname).toBe('/');
    const stored = await h.stored(page);
    expect(stored).toMatchObject({
      relayUrl: h.tunnel.url,
      hostId: h.tunnel.hostId,
      pinnedKey: h.pairing().pinnedKey,
      hostName: HOST_NAME,
    });
    expect((stored!.session as { value: string }).value).toMatch(/\S{20,}/);
    // The name typed is the passkey's name on the host, as written.
    expect((await h.passkeys()).map((passkey) => passkey.name)).toEqual(['secret-page-device']);
    await toPrompts(page);
    for (const secret of [
      token,
      'secret-page-device',
      'vibench_preauth',
      'clientDataJSON',
      'webauthn',
      '/api/',
      'set-cookie',
    ])
      expect(contains(h.proxy.records, secret), secret).toBe(false);
    expect(h.site.asked.filter((path) => path.startsWith('/api'))).toEqual([]);
    // Neither a request the page made (the static site's) nor its console ever had the token.
    expect(requests.length).toBeGreaterThan(0);
    expect(requests.filter((request) => request.includes(token))).toEqual([]);
    expect(logged.filter((line) => line.includes(token))).toEqual([]);
    expect(opened.errors).toEqual([]);
  });
});

describe('12 · a relay posing as the host', () => {
  it('the page says it cannot verify the host, keeps the pinned key and does not retry; a reload with the real host connects', async () => {
    const h = await start();
    const session = await h.enrol();
    h.proxy.setFault({ mode: 'wrong-key' });
    const { page } = await h.open({ session });
    await banner(page, `无法验证 ${HOST_NAME} 的身份`).waitFor(SHORT);
    expect((await h.stored(page))!.pinnedKey).toBe(h.pairing().pinnedKey);
    const attempts = h.proxy.frames.filter(
      (frame) => frame.role === 'device' && !frame.binary && frame.direction === 'up',
    ).length;
    h.proxy.clearFault();
    // Any reconnect would come within the Web's first backoff (1 s ± 20 %, apps/web/src/lib/tunnel/connection.ts).
    await page.waitForTimeout(2500);
    // No new device connection: identity_failed is not retried.
    expect(
      h.proxy.frames.filter((frame) => frame.role === 'device' && !frame.binary && frame.direction === 'up').length,
    ).toBe(attempts);
    await page.reload();
    await home(page);
    expect((await h.stored(page))!.pinnedKey).toBe(h.pairing().pinnedKey);
  });
});

describe('13 · replay, tampering and reordering', () => {
  it("replaying the page's recorded handshake and records through the relay executes nothing", async () => {
    const h = await start();
    const { page } = await h.open({ session: await h.enrol(), path: '/v1/prompts/templates/new' });
    await newTemplate(page, 'recorded-once');
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await page.waitForURL(/\/prompts\/templates\/(?!new)/, SHORT);
    expect((await templates(h)).filter((template) => template.title === 'recorded-once')).toHaveLength(1);
    const connection = h.proxy.frames.findLast((frame) => frame.role === 'device')!.connection;
    const recorded = h.proxy.records
      .filter((frame) => frame.connection === connection && frame.direction === 'up')
      .map((frame) => frame.bytes);
    expect(recorded.length).toBeGreaterThan(5);

    const raw = new WebSocket(h.tunnel.url, RELAY_SUBPROTOCOL);
    const received: Buffer[] = [];
    await new Promise<void>((resolve, reject) => {
      raw.on('open', () =>
        raw.send(JSON.stringify({ kind: 'device', relayProtocol: RELAY_PROTOCOL, hostId: h.tunnel.hostId })),
      );
      raw.on('message', (data, binary) => {
        if (!binary) {
          if (JSON.parse(data.toString()).kind === 'paired') for (const record of recorded) raw.send(record);
          return;
        }
        received.push(data as Buffer);
      });
      raw.on('close', () => resolve());
      raw.on('error', reject);
    });
    // A fresh reply to the replayed first message, maybe the host's versions, then the channel closed on the first old record.
    expect(received.length).toBeLessThanOrEqual(2);
    expect((await templates(h)).filter((template) => template.title === 'recorded-once')).toHaveLength(1);
  });

  // One test per direction: the enrolment, the page and three reconnects are the relay's burst of five
  // device connections per host and address (apps/relay/src/config.ts); a sixth would be told rate_limited.
  for (const direction of ['down', 'up'] as const)
    it(`a tampered, replayed or reordered record ${direction} closes the channel; the page opens a new one by itself and keeps working`, async () => {
      const h = await start();
      const { page, errors } = await h.open({ session: await h.enrol() });
      await home(page);
      for (const mode of ['tamper', 'replay', 'reorder'] as const) {
        const closed = h.proxy.closes.filter((close) => close.role === 'device').length;
        const opened = h.proxy.frames.filter(
          (frame) => frame.role === 'device' && !frame.binary && frame.direction === 'up',
        ).length;
        h.proxy.setFault({ mode, direction });
        // A route never seen before asks the host (nothing cached): records both ways, two in a row for reorder.
        await goInApp(page, `/v1/issues/iss_missing_${mode}_${direction}`);
        const mark = h.proxy.frames.length;
        await waitFor(
          `${mode} ${direction} to close the channel`,
          () => h.proxy.closes.filter((close) => close.role === 'device').length > closed,
          {
            timeoutMs: 15_000,
            everyMs: 50,
            describe: () => ({
              fault: h.proxy.current ?? 'spent',
              frames: h.proxy.frames
                .slice(mark)
                .map((f) => `${f.connection}${f.direction === 'up' ? '↑' : '↓'}${f.binary ? f.bytes.length : 'T'}`)
                .join(' '),
            }),
          },
        );
        h.proxy.clearFault();
        // A pending read opens the next tunnel at once (the reconnect banner may not even show); the push channel follows.
        await waitFor(
          'a new tunnel',
          () =>
            h.proxy.frames.filter((frame) => frame.role === 'device' && !frame.binary && frame.direction === 'up')
              .length > opened,
          {
            timeoutMs: 30_000,
            everyMs: 50,
          },
        );
        // A reconnect within two seconds says nothing: the push channel is asked on the connection page.
        await goInApp(page, '/connection');
        await fact(page, '推送通道').getByText('已连接', { exact: true }).waitFor(LONG);
        await notice(page).waitFor({ state: 'detached', ...LONG });
        await goInApp(page, '/');
        await home(page);
      }
      expect(errors.filter((error) => !/WebSocket|ERR_|net::/.test(error))).toEqual([]);
    });
});

describe('16 · versions', () => {
  /** What the runtime does when the network comes back: asks the versions again (apps/web/src/app/runtime.ts). */
  const askAgain = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event('online')));
  /** The page is this build's: by the script its index.html starts with. */
  const pageOf = (page: Page, web: HostedBuild) => {
    const [, entry] = /<script type="module"[^>]* src="([^"]+)"/.exec(readFileSync(join(web.dir, 'index.html'), 'utf8'))!;
    return page.locator(`script[type="module"][src="${entry}"]`).waitFor({ state: 'attached', ...LONG });
  };

  // The page goes with its Mac's versions, whatever is on the site
  // (kb/plans/2026-12-24-continuous-release/phone-page.md「验收标准」1, 3, 6).
  it('the host goes to B while the site is at C, and back: the page follows it, one reload each time, what was being written still there (WebKit)', async () => {
    const h = await start();
    const b = await h.release(API_VERSION + 1);
    const c = await h.release(API_VERSION + 2);
    const { api } = await h.dispatcher();
    const project = await api.addProject(h.tunnel.run.repo('follows'), HOSTED_DEVICE);
    const { page, navigations } = await h.open({
      session: await h.enrol(),
      kind: 'webkit',
      path: `/v1/projects/${project.id}/issues/new`,
    });
    const text = page.getByRole('textbox', { name: '标题' });
    await text.fill('写到一半');
    const loads = navigations.length;
    h.site.publish(b);
    h.site.publish(c);

    await h.tunnel.restartServer(b.apiVersion);
    await pageOf(page, b);
    expect(await text.inputValue()).toBe('写到一半');
    await h.tunnel.restartServer();
    await pageOf(page, h.web);
    expect(await text.inputValue()).toBe('写到一半');

    // The host's answers are read again: the page and the host go together.
    expect(await page.locator('[aria-label="版本提示"]').count()).toBe(0);
    await page.waitForTimeout(1500);
    expect(navigations.length).toBe(loads + 2);
  });

  // Criterion 2. WebKit has no virtual authenticator: there it is followed until the passkey is asked for.
  it.each(['chromium', 'webkit'] as const)(
    'a new phone pairing with a host at B while the site is at C: the page changes and goes on with the same link (%s)',
    async (kind) => {
      const h = await start({ hostApiVersion: API_VERSION + 1 });
      const b = await h.release(API_VERSION + 1);
      h.site.publish(b);
      h.site.publish(await h.release(API_VERSION + 2));
      const context = track(await (await h.browser(kind)).newContext({ viewport: { width: 390, height: 844 } }));
      const page = await context.newPage();
      let loads = 0;
      page.on('load', () => loads++);
      if (kind === 'chromium') await h.authenticator(page);

      await page.goto(await h.pairingLink());

      await pageOf(page, b);
      const add = page.getByRole('button', { name: '添加通行密钥并连接' });
      await add.waitFor(LONG);
      expect(loads).toBe(2);
      expect(new URL(page.url()).hash).toBe('');
      expect(await h.passkeys()).toEqual([]);
      if (kind === 'webkit') return;
      await add.click();
      await home(page);
      expect(await h.passkeys()).toHaveLength(1);
      // The app opens with a load of its own, as after every pairing.
      expect(loads).toBe(3);
    },
  );

  // Nobody asks the versions again in the next two (no online event, no visibility change): before
  // W1 was fixed (3de3860) the first query ran before the tunnel had read its pairing and the version
  // page stayed without a notice.
  it('a host whose page the site has no more: the page says to update the host, unasked; never a reload', async () => {
    const h = await start();
    const c = await h.release(API_VERSION + 2);
    h.site.publish(c);
    h.site.withdraw(h.web);
    // The page's own clock, running as usual until the check moves it.
    const context = await (await h.browser()).newContext({ viewport: { width: 1280, height: 860 } });
    await context.clock.install();
    const opened = await h.open({ session: await h.enrol(), context });
    await opened.page.getByRole('heading', { name: '暂时不能使用' }).waitFor(SHORT);
    const loads = opened.navigations.length;
    await banner(opened.page, '这台 Mac 上的 Vibench 太久没更新').waitFor({ timeout: 8000 });
    await opened.page.getByRole('button', { name: '复制命令' }).waitFor(SHORT);
    const details = opened.page.locator('[aria-label="版本提示"] details');
    expect(await details.getAttribute('open')).toBeNull();
    await h.tunnel.restartServer(c.apiVersion);
    // The page asks the host again every 30 seconds (version-control.ts, watchUpgrade): that long passes at once.
    await opened.page.clock.fastForward(30_000);
    await opened.page.getByRole('heading', { name: '暂时不能使用' }).waitFor({ state: 'detached', ...SHORT });
    await home(opened.page);
    expect(opened.navigations.length).toBe(loads);
    expect((await h.tunnel.localApi('GET', '/api/projects')).status).toBe(200);
  });

  it('W1 · a host upgraded before the static site: the page says no new Web is available and does not reload; the local entry is unaffected', async () => {
    const h = await start();
    const opened = await h.open({ session: await h.enrol() });
    await home(opened.page);
    const loads = opened.navigations.length;
    await h.tunnel.restartServer(API_VERSION + 1);
    await banner(opened.page, '网页还没有这个版本').waitFor(LONG);
    // The decision is made by now (the banner says it); a reload would follow within moments.
    await opened.page.waitForTimeout(2500);
    expect(opened.navigations.length).toBe(loads);
    const local = await h.tunnel.localApi('GET', '/api/version');
    expect(local.status).toBe(200);
    expect(local.json.apiVersion).toBe(API_VERSION + 1);
  });

  // Asked again on purpose: even a fresh look at the versions must not act on the relay's plaintext hint.
  it('a relay lying about the host version in plaintext changes nothing', async () => {
    const h = await start();
    h.proxy.setFault({ mode: 'plain-version' });
    const opened = await h.open({ session: await h.enrol() });
    await home(opened.page);
    const paired = h.proxy.frames.find(
      (frame) => frame.role === 'device' && !frame.binary && frame.direction === 'down',
    );
    expect(JSON.parse(Buffer.from(paired!.bytes).toString()).versions.apiVersion).toBe(API_VERSION);
    const loads = opened.navigations.length;
    await toPrompts(opened.page);
    await askAgain(opened.page);
    await opened.page.waitForTimeout(2000);
    expect(opened.navigations.length).toBe(loads);
    expect(await opened.page.locator('[aria-label="版本提示"]').count()).toBe(0);
  });
});

describe('17 · a lost response', () => {
  it('the write runs once; the page says the result is unconfirmed, reconnects and shows what happened', async () => {
    const h = await start();
    const { page } = await h.open({ session: await h.enrol(), path: '/v1/prompts/templates/new' });
    await newTemplate(page, 'saved-once');
    // Down after arming: the host's credit for the body, then the response — lost, and the device's leg cut.
    h.proxy.setFault({ mode: 'drop-response', nth: 2 });
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await banner(page, '结果未确认').waitFor(SHORT);
    // The connection's own notice, if the reconnect took long enough to have one, goes by itself.
    await notice(page).waitFor({ state: 'detached', ...LONG });
    expect((await templates(h)).filter((template) => template.title === 'saved-once')).toHaveLength(1);
    // The draft is still on the page; what happened is in the list.
    expect(await page.getByLabel('模板名').inputValue()).toBe('saved-once');
    await page.getByRole('link', { name: '提示词' }).first().click();
    await page.getByText('saved-once').first().waitFor(SHORT);
    await page.getByRole('button', { name: '知道了' }).click();
    await banner(page, '结果未确认').waitFor({ state: 'detached', ...SHORT });
    expect((await templates(h)).filter((template) => template.title === 'saved-once')).toHaveLength(1);
  });
});

describe('18 · pressure', () => {
  it('anonymous devices beyond the limits and a control-frame flood leave the logged-in page working', async () => {
    const h = await start();
    const { page } = await h.open({ session: await h.enrol() });
    await home(page);
    const anonymous: TestDevice[] = [];
    let refused = 0;
    for (let n = 0; n < 6; n++) {
      try {
        anonymous.push(await h.tunnel.device());
      } catch {
        refused++;
      }
    }
    expect(refused).toBeGreaterThan(0);
    const flooder = anonymous[0]!;
    for (let batch = 0; batch < 40 && !flooder.closed; batch++) {
      for (let i = 0; i < 150 && !flooder.closed; i++) flooder.send({ kind: 'ping', nonce: `n${batch}-${i}` });
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    await waitFor('the flood to close its own channel', () => flooder.closed, { timeoutMs: 5000, everyMs: 20 });
    await toPrompts(page);
    expect(await notice(page).count()).toBe(0);
    expect((await fetch(`${h.tunnel.local}/healthz`)).status).toBe(200);
    for (const device of anonymous) device.close();
  });
});

describe('18 · a flood the host must refuse', () => {
  /**
   * One loopback address stands for many (src/hosted/relay-limits-hook.ts): its per-address limits and
   * the relay's anonymous limit per host are raised, so that new devices reach the host and its own
   * pool (16 anonymous channels) is what fills up. Everything else is the production relay.
   */
  const MANY_ADDRESSES = {
    anonymousPerIpHost: 1000,
    anonymousPerIp: 1000,
    anonymousPerHost: 1000,
    anonymousGlobal: 1000,
    pendingPerIp: 1000,
    devicePerMinute: 100_000,
    deviceBurst: 100_000,
    deviceIpPerMinute: 100_000,
  };

  it("a sustained host_busy flood leaves the host's control connection and the logged-in page alone; a new device gets in afterwards", async () => {
    const h = await start({ relayLimits: MANY_ADDRESSES });
    const { page } = await h.open({ session: await h.enrol() });
    await home(page);
    const legs = (role: string) => [
      ...new Set(h.proxy.frames.filter((frame) => frame.role === role).map((frame) => frame.connection)),
    ];
    const closed = (connection: number) => h.proxy.closes.some((close) => close.connection === connection);
    const pageLeg = legs('device').filter((connection) => !closed(connection));
    expect(pageLeg).toHaveLength(1);
    // Holders: anonymous channels through the handshake, then idle, until the host has room for no more.
    const holders: TestDevice[] = [];
    let full = '';
    while (!full && holders.length < 20)
      await h.tunnel.device().then(
        (holder) => holders.push(holder),
        (error: Error) => (full = error.message),
      );
    expect(full).toBe('service_unavailable');
    expect(holders.length).toBeGreaterThanOrEqual(14);
    // Devices arriving at about a hundred a second for four seconds, each leaving after 200 ms: the host
    // refuses every one it answers (host_busy, which the relay passes on as service_unavailable).
    let sprayed = 0;
    let refused = 0;
    let inFlight = 0;
    const until = Date.now() + 4000;
    while (Date.now() < until) {
      if (inFlight >= 20) {
        await new Promise((resolve) => setTimeout(resolve, 2));
        continue;
      }
      sprayed++;
      inFlight++;
      const raw = new WebSocket(h.tunnel.url, RELAY_SUBPROTOCOL);
      raw.on('error', () => {});
      raw.on('open', () => {
        raw.send(JSON.stringify({ kind: 'device', relayProtocol: RELAY_PROTOCOL, hostId: h.tunnel.hostId }));
        setTimeout(() => raw.terminate(), 200);
      });
      raw.on('message', (data, binary) => {
        if (!binary && (JSON.parse(data.toString()) as { code?: string }).code === 'service_unavailable') refused++;
      });
      raw.on('close', () => inFlight--);
    }
    await waitFor('the flood to end', () => inFlight === 0, { timeoutMs: 5000, everyMs: 20 });
    expect(sprayed).toBeGreaterThan(200);
    expect(refused).toBeGreaterThanOrEqual(20);
    // Nothing the host holds was closed: its control connection, the page's channel, the holders.
    expect(h.proxy.closes.filter((close) => close.role === 'host')).toEqual([]);
    expect(closed(pageLeg[0]!)).toBe(false);
    expect(holders.filter((holder) => holder.closed)).toEqual([]);
    expect(await h.tunnel.hostCli(['status'])).toMatchObject({ connection: 'connected', lastError: null });
    await toPrompts(page);
    expect(await notice(page).count()).toBe(0);
    // Once the holders leave, a new device completes the handshake.
    for (const holder of holders) holder.close();
    await waitFor('the holders to be gone', async () => (await h.tunnel.relayDevices()).anonymous === 0, {
      timeoutMs: 10_000,
      everyMs: 100,
    });
    const fresh = await h.tunnel.device();
    expect(fresh.closed).toBe(false);
    fresh.close();
  });
});

describe('10, 19 · the relay and the host going away', () => {
  it('relay down: the page says so and comes back by itself after the relay restarts; the local entry never stops', async () => {
    const h = await start();
    const { page } = await h.open({ session: await h.enrol() });
    await home(page);
    await h.tunnel.relay.stop();
    await notice(page).getByText('连不上中转服务', { exact: true }).waitFor(LONG);
    expect((await fetch(`${h.tunnel.local}/healthz`)).status).toBe(200);
    expect((await h.tunnel.localApi('GET', '/api/projects')).status).toBe(200);
    await h.tunnel.startRelay();
    await h.tunnel.connected();
    await comesBack(page, '连不上中转服务');
    await toPrompts(page);
  });

  it('host off: the page says the host is offline; on brings it back by itself', async () => {
    const h = await start();
    const { page } = await h.open({ session: await h.enrol() });
    await home(page);
    await h.tunnel.hostCli(['off']);
    await notice(page).getByText(`${HOST_NAME} 现在不在线`, { exact: true }).waitFor(LONG);
    await notice(page).getByRole('button', { name: '现在重试' }).waitFor(SHORT);
    expect((await fetch(`${h.tunnel.local}/healthz`)).status).toBe(200);
    await h.tunnel.hostCli(['on']);
    await h.tunnel.connected();
    await comesBack(page, `${HOST_NAME} 现在不在线`);
    await toPrompts(page);
  });

  it('a Server started while the relay is down serves the local entry, and joins the relay once it is back', async () => {
    const h = await start();
    await h.tunnel.relay.stop();
    await h.tunnel.restartServer(undefined, { waitForRelay: false });
    expect((await fetch(`${h.tunnel.local}/healthz`)).status).toBe(200);
    expect((await h.tunnel.localApi('GET', '/api/projects')).status).toBe(200);
    expect((await h.tunnel.hostCli(['status'])).connection).not.toBe('connected');
    await h.tunnel.startRelay();
    await h.tunnel.connected();
    const { page } = await h.open({ session: await h.enrol() });
    await home(page);
  });

  it('a relay over quota: the page says it is busy and connects by itself once it is not', async () => {
    const h = await start();
    const session = await h.enrol();
    h.proxy.setFault({ mode: 'quota', delayMs: 2000 });
    const { page } = await h.open({ session });
    await banner(page, '中转服务暂时繁忙').waitFor(SHORT);
    h.proxy.clearFault();
    await home(page);
  });
});

describe('back from the background', () => {
  it('away for more than ten seconds: a new handshake, and no connection notice at any moment', async () => {
    const h = await start();
    const { page } = await h.open({ session: await h.enrol() });
    await home(page);
    const handshakes = () =>
      h.proxy.frames.filter((frame) => frame.role === 'device' && !frame.binary && frame.direction === 'up').length;
    const before = handshakes();
    await page.evaluate(() => {
      const seen = window as unknown as { notices: number };
      seen.notices = 0;
      new MutationObserver(() => {
        if (document.querySelector('[aria-label="连接提示"]')) seen.notices += 1;
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
      let visibility = 'hidden';
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
      document.dispatchEvent(new Event('visibilitychange'));
      // Eleven seconds later, without waiting them.
      const now = Date.now.bind(Date);
      Date.now = () => now() + 11_000;
      visibility = 'visible';
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await waitFor('a new tunnel', () => handshakes() > before, { timeoutMs: 15_000, everyMs: 50 });
    // Read fresh prompts over the recovered tunnel before checking the whole transition.
    await toPrompts(page);
    await page.locator('main a[href^="/v1/prompts/"]').first().waitFor(SHORT);
    expect(await page.evaluate(() => (window as unknown as { notices: number }).notices)).toBe(0);
  });
});

describe('push through the tunnel', () => {
  it('a device coming online shows up live; events missed while disconnected are there after the reconnect', async () => {
    const h = await start();
    const { page } = await h.open({ session: await h.enrol() });
    await home(page);
    const desktop = page.viewportSize()!;
    await page.setViewportSize({ width: 390, height: 844 });
    await home(page);
    await signalBox(page);
    await page.getByRole('group', { name: '设备在线' }).getByText('0/0', { exact: true }).waitFor(SHORT);
    await page.setViewportSize(desktop);
    await signalBox(page);
    const devices = await openDeviceCount(page);
    await expect.poll(() => devices.allTextContents(), SHORT).toEqual(['还没有设备']);
    const { child: dispatcher } = await h.dispatcher();
    // Over the open tunnel's SSE, no reload.
    const loads = h.proxy.closes.length;
    await expect.poll(() => devices.allTextContents(), SHORT).toEqual(['1 台 · 1 台在线']);
    expect(h.proxy.closes.length).toBe(loads);
    // Cut the device's leg, take the Dispatcher away meanwhile: after the reconnect the page has caught up.
    h.proxy.setFault({ mode: 'half-open' });
    await dispatcher.stop('SIGTERM');
    h.proxy.setFault({ mode: 'device-drop' });
    h.proxy.clearFault();
    await expect.poll(() => devices.allTextContents(), LONG).toEqual(['1 台 · 0 台在线']);
  });
});

describe('push through the tunnel: switching the session looked at', () => {
  /** The traffic recorder's summary (apps/web/src/lib/traffic-recorder.ts), as 导出记录 shows it. */
  async function recorded(page: Page): Promise<{
    push: { connections: number; events: { type: string; count: number }[] };
    requests: { routes: { route: string; count: number; failed: number }[] };
  }> {
    const corner = page.getByRole('region', { name: '流量记录' });
    await corner.getByRole('button', { name: '导出记录' }).click();
    const json = JSON.parse(await corner.getByRole('textbox', { name: '记录的 JSON' }).inputValue());
    await corner.getByRole('button', { name: '收起' }).click();
    return json;
  }

  it('the open connection changes its sessions: the new one live, one /api/stream throughout; after the tunnel drops, the latest one still', async () => {
    const h = await start();
    const run = h.tunnel.run;
    const { api } = await h.dispatcher({ codexStub: stubCodex(run) });
    const { issue, first, second } = await seedRunningSessions(api, run, HOSTED_DEVICE);
    const say = async (session: { id: string }, text: string) => {
      await api.sendMessage(session.id, text);
      await api.waitForItem(session.id, 'user_message', {
        match: (item) => item.text === text && item.delivery === 'delivered',
        timeoutMs: SHORT.timeout,
      });
    };
    const shows = (text: string, wait = SHORT) => page.getByText(text, { exact: true }).first().waitFor(wait);
    const watch = (session: { id: string }) => goInApp(page, `/v1/issues/${issue.id}?session=${session.id}`);

    const { page } = await h.open({
      session: await h.enrol(),
      path: `/v1/issues/${issue.id}?session=${first!.id}&vibench-record=on`,
    });
    await page.getByRole('region', { name: '流量记录' }).waitFor(SHORT);
    await say(first!, '甲：连上后说的');
    await shows('甲：连上后说的');

    /** Answered so far: the page's changes of sessions (and how many failed), and its timeline catch-ups. */
    const reads = async () => {
      const { routes } = (await recorded(page)).requests;
      const change = routes.find((route) => route.route === 'PUT /api/stream/:uuid/sessions');
      const catchUps = routes.find((route) => route.route === 'GET /api/sessions/:ses/items?limit');
      return { changes: change?.count ?? 0, failed: change?.failed ?? 0, catchUps: catchUps?.count ?? 0 };
    };

    // Said before the page looks at it, so not pushed: read with its timeline on the first visit.
    await say(second!, '乙：换过来之前说的');
    // Five switches, each to a session the connection did not carry. Each message is sent once the
    // change is answered and the reads it set off are done (the first read on a first visit, the
    // catch-up after it on a return): only the push can bring it.
    for (const [turn, session] of [second, first, second, first, second].entries()) {
      const before = await reads();
      await watch(session!);
      if (turn === 0) await shows('乙：换过来之前说的');
      await expect
        .poll(reads, SHORT)
        .toMatchObject({ changes: before.changes + 1, failed: 0, ...(turn > 0 && { catchUps: before.catchUps + 1 }) });
      await say(session!, `第 ${turn + 1} 次换过来后说的`);
      await shows(`第 ${turn + 1} 次换过来后说的`);
    }
    // No new connection on the way: one push connection opened (the tunnel's EventSource is not a
    // request the recorder sees; it counts the connections it opens), one ready.
    const switched = await recorded(page);
    expect(switched.push.connections).toBe(1);
    expect(switched.push.events.find((event) => event.type === 'ready')?.count).toBe(1);

    // The device's leg goes away and comes back: the page connects again, with the session it looks at now.
    h.proxy.setFault({ mode: 'half-open' });
    await say(second!, '断开期间说的');
    h.proxy.setFault({ mode: 'device-drop' });
    h.proxy.clearFault();
    await shows('断开期间说的', LONG);
    await say(second!, '接回来之后说的');
    await shows('接回来之后说的');
    expect((await recorded(page)).push.connections).toBe(2);
  });
});

describe('two tabs', () => {
  it('logging out in one tab sends the other to the login page', async () => {
    const h = await start();
    const first = await h.open({ session: await h.enrol() });
    await home(first.page);
    const second: HostedPage = { ...first, page: await first.context.newPage() };
    await second.page.goto(`${h.site.url}/`);
    await home(second.page);
    await first.page
      .getByRole('button', { name: /导航与账号|e2e/i })
      .first()
      .click();
    await first.page.getByRole('menuitem', { name: '退出登录' }).click();
    await first.page.getByRole('button', { name: '用通行密钥登录' }).waitFor(SHORT);
    await second.page.getByRole('button', { name: '用通行密钥登录' }).waitFor(SHORT);
    // The logout's 204 end reached the device before its leg closed.
    const logout = h.proxy.closes.filter((close) => close.role === 'device' && close.by === 'client');
    expect(logout.length).toBeGreaterThan(0);
  });
});
