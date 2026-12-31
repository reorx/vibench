import { answerQuestionsReceipt, answerQuestionsText, DEPUTY_WHY, type JudgementUnused } from '@vibench/prompts';
import { z } from 'zod';
import {
  applyVerdicts,
  isJudging,
  pendingJudgement,
  judge,
  type Judgement,
  tellGroup,
  tookIt,
  type Verdicts,
} from '../components/deputy.ts';
import { questionRow } from '../components/questions.ts';
import type { Ctx } from '../context.ts';
import { appendEntry } from '../control/thread.ts';
import type { Tx } from '../host.ts';
import { crdDeputyPreferences, type QuestionRow } from '../schema.ts';
import { gte } from 'drizzle-orm';
import { patchQuestion } from '../store.ts';
import type { QuestionDecidedContent } from '../types.ts';
import { finishReview } from '../autopilot/files.ts';
import { reviewFileText, invalidReviewChoice } from '@vibench/prompts';
import { ToolRejection, type ToolDef } from './table.ts';

const words = answerQuestionsText;
const args = z.object({
  answers: z
    .array(
      z.object({
        id: z
          .string()
          .regex(/^Q[1-9]\d*$/)
          .describe(words.id),
        why: z.string().trim().min(1).describe(words.why),
        touches: z.enum(['easy', 'dev', 'live', 'yours']).describe(words.touches),
        missing: z.string().trim().min(1).optional().describe(words.missing),
        sure: z.int().min(0).max(100).describe(words.sure),
      }),
    )
    .min(1),
});

const fileArgs = z.strictObject({
  id: z.string().regex(/^A[1-9]\d*-[1-9]\d*$/),
  choices: z.array(
    z.strictObject({
      item: z.string().regex(/^C[1-9]\d*$/),
      touches: z.enum(['live', 'yours']),
      missing: z.string().trim().min(1).optional(),
    }),
  ),
});
export function reviewFileTool(ctx: Ctx): ToolDef<z.infer<typeof fileArgs>> {
  return {
    name: 'review_file',
    description: reviewFileText.description,
    args: fileArgs,
    scope: 'local',
    sideEffect: true,
    silentWorkerWrite: true,
    handler(tx, { coordinator }, { id, choices }) {
      if (choices.some((c) => c.missing && c.touches !== 'live')) throw new ToolRejection(words.missing);
      const result = finishReview(ctx, tx, coordinator.id, id, choices);
      if (result === 'invalid') throw new ToolRejection(invalidReviewChoice);
      return { text: reviewFileText[result] };
    },
  };
}

/** Keep a version on every in-flight Question. A retry is a successful tool call so the new version commits. */
function checkPreferences(tx: Tx, id: string, pending: QuestionRow[]) {
  const retry = new Map<string, string[]>();
  if (!pending.length) return { retry: [], ready: pending };
  const first = Math.min(...pending.map((q) => q.deputy?.preferences ?? 0));
  const history = tx
    .select()
    .from(crdDeputyPreferences)
    .where(gte(crdDeputyPreferences.n, first))
    .orderBy(crdDeputyPreferences.n)
    .all();
  const last = history.at(-1);
  if (!last || last.n === first) return { retry: [], ready: pending };
  const ready = pending.filter(({ n, deputy, feedback }) => {
    if (!deputy) return false;
    const version = deputy.preferences ?? 0;
    const own = (v: typeof last) => deputy.state === 'looking' && v.coordinatorId === id && v.question === n;
    const changes = history.filter((v) => v.n > version && !own(v));
    if (!changes.length) return true;
    // For a series of appends send only the new passages. An edit or deletion needs the current full text.
    const appends = changes.map((v) => {
      const before = history.find((previous) => previous.n === v.n - 1)?.text ?? '';
      return v.text.startsWith(before) ? v.text.slice(before.length) : null;
    });
    const full = appends.includes(null);
    const text = full ? last.text : appends.join('\n');
    const refs = retry.get(text) ?? [];
    refs.push('Q' + n);
    retry.set(text, refs);
    patchQuestion(tx, id, n, {
      deputy: { ...deputy, preferences: last.n, ...(full && feedback?.preferences?.length && { prompted: true }) },
    });
    return false;
  });
  return { ready, retry: Array.from(retry, ([text, refs]) => ({ refs, text })) };
}

export function answerQuestionsTool(ctx: Ctx): ToolDef<z.infer<typeof args>> {
  return {
    name: 'answer_questions',
    description: words.description,
    args,
    scope: 'local',
    sideEffect: true,
    // question_decided is its record.
    silentWorkerWrite: true,
    handler(tx, { coordinator: { id, autopilotLevel } }, { answers }) {
      // One given twice counts as it was given last.
      const judgements = new Map<number, Judgement>();
      for (const { id: ref, why, ...judgement } of answers) {
        if (judgement.missing && judgement.touches !== 'live') throw new ToolRejection(words.missing);
        const n = Number(ref.slice(1));
        judgements.set(n, { n, why: [...why].slice(0, DEPUTY_WHY).join(''), ...judgement });
      }
      const rows = new Map([...judgements.keys()].map((n) => [n, questionRow(tx, id, n)]));
      const pending = [...rows.values()].filter((row) => row !== undefined).filter(pendingJudgement);
      const { ready, retry } = checkPreferences(tx, id, pending);
      const looked: string[] = [];
      for (const { n, deputy } of ready) {
        if (deputy?.state !== 'looking') continue;
        const { since: _since, ...metadata } = deputy;
        const { n: _n, ...detail } = judgements.get(n)!;
        patchQuestion(tx, id, n, { deputy: { ...metadata, ...detail, state: 'left' }, updatedAt: ctx.now() });
        looked.push('Q' + n);
      }
      if (looked.length) ctx.changed(id);
      const judging = ready.filter(isJudging);
      const verdicts = settleGroups(ctx, tx, id, autopilotLevel, judging, judgements);
      const refs = (pick: (made: Verdicts) => { n: number }[]) => verdicts.flatMap(pick).map(({ n }) => 'Q' + n);
      return {
        text: answerQuestionsReceipt({
          retry,
          looked,
          decided: refs((made) => made.decided),
          returned: refs((made) => made.returned),
          left: refs((made) => made.left),
          unused: [...rows].flatMap(([n, row]) =>
            row && pendingJudgement(row) ? [] : [{ ref: 'Q' + n, why: unused(row) }],
          ),
        }),
      };
    },
  };
}

export function settleGroups(
  ctx: Ctx,
  tx: Tx,
  id: string,
  level: Parameters<typeof judge>[0],
  rows: QuestionRow[],
  judgements: ReadonlyMap<number, Judgement>,
) {
  return [...Map.groupBy(rows, ({ askedEntry }) => askedEntry)].map(([group, asked]) =>
    settleGroup(ctx, tx, id, group, judge(level, asked, judgements)),
  );
}

/** What became of one group: for the Router to act on once any was taken, else only a record. */
function settleGroup(ctx: Ctx, tx: Tx, id: string, group: number, verdicts: Verdicts): Verdicts {
  const decided = verdicts.decided.map(({ n, option, why, sure }) => ({ n, option, why, sure }));
  const returned = verdicts.returned.map(({ n, missing }) => ({ n, missing }));
  const act = decided.length || returned.length;
  const left = verdicts.left.map(({ n }) => n);
  const at = ctx.now();
  const content: QuestionDecidedContent = {
    event: 'question_decided',
    group,
    decided,
    left,
    ...(returned.length && { returned }),
  };
  const seq = appendEntry(ctx, tx, id, {
    at,
    kind: 'system.event',
    from: 'system',
    to: act ? 'router' : null,
    expects: act ? 'act' : null,
    links: [...decided.map(({ n }) => n), ...left, ...returned.map(({ n }) => n)]
      .sort((a, b) => a - b)
      .map((n) => 'Q' + n),
    content: { ...content },
    byBatch: null,
    byAttempt: null,
    sessionId: null,
    turn: null,
    source: null,
  });
  applyVerdicts(tx, id, verdicts, seq, at);
  tellGroup(tx, id, group, at);
  return verdicts;
}

function unused(row: QuestionRow | undefined): JudgementUnused {
  if (!row) return 'missing';
  if (row.status === 'cancelled') return 'cancelled';
  if (tookIt(row)) return 'decided';
  if (row.status === 'answered' || row.status === 'skipped') return 'answered';
  return row.deputy ? 'left' : 'off';
}
