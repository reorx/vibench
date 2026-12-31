import { and, desc, eq, ne, sql } from 'drizzle-orm';
import { currentPrompt } from '../autopilot/prompt.ts';
import type { Tx } from '../host.ts';
import { crdCoordinators, crdQuestions as q, crdWorkerSessions as s } from '../schema.ts';
import { DEPUTY, settle } from './deputy.ts';

/**
 * Most recent blind comparisons with the system prompt now in force, by answer time. Never include a decision made on
 * the user's behalf.
 */
export function deputyAccuracy(tx: Tx) {
  const rows = tx
    .select({
      coordinatorId: q.coordinatorId,
      n: q.n,
      question: q.question,
      title: crdCoordinators.title,
      at: q.statusSince,
      recommend: q.recommend,
      answer: q.answer,
      feedback: q.feedback,
      deputy: q.deputy,
    })
    .from(q)
    .innerJoin(crdCoordinators, eq(crdCoordinators.id, q.coordinatorId))
    .innerJoin(s, eq(s.sessionId, sql`json_extract(${q.deputy}, '$.sessionId')`))
    .where(
      and(
        eq(q.status, 'answered'),
        eq(s.prompt, currentPrompt(tx).n),
        ne(q.answeredBy, DEPUTY),
        sql`json_extract(${q.deputy}, '$.look') IS NOT NULL`,
        sql`json_extract(${q.deputy}, '$.shownAt') IS NULL`,
        sql`json_extract(${q.deputy}, '$.prompted') IS NULL`,
        sql`json_extract(${q.deputy}, '$.automatic') IS NULL`,
        sql`json_extract(${q.deputy}, '$.state') = 'left'`,
        sql`json_extract(${q.deputy}, '$.touches') IS NOT NULL`,
        sql`json_extract(${q.deputy}, '$.sure') IS NOT NULL`,
      ),
    )
    .orderBy(desc(q.statusSince), desc(q.coordinatorId), desc(q.n))
    .limit(100)
    .all();
  const levels = (['low', 'mid', 'high'] as const).map((level) => {
    const questions = rows.flatMap(({ coordinatorId, n, question, title, recommend, answer, deputy, feedback }) => {
      if (deputy?.state !== 'left' || !deputy.touches || deputy.sure === null) return [];
      if (
        settle(level, { touches: deputy.touches, sure: deputy.sure, missing: deputy.missing }, !!deputy.again) !==
        'take'
      )
        return [];
      const same = answer?.option === recommend;
      const excused = feedback?.differs === 'idea' || feedback?.differs === 'unclear' || feedback?.deputy === 'right';
      return [
        {
          coordinatorId,
          n,
          question,
          title,
          result: same ? ('same' as const) : excused ? ('excused' as const) : ('differs' as const),
        },
      ];
    });
    return {
      level,
      questions,
      taken: questions.length,
      differs: questions.filter((q) => q.result === 'differs').length,
      excused: questions.filter((q) => q.result === 'excused').length,
    };
  });
  return { counted: rows.length, since: rows.at(-1)?.at ?? null, levels };
}
