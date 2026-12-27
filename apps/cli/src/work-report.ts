import { SESSION_CLI as CLI } from './display-command.ts';
import { access, stat, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type { CoordinatorListResponse, CoordinatorWorkReportExport as Report } from '@vibench/http';
import { api, CliError, SESSION_VARIABLES, sessionAccess, type Access } from './client.ts';
import { findBrowser, readCard } from './report-browser.ts';

export const REPORT_USAGE = `
工作报告
  ${CLI} work-report [--coordinator <ID>] [--json]
  ${CLI} work-report export --out <目录> [--with-internal-titles] [--coordinator <ID>] [--no-images] [--json]
Worker 只能读所在的 Coordinator。会话外省略 --coordinator 时列出最近的 Coordinator。
默认导出公开版到已有目录，同名文件会覆盖。--no-images 只写网页。
只有用户明确要不打码的报告时才加 --with-internal-titles，用户明确要求外发这一份才能往外发。
`;

function options(args: string[], session: boolean) {
  const exporting = args[0] === 'export';
  const { values } = parseArgs({
    args: exporting ? args.slice(1) : args,
    options: {
      coordinator: { type: 'string' },
      server: { type: 'string' },
      json: { type: 'boolean' },
      out: { type: 'string' },
      'no-images': { type: 'boolean' },
      'with-internal-titles': { type: 'boolean' },
    },
  });
  if (session && (values.coordinator !== undefined || values.server !== undefined))
    throw new CliError('会话里不能指定 --coordinator 或 --server', 2);
  if (values.coordinator?.trim() === '' || values.server?.trim() === '') throw new CliError(REPORT_USAGE, 2);
  if (
    exporting ? !values.out?.trim() : values.out !== undefined || values['no-images'] || values['with-internal-titles']
  )
    throw new CliError(REPORT_USAGE, 2);
  return {
    id: session ? 'current' : values.coordinator,
    server: values.server,
    json: values.json,
    out: values.out && resolve(values.out),
    internal: !!values['with-internal-titles'],
    skip: values['no-images'],
  };
}

async function reportAccess(session: boolean, server?: string) {
  if (session) {
    if (SESSION_VARIABLES.every((name) => !process.env[name]))
      throw new CliError('这个 Worker 是升级前启动的，用不了工作报告。让 Coordinator 另开一个 Worker 来出。');
    return sessionAccess(process.env);
  }
  const { credentialsPath, readCredentials, loginNeeded } = await import('./login.ts');
  const { clientAccess, serverAddress } = await import('./client-mode.ts');
  const saved = readCredentials(credentialsPath());
  const url = await serverAddress(server, Object.keys(saved));
  const entry = saved[url];
  if (!entry || !('token' in entry)) throw loginNeeded();
  return clientAccess(url, entry.token);
}

async function recent(access: Access, json = false) {
  const { coordinators } = await api<CoordinatorListResponse>(access, { method: 'GET', path: '/api/coordinators' });
  const list = coordinators
    .sort((a, b) => (b.lastActivityAt ?? b.createdAt).localeCompare(a.lastActivityAt ?? a.createdAt))
    .slice(0, 10)
    .map(({ id, title }) => ({ id, title }));
  console.log(
    json
      ? JSON.stringify({ coordinators: list })
      : ['用 --coordinator <ID> 选择 Coordinator', ...list.map((c) => c.id + '  ' + (c.title ?? '未命名'))].join('\n'),
  );
}

function guidance({ titles: t, reviewUrl }: Report) {
  if (!t)
    return [
      '这几个文件没有打码，里面有内部的 Task 标题、Worker 名字和提交标题。',
      '用户明确说过要把这一份发出去，才能往外发。没说过就只放在他指定的本地位置。',
      '要一份可以直接公开的，去掉 --with-internal-titles 重新导出。',
    ];
  return [
    `${t.tasks} 个任务里 ${t.released} 个带标题，${t.tasks - t.released} 个写成「未公开的任务」`,
    t.unconfirmed && `  ${t.unconfirmed} 个的标题用户还没有确认过`,
    t.pending && `  ${t.pending} 个要用户看一眼`,
    t.missing && `  ${t.missing} 个没有改写出来`,
    t.hidden && `  ${t.hidden} 个用户隐藏了`,
    '要放出更多标题，请用户到「准备公开」确认，然后重新导出。',
    reviewUrl,
    '文件里只有用户确认过的标题。要公开时用这几个文件，不要自己另写标题。',
  ].filter(Boolean);
}

async function renderImages(page: string) {
  const browser = findBrowser();
  if (!browser) return { images: 'no_browser', warning: '没有找到可以用来画图的浏览器，两张图没有生成' };
  const wide = await readCard(browser, page, 'wide');
  const tall = await readCard(browser, page, 'tall');
  return { images: 'made', wide, tall };
}

async function save(report: Report, out: string, skip: boolean, json: boolean) {
  const { internal, fileBase, html, titles, commits, reviewUrl } = report;
  if (!html || !fileBase || basename(fileBase) !== fileBase) throw new CliError('Server 没有返回有效的报告文件');
  const page = join(out, fileBase + '.html');
  await writeFile(page, html, { mode: 0o600 });
  const files = [{ kind: 'page', path: page }];
  const result = skip
    ? { images: 'skipped' }
    : await renderImages(page).catch((error: Error) => ({
        images: 'skipped',
        warning: '两张图没有生成，' + error.message,
      }));
  if ('wide' in result && result.wide && result.tall) {
    for (const [kind, suffix] of [
      ['wide', '横版'],
      ['tall', '竖版'],
    ] as const) {
      const path = join(out, fileBase + ' ' + suffix + '.png');
      await writeFile(path, result[kind], { mode: 0o600 });
      files.push({ kind, path });
    }
  }
  if ('warning' in result && result.warning) (json ? console.error : console.log)(result.warning);
  if (json) return console.log(JSON.stringify({ internal, files, titles, commits, reviewUrl, images: result.images }));
  console.log((internal ? '带内部标题的工作报告' : '工作报告的公开版') + '已导出到 ' + out);
  for (const file of files)
    console.log(
      '  ' + file.path + (file.kind === 'page' ? '' : file.kind === 'wide' ? '（1600 × 900）' : '（1080 × 1440）'),
    );
}

export async function workReport(args: string[], session: boolean) {
  let opts;
  try {
    opts = options(args, session);
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError(REPORT_USAGE, 2);
  }
  const { id, out, internal, skip, json } = opts;
  const auth = await reportAccess(session, opts.server);
  if (!id) return recent(auth, json);
  if (out) {
    try {
      if (!(await stat(out)).isDirectory()) throw new Error('不是目录');
      await access(out, constants.W_OK | constants.X_OK);
    } catch (error) {
      throw new CliError(`无法写入目录 ${out}，${String(error)}`);
    }
  }
  const query = !out ? '?html=0' : internal ? '?internal=1' : '';
  const report = await api<Report>(auth, {
    method: 'GET',
    path: '/api/coordinators/' + encodeURIComponent(id) + '/work-report/export' + query,
  });
  const { html, summary: s, commits, ...rest } = report;
  if (report.internal !== internal || !!report.titles === internal) throw new CliError('Server 返回的工作报告版本不符');
  if (out) await save(report, out, !!skip, !!json);
  else if (json) console.log(JSON.stringify({ ...rest, summary: s, commits }));
  else
    console.log(
      `${report.title}，合计工作 ${s.workMinutes} 分钟，${s.workers} 个 Agent，完成 ${s.tasksDone}/${s.tasks} 个任务，人介入 ${s.messages + s.answerSubmissions} 次` +
        (s.commits === null ? '' : `，${s.commits} 次提交`),
    );
  if (json) return;
  if (commits.state === 'unavailable') console.log('提交读不到，文件里没有提交，' + commits.reason);
  console.log(guidance(report).join('\n'));
}
