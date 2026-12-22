import { getRequestListener } from '@hono/node-server';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type RequestListener, type Server } from 'node:http';
import { createConnection, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from '@vibench/test-kit';
import { endAfterDrain } from '../src/http/end-after-drain.ts';
import { removeAfter, startTestServer, type TestServer } from './support/harness.ts';
import { waitFor } from './support/wait.ts';

// A big response read slowly arrives whole (rl-p5-dl). On Bun, node:http starts a response's keep-alive timer
// at end(), not once its bytes are sent: a body handed over in one end() was cut off keepAliveTimeout (5 s,
// rounded to whole seconds) after, whatever was still on its way. Here the timer is 100 ms, which Bun runs as
// about a second, and the reader stalls for longer than that after the headers. The stall is a real wait: the
// timer is inside Bun, there is nothing to inject.

const STALL_MS = 2_000;
/** Larger than what the loopback socket's buffers take in while the reader stalls. */
const BIG = 12 * 1024 * 1024;

interface Received {
  status: number;
  headers: Map<string, string>;
  body: Buffer;
}

/**
 * GET over a raw keep-alive connection, stalling after the headers; the body as far as it came, de-chunked when it
 * is sent chunked (Hono's byte bodies are, on Bun: its Content-Length goes to a field only Node reads).
 */
function slowGet(port: number, path: string): Promise<Received> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port }, () =>
      socket.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n`),
    );
    let head: { status: number; headers: Map<string, string>; length: number } | undefined;
    let buffered = Buffer.alloc(0);
    const chunks: Buffer[] = [];
    let received = 0;
    const chunked = () => head?.headers.get('transfer-encoding') === 'chunked';
    const done = () => {
      socket.destroy();
      const body = Buffer.concat(chunks);
      resolve({ status: head?.status ?? 0, headers: head?.headers ?? new Map(), body: chunked() ? dechunk(body) : body });
    };
    socket.on('data', (chunk: Buffer) => {
      if (!head) {
        buffered = Buffer.concat([buffered, chunk]);
        const end = buffered.indexOf('\r\n\r\n');
        if (end < 0) return;
        const [statusLine, ...lines] = buffered.subarray(0, end).toString('latin1').split('\r\n');
        const headers = new Map(
          lines.map((line) => [
            line.slice(0, line.indexOf(':')).toLowerCase(),
            line.slice(line.indexOf(':') + 1).trim(),
          ]),
        );
        head = {
          status: Number(statusLine!.split(' ')[1]),
          headers,
          length: Number(headers.get('content-length') ?? NaN),
        };
        chunk = buffered.subarray(end + 4);
        socket.pause();
        setTimeout(() => socket.resume(), STALL_MS);
      }
      chunks.push(chunk);
      received += chunk.length;
      if (chunked() ? lastChunkArrived(chunks) : received >= head.length) done();
    });
    socket.on('close', done);
    socket.on('error', reject);
  });
}

/** The zero-length chunk that ends a chunked body has arrived. */
function lastChunkArrived(chunks: Buffer[]): boolean {
  const tail = Buffer.concat(chunks.slice(-2));
  return tail.subarray(-5).toString('latin1') === '0\r\n\r\n';
}

/** The data of a chunked body; what was cut off mid-chunk is left out. */
function dechunk(raw: Buffer): Buffer {
  const parts: Buffer[] = [];
  for (let at = 0; ; ) {
    const line = raw.indexOf('\r\n', at);
    if (line < 0) break;
    const size = parseInt(raw.subarray(at, line).toString('latin1'), 16);
    if (!(size > 0) || line + 2 + size > raw.length) break;
    parts.push(raw.subarray(line + 2, line + 2 + size));
    at = line + 2 + size + 2;
  }
  return Buffer.concat(parts);
}

function binary(name: string, bytes: Buffer): string {
  const path = join(removeAfter(mkdtempSync(join(tmpdir(), 'vibench-slow-readers-'))), name);
  writeFileSync(path, bytes, { mode: 0o755 });
  return path;
}

function shortTimers(server: Server): void {
  server.keepAliveTimeout = 100;
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

describe('慢速读取的下载', () => {
  async function withBinaries(): Promise<{ server: TestServer; dispatcher: Buffer; cli: Buffer }> {
    const dispatcher = randomBytes(BIG);
    const cli = randomBytes(BIG);
    const server = await startTestServer({
      deviceBind: '127.0.0.1',
      devicePort: 0,
      dispatcherBinary: binary('vibench-dispatcher', dispatcher),
      cliBinary: binary('vibench', cli),
    });
    shortTimers(server.runtime.server);
    shortTimers(server.runtime.deviceServer as Server);
    return { server, dispatcher, cli };
  }

  // The three at once: each stalls for STALL_MS, and the file stays short (R3).
  it('子设备入口和主端口：Dispatcher 和命令行读得慢也收全，SHA-256 和收到的一致', async () => {
    const { server, dispatcher, cli } = await withBinaries();
    const device = (server.runtime.deviceServer!.address() as AddressInfo).port;
    const main = Number(new URL(server.url).port);
    const platform = process.arch === 'x64' ? 'darwin-x64' : 'darwin-arm64';
    const received = await Promise.all([
      slowGet(device, `/dispatcher/download/${platform}`),
      slowGet(device, `/cli/download/${platform}`),
      slowGet(main, `/dispatcher/download/${platform}`),
    ]);
    for (const [got, bytes] of received.map((got, at) => [got, at === 1 ? cli : dispatcher] as const)) {
      expect(got.status).toBe(200);
      expect(got.headers.get('content-length')).toBe(String(BIG));
      expect(got.body.length).toBe(BIG);
      expect(got.headers.get('x-vibench-sha256')).toBe(sha256(bytes));
      expect(sha256(got.body)).toBe(sha256(bytes));
    }
  }, 15_000);
});

describe('endAfterDrain：整块交出的正文等发完才结束', () => {
  const servers: Server[] = [];
  afterEach(() => {
    for (const server of servers.splice(0)) server.close();
  });

  async function serve(listener: RequestListener): Promise<number> {
    const server = createServer(endAfterDrain(listener));
    shortTimers(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    servers.push(server);
    return (server.address() as AddressInfo).port;
  }

  const bytes = randomBytes(BIG);

  // The three ways at once: each stalls for STALL_MS, and the file stays short (R3).
  it('end(大块正文)、write(大块) 之后 end()、Hono 的整块字节正文（附件、Artifact 的写法）', async () => {
    const hono = getRequestListener(() => new Response(bytes, { headers: { 'Content-Type': 'application/octet-stream' } }));
    const port = await serve((req, res) => {
      if (req.url === '/hono') return hono(req, res);
      if (req.url === '/end') {
        res.setHeader('Content-Length', bytes.length);
        res.end(bytes);
        return;
      }
      res.writeHead(200, { 'Content-Length': bytes.length });
      res.write(bytes);
      res.end();
    });
    for (const got of await Promise.all([slowGet(port, '/end'), slowGet(port, '/write'), slowGet(port, '/hono')])) {
      expect(got.status).toBe(200);
      expect(got.body.length).toBe(BIG);
      expect(got.body.equals(bytes)).toBe(true);
    }
  }, 15_000);

  it('小的正文和回调照旧', async () => {
    let called = false;
    const port = await serve((_req, res) => {
      res.end('ok', () => (called = true));
    });
    const response = await fetch(`http://127.0.0.1:${port}/`);
    expect(await response.text()).toBe('ok');
    expect(response.headers.get('content-length')).toBe('2');
    await waitFor(() => called || undefined);
  });
});
