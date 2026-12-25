// The fixed ports of the hosted check files (src/hosted/ports.ts): files that start side by side each get a slot of
// their own, and a port that cannot be listened on says so at once instead of waiting for the test's time limit.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { type AddressInfo, type Server, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { type HostedPorts, listenOn, openSlot } from '../src/hosted/ports.ts';
import { type HostedBuild, serveHostedWeb, serveSandbox } from '../src/hosted/web.ts';

const open: { close(): unknown }[] = [];
afterEach(async () => {
  for (const one of open.splice(0)) await one.close();
});

/** A server on its own free port, as another checkout's checks would hold one. */
async function held(): Promise<number> {
  const server = createServer();
  open.push(server);
  await listenOn(server, 0);
  return (server.address() as AddressInfo).port;
}

describe('a port someone else holds', () => {
  let dir = '';
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'vibench-hosted-ports-'));
    writeFileSync(join(dir, 'build.json'), JSON.stringify({ files: {} }));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const build = (port: number): HostedBuild => ({
    dir,
    build: 'e2e',
    origin: `http://localhost:${port}`,
    relayUrl: '',
    apiVersion: 1,
    tunnelVersion: 1,
    csp: "default-src 'none'",
    sandboxOrigin: `http://localhost:${port}`,
    sandboxCsp: "default-src 'none'",
  });

  it.each([
    ['the hosted Web', serveHostedWeb],
    ['the page sandbox', serveSandbox],
  ])('%s fails at once and names it', async (_what, serve) => {
    const port = await held();
    await expect(serve(build(port), port)).rejects.toThrow(`address already in use 127.0.0.1:${port}`);
  }, 2_000);
});

describe('openSlot', () => {
  /** What a check file does with its slot: a build in between, then its sites; the proxy's port only in the tests. */
  async function start(build: (ports: HostedPorts) => Promise<void>): Promise<HostedPorts> {
    return openSlot(async (ports) => {
      await build(ports);
      for (const port of [ports.site, ports.sandbox]) {
        const server: Server = createServer();
        await listenOn(server, port);
        open.push(server);
      }
      return ports;
    });
  }

  it('files that found the same slot free end up on ports of their own', async () => {
    // One after another looks and then builds; nobody listens before all three have looked.
    let go!: () => void;
    const allLooked = new Promise<void>((done) => (go = done));
    const first: HostedPorts[] = [];
    const starting: Promise<HostedPorts>[] = [];
    for (let file = 0; file < 3; file++)
      await new Promise<void>((looked) => {
        starting.push(
          start(async (ports) => {
            if (first.length <= file) first.push(ports);
            looked();
            await allLooked;
          }),
        );
      });
    go();
    expect(new Set(first.map(({ site }) => site)).size).toBe(1);
    const slots = await Promise.all(starting);
    expect(new Set(slots.flatMap(({ site, sandbox, proxy }) => [site, sandbox, proxy])).size).toBe(9);
  }, 5_000);

  it('any other failure is thrown as it is, without trying another slot', async () => {
    let tries = 0;
    const opening = openSlot(async () => {
      tries += 1;
      throw new Error('the hosted Web did not build');
    });
    await expect(opening).rejects.toThrow('the hosted Web did not build');
    expect(tries).toBe(1);
  });
});
