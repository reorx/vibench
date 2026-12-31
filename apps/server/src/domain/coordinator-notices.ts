import { and, desc, eq, gte, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { entryOf } from '@vibench/connection/notice-entry';
import { API_VERSION } from '@vibench/connection/version';
import { crdNotices } from '@vibench/coordinator';
import type {
  Coordinators,
  NoticeRow,
  NoticeSettlement,
  QuestionNoticePayload,
  ReplyNoticePayload,
  ReviewNoticePayload,
  RouterNoticePayload,
} from '@vibench/coordinator';
import type { PushNoticeContent, PushNotices } from '@vibench/http';
import type { WebEventBus } from '../bus.ts';
import type { Db } from '../db/client.ts';
import { coordinatorNoticeDeliveries, projects, pushSubscriptions } from '../db/schema.ts';
import type { Logger } from '../logger.ts';
import type { NotificationSettingsService } from './notification-settings.ts';
import type { PageAlerts } from './page-alerts.ts';
import { type CoordinatorSend, fitCoordinatorNotice, type PushService } from './push.ts';

// A Coordinator's notices delivered to the open pages and by Web Push (kb/plans/coordinator/http-and-push.md
// 「通知」, 11b; kb/plans/2026-12-25-notification-sound/page-alerts.md); the only one that sends them. The package
// records each in the transaction that made it true (crd_notices); here, after its change notice or at a tick
// (after a restart, for a retry): whether it still holds (the package's check), the first time told to the open
// pages and one delivery row per subscription of now, both only of the accounts that want its type
// (notification-settings.ts), then each row due claimed for a minute and sent once. A subscription whose browser has
// a page that shows notices waits 3 seconds for the page to take it. Only a device connected now is told: what could
// not be sent by then is dropped, never sent later.
// A send's result is booked only while the row is still the claim it made: one that came
// back after its claim ran out, another having sent meanwhile, changes nothing. Sent at least once, maybe
// twice (a stop between the send and its booking): the push carries the same noticeId, topic and tag.

type CoordinatorNotice = Extract<PushNoticeContent, { kind: 'coordinator' }>;
type Delivery = typeof coordinatorNoticeDeliveries.$inferSelect;

/** How long a send may take before its row may be claimed again. */
const CLAIM_MS = 60_000;
/** A send that failed for now is tried once more, after this long. */
const RETRY_MS = 30_000;
/** How long an open page has to take a notice before its browser is sent a push of it. */
const PAGE_MS = 3_000;
/** Later than this after it was due, a notice or a send is dropped; a restart for an upgrade takes 20 to 30 s. */
const LATE_MS = 2 * 60_000;
/** Settled notices are deleted with their deliveries after a week, looked for every 10 minutes. */
const KEEP_MS = 7 * 24 * 60 * 60_000;
const PURGE_EVERY_MS = 10 * 60_000;

/** What a notice is called outside the package. */
const noticeKey = (notice: Pick<NoticeRow, 'coordinatorId' | 'id'>) => `${notice.coordinatorId}:${notice.id}`;
/** A send of the row is on its way. */
const underWay = (row: Delivery, at: string) => row.claimedUntil !== null && row.claimedUntil > at;
const pendingRow = (row: Delivery) =>
  and(
    eq(coordinatorNoticeDeliveries.coordinatorId, row.coordinatorId),
    eq(coordinatorNoticeDeliveries.noticeId, row.noticeId),
    eq(coordinatorNoticeDeliveries.subscriptionId, row.subscriptionId),
    eq(coordinatorNoticeDeliveries.state, 'pending'),
  );

export class CoordinatorNotices {
  private readonly db: Db;
  private readonly coordinators: Coordinators;
  private readonly push: PushService;
  private readonly bus: WebEventBus;
  private readonly pages: PageAlerts;
  private readonly settings: NotificationSettingsService;
  private readonly now: () => Date;
  private readonly logger: Logger;
  private readonly sending = new Set<Promise<void>>();
  /** When a notice was last seen waiting for the deputy, by its key: it is not late for that wait. */
  private readonly judged = new Map<string, number>();
  private scheduled = false;
  private halted = false;
  private closed = false;
  private purgedAt = 0;
  private detach?: () => void;

  constructor(
    db: Db,
    coordinators: Coordinators,
    push: PushService,
    bus: WebEventBus,
    pages: PageAlerts,
    settings: NotificationSettingsService,
    now: () => Date,
    logger: Logger,
  ) {
    this.db = db;
    this.coordinators = coordinators;
    this.push = push;
    this.bus = bus;
    this.pages = pages;
    this.settings = settings;
    this.now = now;
    this.logger = logger;
  }

  /** Whether the page behind this connection shows the notice, or plays its sound; it does so only when told yes. */
  claim(streamId: string, key: string): boolean {
    const show = this.pages.claim(streamId, key);
    if (show) this.kick();
    return show;
  }

  /** Runs after each change the package tells of: a new notice is handled right after its commit. */
  attach(): void {
    this.detach?.();
    this.detach = this.coordinators.onChange(() => this.kick());
  }

  /** The Server's tick: notices due a retry, those left by a restart; now and then, the old ones deleted. */
  tick(): void {
    this.run();
    this.purge();
  }

  /** Handles every notice not settled now; sends go on after it returns. */
  run(): void {
    if (this.halted || this.closed) return;
    for (const notice of this.coordinators.notices.open()) {
      try {
        this.handle(notice);
      } catch (error) {
        this.logger.error('a Coordinator notice could not be handled', {
          coordinatorId: notice.coordinatorId,
          noticeId: notice.id,
          error: String(error),
        });
      }
    }
  }

  /** Resolves once no send is in flight and no run is due (tests). */
  async idle(): Promise<void> {
    do {
      // What a commit queued (the package's change notice, then this run) comes first.
      await new Promise<void>((resolve) => setImmediate(resolve));
      await Promise.allSettled([...this.sending]);
    } while (this.sending.size > 0 || this.scheduled);
  }

  /** Stops as a crash would: no more runs, and the result of a send in flight is never booked. */
  halt(): void {
    this.halted = true;
  }

  /** Runs again after halt (a test that records notices it wants delivered later). */
  resume(): void {
    this.halted = false;
  }

  close(): void {
    this.closed = true;
    this.detach?.();
  }

  private kick(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      this.run();
    });
  }

  private handle(notice: NoticeRow): void {
    const now = this.now();
    const { coordinatorId, id } = notice;
    const key = noticeKey(notice);
    const check = this.coordinators.notices.check(coordinatorId, id, now);
    // Not even a retry: it says something else once the deputy is through.
    if (check === 'judging') {
      this.judged.set(key, now.getTime());
      return;
    }
    if (check !== 'live' && check !== 'hold') return this.settle(notice, check, now);
    let rows = this.deliveries(notice);
    const toldAt = this.pages.toldAt(key);
    if (rows.length === 0 && toldAt === undefined) {
      // Once told, a delayed report of earlier activity cannot put it on hold again.
      if (check === 'hold') return;
      if (this.late(notice, notice.createdAt, now)) return this.settle(notice, 'expired', now);
      const wantedBy = this.settings.wantedBy(notice.event);
      if (wantedBy.length === 0) return this.settle(notice, 'off', now);
      rows = this.tell(notice, wantedBy, now);
    }
    if (rows.length === 0) {
      // No subscription: only a page can show it.
      const shown = this.pages.shown(key);
      const since = toldAt === undefined ? 0 : now.getTime() - toldAt;
      if (!shown && this.pages.anyNotifies() && since < PAGE_MS) return;
      return this.settle(notice, shown ? 'delivered' : 'no_targets', now);
    }
    rows = rows.map((row) => this.closeUnsent(row, notice, now));
    if (rows.every((row) => row.state !== 'pending')) {
      const reached = rows.some((row) => row.state === 'sent') || this.pages.shown(key);
      return this.settle(notice, reached ? 'delivered' : 'no_targets', now);
    }
    const at = now.toISOString();
    const due = rows.filter((row) => row.state === 'pending' && row.nextAttemptAt <= at && !underWay(row, at));
    if (due.length === 0) return;
    const content = this.content(notice);
    for (const row of due) this.send(row, content, now);
  }

  private settle(notice: NoticeRow, as: NoticeSettlement, now: Date): void {
    this.judged.delete(noticeKey(notice));
    this.coordinators.notices.settle(notice.coordinatorId, notice.id, as, now);
  }

  /** Whether what was due then is not worth sending now; the wait for the deputy does not count. */
  private late(notice: NoticeRow, due: string, now: Date): boolean {
    const from = Math.max(Date.parse(due), this.judged.get(noticeKey(notice)) ?? 0);
    return now.getTime() - from > LATE_MS;
  }

  /** The first time it is due: one delivery row for each subscription these accounts have now, and their open pages told. */
  private tell(notice: NoticeRow, userIds: string[], now: Date): Delivery[] {
    const { coordinatorId, id } = notice;
    const key = noticeKey(notice);
    const targets = this.push.targets(userIds);
    if (targets.length > 0)
      this.db
        .insert(coordinatorNoticeDeliveries)
        .values(
          targets.map((target) => ({
            coordinatorId,
            noticeId: id,
            subscriptionId: target.id,
            revision: target.revision,
            state: 'pending' as const,
            attempts: 0,
            nextAttemptAt: new Date(now.getTime() + (this.pages.covers(target.id) ? PAGE_MS : 0)).toISOString(),
          })),
        )
        .onConflictDoNothing()
        .run();
    this.pages.tell(key);
    const event = { type: 'notice' as const, key, notice: fitCoordinatorNotice(this.content(notice)) };
    for (const userId of userIds) this.bus.publish([event], userId);
    return this.deliveries(notice);
  }

  /** A row waiting that needs no send any more, booked: its browser's page shows it, or it is too late for one. */
  private closeUnsent(row: Delivery, notice: NoticeRow, now: Date): Delivery {
    const at = now.toISOString();
    if (row.state !== 'pending' || underWay(row, at)) return row;
    const shown = this.pages.shown(noticeKey(notice), row.subscriptionId);
    if (!shown && !this.late(notice, row.nextAttemptAt, now)) return row;
    const result = { state: shown ? ('sent' as const) : ('skipped' as const), claimedUntil: null, settledAt: at };
    this.db.update(coordinatorNoticeDeliveries).set(result).where(pendingRow(row)).run();
    return { ...row, ...result };
  }

  private deliveries(notice: NoticeRow): Delivery[] {
    return this.db
      .select()
      .from(coordinatorNoticeDeliveries)
      .where(
        and(
          eq(coordinatorNoticeDeliveries.coordinatorId, notice.coordinatorId),
          eq(coordinatorNoticeDeliveries.noticeId, notice.id),
        ),
      )
      // In the order they were written (the subscriptions' order then); the key's subscription ID is random.
      .orderBy(sql`rowid`)
      .all();
  }

  /** Claims the row (only one not claimed, or whose claim ran out) and sends; books the result if still its claim. */
  private send(row: Delivery, content: CoordinatorNotice, now: Date): void {
    const at = now.toISOString();
    const claimedUntil = new Date(now.getTime() + CLAIM_MS).toISOString();
    const key = pendingRow(row);
    const claimed = this.db
      .update(coordinatorNoticeDeliveries)
      .set({ claimedUntil, attempts: row.attempts + 1 })
      .where(
        and(
          key,
          or(isNull(coordinatorNoticeDeliveries.claimedUntil), lte(coordinatorNoticeDeliveries.claimedUntil, at)),
        ),
      )
      .returning({ attempts: coordinatorNoticeDeliveries.attempts })
      .get();
    if (!claimed) return;
    this.pages.pushStarts(content.noticeId, row.subscriptionId);
    const sending = this.push
      .sendCoordinator({ id: row.subscriptionId, revision: row.revision }, content)
      .then((result) => {
        if (this.halted || this.closed) return;
        this.book(key, claimedUntil, claimed.attempts, result);
        this.kick();
      })
      .catch((error: unknown) => {
        this.logger.error('a Coordinator notice delivery could not be booked', {
          coordinatorId: row.coordinatorId,
          noticeId: row.noticeId,
          error: String(error),
        });
      });
    this.sending.add(sending);
    void sending.finally(() => this.sending.delete(sending));
  }

  private book(key: ReturnType<typeof and>, claimedUntil: string, attempts: number, sent: CoordinatorSend): void {
    const now = this.now();
    const mine = and(key, eq(coordinatorNoticeDeliveries.claimedUntil, claimedUntil));
    if (sent.result === 'retryable' && attempts === 1) {
      this.db
        .update(coordinatorNoticeDeliveries)
        .set({
          claimedUntil: null,
          lastStatus: sent.status,
          nextAttemptAt: new Date(now.getTime() + RETRY_MS).toISOString(),
        })
        .where(mine)
        .run();
      return;
    }
    const state = sent.result === 'retryable' ? 'rejected' : sent.result;
    this.db
      .update(coordinatorNoticeDeliveries)
      .set({ state, claimedUntil: null, lastStatus: sent.status, settledAt: now.toISOString() })
      .where(mine)
      .run();
  }

  /** This account's deliveries to this browser, including those claimed by a page. */
  sentNotices(userId: string, endpoint: string): PushNotices {
    const subscriptionId = this.push.idOf(userId, endpoint);
    if (!subscriptionId) return { notices: [] };
    const d = coordinatorNoticeDeliveries;
    const rows = this.db
      .select({ notice: crdNotices, hostId: pushSubscriptions.hostId })
      .from(d)
      .innerJoin(crdNotices, and(eq(crdNotices.coordinatorId, d.coordinatorId), eq(crdNotices.id, d.noticeId)))
      .innerJoin(pushSubscriptions, eq(pushSubscriptions.id, d.subscriptionId))
      .where(and(eq(d.subscriptionId, subscriptionId), eq(d.state, 'sent'), gte(d.settledAt, this.since())))
      .orderBy(desc(d.settledAt), desc(d.noticeId), desc(d.coordinatorId))
      .limit(100)
      .all();
    return {
      notices: rows.reverse().map(({ notice, hostId }) => ({
        key: noticeKey(notice),
        event: notice.event,
        entry: entryOf({ hostId, apiVersion: API_VERSION, notice: this.content(notice, true) }),
      })),
    };
  }

  /** Only log IDs and times from our own delivery, never the URL or any text sent by the browser. */
  openedOnReturn(userId: string, endpoint: string, key: string): void {
    const subscriptionId = this.push.idOf(userId, endpoint);
    if (!subscriptionId) return;
    const [coordinatorId, n] = key.split(':');
    const d = coordinatorNoticeDeliveries;
    const row = this.db
      .select({ sentAt: d.settledAt })
      .from(d)
      .where(
        and(
          eq(d.subscriptionId, subscriptionId),
          eq(d.coordinatorId, coordinatorId!),
          eq(d.noticeId, Number(n)),
          eq(d.state, 'sent'),
          gte(d.settledAt, this.since()),
        ),
      )
      .get();
    if (row) this.logger.info('opened notice on return', { noticeId: key, subscriptionId, sentAt: row.sentAt });
  }

  private since(): string {
    return new Date(this.now().getTime() - 24 * 60 * 60_000).toISOString();
  }

  private label(coordinator: ReturnType<Coordinators['get']>) {
    const project =
      coordinator &&
      this.db.select({ name: projects.name }).from(projects).where(eq(projects.id, coordinator.hostTag)).get();
    return { title: coordinator?.title ?? null, project: project?.name };
  }

  private content(notice: NoticeRow, entryOnly = false): CoordinatorNotice {
    // Building the click entry needs no coordinator or project reads.
    const coordinator = entryOnly ? null : this.coordinators.get(notice.coordinatorId);
    const label = this.label(coordinator);
    const base = {
      kind: 'coordinator' as const,
      noticeId: noticeKey(notice),
      coordinator: { id: notice.coordinatorId, ...label },
      ref: notice.ref,
      occurrence: notice.occurrence,
    };
    switch (notice.event) {
      case 'question_reminder':
      case 'question': {
        const payload = notice.payload as QuestionNoticePayload;
        return {
          ...base,
          event: notice.event,
          text: payload.question,
          question: {
            across: payload.across
              ? {
                  coordinators: payload.across.coordinators,
                  top: payload.across.top.map(({ coordinatorId, things }) => ({
                    ...(entryOnly || coordinatorId === notice.coordinatorId
                      ? label
                      : this.label(this.coordinators.get(coordinatorId))),
                    things,
                  })),
                }
              : null,
            forWorker: payload.forWorker,
            count: payload.count ?? 1,
            files: payload.files ?? 0,
            filesKind: payload.filesKind ?? null,
            askedEntry: payload.askedEntry,
            waitedMinutes: payload.waitedMs === undefined ? null : Math.floor(payload.waitedMs / 60_000),
          },
        };
      }
      case 'review': {
        const { artifacts, kind } = notice.payload as ReviewNoticePayload;
        const { id, title, forUser } = artifacts[0]!;
        return {
          ...base,
          event: 'review',
          text: title,
          review: { kind: kind ?? null, count: artifacts.length, artifact: id, forUser },
        };
      }
      case 'reply': {
        const payload = notice.payload as ReplyNoticePayload;
        return { ...base, event: 'reply', text: payload.text, reply: { why: payload.why, worker: payload.worker } };
      }
      case 'flag':
        return { ...base, event: 'flag', text: (notice.payload as { title: string }).title };
      case 'router_stopped': {
        const payload = notice.payload as RouterNoticePayload;
        const error = coordinator?.routerReason?.error ?? '';
        return {
          ...base,
          event: 'router_stopped',
          text: error.split('\n').find((line) => line.trim() !== '') ?? '',
          router: { code: payload.code, waiting: coordinator?.routerState === 'waiting' },
        };
      }
    }
  }

  /**
   * Every 10 minutes: the notices settled a week ago go (a Coordinator's latest stays, so no number comes
   * again), with their deliveries in the same transaction: a stop half way leaves no delivery of a notice gone.
   */
  private purge(): void {
    if (this.halted || this.closed) return;
    const now = this.now().getTime();
    if (now - this.purgedAt < PURGE_EVERY_MS) return;
    this.purgedAt = now;
    this.coordinators.notices.purge(new Date(now - KEEP_MS), (tx, gone) => {
      for (const coordinatorId of new Set(gone.map((notice) => notice.coordinatorId)))
        tx.delete(coordinatorNoticeDeliveries)
          .where(
            and(
              eq(coordinatorNoticeDeliveries.coordinatorId, coordinatorId),
              inArray(
                coordinatorNoticeDeliveries.noticeId,
                gone.filter((notice) => notice.coordinatorId === coordinatorId).map((notice) => notice.id),
              ),
            ),
          )
          .run();
    });
  }
}
