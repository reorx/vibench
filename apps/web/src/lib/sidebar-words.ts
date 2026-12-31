import type { DeckAttentionRow, DeckCoordinatorRow } from './api/types.ts';
import { routerWaitTitle } from './coordinator-home.ts';
import { formatSpan } from './format.ts';
import { askWords } from './review-words.ts';
import type { CoordinatorsView, WaitsView } from './sidebar-list.ts';

// What the sidebar says in words (kb/plans/2026-12-29-main-ui-redesign/): the state of a Coordinator, what a thing
// that waits is about, and the two buttons that change a list.

export type RowIcon = 'error' | 'working' | 'waiting_user' | 'unread' | 'idle' | 'ended';

type LookRow = Pick<
  DeckCoordinatorRow,
  | 'state'
  | 'routerNeedsUser'
  | 'router'
  | 'attentionCount'
  | 'pendingToolConfirmations'
  | 'workingWorkerCount'
  | 'unread'
>;

/** The icon says one state only; the number beside it says what waits even where a Worker is at work. */
export function rowLook(row: LookRow): { icon: RowIcon; count: number; words: string } {
  if (row.state === 'ended') return { icon: 'ended', count: 0, words: '已结束' };
  const count = row.attentionCount;
  const working = row.workingWorkerCount;
  const confirm = (row.pendingToolConfirmations ?? 0) > 0;
  const stopped = row.routerNeedsUser;
  const waits = [
    ...(count > Number(stopped) ? [`${stopped ? '另有 ' : ''}${count - Number(stopped)} 件等你处理`] : []),
    ...(confirm ? ['广播模型等你确认'] : []),
  ];
  const atWork = working > 0 ? [`${working} 个 Worker 在工作`] : [];
  const say = (icon: RowIcon, ...words: string[]) => ({ icon, count, words: words.join('，') });
  if (stopped) return say('error', routerWaitTitle(row.router), ...atWork, ...waits);
  if (working > 0) return say('working', ...atWork, ...waits);
  if (waits.length > 0) return say('waiting_user', ...waits);
  return row.unread ? say('unread', '做完了，你还没看') : say('idle', '空闲');
}

/** How long it has been so: 「等了 2 小时」, 「做了 12 分钟」, 「3 天前」. */
export function phaseSpan({ phase }: Pick<DeckCoordinatorRow, 'phase'>, now: Date): string {
  if (!phase) return '';
  const span = formatSpan(now.getTime() - Date.parse(phase.since));
  if (phase.kind === 'idle') return `${span}前`;
  return `${phase.kind === 'waiting' ? '等了' : '做了'} ${span}`;
}

/** What it is, under its whole title: 「Q3 · 等了 2 小时」. */
export function waitLine(row: DeckAttentionRow, label: string, now: Date): string {
  const kind = { question: '', flag: 'Flag ', review: '审阅 ', router: '' }[row.kind];
  return `${kind}${label}${label && ' · '}等了 ${formatSpan(now.getTime() - Date.parse(row.since))}`;
}

/** What it is about, a paragraph each. */
export function waitWhy(row: DeckAttentionRow): string[] {
  if (row.kind === 'router') return ['在它的页面上处理以后，才会接着做。'];
  if (row.kind !== 'review') return row.impact ? [row.impact] : [];
  return [
    ...row.artifacts.map((file) => {
      const what = row.artifacts.length > 1 ? `${file.id} ${file.title}：` : '';
      return what + askWords(file);
    }),
    ...(row.note ? [`看过以后：${row.note}`] : []),
  ];
}

export type ModeIcon = 'projects' | 'phases' | 'grouped' | 'flat' | 'newest' | 'oldest';
interface Mode {
  name: string;
  icon: ModeIcon;
}

const GROUPS: Record<CoordinatorsView['group'], Mode> = {
  project: { name: '按项目分组', icon: 'projects' },
  phase: { name: '按状态分组', icon: 'phases' },
};
const ORDERS: Record<CoordinatorsView['order'], Mode> = {
  new: { name: '最近的在上', icon: 'newest' },
  old: { name: '最久的在上', icon: 'oldest' },
};
const WAIT_GROUPS: Record<'yes' | 'no', Mode> = {
  yes: { name: '按 Coordinator 分组', icon: 'grouped' },
  no: { name: '不分组', icon: 'flat' },
};
const WAIT_ORDERS: Record<WaitsView['order'], Mode> = {
  old: { name: '等得最久的在上', icon: 'oldest' },
  new: { name: '刚来的在上', icon: 'newest' },
};

/** A button that says what holds now and turns it to the other. */
export interface ModeButton<View> {
  icon: ModeIcon;
  /** What holds now, and what pressing it changes that to. */
  name: string;
  tip: string;
  next: View;
}
const button = <View>(now: Mode, other: Mode, next: View): ModeButton<View> => ({
  icon: now.icon,
  name: now.name,
  tip: `${now.name} · 点击换成${other.name}`,
  next,
});

export function coordinatorModes(view: CoordinatorsView): ModeButton<CoordinatorsView>[] {
  const group = view.group === 'project' ? 'phase' : 'project';
  const order = view.order === 'new' ? 'old' : 'new';
  return [
    button(GROUPS[view.group], GROUPS[group], { ...view, group }),
    button(ORDERS[view.order], ORDERS[order], { ...view, order }),
  ];
}

export function waitModes(view: WaitsView): ModeButton<WaitsView>[] {
  const order = view.order === 'old' ? 'new' : 'old';
  const [now, other] = view.group ? (['yes', 'no'] as const) : (['no', 'yes'] as const);
  return [
    button(WAIT_GROUPS[now], WAIT_GROUPS[other], { ...view, group: !view.group }),
    button(WAIT_ORDERS[view.order], WAIT_ORDERS[order], { ...view, order }),
  ];
}
