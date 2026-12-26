// Phase 4 (kb/plans/2026-10-29-hosted-pwa-relay/pairing-login.md) in real browsers against the real relay and
// Server: only what takes the browser's own storage, tabs and authenticator together with the host. Two tabs at
// one #offer= link, logging in with a passkey the device already has, a deleted passkey closing what it had
// open, disconnecting this host. No Agent; they run in `pnpm test:hosted`. Numbers in the describe names are the
// spec's acceptance criteria. Every other way pairing goes is held where it is cheap: the flow in
// apps/web/test/pairing-flow.test.ts, what the page says of it in apps/web/test/pair-page.test.tsx, links in
// apps/web/test/pairing-offer.test.ts, disconnecting in apps/web/test/tunnel-disconnect.test.ts, the ends of a
// login in apps/server/test/revocation.test.ts; a first pairing alone is in hosted.test.ts. The relay's rate for
// new pairs is raised (DEVICE_RATE_RAISED); a host's devices from one address still have two anonymous pairs at once.
import { describe, expect, it } from 'vitest';
import type { Page } from 'playwright';
import { DEVICE_RATE_RAISED, HOST_NAME, type HostedHarness, type VirtualAuthenticator } from '../src/hosted/harness.ts';
import { home } from '../src/hosted/home.ts';
import { hostedChecks } from '../src/hosted/suite.ts';
import { parseOffer } from '../src/tunnel/offer.ts';
import { waitFor } from '../src/wait.ts';

const { start } = hostedChecks({ relayLimits: DEVICE_RATE_RAISED });

const SHORT = { timeout: 15_000 };
/** Reconnecting backs off (1, 2, 4… seconds). */
const LONG = { timeout: 60_000 };

const loginPage = (page: Page, options = LONG) => page.getByRole('button', { name: '用通行密钥登录' }).waitFor(options);
const unpaired = (page: Page) => page.getByRole('heading', { name: '连接你的 Mac' }).waitFor(SHORT);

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

const ADD = '添加通行密钥并连接';
const EXISTING = '已有通行密钥，直接登录';

/** Opens a link the way a person does: a visit from outside the page, not a fragment change. */
async function visit(page: Page, link: string): Promise<void> {
  await page.goto('about:blank');
  await page.goto(link);
}

/** Device pairs (proxy connection numbers) with frames and no close yet. */
function openDevices(h: HostedHarness): number[] {
  const closed = new Set(h.proxy.closes.map((close) => close.connection));
  return [
    ...new Set(h.proxy.frames.filter((frame) => frame.role === 'device').map((frame) => frame.connection)),
  ].filter((connection) => !closed.has(connection));
}

/** The device pair that opened since `before` (the page's tunnel). */
function opened(h: HostedHarness, before: number[]): number {
  const fresh = openDevices(h).filter((connection) => !before.includes(connection));
  if (fresh.length !== 1) throw new Error(`expected one new device pair, got ${JSON.stringify(fresh)}`);
  return fresh[0]!;
}

/** How the proxy saw that pair end: `relay` when the host (through the relay) closed it. */
const closeOf = (h: HostedHarness, connection: number) =>
  h.proxy.closes.find((close) => close.connection === connection);

/** The hosted page's menu (desktop width): its last row is 断开这台主机. */
async function disconnectDialog(page: Page, hostName = HOST_NAME): Promise<void> {
  await page
    .getByRole('button', { name: /导航与账号|e2e/i })
    .first()
    .click();
  await page.getByRole('menuitem', { name: '断开这台主机' }).click();
  await page.getByRole('dialog', { name: `断开「${hostName}」？` }).waitFor(SHORT);
}

/** The generation counter of the page's IndexedDB slot (moves on with every pairing and disconnect). */
const generation = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<number | undefined>((done, failed) => {
        const opened = indexedDB.open('vibench-hosted', 1);
        opened.onupgradeneeded = () => opened.result.createObjectStore('state');
        opened.onerror = () => failed(opened.error);
        opened.onsuccess = () => {
          const read = opened.result.transaction('state', 'readonly').objectStore('state').get('generation');
          read.onsuccess = () => {
            opened.result.close();
            done(read.result);
          };
        };
      }),
  );

/**
 * What a person's "clear website data" removes for this origin, with the page left open; the passkeys
 * stay in the authenticator (they are the system's, not the site's). Sent on the authenticator's own
 * CDP session: detaching another session took Chromium's virtual authenticator with it.
 */
async function clearSiteData(h: HostedHarness, authenticator: VirtualAuthenticator): Promise<void> {
  await authenticator.cdp.send('Storage.clearDataForOrigin', {
    origin: h.site.url,
    storageTypes: 'cookies,indexeddb,local_storage,cache_storage,service_workers',
  });
}

describe('pairing spec 1 · pairing from an #offer= link', () => {
  it('two tabs at the same link: the one that pairs first keeps the slot, the other ends up in the app on that pairing without writing its own; a new link changes neither and stays unused', async () => {
    const h = await start();
    const first = await h.open({ pair: false });
    await h.authenticator(first.page);
    const tab = await first.context.newPage();
    const link = await h.pairingLink();
    await visit(first.page, link);
    await visit(tab, link);
    for (const page of [first.page, tab]) await page.getByRole('heading', { name: `连接 ${HOST_NAME}` }).waitFor(SHORT);
    await first.page.getByRole('button', { name: ADD }).click();
    await home(first.page);
    const kept = await h.stored(first.page);
    // The other tab hears of it and loads the app on the pairing that was kept.
    await home(tab);
    expect(await h.stored(tab)).toEqual(kept);
    expect(await generation(tab)).toBe(kept!.generation);
    expect(await h.passkeys()).toHaveLength(1);

    // Paired already: a new link says so, and goes on with the pairing and login there are.
    const another = await h.pairingLink();
    await visit(tab, another);
    expect(new URL(tab.url()).hash).toBe('');
    await tab.getByRole('heading', { name: `这台设备已经配对了 ${HOST_NAME}` }).waitFor(SHORT);
    expect(await h.stored(tab)).toEqual(kept);
    await tab.getByRole('button', { name: `继续使用 ${HOST_NAME}` }).click();
    await home(tab);
    expect(await h.stored(tab)).toMatchObject({ generation: kept!.generation, hostId: kept!.hostId });
    const device = await h.tunnel.device();
    const unused = await device.request('/api/auth/passkey/link', 'POST', { token: parseOffer(another, h.origin).token });
    expect(unused.status, unused.text).toBe(200);
    device.close();
    expect(first.errors).toEqual([]);
  });
});

describe('pairing spec 2 · a device that already has a passkey for this host', () => {
  it('site data cleared: the used link finds the host and logs in with the passkey already there; nothing is registered again', async () => {
    const h = await start();
    const { page } = await h.open({ pair: false });
    const authenticator = await h.authenticator(page);
    const link = await h.pairingLink();
    await visit(page, link);
    await page.getByRole('button', { name: ADD }).click();
    await home(page);
    await clearSiteData(h, authenticator);
    await visit(page, `${h.site.url}/`);
    await unpaired(page);
    expect(await h.stored(page)).toBeUndefined();

    await visit(page, link);
    await page.getByText('这条配对链接已经用过了').first().waitFor(SHORT);
    await page.getByRole('button', { name: EXISTING }).click();
    await home(page);
    // The name comes from the host after logging in (GET /api/relay/status), not from the link.
    expect(await h.stored(page)).toMatchObject({ hostId: h.tunnel.hostId, hostName: HOST_NAME });
    expect((await h.stored(page))!.session).not.toBeNull();
    expect(await h.passkeys()).toHaveLength(1);
  });
});

describe('pairing spec 4 · revocation closes open streams at once', () => {
  it("deleting a passkey closes every channel and push stream of its logins at once, idle ones included; another passkey's page keeps working", async () => {
    const h = await start();
    const one = await h.enrolment('key one');
    // Another device of the same synced key: its channel stays open and silent.
    const { device: silent } = await h.login(one.authenticator, { keep: true });
    // The local entry takes the password only (decision 41): this login's cookie opens no push stream
    // there. Its push stream is the page's, inside the page's tunnel below.
    const local = await fetch(`${h.tunnel.local}/api/stream`, {
      headers: { cookie: `vibench_session=${one.session.value}`, ...h.tunnel.localVersions },
    });
    expect(local.status).toBe(401);
    let before = openDevices(h);
    const first = await h.open({ session: one.session });
    await home(first.page);
    const firstPair = opened(h, before);
    const two = await h.enrolment('key two');
    before = openDevices(h);
    const second = await h.open({ session: two.session });
    await home(second.page);
    const secondPair = opened(h, before);
    const silentPair = openDevices(h).find((connection) => connection !== firstPair && connection !== secondPair)!;

    const id = (await h.passkeys()).find((passkey) => passkey.name === 'key one')!.id;
    expect((await h.tunnel.localApi('DELETE', `/api/passkeys/${id}`)).status).toBe(204);
    // Nobody asked anything: the host closed them.
    await waitFor(
      'every channel and stream of key one to close',
      () => silent!.closed && closeOf(h, firstPair)?.by === 'relay' && closeOf(h, silentPair)?.by === 'relay',
      {
        timeoutMs: 3000,
        everyMs: 20,
        describe: () => ({ silent: silent!.closed, closes: h.proxy.closes }),
      },
    );
    await loginPage(first.page);
    // The pairing stays; loading the page again does not bring the refused login back.
    expect((await h.stored(first.page))!.hostId).toBe(h.tunnel.hostId);
    await first.page.reload();
    await loginPage(first.page);
    // Key two: never closed, still answering.
    expect(closeOf(h, secondPair)).toBeUndefined();
    await toPrompts(second.page);
    expect(closeOf(h, secondPair)).toBeUndefined();
    expect((await h.passkeys()).map((passkey) => passkey.name)).toEqual(['key two']);
  });

  it('a passkey deleted while its page is open: the page is cut off, logging in with that key is refused, and 断开这台主机 lets it pair again', async () => {
    const h = await start();
    const { page } = await h.open({ pair: false });
    const authenticator = await h.authenticator(page);
    await visit(page, await h.pairingLink());
    await page.getByRole('button', { name: ADD }).click();
    await home(page);
    const id = (await h.passkeys())[0]!.id;
    expect((await h.tunnel.localApi('DELETE', `/api/passkeys/${id}`)).status).toBe(204);
    await loginPage(page);
    await page.getByRole('button', { name: '用通行密钥登录' }).click();
    // The authenticator still offers the deleted key; the host does not know it (401 passkey_unknown).
    await page
      .getByRole('alert')
      .getByText('这台设备上没有这台 Mac 能用的通行密钥。在 Mac 上生成配对链接，重新添加。')
      .waitFor(SHORT);
    // …and the page asked the system to forget it (signalUnknownCredential), which Chromium does.
    const held = async () =>
      (
        (await authenticator.cdp.send('WebAuthn.getCredentials', { authenticatorId: authenticator.id! })) as {
          credentials: unknown[];
        }
      ).credentials.length;
    await expect.poll(held, SHORT).toBe(0);
    await page.getByRole('button', { name: '断开这台主机' }).click();
    await page.getByRole('button', { name: '确认断开' }).click();
    await unpaired(page);
    // A new link registers a new key (the deleted one is not in excludeCredentials any more).
    await visit(page, await h.pairingLink());
    await page.getByRole('button', { name: ADD }).click();
    await home(page);
    expect(await h.passkeys()).toHaveLength(1);
  });
});

describe('pairing spec 5 · disconnecting this host', () => {
  it('from the menu: every tab forgets the pairing, the login, the drafts and the address, other settings stay; a new tab is unpaired; the passkey stays on the host', async () => {
    const h = await start();
    const session = await h.enrol();
    const first = await h.open({ session, path: '/v1/prompts' });
    await first.page.getByRole('heading', { name: '提示词' }).first().waitFor(SHORT);
    const tab = await first.context.newPage();
    await tab.goto(`${h.site.url}/`);
    await home(tab);
    for (const page of [first.page, tab])
      await page.evaluate(() => {
        sessionStorage.setItem('vibench:question-draft:ses_x:req_x', JSON.stringify({ answers: {} }));
        sessionStorage.setItem('vibench:reload-drafts', JSON.stringify({ somewhere: 'a draft' }));
        localStorage.setItem('vibench.theme.v1', 'dark');
      });
    const was = await generation(first.page);
    await disconnectDialog(first.page);
    await first.page.getByRole('button', { name: '确认断开' }).click();
    await unpaired(first.page);
    await unpaired(tab);
    // Nothing of the old host's addresses is where the next pairing starts.
    expect(new URL(first.page.url()).pathname).toBe('/');
    expect(await h.stored(first.page)).toBeUndefined();
    expect(await generation(first.page)).toBe(was! + 1);
    for (const page of [first.page, tab]) {
      const kept = await page.evaluate(() => ({
        session: Object.keys(sessionStorage),
        local: Object.keys(localStorage),
      }));
      expect(kept.session.filter((key) => key.startsWith('vibench:'))).toEqual([]);
      expect(kept.local).toContain('vibench.theme.v1');
      expect(kept.local).not.toContain('vibench-hosted-disconnect');
    }
    await waitFor('both tabs to close their tunnels', () => h.proxy.devices === 0, { timeoutMs: 5000, everyMs: 50 });
    const later = await first.context.newPage();
    await later.goto(`${h.site.url}/`);
    await unpaired(later);
    expect(await h.passkeys()).toHaveLength(1);
  });
});

describe("one RP for every host (pairing spec「风险与待定」: the system picker may offer another host's passkey)", () => {
  // A4-I finding (private archive: 2026-11-02-hosted-relay-pair-int.md「交给协调者」1), fixed in T12c/T13c:
  // the host answers passkey_other_host for a key whose user handle is not its own, the page says the
  // key is another Mac's and sends no signal (signalUnknownCredential would make Chromium remove it,
  // rpId app.vibench.dev for every host), and the person picks again.
  it("another host's passkey offered here is refused, and the browser keeps it for its own host", async () => {
    const h = await start();
    const other = await h.otherHost('Orbit');
    const { page } = await h.open({ pair: false });
    const authenticator = await h.authenticator(page);
    await visit(page, await other.pairingLink());
    await page.getByRole('heading', { name: '连接 Orbit' }).waitFor(SHORT);
    await page.getByRole('button', { name: ADD }).click();
    await home(page);
    const [theirs] = await authenticator.credentials();
    await disconnectDialog(page, 'Orbit');
    await page.getByRole('button', { name: '确认断开' }).click();
    await unpaired(page);
    await visit(page, await h.pairingLink());
    await page.getByRole('button', { name: ADD }).click();
    await home(page);
    const ours = (await authenticator.credentials()).find(
      (credential) => credential.credentialId !== theirs!.credentialId,
    )!;
    await page
      .getByRole('button', { name: /导航与账号|e2e/i })
      .first()
      .click();
    await page.getByRole('menuitem', { name: '退出登录' }).click();
    await loginPage(page, SHORT);
    // In the system picker the person takes the other host's passkey (ours is set aside so that it is the one offered).
    const setAside = await authenticator.take(ours.credentialId);
    await page.getByRole('button', { name: '用通行密钥登录' }).click();
    await page.getByRole('alert').getByText('这把通行密钥是别的 Mac 的').waitFor(SHORT);
    await page
      .getByText(`系统把所有 Mac 的通行密钥列在一起。再点一次「用通行密钥登录」，换一把 ${HOST_NAME} 的。`, { exact: false })
      .waitFor(SHORT);
    // Time for a signal the page might send; refused here is not deleted there.
    await page.waitForTimeout(1000);
    const held = async () => (await authenticator.credentials()).map((credential) => credential.credentialId);
    expect(await held()).toEqual([theirs!.credentialId]);
    // Picking again, this host's passkey (the other one set aside so that ours is offered).
    const theirsAside = await authenticator.take(theirs!.credentialId);
    await authenticator.put(setAside);
    await page.getByRole('button', { name: '用通行密钥登录' }).click();
    await home(page);
    await authenticator.put(theirsAside);
    expect(await other.passkeys()).toHaveLength(1);
    expect((await held()).sort()).toEqual([ours.credentialId, theirs!.credentialId].sort());
  });
});
