import { attentionForPush, markAttentionPushed } from './issue-sessions/runs.ts';
import { createHash } from 'node:crypto';
import { and, asc, eq, inArray, lt, ne } from 'drizzle-orm';
import webPush from 'web-push';
import type { RequestOptions, PushSubscription } from 'web-push';
import { declarativePush, PUSH_PAYLOAD_LIMIT } from '@vibench/connection/push';
import { API_VERSION } from '@vibench/connection/version';
import type {
  Issue,
  PushDeliveryScope,
  PushNotice,
  PushNoticeContent,
  PushSettings,
  PushSubscribeInput,
  PushSubscriptionView,
} from '@vibench/http';
import { rpOf } from '../auth/ingress.ts';
import type { PasskeyScope } from '../auth/service.ts';
import type { WebEventBus } from '../bus.ts';
import type { Config } from '../config.ts';
import type { Db, Tx } from '../db/client.ts';
import { devices, passkeys, pushSubscriptions, pushVapidKeys, submissions } from '../db/schema.ts';
import { AppError } from '../errors.ts';
import { newId } from '../ids.ts';
import type { Logger } from '../logger.ts';
import type { HerdrNotice } from './herdr.ts';
import { listWorkbench } from './issue-views/workbench.ts';

export type PushSender = (
  subscription: PushSubscription,
  payload: string,
  options: RequestOptions & { vapidDetails: NonNullable<RequestOptions['vapidDetails']> },
) => Promise<unknown>;
export const webPushSender: PushSender = (subscription, payload, options) =>
  webPush.sendNotification(subscription, payload, options);
type Subscription = typeof pushSubscriptions.$inferSelect;
type Delivery = { ok: true } | { ok: false; gone: boolean; message: string };
/** One send's outcome: accepted, or the push service's status (undefined: no answer, a timeout). */
type Posted = { ok: true } | { ok: false; status: number | undefined };
type CoordinatorNotice = Extract<PushNoticeContent, { kind: 'coordinator' }>;
/** A subscription as one send is for: which, at which revision; never the keys or the owner. */
export interface PushTarget {
  id: string;
  revision: number;
}
/**
 * What one send of a Coordinator's notice came to (11b): the push service took it; nothing was sent (the
 * subscription gone, revoked, renewed, or the service says it does not exist: 404, 410); the service refused it
 * (another 4xx); worth trying again (no status, a timeout, 429, 5xx). status: the service's, when it answered.
 */
export interface CoordinatorSend {
  result: 'sent' | 'skipped' | 'rejected' | 'retryable';
  status: number | null;
}
type Attention = Extract<PushNoticeContent, { kind: 'attention' }>;
type Task = PushTarget;

/**
 * Who a subscription belongs to, worked out from the trusted entrance and the login only; nothing
 * the request body says counts. Hosted: a device channel's passkey login, for the current host ID.
 */
export type PushOwner =
  | { userId: string; scope: 'local' }
  | { userId: string; scope: 'hosted'; passkeyId: string; hostId: string };

function allowedPushEndpoint(value: string): boolean {
  const url = URL.parse(value);
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) return false;
  const host = url.hostname;
  return (
    host.endsWith('.push.apple.com') ||
    host === 'fcm.googleapis.com' ||
    host === 'updates.push.services.mozilla.com' ||
    host.endsWith('.notify.windows.com')
  );
}

/** The push service keeps one pending message per topic: one per issue or herdr pane, apart for every entrance and host. */
export function pushTopic(scope: PushDeliveryScope, hostId: string | null, key: string): string {
  return createHash('sha256')
    .update(`vibench-push-topic-v1\0${scope}\0${hostId ?? 'local'}\0${key}`, 'utf8')
    .digest('base64url')
    .slice(0, 32);
}

function envelope(row: Subscription, notice: PushNoticeContent): PushNotice {
  return { apiVersion: API_VERSION, hostId: row.deliveryScope === 'hosted' ? row.hostId : null, notice };
}

/** A host ID is always this long, so the hosted shell is the larger one and the budget holds for both. */
const LONGEST_SHELL: Pick<PushNotice, 'apiVersion' | 'hostId'> = {
  apiVersion: API_VERSION,
  hostId: 'rh_' + 'x'.repeat(43),
};
const fits = (notice: PushNoticeContent) =>
  Buffer.byteLength(JSON.stringify({ ...LONGEST_SHELL, notice })) <= PUSH_PAYLOAD_LIMIT;

function view(row: Subscription, current: boolean): PushSubscriptionView {
  return {
    id: row.id,
    name: row.name,
    endpoint: row.endpoint,
    createdAt: row.createdAt,
    lastSuccessAt: row.lastSuccessAt,
    lastFailureAt: row.lastFailureAt,
    lastFailure: row.lastFailure,
    deliveryScope: row.deliveryScope,
    hostId: row.hostId,
    requiresReenable: !current,
    goneAt: row.goneAt,
  };
}
/** How long a subscription the push service says is gone stays on the list, for the user to see. */
const KEEP_GONE_MS = 30 * 24 * 60 * 60_000;
const short = (text: string, max = 200) => [...text].slice(0, max).join('');
const firstLine = (text: string | null | undefined) =>
  text == null ? null : short(text.split('\n').find((line) => line.trim() !== '') ?? '');

/** Only the fields the current reason displays cross the push service. Budget is the final envelope, JSON escaping included. */
function noticeFor(tx: Tx, id: string, now: Date): Attention | null {
  const workbench = listWorkbench(tx, now, { issueIds: [id] });
  const card = workbench.cards[0];
  if (!card) return null;
  const { issue, glance } = card;
  const { attention, session, errorText } = issue.run;
  if (!attention) return null;
  const reason = attention.reason;
  const notice: Attention = {
    kind: 'attention',
    projectName: short(workbench.projects.find((p) => p.id === issue.projectId)?.name ?? ''),
    issue: {
      id: issue.id,
      number: issue.number,
      title: short(issue.title),
      attention: {
        ...attention,
        note: reason === 'resume_needed' ? firstLine(attention.note) : null,
      },
      errorText:
        reason === 'error'
          ? firstLine(errorText ?? session?.errorDetail ?? session?.errorMessage)
          // Why the server's own resume was refused, when it was (its note is then the startError's code).
          : reason === 'resume_needed' ? firstLine(errorText)
          : null,
      session: session
        ? {
            errorMessage: null,
            errorDetail: null,
            usageLimit:
              reason === 'usage_limit' && session.usageLimit
                ? { ...session.usageLimit, window: firstLine(session.usageLimit.window) }
                : null,
            verification:
              (reason === 'verification_passed' || reason === 'verification_failed' || reason === 'verification_needs_user' || reason === 'merge_needs_user') && session.verification
                ? { number: session.verification.number, confirmCount: tx.select({ items: submissions.confirmItems }).from(submissions).where(and(eq(submissions.issueId, issue.id), eq(submissions.kind, 'verification'), eq(submissions.number, session.verification.number))).get()?.items?.length ?? 0 }
                : null,
            // A resume refused on the session's device names it, and its agent for a timeout.
            deviceName:
              reason === 'resume_needed'
                ? short(tx.select({ name: devices.name }).from(devices).where(eq(devices.id, session.deviceId)).get()?.name ?? '', 64) || null
                : null,
            agent: reason === 'resume_needed' ? session.agent : null,
          }
        : null,
    },
    glance: {},
  };
  if (reason === 'question' && glance.question)
    notice.glance.question = { ...glance.question, first: short(glance.question.first) };
  if (reason === 'plan' && glance.plan)
    notice.glance.plan = { ...glance.plan, title: glance.plan.title === null ? null : short(glance.plan.title) };
  if ((reason === 'turn_end' || reason === 'verification_missing') && glance.lastText)
    notice.glance.lastText = { ...glance.lastText, excerpt: short(glance.lastText.excerpt, 300) };
  // Four-byte Unicode and JSON control escapes can exceed the budget even after character caps.
  while (!fits(notice)) {
    notice.projectName = short(notice.projectName, Math.floor([...notice.projectName].length / 2));
    notice.issue.title = short(notice.issue.title, Math.floor([...notice.issue.title].length / 2));
    if (notice.glance.question)
      notice.glance.question.first = short(
        notice.glance.question.first,
        Math.floor([...notice.glance.question.first].length / 2),
      );
    if (notice.glance.plan?.title)
      notice.glance.plan.title = short(notice.glance.plan.title, Math.floor([...notice.glance.plan.title].length / 2));
    if (notice.glance.lastText)
      notice.glance.lastText.excerpt = short(
        notice.glance.lastText.excerpt,
        Math.floor([...notice.glance.lastText.excerpt].length / 2),
      );
    if (notice.issue.errorText)
      notice.issue.errorText = short(notice.issue.errorText, Math.floor([...notice.issue.errorText].length / 2));

  }
  return notice;
}

/** Bound all display fields before delivery; IDs stay intact for the notification target. */
function herdrNotice(input: HerdrNotice): HerdrNotice {
  const notice: HerdrNotice = {
    ...input, device: { ...input.device, name: short(input.device.name) },
    agent: { ...input.agent, kind: short(input.agent.kind), name: input.agent.name === null ? null : short(input.agent.name),
      workspace: short(input.agent.workspace), tab: short(input.agent.tab) },
  };
  while (!fits(notice)) {
    const shrink = (text: string) => short(text, Math.floor([...text].length / 2));
    const before = JSON.stringify(notice);
    notice.device.name = shrink(notice.device.name);
    notice.agent.kind = shrink(notice.agent.kind);
    notice.agent.name = notice.agent.name === null ? null : shrink(notice.agent.name);
    notice.agent.workspace = shrink(notice.agent.workspace);
    notice.agent.tab = shrink(notice.agent.tab);
    // IDs come from an open-string protocol. Impossible routing IDs must fail closed instead of looping.
    if (JSON.stringify(notice) === before) throw new Error('herdr notification identifiers exceed budget');
  }
  return notice;
}

/** A Coordinator's title, at most this many characters in a push. */
const COORDINATOR_TITLE = 80;

/**
 * A Coordinator's notice cut to fit the longest envelope (11b「通知」): the title to 80 characters, then the
 * text to as many characters as fit; whole characters only. IDs are never cut: if even an empty text does not
 * fit, it throws.
 */
export function fitCoordinatorNotice(input: CoordinatorNotice): CoordinatorNotice {
  const title = input.coordinator.title === null ? null : short(input.coordinator.title, COORDINATOR_TITLE);
  const notice: CoordinatorNotice = { ...input, coordinator: { ...input.coordinator, title } };
  const across = input.question?.across;
  if (input.question && across) {
    const top = across.top.map((row) => ({
      ...row,
      title: row.title === null ? null : short(row.title, COORDINATOR_TITLE),
      ...(row.project && { project: short(row.project, COORDINATOR_TITLE) }),
    }));
    notice.question = { ...input.question, across: { ...across, top } };
  }
  if (fits(notice)) return notice;
  if (notice.coordinator.project) notice.coordinator.project = short(notice.coordinator.project, COORDINATOR_TITLE);
  const chars = [...input.text];
  const cut = (n: number): CoordinatorNotice => ({ ...notice, text: chars.slice(0, n).join('') });
  // Six long strings with JSON escapes can exceed the budget even before adding text.
  if (notice.question?.across && !fits(cut(0))) {
    delete notice.coordinator.project;
    for (const row of notice.question.across.top) delete row.project;
  }
  if (!fits(cut(0))) throw new Error('coordinator notification identifiers exceed budget');
  // The longest that fits: fits(cut(low)) holds, fits(cut(high)) does not.
  let low = 0;
  let high = chars.length;
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (fits(cut(middle))) low = middle;
    else high = middle;
  }
  return cut(low);
}

/**
 * Bus callbacks and delivery are error boundaries: a failed notification must never fail a business event.
 * Every attempt, the first and the retry, reads the subscription again and sends only while it is the
 * same revision and its owner still holds: a local one always, a hosted one while its host ID and
 * passkey are the current ones.
 */
export class PushService {
  private detach?: () => void;
  private closed = false;
  /** Pending retries, by the subscription they are for. */
  private readonly retries = new Map<ReturnType<typeof setTimeout>, string>();
  private readonly pending = new Set<Promise<unknown>>();
  private readonly db: Db;
  private readonly config: Config;
  private readonly now: () => Date;
  private readonly logger: Logger;
  private readonly sender: PushSender;
  private readonly scope: () => PasskeyScope | null;
  constructor(
    db: Db,
    config: Config,
    now: () => Date,
    logger: Logger,
    sender: PushSender,
    scope: () => PasskeyScope | null,
  ) {
    this.db = db;
    this.config = config;
    this.now = now;
    this.logger = logger;
    this.sender = sender;
    this.scope = scope;
  }

  settings(userId: string): PushSettings {
    const cutoff = new Date(this.now().getTime() - KEEP_GONE_MS).toISOString();
    this.db.delete(pushSubscriptions).where(lt(pushSubscriptions.goneAt, cutoff)).run();
    return {
      publicKey: this.keys().publicKey,
      subscriptions: this.db
        .select()
        .from(pushSubscriptions)
        .where(eq(pushSubscriptions.userId, userId))
        .orderBy(asc(pushSubscriptions.createdAt), asc(pushSubscriptions.id))
        .all()
        .map((row) => view(row, this.current(row))),
    };
  }
  /**
   * The same endpoint under the same owner only takes new keys (a new revision); under any other
   * owner it is refused, so a subscription is never moved to another passkey, host or entrance.
   */
  /**
   * `creating` runs in the transaction only when the endpoint is new here, before the row is written;
   * it may throw. Handing in the keys of a subscription this owner already has never reaches it.
   */
  async subscribe(owner: PushOwner, input: PushSubscribeInput, creating: () => void = () => {}): Promise<PushSubscriptionView> {
    if (!allowedPushEndpoint(input.endpoint))
      throw new AppError(400, 'push_endpoint_not_allowed', '不支持这个推送服务');
    const passkeyId = owner.scope === 'hosted' ? owner.passkeyId : null;
    const hostId = owner.scope === 'hosted' ? owner.hostId : null;
    const at = this.now().toISOString();
    const { row, created } = this.db.transaction((tx) => {
      // The login was checked before the body was read; since then its passkey may have been deleted, or
      // the host may have changed identity (security review P-1). Only a passkey made for this very host
      // ID and the current scope opens a hosted subscription: none is written that could never be sent.
      if (passkeyId) {
        const passkey = tx
          .select({ rpId: passkeys.rpId, hostId: passkeys.hostId })
          .from(passkeys)
          .where(eq(passkeys.id, passkeyId))
          .get();
        const scope = this.scope();
        if (!passkey || !scope || passkey.hostId !== hostId || scope.hostId !== hostId || passkey.rpId !== scope.rpId)
          throw new AppError(401, 'unauthorized', '请先登录');
      }
      const old = tx.select().from(pushSubscriptions).where(eq(pushSubscriptions.endpoint, input.endpoint)).get();
      if (!old) {
        creating();
        const row = tx
          .insert(pushSubscriptions)
          .values({
            id: newId('psub'),
            userId: owner.userId,
            endpoint: input.endpoint,
            ...input.keys,
            name: input.name,
            createdAt: at,
            updatedAt: at,
            deliveryScope: owner.scope,
            hostId,
            passkeyId,
            authorizationRevision: 1,
          })
          .returning()
          .get()!;
        return { row, created: true };
      }
      if (old.userId !== owner.userId) throw new AppError(409, 'push_subscription_exists', '这个订阅已属于其他账号');
      if (old.deliveryScope !== owner.scope || old.hostId !== hostId || old.passkeyId !== passkeyId)
        throw new AppError(
          409,
          'push_subscription_scope_mismatch',
          '这个浏览器的通知是用别的登录方式或别的通行密钥开启的，先在这台设备上关掉通知再重新开启',
        );
      if (old.p256dh === input.keys.p256dh && old.auth === input.keys.auth && old.goneAt === null)
        return { row: old, created: false };
      const row = tx
        .update(pushSubscriptions)
        .set({ ...input.keys, authorizationRevision: old.authorizationRevision + 1, updatedAt: at, goneAt: null })
        .where(eq(pushSubscriptions.id, old.id))
        .returning()
        .get()!;
      return { row, created: false };
    });
    if (!created) return view(row, this.current(row));
    const result = await this.deliver(task(row), { kind: 'enabled' });
    const current = this.find(row.id);
    return current
      ? view(current, this.current(current))
      : view({ ...row, lastFailureAt: at, lastFailure: result.ok ? null : result.message }, false);
  }
  rename(userId: string, id: string, name: string): PushSubscriptionView {
    this.require(userId, id);
    const row = this.db
      .update(pushSubscriptions)
      .set({ name, updatedAt: this.now().toISOString() })
      .where(eq(pushSubscriptions.id, id))
      .returning()
      .get()!;
    return view(row, this.current(row));
  }
  remove(userId: string, id: string): void {
    const removed = this.db
      .delete(pushSubscriptions)
      .where(and(eq(pushSubscriptions.id, id), eq(pushSubscriptions.userId, userId)))
      .returning({ id: pushSubscriptions.id })
      .all();
    this.cancel(removed.map((row) => row.id));
  }
  async test(userId: string, id: string): Promise<PushSubscriptionView> {
    const row = this.require(userId, id);
    if (!this.current(row))
      throw new AppError(409, 'push_reenable_required', '这台设备的通知已失效，要在它上面重新开启');
    const result = await this.deliver(task(row), { kind: 'test' });
    if (!result.ok)
      throw new AppError(result.gone ? 410 : 502, result.gone ? 'push_gone' : 'push_failed', result.message);
    const current = this.require(userId, id);
    return view(current, this.current(current));
  }
  /** Retries still waiting for these subscriptions are dropped; called after the rows are gone. */
  cancel(ids: readonly string[]): void {
    for (const [timer, id] of this.retries) {
      if (!ids.includes(id)) continue;
      clearTimeout(timer);
      this.retries.delete(timer);
    }
  }
  /** After leave or join: hosted subscriptions made for any other host ID go, with their retries. */
  hostChanged(hostId: string | null): void {
    const removed = this.db
      .delete(pushSubscriptions)
      .where(
        and(eq(pushSubscriptions.deliveryScope, 'hosted'), hostId ? ne(pushSubscriptions.hostId, hostId) : undefined),
      )
      .returning({ id: pushSubscriptions.id })
      .all();
    this.cancel(removed.map((row) => row.id));
  }
  attach(bus: WebEventBus): void {
    this.detach?.();
    this.detach = bus.subscribe((event) => {
      if (event.type !== 'issue.updated' || this.closed) return;
      try {
        this.consider(event.issue);
      } catch {
        this.logger.warn('push consideration failed', { issueId: event.issue.id });
      }
    });
  }
  /** A directory notification is an error boundary just like an Issue bus callback. */
  notifyHerdr(input: HerdrNotice): void {
    if (this.closed) return;
    try {
      const notice = herdrNotice(input);
      for (const row of this.db.select().from(pushSubscriptions).all())
        if (this.current(row)) void this.deliver(task(row), notice);
    } catch {
      this.logger.warn('herdr push consideration failed', { deviceId: input.device.id, paneId: input.agent.paneId });
    }
  }

  /** The user's subscription at this address, as an open page names the one its browser holds. */
  idOf(userId: string, endpoint: string): string | null {
    const row = this.db
      .select({ id: pushSubscriptions.id })
      .from(pushSubscriptions)
      .where(and(eq(pushSubscriptions.endpoint, endpoint), eq(pushSubscriptions.userId, userId)))
      .get();
    return row?.id ?? null;
  }
  /** The subscriptions of these accounts a notice is for now: each one whose owner still holds. */
  targets(userIds: string[]): PushTarget[] {
    return this.db
      .select()
      .from(pushSubscriptions)
      .where(inArray(pushSubscriptions.userId, userIds))
      .orderBy(asc(pushSubscriptions.createdAt), asc(pushSubscriptions.id))
      .all()
      .filter((row) => this.current(row))
      .map(task);
  }
  /**
   * One send of a Coordinator's notice to one subscription (11b): no retry of its own, the result handed back
   * for the caller's bookkeeping. close() waits for it.
   */
  sendCoordinator(target: PushTarget, notice: CoordinatorNotice): Promise<CoordinatorSend> {
    const running = this.sendOnce(target, notice).catch((): CoordinatorSend => {
      this.logger.warn('push delivery bookkeeping failed', { subscriptionId: target.id });
      return { result: 'retryable', status: null };
    });
    this.pending.add(running);
    void running.finally(() => this.pending.delete(running));
    return running;
  }

  /** wait: false only for a crash in tests: sends in flight are left to end on their own. */
  async close({ wait = true }: { wait?: boolean } = {}): Promise<void> {
    this.closed = true;
    this.detach?.();
    for (const timer of this.retries.keys()) clearTimeout(timer);
    this.retries.clear();
    if (wait) await Promise.allSettled([...this.pending]);
  }
  private find(id: string): Subscription | undefined {
    return this.db.select().from(pushSubscriptions).where(eq(pushSubscriptions.id, id)).get();
  }
  private require(userId: string, id: string): Subscription {
    const row = this.db
      .select()
      .from(pushSubscriptions)
      .where(and(eq(pushSubscriptions.id, id), eq(pushSubscriptions.userId, userId)))
      .get();
    if (!row) throw new AppError(404, 'push_subscription_not_found', '通知设备不存在');
    return row;
  }
  /**
   * Whether it is sent to: not gone at the push service, and its owner still holds: hosted ones only for the current
   * host ID and a passkey of the current RP.
   */
  private current(row: Subscription): boolean {
    if (row.goneAt !== null) return false;
    if (row.deliveryScope === 'local') return true;
    const scope = this.scope();
    if (!scope || !row.passkeyId || row.hostId !== scope.hostId) return false;
    const passkey = this.db
      .select({ rpId: passkeys.rpId, hostId: passkeys.hostId })
      .from(passkeys)
      .where(eq(passkeys.id, row.passkeyId))
      .get();
    return passkey?.rpId === scope.rpId && passkey.hostId === scope.hostId;
  }
  private keys() {
    const existing = this.db.select().from(pushVapidKeys).where(eq(pushVapidKeys.id, 'default')).get();
    if (existing) return existing;
    return this.db
      .insert(pushVapidKeys)
      .values({ id: 'default', ...webPush.generateVAPIDKeys(), createdAt: this.now().toISOString() })
      .returning()
      .get()!;
  }
  private consider(issue: Issue): void {
    const { attention } = issue.run;
    if (
      !attention ||
      ['interrupted', 'reopened', 'merge_ready'].includes(attention.reason) ||
      ['draft', 'done', 'cancelled'].includes(issue.run.status)
    )
      return;
    const notice = this.db.transaction((tx) => {
      const row = attentionForPush(tx, issue.id);
      if (
        !row ||
        row.since !== attention.since ||
        row.pushedSince === attention.since ||
        ['draft', 'done', 'cancelled'].includes(row.status) ||
        !row.reason ||
        ['interrupted', 'reopened', 'merge_ready'].includes(row.reason)
      )
        return null;
      const notice = noticeFor(tx, issue.id, this.now());
      if (!notice) return null;
      markAttentionPushed(tx, issue.id, attention.since);
      return notice;
    });
    if (notice)
      for (const row of this.db.select().from(pushSubscriptions).all())
        if (this.current(row)) void this.deliver(task(row), notice);
  }
  private deliver(target: Task, notice: PushNoticeContent, retry = true): Promise<Delivery> {
    const running = this.attempt(target, notice, retry).catch((): Delivery => {
      this.logger.warn('push delivery bookkeeping failed', { subscriptionId: target.id });
      return { ok: false, gone: false, message: '通知发送失败' };
    });
    this.pending.add(running);
    void running.finally(() => this.pending.delete(running));
    return running;
  }
  private async attempt(target: Task, notice: PushNoticeContent, retry: boolean): Promise<Delivery> {
    const row = this.closed ? undefined : this.find(target.id);
    if (!row || row.authorizationRevision !== target.revision || !this.current(row))
      return { ok: false, gone: true, message: '订阅已移除' };
    const payload = envelope(row, notice);
    if (Buffer.byteLength(JSON.stringify(payload)) > PUSH_PAYLOAD_LIMIT) {
      this.logger.warn('push payload over budget', { subscriptionId: row.id, kind: notice.kind });
      return { ok: false, gone: false, message: '通知内容过长' };
    }
    const posted = await this.post(row, payload);
    if (posted.ok) return { ok: true };
    const { status } = posted;
    const gone = status === 404 || status === 410;
    if (!gone && retry && !this.closed && (!status || status === 429 || status >= 500)) this.retryLater(task(row), notice);
    return { ok: false, gone, message: failureText(status) };
  }
  private async sendOnce(target: PushTarget, input: CoordinatorNotice): Promise<CoordinatorSend> {
    if (this.closed) return { result: 'retryable', status: null };
    const row = this.find(target.id);
    if (!row || row.authorizationRevision !== target.revision || !this.current(row)) return { result: 'skipped', status: null };
    const notice = fitCoordinatorNotice(input);
    const posted = await this.post(row, envelope(row, notice));
    if (posted.ok) return { result: 'sent', status: null };
    const status = posted.status ?? null;
    if (status === 404 || status === 410) return { result: 'skipped', status };
    if (status === null || status === 429 || status >= 500) return { result: 'retryable', status };
    return { result: 'rejected', status };
  }
  /**
   * Sends once and keeps its mark on the subscription (the revision it was for only): the last success or
   * failure; one the push service says does not exist (404, 410) stays as gone, and is sent nothing more.
   * TTL 0: only a device connected now gets it; the push service keeps nothing for later.
   */
  private async post(row: Subscription, message: PushNotice): Promise<Posted> {
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      const keys = this.keys();
      const origin = row.deliveryScope === 'hosted' ? rpOf(this.config)?.origin : this.config.webOrigin;
      const apple = origin && new URL(row.endpoint).hostname.endsWith('.push.apple.com');
      const payload = JSON.stringify(apple ? declarativePush(message, origin) : message);
      const sending = this.sender({ endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } }, payload, {
        vapidDetails: {
          publicKey: keys.publicKey,
          privateKey: keys.privateKey,
          subject: this.config.pushSubject ?? this.config.webOrigin ?? 'mailto:vibench@example.com',
        },
        TTL: 0,
        urgency: 'high',
        topic: topicOf(row, message.notice),
        timeout: 10_000,
        proxy: this.config.pushProxy,
        contentEncoding: 'aes128gcm',
      });
      await Promise.race([
        sending,
        new Promise<never>((_, reject) => {
          deadline = setTimeout(() => reject(new Error('push deadline')), 10_000);
        }),
      ]);
      this.db.update(pushSubscriptions).set({ lastSuccessAt: this.now().toISOString() }).where(sameRevision(row)).run();
      return { ok: true };
    } catch (error) {
      const status =
        error && typeof error === 'object' && 'statusCode' in error && typeof error.statusCode === 'number'
          ? error.statusCode
          : undefined;
      const message = failureText(status);
      if (status === 404 || status === 410)
        this.cancel(
          this.db
            .update(pushSubscriptions)
            .set({ goneAt: this.now().toISOString() })
            .where(sameRevision(row))
            .returning({ id: pushSubscriptions.id })
            .all()
            .map((gone) => gone.id),
        );
      else
        this.db
          .update(pushSubscriptions)
          .set({ lastFailureAt: this.now().toISOString(), lastFailure: message })
          .where(sameRevision(row))
          .run();
      this.logger.warn('push delivery failed', {
        host: new URL(row.endpoint).hostname,
        reason: message,
        ...(status === 404 || status === 410
          ? { subscriptionId: row.id, createdAt: row.createdAt, lastSuccessAt: row.lastSuccessAt }
          : {}),
      });
      return { ok: false, status };
    } finally {
      if (deadline) clearTimeout(deadline);
    }
  }
  private retryLater(target: Task, notice: PushNoticeContent): void {
    const timer = setTimeout(() => {
      this.retries.delete(timer);
      if (!this.closed) void this.deliver(target, notice, false);
    }, 30_000);
    timer.unref();
    this.retries.set(timer, target.id);
  }
}

function task(row: Subscription): Task {
  return { id: row.id, revision: row.authorizationRevision };
}

const failureText = (status: number | undefined) => (status ? `HTTP ${status}` : '连接失败或超时');

/**
 * The push service keeps one pending message per topic: an Issue, a herdr pane, the same thing of a
 * Coordinator (one reminder across all groups, separate from the original Questions).
 */
function topicOf(row: Subscription, notice: PushNoticeContent): string | undefined {
  if (notice.kind === 'attention') return pushTopic(row.deliveryScope, row.hostId, notice.issue.id);
  if (notice.kind === 'herdr') return pushTopic(row.deliveryScope, row.hostId, `herdr:${notice.device.id}:${notice.agent.paneId}`);
  if (notice.kind === 'coordinator') {
    const key =
      notice.event === 'question_reminder'
        ? 'crd:question_reminder'
        : `crd:${notice.coordinator.id}:${notice.event}:${notice.ref}`;
    return pushTopic(row.deliveryScope, row.hostId, key);
  }
  return undefined;
}

/** Results of a send only touch the revision it was for: a late failure never removes renewed keys. */
function sameRevision(row: Subscription) {
  return and(eq(pushSubscriptions.id, row.id), eq(pushSubscriptions.authorizationRevision, row.authorizationRevision));
}
