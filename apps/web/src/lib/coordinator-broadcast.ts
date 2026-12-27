import type { CoordinatorToolConfirmation } from './api/types.ts';

type Target = CoordinatorToolConfirmation['preview']['targets'][number];

export function broadcastChanges(target: Omit<Target, 'id' | 'title'>) {
  return [
    ...target.models,
    ...(target.added.length ? ['新增 ' + target.added.join('、')] : []),
    ...(target.removed.length ? ['不再提供 ' + target.removed.join('、')] : []),
    ...target.changed,
    ...target.settings,
  ];
}

export function broadcastTitle({ mode, targets }: CoordinatorToolConfirmation['preview']) {
  return mode === 'restore'
    ? `恢复 ${targets.length} 个 Coordinator 的日常全局配置？`
    : `临时调整 ${targets.length} 个 Coordinator 的模型？`;
}

export const broadcastTiming = {
  now: '立即重试未完成的工作，可能重复操作',
  next: '下一批话换会话',
  none: '第一批话直接使用新设置',
};

/** Local and server clocks may differ. A later overview may shorten a cached countdown, never extend it. */
export function confirmationClock(
  request: Pick<CoordinatorToolConfirmation, 'deadline' | 'serverTime'>,
  received: number,
  until = Infinity,
) {
  const { deadline, serverTime } = request;
  return { serverTime, until: Math.min(until, received + Date.parse(deadline) - Date.parse(serverTime)) };
}
