import { parseArtifactId, resolveArtifact, withArtifactIds } from '../components/artifacts.ts';
import { z } from 'zod';
import { recapWords as words, recapErrors as errors, recapMaterials } from '@vibench/prompts';
import { manual, touched, recapEntries, recapObjects, recapCalls, localTime } from '../components/recap.ts';
import { entryText } from '../composer/batch.ts';
import { ToolRejection, type ToolContext, type ToolDef } from './table.ts';
import type { Tx } from '../host.ts';
import type { EntryRow } from '../schema.ts';
import type { RouterCallContent } from '../types.ts';

const text = z.string().regex(/\S/);
const instant = z.iso.datetime({ offset: true });
const start = z.strictObject({
  since_entry: z
    .string()
    .regex(/^E:[1-9]\d*$/)
    .optional()
    .describe(words.since_entry),
  since_time: z
    .string()
    .refine((value) => instant.safeParse(value.replace(/(T\d\d:\d\d)(?=Z|[+-])/, '$1:00')).success, errors.time)
    .optional()
    .describe(words.since_time),
  since_message: text.optional().describe(words.since_message),
});
const item = z.strictObject({
  text: text.describe(words.text),
  refs: z
    .array(
      z
        .string()
        .regex(withArtifactIds(/(?:E:|[TQFD])[1-9]\d*/))
        .refine((ref) => !ref.startsWith('A') || !!parseArtifactId(ref)),
    )
    .min(1)
    .describe(words.refs),
});
const group = z.array(item).optional();
const card = z.strictObject({
  headline: text.describe(words.headline),
  outcome: item.optional().describe(words.outcome),
  waiting: group.describe(words.waiting),
  findings: group.describe(words.findings),
  done: group.describe(words.done),
  decided: group.describe(words.decided),
  running: group.describe(words.running),
});

function scope(tx: Tx, { coordinator: { id }, attempt }: ToolContext) {
  if (!attempt) throw new ToolRejection(errors.missing);
  const rows = recapEntries(tx, id);
  const request = rows.findLast((r) => r.inBatch === attempt.batch && r.kind === 'user.message' && r.content.recap);
  if (!request) throw new ToolRejection(errors.missing);
  const calls = recapCalls(tx, id, attempt.batch);
  if (calls.some((c) => c.content.tool === 'write_recap')) throw new ToolRejection(errors.written);
  const last = calls.findLast((c) => c.byAttempt === attempt.n)?.content as RouterCallContent | undefined;
  return { rows: rows.filter((r) => r.seq < request.seq), request, last, objects: recapObjects(tx, id) };
}
function choose(rows: EntryRow[], request: EntryRow, args: z.infer<typeof start>) {
  if (Object.keys(args).length > 1) throw new ToolRejection(errors.start);
  const { since_entry, since_time, since_message } = args;
  if (since_entry) {
    const row = rows.find((r) => 'E:' + r.seq === since_entry);
    if (!row) throw new ToolRejection(errors.entry);
    return row;
  }
  if (since_time) {
    const at = Date.parse(since_time);
    if (!Number.isFinite(at) || at > Date.parse(request.at)) throw new ToolRejection(errors.time);
    return rows.find((r) => Date.parse(r.at) >= at);
  }
  const messages = rows.filter(manual);
  if (!since_message) return messages.at(-1) ?? rows[0];
  const hits = messages.filter((r) => String(r.content.text).includes(since_message));
  if (hits.length === 1) return hits[0];
  throw new ToolRejection(
    [
      errors.choose,
      ...messages.slice(-20).map((r) => 'E:' + r.seq + ' ' + String(r.content.text).replace(/\s+/g, ' ').slice(0, 145)),
    ].join('\n'),
  );
}
const get: ToolDef<z.infer<typeof start>> = {
  name: 'get_recap_materials',
  onDemand: true,
  description: words.get,
  scope: 'local',
  sideEffect: false,
  args: start,
  handler(tx, ctx, args) {
    const { rows, request, objects } = scope(tx, ctx);
    const first = choose(rows, request, args);
    const from = first?.seq ?? request.seq;
    const until = first ? rows.at(-1)!.seq : request.seq;
    const span = rows.filter((r) => r.seq >= from);
    const ids = touched(span);
    const lines = [...objects]
      .filter(([key, o]) => ids.has(key) || (o.pending && o.seq < from))
      .map(([key, o]) => ({ ...o, open: !ids.has(key) }));
    const origin =
      first && manual(first) && !args.since_time ? { at: localTime(first.at), text: String(first.content.text) } : null;
    const overviewBatches = new Set(
      rows.filter((r) => r.kind === 'user.message' && r.content.overview).map((r) => r.inBatch),
    );
    for (const r of rows) if (r.inBatch !== null && !r.content.overview) overviewBatches.delete(r.inBatch);
    const messages = span
      .filter(
        (r) =>
          !r.content.recap &&
          !r.content.overview &&
          !(r.kind === 'router.turn_end' && r.byBatch !== null && overviewBatches.has(r.byBatch)) &&
          (!origin || r.seq !== from) &&
          (manual(r) ||
            r.kind === 'worker.message' ||
            r.kind.endsWith('.turn_end') ||
            (r.kind === 'system.event' && /fail|lost|unknown|error/.test(String(r.content.event)))),
      )
      .map((r) => ({
        id: 'E:' + r.seq,
        who: r.kind === 'worker.message' && r.to !== 'router' ? r.from + ' to @' + r.to : r.from,
        text: entryText(r),
        worker: r.kind === 'worker.turn_end',
      }));
    return {
      text: recapMaterials(from, until, origin, lines, messages),
      links: [...new Set([...(first ? ['E:' + from] : []), ...lines.map((o) => o.id), ...messages.map((m) => m.id)])],
      recap: { from, until },
    };
  },
};
const write: ToolDef<z.infer<typeof card>> = {
  name: 'write_recap',
  onDemand: true,
  description: words.write,
  scope: 'local',
  sideEffect: true,
  args: card,
  handler(tx, ctx, args) {
    const { rows, last, objects } = scope(tx, ctx);
    if (!last?.recap) throw new ToolRejection(errors.first);
    const first = rows.find((r) => r.seq === last.recap!.from);
    if (first && manual(first) && !(last.args as z.infer<typeof start>).since_time && !args.outcome)
      throw new ToolRejection(errors.outcome);
    const { outcome, waiting = [], findings = [], done = [], decided = [], running = [] } = args;
    const items = [...waiting, ...findings, ...done, ...decided, ...running];
    if (outcome) items.push(outcome);
    const refs = items.flatMap((i) => i.refs);
    const known = new Set([...objects.keys(), ...rows.map((r) => 'E:' + r.seq)]);
    const links = [
      ...new Set(
        refs.map((ref) => {
          if (resolveArtifact(tx, ctx.coordinator.id, ref)) return ref;
          if (!known.has(ref)) throw new ToolRejection(errors.refs);
          return ref;
        }),
      ),
    ];
    return { text: errors.saved, links, recap: last.recap };
  },
};
export const recapTools = [get, write] as ToolDef[];
