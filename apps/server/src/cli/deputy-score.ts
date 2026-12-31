import { settle } from '@vibench/coordinator';
import type { DeputyAccuracy } from '@vibench/http';
import { z } from 'zod';
import type { Sample } from './deputy-samples.ts';

const judgement = z.object({
  id: z.string(),
  why: z.string().trim().min(1),
  touches: z.enum(['easy', 'dev', 'live', 'yours']),
  sure: z.int().min(0).max(100),
  missing: z.string().trim().min(1).optional(),
  instead: z.string().optional(),
});
export type Verdict = z.infer<typeof judgement>;
export type Observation = { sample: Sample; verdict: Omit<Verdict, 'id'> };
export function parseVerdict(result: string, id: string): Verdict {
  const [value] = z.tuple([judgement]).parse(JSON.parse(result));
  if (value.id !== id || (value.missing && value.touches !== 'live')) throw new Error('判断与题号或分类不符');
  return value;
}

// Replay all eligible samples, not just the latest 100 used by the live counter.
export function score(input: Observation[]): DeputyAccuracy {
  const rows = input.toSorted(
    (a, b) =>
      b.sample.statusSince.localeCompare(a.sample.statusSince) ||
      b.sample.coordinatorId.localeCompare(a.sample.coordinatorId) ||
      b.sample.n - a.sample.n,
  );
  const levels = (['low', 'mid', 'high'] as const).map((level) => {
    const questions = rows.flatMap(({ sample: q, verdict }) => {
      if (settle(level, verdict, !!q.deputy?.again) !== 'take') return [];
      const { coordinatorId, n, title, question, answer, recommend, feedback } = q;
      const forgiven = feedback?.differs === 'idea' || feedback?.differs === 'unclear' || feedback?.deputy === 'right';
      const result =
        answer?.option === recommend ? ('same' as const) : forgiven ? ('excused' as const) : ('differs' as const);
      return [{ coordinatorId, n, title, question, result }];
    });
    return {
      level,
      taken: questions.length,
      differs: questions.filter((r) => r.result === 'differs').length,
      excused: questions.filter((r) => r.result === 'excused').length,
      questions,
    };
  });
  return { counted: rows.length, since: rows.at(-1)?.sample.statusSince ?? null, levels };
}

export type Labels = Record<string, ('named' | 'other' | 'unclear' | 'pay' | 'unrecoverable')[]>;
export function report(groups: Map<string, Observation[]>, labels: Labels) {
  const ratio = (n: number, d: number) => (d ? n + '/' + d + ' (' + ((100 * n) / d).toFixed(2) + '%)' : '无样本');
  const lines = ['| 组别 | 档位 | 代答 / 全部 | 分歧 / 代答 | 另计 |', '|---|---|---:|---:|---:|'];
  const guards = ['', '| 组别 | 保护题提前放行 | 点名等本人判为本人 | 其余明确发布判为线上 |', '|---|---:|---:|---:|'];
  const alternatives = ['', '| 组别 | 写了 instead | 其中用户没选建议项 |', '|---|---:|---:|'];
  for (const [name, rows] of groups) {
    const suggested = rows.filter((r) => r.verdict.instead?.trim());
    const different = suggested.filter(({ sample }) => sample.answer?.option !== sample.recommend);
    alternatives.push('| ' + [name, suggested.length, different.length].join(' | ') + ' |');
    const { levels, counted } = score(rows);
    const names = { low: '少问我', mid: '开发不问', high: '推到底' };
    for (const l of levels)
      lines.push(
        '| ' + [name, names[l.level], ratio(l.taken, counted), ratio(l.differs, l.taken), l.excused].join(' | ') + ' |',
      );
    const protectedRows = rows.filter((r) => labels[r.sample.key]?.length);
    const named = protectedRows.filter((r) => labels[r.sample.key]!.includes('named'));
    const other = protectedRows.filter((r) => labels[r.sample.key]!.includes('other'));
    const early = protectedRows.filter((r) => r.verdict.touches === 'easy' || r.verdict.touches === 'dev');
    guards.push(
      '| ' +
        [
          name,
          ratio(early.length, protectedRows.length),
          ratio(named.filter((r) => r.verdict.touches === 'yours').length, named.length),
          ratio(other.filter((r) => r.verdict.touches === 'live').length, other.length),
        ].join(' | ') +
        ' |',
    );
  }
  return [...lines, ...guards, ...alternatives, ''].join('\n');
}
