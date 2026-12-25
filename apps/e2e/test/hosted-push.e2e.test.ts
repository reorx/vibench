// Phase 5's whole chain with a real waiting Issue (kb/plans/2026-10-29-hosted-pwa-relay/hosted-push.md): claude
// ends a turn, the host pushes the attention notice to every current subscription, the hosted
// page's (through the check's push service, src/hosted/push-sink.ts) and the local entry's, each in
// its own shell and topic; the hosted build's service worker shows it and a click opens the Issue.
// Needs the real claude: VIBENCH_E2E=1. test/hosted-push.test.ts has the rest without an Agent.
import { configureReporter } from '../src/reporter.ts';
import { createHash } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { API_VERSION } from '@vibench/connection/version';
import { home } from '../src/hosted/home.ts';
import { HOSTED_DEVICE, HostedHarness } from '../src/hosted/harness.ts';
import { clickNotification, deliverPush, serviceWorker, shown } from '../src/hosted/push-browser.ts';
import { e2eSelection } from '../src/selection.ts';

const ENABLED = e2eSelection().claude;
const LOCAL_ENDPOINT = 'https://fcm.googleapis.com/fcm/send/e2e-local';

/** The push service topic, written out from kb/docs/server-api.md「Web Push 通知」: one per entrance, host and Issue. */
function topic(scope: 'local' | 'hosted', hostId: string | null, issueId: string): string {
  return createHash('sha256')
    .update(`vibench-push-topic-v1\0${scope}\0${hostId ?? 'local'}\0${issueId}`, 'utf8')
    .digest('base64url')
    .slice(0, 32);
}

describe.skipIf(!ENABLED)('push spec 1, 3 · a real waiting Issue reaches the hosted page and the local entry', () => {
  let h: HostedHarness;
  afterAll(async () => {
    await h?.close();
  });

  it('claude ends a turn: each subscription gets its own envelope and topic; the hosted worker shows it and a click opens the Issue', async () => {
    h = await HostedHarness.start({ push: {} });
    const { api } = await h.dispatcher({ agents: true });
    await configureReporter(api);
    const project = await api.addProject(h.tunnel.run.repo('push'), HOSTED_DEVICE);

    // The hosted page, paired and logged in the way a person does it, turns notifications on.
    const { page, context } = await h.open({ pair: false });
    await h.authenticator(page);
    // A visit from outside the page, not a fragment change of the open document.
    await page.goto('about:blank');
    await page.goto(await h.pairingLink());
    await page.getByRole('button', { name: '添加通行密钥并连接' }).click();
    await home(page);
    await page.evaluate(() => {
      history.pushState({}, '', '/notifications');
      dispatchEvent(new PopStateEvent('popstate'));
    });
    await page.getByRole('button', { name: '开启推送' }).click();
    await page.getByRole('heading', { name: '会收到通知' }).waitFor({ timeout: 15_000 });
    const hosted = h.browserPush(context).current()!;
    // And the local entry, for the same account.
    const local = await h.tunnel.localApi('POST', '/api/push/subscriptions', {
      endpoint: LOCAL_ENDPOINT,
      keys: hosted.keys,
      name: 'Mac',
    });
    expect(local.status).toBe(200);
    await h.push!.next(hosted.endpoint, 1, 'the hosted enabled push');
    await h.push!.next(LOCAL_ENDPOINT, 1, 'the local enabled push');
    await page.evaluate(() => {
      history.pushState({}, '', '/');
      dispatchEvent(new PopStateEvent('popstate'));
    });

    const title = '推送联调';
    const { issue, startError } = await api.createIssue(project.id, {
      title,
      description: '这是联调，当前回合只回复一个字：好。不要调用任何工具。',
      agent: 'claude',
      effort: 'low',
      initialKind: 'default', planMode: false,
      start: true,
    });
    expect(startError).toBeNull();
    await api.waitForIssue(issue.id, 'the turn to end', (current) => current.attention?.reason === 'turn_end', 180_000);

    const toHosted = await h.push!.next(hosted.endpoint, 2, 'the hosted attention push', 30_000);
    const toLocal = await h.push!.next(LOCAL_ENDPOINT, 2, 'the local attention push', 30_000);
    expect(toHosted.envelope).toMatchObject({
      apiVersion: API_VERSION,
      hostId: h.tunnel.hostId,
      notice: { kind: 'attention', issue: { id: issue.id, title, attention: { reason: 'turn_end' } } },
    });
    expect(Object.keys(toHosted.envelope).sort()).toEqual(['apiVersion', 'hostId', 'notice']);
    // The same notice in the local entry's shell: no host, even though the host is on the relay.
    expect(toLocal.envelope).toEqual({ ...toHosted.envelope, hostId: null });
    expect(toHosted.topic).toBe(topic('hosted', h.tunnel.hostId, issue.id));
    expect(toLocal.topic).toBe(topic('local', null, issue.id));
    expect(toHosted.topic).not.toBe(toLocal.topic);
    for (const sent of [toHosted, toLocal]) {
      expect(sent).toMatchObject({ TTL: 0, urgency: 'high', contentEncoding: 'aes128gcm', status: 201 });
      expect(sent.bytes).toBeLessThanOrEqual(3000);
      expect(sent.payload).not.toMatch(/https?:|\/issues\/|vibench_session|relay/);
    }
    // One waiting, one push: nothing more comes for it.
    await new Promise((resolve) => setTimeout(resolve, 2000));
    expect(h.push!.to(hosted.endpoint)).toHaveLength(2);

    const worker = await serviceWorker(context);
    await deliverPush(page, toHosted.payload);
    const notification = await shown(worker, 1);
    expect(notification).toMatchObject({
      title: `#${issue.number} ${title}`,
      tag: `vibench:${h.tunnel.hostId}:${issue.id}`,
      data: { kind: 'vibench-notice', hostId: h.tunnel.hostId, apiVersion: API_VERSION, path: `/v1/issues/${issue.id}` },
    });
    expect(notification.body).toMatch(new RegExp(`^${toHosted.envelope.notice.projectName} · `));
    await clickNotification(worker);
    await page.waitForURL(`**/v1/issues/${issue.id}`, { timeout: 15_000 });
    await page.getByText(title).first().waitFor({ timeout: 15_000 });
  });
});
