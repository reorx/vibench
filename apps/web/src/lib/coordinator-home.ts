import type { CoordinatorRouter, CoordinatorSummary } from './api/types.ts';
import { shortSpan } from './coordinator-work.ts';
import { dayLabel } from './format.ts';

// What every list of Coordinators says of one, in the same words (deck-work.ts, sidebar-words.ts, deck-issues.ts):
// that its Router needs the user, how much waits, its autopilot. And where a thing that waits leads.

/** Something on one Coordinator that waits for the user, as the server's summary lists it. */
export type HomeAttention = CoordinatorSummary['attention'][number];

/** How long ago, at the right of a row: a span today, then 「昨天」 or the date. */
export function homeAgo(iso: string, now: Date): string {
  const day = dayLabel(new Date(iso), now);
  return day === '今天' ? shortSpan(iso, now) : day;
}

/** While it needs the user (the Server's routerNeedsUser): it gave up, or it waits for usage the program does not wait for. */
export function routerWaitTitle(router: Pick<CoordinatorRouter, 'state' | 'reason'>): string {
  return router.state === 'waiting' ? 'Coordinator 在等额度' : 'Coordinator 停下了';
}

/** What a list says of a Coordinator's autopilot: what the deputy took that the user has not looked at, and that it is on. */
export function autopilotMarks({
  autopilot,
  deputyUnseen,
}: Pick<CoordinatorSummary, 'autopilot' | 'deputyUnseen'>): string[] {
  return [...(deputyUnseen ? [`deputy 定了 ${deputyUnseen} 题`] : []), ...(autopilot ? ['autopilot'] : [])];
}

interface Indicator {
  icon: 'error' | 'waiting_user' | 'working' | 'idle';
  /** 「等你 N」 in amber, 「Coordinator 停下了」 in red. */
  wait: { text: string; tone: 'amber' | 'red' } | null;
}

/** Its icon takes what most needs the user, a Router that needs them before what waits. */
export function homeIndicator(
  router: string | null,
  asks: number,
  working: number,
  pendingToolConfirmations = 0,
): Indicator {
  if (pendingToolConfirmations > 0) return { icon: 'waiting_user', wait: { text: '广播模型待确认', tone: 'amber' } };
  if (router) return { icon: 'error', wait: { text: router, tone: 'red' } };
  if (asks > 0) return { icon: 'waiting_user', wait: { text: `等你 ${asks}`, tone: 'amber' } };
  return { icon: working > 0 ? 'working' : 'idle', wait: null };
}

/** Where something that waits leads in the work page. */
export type HomeTarget = { kind: 'router' } | { kind: 'flag'; n: number } | { kind: 'question'; n: number };

/** A file to review opens in the viewer. */
export type InboxTarget = HomeTarget | { kind: 'review'; artifact: string };
