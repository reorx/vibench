import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type {
  CoordinatorWorkReport,
  CoordinatorWorkReportCommits,
  CoordinatorWorkReportExport,
  CoordinatorWorkReportResponse,
} from '@vibench/http';
import { checkReportLabels } from '@vibench/work-report/check.ts';
import { fileBase } from '@vibench/work-report/files.ts';
import { toPublicReport, type InternalReport } from '@vibench/work-report/public.ts';
import { stats } from '@vibench/work-report/stats.ts';
import { fillTemplate, TEMPLATE_PATH } from '@vibench/work-report/template.ts';
import type { Config } from '../../config.ts';
import type { Db } from '../../db/client.ts';
import { AppError, notFound } from '../../errors.ts';
import type { CoordinatorService } from '../coordinators.ts';
import { readWorkReport } from './read.ts';

function titleCounts(data: CoordinatorWorkReportResponse) {
  const { rows, titles } = checkReportLabels(data, { confirmedOnly: true });
  const counts = { tasks: data.report.tasks.length, released: 0, unconfirmed: 0, pending: 0, missing: 0, hidden: 0 };
  for (const { subject, state } of rows) {
    if (!subject.startsWith('task:')) continue;
    if (state === 'ready') {
      if (titles.has(subject)) counts.released++;
      else counts.unconfirmed++;
    } else counts[state]++;
  }
  return counts;
}

function summary(
  report: CoordinatorWorkReport,
  commits: CoordinatorWorkReportCommits,
): CoordinatorWorkReportExport['summary'] {
  const ready = commits.state === 'ready';
  const s = stats(report, ready ? commits.commits : []);
  return {
    from: new Date(report.createdAt).toLocaleString('sv-SE'),
    to: new Date(report.endedAt ?? report.asOf).toLocaleString('sv-SE'),
    workMinutes: s.workMinutes,
    workers: s.workers,
    peakWorking: s.peakWorking,
    tasks: s.tasks,
    tasksDone: s.tasksDone,
    messages: s.messages,
    answerSubmissions: s.answerSubmissions,
    questionsAnswered: s.questionsAnswered,
    commits: ready ? s.commits : null,
    codeCommits: ready ? s.codeCommits : null,
    unknownCommits: ready ? s.unknown : null,
  };
}

function requireWork(report: CoordinatorWorkReport | undefined | null) {
  if (!report) throw notFound('Coordinator');
  if (!report.workers.length) throw new AppError(409, 'report_empty', '还没有 Worker 开始工作');
  return report;
}

type ExportSource = Pick<CoordinatorService, 'coordinators' | 'workReportCommits'>;

async function internalReport(coordinator: ExportSource, id: string, timeZone: string) {
  const report = requireWork(coordinator.coordinators.workReport(id));
  const commits = await coordinator.workReportCommits(id, report);
  const data: InternalReport = { report, commits, timeZone, internal: true };
  return { data, titles: null, commits, summary: summary(report, commits) };
}

async function publicReport(db: Db, coordinator: ExportSource, id: string, timeZone: string) {
  const source = readWorkReport(db, coordinator.coordinators, id);
  requireWork(source.report);
  const commits = await coordinator.workReportCommits(id, source.report);
  const data = toPublicReport(source, commits, timeZone, { confirmedOnly: true });
  return { data, titles: titleCounts(source), commits, summary: summary(source.report, commits) };
}

export async function exportWorkReport(
  { db, config, coordinator }: { db: Db; config: Config; coordinator: ExportSource },
  id: string,
  options: { internal: boolean; html: boolean },
): Promise<CoordinatorWorkReportExport> {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const result = options.internal
    ? await internalReport(coordinator, id, timeZone)
    : await publicReport(db, coordinator, id, timeZone);
  const { data, commits } = result;
  const title = data.report.title;
  let html = null;
  if (options.html) {
    const path = config.workReportTemplate ?? (config.webDist && join(config.webDist, TEMPLATE_PATH));
    if (!path) throw new AppError(503, 'report_template_missing', '没有配置工作报告的导出模板');
    try {
      html = fillTemplate(await readFile(path, 'utf8'), data);
    } catch {
      throw new AppError(503, 'report_template_missing', '无法读取工作报告的导出模板');
    }
  }
  return {
    internal: options.internal,
    title,
    fileBase: fileBase(title) + (options.internal ? '（含内部标题）' : ''),
    html,
    summary: result.summary,
    titles: result.titles,
    commits: commits.state === 'unavailable' ? commits : { state: commits.state },
    reviewUrl: config.webOrigin
      ? new URL('/coordinators/' + encodeURIComponent(id) + '/report/publish', config.webOrigin).href
      : null,
  };
}
