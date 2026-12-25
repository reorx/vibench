import { and, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import type {
  Coordinators,
  NoticeRow,
  QuestionNoticePayload,
  ReplyNoticePayload,
  ReviewNoticePayload,
  RouterNoticePayload,
} from '@vibench/coordinator';
import type { PushNoticeContent } from '@vibench/http';
import type { Db } from '../db/client.ts';
import { coordinatorNoticeDeliveries } from '../db/schema.ts';
import type { Logger } from '../logger.ts';
import type { CoordinatorSend, PushService } from './push.ts';

// A Coordinator's notices delivered by Web Push (kb/plans/coordinator/http-and-push.md「通知」, 11b); the only
// one that sends them. The package records each in the transaction that made it true (crd_notices); here,
// after its change notice or at a tick (after a restart, for a retry): whether it still holds (the package's
// check), the first time one delivery row per subscription of now, then each row due claimed for a minute
// and sent once. A send's result is booked only while the row is still the claim it made: one that came
// back after its claim ran out, another having sent meanwhile, changes nothing. Sent at least once, maybe
// twice (a stop between the send and its booking): the push carries the same noticeId, topic and tag.

type CoordinatorNotice = Extract<PushNoticeContent, { kind: 'coordinator' }>;
type Delivery = typeof coordinatorNoticeDeliveries.$inferSelect;

/** How long a send may take before its row may be claimed again. */
const CLAIM_MS = 60_000;
/** After the n-th failure for now: 30 s, 2 min, 10 min, then every 30 min until the notice holds no more. */
const BACKOFF_MS = [30_000, 2 * 60_000, 10 * 60_000, 30 * 60_000];
/** Settled notices are deleted with their deliveries after a week, looked for every 10 minutes. */
const KEEP_MS = 7 * 24 * 60 * 60_000;
const PURGE_EVERY_MS = 10 * 60_000;

export class CoordinatorNotices {
  private readonly db: Db;
  private readonly coordinators: Coordinators;
  private readonly push: PushService;
  private readonly now: () => Date;
  private readonly logger: Logger;
  private readonly sending = new Set<Promise<void>>();
  private scheduled = false;
  private halted = false;
  private closed = false;
  private purgedAt = 0;
  private detach?: () => void;

  constructor(db: Db, coordinators: Coordinators, push: PushService, now: () => Date, logger: Logger) {
    this.db = db;
    this.coordinators = coordinators;
    this.push = push;
    this.now = now;
    this.logger = logger;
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
    const check = this.coordinators.notices.check(coordinatorId, id, now);
    // Not even a retry: it says something else once the deputy is through.
    if (check === 'judging') return;
    if (check !== 'live' && check !== 'hold') {
      this.coordinators.notices.settle(coordinatorId, id, check, now);
      return;
    }
    let rows = this.deliveries(notice);
    // Once a send started, a delayed report of earlier activity cannot put retries on hold.
    if (check === 'hold' && !rows.length) return;
    if (rows.length === 0) {
      const targets = this.push.targets();
      if (targets.length === 0) {
        this.coordinators.notices.settle(coordinatorId, id, 'no_targets', now);
        return;
      }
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
            nextAttemptAt: now.toISOString(),
          })),
        )
        .onConflictDoNothing()
        .run();
      rows = this.deliveries(notice);
    }
    if (rows.every((row) => row.state !== 'pending')) {
      this.coordinators.notices.settle(
        coordinatorId,
        id,
        rows.some((row) => row.state === 'sent') ? 'delivered' : 'no_targets',
        now,
      );
      return;
    }
    const at = now.toISOString();
    const due = rows.filter(
      (row) =>
        row.state === 'pending' && row.nextAttemptAt <= at && (row.claimedUntil === null || row.claimedUntil <= at),
    );
    if (due.length === 0) return;
    const content = this.content(notice);
    for (const row of due) this.send(row, content, now);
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
    const key = and(
      eq(coordinatorNoticeDeliveries.coordinatorId, row.coordinatorId),
      eq(coordinatorNoticeDeliveries.noticeId, row.noticeId),
      eq(coordinatorNoticeDeliveries.subscriptionId, row.subscriptionId),
      eq(coordinatorNoticeDeliveries.state, 'pending'),
    );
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
    if (sent.result === 'retryable') {
      const wait = BACKOFF_MS[Math.min(attempts, BACKOFF_MS.length) - 1]!;
      this.db
        .update(coordinatorNoticeDeliveries)
        .set({
          claimedUntil: null,
          lastStatus: sent.status,
          nextAttemptAt: new Date(now.getTime() + wait).toISOString(),
        })
        .where(mine)
        .run();
      return;
    }
    this.db
      .update(coordinatorNoticeDeliveries)
      .set({ state: sent.result, claimedUntil: null, lastStatus: sent.status, settledAt: now.toISOString() })
      .where(mine)
      .run();
  }

  /** What the push says: the IDs to find the thing by, the Coordinator's title now, the start of what it is about. */
  private content(notice: NoticeRow): CoordinatorNotice {
    const coordinator = this.coordinators.get(notice.coordinatorId);
    const base = {
      kind: 'coordinator' as const,
      noticeId: `${notice.coordinatorId}:${notice.id}`,
      coordinator: { id: notice.coordinatorId, title: coordinator?.title ?? null },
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
            forWorker: payload.forWorker,
            count: payload.count ?? 1,
            files: payload.files ?? 0,
            askedEntry: payload.askedEntry,
            waitedMinutes: payload.waitedMs === undefined ? null : Math.floor(payload.waitedMs / 60_000),
          },
        };
      }
      case 'review': {
        const { artifacts } = notice.payload as ReviewNoticePayload;
        const { id, title, forUser } = artifacts[0]!;
        return {
          ...base,
          event: 'review',
          text: title,
          review: { count: artifacts.length, artifact: id, forUser },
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
