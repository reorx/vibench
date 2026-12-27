import { afterEach, beforeEach, expect, test } from 'bun:test';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fakeServer } from './support/fake-server.ts';
import { run, tempDir } from './support/run.ts';

let home: ReturnType<typeof tempDir>;
let server: ReturnType<typeof fakeServer>;
beforeEach(() => { home = tempDir('vb-login-'); server = fakeServer(); });
afterEach(() => { server.stop(); home.remove(); });
const env = () => ({ HOME: home.path, VIBENCH_CONFIG_DIR: join(home.path, 'config'), VIBENCH_SERVER: server.url });
const cli = (...args: string[]) => run(args, env());
const credentials = () => join(env().VIBENCH_CONFIG_DIR, 'credentials.json');
const requests = () => server.requests.filter(r => r.path === '/api/cli/authorizations').length;
/** What the request is for and that it takes no password, right before the code. */
const EXPLAINED = `为这个终端申请访问 Vibench 的权限，供终端里的 Agent 或脚本使用，要在 Vibench 网页上批准。
这里不用输入用户名和密码。网页的登录密码忘了，在装 Vibench 的那台 Mac 上运行 ~/.vibench/bin/vibench user <用户名> 重设。
验证码：BCDF-GHJK
`;

test('新申请和续等都先说明这是什么，已经登录时只显示身份', async () => {
  server.set({ pollStatus: 'pending' });
  for (let i = 0; i < 2; i++) expect((await cli('login', '--wait', '0')).stdout).toStartWith(EXPLAINED);
  expect(requests()).toBe(1);
  server.set({ pollStatus: 'approved' });
  expect((await cli('login', '--wait', '0')).stdout).toStartWith(EXPLAINED);
  const known = await cli('login');
  expect(known.code).toBe(0);
  expect(known.stdout).not.toContain('为这个终端申请');
  expect(known.stdout).not.toContain('验证码');
});

test('等待超时保留同一申请，批准后只保存令牌，退出撤销并清理', async () => {
  server.set({ pollStatus: 'pending' });
  const first = await cli('login', '--name', 'Terminal', '--server', server.url, '--wait', '1');
  expect(first.code).toBe(4);
  expect(first.stdout).toContain('BCDF-GHJK');
  expect(first.stdout).toContain('本机浏览器：http://127.0.0.1:4638/account/cli/authorize?code=BCDF-GHJK');
  expect(first.stdout).toContain('手机（托管 Web）：https://hosted.example/account/cli/authorize?code=BCDF-GHJK');
  expect(first.stdout + first.stderr).not.toContain('private-device-code');
  expect(statSync(credentials()).mode & 0o777).toBe(0o600);
  expect(server.requests.some(r => r.path.endsWith('/token'))).toBe(true);
  server.set({ pollStatus: 'approved' });
  const second = await cli('login');
  expect(second.code).toBe(0);
  expect(second.stdout).toContain('只读');
  expect(second.stdout).not.toContain('test-client-token');
  expect(requests()).toBe(1);
  expect(statSync(credentials()).mode & 0o777).toBe(0o600);
  expect(readFileSync(credentials(), 'utf8')).not.toContain('private-device-code');
  server.client.name = '新名字';
  server.client.permission = 'start';
  const identity = await cli('whoami');
  for (const value of [server.url, '新名字', '读 + 创建 + 启动']) expect(identity.stdout).toContain(value);
  expect((await cli('logout')).code).toBe(0);
  expect(server.requests.at(-1)?.path).toBe('/api/cli/logout');
  expect(existsSync(credentials()) && readFileSync(credentials(), 'utf8').includes('test-client-token')).toBe(false);
  expect((await cli('whoami')).stderr).toContain('~/.vibench/bin/vibench login');
});

test.each([['denied', '拒绝'], ['expired', '过期']] as const)('%s 提示原因，下次可以重新申请', async (status, message) => {
  server.set({ pollStatus: status });
  const result = await cli('login', '--server', server.url);
  expect(result.code).toBe(1);
  expect(result.stderr).toContain(message);
  server.set({ pollStatus: 'approved' });
  expect((await cli('login', '--server', server.url)).code).toBe(0);
  expect(requests()).toBe(2);
});

test('撤销后提示重新登录，旧令牌不会挡住新申请', async () => {
  expect((await cli('login', '--server', server.url)).code).toBe(0);
  server.revoke();
  expect((await cli('projects')).stderr).toContain('~/.vibench/bin/vibench login');
  expect((await cli('login')).code).toBe(0);
  expect(requests()).toBe(2);
});

test('等待期限也限制慢轮询，保留待批准申请', async () => {
  const gate = Promise.withResolvers<void>();
  server.set({ beforePoll: () => gate.promise, pollStatus: 'pending' });
  try {
    const result = await cli('login', '--server', server.url, '--wait', '1');
    expect(result.code).toBe(4);
    expect(readFileSync(credentials(), 'utf8')).toContain('private-device-code');
  } finally { gate.resolve(); }
});

test('一个终端正在领取令牌时，另一个终端不能创建或消费同一个申请', async () => {
  const received = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  server.set({ beforePoll: () => { received.resolve(); return release.promise; } });
  const first = cli('login', '--server', server.url);
  try {
    await received.promise;
    const second = await cli('login', '--wait', '0');
    expect(second.code).toBe(1);
    expect(second.stderr).toContain('其他终端');
    expect(requests()).toBe(1);
  } finally { release.resolve(); }
  expect((await first).code).toBe(0);
  expect((await cli('whoami')).code).toBe(0);
});

test('远端地址续等时只提供手机可打开的链接，始终显示验证码', async () => {
  const remote = server.url.replace('127.0.0.1', '0.0.0.0');
  const hosted = 'https://hosted.example/account/cli/authorize?code=ABCD-EFGH';
  const local = 'https://vibench.localhost/account/cli/authorize?code=ABCD-EFGH';
  server.set({ pollStatus: 'pending' });
  expect((await cli('login', '--server', remote, '--wait', '0')).code).toBe(4);
  const original = JSON.parse(readFileSync(credentials(), 'utf8'))[remote].pending;
  for (const hostedUrl of [hosted, 'http://localhost:4621/account/cli/authorize?code=ABCD-EFGH', null]) {
    // The listener is local while the selected URL takes the remote link-display branch.
    const pending = { ...original, userCode: 'ABCD-EFGH', localUrl: local, hostedUrl,
      expiresAt: new Date(Date.now() + 600_000).toISOString(), intervalSeconds: 3 };
    writeFileSync(credentials(), JSON.stringify({ [remote]: { pending } }), {mode: 0o600});
    const result = await cli('login', '--server', remote, '--wait', '0');
    expect(result.code).toBe(4);
    expect(result.stdout).toContain('验证码：ABCD-EFGH');
    expect(result.stdout).not.toContain(local);
    expect(result.stdout).not.toContain('localhost:4621');
    if (hostedUrl === hosted) expect(result.stdout).toContain('手机（托管 Web）：' + hosted);
    else expect(result.stdout).not.toContain('手机（托管 Web）');
  }
});

test('--wait 0 每次查一次，批准后重跑即可收下令牌', async () => {
  server.set({ pollStatus: 'pending' });
  expect((await cli('login', '--wait', '0')).code).toBe(4);
  expect(server.requests.filter(r => r.path.endsWith('/token'))).toHaveLength(1);
  server.set({ pollStatus: 'approved' });
  expect((await cli('login', '--wait', '0')).code).toBe(0);
  expect(requests()).toBe(1);
  expect((await cli('whoami')).code).toBe(0);
});

test('--new 替换指定 Server 的待批准申请，已有有效令牌时保留身份', async () => {
  server.set({ pollStatus: 'pending' });
  expect((await cli('login', '--wait', '0')).code).toBe(4);
  const old = JSON.parse(readFileSync(credentials(), 'utf8'))[server.url].pending;
  expect((await cli('login', '--new', '--name', 'replacement', '--wait', '0')).code).toBe(4);
  const fresh = JSON.parse(readFileSync(credentials(), 'utf8'))[server.url].pending;
  expect(fresh.deviceCode).not.toBe(old.deviceCode);
  expect(fresh.userCode).not.toBe(old.userCode);
  server.set({ pollStatus: 'approved' });
  expect((await cli('login', '--wait', '0')).stdout).toContain('replacement');
  expect((await cli('login', '--new')).code).toBe(0);
  expect(requests()).toBe(2);
});

test.each([
  { status: 429, code: 'too_many_authorizations', message: '待批准的申请过多' },
  { status: 503, code: 'unavailable', message: '暂时不可用' },
])('--new 遇到 $status 时保留原申请，批准旧验证码即可继续登录', async refusal => {
  server.set({ pollStatus: 'pending' });
  expect((await cli('login', '--wait', '0')).code).toBe(4);
  const saved = readFileSync(credentials(), 'utf8');
  const { userCode, deviceCode } = JSON.parse(saved)[server.url].pending;
  server.set({ apiRefusal: refusal });
  const result = await cli('login', '--new', '--wait', '0');
  expect(result.code).toBe(1);
  expect(readFileSync(credentials(), 'utf8')).toBe(saved);
  for (const hint of [refusal.code, userCode, '批准', '~/.vibench/bin/vibench login']) expect(result.stderr).toContain(hint);
  expect(result.stdout + result.stderr).not.toContain(deviceCode);
  if (refusal.status === 429) {
    expect(result.stderr).toContain('5');
    expect(result.stderr).toContain('20 分钟');
  }
  server.set({ pollStatus: 'approved', apiRefusal: null });
  expect((await cli('login', '--wait', '0')).code).toBe(0);
  expect(requests()).toBe(2);
});

test('首次申请遇到 429 也说明上限和有效期', async () => {
  server.set({ apiRefusal: { status: 429, code: 'too_many_authorizations', message: '待批准的申请过多' } });
  const result = await cli('login', '--new', '--wait', '0');
  expect(result.stderr).toContain('5');
  expect(result.stderr).toContain('20 分钟');
  expect(existsSync(credentials())).toBe(false);
});
