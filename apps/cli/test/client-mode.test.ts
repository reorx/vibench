import { afterEach, beforeEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Project } from '@vibench/http';
import { selectProject } from '../src/client-mode.ts';
import { fakeServer } from './support/fake-server.ts';
import { run, sessionEnv, tempDir } from './support/run.ts';
import { CREDENTIAL, planTwo, worktreeIssue } from './support/fixtures.ts';

const project = (id: string, name: string, path: string): Project => ({ id, name, path, deviceId: 'device', createdAt: '', git: true, currentBranch: null, deletedAt: null });
const projects = [project('abc', 'App', '/repos/app'), project('def', 'Nested', '/repos/app/lib'), project('ghi', 'APP', '/other')];

test('按 id、名字或最长目录边界匹配，无法唯一确定时列出候选项目 id', () => {
  expect(selectProject(projects, 'ABC', '/').id).toBe('abc');
  expect(selectProject(projects, 'nested', '/').id).toBe('def');
  expect(selectProject(projects, undefined, '/repos/app/lib/src').id).toBe('def');
  expect(selectProject(projects, undefined, '/repos/app').id).toBe('abc');
  for (const [name, cwd, ids] of [['app', '/', ['abc', 'ghi']], [undefined, '/repos/apple', ['abc', 'def', 'ghi']], ['unknown', '/', ['abc', 'def', 'ghi']]] as const) {
    for (const id of ids) expect(() => selectProject(projects, name, cwd)).toThrow(id);
  }
  expect(() => selectProject([...projects, project('other', 'Device 2', '/repos/app/lib')], undefined, '/repos/app/lib')).toThrow('--project');
});

let home: ReturnType<typeof tempDir>;
let server: ReturnType<typeof fakeServer>;
beforeEach(() => { home = tempDir('vb-client-'); server = fakeServer(); });
afterEach(() => { server.stop(); home.remove(); });
const env = () => ({ HOME: home.path, VIBENCH_CONFIG_DIR: join(home.path, 'config'), VIBENCH_SERVER: server.url });

test('地址依次取选项、环境、唯一凭据和安装配置，退出只清理对应条目', async () => {
  const other = fakeServer();
  try {
    const root = join(home.path, '.vibench');
    mkdirSync(root);
    writeFileSync(join(root, 'config.toml'), 'version = 1\n[server]\nport = ' + new URL(other.url).port + '\n');
    writeFileSync(join(root, 'dispatcher.toml'), 'server_url = "' + server.url + '"\n');
    const fallback = { ...env(), VIBENCH_SERVER: undefined };
    const both = { ...env(), VIBENCH_SERVER: other.url };
    expect((await run(['login', '--server', server.url, '--name', 'one'], both)).code).toBe(0);
    expect((await run(['whoami'], fallback)).stdout).toContain('one');
    expect((await run(['login', '--name', 'two'], both)).code).toBe(0);
    expect((await run(['whoami'], fallback)).stdout).toContain('two');
    expect((await run(['logout'], both)).code).toBe(0);
    expect((await run(['whoami'], fallback)).stdout).toContain('one');
  } finally { other.stop(); }
});

test('issues 的默认、显式状态和全部筛选，指定序号时沿用会话读接口', async () => {
  const repo = join(realpathSync(home.path), 'repo');
  mkdirSync(join(repo, 'lib'), { recursive: true });
  server.set({ issue: { ...worktreeIssue, status: 'done' }, projects: [project('abc', 'Example', repo)] });
  expect((await run(['login', '--server', server.url], env())).code).toBe(0);
  const cli = (...args: string[]) => run([...args, '--project', 'example', '--json'], env());
  const statuses = async (...args: string[]) =>
    JSON.parse((await cli('issues', ...args)).stdout).map((i: { status: string }) => i.status);
  expect(await statuses()).toEqual(['draft']);
  const inside = await run(['issues', '--json'], env(), undefined, join(repo, 'lib'));
  expect(JSON.parse(inside.stdout)).toHaveLength(1);
  const outside = await run(['issues'], env(), undefined, home.path);
  expect(outside.code).toBe(1);
  expect(outside.stderr).toContain('Example (abc)');
  expect(outside.stderr).toContain('shell_environment_policy');
  expect(await statuses('--all')).toEqual(['done', 'draft']);
  expect(await statuses('--status', 'done,cancelled')).toEqual(['done']);
  expect(JSON.parse((await cli('issue', '1')).stdout).id).toBe(worktreeIssue.id);
  expect(JSON.parse((await cli('session', '2', '--issue', '1')).stdout).current).toBe(false);
  expect((await cli('comments', '--issue', '1')).code).toBe(0);
  expect((await cli('comments')).stderr).toContain('--issue');
  expect((await cli('issue')).stderr).toContain('issue N');
  for (const command of ['issue', 'comments', 'plan']) {
    const result = await cli(command);
    expect(result.stderr).toContain('shell_environment_policy');
    expect(result.stderr).toContain('VIBENCH_SESSION_AUTH');
  }
  expect((await cli('comment', '--issue', '1', '--text', 'no')).code).not.toBe(0);
  expect(server.comments).toEqual([]);
});

test('版本、权限、连接失败有对应提示', async () => {
  const cli = (...args: string[]) => run(args, { ...env(), VIBENCH_SERVER: server.url });
  server.set({ apiRefusal: { status: 409, code: 'version_mismatch', message: '版本不一致' } });
  expect((await cli('login')).stderr).toContain('与主机 ~/.vibench/bin/vibench 相同版本');
  server.set({ apiRefusal: null });
  expect((await cli('login')).code).toBe(0);
  server.set({ apiRefusal: { status: 403, code: 'client_not_allowed', message: '权限不足' } });
  expect((await cli('overview')).stderr).toContain('账号页');
  server.stop();
  expect((await cli('projects')).stderr).toContain('连不上');
});

test('带有会话标记时客户端管理命令被拒绝，帮助沿用会话版本', async () => {
  const session = { ...env(), ...sessionEnv(server.url) };
  for (const command of ['login', 'logout', 'whoami']) {
    const r = await run([command], session);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('会话');
  }
  expect((await run(['--help'], session)).stdout).not.toContain('vibench login');
  const outside = (await run(['--help'], env())).stdout;
  expect(outside).toContain('~/.vibench/bin/vibench login');
  expect(outside.slice(0, outside.indexOf('~/.vibench/bin/vibench login'))).toContain('~/.vibench/bin/vibench setup');
  expect(outside).toContain('VIBENCH_SERVER');
  expect(server.requests).toEqual([]);
});

test('测试子进程未选 Server 时只连接废弃端口', async () => {
  const root = join(home.path, '.vibench');
  mkdirSync(root);
  writeFileSync(join(root, 'config.toml'), 'version = 1\n[server]\nport = ' + new URL(server.url).port + '\n');
  const result = await run(['login', '--wait', '0'], { HOME: home.path });
  expect(result.stderr).toContain('http://127.0.0.1:1/');
  expect(server.requests).toHaveLength(0);
});

test('客户端直接拒绝 plan download，plan 和 plan show 仍可读', async () => {
  const path = join(home.path, 'plan.md');
  server.set({ plans: [{ ...planTwo, downloadPath: path }] });
  expect((await run(['login'], env())).code).toBe(0);
  const requests = server.requests.length;
  const target = ['--issue', '1', '--project', 'Example'];
  const download = await run(['plan', 'download', '--force', ...target], env());
  expect(download.code).not.toBe(0);
  expect(download.stderr).toContain('plan show');
  expect(server.requests).toHaveLength(requests);
  expect(existsSync(path)).toBe(false);
  const overview = await run(['plan', ...target], env());
  expect(overview.stdout).toContain('plan show');
  expect(overview.stdout).not.toContain('plan download');
  const shown = await run(['plan', 'show', '--json', ...target], env());
  expect(JSON.parse(shown.stdout)).toMatchObject({ content: planTwo.content, downloadPath: null });
});

const create = ['issue', 'create', '--title', '拆出这件事'];
const textCreate = [...create, '--description', '  原文\n'];
const clientTarget = ['--project', 'Example'];
const png = Buffer.from('89504e470d0a1a0a0000000d494844520000000200000003', 'hex');

test('客户端按已保存选择、图片次序和依赖 ID 建草稿，描述及要求保持原样', async () => {
  const description = '  前 ![[left.png]]\n中 ![[right.png]] 后\n';
  const files = ['left.png', 'right.png'].map(name => join(home.path, name));
  for (const path of files) writeFileSync(path, png);
  writeFileSync(join(home.path, 'body.md'), description);
  expect((await run(['login'], env())).code).toBe(0);
  server.client.permission = 'write';
  server.client.name = '草稿终端';
  const result = await run([...create, '--description-file', 'body.md', '--workspace', 'worktree',
    '--attach', files[0]!, '--attach', files[1]!, '--requirements', '  核对  ', '--depends-on', '1', ...clientTarget], env(), undefined, home.path);
  expect(result.code).toBe(0);
  for (const field of ['Example', '#3', '拆出这件事', '草稿', '草稿终端']) expect(result.stdout).toContain(field);
  expect(server.uploads.map(u => [u.name, u.width, u.height, Buffer.from(u.bytes)])).toEqual([
    ['left.png', 2, 3, png], ['right.png', 2, 3, png],
  ]);
  expect(server.creations).toHaveLength(1);
  expect(server.creations[0]).toMatchObject({ ...server.choices, description, workspace: 'worktree',
    attachments: ['upl_1', 'upl_2'], dependsOn: [worktreeIssue.id], extraRequirements: '  核对  ' });
  expect(server.requests.at(-1)?.path).toBe('/api/projects/prj_host/issues');
});

test('启动的 201 分别显示已启动、排队、已建草稿和启动失败原因', async () => {
  expect((await run(['login'], env())).code).toBe(0);
  server.client.permission = 'start';
  for (const [status, label] of [['running', '已启动'], ['waiting', '排队'], ['draft', '草稿']] as const) {
    server.set({ startStatus: status, startError: status === 'draft' ? { code: 'claude_halted', message: 'Claude 已暂停' } : null });
    const result = await run([...textCreate, '--start', ...clientTarget], env());
    expect(result.code).toBe(0);
    expect(result.stdout.split('\n')[0]).toContain('#3');
    expect(result.stdout.split('\n')[0]).toContain(label);
    if (status === 'draft') expect(result.stdout.split('\n')[1]).toContain('Claude 已暂停');
  }
});

test('缺写入或启动权限时提示账号页，评论带项目头并能按客户端名字读回', async () => {
  expect((await run(['login', '--name', 'My Terminal'], env())).code).toBe(0);
  const comment = ['comment', '--issue', '1', '--text', '  留言\n'];
  for (const args of [[...textCreate, ...clientTarget], [...comment, ...clientTarget]]) {
    const denied = await run(args, env());
    expect(denied.code).toBe(1);
    expect(denied.stderr).toContain('账号页');
  }
  server.client.permission = 'write';
  const denied = await run([...textCreate, '--start', ...clientTarget], env());
  expect(denied.stderr).toContain('启动');
  expect(denied.stderr).toContain('账号页');
  expect(server.creations).toHaveLength(0);
  server.client.name = '改名后的终端';
  server.set({ projects: [project('prj_host', 'Example', realpathSync(home.path))] });
  const added = await run(comment, env(), undefined, home.path);
  expect(added.code).toBe(0);
  for (const field of ['Example', '#1', '改名后的终端']) expect(added.stdout).toContain(field);
  const raw = await run([...comment, ...clientTarget, '--json'], env());
  expect(JSON.parse(raw.stdout)).toEqual({ at: '2026-11-09T03:00:00Z', text: '  留言\n', author: { type: 'client', name: '改名后的终端' } });
  expect(server.comments.at(-1)).toMatchObject({ issue: 1, body: JSON.stringify({ text: '  留言\n' }) });
  expect((await run(['comments', '--issue', '1', ...clientTarget], env())).stdout).toContain('改名后的终端');
});

test('会话建草稿从 run 读状态，版本不匹配时提示换用主机版本', async () => {
  const session = sessionEnv(server.url);
  const result = await run(textCreate, session);
  expect(result.code).toBe(0);
  expect(result.stdout).toBe('prj_host #3 拆出这件事（草稿）\n');
  expect(server.requests.at(-1)?.path).toBe('/api/projects/current/issues');
  server.set({ apiRefusal: { status: 409, code: 'version_mismatch', message: '版本不一致' } });
  const refused = await run(textCreate, session);
  expect(refused.code).toBe(1);
  expect(refused.stderr).toContain('与主机 ~/.vibench/bin/vibench 相同版本');
  expect(server.creations).toHaveLength(1);
});

test('会话使用本会话凭据、版本头和 current，未保存偏好时省略可选设置', async () => {
  const session = { ...env(), ...sessionEnv(server.url) };
  const path = join(home.path, '图.png');
  writeFileSync(path, png);
  server.set({ savedChoices: false });
  const result = await run([...textCreate, '--attach', path, '--depends-on', '1', '--json'], session);
  expect(result.code).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({ issue: { number: 3, run: { status: 'draft' }, projectId: 'prj_host' }, startError: null });
  expect(JSON.parse(result.stdout).issue).not.toHaveProperty('status');
  expect(server.creations[0]).toMatchObject({ workspace: 'main', dependsOn: [worktreeIssue.id], attachments: ['upl_1'] });
  expect(server.creations[0]).not.toHaveProperty('agent');
  expect(server.requests.at(-1)?.path).toBe('/api/projects/current/issues');
  for (const request of server.requests) expect(request).toMatchObject({ session: CREDENTIAL.session, authorization: 'Bearer ' + CREDENTIAL.auth });
});

test('子设备会话的空 404、Reporter 拒绝和会话配额显示各自原因', async () => {
  const session = sessionEnv(server.url);
  for (const [status, code, message] of [[403, 'session_not_allowed', '仅做事会话可建'], [429, 'issue_limit', '已建满 10 个']] as const) {
    server.set({ apiRefusal: { status, code, message } });
    const r = await run(textCreate, session);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain(code);
    expect(r.stderr).toContain(message);
  }
  server.set({ deviceEntry: true, apiRefusal: null });
  const r = await run(textCreate, session);
  expect(r.code).toBe(1);
  expect(r.stderr).toContain('子设备');
  expect(server.creations).toHaveLength(0);
});

test('会话的 --project 和 --start 本地拒绝，所有图片检查通过前没有写请求', async () => {
  const session = sessionEnv(server.url);
  for (const flags of [['--start'], ['--project', 'p'], ['--project=p']]) {
    const result = await run([...textCreate, ...flags], session);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain('本项目');
    expect(result.stderr).toContain('草稿');
  }
  expect(server.requests).toHaveLength(0);
  const path = join(home.path, 'first.png');
  writeFileSync(path, png);
  const r = await run([...textCreate, '--attach', path, '--attach', path + '.missing'], session);
  expect(r.stderr).toContain('first.png.missing');
  expect(server.requests.filter(r => r.method === 'POST')).toHaveLength(0);
});

test('中途上传失败不会创建 Issue', async () => {
  const path = join(home.path, 'first.png');
  writeFileSync(path, png);
  server.set({ failUpload: 2 });
  const r = await run([...textCreate, '--attach', path, '--attach', path], sessionEnv(server.url));
  expect(r.code).toBe(1);
  expect(r.stderr).toContain('上传失败');
  expect(server.uploads).toHaveLength(1);
  expect(server.creations).toHaveLength(0);
});

test('--start 在上传前查身份，缺权限两种输出都不写，授权后 JSON 原样返回', async () => {
  expect((await run(['login'], env())).code).toBe(0);
  const path = join(home.path, '图.png');
  writeFileSync(path, png);
  const args = [...textCreate, ...clientTarget, '--start', '--attach', path];
  server.client.permission = 'write';
  for (const flags of [[], ['--json']]) {
    const before = server.requests.length;
    const result = await run([...args, ...flags], env());
    expect(result.code).toBe(1);
    expect(result.stderr.match(/账号页/g)).toHaveLength(1);
    expect(result.stderr).toContain('启动');
    const requests = server.requests.slice(before);
    expect(requests.filter(r => r.path === '/api/cli/whoami')).toHaveLength(1);
    expect(requests.filter(r => r.method === 'POST')).toEqual([]);
  }
  server.client.permission = 'start';
  const before = server.requests.length;
  const result = await run([...args, '--json'], env());
  expect(result.code).toBe(0);
  expect(Object.keys(JSON.parse(result.stdout)).sort()).toEqual(['issue', 'startError']);
  expect(JSON.parse(result.stdout).issue.run.status).toBe('running');
  expect(JSON.parse(result.stdout).issue).not.toHaveProperty('status');
  const paths = server.requests.slice(before).map(r => r.path);
  expect(paths.filter(p => p === '/api/cli/whoami')).toHaveLength(1);
  expect(paths.indexOf('/api/cli/whoami')).toBeLessThan(paths.indexOf('/api/attachments'));
});

test('Server 已给出账号页修改提示时只打印一次', async () => {
  expect((await run(['login'], env())).code).toBe(0);
  server.client.permission = 'write';
  server.set({ commentRefusal: { status: 403, code: 'client_not_allowed', message: '命令行客户端缺少权限，请在账号页修改' } });
  const result = await run(['comment', '--issue', '1', '--text', '正文', ...clientTarget], env());
  expect(result.code).toBe(1);
  expect(result.stderr.match(/账号页/g)).toHaveLength(1);
  expect(result.stderr).toContain('client_not_allowed');
});

test('暂存附件达到上限时两种身份都提示失败文件和重试方式，终止创建', async () => {
  expect((await run(['login'], env())).code).toBe(0);
  server.client.permission = 'write';
  const path = join(home.path, '图.png');
  writeFileSync(path, png);
  server.set({ failUpload: 1, uploadRefusal: { status: 429, code: 'upload_limit', message: '暂存附件已达上限' } });
  for (const caller of [env(), sessionEnv(server.url)]) {
    const args = [...textCreate, '--attach', path, '--json'];
    if (!('VIBENCH_SESSION' in caller)) args.push(...clientTarget);
    const result = await run(args, caller);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe('');
    for (const hint of ['图.png', '暂存', 'upload_limit', '重试', 'Issue']) expect(result.stderr).toContain(hint);
  }
  expect(server.creations).toHaveLength(0);
});
