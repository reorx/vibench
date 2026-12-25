import { composeStory } from '@storybook/react-vite';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { within } from 'storybook/test';
import { paths, v1 } from '@/app/paths.ts';
import { CopyReply } from '@/features/coordinator/thread-time.tsx';
import { CommandBlock } from '@/features/devices/device-parts.tsx';
import meta from '@/features/setup-guide/SetupGuidePage.stories.tsx';
import { createPushClient } from '@/lib/push-client.ts';
import { world } from '@/storybook/fixtures.ts';
import { server } from '@/storybook/runtime.ts';
import { workbenchOverview } from '@/storybook/scenes/workbench.ts';
// Loaded here, not when a test opens them (routes.tsx loads pages on demand): how long that takes is the machine's.
import '@/pages/AccountPage.tsx';
import '@/pages/WorkbenchPage.tsx';

// The Mac's page at http://<LAN address>, which is not a secure context (insecure-context.test.ts has
// what Node can check). The tests run on localhost, so what such a page has not is taken away here.

const LOGIN_WARNING = '这个连接没有加密，同一网络里的人可能看到你的密码。';
const NO_NOTIFICATIONS =
  '这个地址不是 HTTPS，浏览器不让开通知。换成 HTTPS 的地址，或者用托管网页。页面开着时提示音照样会响。';

/** Takes `name` off `owner` until the test ends. */
const putBack: (() => void)[] = [];
function without(owner: object, name: string) {
  const held = Object.getOwnPropertyDescriptor(owner, name)!;
  expect(Reflect.deleteProperty(owner, name)).toBe(true);
  putBack.push(() => Object.defineProperty(owner, name, held));
}

const errors: unknown[] = [];
const caught = (event: ErrorEvent | PromiseRejectionEvent) =>
  errors.push(event instanceof ErrorEvent ? event.message : event.reason);

beforeEach(async () => {
  errors.length = 0;
  window.addEventListener('error', caught);
  window.addEventListener('unhandledrejection', caught);
  await page.viewport(1280, 900);
});

afterEach(() => {
  window.removeEventListener('error', caught);
  window.removeEventListener('unhandledrejection', caught);
  for (const restore of putBack.splice(0)) restore();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function insecure() {
  vi.stubGlobal('isSecureContext', false);
  for (const name of ['clipboard', 'serviceWorker']) without(Navigator.prototype, name);
  for (const name of ['Notification', 'PushManager']) without(window, name);
}

const open = (url: string, held = world()) => composeStory({ parameters: { url, world: held } }, meta).run();
const body = () => within(document.body);

/** Draws `parts` beside a field to paste into. */
function draw(parts: React.ReactNode) {
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  root.render(
    <>
      {parts}
      <textarea aria-label="贴到这里" />
    </>,
  );
  putBack.push(() => {
    root.unmount();
    host.remove();
  });
}

async function pasted() {
  const field = body().getByRole<HTMLTextAreaElement>('textbox', { name: '贴到这里' });
  await userEvent.click(field);
  await userEvent.keyboard('{ControlOrMeta>}v{/ControlOrMeta}');
  return field.value;
}

test('没有 navigator.clipboard：点复制仍然复制上，贴出来一字不差，焦点和选中的文字不动', async () => {
  insecure();
  const text = 'vibench  status\n\t第二行 <b>\n';
  draw(
    <>
      <p id="picked">选中的文字</p>
      <CommandBlock command={text} label="命令" />
    </>,
  );
  const button = await body().findByRole('button', { name: '复制命令' });
  button.focus();
  window.getSelection()!.selectAllChildren(document.getElementById('picked')!);
  await userEvent.keyboard('{Enter}');
  await body().findByText('已复制');
  expect(document.activeElement).toBe(button);
  expect(window.getSelection()!.toString()).toBe('选中的文字');
  expect(await pasted()).toBe(text);
});

test('没有 navigator.clipboard：模态窗口里也复制得上', async () => {
  insecure();
  draw(
    <dialog aria-label="窗口" ref={(dialog) => void (dialog && !dialog.open && dialog.showModal())}>
      <CommandBlock command="窗口里的命令" label="命令" />
      <form method="dialog">
        <button type="submit">关闭</button>
      </form>
    </dialog>,
  );
  await userEvent.click(await body().findByRole('button', { name: '复制命令' }));
  await body().findByText('已复制');
  await userEvent.click(body().getByRole('button', { name: '关闭' }));
  expect(await pasted()).toBe('窗口里的命令');
});

test('退回的办法也失败：说请手动选中，回复上的图标按钮也说', async () => {
  insecure();
  vi.spyOn(document, 'execCommand').mockReturnValue(false);
  draw(
    <>
      <CommandBlock command="vibench status" label="命令" />
      <CopyReply text="回复" wait={() => () => undefined} />
    </>,
  );
  await userEvent.click(await body().findByRole('button', { name: '复制命令' }));
  await body().findByText('复制不了，请手动选中');
  const reply = body().getByRole('button', { name: '复制这条回复' });
  await userEvent.click(reply);
  await vi.waitFor(() => expect(reply.dataset.tip).toBe('复制不了，请手动选中'));
  expect(reply).not.toHaveClass('done');
  expect(errors).toEqual([]);
});

test('登录页：不在安全上下文时说密码可能被看到，安全的页面上不说', async () => {
  await open(paths.login());
  await body().findByRole('button', { name: '登录' });
  expect(body().queryByText(LOGIN_WARNING)).toBeNull();
  insecure();
  await open(paths.login());
  await body().findByText(LOGIN_WARNING);
  expect(errors).toEqual([]);
});

test('「通知」页：不在安全上下文时说原因，浏览器没有通知的接口也不报错', async () => {
  insecure();
  // The environment as the app reads it, in place of the pretend server's.
  vi.spyOn(server.pushClient, 'environment').mockImplementation(createPushClient().environment);
  await open(paths.notifications());
  await body().findByText(NO_NOTIFICATIONS);
  expect(body().queryByText('这个浏览器收不到通知')).toBeNull();
  expect(errors).toEqual([]);
});

test('旧版 Workbench：没有 Notification 时照常点按，页面不在前面时来了新的待处理也不报错', async () => {
  insecure();
  vi.spyOn(document, 'hasFocus').mockReturnValue(false);
  const overview = workbenchOverview();
  // Waiting since after the page opened: what a notification would be put up for.
  for (const { run } of overview.issues) if (run.attention) run.attention.since = '2099-01-01T00:00:00.000Z';
  await open(v1.workbench(), overview);
  await vi.waitFor(() => expect(document.title).toMatch(/^\(\d+\) /));
  await userEvent.click(document.body);
  expect(errors).toEqual([]);
});
