import { configureAdvisor } from './advisor.ts';
import { artifactId } from '../../src/components/artifacts.ts';
import { expect } from '@vibench/test-kit';
import { routerBrief, workerBrief } from '../../src/composer/brief.ts';
import type { ToolCaller } from '../../src/index.ts';
import {
  crdArtifacts,
  crdCoordinators,
  crdDecisions,
  crdEntries,
  crdQuestions,
  crdTasks,
  crdWorkers,
} from '../../src/schema.ts';
import { and, eq, gt } from 'drizzle-orm';
import { claude } from '@vibench/sessions/testing';
import { directWorld, type DirectOptions, type DirectWorld } from './direct.ts';
import { FakeDeviceFiles, FakeFiles } from './files.ts';
import type { ScriptedRouter } from './scripted-router.ts';
import { testCtx } from './worker.ts';
import type { Seam } from './world.ts';

// What the Router and the Workers' tools are given, all of it, read now: for the leak test of the words
// said in a Worker's session (kb/plans/coordinator/coordinator-interactions.md「对 Router 隐藏」, G1a). Each
// later step adds its own story to direct-leak.test.ts and checks it with the same two functions, so that
// a new read of the Thread is caught wherever it is made.

export const USER = 'qzx-said-in-session';
export const REPLY = 'qzx-replied-in-session';
export const MARKERS = [USER, REPLY];

/** A coordinator whose Worker notes (on T1) the user talks with, beside an advisor sage the Router opened. */
export async function story(
  stallSilentMs?: number,
  { owl = true, ...options }: DirectOptions & { owl?: boolean } = {},
) {
  const device = new FakeDeviceFiles();
  const files = new FakeFiles();
  const t = await directWorld({
    task: true,
    deviceFiles: device,
    files,
    ...(stallSilentMs ? { stallSilentMs } : {}),
    ...options,
  });
  configureAdvisor(t.w, t.id);
  expect(t.w.call(t.id, 'open_worker', { name: 'sage', role: 'advisor', message: 'Stand by.' }).ok).toBe(true);
  await t.answer();
  const sage = t.w.coordinators.worker(t.id, 'sage')!.sessions[0]!.sessionId;
  await t.w.started(t.id, { sessionId: sage });
  t.w.device.emitAll(sage, claude.turn({ inputs: [t.w.inputs(t.id, sage)[0]!.inputId], reply: 'Standing by.' }));
  await t.w.settle();
  await t.answer();
  // Its advisor sees no more than its Router does: the property goes without, for its time.
  const other = await neighbour(t, owl ? 'owl' : undefined);
  /** The entries hidden from the Router: each one's seq, as the story makes them. */
  const hidden: number[] = [];
  const lastTurn = () => t.turnEnds().at(-1)!.seq;
  return { ...t, other, device, files, hidden, lastTurn };
}

export interface Seen {
  /** Where it was read, for the failure's message. */
  where: string;
  text: string;
}

const ROUTER_LISTS = ['tasks', 'flags', 'workers', 'decisions', 'questions', 'artifacts', 'reminders', 'coordinators', 'entries'];
const ADVISOR_LISTS = ROUTER_LISTS.filter((what) => what !== 'reminders');

/** Every id there is to read: each entry, each Worker (archived too), each Task, Artifact, Decision, Question. */
function ids(w: Seam, id: string): string[] {
  const db = w.db;
  return [
    ...w.thread(id).map((e) => 'E:' + e.seq),
    ...db
      .select()
      .from(crdWorkers)
      .where(eq(crdWorkers.coordinatorId, id))
      .all()
      .map((r) => r.name),
    ...db
      .select()
      .from(crdTasks)
      .where(eq(crdTasks.coordinatorId, id))
      .all()
      .map((r) => 'T' + r.n),
    ...db
      .select()
      .from(crdArtifacts)
      .where(eq(crdArtifacts.coordinatorId, id))
      .all()
      .map((r) => artifactId(r.n, r.version)),
    ...db
      .select()
      .from(crdDecisions)
      .where(eq(crdDecisions.coordinatorId, id))
      .all()
      .map((r) => 'D' + r.n),
    ...db
      .select()
      .from(crdQuestions)
      .where(eq(crdQuestions.coordinatorId, id))
      .all()
      .map((r) => 'Q' + r.n),
  ];
}

/** Words to search for: the start of every marker of these stories, and what nearly every entry has. */
const QUERIES = ['qzx', 'e', 'o'];

/**
 * One reader, whose every call sees the Thread as it is now: a call of the Router's is recorded, and the ids
 * it is made to ask for here are no words of its own. A refusal says the id it was asked for and a search the
 * words it looked for: those are not counted as told.
 */
function reader(w: Seam, who: string, caller: ToolCaller) {
  const seen: Seen[] = [];
  const last = w.thread(caller.coordinatorId).at(-1)?.seq ?? 0;
  const call = async (tool: string, args: Record<string, unknown>) => {
    const result = await w.coordinators.callToolAsync(caller, tool, args);
    w.db
      .delete(crdEntries)
      .where(and(eq(crdEntries.coordinatorId, caller.coordinatorId), gt(crdEntries.seq, last)))
      .run();
    let text = result.ok ? result.text : result.reason;
    const asked = args.id ?? args.around;
    if (!result.ok && typeof asked === 'string') text = text.replaceAll(asked, '<asked>');
    if (tool === 'search') text = text.replaceAll(`"${args.query}"`, '<looked for>');
    seen.push({ where: `${who} ${tool} ${JSON.stringify(args)}`, text });
    return { ok: result.ok, text };
  };
  /** Each search to its end, page after page, with all that is around each hit. */
  const search = async (args: Record<string, unknown>) => {
    for (const query of QUERIES) {
      await call('search', { query, project: true });
      for (let before: string | undefined, more = true; more; ) {
        const { text } = await call('search', { query, context: 5, limit: 30, ...args, ...(before ? { before } : {}) });
        const next = /before "(E:\d+)"/.exec(text)?.[1];
        more = next !== undefined && next !== before;
        before = next;
      }
    }
  };
  /**
   * Each id read, here or in another Coordinator; and lists around entries: every one that cannot be read, and
   * of the others enough for each to be in one.
   */
  const records = async (every: string[], where: Record<string, unknown>) => {
    for (const [n, id] of every.entries()) {
      const { ok } = await call('read', { id, ...where });
      if (id.startsWith('E:') && (!ok || n % 4 === 0))
        await call('list', { what: 'entries', around: id, limit: 9, ...where });
    }
  };
  return { seen, call, search, records };
}

/** What one reader's read tools return: read_status, each list, read of each id; the searches and what is around each entry. */
async function reads(w: Seam, who: string, caller: ToolCaller, lists: string[], every: string[]): Promise<Seen[]> {
  const { seen, call, search, records } = reader(w, who, caller);
  await call('read_status', {});
  for (const what of lists) await call('list', what === 'entries' ? { what, limit: 100 } : { what });
  await records(every, {});
  await search({});
  return seen;
}

/** The same Coordinator, read from another of its project: its entries and records, by the three tools that can. */
async function readsFrom(w: Seam, who: string, caller: ToolCaller, id: string, every: string[]): Promise<Seen[]> {
  const { seen, call, search, records } = reader(w, who, caller);
  await call('list', { what: 'entries', limit: 100, coordinator: id });
  await call('list', { what: 'coordinators', archived: true });
  await call('read', { id });
  await records(every, { coordinator: id });
  await search({ coordinator: id });
  return seen;
}

/** Opens another Coordinator in the same project, with an advisor when named: they read the first one too. */
export async function neighbour(t: DirectWorld, advisor?: string): Promise<string> {
  const { w, answer } = t;
  const id = w.create({ hostTag: w.coordinator(t.id).hostTag });
  w.say(id, 'Look around.');
  await w.settle();
  await answer();
  if (!advisor) return id;
  configureAdvisor(w, id);
  expect(w.call(id, 'open_worker', { name: advisor, role: 'advisor', message: 'Stand by.' }).ok).toBe(true);
  await w.settle();
  const { sessionId } = w.coordinators.worker(id, advisor)!.sessions[0]!;
  await w.started(id, { sessionId });
  w.device.emitAll(sessionId, claude.turn({ inputs: [w.inputs(id, sessionId)[0]!.inputId], reply: 'Standing by.' }));
  await w.settle();
  await answer();
  return id;
}

/** The Coordinator beside this one in its project, whose Router and advisor are asked too: every story has one. */
function beside(w: Seam, id: string): string {
  const { hostTag } = w.coordinator(id);
  const other = w.db
    .select()
    .from(crdCoordinators)
    .where(eq(crdCoordinators.hostTag, hostTag))
    .all()
    .find((row) => row.id !== id && row.status === 'open');
  if (!other) throw new Error('a story of the leak test needs a second Coordinator in the project');
  return other.id;
}

/**
 * Everything given to the Router and to the advisors, as of now: every attempt's text and every batch (a
 * brief of a new session among them), the Router's brief as it would be built now, each advisor's brief,
 * and what their read tools return; and what the Router and the advisors of another Coordinator of the
 * project read of this one.
 */
export async function routerSees(
  w: Seam,
  id: string,
  router: ScriptedRouter,
  advisors: string[] = [],
): Promise<Seen[]> {
  const ctx = testCtx(w);
  const every = ids(w, id);
  const other = beside(w, id);
  const seen = [
    ...router.sent.map((sent, n) => ({ where: `attempt ${n + 1}`, text: sent.text })),
    ...w.batches(id).map((batch) => ({ where: `batch ${batch.n}`, text: batch.text })),
    { where: 'the Router’s brief', text: routerBrief(ctx, w.db, w.coordinator(id)) },
  ];
  for (const name of advisors) {
    const sessionId = w.coordinators.worker(id, name)!.sessions.at(-1)!.sessionId;
    seen.push(
      { where: `${name}’s brief`, text: workerBrief(ctx, w.db, id, name, { suffix: 'leak00' }) },
      ...(await reads(w, name, { coordinatorId: id, sessionId }, ADVISOR_LISTS, every)),
    );
  }
  seen.push(...(await reads(w, 'Router', { coordinatorId: id, sessionId: w.current(id) }, ROUTER_LISTS, every)));
  for (const { name, sessions } of w.coordinators.workers(other)) {
    const caller = { coordinatorId: other, sessionId: sessions.at(-1)!.sessionId };
    seen.push(...(await readsFrom(w, `${name} of ${other}`, caller, id, every)));
  }
  seen.push(
    ...(await readsFrom(w, `Router of ${other}`, { coordinatorId: other, sessionId: w.current(other) }, id, every)),
  );
  return seen;
}

/** Check references and compact Thread line numbers, excluding only the fixed example in the headers. */
export function expectNoLeak(seen: Seen[], hidden: { markers: string[]; seqs: number[] }): void {
  const leaks = seen.flatMap(({ where, text }) => {
    const body = text.replace(/In tools write entry 12 as E:12\b/g, '');
    return [
      ...hidden.markers.filter((marker) => text.includes(marker)).map((marker) => `${where}: ${marker}`),
      ...hidden.seqs
        .filter((seq) => new RegExp(`E:${seq}(?!\\d)|^(?:> )?${seq} `, 'm').test(body))
        .map((seq) => `${where}: E:${seq}`),
    ];
  });
  expect(leaks).toEqual([]);
}
