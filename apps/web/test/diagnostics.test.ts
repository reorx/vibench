import { QueryClient } from '@tanstack/react-query';
import { followLogin } from '../src/app/feedback-session.ts';
import { queryKeys } from '../src/lib/query-keys.ts';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fc } from '../../../packages/connection/test/support/property.ts';
import { ApiError, createApiClient, OutcomeUnknownError } from '../src/lib/api/client.ts';
import {
  IncidentHistory,
  incidents,
  freezeSnapshot,
  privateSummary,
  publicTemplate,
  type Source,
} from '../src/lib/diagnostics.ts';

const now = Date.parse('2026-12-20T12:37:48Z');
const base = { mode: 'hosted', apiVersion: 157, tunnelVersion: 1 } as const;
const all = { base: true, work: true, events: true };
const sample = (secret: string): Source =>
  ({
    ...base,
    build: '51b63caaaf04' + '1'.repeat(28),
    version: {
      status: 'equal',
      host: { apiVersion: 157, tunnelVersion: 1, build: secret, dispatcherProtocolVersion: 1 },
    },
    connection: { status: 'connected', path: 'direct', hostName: secret, rttMs: 45 },
    push: 'open',
    work: {
      life: { state: 'open' },
      router: {
        state: 'waiting',
        since: '2026-12-20T12:35:00Z',
        autoRetries: 0,
        reason: { code: 'usage_limit', error: secret },
        session: { choice: { agent: 'codex', model: secret }, lastActivityAt: '2026-12-20T12:32:00Z' },
      },
      workers: [
        { name: secret, status: 'active', agent: secret, state: { state: 'working' }, stalled: { line: 'silent' } },
        { status: 'active', agent: 'codex', state: { state: 'waiting_system', reason: { kind: 'usage_limit' } } },
        { status: 'active', agent: 'pi', state: { state: 'working' } },
        { status: 'archived', agent: 'agy', state: { state: 'working' } },
      ],
      title: secret,
      entries: [{ text: secret }],
      where: { cwd: secret },
    },
  }) as unknown as Source;

beforeEach(() => {
  vi.useFakeTimers({ now });
});
afterEach(() => {
  vi.useRealTimers();
});

it('只记已登录代次的异常和恢复，重连、退出和迟到的失败都不改旧快照', async () => {
  const history = new IncidentHistory();
  const failure = new OutcomeUnknownError('/Users/private');
  const api = createApiClient({
    fetch: async () => {
      throw failure;
    },
    observeFailure: history.observeFailure,
  });
  await expect(api.logout()).rejects.toBe(failure);
  expect(history.read()).toBeUndefined();
  history.reset(true);
  await expect(api.relayJoin({ code: 'SECRET' })).rejects.toBe(failure);
  history.connection('direct_unreachable');
  history.connection('direct_unreachable');
  vi.advanceTimersByTime(120_000);
  const source = sample('private');
  const frozen = freezeSnapshot({ ...source, history }, now);
  history.connection('connected');
  const events = history.read()!.events;
  expect(events).toEqual(['约 2 分钟前　写请求 · 结果未确认', '约 2 分钟前　直连连不上', '不到 1 分钟前　已重新连接']);
  const late = api.relayJoin({ code: 'SECRET' });
  history.reset(false);
  history.reset(true);
  await expect(late).rejects.toBe(failure);
  expect(history.read()!.events).toEqual([]);
  expect(privateSummary(frozen, all)).toContain('结果未确认');
  expect(privateSummary(frozen, all)).not.toContain('已重新连接');
  expect(vi.getTimerCount()).toBe(0);
});

it('换账号、换主机或别处退出使旧请求失效，迟到的身份读取不能重新打开记录', async () => {
  const client = new QueryClient();
  followLogin(client);
  client.setQueryData(queryKeys.me, { id: 'first' });
  incidents.connection('busy');
  const late = incidents.observeFailure()!;
  client.setQueryData(queryKeys.me, { id: 'second' });
  late({ write: true, kind: 'unknown' });
  expect(incidents.read()?.events).toEqual([]);
  const pending = Promise.withResolvers<{ id: string }>();
  const fetch = client.fetchQuery({ queryKey: queryKeys.me, queryFn: () => pending.promise });
  incidents.reset(false);
  pending.resolve({ id: 'second' });
  await fetch;
  expect(incidents.read()).toBeUndefined();
  client.setQueryData(queryKeys.me, { id: 'third' });
  expect(incidents.read()?.events).toEqual([]);
  client.clear();
  expect(incidents.read()).toBeUndefined();
});

it('窗口最多 20 条，整 10 分钟淘汰，不受系统时间回拨影响', () => {
  const history = new IncidentHistory();
  history.reset(true);
  history.connection('busy');
  for (let i = 0; i < 20; i++) history.observeFailure()!({ write: false, kind: 'http', status: '5xx' });
  expect(history.read()!.events).toHaveLength(20);
  expect(history.read()!.events.join('')).not.toContain('繁忙');
  vi.setSystemTime(0);
  vi.advanceTimersByTime(599999);
  expect(history.read()!.events[0]).toContain('5xx');
  vi.advanceTimersByTime(1);
  expect(vi.getTimerCount()).toBe(0);
  expect(history.read()!.events).toEqual([]);
});

it('请求只投影一次，跳过取消、探测，不重试或打包原始错误', async () => {
  const observe = vi.fn();
  const fetch = vi.fn(async () => {
    throw new ApiError(503, 'send_unknown', 'secret');
  });
  const api = createApiClient({ fetch, observeFailure: () => observe });
  await expect(api.relayJoin({ code: 'SECRET' })).rejects.toThrow('secret');
  await expect(api.getDeckProjects(AbortSignal.abort())).rejects.toThrow();
  await expect(api.me()).rejects.toThrow();
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(observe.mock.calls).toEqual([[{ write: true, kind: 'unknown', status: '5xx' }]]);
});

it('未登录只带当页原因、版本差异，工作状态和异常不可用', () => {
  const source = sample('SECRET');
  const snap = freezeSnapshot(
    {
      ...source,
      page: 'login',
      version: { status: 'mismatch', direction: 'host_older', host: { apiVersion: 152, tunnelVersion: 1 } },
    },
    now,
  );
  const mail = privateSummary(snap, all);
  expect(mail).toContain('登录未完成');
  expect(mail).toContain('主机 API 152');
  expect(mail).toContain('版本不一致');
  expect(mail).not.toMatch(/工作状态|最近异常|推送通道已连接/);
});

it('仅接受本标签页缓冲生成的历史，忽略外部同名字段', () => {
  const history = { events: ['SECRET'], lost: 'SECRET' } as never;
  const snap = freezeSnapshot({ ...sample('secret'), history }, now);
  expect(snap.signed).toBe(false);
  expect(privateSummary(snap, all)).not.toContain('SECRET');
});

it('固定种子替换私密字段、注入开放枚举与未知键，冻结和两个渠道均只含白名单字段', () => {
  const history = new IncidentHistory();
  history.reset(true);
  history.connection('direct_unreachable');
  const render = (secret: string) => {
    const source = { ...sample(secret), history, [secret]: { token: secret } };
    const snap = freezeSnapshot(source, now);
    const mail = privateSummary(snap, all);
    const issue = publicTemplate(source);
    expect(issue).not.toMatch(/UTC|直连|构建|51b63c|Worker|连接/);
    expect(mail).toContain('等额度');
    expect(mail).toContain('停滞 1');
    expect(mail).toContain('、Pi、');
    expect(mail).not.toContain('Antigravity');
    expect(privateSummary(snap, { base: false, work: false, events: false })).not.toMatch(/API|Worker|直连/);
    expect(JSON.stringify(snap)).not.toContain('SECRET');
    for (const text of [mail, issue]) expect(Buffer.byteLength(text)).toBeLessThanOrEqual(8192);
    const bad = freezeSnapshot(
      {
        ...source,
        build: 'a'.repeat(40) + secret,
        apiVersion: Infinity,
        connection: { path: secret, status: secret } as never,
      },
      now,
    );
    expect(privateSummary(bad, all)).not.toMatch(/SECRET|aaaaaaaaaaaa|Infinity/);
    return { snap, mail, issue };
  };
  const expected = render('SECRET');
  fc.assert(
    fc.property(fc.string(), (value) => {
      expect(render('SECRET\n/Users/me/repo https://example.test/?token=' + value)).toEqual(expected);
    }),
    { seed: 20261220 },
  );
});
