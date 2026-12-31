import { createECDH, randomBytes } from 'node:crypto';
import { asc, eq } from 'drizzle-orm';
import { expect } from '@vibench/test-kit';
import { crdNotices } from '@vibench/coordinator';
import type { PushNotice } from '@vibench/http';
import { readPush } from '@vibench/connection/push';
import { coordinatorNoticeDeliveries, users } from '../../src/db/schema.ts';
import type { PushSender } from '../../src/domain/push.ts';
import { coordinatorProject, started } from './coordinator.ts';
import type { TestServer } from './harness.ts';

// A Coordinator that asks the user, and the push service its notices go to: the test's, answering each send as told.
// The clock is frozen and moved by hand, and the scheduler is run by hand (tick) or by the package's change notice.

const MIN = 60_000;
export const question = (text: string) => ({
  question: text,
  impact: 'The schema waits.',
  options: [{ name: 'sqlite' }, { name: 'postgres' }],
  recommend: 'sqlite',
});

export type Answer = 'ok' | 'hold' | 'none' | number;
export interface Sent {
  endpoint: string;
  envelope: PushNotice;
  topic: string | undefined;
  ttl: number | undefined;
  release(answer: Exclude<Answer, 'hold'>): void;
}

/** The test's push service: every Coordinator push is kept; each answers as `answer` says for its endpoint. */
export function pushService() {
  const sent: Sent[] = [];
  const answers = new Map<string, Answer>();
  const sender: PushSender = (subscription, payload, opts) => {
    const envelope = readPush(payload) as PushNotice;
    if (envelope.notice.kind !== 'coordinator') return Promise.resolve();
    return new Promise((resolve, reject) => {
      const release = (answer: Exclude<Answer, 'hold'>) =>
        answer === 'ok'
          ? resolve(undefined)
          : reject(answer === 'none' ? new Error('socket hang up') : { statusCode: answer });
      sent.push({ endpoint: subscription.endpoint, envelope, topic: opts.topic, ttl: opts.TTL, release });
      const answer = answers.get(subscription.endpoint) ?? 'ok';
      if (answer !== 'hold') release(answer);
    });
  };
  return { sent, answers, sender, notices: () => sent.map((s) => s.envelope.notice) };
}

export const PHONE = 'https://web.push.apple.com/phone';
export const LAPTOP = 'https://fcm.googleapis.com/fcm/send/laptop';

/** A second account, logged in. */
export async function another(server: TestServer): Promise<TestServer['api']> {
  const first = server.runtime.db.select().from(users).get()!;
  server.runtime.db
    .insert(users)
    .values({ ...first, id: 'other', username: 'other' })
    .run();
  const api = server.anonymous();
  await api.login('other');
  return api;
}

export async function subscribe(server: TestServer, endpoint: string, api = server.api) {
  const ec = createECDH('prime256v1');
  ec.generateKeys();
  const body = {
    endpoint,
    name: endpoint,
    keys: { p256dh: ec.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') },
  };
  const response = await api.post('/api/push/subscriptions', body);
  expect(response.status).toBe(200);
  // The next one is made a millisecond later: subscriptions are sent to in the order they were made.
  server.clock.advance(1);
  return response.body.subscription.id as string;
}

/** A Coordinator whose Router is in its first turn, and a way to ask the user from it. */
export async function asking(server: TestServer, recent = false) {
  server.clock.freeze();
  // Delivery-only scenarios start with an old user message and no grace period.
  if (!recent) server.clock.advance(-MIN - 1);
  const { dispatcher, project, host, user, coordinators } = await coordinatorProject(server);
  const id = await host.create(project.id, user);
  expect((await server.api.post(`/api/coordinators/${id}/messages`, { text: 'Start' })).status).toBe(201);
  const router = (await dispatcher.waitForCommand('session.start')).payload.sessionId as string;
  await started(dispatcher, router);
  const input = (await dispatcher.waitForCommand('session.send')).payload;
  if (!recent) server.clock.advance(MIN + 1);
  const call = (tool: string, args: unknown) =>
    coordinators.callTool({ coordinatorId: id, sessionId: router }, tool, args);
  return { id, call, coordinators, dispatcher, router, input };
}

export const deliveries = (server: TestServer) =>
  server.runtime.db
    .select()
    .from(coordinatorNoticeDeliveries)
    .orderBy(asc(coordinatorNoticeDeliveries.noticeId), asc(coordinatorNoticeDeliveries.attempts))
    .all();
export const notices = (server: TestServer, id: string) =>
  server.runtime.db.select().from(crdNotices).where(eq(crdNotices.coordinatorId, id)).orderBy(asc(crdNotices.id)).all();
export const settle = (server: TestServer) => server.runtime.coordinatorNotices.idle();
/** Every microtask queued so far has run: what a commit leads to, without waiting on a send held open. */
export const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
export async function tick(server: TestServer, ms = 0) {
  server.clock.advance(ms);
  server.runtime.coordinatorNotices.tick();
  await settle(server);
}
