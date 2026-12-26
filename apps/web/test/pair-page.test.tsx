import { createRoot, type Root } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { afterEach, expect, it } from 'vitest';
import { within } from 'storybook/test';
import { PairPage } from '@/hosted/PairPage.tsx';
import { ApiError } from '@/lib/api/client.ts';
import type { PairingControl, PairingNotice, PairingState } from '@/lib/pairing/flow.ts';

// What the pairing page says and offers at each way pairing can go (lib/pairing/flow.ts decides which,
// test/pairing-flow.test.ts): the real relay, host and browser are in apps/e2e/test/hosted-pairing.test.ts.

const ADD = '添加通行密钥并连接';
const EXISTING = '已有通行密钥，直接登录';

let root: Root | undefined;
afterEach(() => {
  root?.unmount();
  document.body.replaceChildren();
});

function show(state: PairingState) {
  const nothing = async () => undefined;
  const flow: PairingControl = {
    state,
    watch: () => () => undefined,
    register: nothing,
    login: nothing,
    retry: nothing,
    close: () => undefined,
  };
  root?.unmount();
  const at = document.body.appendChild(document.createElement('div'));
  root = createRoot(at);
  flushSync(() =>
    root!.render(<PairPage flow={flow} device={{ userAgent: '', maxTouchPoints: 0 }} onBack={() => undefined} />),
  );
  const page = within(at);
  return {
    page,
    alerts: () => page.queryAllByRole('alert').map((alert) => alert.textContent),
    add: () => page.queryByRole<HTMLButtonElement>('button', { name: ADD }),
    login: () => page.getByRole<HTMLButtonElement>('button', { name: EXISTING }),
  };
}

type Ready = Extract<PairingState, { step: 'ready' }>;
const VALID: Ready['link'] = {
  kind: 'valid',
  expiresAt: '2026-11-02T12:15:00.000Z',
  host: { id: `rh_${'h'.repeat(43)}`, name: 'Atlas', publicKey: 'q83vEjRWeJq83vEjRWeJq83vEjRWeJq83vEjRWeJq80' },
};
const ready = (notice: PairingNotice | undefined, canRegister = true): Ready => ({
  step: 'ready',
  link: VALID,
  notice,
  canRegister,
  pending: undefined,
});

it('在系统面板里取消：不说出错，页面和按钮照旧', () => {
  const { page, alerts, add, login } = show(ready({ kind: 'cancelled' }));
  page.getByRole('heading', { name: '连接 Atlas' });
  expect(alerts()).toEqual([]);
  expect(add()!.disabled).toBe(false);
  expect(login().disabled).toBe(false);
});

it.each([
  ['passkey_link_used', '这条配对链接已经用过了'],
  ['passkey_link_revoked', '这条配对链接已经作废：Mac 上生成了新的链接，或者主机的中转身份变了'],
  ['passkey_link_expired', '这条配对链接已经过期'],
  ['passkey_link_invalid', '主机不认这条配对链接'],
] as const)('用不了的链接（%s）：说是哪一种，只能用已有的通行密钥登录', (code, said) => {
  const { alerts, add, login } = show({ ...ready(undefined, false), link: { kind: 'problem', code } });
  expect(alerts()).toEqual([said]);
  expect(add()).toBeNull();
  expect(login().disabled).toBe(false);
});

it('添加没有成：各说各的；结果未确认时不能再添加', () => {
  const exists = show(ready({ kind: 'exists' }));
  expect(exists.alerts()).toEqual(['这台设备已经有这台 Mac 的通行密钥了']);
  expect(exists.login().disabled).toBe(false);

  const unknown = show(ready({ kind: 'unknown' }, false));
  expect(unknown.alerts()).toEqual(['结果未确认']);
  expect(unknown.add()).toBeNull();
  expect(unknown.login().disabled).toBe(false);

  const words = '通行密钥验证没有通过，请再试一次';
  const failed = show(ready({ kind: 'error', error: new ApiError(401, 'passkey_failed', words) }));
  failed.page.getByText(words);
  expect(failed.add()!.disabled).toBe(false);
});
