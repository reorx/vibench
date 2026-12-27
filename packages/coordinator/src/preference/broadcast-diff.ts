import { modelText } from '@vibench/prompts';
import type { GlobalPreview } from '../host.ts';
import type { CoordinatorRow } from '../schema.ts';
import type { AgentChoice } from '../types.ts';
import type { Preference, PreferredModel } from './schema.ts';
import { legacy, workerChoice, type applyPreference } from './runtime.ts';

type Target = GlobalPreview['targets'][number];
type Applied = ReturnType<typeof applyPreference>;
const yes = (value: boolean) => (value ? '是' : '否');
const show = (value: unknown) =>
  typeof value === 'boolean'
    ? yes(value)
    : value == null
      ? '默认'
      : typeof value === 'string'
        ? value
        : JSON.stringify(value);

export function differences(
  row: CoordinatorRow,
  next: Applied,
  switched: Target['switched'],
  counts: Map<string, number>,
  recycle: number,
): Target {
  const was = row.preference ?? legacy(row, '');
  const p = next.preference;
  const changed: string[] = [],
    settings: string[] = [],
    models: string[] = [];
  function count(line: string) {
    counts.set(line, (counts.get(line) ?? 0) + 1);
  }
  function setting(name: string, a: unknown, b: unknown, summary?: string) {
    if (show(a) === show(b)) return;
    settings.push(name + '：' + show(a) + ' → ' + show(b));
    if (summary) count(summary);
  }
  const groups = new Map<string, string[]>();
  function group(name: string, detail: string) {
    const names = groups.get(detail) ?? [];
    names.push(name);
    groups.set(detail, names);
  }
  function model(name: string, old: AgentChoice | undefined, current: AgentChoice, list: PreferredModel[]) {
    const index = list.findIndex((m) => !!m.choice);
    const skipped = list.slice(0, index < 0 ? list.length : index).map((m) => m.text);
    const remaining = index < 0 ? [] : list.slice(index + 1).map((m) => m.text);
    const line =
      ' → ' +
      modelText(current) +
      (skipped.length ? '，跳过 ' + skipped.join('、') : '') +
      (remaining.length ? '，备选 ' + remaining.join('、') : '，无备选');
    models.push(name + '：' + (old ? modelText(old) : '新增') + line);
    group(name, line);
  }
  model('Coordinator', row.defaults.router, next.defaults.router, p.router.models);
  model('Worker 默认', row.defaults.default, next.defaults.default, p.worker.models);
  const added = p.roles.filter((r) => !was.roles.some((o) => o.name === r.name)).map((r) => r.name);
  const removed = was.roles.filter((r) => !p.roles.some((o) => o.name === r.name)).map((r) => r.name);
  for (const r of p.roles) {
    const old = was.roles.find((o) => o.name === r.name);
    model(r.name, old ? workerChoice(row.defaults, r.name) : undefined, workerChoice(next.defaults, r.name), r.models);
    for (const [key, label] of [
      ['canWriteTasks', '可以创建和撤销任务'],
      ['readOnly', '只读'],
      ['independentCheck', '独立检查'],
      ['fullContext', '获得完整上下文'],
    ] as const) {
      if (old ? old[key] === r[key] : !r[key] && key !== 'readOnly') continue;
      const line = '新 ' + r.name + ' ' + label + '：' + (old ? yes(old[key]) : '新增') + ' → ' + yes(r[key]);
      changed.push(line);
      if (key === 'readOnly' && !r[key]) group(r.name, ' 可以修改文件');
      else if (key !== 'readOnly' && r[key]) group(r.name, ' ' + label);
    }
    if (old && old.description !== r.description) changed.push(r.name + ' 角色说明已更改');
    if (old && old.instructions !== r.instructions) changed.push(r.name + ' 工作方法已更改');
  }
  for (const [detail, names] of groups) count(names.join('、') + detail);
  setting(
    '读取项目',
    was.router.readProject,
    p.router.readProject,
    p.router.readProject ? '下一次会话将读取项目' : '下一次会话不再读取项目',
  );
  setting('中途通知', was.router.notify, p.router.notify);
  setting('Worker 互发消息', was.router.workerMessages, p.router.workerMessages);
  setting('换会话阈值', was.router.contextLimit, p.router.contextLimit);
  setting('工作时段', was.router.workHours, p.router.workHours);
  for (const [key, label] of [
    ['taskAfterMs', '任务检查'],
    ['flagEveryMs', 'Flag 检查'],
    ['fileEveryMs', '文件检查'],
    ['muteTaskMaxMs', '任务最长静音'],
    ['muteFlagMaxMs', 'Flag 最长静音'],
  ] as const) {
    const minutes = (value: number | null | undefined) => (value == null ? '默认' : value / 60000 + ' 分钟');
    setting(label, minutes(was.router.checks?.[key]), minutes(p.router.checks?.[key]));
  }
  setting(
    '代答模型',
    was.deputy?.models.map((m) => m.text),
    p.deputy?.models.map((m) => m.text),
  );
  const days = (pref: Preference) => (pref.worktrees?.recycleAfterMs ?? recycle) / 3600000 + ' 小时';
  setting('工作区回收期限', days(was), days(p), '工作区回收期限 ' + days(was) + ' → ' + days(p));
  if (was.guidelines !== p.guidelines) settings.push('全局 Guidelines 已更改');
  if (JSON.stringify(was.quotaAlerts) !== JSON.stringify(p.quotaAlerts)) settings.push('额度提醒规则已更改');
  if (switched === 'now') count('立即重试未完成的工作，可能重复操作');
  return { id: row.id, title: row.title || row.id, switched, added, removed, changed, settings, models };
}
