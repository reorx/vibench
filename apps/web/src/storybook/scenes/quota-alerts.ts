import type { CoordinatorPreference } from '@/lib/api/types.ts';
import type { DemoCoordinator } from '../coordinator/home-demo.ts';

// Quota alerts (kb/plans/2026-12-23-quota-alert.md): a Coordinator whose config file has rules for them. The row's
// menu on the Deck, and the switch and the settings in the title menu, all go by these.

/** The plan's own example. */
export const QUOTA_RULE = {
  agent: 'claude',
  below: 5,
  instructions:
    '不再用 Opus 和 Fable 开新的 Worker，Sonnet 可以继续用。\n各个 role 的模型列表里去掉 opus 和 fable，develop 把 astra 放在第一位。\n',
};

const sonnet = {
  text: 'sonnet:high',
  choice: { agent: 'claude', model: 'claude-sonnet-5-5', effort: 'high' },
  problem: null,
} as const;

export function alerting(record: DemoCoordinator, quotaAlerts = [QUOTA_RULE]): DemoCoordinator {
  const preference: CoordinatorPreference = {
    source: 'global',
    files: [{ scope: 'global', path: '~/.agents/coordinator.yaml', state: 'ok', problems: [] }],
    appliedAt: record.createdAt,
    overrides: [],
    router: { models: [sonnet], readProject: false, notify: false, workerMessages: true, contextLimit: null },
    worker: { models: [sonnet] },
    roles: [],
    guidelines: '',
    quotaAlerts,
  };
  return { ...record, preference };
}
