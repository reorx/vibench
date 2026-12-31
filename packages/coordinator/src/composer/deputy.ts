import { lookingAt } from '../autopilot/files.ts';
import { readSettings } from '../autopilot/settings.ts';
import {
  briefWords,
  composeDeputyInput,
  deputyNews,
  deputyQuestions,
  deputyFiles,
  guidelinesSections,
  threadEntry,
} from '@vibench/prompts';
import { and, asc, eq, gt, gte, lt, desc, ne } from 'drizzle-orm';
import { questions } from '../components/questions.ts';
import { BRIEF_FOLD } from '../context.ts';
import { cancelled, hiddenFromRouter } from '../entries.ts';
import type { Tx } from '../host.ts';
import { crdEntries, type CoordinatorRow, type EntryRow, type QuestionRow, type WorkerSessionRow } from '../schema.ts';
import { answerText, entryLine, userWords } from './batch.ts';
import { type BriefCtx, routerBrief } from './brief.ts';

// What the deputy is sent (kb/plans/2026-12-24-autopilot/deputy.md): a session's first input is the Router's brief under
// a head of its own with every Question it has to judge; the later ones are what the user said and decided since the
// last, and the new Questions. Answers in its own session go as the user wrote them (workers/switch.ts carries them).

export function deputyFirstInput(
  ctx: BriefCtx,
  tx: Tx,
  coordinator: CoordinatorRow,
  { judging, words = [], before }: { judging: readonly QuestionRow[]; words?: readonly string[]; before?: number },
): string {
  const files = lookingAt(tx, coordinator.id);
  return composeDeputyInput([
    routerBrief(ctx, tx, coordinator, { before, deputy: true }),
    judging.length ? deputyQuestions(judging) : null,
    files.length ? deputyFiles(files) : null,
    ...words,
  ]);
}

/** entry: the call or the record that sends the Questions. */
export function deputyNextInput(
  ctx: BriefCtx,
  tx: Tx,
  coordinator: CoordinatorRow,
  session: WorkerSessionRow,
  { asked, entry, files }: { asked: readonly QuestionRow[]; entry: number; files: string[] },
): string {
  const { since, last } = entriesSince(tx, session, entry);
  const { preferences, preferencesBy } = readSettings(tx);
  const titles = new Map(questions(tx, coordinator.id).map((q) => ['Q' + q.n, q.question]));
  const { preference, ownGuidelines } = coordinator;
  return composeDeputyInput([
    ...deputyNews({
      preferences: preferencesBy && preferencesBy.at >= last ? preferences : undefined,
      entries: since
        .filter((row) => !cancelled(row))
        .flatMap((row) => newsLine(tx, row, titles, ctx.limits.truncate) ?? []),
      guidelines: since.some(changesGuidelines)
        ? guidelinesSections(preference?.guidelines ?? '', ownGuidelines ?? [], true)
        : [],
    }),
    asked.length ? deputyQuestions(asked) : null,
    files.length ? deputyFiles(files) : null,
  ]);
}

/** After the entry its last Questions came with, or, its first input being for something else, after it started. */
function entriesSince(tx: Tx, { coordinatorId, sessionId, startedAt }: WorkerSessionRow, before: number) {
  const own = and(eq(crdEntries.coordinatorId, coordinatorId), lt(crdEntries.seq, before));
  const last = tx
    .select({ seq: crdEntries.seq, at: crdEntries.at })
    .from(crdEntries)
    .where(and(own, eq(crdEntries.inputSession, sessionId), ne(crdEntries.kind, 'user.message')))
    .orderBy(desc(crdEntries.seq))
    .limit(1)
    .get();
  const since = tx
    .select()
    .from(crdEntries)
    .where(and(own, last ? gt(crdEntries.seq, last.seq) : gte(crdEntries.at, startedAt)))
    .orderBy(asc(crdEntries.seq))
    .all();
  return { since, last: last?.at ?? startedAt };
}

/** The user's own changes and the Router's for them: also the ones the Router is not told of. */
function changesGuidelines({ kind, content }: EntryRow): boolean {
  return kind === 'system.event' && (content.event === 'guidelines_changed' || content.event === 'preference_changed');
}

/** The user's words and answers and the Decisions, whole; null: another kind, or not for others to see. */
function newsLine(tx: Tx, row: EntryRow, titles: ReadonlyMap<string, string>, limit: number): string | null {
  if (hiddenFromRouter(row) || row.held !== null) return null;
  const fold = (text: string) => briefWords(text, BRIEF_FOLD);
  const line = entryLine(tx, row, titles);
  if (row.kind === 'user.message') return threadEntry({ ...line, text: fold(userWords(tx, row)) });
  if (row.kind === 'user.answer') return threadEntry({ ...line, text: answerText(row, titles, fold) });
  if (row.kind === 'router.call' && row.content.tool === 'record_decision' && !row.rejected && line.call)
    return threadEntry({ ...line, call: { ...line.call, limit } });
  return null;
}
