import { callManagement } from '@vibench/server/src/relay/rpc.ts';
import type { Frame } from '../../../../packages/perf/src/types.ts';
import { label } from '../../../../packages/perf/src/summary.ts';
import { CliError } from '../client.ts';

interface Recorded {
  file: string;
  stack: Frame[];
  operations?: { name: string; ms: number; sqlMs: number }[];
  sql?: { text: string; count: number; ms: number; rows: number }[];
}
export function frames(stack: Frame[] | null) {
  if (!stack) return ['没有采样'];
  if (!stack.length) return ['没有采到程序调用'];
  return stack.map(([fn, file, line, pct]) => fn + ' ' + file + ':' + line + ' ' + pct + '%');
}

export function milliseconds(ms: number) {
  return ms > 0 && ms < 1 ? '<1' : String(Math.round(ms));
}

export function recordingText({ file, stack, sql, operations }: Recorded) {
  return [
    '录制文件 logs/perf/' + file,
    ...(operations
      ? [
          '操作累计用时（主线程与查询可能重叠）',
          ...(operations.length
            ? operations.map(
                ({ name, ms, sqlMs }) =>
                  (name === 'unknown' ? '未归属' : label(name)) +
                  (ms ? '　主线程 ' + milliseconds(ms) + ' 毫秒' : '') +
                  (sqlMs ? '　查询 ' + milliseconds(sqlMs) + ' 毫秒' : ''),
              )
            : ['没有记录到操作']),
        ]
      : []),
    '程序占比',
    ...frames(stack),
    ...(sql
      ? [
          '查询用时',
          ...(sql.length
            ? sql.map((q) => milliseconds(q.ms) + ' 毫秒　' + q.count + ' 次　' + q.rows + ' 行　' + q.text)
            : ['没有查询']),
        ]
      : []),
  ].join('\n');
}

export function duration(seconds = '30') {
  if (!/^\d+$/.test(seconds) || Number(seconds) < 5 || Number(seconds) > 120)
    throw new CliError('录制时长须为 5 到 120 之间的整数秒', 2);
  return Number(seconds);
}

export async function record(relay: string, seconds: number, json: boolean, device?: true | string) {
  const result = (await callManagement(relay, { command: 'perf_record', seconds, device })) as Recorded;
  return json ? JSON.stringify(result) : recordingText(result);
}
