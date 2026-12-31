import { eq } from 'drizzle-orm';
import { crdRouterSessions, crdWorkerSessions } from './schema.ts';
import { freezeRead, rowRules, type WriteRule, type WriteWatch } from '@vibench/sessions';
import { coordinatorRow } from './context.ts';
import type { CoordinatorsHost, Tx } from './host.ts';
import { lastEntrySeq } from './store.ts';

const tables = [
  'tasks',
  'task_notes',
  'assignments',
  'workers',
  'worker_sessions',
  'artifacts',
  'artifact_files',
  'decisions',
  'flags',
  'questions',
  'reviews',
  'attachments',
];
const entry = { table: 'crd_entries', key: 'NEW.coordinator_id', n: 'NEW.seq' };
const rules: WriteRule[] = [
  ...tables.flatMap((name) =>
    rowRules('crd_' + name, 'coordinator_id', 'crd' + ('_' + name).replace(/_(\w)/g, (_, c) => c.toUpperCase())),
  ),
  ...rowRules('crd_settings', '', 'crdSettings'),
  ...rowRules('crd_deputy_preferences', '', 'crdDeputyPreferences'),
  ...rowRules('crd_deputy_prompts', '', 'crdDeputyPrompts'),
  ...rowRules('crd_worktrees', '', 'crdWorktrees'),
  ...rowRules('crd_coordinators', 'id', 'crdCoordinators'),
  { ...entry, on: 'insert', part: "'e:' || NEW.kind" },
  { ...entry, on: 'insert', only: 'NEW.input_session IS NOT NULL', part: "'e:input'" },
  { ...entry, on: 'update', of: ['held', 'held_detail', 'expects'], part: "'e:held'" },
  { ...entry, on: 'update', of: ['in_batch', 'by_batch'], part: "'e:batch'" },
  { ...entry, on: 'update', of: ['input_session', 'input_id'], part: "'e:input'" },
  {
    ...entry,
    on: 'update',
    of: ['content', 'rejected', 'links', 'at', 'session_id', 'turn', 'from', 'to'],
    part: "'edit'",
  },
  { ...entry, on: 'update', of: ['kind', 'seq', 'coordinator_id'], part: "'forget'" },
  { ...entry, on: 'update', of: ['coordinator_id'], part: "'forget'", key: 'OLD.coordinator_id' },
  { ...entry, on: 'delete', key: 'OLD.coordinator_id', n: 'OLD.seq', part: "'forget'" },
];

type Block = { parts: readonly string[]; value: unknown; read: () => unknown; through?: number };
type Book = { blocks: Map<string, Block>; last: number; appended: boolean; used: number; checked: number };
type Cache = {
  writes: WriteWatch;
  check: boolean;
  direct: boolean;
  book(id: string): Book;
};
const caches = new WeakMap<Tx, Cache>();
const hour = 3_600_000;

function same(a: unknown, b: unknown) {
  const encode = (value: unknown) =>
    JSON.stringify(value, (_, v) => (v instanceof Map || v instanceof Set ? [...v] : v));
  return encode(a) === encode(b);
}

/** Transaction handles have no cache. A raw BEGIN on the original handle is caught by settled(). */
export function keeping(tx: Tx) {
  return !!active(tx);
}

function active(tx: Tx) {
  const cache = caches.get(tx);
  return cache && !cache.direct && cache.writes.settled() ? cache : undefined;
}

function fresh(cache: Cache, read: () => unknown) {
  cache.direct = true;
  try {
    return read();
  } finally {
    cache.direct = false;
  }
}

export function remember(
  host: CoordinatorsHost,
  check: boolean,
  changed: (id: string) => void,
  recheckStates?: (ids: string[]) => boolean,
) {
  const { db, writes } = host;
  if (!writes) return;
  const books = new Map<string, Book>();
  const queue = new Map<string, { blocks: [string, Block][]; sessions?: string[] }>();
  const forget = (id: string) => {
    books.delete(id);
    queue.delete(id);
  };
  function recheck(id: string) {
    const book = books.get(id);
    if (book && !queue.has(id)) queue.set(id, { blocks: [...book.blocks] });
  }
  const cache: Cache = {
    writes,
    check,
    direct: false,
    book(id) {
      const now = host.now().getTime();
      let book = books.get(id);
      if (!book) {
        book = { blocks: new Map(), last: lastEntrySeq(db, id), appended: false, used: now, checked: now };
        books.set(id, book);
      }
      if (book.appended) {
        // An insert may have rolled back. Advance only to the committed end.
        book.last = lastEntrySeq(db, id);
        book.appended = false;
      }
      book.used = now;
      if (now - book.checked >= hour) recheck(id);
      return book;
    },
  };
  caches.set(db, cache);

  function invalidate(id: string, part: string, seq: number | null) {
    const book = books.get(id);
    if (!book) return;
    // fillCall writes the just-inserted row before commit. Anything already seen could affect any per-entry result.
    if (part === 'forget' || (seq !== null && seq <= book.last && !['e:held', 'e:batch', 'e:input'].includes(part)))
      return forget(id);
    if (seq !== null && seq > book.last) book.appended = true;
    for (const [key, block] of book.blocks) if (block.parts.includes(part)) book.blocks.delete(key);
  }
  writes.watch(
    rules,
    (part, id, seq) => {
      if (id) invalidate(id, part, seq);
      else for (const key of books.keys()) invalidate(key, part, seq);
    },
    () => {
      books.clear();
      queue.clear();
    },
  );

  function tick() {
    const until = performance.now() + 100;
    const now = host.now().getTime();
    if (!writes!.settled()) return;
    for (const [id, book] of books) {
      if (now - book.used < hour) continue;
      if (coordinatorRow(db, id)?.status !== 'open') forget(id);
      else book.used = now;
      if (performance.now() >= until) return;
    }
    for (const [id, pendingRead] of queue) {
      const pending = pendingRead.blocks;
      const book = books.get(id)!;
      while (pending.length) {
        const [key, block] = pending.shift()!;
        if (
          book.blocks.get(key) !== block ||
          (block.through !== undefined && (book.appended || book.last !== block.through))
        )
          continue;
        if (!same(block.value, fresh(cache, block.read))) {
          forget(id);
          host.log?.error('stale coordinator read', { coordinatorId: id, part: key.split(':')[0] });
          changed(id);
          break;
        }
        if (performance.now() >= until) return;
      }
      if (books.has(id) && recheckStates) {
        pendingRead.sessions ??= [crdRouterSessions, crdWorkerSessions].flatMap((table) =>
          db
            .select({ id: table.sessionId })
            .from(table)
            .where(eq(table.coordinatorId, id))
            .all()
            .map((r) => r.id),
        );
        while (pendingRead.sessions.length) {
          if (!recheckStates(pendingRead.sessions.splice(0, 20))) {
            forget(id);
            host.log?.error('stale coordinator read', { coordinatorId: id, part: 'sessions' });
            changed(id);
            break;
          }
          if (performance.now() >= until) return;
        }
      }
      book.checked = now;
      queue.delete(id);
    }
  }
  return { recheck, tick };
}

function save<T>(cache: Cache, book: Book, name: string, block: Block, value: T): T {
  if (cache.check) {
    const actual = cache.writes.check(name, block.parts, () => fresh(cache, block.read));
    if (!same(value, actual)) throw new Error('stale coordinator read: ' + name);
    freezeRead(value);
  }
  book.blocks.set(name, block);
  return value;
}

export function kept<T>(tx: Tx, id: string, name: string, parts: readonly string[], read: () => T): T {
  const cache = active(tx);
  if (!cache) return read();
  const book = cache.book(id);
  const block = book.blocks.get(name);
  if (block && !cache.check) return block.value as T;
  const value = block ? (block.value as T) : read();
  return save(cache, book, name, { value, read, parts }, value);
}

/** A fold over immutable entries. */
export function since<T>(tx: Tx, id: string, name: string, start: T, add: (before: T, after: number) => T): T {
  const read = () => add(start, 0);
  const cache = active(tx);
  if (!cache) return read();
  const book = cache.book(id);
  const old = book.blocks.get(name);
  const value = !old ? read() : old.through === book.last ? (old.value as T) : add(old.value as T, old.through!);
  if (old?.through === book.last && !cache.check) return value;
  return save(cache, book, name, { value, through: book.last, read, parts: ['e:router.call.content'] }, value);
}

export function perEntry<T>(
  tx: Tx,
  id: string,
  name: string,
  seqs: number[],
  read: (missing: number[]) => Map<number, T>,
) {
  const cache = active(tx);
  if (!cache || !seqs.length) return read(seqs);
  const book = cache.book(id);
  const previous = book.blocks.get(name)?.value as Map<number, T> | undefined;
  const missing = seqs.filter((seq) => !previous?.has(seq));
  if (!missing.length && previous && !cache.check) return previous;
  const all = new Map(previous);
  if (missing.length) for (const [seq, value] of read(missing)) all.set(seq, value);
  const reload = () => {
    const entries = read([...all.keys()]);
    return new Map([...all.keys()].map((key) => [key, entries.get(key)]));
  };
  return save(cache, book, name, { value: all, read: reload, parts: ['e:content'] }, all);
}
