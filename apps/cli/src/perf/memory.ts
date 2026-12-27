import { callManagement } from '@vibench/server/src/relay/rpc.ts';
import { day, hour, readRecords } from '@vibench/server/src/cli/perf-log.ts';
import type { PerfRecord } from '../../../../packages/perf/src/types.ts';

export function compareObjects(
  current: Record<string, number>,
  rows: PerfRecord[],
  now: number,
  source: 'device' | 'server' = 'server',
) {
  const target = now - day;
  let baseline: number | null = null;
  let previous: Record<string, number> | undefined;
  for (const r of rows) {
    if (r.kind !== 'minute' || r.source !== source || !r.objects) continue;
    const distance = Math.abs(r.at - target);
    if (distance > 6 * hour || (baseline !== null && distance >= Math.abs(baseline - target))) continue;
    baseline = r.at;
    previous = r.objects;
  }
  const names = new Set([...Object.keys(current), ...Object.keys(previous ?? {})]);
  const types = [...names]
    .filter((name) => /^[\w.$<> ]+$/.test(name))
    .map((name) => {
      const count = Object.hasOwn(current, name) ? current[name]! : 0;
      return { name, count, delta: previous ? count - (Object.hasOwn(previous, name) ? previous[name]! : 0) : null };
    })
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  return { baseline, types };
}
export async function memory(relay: string, dir: string, json: boolean, device?: true | string) {
  const { objects, file } = (await callManagement(relay, { command: 'perf_memory', device })) as {
    objects: Record<string, number>;
    file?: string;
  };
  const now = Date.now();
  // Other devices keep their history on their own disk.
  const rows =
    typeof device === 'string'
      ? []
      : await readRecords(dir, { from: now - day - 6 * hour, to: now - day + 6 * hour + 1 });
  const { baseline, types } = compareObjects(objects, rows, now, device ? 'device' : 'server');
  if (json) return JSON.stringify({ file, baseline, types });
  return [
    baseline === null
      ? '没有一天前的记录，仅显示当前数量'
      : '与 ' + new Date(baseline).toLocaleString('sv-SE') + ' 的数量相比',
    ...types.map(
      ({ name, count, delta }) => name + '　' + count + (delta === null ? '' : '　' + (delta > 0 ? '+' : '') + delta),
    ),
    ...(file ? ['对象数量文件 logs/perf/' + file] : []),
  ].join('\n');
}
