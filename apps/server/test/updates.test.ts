import { expect, it } from '@vibench/test-kit';
import { agentEnvOf, ApiClient, startSession, startTestServer, type TestServer } from './support/harness.ts';

const ACTIONS = [
  ['check', undefined],
  ['download', { version: '1.4.0' }],
  ['restart', { version: '1.4.0' }],
  ['cancel', undefined],
] as const;

/** A command line client with the most it can be given. */
async function client(server: TestServer): Promise<ApiClient> {
  const authorizations = '/api/cli/authorizations';
  const { deviceCode, userCode } = (await server.anonymous().post(authorizations, { name: '终端' })).body;
  expect((await server.api.post(`${authorizations}/${userCode}/approve`, { permission: 'start' })).status).toBe(200);
  const { token } = (await server.anonymous().post(`${authorizations}/token`, { deviceCode })).body;
  return new ApiClient(server.url, { Authorization: `Bearer ${token}` });
}

it('只有网页登录能读和更新：没登录、命令行客户端、会话令牌都被拒绝', async () => {
  const server = await startTestServer();
  const { sessionId } = await startSession(server);
  const session = new ApiClient(server.url, {
    'X-Vibench-Session': sessionId,
    Authorization: `Bearer ${agentEnvOf(server, sessionId).VIBENCH_SESSION_AUTH}`,
  });
  const callers = [
    [server.anonymous(), 401, 'unauthorized'],
    [await client(server), 403, 'client_not_allowed'],
    [session, 403, 'session_not_allowed'],
  ] as const;
  for (const [api, status, code] of callers) {
    expect(await api.get('/api/update')).toMatchObject({ status, body: { error: { code } } });
    for (const [action, body] of ACTIONS)
      expect(await api.post(`/api/update/${action}`, body)).toMatchObject({ status, body: { error: { code } } });
  }
});

it('只收一个三段的版本号：网址、路径、预发布版本和多出的字段都是 400', async () => {
  const server = await startTestServer();
  const refused = [
    {},
    { version: 1 },
    { version: '1.4' },
    { version: '01.4.0' },
    { version: '1.4.0-local.1' },
    { version: '../1.4.0' },
    { version: 'https://example.org/1.4.0' },
    { version: '1.4.0', from: '/tmp/package' },
  ];
  for (const action of ['download', 'restart'])
    for (const body of refused)
      expect(await server.api.post(`/api/update/${action}`, body)).toMatchObject({
        status: 400,
        body: { error: { code: 'invalid_request' } },
      });
});

it('开发环境说明不是安装版，什么都不能开始', async () => {
  const server = await startTestServer();
  const { body } = await server.api.get('/api/update');
  expect(body).toEqual({
    current: null,
    latest: null,
    waiting: null,
    checkedAt: null,
    error: null,
    daily: false,
    blocked: { code: 'not_installed', message: expect.any(String), command: null },
    ready: null,
    impact: { working: 0, waiting: 0, resumes: false },
    run: null,
  });
  for (const [action, input] of ACTIONS.filter(([name]) => name !== 'cancel'))
    expect(await server.api.post(`/api/update/${action}`, input)).toMatchObject({
      status: 409,
      body: { error: { code: 'update_blocked' } },
    });
  expect(await server.api.post('/api/update/cancel')).toMatchObject({ status: 200, body: { run: null } });
});
