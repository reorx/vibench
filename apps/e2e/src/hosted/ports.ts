// The fixed ports of one hosted check file. The hosted Web bakes its own origin, the relay address and
// the page sandbox's origin into the build, so a file that builds once (harness.ts) keeps one set of
// ports for all its tests: the static site, the page sandbox and the recording proxy in front of the
// relay. The range is below macOS's ephemeral ports (49152 and up), so no outgoing connection takes
// one between two tests, and clear of Vibench's own 4610–4639. A slot whose ports are not all free
// (another checkout running the same checks) is skipped.
import { type Server, createServer } from 'node:net';

const HOSTED_PORTS = { first: 47100, slots: 100 } as const;

export interface HostedPorts {
  site: number;
  sandbox: number;
  proxy: number;
}

/** The ports of slot `index`. */
function slotPorts(index: number): HostedPorts {
  const base = HOSTED_PORTS.first + index * 3;
  return { site: base, sandbox: base + 1, proxy: base + 2 };
}

/** Whether nothing listens on 127.0.0.1:<port> (or on ::1, where `localhost` may go first). */
async function portFree(port: number): Promise<boolean> {
  for (const host of ['127.0.0.1', '::1']) {
    const free = await new Promise<boolean>((done) => {
      const server = createServer();
      server.once('error', (error: NodeJS.ErrnoException) => done(error.code === 'EADDRNOTAVAIL'));
      server.listen(port, host, () => server.close(() => done(true)));
    });
    if (!free) return false;
  }
  return true;
}

/** Listens on 127.0.0.1:<port> (0: any free one). A port someone else holds fails here instead of waiting forever. */
export async function listenOn(server: Server, port: number): Promise<void> {
  await new Promise<void>((done, failed) => {
    server.once('error', failed);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', failed);
      done();
    });
  });
}

/** The first slot, from `from` on, whose three ports are free now. */
async function freeSlot(from = 0): Promise<{ index: number; ports: HostedPorts }> {
  for (let index = from; index < HOSTED_PORTS.slots; index++) {
    const ports = slotPorts(index);
    if ((await portFree(ports.site)) && (await portFree(ports.sandbox)) && (await portFree(ports.proxy)))
      return { index, ports };
  }
  throw new Error(
    `no free slot of hosted check ports in ${HOSTED_PORTS.first}–${HOSTED_PORTS.first + HOSTED_PORTS.slots * 3 - 1}`,
  );
}

/**
 * Opens a check file's servers on the first free slot: `open` makes the build for these ports and listens on them.
 * Another file may take them while the build is made; then `open` runs again for the next slot. Any other failure
 * is thrown as it is.
 */
export async function openSlot<T>(open: (ports: HostedPorts) => Promise<T>): Promise<T> {
  for (let from = 0; ; ) {
    const { index, ports } = await freeSlot(from);
    try {
      return await open(ports);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
      from = index + 1;
    }
  }
}
