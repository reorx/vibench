import { DEPUTY_PROMPT, DEPUTY_PROMPT_FIXED } from '@vibench/prompts';
import { and, desc, eq, gt } from 'drizzle-orm';
import type { Ctx } from '../context.ts';
import { CoordinatorsError, type Tx } from '../host.ts';
import { crdDeputyPrompts, crdSettings } from '../schema.ts';
import { recordPrompt, saveSettings } from '../store.ts';

// The deputy's system prompt (kb/plans/2026-12-31-autopilot-launch/index.md): Vibench's own or the user's, one for the
// host. What is kept is the template; each session of the deputy fills it as it starts and remembers which version it
// had, so that another version takes a new session and the accuracy counts one version only.

const LIMIT = 20_000;

/** The user's version in force; null: Vibench's own is. */
const chosen = (tx: Tx) => tx.select({ n: crdSettings.deputyPrompt }).from(crdSettings).get()?.n ?? null;

function lastBuiltin(tx: Tx) {
  return tx
    .select()
    .from(crdDeputyPrompts)
    .where(eq(crdDeputyPrompts.by, 'builtin'))
    .orderBy(desc(crdDeputyPrompts.n))
    .limit(1)
    .get();
}

/** At start: an update can come with another one. */
export function keepBuiltinPrompt(tx: Tx, at: string): void {
  if (lastBuiltin(tx)?.text !== DEPUTY_PROMPT) recordPrompt(tx, { text: DEPUTY_PROMPT, by: 'builtin', at });
}

export function currentPrompt(tx: Tx) {
  const n = chosen(tx);
  return n === null ? lastBuiltin(tx)! : tx.select().from(crdDeputyPrompts).where(eq(crdDeputyPrompts.n, n)).get()!;
}

/** The user changed it, and an update brought another one of Vibench's own since. */
function isOutdated(tx: Tx): boolean {
  const n = chosen(tx);
  if (n === null) return false;
  const newer = and(eq(crdDeputyPrompts.by, 'builtin'), gt(crdDeputyPrompts.n, n));
  return tx.select({ n: crdDeputyPrompts.n }).from(crdDeputyPrompts).where(newer).limit(1).get() !== undefined;
}

export function deputyPrompt(tx: Tx) {
  const { text, by, at } = currentPrompt(tx);
  return {
    text,
    builtin: DEPUTY_PROMPT,
    fixed: [...DEPUTY_PROMPT_FIXED],
    changedAt: by === 'user' ? at : null,
    outdated: isOutdated(tx),
  };
}

/**
 * The user's text, as they wrote it. was: the one they saw. Vibench's own word for word goes back to following it,
 * as a version of its own: the accuracy starts again. No session is touched: the next Question finds the version changed.
 */
export function writeDeputyPrompt(ctx: Ctx, tx: Tx, text: string, was: string): void {
  const current = currentPrompt(tx);
  if (current.text !== was)
    throw new CoordinatorsError('not_allowed', '系统提示词刚在别处改过', 'deputy_prompt_changed');
  if (!text.trim()) throw new CoordinatorsError('invalid_deputy_prompt', '系统提示词不能是空的');
  if ([...text].length > LIMIT) throw new CoordinatorsError('invalid_deputy_prompt', '系统提示词最多 20,000 字');
  const builtin = text === DEPUTY_PROMPT;
  if (builtin ? current.by === 'builtin' : text === was && !isOutdated(tx)) return;
  const n = recordPrompt(tx, { text, by: builtin ? 'builtin' : 'user', at: ctx.now() });
  saveSettings(tx, { deputyPrompt: builtin ? null : n });
  ctx.afterCommit(() => ctx.host.autopilotUpdated?.());
}
