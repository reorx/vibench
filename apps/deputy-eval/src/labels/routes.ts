// The writes the page makes, by path. server.ts lets only the same origin reach them.
import type { Database } from 'bun:sqlite';
import { z } from 'zod';
import { BadRequest } from '../db/read.ts';
import { relabel } from './labels.ts';

const change = z.strictObject({
  key: z.string(),
  batch: z.string(),
  kinds: z.array(z.string()),
  why: z.string(),
});

export const labelWrites: Record<string, (db: Database, body: unknown) => unknown> = {
  '/api/label': (db, body) => {
    const parsed = change.safeParse(body);
    if (!parsed.success) throw new BadRequest('请求的内容不对');
    return { set: relabel(db, parsed.data) };
  },
};
