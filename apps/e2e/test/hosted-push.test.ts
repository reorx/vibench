// Phase 5 (kb/plans/2026-10-29-hosted-pwa-relay/hosted-push.md) in a real browser against the real relay and
// Server: turning notifications on in the hosted page, what the host sends (to the check's push
// service, src/hosted/push-sink.ts, before encryption), what the hosted build's service worker shows
// for it (pushes delivered over CDP, src/hosted/push-browser.ts) and where a click goes, revocation,
// and the security review's fixes that only show in a real hosted stack. No Agent; they run in
// `pnpm test:hosted`; the whole chain from a real waiting Issue is test/hosted-push.e2e.test.ts.
// Numbers in the describe names are the spec's acceptance criteria. Each test keeps to the relay's two
// anonymous pairs for one address; its rate for new pairs is raised (DEVICE_RATE_RAISED).
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { BrowserContext, Page } from 'playwright';
import {
  pushEnvelopes,
  pushMalformed,
  pushOtherVersions,
  PUSH_FIXTURE_HOST_ID,
} from '@vibench/connection/fixtures/push';
import { API_VERSION } from '@vibench/connection/version';
import {
  DEVICE_RATE_RAISED,
  HOST_NAME,
  type HostedHarness,
  type HostedPage,
  type VirtualAuthenticator,
} from '../src/hosted/harness.ts';
import { home } from '../src/hosted/home.ts';
import { hostedChecks } from '../src/hosted/suite.ts';
import {
  clearNotifications,
  clickNotification,
  deliverPush,
  holdShowsForReads,
  notifications,
  postFromWorker,
  serviceWorker,
  shown,
} from '../src/hosted/push-browser.ts';
import { waitFor } from '../src/wait.ts';

const { start } = hostedChecks({ push: {}, relayLimits: DEVICE_RATE_RAISED });

const SHORT = { timeout: 15_000 };
const LONG = { timeout: 60_000 };

const GENERIC = 'Vibench 有新的待处理事项。';
const OTHER_HOST = '这条通知来自之前的主机。';
/** The harness gives every page the permission, so what is left to turn on is the push. */
const SUBSCRIBE = '开启推送';
const ENABLE = '开启系统通知';
const ON = '会收到通知';

const loginPage = (page: Page, options = LONG) => page.getByRole('button', { name: '用通行密钥登录' }).waitFor(options);
const unpaired = (page: Page) => page.getByRole('heading', { name: '连接你的 Mac' }).waitFor(SHORT);

/** A route change inside the app (React Router follows popstate), not a page load: no new tunnel. */
async function goInApp(page: Page, path: string): Promise<void> {
  await page.evaluate((to) => {
    history.pushState({}, '', to);
    dispatchEvent(new PopStateEvent('popstate'));
  }, path);
}

/**
 * A browser paired and logged in the way a person does it: the pairing link, a passkey made by
 * Chromium's virtual authenticator, which logs in again later.
 */
async function pairedBrowser(
  h: HostedHarness,
  name = 'e2e phone',
): Promise<HostedPage & { authenticator: VirtualAuthenticator }> {
  const opened = await h.open({ pair: false });
  const authenticator = await h.authenticator(opened.page);
  const link = await h.pairingLink();
  await opened.page.goto('about:blank');
  await opened.page.goto(link);
  await opened.page.getByRole('textbox', { name: '这台设备的名字' }).fill(name);
  await opened.page.getByRole('button', { name: '添加通行密钥并连接' }).click();
  await home(opened.page);
  return { ...opened, authenticator };
}

/** The notifications page's 开启推送, until it says 会收到通知. */
async function enableNotifications(page: Page): Promise<void> {
  await goInApp(page, '/notifications');
  await page.getByRole('button', { name: SUBSCRIBE }).click();
  await page.getByRole('heading', { name: ON }).waitFor(SHORT);
}

type Subscription = {
  id: string;
  name: string;
  endpoint: string;
  deliveryScope: 'local' | 'hosted';
  hostId: string | null;
  requiresReenable: boolean;
  [key: string]: unknown;
};

/** The account's push subscriptions, as the local entry lists them. */
async function subscriptions(h: HostedHarness): Promise<Subscription[]> {
  const listed = await h.tunnel.localApi('GET', '/api/push');
  expect(listed.status).toBe(200);
  return listed.json.subscriptions;
}

/** The notifications' public record beside the pairing (vibench-hosted / state / notice). */
const noticeRecord = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<Record<string, unknown> | undefined>((done, failed) => {
        const opened = indexedDB.open('vibench-hosted', 1);
        opened.onerror = () => failed(opened.error);
        opened.onsuccess = () => {
          const read = opened.result.transaction('state', 'readonly').objectStore('state').get('notice');
          read.onsuccess = () => {
            opened.result.close();
            done(read.result ?? undefined);
          };
        };
      }),
  );

/** The hosted page's menu (desktop width): its last row is 断开这台主机. */
async function disconnect(page: Page): Promise<void> {
  await page
    .getByRole('button', { name: /导航与账号|e2e/i })
    .first()
    .click();
  await page.getByRole('menuitem', { name: '断开这台主机' }).click();
  await page.getByRole('dialog', { name: `断开「${HOST_NAME}」？` }).waitFor(SHORT);
  await page.getByRole('button', { name: '确认断开' }).click();
  await unpaired(page);
}

async function logout(page: Page): Promise<void> {
  await page
    .getByRole('button', { name: /导航与账号|e2e/i })
    .first()
    .click();
  await page.getByRole('menuitem', { name: '退出登录' }).click();
  await loginPage(page, SHORT);
}

/** A real Issue on the host (a project needs its Dispatcher), for notifications to be about. */
async function issueOnHost(h: HostedHarness, title: string): Promise<string> {
  const { api } = await h.dispatcher();
  const project = await api.addProject(h.tunnel.run.repo('push'), 'dsp_hosted');
  return (await api.createIssue(project.id, { title, description: `${title} 的描述` })).issue.id;
}

/** A current attention notice from this host about `issueId` (the shape of the shared fixture). */
function attentionFrom(
  h: HostedHarness,
  issueId: string,
  title: string,
  hostId: string | null = h.tunnel.hostId,
): string {
  const { notice } = pushEnvelopes.hostedAttention;
  return JSON.stringify({
    apiVersion: API_VERSION,
    hostId,
    notice: { ...notice, issue: { ...notice.issue, id: issueId, title } },
  });
}

const pathOf = (page: Page) => new URL(page.url()).pathname + new URL(page.url()).search;

describe('push spec 1 · turning notifications on in the hosted page', () => {
  it('makes a hosted subscription of this host and this passkey whatever the body says; the host sends the fixed envelope; the local entry stays local', async () => {
    const h = await start();
    const { page, context } = await pairedBrowser(h);
    await enableNotifications(page);
    const held = h.browserPush(context).current()!;
    expect(held).not.toBeNull();

    const [row] = await subscriptions(h);
    expect(row).toMatchObject({
      deliveryScope: 'hosted',
      hostId: h.tunnel.hostId,
      requiresReenable: false,
      endpoint: held.endpoint,
    });
    for (const secret of ['passkeyId', 'keys', 'p256dh', 'auth', 'authorizationRevision'])
      expect(row).not.toHaveProperty(secret);
    await page.getByRole('listitem').filter({ hasText: '这台' }).getByText('正常').waitFor(SHORT);
    const stored = await h.stored(page);
    expect(await noticeRecord(page)).toEqual({
      schema: 1,
      mode: 'hosted',
      generation: stored!.generation,
      activeHostId: h.tunnel.hostId,
      notificationEnabled: true,
    });

    // What the host sent, before encryption: the fixed envelope, nothing else, under the budget.
    const enabled = await h.push!.next(held.endpoint, 1, 'the enabled push');
    expect(enabled.envelope).toEqual({ apiVersion: API_VERSION, hostId: h.tunnel.hostId, notice: { kind: 'enabled' } });
    expect(enabled.keys).toEqual(held.keys);
    expect(enabled).toMatchObject({ topic: null, TTL: 0, urgency: 'high', contentEncoding: 'aes128gcm' });
    expect(enabled.bytes).toBeLessThanOrEqual(3000);
    // It reaches the hosted build's worker as it is, and is shown with the fixed data.
    const worker = await serviceWorker(context);
    await deliverPush(page, enabled.payload);
    expect(await shown(worker, 1)).toEqual({
      title: '通知已开启',
      body: '有 Issue 等你处理时，这台设备会收到通知。',
      tag: '',
      data: { kind: 'vibench-notice', hostId: h.tunnel.hostId, apiVersion: API_VERSION, path: '/notifications' },
    });

    await page.getByRole('button', { name: '发一条测试通知' }).click();
    await page.getByText('测试通知已发出，等系统弹出来。').waitFor(SHORT);
    expect((await h.push!.next(held.endpoint, 2, 'the test push')).envelope).toEqual({
      apiVersion: API_VERSION,
      hostId: h.tunnel.hostId,
      notice: { kind: 'test' },
    });

    // A device channel's body cannot choose the entrance, the host or the passkey.
    const other = await h.enrolment('second passkey', { keep: true });
    const forged = await other.device!.request('/api/push/subscriptions', 'POST', {
      endpoint: 'https://fcm.googleapis.com/fcm/send/e2e-forged',
      keys: held.keys,
      name: 'forged',
      deliveryScope: 'local',
      hostId: PUSH_FIXTURE_HOST_ID,
      passkeyId: 'pk_forged',
      authorizationRevision: 7,
    });
    expect(forged.status).toBe(200);
    expect(forged.json.subscription).toMatchObject({
      deliveryScope: 'hosted',
      hostId: h.tunnel.hostId,
      requiresReenable: false,
    });
    // The same endpoint from the local entry belongs to another owner: refused, the hosted row unchanged.
    const local = await h.tunnel.localApi('POST', '/api/push/subscriptions', {
      endpoint: held.endpoint,
      keys: held.keys,
      name: 'local',
    });
    expect(local.status).toBe(409);
    expect(local.json.error.code).toBe('push_subscription_scope_mismatch');
    // A password login carried into the tunnel is no hosted login (pairing spec 3): 401, nothing written.
    other.device!.cookies.set('vibench_session', h.tunnel.localCookie.split('=')[1]!);
    const withPassword = await other.device!.request('/api/push/subscriptions', 'POST', {
      endpoint: 'https://fcm.googleapis.com/fcm/send/e2e-password',
      keys: held.keys,
      name: 'password',
    });
    expect(withPassword.status).toBe(401);
    // The local entry's own subscription is local, with no host, even though the host is on the relay.
    const own = await h.tunnel.localApi('POST', '/api/push/subscriptions', {
      endpoint: 'https://fcm.googleapis.com/fcm/send/e2e-local',
      keys: held.keys,
      name: 'Mac',
    });
    expect(own.status).toBe(200);
    expect(own.json.subscription).toMatchObject({ deliveryScope: 'local', hostId: null });
    expect(
      (await h.push!.next('https://fcm.googleapis.com/fcm/send/e2e-local', 1, 'the local enabled push')).envelope,
    ).toEqual({
      apiVersion: API_VERSION,
      hostId: null,
      notice: { kind: 'enabled' },
    });
    expect((await subscriptions(h)).map((s) => [s.name, s.deliveryScope])).toEqual([
      [expect.any(String), 'hosted'],
      ['forged', 'hosted'],
      ['Mac', 'local'],
    ]);
    // The hosted build's licenses carry the workspace packages' notices (security review 16).
    const licenses = readFileSync(join(h.web.dir, 'third-party-licenses.md'), 'utf8');
    expect(licenses).toContain('## @vibench/noise (workspace package)');
    expect(licenses).toMatch(/Paseo/);
  });
});

describe('push spec 3, 4 · what the service worker shows', () => {
  it('content only for this host while on; another host, a local notice, other versions and malformed payloads say nothing of what they are about', async () => {
    const h = await start();
    const issueId = await issueOnHost(h, '推送的 Issue');
    const { page, context } = await pairedBrowser(h);
    await enableNotifications(page);
    const worker = await serviceWorker(context);
    await clearNotifications(worker);
    const seen: string[] = [];
    const show = async (payload: string) => {
      await clearNotifications(worker);
      await deliverPush(page, payload);
      const one = await shown(worker, 1);
      seen.push(JSON.stringify(one));
      return one;
    };

    // A read of the notifications that reaches Chromium while one is being shown makes it forget that
    // one (KI-92, see shown()). The first show waits for such a read: shown() must not make one.
    await holdShowsForReads(worker, 300);
    const current = await show(attentionFrom(h, issueId, '推送的 Issue'));
    await holdShowsForReads(worker, 0);
    expect(current).toMatchObject({
      title: '#12 推送的 Issue',
      body: 'vibench · 提问\n用哪种数据库？',
      tag: `vibench:${h.tunnel.hostId}:${issueId}`,
      data: { kind: 'vibench-notice', hostId: h.tunnel.hostId, apiVersion: API_VERSION, path: `/v1/issues/${issueId}` },
    });

    const elsewhere = await show(attentionFrom(h, issueId, '别的主机的 Issue', PUSH_FIXTURE_HOST_ID));
    expect(elsewhere).toMatchObject({
      title: 'Vibench',
      body: OTHER_HOST,
      data: { hostId: PUSH_FIXTURE_HOST_ID, path: '/' },
    });
    // hostId null is the local entry's: never this hosted page's current host.
    const local = await show(JSON.stringify(pushEnvelopes.localAttention));
    expect(local).toMatchObject({ title: 'Vibench', body: OTHER_HOST });
    // Another version: its notice is not read. From this host, the generic words; the shell of
    // another host (or none) still tells it came from elsewhere.
    for (const other of pushOtherVersions) {
      const mine = await show(JSON.stringify({ ...other, hostId: h.tunnel.hostId }));
      expect([mine.body, mine.data.path], JSON.stringify(other)).toEqual([GENERIC, '/']);
      const theirs = await show(JSON.stringify(other));
      expect([theirs.body, theirs.data.path], JSON.stringify(other)).toEqual([OTHER_HOST, '/']);
    }
    expect(seen.join('\n')).not.toContain('evil.test');
    for (const { name, text } of pushMalformed.slice(0, 12)) {
      const seen = await show(text);
      expect([seen.title, seen.body, seen.data.path], name).toEqual(['Vibench', GENERIC, '/']);
    }
    // Nothing of another host's notice was read: not its title, not its Issue.
    expect(seen.join('\n')).not.toContain('别的主机的 Issue');

    // Turned off here (same host): only the generic one.
    await page.getByRole('button', { name: '在这台设备上关闭' }).click();
    await page.getByRole('button', { name: ENABLE }).waitFor(SHORT);
    expect(await noticeRecord(page)).toMatchObject({ activeHostId: h.tunnel.hostId, notificationEnabled: false });
    expect((await show(attentionFrom(h, issueId, '推送的 Issue'))).body).toBe(GENERIC);
  });
});

describe('push spec 3 · where a click goes', () => {
  it('an open window goes to the Issue; with none, the entry opens it after the tunnel and the login, logged out through the passkey; another host and other versions never open an Issue', async () => {
    const h = await start();
    const issueId = await issueOnHost(h, '点开的 Issue');
    const { page, context, authenticator } = await pairedBrowser(h);
    await enableNotifications(page);
    const worker = await serviceWorker(context);
    await goInApp(page, '/');
    await home(page);

    // An open window: the worker tells it the entry, the page checks it again and goes there itself.
    await deliverPush(page, attentionFrom(h, issueId, '点开的 Issue'));
    await shown(worker, 1);
    expect(await clickNotification(worker, { tag: `vibench:${h.tunnel.hostId}:${issueId}` })).toBeNull();
    await page.waitForURL(`**/v1/issues/${issueId}`, SHORT);
    await page.getByText('点开的 Issue').first().waitFor(SHORT);
    expect(await notifications(worker)).toHaveLength(0);

    // No window: what the worker would open is the same-origin entry, with nothing secret in it.
    await deliverPush(page, attentionFrom(h, issueId, '点开的 Issue'));
    await shown(worker, 1);
    const entry = await clickNotification(worker, { cold: true });
    expect(entry).toBe(`/notification?host=${h.tunnel.hostId}&version=${API_VERSION}&issue=${issueId}`);
    const cold = await context.newPage();
    await cold.goto(`${h.site.url}${entry}`);
    await cold.waitForURL(`**/v1/issues/${issueId}`, LONG);
    await cold.getByText('点开的 Issue').first().waitFor(SHORT);
    await cold.close();

    // Logged out (notifications stay on): the entry asks for the passkey first, then goes on to the Issue.
    await logout(page);
    expect(await noticeRecord(page)).toMatchObject({ notificationEnabled: true, activeHostId: h.tunnel.hostId });
    await page.goto(`${h.site.url}${entry}`);
    await loginPage(page);
    expect(new URL(page.url()).pathname).toBe('/login');
    await page.getByRole('button', { name: '用通行密钥登录' }).click();
    await page.waitForURL(`**/v1/issues/${issueId}`, LONG);
    expect(authenticator.id).toBeDefined();

    // Another host's entry explains and opens nothing of this host's Issue with that ID.
    await page.goto(`${h.site.url}/notification?host=${PUSH_FIXTURE_HOST_ID}&version=${API_VERSION}&issue=${issueId}`);
    await page.getByRole('heading', { name: '这条通知来自之前的主机' }).waitFor(SHORT);
    await page.getByRole('link', { name: '回到首页', exact: true }).last().waitFor(SHORT);
    await page.getByRole('link', { name: '去「通知」页' }).waitFor(SHORT);
    expect(await page.getByText('点开的 Issue').count()).toBe(0);
    // Another version, a path of its own, a path, a backslash or an address for an Issue: home.
    // Inside the app (the entry page reads the address the same way), so no new tunnel each time.
    for (const odd of [
      `/notification?host=${h.tunnel.hostId}&version=${API_VERSION + 1}&issue=${issueId}`,
      `/notification?host=${h.tunnel.hostId}&version=${API_VERSION}&issue=${issueId}&path=%2Fissues%2Fx`,
      `/notification?host=${h.tunnel.hostId}&version=${API_VERSION}&issue=..%2F..%2Faccount`,
      `/notification?host=${h.tunnel.hostId}&version=${API_VERSION}&issue=%5C%5Cevil.test%5Cx`,
      `/notification?host=${h.tunnel.hostId}&version=${API_VERSION}&issue=https%3A%2F%2Fevil.test%2F`,
    ]) {
      await goInApp(page, '/notifications');
      await page.getByRole('heading', { name: '通知' }).first().waitFor(SHORT);
      await goInApp(page, odd);
      await page.waitForURL((url) => url.pathname === '/', SHORT);
      await home(page);
      expect(page.url()).not.toContain('evil.test');
    }
  });

  it('two tabs: an entry read before the pairing changed goes home; an old worker message with a path is not followed; after a disconnect the old host only says so', async () => {
    const h = await start();
    const issueId = await issueOnHost(h, '两个标签页的 Issue');
    const first = await pairedBrowser(h);
    const { context } = first;
    await enableNotifications(first.page);
    const worker = await serviceWorker(context);
    const second = await context.newPage();
    await second.goto(`${h.site.url}/`);
    await home(second);
    await goInApp(first.page, '/');
    await home(first.page);
    const generation = (await noticeRecord(second))!.generation as number;
    const entry = `/notification?host=${h.tunnel.hostId}&version=${API_VERSION}&issue=${issueId}`;

    // The generation the worker read is not this pairing's: neither tab follows it.
    expect(await postFromWorker(worker, { type: 'vibench:notice', entry, generation: generation - 1 })).toBe(2);
    await new Promise((done) => setTimeout(done, 1000));
    expect([pathOf(first.page), pathOf(second)]).toEqual(['/', '/']);
    // A worker before this one's message ({path}): never followed.
    await postFromWorker(worker, { type: 'vibench:open', path: `/v1/issues/${issueId}` });
    await new Promise((done) => setTimeout(done, 1000));
    expect([pathOf(first.page), pathOf(second)]).toEqual(['/', '/']);
    // The same entry with this pairing's generation: followed (the control), by both tabs. The first
    // is disconnected below where it went: its Issue page may still be loading (KI-108).
    await postFromWorker(worker, { type: 'vibench:notice', entry, generation });
    await second.waitForURL(`**/v1/issues/${issueId}`, SHORT);
    await first.page.waitForURL(`**/v1/issues/${issueId}`, SHORT);

    // Disconnecting in the first tab: the host deletes this device's subscription, the browser drops
    // it, the record says no host; a notice of that host now only says it came from the previous one.
    const held = h.browserPush(context).current()!;
    const login = (await h.stored(first.page))!.session as { value: string };
    await disconnect(first.page);
    await unpaired(second);
    // The host ended this device's login too (security review 10): the old cookie is refused.
    const probe = await h.tunnel.device();
    probe.cookies.set('vibench_session', login.value);
    expect((await probe.request('/api/auth/me')).status).toBe(401);
    probe.close();
    expect(h.browserPush(context).current()).toBeNull();
    expect((await subscriptions(h)).filter((s) => s.endpoint === held.endpoint)).toEqual([]);
    expect(await noticeRecord(first.page)).toMatchObject({ activeHostId: null, notificationEnabled: false });
    await clearNotifications(worker);
    await deliverPush(first.page, attentionFrom(h, issueId, '两个标签页的 Issue'));
    expect(await shown(worker, 1)).toMatchObject({ title: 'Vibench', body: OTHER_HOST, tag: 'vibench:other-host' });
    // Clicked: an unpaired page at /, saying where the notification came from.
    expect(await clickNotification(worker, { cold: true })).toBe(`/notification?host=${h.tunnel.hostId}`);
    await second.goto(`${h.site.url}/notification?host=${h.tunnel.hostId}`);
    await unpaired(second);
    expect(new URL(second.url()).pathname).toBe('/');
    await second.getByText('这条通知来自之前的主机').first().waitFor(SHORT);
  });
});

describe('push spec 1, 2 · revocation and the subscription lifecycle', () => {
  it('deleting the passkey deletes its subscription and the pending retry never sends; the local one is retried as before', async () => {
    const h = await start({ push: { retryMs: 1500 } });
    const { page, context } = await pairedBrowser(h);
    const passkey = (await h.passkeys())[0]!;
    // The enabled push fails once (5xx): the host will try again in 1.5 seconds.
    h.push!.answer([500]);
    await enableNotifications(page);
    const held = h.browserPush(context).current()!;
    await h.push!.next(held.endpoint, 1, 'the failed enabled push');
    expect((await h.tunnel.localApi('DELETE', `/api/passkeys/${passkey.id}`)).status).toBe(204);
    expect((await subscriptions(h)).filter((s) => s.endpoint === held.endpoint)).toEqual([]);
    // The control: a local subscription's first push fails the same way and is retried.
    h.push!.answer([500]);
    const local = await h.tunnel.localApi('POST', '/api/push/subscriptions', {
      endpoint: 'https://fcm.googleapis.com/fcm/send/e2e-local',
      keys: held.keys,
      name: 'Mac',
    });
    expect(local.status).toBe(200);
    await h.push!.next('https://fcm.googleapis.com/fcm/send/e2e-local', 2, 'the local retry', 10_000);
    expect(h.push!.to(held.endpoint)).toHaveLength(1);
  });

  it('logging out keeps notifications coming; the host leaving the relay drops the hosted subscription and keeps the local one', async () => {
    const h = await start();
    const { page, context } = await pairedBrowser(h);
    await enableNotifications(page);
    const held = h.browserPush(context).current()!;
    await h.push!.next(held.endpoint, 1, 'the enabled push');
    await logout(page);
    const [row] = await subscriptions(h);
    expect(row).toMatchObject({ endpoint: held.endpoint, requiresReenable: false });
    // The local entry manages every device of the account: a test push still goes to this one.
    expect((await h.tunnel.localApi('POST', `/api/push/subscriptions/${row!.id}/test`)).status).toBe(200);
    expect((await h.push!.next(held.endpoint, 2, 'a push after the logout')).envelope.notice).toEqual({ kind: 'test' });

    const local = await h.tunnel.localApi('POST', '/api/push/subscriptions', {
      endpoint: 'https://fcm.googleapis.com/fcm/send/e2e-local',
      keys: held.keys,
      name: 'Mac',
    });
    expect(local.status).toBe(200);
    await h.tunnel.hostCli(['leave', '--yes']);
    await waitFor(
      'the hosted subscription to go',
      async () => (await subscriptions(h)).every((s) => s.deliveryScope === 'local'),
      {
        timeoutMs: 10_000,
        everyMs: 200,
      },
    );
    const id = (await subscriptions(h))[0]!.id;
    expect((await h.tunnel.localApi('POST', `/api/push/subscriptions/${id}/test`)).status).toBe(200);
    expect(h.push!.to(held.endpoint)).toHaveLength(2);
  });

  it('a subscription the Server no longer has: opening the notifications page drops it from the browser', async () => {
    const h = await start();
    const { page, context } = await pairedBrowser(h);
    await enableNotifications(page);
    const [row] = await subscriptions(h);
    expect((await h.tunnel.localApi('DELETE', `/api/push/subscriptions/${row!.id}`)).status).toBe(204);
    // Opening the notifications page later (a page load: the list the page holds is fresh for 10 seconds).
    await page.goto(`${h.site.url}/notifications`);
    await page.getByRole('button', { name: SUBSCRIBE }).waitFor(SHORT);
    await waitFor('the browser to drop it', () => h.browserPush(context).current() === null, {
      timeoutMs: 10_000,
      everyMs: 100,
    });
    expect(h.browserPush(context).calls).toEqual(['subscribe', 'unsubscribe']);
  });

  it('a disconnect whose browser unsubscribe fails says so and leaves the clean-up mark; the host still deleted the subscription', async () => {
    const h = await start();
    const { page, context } = await pairedBrowser(h);
    await enableNotifications(page);
    const held = h.browserPush(context).current()!;
    h.browserPush(context).keepOnUnsubscribe(true);
    await goInApp(page, '/');
    await home(page);
    await disconnect(page);
    expect((await subscriptions(h)).filter((s) => s.endpoint === held.endpoint)).toEqual([]);
    expect(h.browserPush(context).current()).not.toBeNull();
    expect(await page.evaluate(() => localStorage.getItem('vibench-push-cleanup'))).not.toBeNull();
  });
});
