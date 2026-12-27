import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { overviewWords as words, overviewMaterials } from '@vibench/prompts';
import { latestOverview, writeOverview } from '../components/overview-card.ts';
import { recapObjects, manual } from '../components/recap.ts';
import { tasksWithNotes, readWorkers } from '../reads.ts';
import { crdEntries as e } from '../schema.ts';
import { visibleToRouter } from '../entries.ts';
import type { Tx } from '../host.ts';
import type { Ctx } from '../context.ts';
import { ToolRejection, type ToolContext, type ToolDef } from './table.ts';

function requested(tx: Tx, { attempt, coordinator }: ToolContext) {
  if (
    !attempt ||
    !tx
      .select({ seq: e.seq })
      .from(e)
      .where(
        and(
          eq(e.coordinatorId, coordinator.id),
          eq(e.kind, 'user.message'),
          eq(e.inBatch, attempt.batch),
          visibleToRouter(),
          sql`json_extract(${e.content},'$.overview')=1`,
        ),
      )
      .limit(1)
      .get()
  )
    throw new ToolRejection(words.missing);
  return attempt.batch;
}
function materials(ctx: Ctx, tx: Tx, { coordinator: c }: ToolContext) {
  const id = c.id;
  const previous = latestOverview(tx, id)?.card.lines ?? [];
  const grouped = new Set(previous.flatMap((l) => l.rows.flatMap((r) => r.tasks)));
  const tasks = tasksWithNotes(tx, id, ctx.now());
  const first = tx
    .select()
    .from(e)
    .where(and(eq(e.coordinatorId, id), eq(e.kind, 'user.message'), visibleToRouter()))
    .orderBy(e.seq)
    .all()
    .find(manual);
  const objects = [...recapObjects(tx, id).values()];
  const done = (t: (typeof tasks)[number]) => t.status === 'done' || t.status === 'dropped';
  const text = overviewMaterials({
    goal: [{ id: '', detail: [c.goal, c.summary, c.next].filter(Boolean).join(' · ') }],
    first: first ? [{ id: 'E:' + first.seq, detail: String(first.content.text) }] : [],
    previous: previous.map((l) => ({
      id: l.name + ' ' + l.rows.flatMap((r) => r.tasks.map((n) => 'T' + n)).join(' '),
      detail: l.rows
        .filter((r) => !r.tasks.length)
        .map((r) => r.text)
        .join(' · '),
    })),
    unplaced: [
      {
        id: tasks
          .filter((t) => !grouped.has(t.n))
          .map((t) => 'T' + t.n)
          .join(' '),
        detail: '',
      },
    ].filter((r) => r.id),
    active: tasks
      .filter((t) => !done(t))
      .map((t) => ({
        id: 'T' + t.n,
        detail: [
          t.status,
          t.title,
          t.dependsOn.map((n) => '←T' + n).join(' '),
          t.workers.map((w) => '@' + w).join(' '),
          t.notes.at(-1)?.text,
        ]
          .filter(Boolean)
          .join(' · '),
      })),
    finished: tasks.filter(done).map((t) => ({ id: 'T' + t.n, detail: t.title })),
    open: objects.filter((o) => o.pending).map((o) => ({ id: o.id, detail: o.text })),
    decisions: objects.filter((o) => o.id.startsWith('D')).map((o) => ({ id: o.id, detail: o.text })),
    workers: readWorkers(ctx, tx, id)
      .filter((w) => w.state?.state === 'working')
      .map((w) => ({ id: '@' + w.name, detail: w.role ?? '' })),
  });
  return { text };
}
// Advertise only text. Some models still send arrays of lines.
const lines = z
  .preprocess(
    (value) => (Array.isArray(value) && value.every((s) => typeof s === 'string') ? value.join('\n') : value),
    z.string(),
  )
  .meta({ type: 'string' });
const args = z.object({
  highlight: lines.optional().describe(words.highlight),
  waiting: lines.optional().describe(words.waiting),
  lines: lines.refine((s) => s.trim().length > 0).describe(words.lines),
});
export function overviewTools(ctx: Ctx) {
  const get: ToolDef = {
    name: 'get_overview_materials',
    onDemand: true,
    args: z.object({}),
    description: words.get,
    scope: 'local',
    sideEffect: false,
    handler(tx, context) {
      requested(tx, context);
      return materials(ctx, tx, context);
    },
  };
  const write: ToolDef<z.infer<typeof args>> = {
    name: 'write_overview',
    onDemand: true,
    args,
    description: words.write,
    scope: 'local',
    sideEffect: true,
    handler(tx, context, input) {
      return writeOverview(tx, context.coordinator.id, requested(tx, context), input);
    },
  };
  return [get, write] as ToolDef[];
}
