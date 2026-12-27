import type { CoordinatorWorkReport, CoordinatorWorkReportCommits, ReportCommit } from '@vibench/http';
import { playback } from '@vibench/work-report/at.ts';
import { gaps as findGaps } from '@vibench/work-report/gaps.ts';
import { layout } from '@vibench/work-report/layout.ts';
import { moments as findMoments, type Moment } from '@vibench/work-report/moments.ts';
import { stats as countAll } from '@vibench/work-report/stats.ts';
import { type Words, wordsFor } from './text.ts';

// What the chart and the replay draw, from the report's data: the sums, the state at a moment, the key
// moments, the gaps and the days are lib/work-report's; this only puts them in the shape the drawing
// walks over (times in ms, workers and tasks by reference) and adds the wording for one reader.

/** The commits as the page holds them: read on their own after the report. */
export type CommitsView = CoordinatorWorkReportCommits | { state: 'loading' };

export interface ReportInput {
  report: CoordinatorWorkReport;
  commits: CommitsView;
  /** The public version: the data is already public (lib/work-report/public.ts), only the words change. */
  pub: boolean;
  /** Where the clock and the days are read. */
  timeZone?: string;
}

export const MINUTE = 60_000;
export const HOUR = 3_600_000;
const DAY = 86_400_000;

export interface Interval {
  a: number;
  b: number;
  live: boolean;
}
export interface Span extends Interval {
  tasks: number[];
  w: number;
}
export interface MWorker {
  i: number;
  name: string;
  /** How this reader sees it: the name, or the role and the agent in the public version. */
  label: string;
  /** Role and agent, under the name in the user's own version. */
  sub: string;
  open: Interval[];
  spans: Span[];
}
export interface Segment {
  a: number;
  b: number;
  w: number;
  live: boolean;
  /** Assigned in the middle of this span: counted from the assignment, not again in the sums. */
  joined: boolean;
  /** When joined: the Tasks the Worker was already on, which the sums count this stretch on. */
  along: number[];
}
export interface MCommit {
  at: number;
  /** c: changed code, d: only documents, q: not known whose. */
  kind: 'c' | 'd' | 'q';
  w: number | null;
  tasks: number[];
  title: string | null;
}
export interface MArtifact {
  n: number;
  version: number;
  title: string;
  at: number;
  w: number;
  tasks: number[];
}
export interface MQuestion {
  n: number;
  group: number;
  a: number;
  b: number;
  open: boolean;
}
export interface MTask {
  n: number;
  title: string;
  created: number;
  moves: { at: number; s: string }[];
  segments: Segment[];
  arts: MArtifact[];
  /** The work counted for it, without the joined part counted twice elsewhere. */
  work: number;
  closedAt: number | null;
  workers: number[];
}
export interface MDay {
  i: number;
  from: number;
  to: number;
  workers: number;
  tasksDone: number;
  workMs: number;
  commits: number;
  tasks: { n: number; continued: boolean; continues: boolean; workMs: number }[];
  /** The longest 12 when the day has more than 20 Tasks. */
  visible: Set<number>;
  other: { a: number; b: number }[] | null;
  loose: Segment[];
  /** Tasks made this day that no Worker worked on. */
  rest: number[];
}
export type ReportEvent =
  | { at: number; kind: 'start' | 'again'; w: number; tasks: number[] }
  | { at: number; kind: 'back'; w: number; tasks: number[]; arts: number; took: number }
  | { at: number; from: number; kind: 'commit'; w: number; commits: MCommit[] }
  | { at: number; kind: 'done' | 'dropped'; task: number }
  | { at: number; kind: 'ask'; count: number }
  | { at: number; kind: 'answer' | 'say'; w: number | null };

export type Model = ReturnType<typeof buildModel>;

const AGENT: Record<string, string> = { claude: 'Claude', codex: 'Codex', agy: 'Antigravity', pi: 'Pi' };

/** The offset of the time zone at a moment, in ms: the clock is the UTC clock of `at + offset`. */
function offsetAt(at: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(at);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const local = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return local - Math.floor(at / 1000) * 1000;
}

export function union(list: { a: number; b: number }[]) {
  const out: { a: number; b: number }[] = [];
  for (const { a, b } of [...list].sort((x, y) => x.a - y.a)) {
    const last = out.at(-1);
    if (last && a <= last.b) last.b = Math.max(last.b, b);
    else out.push({ a, b });
  }
  return out;
}

/** Each span in the lowest free lane: how many lanes are in use at a moment is how many were working. */
export function packed(spans: { a: number; b: number }[]) {
  const free: number[] = [];
  const out: { a: number; b: number; lane: number }[] = [];
  for (const s of [...spans].sort((x, y) => x.a - y.a)) {
    let lane = free.findIndex((e) => e <= s.a);
    if (lane < 0) lane = free.length;
    free[lane] = s.b;
    out.push({ a: s.a, b: s.b, lane });
  }
  return { lanes: out, count: free.length };
}

function commitsOf(view: CommitsView): readonly ReportCommit[] {
  return view.state === 'ready' ? view.commits : [];
}

export function buildModel({ report, commits: view, pub, timeZone }: ReportInput) {
  const zone = timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const W: Words = wordsFor(pub);
  const raw = commitsOf(view);
  const begin = Date.parse(report.createdAt);
  const end = Math.max(begin + MINUTE, Date.parse(report.endedAt ?? report.asOf));
  const off = offsetAt(begin, zone);
  const local = (at: number) => at + off;
  const dayNo = (at: number) => Math.floor(local(at) / DAY) - Math.floor(local(begin) / DAY);
  const ms = (s: string | null) => (s === null ? end : Date.parse(s));

  const byName = new Map<string, number>();
  const workers: MWorker[] = report.workers.map((w, i) => {
    byName.set(w.name, i);
    const role = w.role ?? (pub ? W.worker : '');
    const agent = AGENT[w.agent] ?? w.agent;
    return {
      i,
      name: w.name,
      label: pub ? `${role} · ${agent}` : w.name,
      sub: [w.role, agent].filter(Boolean).join(' · '),
      open: w.open.map((o) => ({ a: ms(o.from), b: ms(o.to), live: o.to === null })),
      spans: w.spans.map((s) => ({ a: ms(s.from), b: ms(s.to), live: s.to === null, tasks: s.tasks, w: i })),
    };
  });
  const spans = workers.flatMap((w) => w.spans).sort((x, y) => x.a - y.a);
  const workerOf = (name: string | null) => (name === null ? null : (byName.get(name) ?? null));

  const commits: MCommit[] = raw
    .map((c) => ({
      at: Math.min(end, Math.max(begin, Date.parse(c.at))),
      kind: (c.worker === null ? 'q' : c.code ? 'c' : 'd') as MCommit['kind'],
      w: workerOf(c.worker),
      tasks: c.tasks,
      title: c.title,
    }))
    .sort((x, y) => x.at - y.at);
  const mine = commits.filter((c) => c.kind !== 'q');

  const qs: MQuestion[] = report.questions.map((q) => ({
    n: q.n,
    group: q.group,
    a: ms(q.askedAt),
    b: ms(q.closedAt),
    open: q.closedAt === null,
  }));
  const you = report.you.map((y) => ({ at: ms(y.at), kind: y.kind, w: workerOf(y.worker) }));

  const days0 = layout(report, zone);
  // A Task's segments over the whole report: the days cut them at midnight, joined back here.
  const segments = new Map<number, Segment[]>();
  for (const day of days0)
    for (const t of day.tasks)
      for (const s of t.spans) {
        const w = byName.get(s.worker)!;
        const list = segments.get(t.n) ?? [];
        const last = list.at(-1);
        if (last && last.w === w && last.b === s.from && s.from === day.from) last.b = s.to;
        else {
          const own = workers[w]!.spans.find((x) => x.a <= s.from && s.from < Math.max(x.b, x.a + 1));
          const joined = !!own && own.a < s.from;
          list.push({ a: s.from, b: s.to, w, live: false, joined, along: joined ? own.tasks.filter((n) => n !== t.n) : [] });
        }
        segments.set(t.n, list);
      }
  for (const list of segments.values())
    for (const s of list) s.live = workers[s.w]!.spans.some((x) => x.live && x.a <= s.a && s.b >= end);

  const arts: MArtifact[] = report.artifacts.map((x) => {
    const w = byName.get(x.worker) ?? -1;
    const at = ms(x.at);
    const near = [...segments].filter(([, list]) =>
      list.some((s) => s.w === w && s.a <= at + 6000 && s.b >= at - 6000),
    );
    const tasks = near.length
      ? near.map(([n]) => n)
      : (workers[w]?.spans.filter((s) => s.a <= at + 6000).at(-1)?.tasks ?? []);
    return { n: x.n, version: x.version, title: x.title, at, w, tasks };
  });

  const tasks: MTask[] = report.tasks.map((t) => {
    const segs = (segments.get(t.n) ?? []).sort((x, y) => x.a - y.a);
    const moves = t.moves.map((m) => ({ at: ms(m.at), s: m.status as string }));
    const last = moves.at(-1);
    return {
      n: t.n,
      title: t.title,
      created: ms(t.createdAt),
      moves,
      segments: segs,
      arts: arts.filter((a) => a.tasks.includes(t.n)),
      work: segs.filter((s) => !s.joined).reduce((x, s) => x + s.b - s.a, 0),
      closedAt: last && (last.s === 'done' || last.s === 'dropped') ? last.at : null,
      workers: [...new Set(segs.map((s) => s.w))],
    };
  });
  const task = new Map(tasks.map((t) => [t.n, t]));
  const worked = new Set(tasks.filter((t) => t.segments.length).map((t) => t.n));

  const days: MDay[] = days0
    .map((d, index) => {
      const i = dayNo(d.from);
      const inDay = (at: number) => at >= d.from && at < (index === days0.length - 1 ? d.to + 1 : d.to);
      return {
        i,
        from: d.from,
        to: d.to,
        workers: d.workers,
        tasksDone: d.tasksDone,
        workMs: d.workMs,
        commits: mine.filter((c) => inDay(c.at)).length,
        tasks: d.tasks.filter((t) => worked.has(t.n)),
        visible: new Set(d.visible.map((t) => t.n)),
        other: d.other ? d.other.spans.map((s) => ({ a: s.from, b: s.to })) : null,
        loose: d.loose.map((s) => ({ a: s.from, b: s.to, w: byName.get(s.worker)!, live: false, joined: false, along: [] })),
        rest: d.tasks.filter((t) => !worked.has(t.n) && !t.continued).map((t) => t.n),
        hasYou: you.some((y) => inDay(y.at)),
      };
    })
    .filter((d) => d.workers || d.hasYou || d.rest.length);

  // Gaps of five minutes or more are skipped while playing; 45 minutes or more are written on the chart.
  const gaps = findGaps(report)
    .filter((g) => g.duration >= 5 * MINUTE)
    .map((g) => ({ a: g.from, b: g.to, waiting: g.waiting, long: g.long }));
  const replay = playback(report, raw);
  const stats = countAll(report, raw);
  const moments = findMoments(report, raw).toSorted((x, y) => x.at - y.at);

  return {
    pub,
    W,
    title: report.title,
    begin,
    end,
    over: report.endedAt !== null,
    off,
    local,
    dayNo,
    stats,
    workers,
    spans,
    lanes: packed(spans),
    arts,
    you,
    commitState: view.state,
    commitReason: view.state === 'unavailable' ? view.reason : null,
    commits,
    mine,
    unknown: commits.length - mine.length,
    codeCount: mine.filter((c) => c.kind === 'c').length,
    elsewhere: view.state === 'ready' ? view.elsewhere : 0,
    qs,
    tasks,
    task,
    days,
    gaps,
    waits: union(qs.map((q) => ({ a: q.a, b: q.b }))),
    moments,
    replay,
    events: eventsOf(workers, arts, mine, tasks, qs, you),
  };
}

function eventsOf(
  workers: MWorker[],
  arts: MArtifact[],
  mine: MCommit[],
  tasks: MTask[],
  qs: MQuestion[],
  you: { at: number; kind: string; w: number | null }[],
) {
  const ev: ReportEvent[] = [];
  for (const w of workers)
    w.spans.forEach((s, i) => {
      ev.push({ at: s.a, kind: i ? 'again' : 'start', w: w.i, tasks: s.tasks });
      if (!s.live) {
        const made = arts.filter((a) => a.w === w.i && a.at >= s.a - 6000 && a.at <= s.b + 6000).length;
        ev.push({ at: s.b, kind: 'back', w: w.i, tasks: s.tasks, arts: made, took: s.b - s.a });
      }
    });
  // One Worker's commits within a minute are one thing.
  const lastOf = new Map<number, Extract<ReportEvent, { kind: 'commit' }>>();
  for (const c of mine) {
    const last = lastOf.get(c.w!);
    if (last && c.at - last.from < MINUTE) {
      last.commits.push(c);
      last.at = c.at;
    } else {
      const e = { at: c.at, from: c.at, kind: 'commit' as const, w: c.w!, commits: [c] };
      lastOf.set(c.w!, e);
      ev.push(e);
    }
  }
  for (const t of tasks)
    for (const m of t.moves) if (m.s === 'done' || m.s === 'dropped') ev.push({ at: m.at, kind: m.s, task: t.n });
  const groups = Map.groupBy(qs, (q) => q.group);
  for (const g of groups.values()) ev.push({ at: g[0]!.a, kind: 'ask', count: g.length });
  for (const y of you) ev.push({ at: y.at, kind: y.kind === 'answer' ? 'answer' : 'say', w: y.w });
  return ev.sort((x, y) => x.at - y.at);
}

export type { Moment };
