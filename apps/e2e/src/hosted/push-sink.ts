// The push service of the hosted push checks: the Server, loaded with src/hosted/push-hook.ts, hands
// it every Web Push instead of a real service (Apple, FCM). It keeps what the Server sent, before
// encryption, and answers the way a push service would, as the check scripts it. Nothing reaches a
// real device: it proves what the host sends and when, not that a push service delivers it.
import { createServer, type Server } from 'node:http';
import { type AddressInfo } from 'node:net';
import { readPush } from '@vibench/connection/push';
import { waitFor } from '../wait.ts';

/** One push the Server sent: the subscription it went to, the final payload and the options. */
export interface PushSent {
  /** Milliseconds since the sink started. */
  at: number;
  endpoint: string;
  keys: { p256dh: string; auth: string };
  /** Exactly what would have been encrypted. */
  payload: string;
  /** Its UTF-8 size. */
  bytes: number;
  TTL: number;
  urgency: string;
  topic: string | null;
  contentEncoding: string;
  subject: string;
  /** The status the sink answered (0: as if the connection failed); undefined while it is held. */
  status?: number;
}

/** An answer for one send: a status, or one that comes when the promise settles (a send in flight). */
type Answer = number | Promise<number>;

export class PushSink {
  readonly sent: PushSent[] = [];
  url = '';
  private server?: Server;
  private readonly started = Date.now();
  private readonly answers = new Map<string, Answer[]>();

  async start(): Promise<this> {
    this.server = createServer((request, response) => {
      let body = '';
      request.setEncoding('utf8');
      request.on('data', (chunk: string) => (body += chunk));
      request.on('end', () => void this.receive(body).then((status) => response.end(JSON.stringify({ status }))));
    });
    await new Promise<void>((done) => this.server!.listen(0, '127.0.0.1', done));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/push`;
    return this;
  }

  /** The next sends to `endpoint` (any endpoint when absent) get these answers, in order; then 201 again. */
  answer(answers: Answer[], endpoint = '*'): void {
    this.answers.set(endpoint, [...(this.answers.get(endpoint) ?? []), ...answers]);
  }

  /** What was sent to `endpoint`, payloads parsed. */
  to(endpoint: string): (PushSent & { envelope: any })[] {
    return this.sent
      .filter((push) => push.endpoint === endpoint)
      .map((push) => ({ ...push, envelope: readPush(push.payload) }));
  }

  /** Waits until `endpoint` has had `count` pushes; returns the last one. */
  async next(endpoint: string, count: number, what: string, timeoutMs = 15_000): Promise<PushSent & { envelope: any }> {
    await waitFor(what, () => this.to(endpoint).length >= count, { timeoutMs, everyMs: 50 });
    return this.to(endpoint)[count - 1]!;
  }

  async close(): Promise<void> {
    const server = this.server;
    if (!server) return;
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  }

  private async receive(body: string): Promise<number> {
    const { subscription, payload, options } = JSON.parse(body) as {
      subscription: { endpoint: string; keys: { p256dh: string; auth: string } };
      payload: string;
      options: Omit<PushSent, 'at' | 'endpoint' | 'keys' | 'payload' | 'bytes' | 'status'> & { publicKey: string };
    };
    const queue = this.answers.get(subscription.endpoint)?.length
      ? this.answers.get(subscription.endpoint)!
      : this.answers.get('*');
    const answer = queue?.shift() ?? 201;
    const sent: PushSent = {
      at: Date.now() - this.started,
      endpoint: subscription.endpoint,
      keys: subscription.keys,
      payload,
      bytes: Buffer.byteLength(payload),
      TTL: options.TTL,
      urgency: options.urgency,
      topic: options.topic,
      contentEncoding: options.contentEncoding,
      subject: options.subject,
    };
    // Recorded on arrival: a held send is one the Server has already handed over.
    this.sent.push(sent);
    sent.status = await answer;
    return sent.status;
  }
}
