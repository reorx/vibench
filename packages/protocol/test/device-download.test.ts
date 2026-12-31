// How a device fetches one of its programs (kb/plans/2026-12-22-device-pack.md, D3): the host sends the file, or
// redirects to where it is published. The dispatcher and the command line both go through fetchDeviceProgram.
import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from '@vibench/test-kit';
import { fetchDeviceProgram, PublishedDownloadError } from '../src/device-download.ts';

const servers: Server[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
});

async function serve(handler: RequestListener): Promise<string> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** A host that redirects to `location` and says what it expects there. */
const redirecting = (location: string, status = 302) =>
  serve((_, response) => {
    response.writeHead(status, { Location: location, 'X-Vibench-Sha256': 'of-the-host', 'X-Vibench-Version': '1.2.3' });
    response.end();
  });

describe('fetchDeviceProgram', () => {
  it('the host sends the file: its bytes and its headers', async () => {
    const host = await serve((_, response) => {
      response.writeHead(200, { 'X-Vibench-Sha256': 'abc' });
      response.end('program');
    });
    const { headers, bytes } = await fetchDeviceProgram(new URL(host));
    expect(new TextDecoder().decode(bytes)).toBe('program');
    expect(headers.get('X-Vibench-Sha256')).toBe('abc');
  });

  it.each([301, 302, 303, 307, 308])(
    'HTTP %i: the bytes come from the target, the headers only from the host',
    async (status) => {
      const target = await serve((_, response) => {
        response.writeHead(200, { 'X-Vibench-Sha256': 'of-the-target', 'X-Vibench-Protocol': '99' });
        response.end('published');
      });
      const { headers, bytes } = await fetchDeviceProgram(new URL(await redirecting(`${target}/file`, status)));
      expect(new TextDecoder().decode(bytes)).toBe('published');
      expect(headers.get('X-Vibench-Sha256')).toBe('of-the-host');
      expect(headers.get('X-Vibench-Version')).toBe('1.2.3');
      expect(headers.get('X-Vibench-Protocol')).toBeNull();
    },
  );

  it('GitHub redirects once more to its file store: followed, still with the headers of the host', async () => {
    const store = await serve((_, response) => response.end('published'));
    const github = await serve((_, response) => {
      response.writeHead(302, { Location: `${store}/signed`, 'X-Vibench-Sha256': 'of-github' });
      response.end();
    });
    const { headers, bytes } = await fetchDeviceProgram(new URL(await redirecting(`${github}/release`)));
    expect(new TextDecoder().decode(bytes)).toBe('published');
    expect(headers.get('X-Vibench-Sha256')).toBe('of-the-host');
  });

  it.each([
    'http://example.com/file',
    'http://127.0.0.1.example.com/file',
    'ftp://127.0.0.1/file',
    'file:///etc/hosts',
  ])('a target that is not HTTPS is refused without asking it: %s', async (location) => {
    const asked: string[] = [];
    const fetcher = (async (input: URL, init?: RequestInit) => {
      asked.push(String(input));
      return fetch(input, init);
    }) as typeof fetch;
    const host = await redirecting(location);
    await expect(fetchDeviceProgram(new URL(host), { fetch: fetcher })).rejects.toThrow('HTTPS');
    expect(asked).toEqual([`${host}/`]);
  });

  it('a proxy in front of the host sends it on first, saying nothing: the headers are the ones of the host', async () => {
    const host = await serve((_, response) => {
      response.writeHead(200, { 'X-Vibench-Sha256': 'of-the-host', 'X-Vibench-Protocol': '8' });
      response.end('program');
    });
    const proxy = await serve((_, response) => {
      response.writeHead(301, { Location: host });
      response.end();
    });
    const { headers, bytes } = await fetchDeviceProgram(new URL(proxy));
    expect(new TextDecoder().decode(bytes)).toBe('program');
    expect(headers.get('X-Vibench-Sha256')).toBe('of-the-host');
    expect(headers.get('X-Vibench-Protocol')).toBe('8');
  });

  it('redirects that never end are given up', async () => {
    const loop: string = await serve((_, response) => {
      response.writeHead(302, { Location: `${loop}/again` });
      response.end();
    });
    await expect(fetchDeviceProgram(new URL(loop))).rejects.toThrow('redirect');
  });

  it('an error status is an error, of the host and of the target', async () => {
    const failing = await serve((_, response) => {
      response.writeHead(404);
      response.end('no');
    });
    await expect(fetchDeviceProgram(new URL(failing))).rejects.toThrow('HTTP 404');
    await expect(fetchDeviceProgram(new URL(await redirecting(failing)))).rejects.toThrow('HTTP 404');
  });

  it('the requests after the redirect go through `published`: the caller may need a proxy for them', async () => {
    const target = await serve((_, response) => response.end('published'));
    const host = await redirecting(target);
    const hops: string[] = [];
    await fetchDeviceProgram(new URL(host), {
      published: async (run) => {
        hops.push('in');
        const result = await run();
        hops.push('out');
        return result;
      },
    });
    expect(hops).toEqual(['in', 'out']);
  });

  it.each([
    ['refused', true],
    ['tunnel', true],
    ['stall', true],
    ['interrupted', true],
    ['404', false],
    ['unsafe redirect', false],
    ['loop', false],
    ['host', false],
    ['before host', false],
  ] as const)('only publication network errors qualify: %s', async (kind, qualifies) => {
    vi.useFakeTimers();
    const fetcher = (async (url: URL, init: RequestInit) => {
      if (kind === 'host') throw new Error('host offline');
      if (url.hostname === 'host' || kind === 'loop') {
        const headers = new Headers({ Location: 'https://published/file' });
        if (kind !== 'before host') headers.set('X-Vibench-Sha256', 'abc');
        return new Response(null, { status: 302, headers });
      }
      if (kind === '404') return new Response(null, { status: 404 });
      if (kind === 'unsafe redirect') return Response.redirect('http://example.com');
      if (kind === 'stall')
        return new Promise((_, reject) => init.signal!.addEventListener('abort', () => reject(new Error('aborted'))));
      if (kind === 'interrupted')
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array(1));
              controller.error(new Error('broken'));
            },
          }),
        );
      throw new Error(kind === 'tunnel' ? 'ERR_PROXY_TUNNEL' : 'refused');
    }) as unknown as typeof fetch;
    const result = fetchDeviceProgram(new URL('https://host'), { fetch: fetcher, stallMs: 30000 }).catch(
      (error: Error) => error,
    );
    await vi.advanceTimersByTimeAsync(30001);
    const error = await result;
    expect(error).toBeInstanceOf(Error);
    expect(error instanceof PublishedDownloadError).toBe(qualifies);
    if (kind === 'stall') expect((error as Error).message).toContain('no data for 30 seconds');
  });

  /** A host whose body the test hands out, on a fake clock. */
  function handed() {
    vi.useFakeTimers();
    let body!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({ start: (controller) => void (body = controller) });
    // As fetch does it: an aborted request fails its body.
    const fetcher = (async (_: URL, init: RequestInit) => {
      init.signal!.addEventListener('abort', () => body.error(init.signal!.reason));
      return new Response(stream);
    }) as unknown as typeof fetch;
    const result = fetchDeviceProgram(new URL('http://127.0.0.1'), { stallMs: 100, fetch: fetcher });
    return { body, result };
  }

  it('a slow download that keeps sending is not cut off, however long it takes in all', async () => {
    const { body, result } = handed();
    for (let i = 0; i < 12; i++) {
      await vi.advanceTimersByTimeAsync(90);
      body.enqueue(new Uint8Array(1));
      await vi.advanceTimersByTimeAsync(0);
    }
    body.close();
    expect((await result).bytes.length).toBe(12);
  });

  it('nothing received for stallMs: given up', async () => {
    const { body, result } = handed();
    const failed = expect(result).rejects.toThrow('no data');
    await vi.advanceTimersByTimeAsync(90);
    body.enqueue(new Uint8Array(1));
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(101);
    await failed;
  });

  it.each(['no answer', 'a body that stops'])('a real connection with %s: given up, of the host and of the target', async (kind) => {
    const silent = await serve((_, response) => {
      if (kind !== 'no answer') response.write('some');
    });
    for (const url of [silent, await redirecting(silent)])
      await expect(fetchDeviceProgram(new URL(url), { stallMs: 50 })).rejects.toThrow('no data');
  });

  it("the caller's signal ends it", async () => {
    const host = await serve(() => undefined);
    await expect(fetchDeviceProgram(new URL(host), { signal: AbortSignal.timeout(50) })).rejects.toThrow('timed out');
  });
});
