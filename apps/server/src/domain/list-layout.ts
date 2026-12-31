import { crdCoordinators as c, type CoordinatorTransaction } from '@vibench/coordinator';
import type { DeckLayout, SaveDeckLayoutInput } from '@vibench/http';
import { and, eq, ne, sql } from 'drizzle-orm';
import type { WebEventBus } from '../bus.ts';
import type { Db, Tx } from '../db/client.ts';
import { listLayouts, projects, users } from '../db/schema.ts';

/** Bootstrap an account with no layout from the first open Coordinator of each Project. */
function initialOrder(tx: Tx) {
  const open = tx
    .select({ project: c.hostTag })
    .from(c)
    .where(eq(c.status, 'open'))
    .orderBy(sql`coalesce(${c.reopenedAt}, ${c.createdAt})`, c.id)
    .all();
  return [...new Set(open.map((row) => row.project))].reverse();
}

/** One order per account, shared by the sidebar and the Projects page. */
export class ListLayoutService {
  private readonly db: Db;
  private readonly now: () => Date;
  private readonly bus: WebEventBus;

  constructor(db: Db, now: () => Date, bus: WebEventBus) {
    this.db = db;
    this.now = now;
    this.bus = bus;
  }

  /** The Projects page also needs those with no saved position. */
  get(userId: string): DeckLayout {
    const { pinned, projects: placed, updatedAt } = this.saved(userId) ?? this.begin(userId);
    const known = new Set(placed);
    const added = this.db
      .select({ id: projects.id })
      .from(projects)
      .orderBy(projects.createdAt, projects.id)
      .all()
      .map(({ id }) => id)
      .filter((id) => !known.has(id));
    return { pinned, projects: [...placed, ...added], updatedAt };
  }

  save(userId: string, input: SaveDeckLayoutInput): DeckLayout {
    if (!this.saved(userId)) this.begin(userId);
    this.db
      .update(listLayouts)
      .set({ ...input, updatedAt: this.now().toISOString() })
      .where(eq(listLayouts.userId, userId))
      .run();
    return this.publish(userId);
  }

  /** Called inside create, end and reopen. Pinned Coordinators still count as open. */
  coordinatorChanged({ tx, afterCommit }: CoordinatorTransaction & { tx: Tx }, id: string) {
    const { project, status } = tx.select({ project: c.hostTag, status: c.status }).from(c).where(eq(c.id, id)).get()!;
    const sibling = tx
      .select({ id: c.id })
      .from(c)
      .where(and(eq(c.hostTag, project), eq(c.status, 'open'), ne(c.id, id)))
      .get();
    if (sibling) return;

    // Keep the first appearance even before the first GET, or while all browsers are away.
    const accounts = tx
      .select({ userId: users.id, order: listLayouts.projects })
      .from(users)
      .leftJoin(listLayouts, eq(users.id, listLayouts.userId))
      .all();
    const updatedAt = this.now().toISOString();
    for (const { userId, order } of accounts) {
      const rest = (order ?? initialOrder(tx)).filter((each) => each !== project);
      const change = { projects: status === 'open' ? [project, ...rest] : rest, updatedAt };
      if (order) tx.update(listLayouts).set(change).where(eq(listLayouts.userId, userId)).run();
      else
        tx.insert(listLayouts)
          .values({ userId, pinned: [], ...change })
          .run();
      afterCommit(() => this.publish(userId));
    }
  }

  private publish(userId: string) {
    const layout = this.get(userId);
    this.bus.publish([{ type: 'deck.layout.updated', layout }], userId);
    return layout;
  }

  private saved(userId: string) {
    return this.db.select().from(listLayouts).where(eq(listLayouts.userId, userId)).get();
  }

  private begin(userId: string) {
    const now = this.now();
    const order = initialOrder(this.db);
    return this.db
      .insert(listLayouts)
      .values({ userId, pinned: [], projects: order, updatedAt: now.toISOString() })
      .returning()
      .get();
  }
}
