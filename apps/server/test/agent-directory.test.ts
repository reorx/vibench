import { expect, it, vi } from '@vibench/test-kit';
import type { AgentEntry } from '@vibench/http';
import type { Hello } from '@vibench/protocol';
import { startTestServer } from './support/harness.ts';
import { loadFixture } from './support/fixtures.ts';
import { sleep, waitFor } from './support/wait.ts';
// These cases exercise the subscription and Codex directory. API probes have their own credential tests.
const baseEntries = ({ body }: { body: { agents: AgentEntry[] } }) =>
  body.agents.filter((entry) => entry.provider !== 'api');

it('device directory coalesces queries, caches, refreshes and marks offline data stale', async () => {
  const server = await startTestServer();
  const dispatcher = await server.connectDispatcher();
  const id = (await server.api.get('/api/devices')).body.devices[0].id;
  dispatcher.on('agent.inspect', (command) => {
    setTimeout(
      () =>
        dispatcher.send({
          kind: 'result',
          id: command.id,
          name: command.name,
          ok: true,
          payload: {
            agent: command.payload.agent,
            installed: true,
            authenticated: true,
            models: [{ id: 'fixed', displayName: 'Fixed', isDefault: true, efforts: ['high'], defaultEffort: 'high' }],
          },
        }),
      15,
    );
    return undefined;
  });
  const [a, b] = await Promise.all([
    server.api.get(`/api/devices/${id}/agents`),
    server.api.get(`/api/devices/${id}/agents`),
  ]);
  expect(a.status).toBe(200);
  expect(b.body).toEqual(a.body);
  expect(baseEntries(a)).toHaveLength(4);
  expect(dispatcher.commandsNamed('agent.inspect')).toHaveLength(4);
  await server.api.get(`/api/devices/${id}/agents`);
  expect(dispatcher.commandsNamed('agent.inspect')).toHaveLength(4);
  await server.api.get(`/api/devices/${id}/agents?refresh=1`);
  expect(dispatcher.commandsNamed('agent.inspect')).toHaveLength(8);
  await dispatcher.close();
  const offline = await server.api.get(`/api/devices/${id}/agents`);
  expect(baseEntries(offline).every((a: any) => a.stale && a.inspection.models[0].id === 'fixed')).toBe(true);
  expect((await server.anonymous().get(`/api/devices/${id}/agents`)).status).toBe(401);
  expect((await server.api.get('/api/devices/missing/agents')).status).toBe(404);
});


it('after a reconnect a start goes by the older "yes", the check behind it finds nobody logged in, the next start is refused', async () => {
 const {createProject} = await import('./support/harness.ts');
 const {startedBy} = await import('./support/engine.ts');
 const server = await startTestServer(); const old = await server.connectDispatcher();
 const project = await createProject(server);
 // Twice: the first list of a claude login is not one to go by later.
 for (let i = 0; i < 2; i++) await server.api.get('/api/devices/'+project.deviceId+'/agents?refresh=1');
 await old.close();
 const next = await server.connectDispatcher({prepare: dispatcher => dispatcher.on('agent.inspect', command => ({kind:'result',name:command.name,ok:true,payload:{agent:command.payload.agent,installed:true,authenticated:false,models:[]}}))});
 const start = (id: string) => server.api.post('/api/projects/'+id+'/issues', {title:'Reconnect',description:'Do work',workspace:'main',start:true});
 expect((await startedBy(server, start(project.id))).body.startError).toBeNull();
 const claude = async () => (await server.api.get('/api/devices/'+project.deviceId+'/agents?agent=claude')).body.agents[0];
 await waitFor(async () => (await claude()).inspection.authenticated === false, 'the check behind it');
 const response = await start((await createProject(server, '/Users/me/Code/other')).id);
 expect(response.body.startError?.code).toBe('agent_not_authenticated');
 expect(response.body.issue.run).toMatchObject({status:'draft',sessions:[]});
 expect(next.commandsNamed('session.start')).toHaveLength(1);
});


it('an old in-flight inspection cannot overwrite the reconnected directory or serve its callers stale success', async () => {
  const server = await startTestServer();
  const old = await server.connectDispatcher();
  const id = (await server.api.get('/api/devices')).body.devices[0].id;
  const release = Promise.withResolvers<void>();
  const captured = Promise.withResolvers<void>();
  let count = 0;
  const original = server.runtime.gateway.sendCommand.bind(server.runtime.gateway);
  const spy = vi.spyOn(server.runtime.gateway, 'sendCommand').mockImplementation(async (...args) => {
    const result = await original(...args);
    if (args[1] === 'agent.inspect' && ++count <= 4) {
      if (count === 4) captured.resolve();
      await release.promise;
    }
    return result;
  });
  try {
    const pending = server.api.get('/api/devices/' + id + '/agents');
    await captured.promise;
    await old.close();
    const next = await server.connectDispatcher({
      prepare: (dispatcher) =>
        dispatcher.on('agent.inspect', (command) => ({
          kind: 'result',
          name: command.name,
          ok: true,
          payload: { agent: command.payload.agent, installed: true, authenticated: false, models: [] },
        })),
    });
    const fresh = server.api.get('/api/devices/' + id + '/agents');
    await next.waitForCommand('agent.inspect');
    const current = await fresh;
    expect(baseEntries(current).every((entry: any) => entry.inspection?.authenticated === false)).toBe(true);
    release.resolve();
    const late = await pending;
    expect(baseEntries(late).every((entry: any) => entry.stale || entry.inspection?.authenticated === false)).toBe(
      true,
    );
    const cached = await server.api.get('/api/devices/' + id + '/agents');
    expect(cached.body).toEqual(current.body);
    expect(next.commandsNamed('agent.inspect')).toHaveLength(4);
  } finally {
    release.resolve();
    spy.mockRestore();
  }
});

it('without reconnect the same directory remains cached for 60 seconds and expires afterward', async () => {
  const server = await startTestServer();
  server.clock.freeze();
  const dispatcher = await server.connectDispatcher();
  const id = (await server.api.get('/api/devices')).body.devices[0].id;
  // Twice: the first list of a claude login is asked for again sooner (agent-known-answer.test.ts).
  await server.api.get('/api/devices/' + id + '/agents');
  const first = await server.api.get('/api/devices/' + id + '/agents?refresh=1');
  server.clock.advance(60_000);
  await dispatcher.heartbeat();
  expect((await server.api.get('/api/devices/' + id + '/agents')).body).toEqual(first.body);
  expect(dispatcher.commandsNamed('agent.inspect')).toHaveLength(8);
  server.clock.advance(1);
  await dispatcher.heartbeat();
  await server.api.get('/api/devices/' + id + '/agents');
  // Nobody waits for them (agent-known-answer.test.ts).
  await waitFor(() => dispatcher.commandsNamed('agent.inspect').length === 12, 'the checks');
});

const inspected=(agent:string)=>({kind:'result',name:'agent.inspect',ok:true,payload:{agent,installed:true,authenticated:true,models:[{id:agent==='claude'?'claude-opus-5-5':'gpt-6.1-sol',displayName:'Test model',isDefault:true,efforts:['high'],defaultEffort:'high'}]}});

it('the guard snapshot a dispatcher sends again after welcome keeps the Claude directory and the probe in flight', async () => {
  const { claudeGuard } = loadFixture<Hello>('hello');
  const server = await startTestServer();
  const dispatcher = await server.connectDispatcher({
    prepare: (next) =>
      next.on('agent.inspect', (command) => {
        if (command.payload.agent === 'claude') next.send({ kind: 'claude.guard', guard: claudeGuard });
        return inspected(command.payload.agent);
      }),
  });
  const id = (await server.api.get('/api/devices')).body.devices[0].id;
  const first = await server.api.get(`/api/devices/${id}/agents`);
  expect(baseEntries(first).map((entry: any) => [entry.agent, entry.stale, entry.error])).toEqual([
    ['claude', false, undefined],
    ['codex', false, undefined],
    ['agy', false, undefined],
    ['pi', false, undefined],
  ]);
  dispatcher.send({ kind: 'claude.guard', guard: claudeGuard });
  await sleep(50);
  expect((await server.api.get(`/api/devices/${id}/agents`)).body).toEqual(first.body);
  expect(dispatcher.commandsNamed('agent.inspect')).toHaveLength(4);
});

it('a new guard snapshot voids the Claude directory and the probe in flight, never Codex', async () => {
  const { claudeGuard } = loadFixture<Hello>('hello');
  const later = (seconds: number) => ({
    ...claudeGuard,
    changedAt: new Date(Date.parse(claudeGuard.changedAt) + seconds * 1000).toISOString(),
  });
  const server = await startTestServer();
  const dispatcher = await server.connectDispatcher();
  const id = (await server.api.get('/api/devices')).body.devices[0].id;
  await server.api.get(`/api/devices/${id}/agents`);
  // Still clear, but a change came and went while the dispatcher could not tell the server.
  dispatcher.send({ kind: 'claude.guard', guard: later(1) });
  await sleep(50);
  await server.api.get(`/api/devices/${id}/agents`);
  await waitFor(() => dispatcher.commandsNamed('agent.inspect').length === 5, 'the check of Claude');
  await dispatcher.heartbeat();
  expect(dispatcher.commandsNamed('agent.inspect').map((command) => command.payload.agent)).toEqual([
    'claude',
    'codex',
    'agy',
    'pi',
    'claude',
  ]);
  dispatcher.on('agent.inspect', (command) => {
    if (command.payload.agent === 'claude') dispatcher.send({ kind: 'claude.guard', guard: later(2) });
    return inspected(command.payload.agent);
  });
  const refreshed = await server.api.get(`/api/devices/${id}/agents?refresh=1`);
  expect(refreshed.body.agents.find((entry: any) => entry.agent === 'claude')).toMatchObject({
    stale: true,
    error: { code: 'agent_directory_changed' },
  });
  expect(refreshed.body.agents.find((entry: any) => entry.agent === 'codex')).toMatchObject({ stale: false });
  expect(refreshed.body.agents.find((entry: any) => entry.agent === 'codex')).not.toHaveProperty('error');
});

// ri-tcc-back: an offline device's entries said only stale, which the Web read as "offline or old". The
// error says which: dispatcher_offline, as a start on that device answers.
it('the entries of an offline device carry dispatcher_offline, the last directory kept', async () => {
  const server = await startTestServer();
  const dispatcher = await server.connectDispatcher();
  const id = (await server.api.get('/api/devices')).body.devices[0].id;
  dispatcher.on('agent.inspect', (command) => ({
    kind: 'result',
    id: command.id,
    name: command.name,
    ok: true,
    payload: { agent: command.payload.agent, installed: true, authenticated: true, models: [] },
  }));
  const online = await server.api.get(`/api/devices/${id}/agents`);
  expect(baseEntries(online).map((entry: any) => entry.error)).toEqual([undefined, undefined, undefined, undefined]);
  await dispatcher.close();
  const offline = await server.api.get(`/api/devices/${id}/agents`);
  expect(baseEntries(offline).map((entry: any) => [entry.stale, entry.error, entry.inspection.installed])).toEqual([
    [true, { code: 'dispatcher_offline', message: 'Dispatcher 不在线' }, true],
    [true, { code: 'dispatcher_offline', message: 'Dispatcher 不在线' }, true],
    [true, { code: 'dispatcher_offline', message: 'Dispatcher 不在线' }, true],
    [true, { code: 'dispatcher_offline', message: 'Dispatcher 不在线' }, true],
  ]);
});

// ri-tcc-back: on 2026-11-14 server.log had nothing of a failing check or a refused start.
it('the server log has what went wrong on the device: a failed check, internal_error with its stack, a refused start', async () => {
 const lines:{message:string;fields?:Record<string,unknown>}[]=[];
 const logger={info(){},warn(message:string,fields?:Record<string,unknown>){lines.push({message,fields});},error(message:string,fields?:Record<string,unknown>){lines.push({message,fields});}};
 const server=await startTestServer({},undefined,{logger});const dispatcher=await server.connectDispatcher();
 const id=(await server.api.get('/api/devices')).body.devices[0].id;
 dispatcher.on('agent.inspect',command=>({kind:'result',id:command.id,name:command.name,ok:false,error:command.payload.agent==='claude'
  ?{code:'internal_error',message:'Query closed before response received',detail:'Error: Query closed\n    at x'}
  :{code:'privacy_pending',message:'macOS is waiting for permission to access iCloud Drive',detail:'iCloud Drive, waiting for permission: /c'}}));
 await server.api.get(`/api/devices/${id}/agents`);
 expect(lines).toEqual(expect.arrayContaining([
  {message:'dispatcher reported an unclassified error',fields:expect.objectContaining({deviceId:id,command:'agent.inspect',message:'Query closed before response received',detail:'Error: Query closed\n    at x'})},
  {message:'agent check failed',fields:expect.objectContaining({deviceId:id,agent:'claude',code:'internal_error'})},
  {message:'agent check failed',fields:expect.objectContaining({deviceId:id,agent:'codex',code:'privacy_pending',detail:'iCloud Drive, waiting for permission: /c'})},
 ]));
});
