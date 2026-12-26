import type { CoordinatorRouter } from './api/types.ts';
import { routerNotice } from './coordinator-lifecycle.ts';
import { workerKey } from './coordinator-work.ts';
import type { WorkerView } from './coordinator-view.ts';
import { type Bunch, requestWords } from './report-kinds.ts';

// The one line 设置向导 leaves on the work page of the Coordinator its sixth step opened
// (kb/plans/2026-12-17-onboarding/setup-guide.md「第 6 步」): what is being waited for, why it did not run,
// or that it answered. Whether it has is the Server's word (the step first_run); what is left of the setup then is
// setup-guide.ts's afterFirstRun.

export interface FirstRunFacts {
  /** A Worker handed in a result and the Coordinator answered. */
  completed: boolean;
  ended: boolean;
  router: Pick<CoordinatorRouter, 'state' | 'reason'> & { autoRetries?: number };
  workers: readonly Pick<WorkerView, 'status' | 'state'>[];
  /** Questions of the Coordinator waiting for the user. */
  asking: boolean;
  /** The files that wait for the user to review them; null: none does. */
  reviewing: Bunch | null;
  /** The agent the Coordinator runs on, as its name is shown. */
  agent: { id: string; name: string };
  /** When it was opened, and now, in ms. */
  startedAt: number;
  now: number;
}

export type FirstRun =
  | { kind: 'running'; text: string }
  | { kind: 'failed'; title: string; text: string; retry: boolean }
  | { kind: 'done' };

/** A start longer than this gets a word about why. */
const SLOW_MS = 20_000;

export function firstRun(facts: FirstRunFacts): FirstRun {
  const { completed, ended, router, workers, asking, reviewing, agent, startedAt, now } = facts;
  if (completed) return { kind: 'done' };
  if (ended)
    return { kind: 'failed', title: '这个 Coordinator 已经结束了', text: '它还没有交出结果。回到向导，再开始一次。', retry: false };
  const notice = routerNotice(router);
  if (notice && router.reason?.code === 'usage_limit')
    return { kind: 'failed', title: `没跑起来：${agent.name} 的额度用完了`, text: notice.detail, retry: notice.retry !== null };
  if (notice?.tone === 'error')
    return { kind: 'failed', title: '没跑起来：Coordinator 停下了', text: notice.detail, retry: notice.retry !== null };
  if (notice) return { kind: 'running', text: `${notice.title}。${notice.detail}` };
  if (workers.some((worker) => workerKey(worker) === 'working'))
    return { kind: 'running', text: 'Coordinator 派了一个 Worker 去读仓库，等它回来。' };
  if (router.state === 'processing') {
    if (workers.length) return { kind: 'running', text: 'Worker 读完了，Coordinator 正在整理给你的回复。' };
    return { kind: 'running', text: now - startedAt > SLOW_MS ? slow(agent) : 'Coordinator 正在启动。' };
  }
  if (asking) return { kind: 'running', text: 'Coordinator 问了你一个问题，回答以后它接着做。' };
  if (reviewing) return { kind: 'running', text: `Coordinator ${requestWords(reviewing)}，看完它接着做。` };
  // It answered, or never got going: without a Worker's result the step is not done.
  if (now - startedAt <= SLOW_MS) return { kind: 'running', text: 'Coordinator 正在启动。' };
  return workers.length
    ? { kind: 'running', text: '等 Worker 交结果，Coordinator 再回复你。' }
    : { kind: 'running', text: '还没有 Worker 去读仓库。对 Coordinator 说「派一个 Worker 去读」，就能走完这一步。' };
}

const slow = (agent: FirstRunFacts['agent']) =>
  `Coordinator 正在启动。${agent.name} 第一次启动可能要${agent.id === 'agy' ? '一分钟' : '一会儿'}。`;
