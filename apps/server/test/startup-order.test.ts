// The order in which a Server opens, without an upgrade going on: recorded from the code before the doors could be held
// (kb/plans/2026-12-23-in-app-update/transaction.md T5, T6), which must not change it. held.test.ts has the rest.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { Server as HttpServer } from 'node:http';
import { Server as NetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from '@vibench/test-kit';
import { Connector } from '../src/relay/connector.ts';
import { startTestServer } from './support/harness.ts';
import { HOST_ID, joinedHost } from './support/host.ts';

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function page(): string {
  const dir = mkdtempSync(join(tmpdir(), 'vibench-order-'));
  dirs.push(dir);
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'index.html'), '<!doctype html>');
  return dir;
}

/** A host that has joined a relay and has direct access, both of which open with the Server. */
function reachableHost(): string {
  const dir = joinedHost();
  const url = `wss://mini.tail.ts.net/vibench/${HOST_ID.slice(3, 11)}`;
  writeFileSync(join(dir, 'direct.json'), JSON.stringify({ schema: 1, url, enabledAt: '2026-12-01T00:00:00.000Z' }), {
    mode: 0o600,
  });
  return dir;
}

it('没有升级标记：直连、owner socket、网页、局域网、子设备、主端口，中转不等', async () => {
  const opened: Array<HttpServer | 'relay'> = [];
  const target = Object.hasOwn(HttpServer.prototype, 'listen') ? HttpServer.prototype : NetServer.prototype;
  const listen = target.listen as (...args: unknown[]) => HttpServer;
  const sockets = new Set<HttpServer>();
  vi.spyOn(target, 'listen').mockImplementation(function (this: HttpServer, ...args: unknown[]) {
    opened.push(this);
    if (typeof args[0] === 'string') sockets.add(this);
    return listen.apply(this, args);
  } as never);
  vi.spyOn(Connector.prototype, 'start').mockImplementation(() => void opened.push('relay'));

  const { runtime } = await startTestServer({
    relayStateDir: reachableHost(),
    webOrigin: 'https://app.vibench.dev',
    directPort: 0,
    webDist: page(),
    webPort: 0,
    // Not an address of this machine: tried, and tried again later.
    webBind: '192.0.2.1',
    deviceBind: '127.0.0.1',
    devicePort: 0,
  });
  const name = (door: HttpServer | 'relay') => {
    if (door === 'relay') return door;
    if (sockets.has(door)) return 'owner socket';
    const known = { web: runtime.webServer, lan: runtime.lanServer, devices: runtime.deviceServer, main: runtime.server };
    return Object.entries(known).find(([, server]) => server === door)?.[0] ?? 'direct';
  };
  const doors = opened.map(name);
  expect(doors.filter((door) => door !== 'relay')).toEqual(['direct', 'owner socket', 'web', 'lan', 'devices', 'main']);
  // Queued behind reading the hardware identifier, which no port waits for: only never before the owner socket.
  expect(doors.indexOf('relay')).toBeGreaterThan(doors.indexOf('owner socket'));
  expect(runtime.server.listening).toBe(true);
});
