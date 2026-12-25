import type { AddressInfo } from 'node:net';
import { composeReply, type CodexDeclined } from '@vibench/prompts';
import { CLOSE_CODES } from '@vibench/protocol';
import { describe, expect, it } from '@vibench/test-kit';
import { declineWords } from '../src/agents/decline-words.ts';
import type { Db } from '../src/db/client.ts';
import type { ClaudeApiKeyMessage } from '../src/gateway/gateway.ts';
import { FakeDispatcher } from './support/fake-dispatcher.ts';
import { loadFixture } from './support/fixtures.ts';
import { SECRET, startTestServer } from './support/harness.ts';
import { waitFor } from './support/wait.ts';

// The device's messages about its sessions at the gateway (phase 5 of the runtime layering,
// kb/plans/2026-12-07-runtime-layering/sessions-on-device.md). Since step 11 the proxy answers them; the
// fixtures' session is one the server does not know, so the answers are the proxy's for an unknown session.

/** Rows of every table: what a message the server only answers must not change. */
function rowCounts(db: Db): Record<string, unknown> {
  const tables = db.$client.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as {
    name: string;
  }[];
  return Object.fromEntries(
    tables.map(({ name }) => [
      name,
      (db.$client.prepare(`SELECT count(*) AS n FROM "${name}"`).get() as { n: number }).n,
    ]),
  );
}

describe('Dispatcher 网关：设备上的会话发来的消息', () => {
  it('四种上行消息各一条，连接不断；不认识的会话，后三种得到「不认识」的回答，库里没有新行', async () => {
    const server = await startTestServer();
    const dispatcher = await server.connectDispatcher();
    const replica = loadFixture<{ sessionId: string; seq: number }>('sessions.replica');
    const event = loadFixture<{ sessionId: string; id: number }>('sessions.event');
    const request = loadFixture<{ requestId: string }>('sessions.claude_api.request');
    // Let the initial measurement finish before taking the baseline for session messages.
    await server.runtime.storage.pending(loadFixture<{ dispatcher: { id: string } }>('hello').dispatcher.id);
    const before = rowCounts(server.runtime.db);

    dispatcher.send(loadFixture('sessions.synced'));
    dispatcher.send(replica);
    dispatcher.send(event);
    dispatcher.send(request);
    await waitFor(() => dispatcher.sessionsMessages.length >= 3, 'the three answers');
    await dispatcher.heartbeat();

    expect(dispatcher.sessionsMessages).toEqual([
      { kind: 'sessions.replica.ack', sessionId: replica.sessionId, seq: replica.seq, unknown: true },
      { kind: 'sessions.event.ack', sessionId: event.sessionId, id: event.id, unknown: true },
      {
        kind: 'sessions.claude_api',
        requestId: request.requestId,
        error: { code: 'not_allowed', message: expect.any(String) },
      },
    ]);
    expect(dispatcher.closed).toBeUndefined();
    expect(rowCounts(server.runtime.db)).toEqual(before);
  });

  // 切换之前的兜底每一帧都答复；代理只答复一批的最后一帧，一条会话至多一个答复在路上（s6 决定 1）。
  it('补推的一批只答复最后一帧，不是最后一帧的不答复', async () => {
    const server = await startTestServer();
    const dispatcher = await server.connectDispatcher();
    const full = loadFixture<{ sessionId: string; seq: number }>('sessions.replica.full');

    dispatcher.send(loadFixture('sessions.replica.partial'));
    dispatcher.send(full);
    await waitFor(() => dispatcher.sessionsMessages.length >= 1, 'the answer');
    await dispatcher.heartbeat();

    expect(dispatcher.sessionsMessages).toEqual([
      { kind: 'sessions.replica.ack', sessionId: full.sessionId, seq: full.seq, unknown: true },
    ]);
  });

  it('hello 之前发来就按协议错误断开', async () => {
    const server = await startTestServer();
    const dispatcher = await FakeDispatcher.open({ url: server.wsUrl, secret: SECRET });

    dispatcher.send(loadFixture('sessions.synced'));

    expect((await dispatcher.waitForClose()).code).toBe(CLOSE_CODES.protocolError);
  });

  it('缺字段的消息按协议错误断开，不答复', async () => {
    const server = await startTestServer();
    const dispatcher = await server.connectDispatcher();
    const broken = loadFixture<Record<string, unknown>>('sessions.event');
    delete broken.uid;

    dispatcher.send(broken);

    expect((await dispatcher.waitForClose()).code).toBe(CLOSE_CODES.protocolError);
    expect(dispatcher.sessionsMessages).toEqual([]);
  });
});

// D19, step 11: the answer that carries a Claude API key is checked at the gateway's exit, as session.start is.
describe('带 Claude API Key 的答复只走受保护的连接', () => {
  const KEY = 'sk-ant-never-in-a-log-or-on-an-open-wire';
  const deviceId = loadFixture<{ dispatcher: { id: string } }>('hello').dispatcher.id;
  const answer = { ...loadFixture<ClaudeApiKeyMessage>('sessions.claude_api'), claudeAuth: { mode: 'api_key', apiKey: KEY } } as ClaudeApiKeyMessage;

  function recording() {
    const lines: { level: string; message: string; fields?: unknown }[] = [];
    const at = (level: string) => (message: string, fields?: unknown) => lines.push({ level, message, fields });
    return { lines, logger: { info: at('info'), warn: at('warn'), error: at('error') } };
  }

  it('不受保护的连接上发不出去：设备收到 claude_api_transport_unprotected，记一条安全警告，Key 和这一帧都不进日志', async () => {
    const { lines, logger } = recording();
    const server = await startTestServer({}, undefined, { logger });
    const dispatcher = await server.connectDispatcher();

    server.runtime.gateway.sendClaudeApiKey(deviceId, answer);
    await waitFor(() => dispatcher.sessionsMessages.length >= 1, 'the answer');
    await dispatcher.heartbeat();

    expect(dispatcher.sessionsMessages).toEqual([
      {
        kind: 'sessions.claude_api',
        requestId: answer.requestId,
        error: { code: 'claude_api_transport_unprotected', message: expect.any(String) },
      },
    ]);
    expect(lines.filter((line) => line.level === 'warn' && line.message.startsWith('security:'))).toEqual([
      { level: 'warn', message: expect.any(String), fields: { deviceId, requestId: answer.requestId } },
    ]);
    expect(JSON.stringify(lines)).not.toContain(KEY);
    expect(JSON.stringify(lines)).not.toContain('claudeAuth');
  });

  it('受保护的连接上原样发出，不记安全警告', async () => {
    const { lines, logger } = recording();
    const server = await startTestServer({ claudeApiLoopback: true }, undefined, { logger });
    const dispatcher = await server.connectDispatcher();

    server.runtime.gateway.sendClaudeApiKey(deviceId, answer);
    await waitFor(() => dispatcher.sessionsMessages.length >= 1, 'the answer');

    expect(dispatcher.sessionsMessages).toEqual([answer]);
    expect(lines.filter((line) => line.message.startsWith('security:'))).toEqual([]);
    expect(JSON.stringify(lines)).not.toContain(KEY);
  });
});

describe('welcome 里给设备上的会话的内容', () => {
  it('没有要对账的会话；配置是 Server 现在的值，本机设备的地址是回环', async () => {
    const server = await startTestServer({ idleTimeoutMs: 120_000, autoResume: false, stepDetailRetentionDays: 14 });

    const dispatcher = await server.connectDispatcher();

    const { port } = server.runtime.server.address() as AddressInfo;
    expect(dispatcher.welcome?.sync).toEqual([]);
    expect(dispatcher.welcome?.sessionsConfig).toEqual({
      serverUrl: `http://127.0.0.1:${port}`,
      idleTimeoutMs: 120_000,
      autoResume: false,
      stepDetailDays: 14,
      declineWords: declineWords(),
    });
  });

  it.each([
    ['有公开地址时给公开地址', 'https://mini.tailnet.ts.net/', 'https://mini.tailnet.ts.net'],
    ['没有公开地址时不给', undefined, undefined],
  ])('别的机器连上：%s', async (_, publicUrl, serverUrl) => {
    const server = await startTestServer({ publicUrl });

    const dispatcher = await server.connectDispatcher({ headers: { Host: 'mini.tailnet.ts.net:4620' } });

    expect(dispatcher.welcome?.sessionsConfig.serverUrl).toBe(serverUrl);
  });
});

describe('拒绝请求的文字', () => {
  const codex = (why: CodexDeclined) => composeReply({ kind: 'declined', agent: 'codex', why });
  /** unsupported_request has the request's name where {name} stands. */
  const filled = (name: string) => declineWords().codex.unsupported_request.replace('{name}', () => name);

  it('每一句和 composeReply 直接给的相同', () => {
    const words = declineWords();
    expect(words.claude).toBe(composeReply({ kind: 'permission_denied' }));
    for (const kind of ['question_format', 'secret_question', 'option_format', 'duplicate_question_id'] as const)
      expect(words.codex[kind]).toBe(codex({ kind }));
    expect(filled('item/fileChange/requestApproval')).toBe(
      codex({ kind: 'unsupported_request', name: 'item/fileChange/requestApproval' }),
    );
  });

  it('任意的请求名填进模板和 composeReply 给的相同', () => {
    // A fixed seed: the same names every run. The characters a replacement or a template could take as its own.
    const alphabet = ['a', 'Z', '/', '_', ' ', '$', '&', "'", '`', '{', '}', '\n', '名', '{name}', '$$', '$1'];
    let state = 20261209;
    const next = (bound: number) => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state % bound;
    };
    for (let run = 0; run < 200; run++) {
      const name = Array.from({ length: next(12) }, () => alphabet[next(alphabet.length)]).join('');
      expect(filled(name)).toBe(codex({ kind: 'unsupported_request', name }));
    }
  });
});
