import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { COMMUNITY_URL } from '@/components/community.tsx';
import { PermissionRow } from '@/features/devices/PermissionRows.tsx';
import type { PermissionId, PermissionState } from '@/lib/permissions.ts';
import type { World } from '@/storybook/fake-server.ts';
import { demoDisk } from '@/storybook/fake-server/folders.ts';
import { storyRouter } from '@/storybook/route.ts';
import { server } from '@/storybook/runtime.ts';
import {
  appWorld,
  away,
  before,
  defaults,
  failing,
  FIRST_RUN_ID,
  firstRunWorld,
  guideWorld,
  permissionReport,
  ready,
  VIBENCH_HOLDER,
} from '@/storybook/scenes/setup-guide.ts';
import { SetupGuidePage } from './SetupGuidePage.tsx';

// 设置向导，照 kb/plans/2026-12-17-onboarding/design/setup-guide.html 的框。场景在 storybook/scenes/setup-guide.ts。

const wide = { viewport: { value: 'desktop', isRotated: false } };
const phone = { viewport: { value: 'phone', isRotated: false } };

const meta = {
  title: '页面/设置向导',
  id: 'page-setup-guide',
  component: SetupGuidePage,
  globals: wide,
} satisfies Meta<typeof SetupGuidePage>;

export default meta;
type Story = StoryObj<typeof meta>;

const fail = (status: number, code: string, message: string) => ({ fail: { status, code, message } });
const body = () => within(document.body);
const at = (step: Parameters<typeof before>[0], parts?: Parameters<typeof guideWorld>[1]) => ({
  url: paths.welcome(step),
  world: guideWorld(before(step), parts),
});
/** To look at: what each one does is checked at the desktop's width. */
const onPhone = (story: Story, name: string): Story => ({
  name,
  tags: ['!test'],
  globals: phone,
  parameters: story.parameters,
});
const where = () => {
  const { pathname, search } = storyRouter.current!.state.location;
  return pathname + search;
};
/** At most one black button in sight, the rule of every step. */
const oneBlack = () =>
  expect(document.querySelectorAll('.sg-btn.go:enabled, .dk-start-go:enabled').length).toBeLessThanOrEqual(1);
const next = (name: string) => body().findByRole('button', { name });
/** The window's button, once the folder was looked at. */
const takeIt = async (button: HTMLElement) => {
  await waitFor(() => expect(button).toBeEnabled());
  await userEvent.click(button);
};

// ---- 第 1 步 ----

export const Permissions: Story = {
  name: '第 1 步 · 系统授权（全部没有）',
  parameters: at('permissions'),
  play: async () => {
    await body().findByRole('heading', { name: '先定好 Agent 在这台 Mac 上能做什么' });
    await body().findByRole('button', { name: '重新检查' });
    oneBlack();
    await userEvent.click(await next('先跳过'));
    await body().findByRole('heading', { name: '登录你平时用的 Agent' });
    expect(server.world.setupGuide!.steps[0]).toEqual({ id: 'permissions', status: 'skipped' });
  },
};
export const PermissionsAllGranted: Story = {
  name: '第 1 步 · 全部允许',
  parameters: at('permissions', {
    permissions: permissionReport({
      full_disk_access: 'granted',
      accessibility: 'granted',
      screen_recording: 'granted',
      automation_finder: 'granted',
      automation_system_events: 'granted',
      local_network: 'granted',
    }),
  }),
  play: async () => {
    await body().findByText('都打开了');
    const lan = await body().findByRole('group', { name: '本地网络' });
    within(lan).getByText('已允许');
    expect(within(lan).queryByRole('button')).toBeNull();
    oneBlack();
    const go = await next('继续');
    expect(go).toHaveClass('go');
  },
};
export const PermissionsWaiting: Story = {
  name: '第 1 步 · 等待中（完全磁盘访问「+」与屏幕录制再确认）',
  parameters: at('permissions'),
  play: async () => {
    const fda = await body().findByRole('group', { name: '完全磁盘访问' });
    await userEvent.click(await within(fda).findByRole('button', { name: '去打开' }));
    await within(fda).findByText(/⇧⌘G/);
    within(fda).getByText(VIBENCH_HOLDER.path);

    const sr = await body().findByRole('group', { name: '屏幕录制' });
    await userEvent.click(await within(sr).findByRole('button', { name: '去打开' }));
    await within(sr).findByText(/绕过系统私有的窗口选择器/);
    within(sr).getByRole('button', { name: '打开系统设置' });

    // 模拟用户在系统设置里打开屏幕录制，点击重新检查后变「已允许」并自动发一次截屏请求
    server.world.recheckPermissions = {
      dev_local: permissionReport({ screen_recording: 'granted' }),
    };
    await userEvent.click(await next('重新检查'));
    await within(sr).findByText('已允许');
    await within(sr).findByText(/绕过窗口选择器/);
    const srCalls = server.deviceWrites.filter(
      (write) => write.call === 'requestDevicePermission' && write.permission === 'screen_recording',
    );
    expect(srCalls).toHaveLength(2);
  },
};
export const PermissionsLocalNetwork: Story = {
  name: '第 1 步 · 等本地网络的弹框，示意图写明这里点不了',
  parameters: at('permissions'),
  play: async () => {
    const lan = await body().findByRole('group', { name: '本地网络' });
    await userEvent.click(await within(lan).findByRole('button', { name: '去打开' }));
    await within(lan).findByText('等你在「Atlas」上点「允许」…');
    within(lan).getByText(/点完这里几秒内会变成「已允许」/);
    within(lan).getByText('示意图。真的框在「Atlas」的屏幕上，这里点不了。');
  },
};
export const PermissionsAsked: Story = {
  name: '第 1 步 · 查不到的两项点过了，不等',
  parameters: at('permissions', { permissions: permissionReport({ local_network: 'unknown' }) }),
  play: async () => {
    const lan = await body().findByRole('group', { name: '本地网络' });
    await userEvent.click(await within(lan).findByRole('button', { name: '去点一下' }));
    await within(lan).findByText(/已从「Atlas」连了一次局域网/);
    within(lan).getByRole('button', { name: '再点一次' });
    within(lan).getByRole('button', { name: '打开系统设置' });

    const tools = await body().findByRole('group', { name: '开发者工具' });
    await userEvent.click(within(tools).getByRole('button', { name: '去打开' }));
    await within(tools).findByText(/已在「Atlas」上打开系统设置的「开发者工具」/);
    within(tools).getByText(VIBENCH_HOLDER.path);
    within(tools).getByRole('button', { name: '再打开一次' });
    for (const row of [lan, tools]) expect(row).not.toHaveTextContent(/等你在|弹出了一个框|点好了/);
  },
};
export const PermissionsUnchecked: Story = {
  name: '第 1 步 · 没查过',
  parameters: at('permissions', { permissions: null }),
  play: async () => {
    await body().findByRole('button', { name: '立即检查' });
    const fda = await body().findByRole('group', { name: '完全磁盘访问' });
    await within(fda).findByText(/要打开的话，在 系统设置/);
  },
};
export const PermissionsLocked: Story = {
  name: '第 1 步 · 锁屏',
  parameters: at('permissions', { permissions: permissionReport({}, { screenLocked: true }) }),
  play: async () => {
    const ax = await body().findByRole('group', { name: '辅助功能' });
    await userEvent.click(await within(ax).findByRole('button', { name: '去打开' }));
    await within(ax).findByText(/锁着屏，现在弹框也看不到/);
  },
};
export const PermissionsDeniedAndUnknown: Story = {
  name: '第 1 步 · 拒绝过、查不到与没连局域网',
  parameters: at('permissions', {
    permissions: permissionReport({
      automation_finder: 'denied',
      automation_system_events: 'not_determined',
      local_network: 'unknown',
      developer_tools: 'unknown',
    }),
    permissionOutcomes: {
      dev_local: { local_network: 'unavailable' },
    },
  }),
  play: async () => {
    const auto = await body().findByRole('group', { name: '控制其他 App' });
    await within(auto).findByText(/之前点过「不允许」/);
    await userEvent.click(within(auto).getByRole('button', { name: '去设置里打开' }));
    await waitFor(() =>
      expect(server.deviceWrites).toContainEqual({
        call: 'requestDevicePermission',
        deviceId: 'dev_local',
        permission: 'automation',
        mode: 'settings',
      }),
    );
    // 拒绝过就不再弹框：等的是系统设置里的开关
    await within(auto).findByText('等你在「Atlas」上打开…');
    expect(auto).toHaveTextContent('打开 Vibench 下面访达和 System Events 的开关');
    within(auto).getByText('示意图。开关在「Atlas」的系统设置里，这里点不了。');
    expect(auto).not.toHaveTextContent(/弹出/);

    const lan = await body().findByRole('group', { name: '本地网络' });
    await userEvent.click(within(lan).getByRole('button', { name: '去点一下' }));
    await within(lan).findByText(/现在没连局域网，连上后再点/);
  },
};
export const Unpaired: Story = {
  name: '还没设置完',
  parameters: at('permissions', { devices: [], guide: { device: null } }),
  play: async () => {
    await body().findByText('~/.vibench/bin/vibench setup');
    expect(body().queryByText('~/.vibench/bin/vibench service start dispatcher')).toBeNull();
    expect(body().getByText('等这台 Mac 设置完，才能继续。')).toBeVisible();
    expect(await next('继续')).toBeDisabled();
  },
};
export const PhoneUnpaired = onPhone(Unpaired, '手机 · 还没设置完');
export const Offline: Story = {
  name: '后台没在运行',
  parameters: at('permissions', { online: false }),
  play: async () => {
    await body().findByText('~/.vibench/bin/vibench service start dispatcher');
    expect(body().getByText('~/.vibench/bin/vibench status')).toBeVisible();
    expect(await next('继续')).toBeDisabled();
  },
};
const STATES: [PermissionId, PermissionState, { blind?: boolean; noDialog?: boolean }?][] = [
  ['full_disk_access', 'off'],
  ['full_disk_access', 'wait'],
  ['screen_recording', 'wait'],
  ['screen_recording', 'on'],
  ['automation', 'wait'],
  ['accessibility', 'on'],
  ['accessibility', 'late'],
  ['accessibility', 'locked'],
  ['automation', 'denied'],
  ['automation', 'wait', { noDialog: true }],
  ['local_network', 'wait'],
  ['local_network', 'wait', { noDialog: true }],
  ['local_network', 'unavailable'],
  ['local_network', 'unavailable', { blind: true }],
  ['local_network', 'na'],
  ['developer_tools', 'unknown', { blind: true }],
  ['local_network', 'asked', { blind: true }],
  ['developer_tools', 'asked', { blind: true }],
];
export const PermissionStates: Story = {
  tags: ['!test'],
  name: '一项授权的全部状态',
  render: () => (
    <div className="crd dk sg" style={{ display: 'block', overflow: 'auto', height: '100dvh' }}>
      <div className="sg-body">
        {STATES.map(([id, state, known], i) => (
          <PermissionRow
            key={i}
            id={id}
            state={state}
            {...known}
            device="Atlas"
            holder="Vibench"
            holderPath={VIBENCH_HOLDER.path}
            first={i === 0}
            screenFollowUp={id === 'screen_recording' && state === 'on'}
            onOpen={() => undefined}
          />
        ))}
      </div>
    </div>
  ),
};

// ---- 第 2 步 ----

export const Agents: Story = {
  name: '第 2 步 · 有一个能用，没装的收成一行',
  parameters: at('agents'),
  play: async () => {
    const codex = await body().findByRole('group', { name: 'Codex' });
    await waitFor(() => expect(codex).toHaveTextContent('个人说明也会被读到'));
    await waitFor(async () => expect(await next('继续')).toBeEnabled());
    oneBlack();
    await userEvent.click(await next('怎么装 Antigravity'));
    body().getByRole('link', { name: '安装说明' });
  },
};
export const NoAgent: Story = {
  name: '一个都没有',
  parameters: at('agents', { agents: [away('claude'), away('codex', false), away('agy', false)] }),
  play: async () => {
    await body().findByText('至少登录一个 Agent 才能继续。');
    expect(await next('继续')).toBeDisabled();
    body().getByText('npm install -g @openai/codex');
    // Logged in meanwhile: asked again, without a reload.
    server.world.agents = [ready('claude'), away('codex', false), away('agy', false)];
    await userEvent.click(await next('重新检查'));
    await waitFor(async () => expect(await next('继续')).toBeEnabled());
  },
};
export const OddAgents: Story = {
  name: '没有答复，在等系统授权',
  parameters: at('agents', {
    agents: [failing('claude', 'command_timeout', '超时'), failing('codex', 'privacy_pending'), away('agy', false)],
  }),
  play: async () => {
    await body().findByText(/现在没有设代理/);
    await userEvent.click(await next('去第 1 步允许'));
    await body().findByText('Codex 的配置文件');
  },
};

// ---- 第 3 步 ----

export const Defaults: Story = {
  name: '第 3 步 · 登录了两家',
  parameters: at('defaults'),
  play: async () => {
    await body().findByText(/按你登录的 Claude Code 和 Codex 排好了/);
    oneBlack();
    await userEvent.click(await next('看看内容'));
    body().getByText(/删掉这个文件，就回到/);
    await userEvent.click(await next('就用这些'));
    await waitFor(() => expect(where()).toBe('/welcome?step=phone'));
  },
};
export const DefaultsLoading: Story = {
  tags: ['!test'],
  name: '还在查',
  parameters: at('defaults', { answers: { getDeviceCoordinatorPreference: { hang: true } } }),
  play: async () => {
    await body().findByText('和你对话，安排并跟进工作');
    expect(await next('就用这些')).toBeDisabled();
  },
};
export const DefaultsCodex: Story = {
  tags: ['!test'],
  name: '只登录了 Codex',
  parameters: at('defaults', { devicePreference: defaults(['not_logged_in', 'ready', 'not_installed']) }),
};
export const DefaultsPartial: Story = {
  tags: ['!test'],
  name: '有一家没答复',
  parameters: at('defaults', { devicePreference: defaults(['unknown', 'ready', 'not_installed']) }),
};
export const DefaultsKept: Story = {
  tags: ['!test'],
  name: '已经有配置文件',
  parameters: at('defaults', { devicePreference: defaults(['ready', 'ready', 'not_installed'], { state: 'ok' }) }),
};
export const DefaultsBroken: Story = {
  tags: ['!test'],
  name: '已有的文件写错了',
  parameters: at('defaults', {
    devicePreference: defaults(['ready', 'ready', 'not_installed'], {
      state: 'invalid',
      problems: ['第 12 行：roles 里的 review 没有 description'],
    }),
  }),
};
export const DefaultsNoModel: Story = {
  name: '已有的文件选不出模型',
  parameters: at('defaults', {
    devicePreference: defaults(['not_logged_in', 'ready', 'not_installed'], {
      state: 'ok',
      candidates: [{ text: 'sonnet', choice: null, problem: 'unknown_model' }],
    }),
  }),
  play: async () => {
    await body().findByText('没有能用的模型');
    expect(await next('就用这些')).toBeDisabled();
    oneBlack();
  },
};
export const DefaultsFailed: Story = {
  name: '写不进去',
  parameters: at('defaults', {
    answers: { decideSetupGuide: fail(502, 'not_permitted', '~/.agents 这个文件夹没有写入权限') },
  }),
  play: async () => {
    await waitFor(async () => expect(await next('就用这些')).toBeEnabled());
    await userEvent.click(await next('就用这些'));
    await body().findByText('配置文件没写进去，这一步还没完成');
    await next('再试一次');
  },
};

// ---- 第 4 步 ----

export const Phone: Story = {
  tags: ['!test'],
  name: '第 4 步 · 等手机扫码',
  parameters: at('phone'),
  play: async () => {
    await body().findByRole('img', { name: '配对链接的二维码' });
    await next('先跳过');
  },
};
const PASSKEY = {
  id: 'pk_1',
  name: 'iPhone',
  createdAt: '2026-12-17T03:00:00.000Z',
  lastUsedAt: null,
  usable: true,
};
export const PhoneLinked: Story = {
  name: '连上了',
  parameters: {
    url: paths.welcome('phone'),
    world: guideWorld({ ...before('phone'), phone: 'done' }, { passkeys: [PASSKEY] }),
  },
  play: async () => {
    await body().findByText('iPhone 已连上');
    oneBlack();
  },
};
export const PhoneUnjoined: Story = {
  name: '没加入中转',
  parameters: at('phone', {
    relayStatus: { membership: 'unjoined' },
  }),
  play: async () => {
    const link = await body().findByRole('link', { name: /填写调查获取/ });
    expect(link).toHaveAttribute('href', 'https://vibench.dev/survey');
    expect(link).toHaveAttribute('target', '_blank');
    await userEvent.click(await next('先跳过'));
    await waitFor(() => expect(where()).toBe('/welcome?step=project'));
  },
};

const joinFromPhone = (answers: World['answers']) => at('phone', { relayStatus: { membership: 'unjoined' }, answers });
async function pasteAndJoin(code = 'ri_' + 'a'.repeat(43)) {
  const field = await body().findByLabelText('粘贴准入码');
  await userEvent.type(field, '  ' + code + '  ');
  await userEvent.click(await next('加入中转'));
  return field;
}

export const PhoneJoinNewCode: Story = {
  name: '粘贴以 vb_ 开头的准入码，加入后显示配对码',
  parameters: joinFromPhone({}),
  play: async () => {
    const field = await pasteAndJoin('vb_2x4y6z8a0b1c2d3e4f5g6h7j8k');
    expect(field).toHaveValue('');
    await body().findByRole('img', { name: '配对链接的二维码' });
  },
};

export const PhoneJoinInvalid: Story = {
  tags: ['!test'],
  name: '误粘邮件内容，留在本机提示重新复制',
  parameters: joinFromPhone({ relayJoin: fail(502, 'join_unknown', '不应发出请求') }),
  play: async () => {
    const field = await body().findByLabelText('粘贴准入码');
    await userEvent.type(field, 'email text');
    await userEvent.click(await next('加入中转'));
    await body().findByText(/重新复制完整的一行/);
    expect(field).toHaveValue('');
  },
};

export const PhoneJoinLostResponse: Story = {
  name: '已登记但回包丢失，查到状态后显示配对码',
  parameters: joinFromPhone({ relayJoin: { holdResponse: true } }),
  play: async () => {
    const field = await pasteAndJoin();
    await waitFor(() => expect(server.responseHeld('relayJoin')).toBe(true));
    expect(field).toHaveValue('');
    expect(field).toBeDisabled();
    server.releaseResponse('relayJoin', { status: 0, code: 'network_error', message: '断线' });
    await body().findByRole('img', { name: '配对链接的二维码' });
  },
};

export const PhoneJoinUnknown: Story = {
  name: '窄屏 · 无法确认登记，可手动重填原码',
  globals: phone,
  parameters: joinFromPhone({ relayJoin: fail(502, 'join_unknown', '未知') }),
  play: async () => {
    await pasteAndJoin();
    await body().findByText('加入结果未确认。请再提交一次同一枚准入码。');
    expect(await body().findByLabelText('粘贴准入码')).toHaveValue('');
    expect(body().queryByText(/你已排队/)).toBeNull();
    await pasteAndJoin();
  },
};

export const PhoneJoinOffline: Story = {
  tags: ['!test'],
  name: '窄屏 · 连不上中转，准入码还没发出',
  globals: phone,
  parameters: joinFromPhone({ relayJoin: fail(503, 'relay_unreachable', '未发出') }),
  play: async () => {
    const field = await pasteAndJoin();
    await body().findByText(/准入码尚未发送/);
    expect(field).toHaveValue('');
    expect(field).toBeEnabled();
  },
};

// 中转拒绝时没有用掉准入码。仅申请码过期时指向「获取准入码」，手工码不承诺排队。
const recover = async () => {
  const link = await body().findByRole('link', { name: /获取准入码/ });
  expect(link).toHaveAttribute('href', 'https://vibench.dev/survey#code');
  expect(link).toHaveAttribute('target', '_blank');
};
export const PhoneJoinFull: Story = {
  name: '中转已满，有效期内可再试',
  parameters: joinFromPhone({ relayJoin: fail(409, 'relay_full', '满') }),
  play: async () => {
    const field = await pasteAndJoin();
    await body().findByText('中转已满，这次没有用掉准入码。请在有效期内稍后再试。手工发放的码请联系发码人。');
    expect(body().queryByRole('link', { name: /获取准入码/ })).toBeNull();
    expect(field).toHaveValue('');
  },
};

export const PhoneJoinWaiting: Story = {
  tags: ['!test'],
  name: '窄屏 · 旧中转暂时没有空位',
  globals: phone,
  parameters: joinFromPhone({ relayJoin: fail(409, 'relay_waiting', '等') }),
  play: async () => {
    await pasteAndJoin();
    await body().findByText(/请在有效期内稍后再试/);
    expect(body().queryByRole('link', { name: /获取准入码/ })).toBeNull();
  },
};

export const PhoneJoinFullManual: Story = {
  name: '手工码遇满额，不提排队也不指向调查页',
  parameters: joinFromPhone({ relayJoin: fail(409, 'relay_full_manual', '满') }),
  play: async () => {
    await pasteAndJoin();
    const alert = await body().findByRole('alert');
    expect(alert).toHaveTextContent('中转已满，这次没有用掉准入码。请在有效期内稍后再试。手工发放的码请联系发码人。');
    expect(alert).not.toHaveTextContent(/排队|邮件/);
    expect(body().queryByRole('link', { name: /获取准入码/ })).toBeNull();
  },
};

export const PhoneJoinExpiredLinked: Story = {
  name: '准入码过期，用申请邮箱换码免重填',
  parameters: joinFromPhone({ relayJoin: fail(410, 'invite_expired_linked', '过期') }),
  play: async () => {
    await pasteAndJoin();
    await body().findByText(/输入填写问卷时用的邮箱即可获取新码/);
    await recover();
  },
};

export const PhoneJoinExpiredManual: Story = {
  tags: ['!test'],
  name: '手工码过期，联系发码人',
  parameters: joinFromPhone({ relayJoin: fail(410, 'invite_expired', '过期') }),
  play: async () => {
    await pasteAndJoin();
    await body().findByText('准入码已过期，请联系发给你准入码的人。');
    expect(body().queryByRole('link', { name: /获取准入码/ })).toBeNull();
  },
};

export const PhoneJoinChecking: Story = {
  tags: ['!test'],
  name: '暂时无法核对名额，稍后再试',
  parameters: joinFromPhone({ relayJoin: fail(503, 'relay_checking', '核对中') }),
  play: async () => {
    const field = await pasteAndJoin();
    await body().findByText('暂时无法核对中转名额。这次没有用掉准入码，请稍后再试。');
    expect(field).toBeEnabled();
    expect(body().queryByRole('link', { name: /获取准入码/ })).toBeNull();
  },
};

// ---- 第 5 步 ----

export const ProjectStep: Story = {
  name: '第 5 步 · 最近用过的点一下就添加，再换一个',
  parameters: at('project'),
  play: async () => {
    await body().findByText('来自 Claude Code 和 Codex');
    oneBlack();
    await userEvent.click(await next('添加 周报'));
    await body().findByText('Atlas · ~/Documents/周报');
    await body().findByText(/^不是 git 仓库：可以开 Coordinator/);
    await waitFor(async () => expect(await next('继续')).toBeEnabled());
    oneBlack();
    await userEvent.click(await next('换一个'));
    const picker = within(await body().findByRole('dialog', { name: /^添加项目/ }));
    await expect(picker.queryByText('设备')).toBeNull();
    await userEvent.click(await picker.findByRole('option', { name: /^landing-page/ }));
    await takeIt(picker.getByRole('button', { name: '添加' }));
    await body().findByText('Atlas · ~/Code/landing-page');
    // The first one stays in the list; choosing it again goes back to it, though it was added earlier.
    await userEvent.click(await next('换一个'));
    const again = within(await body().findByRole('dialog', { name: /^添加项目/ }));
    await userEvent.click(await again.findByRole('button', { name: '文稿' }));
    await userEvent.click(await again.findByRole('option', { name: /^周报/ }));
    await userEvent.click(await again.findByRole('button', { name: '打开它' }));
    await body().findByText('Atlas · ~/Documents/周报');
  },
};

export const ProjectChoose: Story = {
  name: '第 5 步 · 没用过 Claude Code 和 Codex：直接选文件夹',
  parameters: at('project', { disks: { dev_local: demoDisk({ recent: [] }) } }),
  play: async () => {
    await userEvent.click(await next('选文件夹…'));
    const picker = within(await body().findByRole('dialog', { name: /^添加项目/ }));
    await userEvent.click(await picker.findByRole('option', { name: 'Code' }));
    await userEvent.click(await picker.findByRole('option', { name: 'landing-page' }));
    await takeIt(picker.getByRole('button', { name: '添加' }));
    await body().findByText('Atlas · ~/Code/landing-page');
  },
};

// ---- 第 6 步 ----

export const FirstRun: Story = {
  name: '第 6 步 · 开始，进到真的工作页',
  parameters: at('first_run'),
  play: async () => {
    await body().findByText(/会用掉一点 Claude Code 的额度/);
    oneBlack();
    await userEvent.click(await next('开始'));
    await waitFor(() => expect(where()).toMatch(/^\/coordinators\//));
    await body().findByText('设置向导 · 第 6 步');
    expect(server.world.setupGuide!.firstCoordinatorId).toBe(where().split('/').at(-1));
  },
};
const work = (...how: Parameters<typeof firstRunWorld>) => ({
  url: paths.coordinator(FIRST_RUN_ID),
  world: firstRunWorld(...how),
});
export const Running: Story = {
  tags: ['!test'],
  name: '在跑',
  parameters: work('running'),
  play: async () => {
    await body().findByText('Coordinator 派了一个 Worker 去读仓库，等它回来。');
  },
};
export const Failed: Story = {
  tags: ['!test'],
  name: '没跑起来',
  parameters: work('limit'),
  play: async () => {
    await body().findByText('没跑起来：Claude Code 的额度用完了');
  },
};
export const RanThrough: Story = {
  name: '第一个 Coordinator 跑通了，还剩最后一步',
  parameters: work('done'),
  play: async () => {
    const strip = await body().findByRole('status', { name: '设置向导' });
    expect(strip).toHaveTextContent('第一个 Coordinator 跑通了');
    expect(strip).toHaveTextContent('还剩最后一步：安装 App。');
    within(strip).getByRole('button', { name: '去最后一步' });
  },
};
export const Done: Story = {
  name: '设置完成；看配置打开标题菜单，关掉以后不再出现',
  parameters: work('done', 'skipped'),
  play: async () => {
    const strip = await body().findByRole('status', { name: '设置向导' });
    expect(strip).toHaveTextContent('设置完成');
    const community = within(strip).getByRole('link', { name: '加入 Vibench 社区 ↗' });
    await expect(community).toHaveAttribute('href', COMMUNITY_URL);
    await expect(community).toHaveAttribute('target', '_blank');
    await userEvent.click(within(strip).getByRole('button', { name: '看配置' }));
    await body().findByRole('dialog', { name: 'Coordinator 的菜单' });
    await userEvent.keyboard('{Escape}');
  },
};

export const FirstRunBack: Story = {
  name: '第 6 步 · 做完以后点回来，不再请人开第二个',
  parameters: { url: paths.welcome('first_run'), world: firstRunWorld('done') },
  play: async () => {
    await body().findByRole('heading', { name: '第一个 Coordinator 跑通了' });
    expect(body().queryByRole('button', { name: '开始' })).toBeNull();
    oneBlack();
  },
};

// ---- 第 7 步 ----

const app = (parts?: Parameters<typeof appWorld>[0]) => ({ url: paths.welcome('app'), world: appWorld(parts) });
const SAFARI =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15';
const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1';
const told = () => server.setupDecisions.filter(({ action }) => action === 'app_installed');

export const App: Story = {
  name: '从第一个 Coordinator 走到第 7 步；Chrome 装好以后停在这一步，手动回首页',
  parameters: work('done'),
  play: async () => {
    await userEvent.click(await next('去最后一步'));
    await waitFor(() => expect(where()).toBe('/welcome?step=app'));
    await body().findByRole('heading', { name: '装到这台 Mac' });
    await next('先不装，完成设置');
    oneBlack();
    await userEvent.click(await next('安装'));
    await body().findByText('App 已经安装好了');
    await waitFor(() => expect(server.world.setupGuide!.completedAt).not.toBeNull());
    expect(told()).toHaveLength(1);
    expect(where()).toBe('/welcome?step=app');
    oneBlack();
    await userEvent.click(await next('完成设置'));
    await waitFor(() => expect(where()).toBe('/'));
    // The first Coordinator's page does not say 设置完成 once more.
    void storyRouter.current!.navigate(paths.coordinator(FIRST_RUN_ID));
    await body().findByText('认识 recipe-box');
    expect(body().queryByRole('status', { name: '设置向导' })).toBeNull();
  },
};
export const AppSkipped: Story = {
  name: '第 7 步 · 框里点了取消，改说菜单里怎么装；跳过去首页',
  parameters: app({ install: { answer: 'dismissed' } }),
  play: async () => {
    await userEvent.click(await next('安装'));
    await body().findByText(/还没装过：点 Chrome 右上角的/);
    expect(told()).toHaveLength(0);
    await userEvent.click(await next('先不装，完成设置'));
    await waitFor(() => expect(where()).toBe('/'));
    expect(server.world.setupGuide!.steps.at(-1)).toEqual({ id: 'app', status: 'skipped' });
  },
};
export const AppReady: Story = { tags: ['!test'], name: '第 7 步 · Chrome', parameters: app() };
export const AppInstalled: Story = {
  tags: ['!test'],
  name: '第 7 步 · 装好了',
  parameters: { url: paths.welcome('app'), world: appWorld({ joined: true, install: { installed: true } }) },
};
export const AppSafari: Story = {
  tags: ['!test'],
  name: '第 7 步 · Safari',
  parameters: app({ install: { userAgent: SAFARI, prompt: 'none' } }),
};
export const AppFromDock: Story = {
  name: '第 7 步 · Safari 装好后从程序坞打开，这一页自己变成装好了',
  parameters: AppSafari.parameters,
  play: async () => {
    await body().findByText(/点屏幕顶上的「文件」菜单/);
    // That window, an App of its own, tells the Server: this page hears of it.
    await server.api.decideSetupGuide({ action: 'app_installed' });
    await body().findByText('App 已经安装好了');
  },
};
export const AppByHand: Story = {
  tags: ['!test'],
  name: '第 7 步 · Chrome 不给框',
  parameters: app({ install: { prompt: 'none' } }),
};
export const AppInsecure: Story = {
  name: '第 7 步 · 从局域网 IP 打开',
  parameters: app({ install: { secure: false, origin: 'http://192.168.1.20:4638', prompt: 'none' } }),
  play: async () => {
    await body().findByRole('heading', { name: '用这个地址打开时装不了' });
    body().getByText('http://localhost:4638/welcome?step=app');
  },
};

// ---- 向导外面 ----

/** 第 1 步 tells where to make up what was left off: that road has to lead there in the new interface. */
export const PermissionsLater: Story = {
  name: '第 1 步说「以后在设备里补」：回首页，菜单进「设备」，点这台 Mac，系统授权在那里',
  parameters: at('permissions'),
  play: async () => {
    await body().findByText('没打开的，以后从右上角的菜单进「设备」，点「Atlas」，在「系统授权」里补。');
    await userEvent.click(await next('以后再说'));
    await waitFor(() => expect(where()).toBe('/'));
    await userEvent.click(await next('导航与账号'));
    await userEvent.click(await body().findByRole('menuitem', { name: '设备' }));
    await userEvent.click(await body().findByRole('link', { name: /Atlas/ }));
    await waitFor(() => expect(where()).toBe(paths.device('dev_local')));
    await body().findByRole('heading', { name: '系统授权' });
    const fda = await body().findByRole('group', { name: '完全磁盘访问' });
    await expect(within(fda).getByRole('button', { name: '去打开' })).toBeEnabled();
  },
};
export const PermissionsLaterPhone = onPhone(PermissionsLater, '手机 · 第 1 步说「以后在设备里补」');
const AWAY = { ...before('project') };
export const Opens: Story = {
  name: '第一次登录自动进来；「以后再说」回首页，留一张卡片和菜单里的一行',
  parameters: { url: paths.home(), world: guideWorld(AWAY, { guide: { shouldOpen: true } }) },
  play: async () => {
    await waitFor(() => expect(where()).toBe('/welcome?step=project'));
    await userEvent.click(await next('以后再说'));
    await waitFor(() => expect(where()).toBe('/'));
    await body().findByText('设置还差 3 步');
    await userEvent.click(await next('导航与账号'));
    await body().findByRole('menuitem', { name: /设置向导/ });
    await userEvent.keyboard('{Escape}');
    await userEvent.click(await next('关掉这张卡片'));
    await waitFor(() => expect(body().queryByText('设置还差 3 步')).toBeNull());
  },
};
export const Card: Story = { tags: ['!test'], name: '首页的卡片', parameters: { url: paths.home(), world: guideWorld(AWAY) } };
export const Over: Story = {
  name: '做完以后：旧地址回首页，菜单里没有它',
  parameters: { url: paths.welcome('agents'), world: guideWorld(before('first_run'), { setupGuide: undefined }) },
  play: async () => {
    await waitFor(() => expect(where()).toBe('/'));
    await userEvent.click(await next('导航与账号'));
    await body().findByRole('menuitem', { name: '存储' });
    expect(body().queryByRole('menuitem', { name: /设置向导/ })).toBeNull();
  },
};

// ---- 手机 ----

export const PhonePermissions: Story = {
  ...onPhone(Permissions, '手机 · 第 1 步，展开七步'),
  tags: [],
  play: async () => {
    await userEvent.click(await next('系统授权 1 / 7'));
    await userEvent.click(await next('没做 Agent'));
    await body().findByRole('heading', { name: '登录你平时用的 Agent' });
  },
};
export const PhoneFirstStep = onPhone(Permissions, '手机 · 第 1 步');
export const PhoneAgents = onPhone(NoAgent, '手机 · 第 2 步');
export const PhoneDefaults = onPhone(Defaults, '手机 · 第 3 步');
export const PhonePair = onPhone(PhoneLinked, '手机 · 第 4 步');
export const PhoneProject = onPhone(ProjectStep, '手机 · 第 5 步');
export const PhoneFirstRun = onPhone(FirstRun, '手机 · 第 6 步');
export const PhoneRunning = onPhone(Running, '手机 · 在跑');
export const PhoneDone = onPhone(Done, '手机 · 设置完成');
export const PhoneApp: Story = {
  name: '手机 · 第 7 步',
  globals: phone,
  parameters: app({ joined: true, install: { userAgent: IPHONE, touchPoints: 5, prompt: 'none' } }),
  play: async () => {
    await body().findByRole('heading', { name: '装到这台 iPhone' });
    // On a phone it is about the phone: the Server is told of the Mac's App only by a page that is installed.
    expect(told()).toHaveLength(0);
  },
};
export const PhoneCard = onPhone(Card, '手机 · 首页的卡片');
