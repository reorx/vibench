import { startedBy } from './support/engine.ts';
import { describe, expect, it } from '@vibench/test-kit';
import { createProject, startTestServer } from './support/harness.ts';
import { agents } from '../src/agents/registry.ts';
import { executeBody, mergeBody, rebaseBody } from '../src/http/schemas.ts';

describe('agy 可选', () => {
  const bodies = {
    executeBody: [executeBody, {}],
    mergeBody: [mergeBody, { model: 'm' }],
    rebaseBody: [rebaseBody, { model: 'm' }],
  } as const;

  it.each(Object.keys(bodies) as (keyof typeof bodies)[])('%s 收 codex，也收 agy，拒绝 Provider', (name) => {
    const [schema, rest] = bodies[name];
    const problems = (agent: string) =>
      schema.safeParse({ ...rest, agent }).error?.issues.map((issue) => issue.path.join('.')) ?? [];
    expect(problems('codex')).not.toContain('agent');
    expect(problems('agy')).toEqual([]);
    expect(schema.safeParse({ ...rest, agent: 'agy', provider: 'subscription' }).success).toBe(false);
  });

  it.each([true, false])('agy 不可用时给出登录办法，其他目录可用（已安装 %s）', async (installed) => {
    const server = await startTestServer();
    const dispatcher = await server.connectDispatcher();
    const project = await createProject(server);
    dispatcher.on('agent.inspect', ({ name, payload: { agent } }) => ({
      name,
      kind: 'result',
      ok: true,
      payload: { agent, installed: agent !== 'agy' || installed, authenticated: agent !== 'agy', models: [] },
    }));
    const directory = await server.api.get('/api/devices/' + project.deviceId + '/agents?refresh=1');
    for (const agent of ['claude', 'codex'])
      expect(
        directory.body.agents.find((entry: { agent: string }) => entry.agent === agent).inspection.authenticated,
      ).toBe(true);
    const result = await startedBy(
      server,
      server.api.post('/api/projects/' + project.id + '/issues', {
        title: '检查登录',
        description: '检查',
        workspace: 'main',
        start: true,
        initialKind: 'default',
        agent: 'agy',
        model: 'gemini-4-neon',
        effort: 'low',
      }),
    );
    expect(result.body.startError).toMatchObject({
      code: installed ? 'agent_not_authenticated' : 'agent_not_found',
      message: expect.stringContaining('agy login'),
    });
  });

  it('适配器登记表里有 agy', () => {
    expect(agents.list().map((adapter) => adapter.agent)).toEqual(['claude', 'codex', 'agy', 'pi']);
  });
});
