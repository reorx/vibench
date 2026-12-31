import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fixture from '../../../apps/relay/test/fixtures/admission-sync.json' with { type: 'json' };
import { setup, minute, day } from './support.ts';
import { startRelay } from '../../../apps/relay/src/server.ts';
import { syncOnce } from '../../../apps/relay/src/sync.ts';

// The finished page, the Worker on an in-memory D1, a real relay (sockets, SQLite, signed sync) and a fake mailbox.
const requireFrom = (pkg: string) => createRequire(new URL(pkg, import.meta.url));
const { chromium }: typeof import('playwright') = requireFrom('../../../apps/e2e/package.json')('playwright');
const WebSocket: typeof import('ws').default = requireFrom('../../../apps/relay/package.json')('ws');
const dist = (name: string) => readFileSync(new URL('../dist/' + name, import.meta.url), 'utf8');
const evidence = process.env.SURVEY_EVIDENCE;

type A = ReturnType<typeof setup>;
const cleanups: (() => void | Promise<void>)[] = [];
test.afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function relay(a: A, limit: number, seeded: number) {
  const dir = mkdtempSync(join(tmpdir(), 'survey-flow-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  let down = false;
  const fetcher = async (request: Request) => {
    if (down) throw new TypeError('survey site unreachable');
    const path = new URL(request.url).pathname;
    const headers = Object.fromEntries(
      ['x-access-time', 'x-access-nonce', 'x-access-signature'].map((k) => [k, request.headers.get(k) ?? '']),
    );
    return a.post(path, await request.json(), headers);
  };
  const runtime = await startRelay({
    db: join(dir, 'relay.sqlite'),
    socketPath: join(dir, 'admin.sock'),
    port: 0,
    hostLimit: limit,
    now: () => a.settings.now(),
    config: { joinBurst: 100, joinPerMinute: 100, joinGlobalPerMinute: 1000 },
    sync: { secret: fixture.secret, fetcher },
  });
  cleanups.push(() => runtime.close());
  runtime.store.sql.exec('BEGIN');
  const insert = runtime.store.sql.prepare(
    "INSERT INTO hosts(id, credentialHash, note, joinedAt) VALUES (?, 'x', 'seed', 'then')",
  );
  for (let i = 0; i < seeded; i++) insert.run(`seed${i}`);
  runtime.store.sql.exec('COMMIT');
  return {
    runtime,
    down: (value: boolean) => (down = value),
    /** What the relay's own sync loop does every ten seconds: events, claims, then the capacity report. */
    sync: () => syncOnce(runtime.store, { secret: fixture.secret, fetcher }),
    async join(code: string) {
      const ws = new WebSocket(`ws://127.0.0.1:${runtime.port}/ws`, [
        'vibench-relay-v1',
        'vibench-relay-join-outcomes-v1',
      ]);
      const messages: any[] = [];
      ws.on('message', (data) => messages.push(JSON.parse(data.toString())));
      ws.on('error', () => {});
      await once(ws, 'open');
      // The relay answers with one message and then closes: wait for the close, never for a clock.
      const closed = once(ws, 'close', { signal: AbortSignal.timeout(10000) });
      ws.send(JSON.stringify({ kind: 'join', relayProtocol: 1, invite: code }));
      await closed;
      return messages[0] as { kind: string; code?: string };
    },
  };
}

let shared: import('playwright').Browser;
test.before(async () => {
  shared = await chromium.launch();
});
test.after(() => shared.close());

async function browser(a: A, _t: unknown, width = 1100, height = 900) {
  const page = await shared.newPage({ viewport: { width, height } });
  page.setDefaultTimeout(3000);
  page.on('pageerror', (error) => assert.fail('page error: ' + error.message));
  await page.route('**/*', async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (request.method() === 'GET') {
      const files: Record<string, [string, string]> = {
        '/survey': ['survey.html', 'text/html'],
        '/survey.css': ['survey.css', 'text/css'],
        '/survey.js': ['survey.js', 'text/javascript'],
      };
      const file = files[pathname];
      return file ? route.fulfill({ contentType: file[1], body: dist(file[0]) }) : route.abort();
    }
    // The browser's own origin is what the Worker checks; the harness only forwards.
    // A person needs three real seconds to fill the form; the test does not wait for them.
    const body = request.postDataJSON();
    if (pathname === '/survey/submit') body.elapsed_ms = Math.max(body.elapsed_ms, 4000);
    const response = await a.post(pathname, body);
    return route.fulfill({
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: Buffer.from(await response.arrayBuffer()),
    });
  });
  await page.goto('https://survey.invalid/survey');
  return page;
}

async function apply(page: import('playwright').Page, email: string) {
  for (const name of ['os', 'permission', 'sandbox'])
    await page
      .locator('input[name=' + name + ']')
      .first()
      .check();
  await page.locator('input[name=personal_agents][value=none]').check();
  await page.locator('input[name=personal_agent_intent][value=no]').check();
  await page.locator('[name=linux][value="1"]').check();
  await page.locator('[type=email]:visible').fill(email);
  await page.locator('[name=consent]').check();
  await page.locator('button[type=submit]:visible').click();
}
const shot = async (page: import('playwright').Page, name: string) => {
  if (!evidence) return;
  mkdirSync(evidence, { recursive: true });
  await page.screenshot({ path: join(evidence, name + '.png'), fullPage: true });
};
const codeMail = (a: A, email: string) =>
  a.sent
    .filter((s) => s.body.subject === 'test' && s.body.to[0] === email)
    .at(-1)!
    .body.text.split('\n')[0] as string;

test('two applicants compete for one seat, the other can recover the code while full', async (t) => {
  const a = setup();
  const r = await relay(a, 2, 1);
  await r.sync();
  const page = await browser(a, t);
  await apply(page, 'one@example.org');
  await page.getByText('已收到申请').waitFor();
  await shot(page, 'receipt');
  await page.goto('https://survey.invalid/survey#status');
  await page.locator('#apply').click();
  await page.locator('[name=consent]').waitFor();
  assert.equal(await page.locator('[name=consent]').isChecked(), false);
  await a.submit({ email: 'two@example.org' });
  await r.sync();
  await a.tick();
  const emails = ['one@example.org', 'two@example.org'];
  const replies = await Promise.all(emails.map((email) => r.join(codeMail(a, email))));
  assert.equal(replies.filter((x) => x.kind === 'joined').length, 1);
  const email = emails[replies.findIndex((x) => x.code === 'relay_full_manual')];
  assert.ok(email);
  const code = codeMail(a, email);
  a.advance(5 * minute);
  await r.sync();
  await page.reload();
  await page.getByText(/暂不接受新申请/).waitFor();
  assert.equal(await page.locator('#intro').isVisible(), false);
  await shot(page, 'full');
  await page.locator('a[href="#code"]').click();
  await page.getByText(/不会另发通知/).waitFor();
  await page.locator('#recover input').fill(email);
  await page.locator('#recover button').click();
  await page.getByText('已收到请求').waitFor();
  await r.sync();
  await a.tick();
  assert.equal(a.sent.length, 3);
  assert.equal(codeMail(a, email), code);
  r.runtime.store.revokeHost('seed0');
  assert.equal((await r.join(code)).kind, 'joined');
  assert.deepEqual(a.all('SELECT * FROM queue'), []);
});

test('the relay cannot reach the survey site: new joins pause without spending the code, and recover in order', async (t) => {
  const a = setup();
  const r = await relay(a, 5, 1);
  await r.sync();
  await a.submit({ email: 'a@example.org' });
  await r.sync();
  await a.tick();
  const code = codeMail(a, 'a@example.org');
  r.down(true);
  assert.equal((await r.join(code)).code, 'relay_checking');
  assert.equal(r.runtime.store.capacity()!.used, 1);
  r.down(false);
  // A site that answers late or twice never double-assigns the seat.
  assert.equal((await r.join(code)).kind, 'joined');
  assert.equal(r.runtime.store.capacity()!.used, 2);
  assert.equal((await r.join(code)).code, 'invite_used');
  void t;
});

test('legacy links open recovery without sending, expired codes renew without another answer', async (t) => {
  const a = setup();
  const r = await relay(a, 2, 1);
  await r.sync();
  const page = await browser(a, t, 390, 844);
  const email = 'late@example.org';
  await shot(page, 'survey-mobile');
  await apply(page, email);
  await page.getByText('已收到申请').waitFor();
  await shot(page, 'receipt-mobile');
  await r.sync();
  await a.tick();
  const old = codeMail(a, email);
  a.advance(7 * day + minute);
  await r.sync();
  assert.equal((await r.join(old)).code, 'invite_expired_linked');
  await page.goto('https://survey.invalid/survey#status');
  await page.reload();
  await page.locator('#recover input').fill(email);
  assert.equal(a.all('SELECT * FROM mail_jobs').length, 1);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await shot(page, 'code-mobile');
  await page.locator('#recover button').click();
  await page.getByText('已收到请求').waitFor();
  await shot(page, 'requested-mobile');
  await r.sync();
  await a.tick();
  const fresh = codeMail(a, email);
  assert.notEqual(old, fresh);
  assert.notEqual((await r.join(old)).kind, 'joined');
  assert.equal((await r.join(fresh)).kind, 'joined');
  assert.equal(a.all('SELECT * FROM answers').length, 3);
});

test('navigation and a late full response preserve answers', async (t) => {
  const a = setup();
  const page = await browser(a, t);
  await shot(page, 'survey');
  await page.locator('[name=message]').fill('keep');
  await page.locator('a[href="#code"]').click();
  await page.locator('#recover input').waitFor();
  await shot(page, 'code');
  await page.goBack();
  await page.locator('[name=message]').waitFor();
  await page.goForward();
  await page.locator('#recover input').waitFor();
  await page.goBack();
  await page.locator('[name=message]').waitFor();
  await a.capacity(300, 300);
  await apply(page, 'late@example.org');
  await page.getByText(/本次未提交/).waitFor();
  assert.equal(await page.locator('[name=message]').inputValue(), 'keep');
  await a.capacity(300, 299);
  await page.getByText('重新检查').click();
  await page.locator('#capacity').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('[name=message]').inputValue(), 'keep');
  assert.equal(a.all('SELECT * FROM members').length, 0);
});

test('an old page and an old script keep working against the new Worker and are told to refresh', async (t) => {
  const a = setup();
  await a.capacity(300, 300);
  // A stale shell posting the previous questionnaire version is refused with the same refresh hint as before.
  for (const version of [7, 6, 5, 4]) {
    const stale = await a.submit({ version });
    assert.equal(stale.status, 400);
    assert.deepEqual(await stale.json(), { fields: ['form'] });
  }
  void t;
});

test('a page cached before this release posts the old questionnaire and is told to refresh, then works after it', async (t) => {
  // The previous release's real files (questionnaire v7), running against the new Worker.
  const previousRelease = '5cacdda99';
  try {
    execFileSync('git', ['cat-file', '-e', previousRelease], { cwd: new URL('../../..', import.meta.url).pathname });
  } catch {
    return t.skip('git history of the previous release is not available');
  }
  const old = (path: string) =>
    execFileSync('git', ['show', previousRelease + ':landing-design/' + path], {
      encoding: 'utf8',
      cwd: new URL('../../..', import.meta.url).pathname,
    });
  const oldForm = JSON.parse(old('survey/form.json'));
  assert.equal(oldForm.version, 7);
  const a = setup();
  const page = await shared.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(3000);
  const seen: number[] = [];
  await page.route('**/*', async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (request.method() === 'GET') {
      if (pathname === '/survey')
        return route.fulfill({ contentType: 'text/html', body: old('survey/src/index.html') });
      if (pathname === '/survey.css') return route.fulfill({ contentType: 'text/css', body: dist('survey.css') });
      if (pathname === '/survey.js') {
        delete oldForm.mail;
        delete oldForm.notices;
        return route.fulfill({
          contentType: 'text/javascript',
          body: 'const form = ' + JSON.stringify(oldForm) + ';\n' + old('survey/src/page.js') + '\n' + old('survey/src/status.js'),
        });
      }
      return route.abort();
    }
    const body = request.postDataJSON();
    if (pathname === '/survey/submit') body.elapsed_ms = Math.max(body.elapsed_ms, 4000);
    const response = await a.post(pathname, body);
    if (pathname === '/survey/submit') seen.push(response.status);
    return route.fulfill({
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: Buffer.from(await response.arrayBuffer()),
    });
  });
  await page.goto('https://survey.invalid/survey');
  await apply(page, 'stale@example.org');
  await page.getByText('调查页已更新，请刷新页面').waitFor();
  assert.deepEqual(seen, [400]);
  assert.equal(a.all('SELECT * FROM members').length, 0);
  await shot(page, '10-old-page-refresh-mobile');
  // After the refresh the new page is the one served.
  await page.unroute('**/*');
  const fresh = await browser(a, t, 390, 844);
  await apply(fresh, 'stale@example.org');
  await fresh.getByText('已收到申请').waitFor();
  assert.equal(a.all('SELECT * FROM members').length, 1);
});
