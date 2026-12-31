import { createHmac, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { grantSchema, memberId } from './members.ts';
import type { Store } from './store.ts';

const batch = z.strictObject({ version: z.literal(1), grants: z.array(grantSchema).max(5) });
// The survey site's answer to "may this member take a seat now". Anything else counts as "could not check".
const admitReply = z.strictObject({
  version: z.literal(1),
  memberId,
  grantId: memberId,
  decision: z.enum(['admit', 'full', 'queued']),
});
export interface SyncOptions {
  secret: string;
  fetcher?: (req: Request) => Promise<Response>;
  nonce?: () => string;
  failed?: () => void;
}
export interface AdmitInput {
  memberId: string;
  grantId: string;
  limit: number;
  used: number;
}
/** The request budget for one membership check: the join waits no longer than this plus the queue (Relay joinCheckMs). */
const REQUEST_TIMEOUT_MS = 5000;
const ADMIT_REPLY_MAX_BYTES = 512;
const BATCH_MAX_BYTES = 8192;

async function readJson(response: Response, max: number) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('sync_empty');
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      throw new Error('sync_large');
    }
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

type Path = '/access/claim' | '/access/ack' | '/access/admit' | '/access/capacity';
const expected: Record<Path, number> = {
  '/access/claim': 200,
  '/access/ack': 204,
  '/access/admit': 200,
  '/access/capacity': 204,
};

/** One signed POST to the survey site. The network wait never holds a database transaction. */
async function post(store: Store, options: SyncOptions, signal: AbortSignal, path: Path, message: object) {
  signal.throwIfAborted();
  const time = String(store.now());
  const nonce = (options.nonce ?? randomUUID)();
  const body = JSON.stringify(message);
  const signature = createHmac('sha256', options.secret)
    .update(['v1', 'POST', path, time, nonce, body].join('\n'))
    .digest('hex');
  const request = new Request('https://vibench.dev' + path, {
    method: 'POST',
    redirect: 'error',
    body,
    signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
    headers: {
      'Content-Type': 'application/json',
      'X-Access-Time': time,
      'X-Access-Nonce': nonce,
      'X-Access-Signature': signature,
    },
  });
  const response = await (options.fetcher ?? fetch)(request);
  request.signal.throwIfAborted();
  if (response.status !== expected[path]) {
    await response.body?.cancel();
    throw new Error('sync_status');
  }
  return response;
}

/**
 * Asks the survey site whether a member may take a seat now or is refused. Only ids and two counts are sent: no mailbox,
 * no code, no code hash. Throws on every failure; the caller treats that as "could not check", never as "queued".
 */
export function createChecker(store: Store, options: SyncOptions) {
  return async (input: AdmitInput, signal: AbortSignal) => {
    const response = await post(store, options, signal, '/access/admit', { version: 1, ...input });
    const reply = admitReply.parse(await readJson(response, ADMIT_REPLY_MAX_BYTES));
    if (reply.memberId !== input.memberId || reply.grantId !== input.grantId) throw new Error('sync_mismatch');
    return reply.decision;
  };
}

export async function syncOnce(store: Store, options: SyncOptions, signal = new AbortController().signal) {
  for (const event of store.pendingEvents()) {
    await post(store, options, signal, '/access/ack', event);
    signal.throwIfAborted();
    store.acknowledge(event.memberId, event.revision);
  }
  const { grants } = batch.parse(
    await readJson(await post(store, options, signal, '/access/claim', { version: 1 }), BATCH_MAX_BYTES),
  );
  for (const grant of grants) {
    signal.throwIfAborted();
    // Register immediately before sending. A lost response is retried by a new lease, never a cached success.
    await post(store, options, signal, '/access/ack', store.register(grant));
  }
  // The survey site learns a raised limit and freed seats from this; it is a statement of now, so repeating it is harmless.
  const capacity = store.capacity();
  if (capacity) await post(store, options, signal, '/access/capacity', { version: 1, ...capacity });
}

export function startSync(store: Store, options: SyncOptions) {
  if (options.secret.length < 32) throw new Error('sync_secret_required');
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  let failed = false;
  async function poll() {
    try {
      await syncOnce(store, options, controller.signal);
      failed = false;
    } catch {
      if (!failed && !controller.signal.aborted) options.failed?.();
      failed = true;
    }
    if (!controller.signal.aborted) timer = setTimeout(poll, failed ? 30000 : 10000).unref();
  }
  void poll();
  return () => {
    clearTimeout(timer);
    controller.abort();
  };
}
