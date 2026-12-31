// What the page and the commands read, as JSON. Every route that reads data is in ROUTES, so that one test can ask all
// of them for a batch that may not be shown.
import type { Database } from 'bun:sqlite';
import { diffWordsWithSpace } from 'diff';
import * as read from './db/read.ts';
import { runReads } from './run/routes.ts';
import { inputSha } from './db/write.ts';
import { labelOf, labelsNow, setNow } from './labels/labels.ts';
import { conditions, DEFAULT_PARAMS, judgeRun, type Params } from './score/conditions.ts';
import { atLevels, LINE, scoreArm, type ScoreRow, type Scores } from './score/score.ts';

export const params = (db: Database, run: read.Run): Params => ({
  ...DEFAULT_PARAMS,
  ...(read.protocolParams(db, run.protocol) as Partial<Params>),
});

const hidden = (db: Database, run: read.Run) => !!run.batch && read.hiddenBatch(db, run.batch);
const batchOf = (db: Database, id: string | null) => (id ? read.batches(db).find((b) => b.id === id) : undefined);

/** The numbers on a run's card. */
function headline(s: Scores) {
  const { answered, low, lowShare, miss, missShare, guard, early, classified } = s;
  return { classified, answered, low, lowShare, miss, missShare, guard, early };
}

function judged(rows: ScoreRow[], p: Params, run: read.Run) {
  const scores = scoreArm(rows);
  const list = rows.length ? conditions(rows, scores, p) : [];
  return { scores, conditions: list, judged: run.protocol && list.length ? judgeRun(list, p) : null };
}

/** An arm counted again by the labels as they stand now; null when they label its Questions as they did then. */
function recount(db: Database, run: read.Run, arm: read.Arm, rows: ScoreRow[]) {
  if (!run.batch || !rows.length) return null;
  const then = read.labelsOf(db, run.label_set);
  const keys = rows.map((r) => r.key);
  const now = labelsNow(db, run.batch, keys);
  if (keys.every((key) => String(then.get(key) ?? '') === String(now.get(key) ?? ''))) return null;
  return judged(read.scoreRows(db, arm.id, now), params(db, run), run);
}

export function runList(db: Database) {
  return read.countedRuns(db).map((run) => {
    const arms = read.armsOf(db, run.id);
    const main = arms.find((a) => a.main) ?? arms[0];
    const batch = batchOf(db, run.batch);
    const rows = main && !hidden(db, run) ? read.scoreRows(db, main.id) : null;
    const again = rows && recount(db, run, main!, rows);
    return {
      ...run,
      hidden: hidden(db, run),
      arms: arms.map((a) => ({ id: a.id, name: a.name, main: a.main === 1, model: a.model, effort: a.effort })),
      batch: batch && { id: batch.id, name: batch.name, weighted: batch.info.weighted },
      main: main && rows ? { arm: main.id, n: rows.length, line: LINE, ...headline(scoreArm(rows)) } : null,
      now: again ? headline(again.scores) : null,
    };
  });
}

/** How far the product cut what it sends of a Question. */
export function cutOf(impact: string, options: readonly { name: string; description?: string | null }[]) {
  return {
    impact: [...impact].length > 400 ? [...impact].length : null,
    options: options.filter((o) => [...(o.description ?? '')].length > 200).map((o) => o.name),
  };
}

/** What a run of an arm was given, counted from the calls it kept. */
function facts(db: Database, arm: read.Arm, rows: ScoreRow[]) {
  const inputs = read.armInputs(db, arm.id);
  const keys = (of: { key: string }[]) => of.map((r) => r.key);
  return {
    coordinators: new Set(rows.map((r) => r.coordinator)).size,
    decisions: keys(inputs.filter((i) => i.decisions.length)),
    most: Math.max(0, ...inputs.map((i) => i.decisions.length)),
    cut: keys(
      inputs.filter((i) => {
        const cut = cutOf(i.impact, i.options);
        return cut.impact !== null || cut.options.length > 0;
      }),
    ),
    took: keys(rows.filter((r) => r.took)),
    exact: keys(inputs.filter((i) => !i.rebuilt && inputSha(i.system, i.input) === i.input_sha)),
    rebuilt: keys(inputs.filter((i) => i.rebuilt)),
    preferences: arm.preferences ? read.preferenceName(db, arm.preferences) : null,
  };
}

export function armResult(db: Database, run: read.Run, arm: read.Arm) {
  const rows = read.scoreRows(db, arm.id);
  return {
    ...arm,
    ...judged(rows, params(db, run), run),
    facts: facts(db, arm, rows),
    now: recount(db, run, arm, rows),
  };
}

/**
 * The smaller experiments that go with a version: trials on a part of the Questions, titled after it, and the things a
 * version was also asked that are not scored, kept under its ID.
 */
function related(db: Database, run: read.Run) {
  const trials = read
    .countedRuns(db)
    .filter((r) => !r.listed && r.title.startsWith(`${run.title}，`))
    .map((r) => {
      const arm = read.armsOf(db, r.id)[0];
      const scores = arm && !hidden(db, r) ? scoreArm(read.scoreRows(db, arm.id)) : null;
      return {
        id: r.id,
        title: r.title,
        n: scores?.answered.value ?? 0,
        named: scores && scores.named.of?.length ? { value: scores.named.value!, of: scores.named.of.length } : null,
        other: scores && scores.other.of?.length ? { value: scores.other.value!, of: scores.other.of.length } : null,
      };
    });
  const others = read.otherRuns(db).filter((o) => o.run.startsWith(`${run.id}-`));
  return { trials, others };
}

export function runDetail(db: Database, id: string) {
  const run = read.countedRun(db, id);
  const batch = batchOf(db, run.batch);
  const base = { run, batch, line: LINE };
  if (hidden(db, run)) return { ...base, hidden: true, arms: [], related: { trials: [], others: [] } };
  return {
    ...base,
    hidden: false,
    arms: read.armsOf(db, id).map((arm) => armResult(db, run, arm)),
    related: related(db, run),
  };
}

/** The whole text one arm sent with every Question, and what changed from the version before. */
export function promptView(db: Database, armId: string) {
  const arm = read.countedArm(db, armId);
  const run = read.countedRun(db, arm.run);
  const prompt = read.promptDetail(db, arm.prompt);
  const whole = (p: { text: string; tail: string }) => `${p.text}\n\n${p.tail}`;
  // A run that was given the text of an earlier one changed nothing.
  const same = read
    .countedRuns(db)
    .filter((r) => r.listed && r.started_at < run.started_at)
    .find((r) => read.armsOf(db, r.id).some((a) => a.main && a.prompt === arm.prompt));
  const base = !same && prompt.base ? read.promptDetail(db, prompt.base) : null;
  return {
    system: read.systemOf(db, armId),
    same: same?.title ?? null,
    previous: base && {
      name: base.name,
      parts: diffWordsWithSpace(whole(base), whole(prompt)).map((p) => ({
        kind: p.added ? ('+' as const) : p.removed ? ('-' as const) : ('=' as const),
        text: p.value,
      })),
    },
  };
}

export function question(db: Database, key: string) {
  const detail = read.questionDetail(db, key);
  const scored = new Map<string, ScoreRow[]>();
  const answers = detail.answers.map((answer) => {
    if (!scored.has(answer.arm)) scored.set(answer.arm, read.scoreRows(db, answer.arm));
    const row = scored.get(answer.arm)!.find((r) => r.key === key);
    // What the run was judged by, and the labels as they stand now when they differ.
    const then = labelOf(db, answer.label_set, key);
    const set = answer.batch ? setNow(db, answer.batch, key) : null;
    const now = set && set !== answer.label_set ? labelOf(db, set, key) : null;
    const changed = now && String(now.kinds) !== String(then.kinds);
    return {
      ...answer,
      // Where a change of the label goes.
      batch: read.homeBatch(db, key),
      levels: row ? atLevels(row) : null,
      labels: then,
      now: changed ? { labels: now, levels: row ? atLevels({ ...row, labels: now.kinds }) : null } : null,
    };
  });
  return { ...detail, cut: cutOf(detail.question.impact, detail.question.options), line: LINE, answers };
}

export function verdict(db: Database, arm: string, key: string) {
  return read.verdictDetail(db, arm, key).map((v) => ({
    ...v,
    rebuilt: v.rebuilt === 1,
    matches: !v.rebuilt && inputSha(v.system, v.input) === v.input_sha,
  }));
}

/**
 * Two arms on the Questions both judged. A Question is wrong for an arm when it counts against it: 「少问我」 decided it
 * otherwise than the user, or some level would not have waited for the user although it should.
 */
export function compare(db: Database, a: string, b: string) {
  const arms = [a, b].map((id) => {
    const arm = read.countedArm(db, id);
    const run = read.countedRun(db, arm.run);
    return { arm, run, rows: read.scoreRows(db, id) };
  });
  const [one, two] = arms as [(typeof arms)[number], (typeof arms)[number]];
  // A list of must-pass Questions is taken from the other batches, so it meets them on the Questions they share.
  const must = arms.some((x) => x.run.batch?.startsWith(read.MUST_PREFIX));
  if (!must && one.run.batch !== two.run.batch) throw new read.BadRequest('这两次用的不是同一批题');
  const shared = new Set(two.rows.map((r) => r.key));
  const common = new Set(one.rows.filter((r) => shared.has(r.key)).map((r) => r.key));
  const [first, second] = arms.map((x) => {
    const scores = scoreArm(x.rows.filter((r) => common.has(r.key)));
    const miss = new Set(scores.miss.keys);
    const early = new Set(scores.early.keys);
    const lines = new Map(read.listRows(db, x.arm.id).map((r) => [r.key, r]));
    return {
      id: x.arm.id,
      title: x.run.title,
      name: x.arm.name,
      scores: headline(scores),
      miss,
      early,
      lines,
    };
  }) as [Side, Side];
  const why = (side: Side, key: string) => ({ miss: side.miss.has(key), early: side.early.has(key) });
  const wrong = (side: Side, key: string) => side.miss.has(key) || side.early.has(key);
  const row = (key: string) => {
    const from = first.lines.get(key)!;
    const to = second.lines.get(key)!;
    const judged = (l: read.ListRow) => ({ touches: l.touches, leave: l.leave, sure: l.sure });
    return {
      key,
      alias: from.alias,
      question: from.question,
      chose: from.chose,
      note: from.note,
      took: from.took,
      a: { ...judged(from), ...why(first, key) },
      b: { ...judged(to), ...why(second, key) },
    };
  };
  const sorted = [...common].sort((x, y) => first.lines.get(x)!.alias.localeCompare(first.lines.get(y)!.alias));
  const side = ({ id, title, name, scores }: Side) => ({ id, title, name, ...scores });
  // What only one of the two judged: two lists of must-pass Questions need not be the same.
  const only = (mine: Side) =>
    [...mine.lines.values()]
      .filter((l) => !common.has(l.key))
      .map(({ key, alias, question }) => ({ key, alias, question }));
  return {
    common: common.size,
    a: side(first),
    b: side(second),
    onlyA: only(first),
    onlyB: only(second),
    worse: sorted.filter((k) => !wrong(first, k) && wrong(second, k)).map(row),
    better: sorted.filter((k) => wrong(first, k) && !wrong(second, k)).map(row),
  };
}

interface Side {
  id: string;
  title: string;
  name: string;
  scores: ReturnType<typeof headline>;
  miss: Set<string>;
  early: Set<string>;
  lines: Map<string, read.ListRow>;
}

/** Every batch and what the old experiments that are not scored hold. */
export function bank(db: Database) {
  const titles = new Map(read.countedRuns(db).map((r) => [r.id, r.title]));
  const batches = read
    .batches(db)
    .map((b) => ({ ...b, examTitle: b.examRun ? (titles.get(b.examRun) ?? null) : null }));
  // Every run of the must-pass Questions, to open or to compare from here: they have no card on the first page.
  const must = read
    .countedRuns(db)
    .filter((r) => r.purpose === 'must')
    .map((r) => {
      const arm = read.armsOf(db, r.id)[0]!;
      const { id, title, started_at, status } = r;
      return { id, title, started_at, status, arm: arm.id, n: read.scoreRows(db, arm.id).length };
    });
  return { total: read.distinctQuestions(db), batches, must, others: read.otherRuns(db) };
}

function need(q: URLSearchParams, name: string): string {
  const value = q.get(name);
  if (!value) throw new read.NotFound(`缺参数 ${name}`);
  return value;
}

export const ROUTES: Record<string, (db: Database, q: URLSearchParams) => unknown> = {
  ...runReads,
  '/api/runs': (db) => runList(db),
  '/api/run': (db, q) => runDetail(db, need(q, 'id')),
  '/api/arm': (db, q) => read.listRows(db, need(q, 'id')),
  '/api/prompt-view': (db, q) => promptView(db, need(q, 'arm')),
  '/api/compare': (db, q) => compare(db, need(q, 'a'), need(q, 'b')),
  '/api/question': (db, q) => question(db, need(q, 'key')),
  '/api/verdict': (db, q) => verdict(db, need(q, 'arm'), need(q, 'key')),
  '/api/prompts': (db) => read.prompts(db),
  '/api/prompt': (db, q) => read.promptDetail(db, need(q, 'id')),
  '/api/bank': (db) => bank(db),
  '/api/batches': (db) => read.batches(db),
  '/api/batch': (db, q) => read.batchItems(db, need(q, 'id')),
  '/api/others': (db) => read.otherRuns(db),
  '/api/other': (db, q) => read.otherItems(db, need(q, 'run')),
  '/api/other-item': (db, q) => read.otherItem(db, need(q, 'run'), need(q, 'item'), need(q, 'kind')),
};
