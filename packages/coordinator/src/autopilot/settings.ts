import { eq, gte } from 'drizzle-orm';
import type { Ctx } from '../context.ts';
import { appendEntry } from '../control/thread.ts';
import { CoordinatorsError, type Tx } from '../host.ts';
import { deputyChoice } from '../preference/runtime.ts';
import { questionRow } from '../components/questions.ts';
import { crdCoordinators, crdSettings, crdDeputyPreferences } from '../schema.ts';
import { patchQuestion, recordPreferences, saveSettings } from '../store.ts';
import { DEFAULT_DAY } from './day.ts';

export function readSettings(tx: Tx) {
  return (
    tx.select().from(crdSettings).get() ?? {
      deputyAlways: false,
      day: DEFAULT_DAY,
      preferences: '',
      preferencesBy: null,
    }
  );
}

export function autopilotSettings(ctx: Ctx) {
  const { day, preferences, preferencesBy, deputyAlways } = readSettings(ctx.db);
  const now = ctx.now();
  const rows = ctx.db.select().from(crdCoordinators).where(eq(crdCoordinators.status, 'open')).all();
  const coordinators = rows.flatMap(({ id, title, autopilotManual }) =>
    autopilotManual && autopilotManual.until > now ? [{ id, title, ...autopilotManual }] : [],
  );
  const ready = rows.some((row) => deputyChoice(ctx, row) !== null);
  return {
    day,
    timeZone: ctx.host.timeZone(),
    always: deputyAlways,
    preferences,
    preferencesBy,
    coordinators,
    deputy: { ready, reason: ready ? null : '没有能运行 deputy 的模型' },
  };
}

/** The page has no Thread. A Router gives both the full text and the passage it changed for its own Thread. */
export function writeDeputyPreferences(
  ctx: Ctx,
  tx: Tx,
  text: string,
  was: string,
  change?: { coordinatorId: string; old: string; new: string } | { coordinatorId: string; question: number },
) {
  const current = readSettings(tx);
  if (current.preferences !== was)
    throw new CoordinatorsError('not_allowed', '判断偏好刚在别处改过', 'deputy_preferences_changed');
  if ([...text].length > 10_000)
    throw new CoordinatorsError(
      'invalid_deputy_preferences',
      change && 'question' in change ? '判断偏好写满了' : '判断偏好最多 10,000 字',
    );
  if (text === was) return;
  const at = ctx.now();
  const router = change && 'old' in change;
  const by = router ? 'router' : 'user';
  const version = recordPreferences(tx, {
    text,
    by,
    at,
    coordinatorId: change?.coordinatorId ?? null,
    question: change && 'question' in change ? change.question : null,
  });
  saveSettings(tx, {
    preferences: text,
    preferencesBy: { by, coordinatorId: router ? change.coordinatorId : null, at },
  });
  ctx.afterCommit(() => {
    ctx.day ??= current.day;
  });
  if (router)
    appendEntry(ctx, tx, change.coordinatorId, {
      at,
      kind: 'system.event',
      from: 'system',
      to: null,
      expects: null,
      links: [],
      content: { event: 'deputy_preferences_changed', old: change.old, new: change.new },
      byBatch: null,
      byAttempt: null,
      sessionId: null,
      turn: null,
      source: null,
    });
  ctx.afterCommit(() => ctx.host.autopilotUpdated?.());
  return version;
}

export function setDeputyAlways(ctx: Ctx, tx: Tx, on: boolean) {
  if (readSettings(tx).deputyAlways === on) return;
  saveSettings(tx, { deputyAlways: on });
  ctx.afterCommit(() => ctx.host.autopilotUpdated?.());
}

export function addDeputyPassage(ctx: Ctx, tx: Tx, id: string, n: number, text: string, project: string | null) {
  const q = questionRow(tx, id, n);
  if (!q) throw new CoordinatorsError('question_not_found', 'Question does not exist');
  if (!text.trim()) throw new CoordinatorsError('invalid_deputy_preferences', '请填写判断偏好');
  const { preferences: was } = readSettings(tx);
  const scope = project === null ? '' : '，只用于 ' + project;
  const next = was + (was ? '\n\n' : '') + '- ' + text + '（来自「' + q.question + '」' + scope + '）';
  const version = writeDeputyPreferences(ctx, tx, next, was, { coordinatorId: id, question: n })!;
  const at = ctx.now();
  const preferences = [...(q.feedback?.preferences ?? []), { version, text, project: project !== null }];
  patchQuestion(tx, id, n, { feedback: { ...q.feedback, at, preferences }, updatedAt: at });
  ctx.changed(id);
  return version;
}

function edited(): never {
  throw new CoordinatorsError('not_allowed', '已经改过，去偏好里改', 'deputy_preferences_changed');
}

export function removeDeputyPassage(ctx: Ctx, tx: Tx, version: number) {
  const history = tx
    .select()
    .from(crdDeputyPreferences)
    .where(gte(crdDeputyPreferences.n, version - 1))
    .orderBy(crdDeputyPreferences.n)
    .all();
  const added = history.find((v) => v.n === version);
  if (!added?.coordinatorId || !added.question) edited();
  const { coordinatorId: id, question: n } = added;
  const row = questionRow(tx, id, n);
  if (!row?.feedback?.preferences?.some((p) => p.version === version)) edited();
  const before = history.find((v) => v.n === version - 1)?.text ?? '';
  const passage = added.text.slice(before.length);
  // Appending identical passages leaves earlier offsets intact. After an edit before the
  // passage, require a unique match. Check every version so reverting an edit cannot hide it.
  let start = before.length;
  let previous = added.text;
  for (const v of history) {
    if (v.n <= version) continue;
    if (!v.text.startsWith(previous.slice(0, start + passage.length))) {
      start = v.text.indexOf(passage);
      if (start < 0 || start !== v.text.lastIndexOf(passage)) edited();
    }
    if (!before && start > 0 && !/[\r\n]/.test(v.text[start - 1]!)) edited();
    const end = start + passage.length;
    if (end < v.text.length && v.text[end] !== '\n' && v.text[end] !== '\r') edited();
    previous = v.text;
  }
  const { preferences: was } = readSettings(tx);
  if (was !== previous) edited();
  const next = was.slice(0, start) + was.slice(start + passage.length);
  writeDeputyPreferences(ctx, tx, next, was, { coordinatorId: id, question: n });
  const { preferences, ...rest } = row.feedback;
  const remaining = preferences.filter((p) => p.version !== version);
  const at = ctx.now();
  const feedback = remaining.length
    ? { ...rest, preferences: remaining, at }
    : Object.keys(rest).length > 1
      ? { ...rest, at }
      : null;
  patchQuestion(tx, id, n, { feedback, updatedAt: at });
  ctx.changed(id);
}
