import type { CoordinatorWorkReport, CoordinatorWorkReportCommits, ReportCommit } from '@vibench/http';
import type { ResultPayload } from '@vibench/protocol';
import { makesCommit } from '@vibench/sessions';

type Commit = ResultPayload<'repo.commits'>['commits'][number];
export interface CommandRecord {
  session: string;
  worker: string | null;
  command: string;
  output: string;
  start: number;
  end: number;
}

function owner(copies: Commit[], at: number, calls: CommandRecord[]) {
  const hit = new Map<string, CommandRecord>();
  const named = new Map<string, CommandRecord>();
  for (const call of calls) {
    if (call.start - 1000 > at || call.end + 1000 < at) continue;
    hit.set(call.session, call);
    if (copies.some((c) => call.output.includes(c.commit.slice(0, 7)))) named.set(call.session, call);
  }
  const candidates = hit.size === 1 && copies.every((c) => c.own) ? hit : named;
  return candidates.size === 1 ? candidates.values().next().value : undefined;
}

function work(report: CoordinatorWorkReport) {
  const end = report.endedAt ?? report.asOf;
  return report.workers.flatMap((worker) =>
    worker.spans.map((span) => ({
      worker: worker.name,
      from: Date.parse(span.from),
      to: Date.parse(span.to ?? end),
      tasks: span.tasks,
    })),
  );
}

function tasksAt(report: CoordinatorWorkReport, spans: ReturnType<typeof work>, worker: string, at: number) {
  // Only after identifying the session: allow for clock skew, then use the last work
  // dispatched to this Worker. Never apply this tolerance to unidentified commits.
  const span =
    spans.findLast((s) => s.worker === worker && s.from - 5000 <= at && at <= s.to + 5000) ??
    spans.findLast((s) => s.worker === worker && s.from <= at);
  if (!span) return [];
  const tasks = new Set(span.tasks);
  for (const task of report.tasks) {
    if (
      task.assigned.some(
        (a) => a.worker === worker && Date.parse(a.at) > span.from && Date.parse(a.at) <= Math.min(at, span.to),
      )
    )
      tasks.add(task.n);
  }
  return [...tasks].sort((a, b) => a - b);
}

export function attributeCommits(
  report: CoordinatorWorkReport,
  history: Commit[],
  records: CommandRecord[],
): CoordinatorWorkReportCommits {
  const calls = records.filter((r) => makesCommit(r.command));
  const spans = work(report);
  const groups = new Map<string, Commit[]>();
  for (const item of history) {
    const key = Date.parse(item.authoredAt) + ' ' + item.title;
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  const commits: ReportCommit[] = [];
  let elsewhere = 0;
  for (const copies of groups.values()) {
    const item = copies[0]!;
    const { authoredAt: at, code, title } = item;
    const time = Date.parse(at);
    const source = owner(copies, time, calls);
    if (source?.worker) {
      const worker = source.worker;
      commits.push({ at, code, title, worker, tasks: tasksAt(report, spans, worker, time) });
    } else if (source) elsewhere++;
    else if (copies.every((c) => c.own) && spans.some((s) => s.from <= time && time <= s.to))
      commits.push({ at, code, title: null, worker: null, tasks: [] });
  }
  commits.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return commits.length || elsewhere ? { state: 'ready', commits, elsewhere } : { state: 'none' };
}
