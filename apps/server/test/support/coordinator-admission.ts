import { expect } from '@vibench/test-kit';
import { entryOf } from '../../src/domain/issue-sessions/queue.ts';
import { issueView } from '../../src/domain/issue-views/issue.ts';
import { counts, waiting, type Entry } from './admission.ts';
import { started, userId } from './coordinator.ts';
import { history } from './issue-state.ts';
import type { QueueKind } from '../../src/db/schema.ts';
import type { Bench } from './queue.ts';

// Use the same fake device, session proxy, MCP authentication and transaction as the actual queue.
async function callers({ server, project, dispatcher }: Bench, issue: number) {
  const host = server.runtime.coordinator;
  const api = host.coordinators;
  const model = { agent: 'claude', model: 'claude-opus-5-5', effort: null } as const;
  const id = await host.create(project.id, userId(server), 'subscription', { routerModel: model });
  const nextSession = async (after: number) => {
    const sessionId = (await dispatcher.waitForCommand('session.start', after)).payload.sessionId;
    await started(dispatcher, sessionId);
    await dispatcher.waitForCommand('session.send', after);
    return sessionId;
  };
  const index = dispatcher.commandsNamed('session.start').length;
  api.say(id, 'go');
  const router = await nextSession(index);
  const result = api.callTool({ coordinatorId: id, sessionId: router }, 'open_worker', {
    name: 'guide',
    role: 'verify',
    agent: 'claude',
    model: model.model,
    message: 'go',
  });
  expect(result.ok).toBe(true);
  const worker = await nextSession(index + 1);
  return async (role: 'router' | 'worker', state: 'open' | 'done' | 'dropped', refused = false) => {
    const session = role === 'router' ? router : worker;
    const token = server.runtime.agentSessions.sessions.credentialOf(session);
    const path = '/mcp/' + id + (role === 'router' ? '/router' : '/worker?name=guide');
    const response = await fetch(server.url + path, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({
        id: 1,
        jsonrpc: '2.0',
        method: 'tools/call',
        params: { name: 'set_issue_state', arguments: { issue, state } },
      }),
    });
    expect(await response.json()).toMatchObject({
      result: {
        isError: refused,
        content: [{ text: expect.stringContaining(refused ? 'before retrying' : '#' + issue) }],
      },
    });
    expect(api.thread(id).at(-1)).toMatchObject({
      kind: role + '.call',
      rejected: refused,
      sessionId: session,
      content: { tool: 'set_issue_state' },
    });
  };
}

export async function admission(kind: QueueKind, entry: Entry) {
  const first = entry === 'pump' ? 'router' : 'worker';
  const second = entry === 'pump' ? 'worker' : 'router';
  const w = await waiting(kind, entry);
  const { b, id } = w;
  const set = await callers(b, issueView(b.db, id).number);
  const before = counts(b);
  const snapshot = () => [
    issueView(b.db, id),
    entryOf(b.db, id),
    history(b.server, id),
    counts(b),
    b.pushes.filter((e) => e.type.startsWith('issue.') || e.type === 'deck.changed').length,
  ];
  return { ...w, before, set, snapshot, first, second } as const;
}
