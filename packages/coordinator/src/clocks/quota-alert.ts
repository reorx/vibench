import { coordinatorRow, type Ctx } from '../context.ts';
import { appendEntry } from '../control/thread.ts';
import { featureOn } from '../features.ts';
import type { AgentQuotaWindow, Tx } from '../host.ts';
import type { QuotaAlertRule } from '../preference/schema.ts';
import { updateCoordinator } from '../store.ts';
import type { AlertInForce, AlertsInForce, QuotaAlertContent, QuotaRecoveredContent } from '../types.ts';

// kb/plans/2026-12-23-quota-alert.md. The quotas of the Coordinator's device are looked at every quotaAlertEveryMs
// against the rules of its file (`quota_alerts`). The Router is told once when what is left of a 7-day quota is below a
// line, with the user's words of that rule, and once when that is over; between the two the alert is in force
// (crd_coordinators.quota_alerted). Both records are for reference: they matter when a Worker is opened, which only an
// awake Router does, and it has read them by then. What to change is the Router's to do.

export type { AlertsInForce } from '../types.ts';

type Agent = QuotaAlertRule['agent'];

const SEVEN_DAYS_IN_MINUTES = 10_080;

/** Whether the quota is one of 7 days, by the names each Agent gives them; the others are not looked at. */
export function sevenDay(agent: Agent, window: string): boolean {
  if (agent === 'claude') return window === 'seven_day' || window.startsWith('seven_day_');
  if (agent === 'codex') return window.endsWith(`:${SEVEN_DAYS_IN_MINUTES}`);
  return window === 'gemini-weekly';
}

/** The whole percentage left, rounded as the quota panel does (quotaView, apps/web/src/lib/devices.ts); null: not known. */
export function quotaLeft({ usedPercent, resetsAt, exhausted }: AgentQuotaWindow, now: number): number | null {
  if (resetsAt !== null && Date.parse(resetsAt) <= now) return null;
  if (exhausted) return 0;
  return usedPercent === null ? null : Math.min(100, Math.max(1, 100 - Math.round(usedPercent)));
}

const alertKey = (agent: string, below: number, window: string) => `${agent}/${below}/${window}`;

/** The alerts in force, for a record: in the order they were given. */
export function alertsInForce(alerted: AlertsInForce | null): AlertInForce[] {
  return Object.entries(alerted ?? {})
    .map(([key, { seq }]) => {
      const [agent, below] = key.split('/', 2) as [string, string];
      const window = key.slice(agent.length + below.length + 2);
      return { agent, window, below: Number(below), alertSeq: seq };
    })
    .sort((a, b) => a.alertSeq - b.alertSeq);
}

/**
 * What a look finds. raise: the lines crossed that were not told yet. recover: the alerts whose quota was reset, or is
 * back at the line. forget: the keys of those whose rule is gone, for which nothing is said. An alert that recovers is
 * not raised in the same look.
 */
export function quotaAlertOf(
  rules: readonly QuotaAlertRule[],
  quotas: readonly AgentQuotaWindow[],
  alerted: AlertsInForce,
  now: string,
) {
  const at = Date.parse(now);
  const looked = quotas.flatMap((quota) => {
    const { agent, window, resetsAt } = quota;
    // Pi has no quota: it is paid by API key.
    const left = agent !== 'pi' && sevenDay(agent, window) ? quotaLeft(quota, at) : null;
    return left === null ? [] : [{ agent, window, resetsAt, left }];
  });
  const raise = rules.flatMap(({ agent, below, instructions }) =>
    looked
      .filter((quota) => quota.agent === agent && quota.left < below)
      .filter(({ window }) => !Object.hasOwn(alerted, alertKey(agent, below, window)))
      .map((quota) => ({ ...quota, below, instructions })),
  );

  const recover: AlertInForce[] = [];
  const forget: string[] = [];
  for (const alert of alertsInForce(alerted)) {
    const { agent, window, below } = alert;
    const key = alertKey(agent, below, window);
    const { resetsAt } = alerted[key]!;
    const left = looked.find((quota) => quota.agent === agent && quota.window === window)?.left;
    if (!rules.some((rule) => rule.agent === agent && rule.below === below)) forget.push(key);
    else if ((resetsAt !== null && at >= Date.parse(resetsAt)) || (left !== undefined && left >= below))
      recover.push(alert);
  }
  return { raise, recover, forget };
}

/** Whether to look now, the last look in this process being at `last`. A clock set back looks and counts from there. */
const due = (last: number | undefined, at: number, everyMs: number) =>
  last === undefined || at < last || at - last >= everyMs;

export function quotaAlertClock(ctx: Ctx, tx: Tx, coordinatorId: string, now: string): void {
  if (!ctx.host.agentQuota || !due(ctx.quotaLookedAt.get(coordinatorId), Date.parse(now), ctx.limits.quotaAlertEveryMs))
    return;
  ctx.quotaLookedAt.set(coordinatorId, Date.parse(now));
  const row = coordinatorRow(tx, coordinatorId)!;
  if (!featureOn(row, 'quota_alerts')) return;
  // Paid by use, the Router's Claude has no quota that could run out; its Workers run on the same.
  const byUse = row.defaults.router.provider === 'api';
  const rules = (row.preference?.quotaAlerts ?? []).filter(({ agent }) => !(byUse && agent === 'claude'));
  const alerted = row.quotaAlerted ?? {};
  if (!rules.length && !Object.keys(alerted).length) return;

  const quotas = rules.length ? ctx.host.agentQuota(row.deviceId) : [];
  const { raise, recover, forget } = quotaAlertOf(rules, quotas, alerted, now);
  if (!raise.length && !recover.length && !forget.length) return;
  const record = (content: QuotaAlertContent | QuotaRecoveredContent) =>
    appendEntry(ctx, tx, coordinatorId, {
      at: now,
      kind: 'system.event',
      from: 'system',
      to: null,
      expects: 'info',
      links: [],
      content: { ...content },
      byBatch: null,
      byAttempt: null,
      sessionId: null,
      turn: null,
      source: null,
    });

  const next = { ...alerted };
  for (const key of forget) delete next[key];
  for (const alert of recover) {
    record({ event: 'quota_recovered', ...alert });
    delete next[alertKey(alert.agent, alert.below, alert.window)];
  }
  for (const { agent, window, left, below, resetsAt, instructions } of raise) {
    const seq = record({ event: 'quota_alert', agent, window, left, below, resetsAt, instructions });
    next[alertKey(agent, below, window)] = { at: now, seq, resetsAt };
  }
  updateCoordinator(tx, coordinatorId, { quotaAlerted: Object.keys(next).length ? next : null });
}
