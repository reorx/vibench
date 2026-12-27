import { startedBy } from './support/engine.ts';
import { expect, it, vi } from '@vibench/test-kit';
import { AgentDirectory } from '../src/domain/agent-directory.ts';
import { AppError } from '../src/errors.ts';
import { eq } from 'drizzle-orm';
import { issueRuns, sessions } from '../src/db/schema.ts';
import { issueService, startPayloadOf } from './support/engine.ts';
import type { FakeDispatcher } from './support/fake-dispatcher.ts';
import { createIssue, createProject, getIssue, startTestServer, waitFor } from './support/harness.ts';
import { Limits } from './support/issue-bench.ts';
import { stopsSessions, turnEnds } from './support/queue.ts';
import { emitPlan, executeText, planVersionPath } from './support/plans.ts';

/** What the request answers once the device has not said started in time. */
async function notStarted<T>(limits: Limits, dispatcher: FakeDispatcher, request: Promise<T>): Promise<T> {
  const before = dispatcher.commandsNamed('session.start').length;
  await waitFor(() => dispatcher.commandsNamed('session.start').length > before && limits.waiting > 0, 'the answer to wait for the device');
  limits.expire();
  return request;
}

const selections = [
  { agent: 'claude', model: 'claude-opus-5-5', effort: 'high' },
  { agent: 'codex', model: 'gpt-6.1-sol', effort: 'low' },
] as const;

for (const resumed of [false, true]) {
  it(`rechecks the planning session after preflight when recovery is ${resumed ? 'complete' : 'starting'}`, async () => {
    const limits = new Limits();
    const { server, dispatcher, project } = await setup({ issueSessions: { timers: limits } });
    const issue = await startedBy(server, createIssue(server, project.id, { ...selections[0], planMode: true, start: true }));
    const sessionId = issue.run.session.id;
    emitPlan(dispatcher, sessionId);
    await dispatcher.waitForAck(sessionId, 2);
    // The user stops it (a process that exits by itself comes back on the device engine).
    stopsSessions(dispatcher);
    await turnEnds(dispatcher, sessionId);
    await issueService(server).stopSession(sessionId);
    const path = await planVersionPath(server, issue.id);

    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const list = AgentDirectory.prototype.list;
    const inspection = vi.spyOn(AgentDirectory.prototype, 'list').mockImplementationOnce(async function (this: AgentDirectory, ...args) {
      const result = await list.apply(this, args);
      entered.resolve();
      await release.promise;
      return result;
    });
    try {
      const executing = server.api.post(`${path}/execute`);
      await entered.promise;
      // With words: without them the device engine refuses (resume-without-text).
      const recovery = await notStarted(limits, dispatcher, server.api.post(`/api/sessions/${sessionId}/resume`, { text: '继续' }));
      expect(recovery.status).toBe(200);
      expect(recovery.body.startError).toBeNull();
      if (resumed) {
        const started = dispatcher.emit('event.session.started', { sessionId });
        await dispatcher.waitForAck(sessionId, started.seq);
      } else await expect.poll(async () => (await getIssue(server, issue.id)).run.session.status).toBe('starting');
      dispatcher.on('session.stop', command => {
        dispatcher.emit('event.session.ended.stopped', { sessionId });
        return { kind: 'result', id: command.id, name: command.name, ok: true, payload: {} };
      });
      release.resolve();
      const result = await (resumed ? notStarted(limits, dispatcher, executing) : executing);
      if (resumed) {
        expect(result.status).toBe(200);
        // The first stop is the user's, that let the process go.
        expect(dispatcher.commandsNamed('session.stop').map(command => command.payload.sessionId)).toEqual([sessionId, sessionId]);
        expect(dispatcher.commands.filter(command => command.name === 'session.start' || command.name === 'session.stop').map(command => command.name)).toEqual([
          'session.start', 'session.stop', 'session.start', 'session.stop', 'session.start',
        ]);
      } else {
        expect(result.status).toBe(409);
        expect(result.body.error.code).toBe('session_starting');
        expect((await server.api.get(path)).body.version.state).toBe('pending');
        expect(dispatcher.commandsNamed('session.start')).toHaveLength(2);
        // The user's, that let the process go.
        expect(dispatcher.commandsNamed('session.stop')).toHaveLength(1);
      }
    } finally {
      release.resolve();
      inspection.mockRestore();
    }
  });
}

it('resume asks the device about the Agent first, as a start does: a refusal there starts nothing', async () => {
  const { server, dispatcher, project } = await setup();
  const issue = await startedBy(server, createIssue(server, project.id, { ...selections[0], start: true }));
  const sessionId = issue.run.session.id;
  stopsSessions(dispatcher);
  await turnEnds(dispatcher, sessionId);
  await issueService(server).stopSession(sessionId);
  const before = dispatcher.commands.length;
  const inspection = vi.spyOn(AgentDirectory.prototype, 'list').mockImplementationOnce(async () => {
    throw new AppError(409, 'agent_check_unanswered', 'no answer');
  });
  try {
    const resumed = await server.api.post(`/api/sessions/${sessionId}/resume`, { text: '继续' });
    expect([resumed.status, resumed.body.error?.code]).toEqual([409, 'agent_check_unanswered']);
    expect(inspection).toHaveBeenCalledTimes(1);
    expect(dispatcher.commands.slice(before).map((command) => command.name)).not.toContainEqual(
      expect.stringMatching(/^sessions?\.(start|send|open)$/),
    );
    expect((await server.api.get(`/api/sessions/${sessionId}`)).body.session.status).toBe('ended');
  } finally {
    inspection.mockRestore();
  }
});

async function setup(options: Parameters<typeof startTestServer>[2] = {}) {
  const server = await startTestServer({}, undefined, options);
  const dispatcher = await server.connectDispatcher();
  dispatcher.on('agent.inspect', command => ({kind:'result', id:command.id, name:command.name, ok:true, payload:{
    agent:command.payload.agent, installed:true, authenticated:true, models:selections.filter(s=>s.agent===command.payload.agent).map(s=>({id:s.model,displayName:s.model,isDefault:true,efforts:['low','high'],defaultEffort:'low'})),
  }}));
  const project = await createProject(server);
  return {server, dispatcher, project};
}

for (const selection of selections) {
  it(`${selection.agent}: saves/edits defaults and starts exactly the selected configuration`, async () => {
    const {server, dispatcher, project} = await setup();
    const issue = await createIssue(server, project.id, {...selection, description:'  原文\n'});
    expect(issue.run).toMatchObject(selection);
    const edited = await server.api.patchCurrentIssue(`/api/issues/${issue.id}`, {effort:'high'});
    expect(edited.body.issue.run.effort).toBe('high');
    const started = await startedBy(server, server.api.post(`/api/issues/${issue.id}/start`));
    expect(started.body.startError).toBeNull();
    expect(started.body.issue.run.session).toMatchObject({...selection,effort:'high'});
    expect(dispatcher.commandsNamed('session.start')).toHaveLength(1);
    expect(startPayloadOf(dispatcher)).toEqual(expect.objectContaining({...selection,effort:'high',prompt:'  原文\n'}));
  });
  it(`${selection.agent}: resolves default effort once, retry and resume never read changed issue defaults`, async () => {
    const limits = new Limits();
    const {server, dispatcher, project} = await setup({issueSessions:{timers:limits}});
    const issue = await notStarted(limits, dispatcher, createIssue(server, project.id, {...selection,effort:null,start:true}));
    expect(issue.run.session).toMatchObject({...selection,effort:'low'});
    const id = issue.run.session.id;
    server.runtime.db.update(issueRuns).set({agent:selection.agent==='claude'?'codex':'claude',model:'changed',effort:'changed'}).where(eq(issueRuns.issueId,issue.id)).run();
    const failed = dispatcher.emit('event.session.ended.failed',{sessionId:id});
    await dispatcher.waitForAck(id,failed.seq);
    await startedBy(server, server.api.post(`/api/issues/${issue.id}/start`));
    expect(dispatcher.commandsNamed('session.start').at(-1)?.payload).toMatchObject({...selection,effort:'low'});
    const ended = dispatcher.emit('event.session.ended.stopped',{sessionId:id});
    await dispatcher.waitForAck(id,ended.seq);
    await startedBy(server, server.api.post(`/api/sessions/${id}/resume`,{}));
    expect(dispatcher.commandsNamed('session.start').at(-1)?.payload).toMatchObject({...selection,effort:'low',resume:{agent:selection.agent}});
  });
}

for (const from of selections) for (const to of selections) {
  it(`${from.agent} → ${to.agent}: executes exact version with override, retry retains association`, async () => {
    const {server, dispatcher, project} = await setup();
    const issue = await startedBy(server, createIssue(server, project.id, {...from,planMode:true,start:true}), dispatcher, { agentSessionId: 'root', cwd: project.path });
    const id = issue.run.session.id;
    const plan = '  # 指定版本\n\n实现原文  \n';
    if(from.agent==='claude') {
      emitPlan(dispatcher,id,{input:{plan,planFilePath:'/tmp/plan.md'}});
      await dispatcher.waitForAck(id,2);
    } else {
      for(const [method,params] of [
        ['turn/started',{turn:{id:'t'}}],
        ['item/completed',{turnId:'t',item:{id:'p',type:'plan',text:plan}}],
        ['turn/completed',{turn:{id:'t',status:'completed'}}],
      ] as const) {
        const event=dispatcher.emitMessage(id,{method,params:{threadId:'root',...params}});
        await dispatcher.waitForAck(id,event.seq);
      }
    }
    const path = await planVersionPath(server,issue.id);
    const unavailable = await server.api.post(`${path}/execute`,{...to,model:'missing'});
    expect(unavailable.status).toBe(422);
    expect(dispatcher.commandsNamed('session.stop')).toHaveLength(0);
    expect((await server.api.get(path)).body.version.state).toBe('pending');
    dispatcher.replyWith('session.start','result.session.start.error');
    const result = await server.api.post(`${path}/execute`,{...to,effort:'high'});
    expect(result.status).toBe(200);
    const execution = result.body.issue.run.session;
    expect(execution).toMatchObject({...to,effort:'high',previousSessionId:id,planMode:false});
    expect(result.body.version.executionSessionId).toBe(execution.id);
    expect(result.body.issue.run).toMatchObject(from);
    const payload=startPayloadOf(dispatcher);
    expect(payload.prompt).toBe(executeText(plan, null));
    dispatcher.replyWith('session.start','result.session.start.ok');
    await startedBy(server, server.api.post(`/api/issues/${issue.id}/start`));
    expect(startPayloadOf(dispatcher)).toMatchObject({...to,effort:'high',prompt:payload.prompt,sessionId:execution.id});
  });
}

it('invalid configurations preserve drafts and never start a driver', async () => {
  const {server, dispatcher, project} = await setup();
  for(const [changes,code] of [[{model:'absent'},'model_unavailable'],[{effort:'absent'},'effort_unsupported']] as const) {
    const issue=await createIssue(server,project.id,{...selections[0],...changes});
    const result=await server.api.post(`/api/issues/${issue.id}/start`);
    expect(result.body.startError.code).toBe(code);
    expect((await getIssue(server,issue.id)).run.status).toBe('draft');
  }
  expect(dispatcher.commandsNamed('session.start')).toHaveLength(0);
});


it('rejects agent_not_found, agent_not_authenticated and unsupported_agent_version before opening, retaining input',async()=>{
 const {server,dispatcher,project}=await setup();
 for(const [inspection,code] of [
  [{installed:false,authenticated:false},'agent_not_found'],
  [{installed:true,authenticated:false},'agent_not_authenticated'],
  [{installed:true,authenticated:true,error:{code:'unsupported_agent_version',message:'Unsupported CLI',detail:'version 999'}},'unsupported_agent_version'],
 ] as const) {
  dispatcher.on('agent.inspect',c=>({kind:'result',id:c.id,name:c.name,ok:true,payload:{agent:c.payload.agent,models:[],...inspection}}));
  // Past what the last check is kept for.
  server.clock.advance(61_000);await dispatcher.heartbeat();
  const issue=await createIssue(server,project.id,{...selections[1],start:true,description:'  原文\n'});
  expect(issue,code).toMatchObject({ description:'  原文\n', run: { status:'draft', session:null, ...selections[1] } });
  const result=await server.api.post(`/api/issues/${issue.id}/start`);
  expect(result.body.startError.code).toBe(code);
 }
 expect(dispatcher.commandsNamed('session.start')).toHaveLength(0);
});

it('changing agent requires a new model; provider flags are refused',async()=>{
 const {server,project}=await setup();const issue=await createIssue(server,project.id,selections[0]);
 expect((await server.api.patchCurrentIssue(`/api/issues/${issue.id}`,{agent:'codex'})).status).toBe(400);
 expect((await server.api.patchCurrentIssue(`/api/issues/${issue.id}`,{agent:'codex',model:'gpt-6.1-sol'})).body.issue.run).toMatchObject({agent:'codex',model:'gpt-6.1-sol',effort:null});
 expect((await server.api.patchCurrentIssue(`/api/issues/${issue.id}`,{providerOptions:{path:'/tmp'}})).status).toBe(400);
});

it('same agent can select another model and its default effort without changing issue defaults',async()=>{
 const {server,dispatcher,project}=await setup();
 dispatcher.on('agent.inspect',c=>({kind:'result',id:c.id,name:c.name,ok:true,payload:{agent:c.payload.agent,installed:true,authenticated:true,models:[
  {id:'claude-opus-5-5',displayName:'Opus',isDefault:true,efforts:['high'],defaultEffort:'high'},
  {id:'claude-sonnet-5-5',displayName:'Sonnet',isDefault:false,efforts:['low'],defaultEffort:'low'},
 ]}}));
 const issue=await startedBy(server, createIssue(server,project.id,{...selections[0],planMode:true,start:true}));
 emitPlan(dispatcher,issue.run.session.id);await dispatcher.waitForAck(issue.run.session.id,2);
 const path=await planVersionPath(server,issue.id);
 const result=await startedBy(server, server.api.post(`${path}/execute`,{model:'claude-sonnet-5-5'}));
 expect(result.body.issue.run).toMatchObject(selections[0]);
 expect(result.body.issue.run.session).toMatchObject({agent:'claude',model:'claude-sonnet-5-5',effort:'low'});
});

// A check of the device's agents that got no answer is not a "no" (KI-119): the last result decides.
const unanswered = ['command_timeout', 'agent_timeout', 'internal_error'];

it.each(unanswered)('the check ends in %s: the last result decides, and only the selected agent is checked', async (code) => {
  const {server,dispatcher,project}=await setup();
  await server.api.get(`/api/devices/${project.deviceId}/agents`);
  server.clock.advance(61_000);await dispatcher.heartbeat();
  const checked = dispatcher.commandsNamed('agent.inspect').length;
  dispatcher.on('agent.inspect',c=>({kind:'result',name:c.name,ok:false,error:{code,message:'Probe expired'}}));
  const issue=await createIssue(server,project.id,{...selections[0]});
  const started=await startedBy(server, server.api.post(`/api/issues/${issue.id}/start`));
  expect(started.body.startError).toBeNull();
  expect(started.body.issue.run.session).toMatchObject(selections[0]);
  expect(dispatcher.commandsNamed('session.start').map(c=>c.payload)).toEqual([expect.objectContaining(selections[0])]);
  expect(dispatcher.commandsNamed('agent.inspect').slice(checked).map(c=>c.payload)).toEqual([{agent:'claude'}]);
});

// KI-122: nothing went out, so a code that reads as a delivery whose outcome is unknown gets one of the server's own.
const refusedAs = (code: string) =>
  ['command_timeout', 'dispatcher_disconnected'].includes(code)
    ? {
        code: 'agent_check_unanswered',
        message: '检查设备上的 Agent 时没有得到答复，什么都没有发出去',
        detail: 'Probe expired',
      }
    : { code, message: 'Probe expired' };

it('the check ends without an answer and the device was never checked: refused as before', async () => {
  const { server, dispatcher, project } = await setup();
  for (const code of [...unanswered, 'dispatcher_disconnected']) {
    dispatcher.on('agent.inspect', (c) => ({
      kind: 'result',
      name: c.name,
      ok: false,
      error: { code, message: 'Probe expired' },
    }));
    const issue = await createIssue(server, project.id, { ...selections[0], start: true });
    expect(issue.run.session, code).toBeNull();
    const result = await server.api.post(`/api/issues/${issue.id}/start`);
    expect(result.body.startError, code).toEqual(refusedAs(code));
  }
  expect(dispatcher.commandsNamed('session.start')).toHaveLength(0);
});

// ri-tcc-back: macOS is waiting for someone to allow access; the last answer would only start a session
// that hangs on the same prompt. The device's error goes back as it is, the paths in detail.
it("the check ends in privacy_pending: no falling back on the last answer, the device's error is the startError", async () => {
  const { server, dispatcher, project } = await setup();
  await server.api.get(`/api/devices/${project.deviceId}/agents`);
  server.clock.advance(61_000);await dispatcher.heartbeat();
  const privacy={code:'privacy_pending',message:'macOS is waiting for permission to access iCloud Drive',detail:'iCloud Drive, waiting for permission: /Users/me/.claude/settings.json -> /Users/me/Library/Mobile Documents/com~apple~CloudDocs/share/settings.json'};
  dispatcher.on('agent.inspect',c=>({kind:'result',name:c.name,ok:false,error:privacy}));
  await server.api.get(`/api/devices/${project.deviceId}/agents?refresh=1`);
  const issue=await createIssue(server,project.id,{...selections[0]});
  const started=await server.api.post(`/api/issues/${issue.id}/start`);
  expect(started.body.startError).toEqual(privacy);
  expect(dispatcher.commandsNamed('session.start')).toHaveLength(0);
});

// ri-tcc-back: an older dispatcher puts its JS stack in internal_error's detail, which the Web shows as the
// raw error text. The server passes the message on and keeps the stack to its log.
it('the check ends in internal_error with a stack: neither the startError nor the directory has the stack', async () => {
  const { server, dispatcher, project } = await setup();
  const stack =
    'Error: Query closed before response received\n    at performCleanup (/$bunfs/root/vibench-dispatcher:33505:22)';
  dispatcher.on('agent.inspect', (c) => ({
    kind: 'result',
    name: c.name,
    ok: false,
    error: { code: 'internal_error', message: 'Query closed before response received', detail: stack },
  }));
  const issue = await createIssue(server, project.id, { ...selections[0] });
  const result = await server.api.post(`/api/issues/${issue.id}/start`);
  expect(result.body.startError).toEqual({ code: 'internal_error', message: 'Query closed before response received' });
  const directory = await server.api.get(`/api/devices/${project.deviceId}/agents?refresh=1`);
  expect(
    directory.body.agents.filter((entry: any) => entry.provider !== 'api').map((entry: any) => entry.error),
  ).toEqual([
    { code: 'internal_error', message: 'Query closed before response received' },
    { code: 'internal_error', message: 'Query closed before response received' },
    { code: 'internal_error', message: 'Query closed before response received' },
    { code: 'internal_error', message: 'Query closed before response received' },
  ]);
});

it('a start the device refuses is in the server log, its error the startError as it is', async () => {
  const lines:{message:string;fields?:Record<string,unknown>}[]=[];
  const {server,dispatcher,project}=await setup({logger:{info(){},warn(message,fields){lines.push({message,fields});},error(){}}});
  const refused={code:'privacy_denied',message:'macOS denied access to Documents',detail:'Documents, denied: /Users/me/Documents/demo'};
  dispatcher.on('session.start',c=>({kind:'result',name:c.name,ok:false,error:refused}));
  const issue=await createIssue(server,project.id,{...selections[0]});
  const result=await server.api.post(`/api/issues/${issue.id}/start`);
  expect(result.body.startError).toEqual(refused);
  expect(lines).toContainEqual({message:'session start refused by the device',fields:expect.objectContaining({issueId:issue.id,deviceId:project.deviceId,code:'privacy_denied',message:refused.message})});
});

it('privacy errors of a command are 409: the device waits for someone, like a halted Claude', async () => {
  const {commandFailed}=await import('../src/errors.ts');
  expect(commandFailed({code:'privacy_pending',message:'m',detail:'d'})).toMatchObject({status:409,code:'privacy_pending',detail:'d'});
  expect(commandFailed({code:'privacy_denied',message:'m'})).toMatchObject({status:409,code:'privacy_denied'});
});
