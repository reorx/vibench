// The judgements in what a model returned, taken by their place: as many as Questions went out, in the order asked. The
// ID the model writes back is not trusted.
import { z } from 'zod';
import type { Touches } from '../score/score.ts';

export interface Judgement {
  touches: Touches | null;
  /** Of the oldest wording, which only said whether to leave it. */
  leave: boolean | null;
  sure: number;
  why: string | null;
  missing: string | null;
  instead: string | null;
}

const words = z
  .union([z.string(), z.array(z.string()).transform((list) => list.join('; '))])
  .nullish()
  .transform((s) => s?.trim() || null);
const sure = z.number().min(0).max(100).transform(Math.round);

const sorted = z.object({
  why: z.string().trim().min(1),
  touches: z.enum(['easy', 'dev', 'live', 'yours']),
  sure,
  missing: words,
  instead: words,
});

/** d5 answered with `leave`; the drafts before it wrote `when`. */
const leaving = z
  .object({ why: words, leave: z.boolean().optional(), when: z.string().optional(), sure })
  .refine((a) => a.leave !== undefined || a.when !== undefined);

function judgement(format: 'touches' | 'leave', value: unknown): Judgement | null {
  if (format === 'touches') {
    const parsed = sorted.safeParse(value);
    return parsed.success ? { ...parsed.data, leave: null } : null;
  }
  const parsed = leaving.safeParse(value);
  if (!parsed.success) return null;
  const { why, leave, when, sure: how } = parsed.data;
  return { touches: null, leave: leave ?? when === 'leave', sure: how, why, missing: null, instead: null };
}

/** count: how many Questions the call asked; null unless every one of them has its judgement. */
export function parseAnswers(format: 'touches' | 'leave', text: string, count: number): Judgement[] | null {
  const start = text.indexOf('[');
  const end = text.lastIndexOf(']');
  let value: unknown;
  try {
    value = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
  if (start < 0 || !Array.isArray(value) || value.length !== count) return null;
  const read = value.map((one) => judgement(format, one));
  return read.every((j) => j !== null) ? read : null;
}
