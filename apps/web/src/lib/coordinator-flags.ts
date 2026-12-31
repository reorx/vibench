import { HANDLED_DEFAULT_NOTE } from '@vibench/prompts';
import type { CoordinatorFlag, CoordinatorHandledFlag } from './api/types.ts';
import { clockOn } from './format.ts';

// A Flag as the page says it, and once the user reported it as handled: it waits for the Coordinator then, which
// closes it or asks again (kb/docs/coordinator/ui/02-work.md「报告 Flag 已处理」). Sending it: coordinator-flag-reports.ts.

type Reported = NonNullable<CoordinatorFlag['reported']>;
type Standing = Pick<CoordinatorFlag, 'status' | 'blocking' | 'reported'>;

/** It is among what waits for the user, as the Server counts it (coordinator-views.ts attentionByCoordinator). */
export const flagWaits = ({
  status,
  canActSince,
  shelved,
  reported,
}: Pick<CoordinatorFlag, 'status' | 'canActSince' | 'shelved' | 'reported'>) =>
  status === 'open' && !!canActSince && !shelved && !reported;

export const shelfWords = ({ flag, title, on }: CoordinatorHandledFlag & { on: boolean }) =>
  on ? `搁置 ${flag} ${title}` : `取消搁置 ${flag}`;

export function shelfHint(flag: CoordinatorFlag, today: Date) {
  if (flag.shelved)
    return `${clockOn(flag.shelved.at, today)} 搁置了，不在「等你处理」里。Coordinator 再叫你时会回来。`;
  return (flagWaits(flag) ? '搁置：先不做，移出「等你处理」　' : '') + '已处理：不写附言会请 Coordinator 先验证';
}

/** Beside the title of its details. */
export function flagStatus({ status, blocking, reported }: Standing): string {
  if (status === 'closed') return '已关闭';
  if (reported) return '已报告处理';
  return blocking ? '挡着工作' : '未关闭';
}

const awaited = ({ checking }: Reported) => (checking ? 'Coordinator 正在验证' : '等 Coordinator 确认');

/** Under its title in the left column. */
export const reportedRow = (reported: Reported) => `已报告处理 · ${awaited(reported)}`;

/** Where the note was written. */
export const reportedLine = (reported: Reported, today: Date) =>
  `${clockOn(reported.at, today)} 报告了已处理，${awaited(reported)}`;

/** What the message says before the note. */
export const handledWords = ({ flag, title }: CoordinatorHandledFlag) => `已处理 ${flag} ${title}`;

/** In the empty box: what goes along when nothing is written. */
export const NOTE_HINT = `附言（可选），不写就发：${HANDLED_DEFAULT_NOTE.replace(/。$/, '')}`;

export const NOTE_HINT_SHORT = '附言（可选）';
