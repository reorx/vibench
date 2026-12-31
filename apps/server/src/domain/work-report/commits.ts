import type { CoordinatorWorkReport, CoordinatorWorkReportCommits, ReportCommit } from '@vibench/http';
import type { ResultPayload } from '@vibench/protocol';
import { makesCommit } from '@vibench/sessions';

type Commit = ResultPayload<'repo.commits'>['commits'][number];
export const COMMAND_MARGIN_MS = 1000;
export interface CommandRecord {
  session: string;
  worker: string | null;
  command: string;
  /** Matched by the original report and therefore protected by the old retention rule. */
  retained: boolean;
  output: string;
  start: number;
  end: number;
}

interface Candidate extends CommandRecord {
  direct: boolean;
  wrapper: boolean;
}

function candidates(records: CommandRecord[]): Candidate[] {
  const calls: Candidate[] = [];
  for (const call of records) {
    if (!call.retained && !makesCommit(call.command)) continue;
    // Keep continued lines together, but don't join "git diff" and a later test named "worktree-merge".
    const direct = call.command
      .replace(/\\\r?\n/g, '')
      .split(/[;&|\n]/)
      .some(makesCommit);
    // An indirect commit must survive clearing and have matching output. A description alone cannot claim it.
    const wrapper = call.retained && /\b(?:commit|release)\w*/.test(call.command);
    calls.push({ ...call, direct, wrapper });
  }
  return calls;
}

function describesOtherWork(command: string, title: string) {
  if (title && command.includes(title)) return false;
  return (
    /\bgit\s+commit\b[^;&|\n]*\s(?:-\w*m|--message)[ =]+['"]/.test(command) ||
    (/\bgit\s+merge\s+--ff-only\b/.test(command) && !/\bgit\s+commit\b/.test(command))
  );
}

function owner(copies: Commit[], at: number, calls: Candidate[]) {
  const prior = new Set<string>();
  const hit = new Map<string, CommandRecord>();
  const named = new Map<string, CommandRecord>();
  const possible = new Set<string>();
  for (const call of calls) {
    if (call.start - COMMAND_MARGIN_MS > at || call.end + COMMAND_MARGIN_MS < at) continue;
    if (call.retained) prior.add(call.session);
    if (!call.direct && !call.wrapper) continue;
    if (copies.some((c) => call.output.includes(c.commit.slice(0, 7)))) named.set(call.session, call);
    if (!call.direct) continue;
    hit.set(call.session, call);
    if (call.retained || !describesOtherWork(call.command, copies[0]!.title)) possible.add(call.session);
  }
  if (named.size) return named.size === 1 ? named.values().next().value : undefined;
  // Removing a false hit is not proof the other session made this commit.
  if (prior.size > 1 || !copies.every((c) => c.own)) return undefined;
  if (hit.size === 1) return hit.values().next().value;
  // Only preserve a previously unique owner here. A newly recognized command can keep running tests for
  // minutes after committing something else. Never resolve a tie by the absence of a title alone.
  const previous = prior.values().next().value;
  if (previous && possible.size === 1 && possible.has(previous)) return hit.get(previous);
  return undefined;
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
  const calls = candidates(records);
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
