import { answerQuestionsReceipt, answerQuestionsText, DEPUTY_WHY, type JudgementUnused } from '@vibench/prompts';
import { z } from 'zod';
import {
  applyVerdicts,
  isJudging,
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
import type { QuestionRow } from '../schema.ts';
import type { QuestionDecidedContent } from '../types.ts';
import type { ToolDef } from './table.ts';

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
        leave: z.boolean().describe(words.leave),
        sure: z.int().min(0).max(100).describe(words.sure),
      }),
    )
    .min(1),
});

/** The one tool of the deputy that writes: its judgements, of which the rules make what becomes of the Questions. */
export function answerQuestionsTool(ctx: Ctx): ToolDef<z.infer<typeof args>> {
  return {
    name: 'answer_questions',
    description: words.description,
    args,
    scope: 'local',
    sideEffect: true,
    // question_decided is its record.
    silentWorkerWrite: true,
    handler(tx, { coordinator: { id } }, { answers }) {
      // One given twice counts as it was given last.
      const judgements = new Map<number, Judgement>();
      for (const { id: ref, why, ...judgement } of answers) {
        const n = Number(ref.slice(1));
        judgements.set(n, { n, why: [...why].slice(0, DEPUTY_WHY).join(''), ...judgement });
      }
      const rows = new Map([...judgements.keys()].map((n) => [n, questionRow(tx, id, n)]));
      const judging = [...rows.values()].filter((row) => row !== undefined).filter(isJudging);
      const verdicts = [...Map.groupBy(judging, ({ askedEntry }) => askedEntry)].map(([group, asked]) =>
        settleGroup(ctx, tx, id, group, judge(asked, [...judgements.values()])),
      );
      const refs = (pick: (made: Verdicts) => { n: number }[]) => verdicts.flatMap(pick).map(({ n }) => 'Q' + n);
      return {
        text: answerQuestionsReceipt({
          decided: refs((made) => made.decided),
          left: refs((made) => made.left),
          unused: [...rows].flatMap(([n, row]) => (row && isJudging(row) ? [] : [{ ref: 'Q' + n, why: unused(row) }])),
        }),
      };
    },
  };
}

/** What became of one group: for the Router to act on once any was taken, else only a record. */
function settleGroup(ctx: Ctx, tx: Tx, id: string, group: number, verdicts: Verdicts): Verdicts {
  const { decided } = verdicts;
  const left = verdicts.left.map(({ n }) => n);
  const at = ctx.now();
  const content: QuestionDecidedContent = { event: 'question_decided', group, decided, left };
  const seq = appendEntry(ctx, tx, id, {
    at,
    kind: 'system.event',
    from: 'system',
    to: decided.length ? 'router' : null,
    expects: decided.length ? 'act' : null,
    links: [...decided.map(({ n }) => n), ...left].sort((a, b) => a - b).map((n) => 'Q' + n),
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
