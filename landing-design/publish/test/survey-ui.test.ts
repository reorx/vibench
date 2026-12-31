import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import form from '../../survey/form.json' with { type: 'json' };
import { validate } from '../worker/validate.ts';

const { chromium }: typeof import('playwright') = createRequire(
  new URL('../../../apps/e2e/package.json', import.meta.url),
)('playwright');
const { mail: _mail, ...publicForm } = form as any;
const source = (name: string) => readFileSync(new URL('../../survey/src/' + name, import.meta.url), 'utf8');

test('the published survey entry loads the application and resend form', () => {
  const html = source('index.html');
  assert.ok(html.includes('src="./survey.js?v=VERSION"'));
  assert.ok(html.includes('action="/survey/submit"'));
  assert.ok(html.includes('id="resend"'));
  assert.match(html, /href="#code"/);
  assert.doesNotMatch(html, /查看申请|验证码/);
  assert.ok(html.includes('href="/#install"'));
});

test('the full statement fits a phone screen and its close button stays reachable', async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 640 } });
  page.setDefaultTimeout(2000);
  await page.route('**/*', (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/survey') return route.fulfill({ contentType: 'text/html', body: source('index.html') });
    if (pathname === '/survey.js')
      return route.fulfill({
        contentType: 'text/javascript',
        body: 'const form = ' + JSON.stringify(publicForm) + ';\n' + source('page.js'),
      });
    if (pathname === '/survey.css') return route.fulfill({ contentType: 'text/css', body: source('page.css') });
    return route.fulfill({ json: { state: 'open' } });
  });
  await page.goto('https://survey.invalid/survey');
  await page.getByRole('button', { name: form.copy.privacyOpen.text }).click();
  const box = await page.locator('#privacy dialog').boundingBox();
  assert.ok(
    box && box.x >= 0 && box.y >= 0 && box.x + box.width <= 360 && box.y + box.height <= 640,
    JSON.stringify(box),
  );
  const close = await page
    .locator('#privacy dialog')
    .getByRole('button', { name: form.copy.privacyClose.text })
    .boundingBox();
  assert.ok(close && close.y + close.height <= 640 && close.height >= 40, JSON.stringify(close));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
});

test('survey requires consent, preserves corrections and never reports delivery or membership', async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(2000);
  const requests: { path: string; body: any }[] = [];
  const replies = [400, 429, 204, 429, 503, 204, 503];
  await page.route('**/*', (route) => {
    const request = route.request();
    const { pathname, search } = new URL(request.url());
    if (pathname === '/survey') return route.fulfill({ contentType: 'text/html', body: source('index.html') });
    if (pathname === '/survey.js')
      return route.fulfill({
        contentType: 'text/javascript',
        body: 'const form = ' + JSON.stringify(publicForm) + ';\n' + source('page.js'),
      });
    if (request.method() !== 'POST') return route.abort();
    if (pathname === '/survey/capacity') return route.fulfill({ json: { state: 'open' } });
    requests.push({ path: pathname + search, body: request.postDataJSON() });
    const status = replies.shift();
    return route.fulfill({ status, ...(status === 400 ? { json: { fields: ['form'] } } : {}) });
  });
  page.on('pageerror', (error) => assert.fail(error.message));
  await page.goto('https://survey.invalid/survey');
  const consent = page.locator('[name=consent]');
  assert.equal(await consent.count(), 1);
  assert.equal(await consent.isChecked(), false);
  // Above the consent box only a short summary shows; the full statement lives in a dialog.
  const shown = await page.innerText('form');
  assert.equal(
    await page.textContent('#summary'),
    '答卷和邮箱只有维护者能看到。邮箱只用来处理你的申请和与你联系，不会公开，也不会提供给他人。',
  );
  assert.equal(
    await page.textContent('#consent span'),
    '我同意按以上说明使用我的答卷和邮箱，接收准入码、重要的服务通知和维护者的回复。',
  );
  assert.ok(form.copy.privacySummary.text.length <= 80, 'summary stays short');
  assert.doesNotMatch(shown, /Resend/);
  const dialog = page.locator('#privacy dialog');
  const open = page.getByRole('button', { name: form.copy.privacyOpen.text });
  assert.equal(await dialog.isVisible(), false);
  await open.click();
  assert.equal(await dialog.isVisible(), true);
  const privacy = await dialog.innerText();
  assert.equal(
    await page.textContent('#storage'),
    '答卷和邮箱由 Vibench 维护者保管，只有维护者能看到。答卷用来了解大家怎么用 Agent。邮箱只用来处理你的申请和与你联系：发准入码、发送重要的服务通知，以及在需要时就你的留言回复你。邮箱不会公开，不会提供给他人，也不会用来发推广邮件。每个邮箱限一台 Mac。',
  );
  assert.equal(
    await page.textContent('#delivery'),
    '保管和发信用到 Cloudflare、Google 和 Resend 的服务。提交申请不会订阅更新邮件。',
  );
  assert.ok(privacy.includes(form.copy.deletion.text) && privacy.includes(form.copy.contact.text));
  assert.doesNotMatch(privacy + shown, /表格|每小时|版本历史|成员编号|不含邮箱|Cloudflare 数据库/);
  assert.doesNotMatch(privacy + shown, /请不要在里面写邮箱/);
  assert.doesNotMatch(privacy + shown, /匿名/);
  assert.doesNotMatch(privacy + shown, /Gemini CLI|Cursor|Claude Squad|Vibe Kanban|cmux|自己写的脚本|Intel/);
  // Keyboard: Escape closes it and focus returns to the button; the close button and a backdrop click also close it.
  await page.keyboard.press('Escape');
  assert.equal(await dialog.isVisible(), false);
  assert.equal(await open.evaluate((el) => el === document.activeElement), true);
  await open.click();
  await dialog.getByRole('button', { name: form.copy.privacyClose.text }).click();
  assert.equal(await dialog.isVisible(), false);
  await open.click();
  await page.mouse.click(2, 2);
  assert.equal(await dialog.isVisible(), false);
  // Opening the statement does not tick the consent box.
  assert.equal(await consent.isChecked(), false);
  for (const name of ['os', 'permission', 'sandbox'])
    await page
      .locator('input[name=' + name + ']')
      .first()
      .check();
  await page.locator('[name=linux][value="1"]').check();
  assert.equal(await page.isVisible('#warning'), true);
  await page.locator('[name=mac][value="1"]').check();
  assert.equal(await page.isVisible('#warning'), false);
  const email = page.locator('[type=email]:visible');
  assert.equal(await email.getAttribute('placeholder'), '用于接收准入码');
  await email.fill('first@example.org');
  const submit = page.locator('button[type=submit]:visible');
  await submit.click();
  assert.equal(await page.locator(':focus').getAttribute('name'), 'personal_agents');
  const choice = (name: string, value: string) => page.locator('input[name=' + name + '][value="' + value + '"]');
  await choice('personal_agents', 'other').check();
  await page.locator('[name=personal_agents_other]').fill('test');
  await choice('personal_agents', 'none').check();
  assert.equal(await page.locator('[name=personal_agents_other]').isVisible(), false);
  await choice('personal_agents', 'openclaw').check();
  assert.equal(await choice('personal_agents', 'none').isChecked(), false);
  await submit.click();
  assert.equal(await page.locator(':focus').getAttribute('name'), 'personal_agent_intent');
  await choice('personal_agent_intent', 'no').check();
  await submit.click();
  assert.equal(requests.length, 0);
  assert.equal(await consent.getAttribute('aria-invalid'), 'true');
  assert.match(
    await consent.evaluate((el) => document.getElementById(el.getAttribute('aria-describedby')!)?.textContent ?? ''),
    /勾选/,
  );
  await consent.check();
  const click = async (button: typeof submit, pattern: RegExp) => {
    await button.click();
    await page.getByText(pattern).first().waitFor();
  };
  await click(submit, /刷新/);
  assert.deepEqual(validate(requests[0].body), []);
  assert.equal(requests[0].path, '/survey/submit');
  assert.equal(requests[0].body.version, form.version);
  assert.equal(requests[0].body.consent, true);
  const answers = requests[0].body.answers;
  assert.deepEqual(answers.tools, []);
  assert.deepEqual(answers.orchestration, []);
  assert.deepEqual(answers.personal_agents, ['openclaw']);
  assert.ok(!('personal_agents_other' in answers));
  await choice('orchestration', 'alma').check();
  await choice('orchestration', 'herdr').check();
  await click(submit, /太频繁/);
  assert.deepEqual(validate(requests[1].body), []);
  assert.deepEqual(requests[1].body.answers.orchestration, ['herdr', 'alma']);
  await choice('orchestration', 'alma').uncheck();
  await choice('orchestration', 'herdr').uncheck();
  await choice('tools', 'dsh').check();
  await choice('tools', 'ampcode').check();
  await click(submit, /已收到申请/);
  assert.match(await page.innerText('main'), /vb_.*升级到最新版/);
  assert.match(await page.innerText('main'), /first@example.org/);
  assert.deepEqual(validate(requests[2].body), []);
  assert.deepEqual(requests[2].body.answers.orchestration, []);
  assert.deepEqual(requests[2].body.answers.tools, ['dsh', 'ampcode']);
  const resend = page.locator('#resend');
  await click(resend, /太频繁/);
  await click(resend, /暂停/);
  await click(resend, /已收到请求/);
  assert.match(form.copy.requested.text, /vb_.*升级到最新版/);
  for (const request of requests.slice(3))
    assert.deepEqual(request, { path: '/survey/resend', body: { email: 'first@example.org' } });
  assert.doesNotMatch(await page.innerText('main'), /已发送|已投递|已登记|已兑换|已停用/);
  await page.locator('#retry').click();
  assert.equal(await email.evaluate(el => el === document.activeElement), true);
  assert.equal(await consent.isChecked(), false);
  await email.fill('second@example.org');
  await consent.check();
  await click(submit, /答卷已记录/);
  assert.match(await page.innerText('main'), /暂停/);
  assert.equal(await resend.isVisible(), false);
  assert.equal(requests.at(-1)?.body.email, 'second@example.org');
  assert.deepEqual(replies, []);
  // An older cached HTML shell can pick up the new script before the user refreshes.
  await page.route('**/survey', (route) =>
    route.fulfill({ contentType: 'text/html', body: source('index.html').replace('id="consent"', 'id="old"') }),
  );
  await page.reload();
  assert.match(await page.innerText('main'), /刷新/);
});
