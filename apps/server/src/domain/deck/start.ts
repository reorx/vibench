import {
  crdCoordinators as c,
  type Coordinators,
  type CoordinatorTransaction,
  type CreateInput,
} from '@vibench/coordinator';
import { and, eq, gte, like, or } from 'drizzle-orm';
import type { DeckStartInput } from '@vibench/http';
import { composeDeckStart } from '@vibench/prompts';
import type { Db, Tx } from '../../db/client.ts';
import { takeAttachments } from '../coordinator-files.ts';
import { deckStartIssues, linkDeckIssues } from './relations.ts';

type Scope = CoordinatorTransaction & { tx: Tx };

// The package uses savepoints. Only the host can tell when the enclosing transaction committed.
export function coordinatorTransaction<T>(db: Db, write: (scope: Scope) => T extends Promise<unknown> ? never : T): T {
  const effects: (() => void)[] = [];
  const { result } = db.transaction((tx) => ({
    result: write({ tx, afterCommit: (effect) => effects.push(effect) }),
  }));
  for (const effect of effects) effect();
  return result;
}

/** Read inside the creation transaction. Keep open names even if they predate this year's date. */
export function numberedTitle(tx: Tx, projectId: string, title: string, now: Date): string {
  if (!/^\d{2}-\d{2}$/.test(title)) return title;
  const since = new Date(now.getTime() - 30 * 86400_000).toISOString();
  const matches = tx
    .select({ title: c.title })
    .from(c)
    .where(
      and(
        eq(c.hostTag, projectId),
        or(eq(c.status, 'open'), gte(c.createdAt, since)),
        or(eq(c.title, title), like(c.title, title + '-%')),
      ),
    )
    .all();
  let last = -1n;
  for (const row of matches) {
    const suffix = row.title === title ? '0' : row.title!.slice(title.length + 1);
    if (/^\d+$/.test(suffix) && BigInt(suffix) > last) last = BigInt(suffix);
  }
  return last < 0n ? title : title + '-' + (last + 1n);
}

export function startDeck(api: Coordinators, scope: Scope, prepared: CreateInput, input: DeckStartInput, now: Date) {
  const { tx } = scope;
  const refs = deckStartIssues(tx, prepared.hostTag, input.issueIds);
  const title =
    input.title !== undefined
      ? numberedTitle(tx, prepared.hostTag, input.title, now)
      : refs.length === 1
        ? refs[0]!.title
        : undefined;
  const id = api.create({ ...prepared, title }, scope);
  const attachments = takeAttachments(tx, id, prepared.createdBy, input.attachments ?? [], now);
  const { text, prefixEnd, userTextStart } = composeDeckStart(
    refs.map((ref) => ref.number),
    input.text,
  );
  const firstSeq = api.say(id, text, { ...scope, attachments });
  const events = linkDeckIssues(tx, id, refs, { firstSeq, prefixEnd, userTextStart }, api.entry(id, firstSeq)!.at);
  return { id, firstSeq, events };
}
