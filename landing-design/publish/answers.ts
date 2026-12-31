import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import form from '../survey/form.json' with { type: 'json' };

import { validEmail } from './worker/validate.ts';
import { exportTabs, toCSV, type AnswerRow } from './worker/export.ts';

const manual = `form_version=1 AND invited_at IS NULL AND NOT EXISTS(
  SELECT 1 FROM members WHERE recipient=answers.email COLLATE NOCASE)`;
export const listSQL = `SELECT * FROM answers WHERE ${manual} AND id IN
 (SELECT MAX(id) FROM answers WHERE form_version=1 GROUP BY email COLLATE NOCASE)
 ORDER BY suspect, id DESC`;
export const doneSQL = (id: number) =>
  `UPDATE answers SET invited_at=CURRENT_TIMESTAMP WHERE id=${id} AND ${manual} RETURNING id`;

// Every version, no address, digest or member column: the same shape as the sheet's 答卷 tab.
export const exportSQL = 'SELECT id,created_at,form_version,answers,suspect FROM answers ORDER BY id';

export const deleteAnswerSQL = (id: number) => `DELETE FROM answers WHERE id=${id} AND invited_at IS NULL RETURNING id`;

export function eraseSQL(memberId: string) {
  if (!/^[a-f0-9-]{36}$/.test(memberId)) throw Error('成员编号错误');
  return `DELETE FROM members WHERE id='${memberId}' AND relay_state='suspended' RETURNING id`;
}

function emailKey(email: string) {
  if (!validEmail(email)) throw Error('请从标准输入提供一个邮箱');
  return createHash('sha256').update(email.trim().toLowerCase()).digest('hex');
}
export function answerLookupSQL(email: string) {
  return `SELECT id,form_version,created_at,review,invited_at FROM answers WHERE email_key='${emailKey(email)}' ORDER BY id DESC`;
}

export function lookupSQL(email: string) {
  const key = emailKey(email);
  return `SELECT m.id member_id,m.relay_state,m.relay_revision,g.id grant_id,g.state grant_state,
    g.expires_at,j.kind,j.state mail_state,j.attempts,j.provider_id,j.error_class,j.next_attempt_at
    FROM members m LEFT JOIN grants g ON g.member_id=m.id LEFT JOIN mail_jobs j ON j.grant_id=g.id
    WHERE m.email_key='${key}' ORDER BY j.created_at DESC`;
}

function query(sql: string, remote: boolean, persist?: string) {
  const config = JSON.parse(readFileSync(new URL('./wrangler.jsonc', import.meta.url), 'utf8'));
  const raw = execFileSync(
    remote ? 'cf' : 'pnpm',
    remote
      ? ['d1', 'query', config.d1_databases[0].database_id, '--sql', sql]
      : [
          'dlx',
          'wrangler@4',
          'd1',
          'execute',
          'DB',
          '--local',
          '--json',
          '--command',
          sql,
          ...(persist ? ['--persist-to', persist] : []),
        ],
    { cwd: import.meta.dirname, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  return JSON.parse(raw)[0].results;
}

function describe(answers: Record<string, unknown>) {
  const lines = [];
  for (const [id, q] of Object.entries(form.questions)) {
    const value = answers[id];
    const options: Record<string, string> = q.options;
    const label =
      q.type === 'counts'
        ? Object.entries(value as Record<string, string>).map(([k, n]) => options[k] + ' × ' + n)
        : [value].flat().map((k) => options[String(k)] ?? k);
    lines.push([q.title, label.join('、'), answers[id + '_other']].filter(Boolean).join('  '));
  }
  if (answers.message) lines.push(form.copy.message.text + '  ' + answers.message);
  return lines.join('\n').replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, '');
}

function main(args: string[]) {
  const remote = args.at(-1) === '--remote';
  if (remote) args.pop();
  const persist = !remote && args.at(-2) === '--persist-to' ? args.splice(-2)[1] : undefined;
  const [cmd, id] = args;
  const run = (sql: string) => query(sql, remote, persist);
  if (cmd === 'list' && args.length === 1) {
    const rows = run(listSQL);
    if (!rows.length) console.log('没有待发答卷');
    for (const row of rows) {
      console.log(
        '#%d %s UTC v%d %s %s',
        row.id,
        row.created_at,
        row.form_version,
        row.email,
        row.suspect ? '可疑' : '',
      );
      const answers = JSON.parse(row.answers);
      console.log(row.form_version === form.version ? describe(answers) : answers);
    }
    return;
  }
  if (cmd === 'export' && args.length === 1) {
    process.stdout.write(toCSV(exportTabs(run(exportSQL) as AnswerRow[], form)[0].rows));
    return;
  }
  if (cmd === 'review' && args.length === 1) {
    console.table(
      run('SELECT id,created_at,review FROM answers WHERE form_version>=2 AND review IS NOT NULL ORDER BY id DESC'),
    );
    return;
  }
  if ((cmd === 'lookup' || cmd === 'erase') && args.length === 1) {
    const email = readFileSync(0, 'utf8');
    const rows = run(lookupSQL(email));
    if (cmd === 'lookup') {
      console.table(run(answerLookupSQL(email)));
      if (rows.length) console.table(rows);
      else console.log('没有新版成员记录');
      return;
    }
    if (!rows.length) throw Error('没有新版成员记录');
    if (!run(eraseSQL(rows[0].member_id)).length) throw Error('须先在中转停用并等调查站确认');
    console.log('已清除答卷、联系信息和投递记录，保留防止重新登记的地址摘要');
    return;
  }
  if (args.length === 2 && /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id))) {
    if (cmd === 'done') {
      if (!run(doneSQL(Number(id))).length) throw Error('找不到旧答卷、已经发过或已有新版成员');
      console.log('已标记 #' + id);
      return;
    }
    if (cmd === 'delete-answer') {
      if (!run(deleteAnswerSQL(Number(id))).length) throw Error('未删除，请核对编号和旧人工邀请关联');
      console.log('仅删除了答卷 #' + id + '，保留成员和投递记录');
      return;
    }
  }
  throw Error(
    'node answers.ts list | done <id> | review | export > 答卷.csv | lookup | delete-answer <id> | erase [--persist-to <目录>] [--remote]',
  );
}
if (import.meta.main) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(
      error instanceof Error && error.constructor === Error && !('stdout' in error)
        ? error.message
        : 'D1 操作失败，请核对配置与迁移',
    );
    process.exitCode = 1;
  }
}
