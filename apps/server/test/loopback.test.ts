import type { IncomingMessage } from 'node:http';
import { expect, it } from '@vibench/test-kit';
import { fromThisMachine } from '../src/http/loopback.ts';

// Whether a device is on this Mac (http/loopback.ts). What the Server then tells its Agents is in agent-api.test.ts
// 「Agent 拿到的 Server 地址」.

const request = (remoteAddress: string | undefined, headers: Record<string, string>) =>
  ({ socket: { remoteAddress }, headers }) as unknown as IncomingMessage;

it.each([
  ['从本机回环连进来', '127.0.0.1', { host: '127.0.0.1:4620' }, true],
  ['IPv4 映射成 IPv6 的回环', '::ffff:127.0.0.1', { host: '127.0.0.1:4620' }, true],
  ['IPv6 的回环', '::1', { host: '[::1]:4620' }, true],
  ['本机的代理转进来：Host 是 localhost，X-Forwarded-For 也是回环', '127.0.0.1', { host: 'localhost:4620', 'x-forwarded-for': '127.0.0.1' }, true],
  ['Portless 的名字', '127.0.0.1', { host: 'vibench.localhost' }, true],
  ['经 tailscale serve --tcp 转进来：Host 是 tailnet 的名字', '127.0.0.1', { host: 'atlas.example.ts.net:4620' }, false],
  ['本机的 HTTP 代理转进来，X-Forwarded-For 里有另一台机器', '127.0.0.1', { host: '127.0.0.1:4620', 'x-forwarded-for': '127.0.0.1, 100.64.0.7' }, false],
  ['直接从另一台机器连进来', '100.64.0.7', { host: '127.0.0.1:4620' }, false],
  ['没有 Host', '127.0.0.1', {}, false],
  ['连接已经断开，没有地址', undefined, { host: '127.0.0.1:4620' }, false],
] as const)('%s', (_, address, headers, local) => {
  expect(fromThisMachine(request(address, headers))).toBe(local);
});
