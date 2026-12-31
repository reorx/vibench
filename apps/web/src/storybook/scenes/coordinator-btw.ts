import type { ThreadEntry } from '@/lib/coordinator-thread.ts';
import { btwFailed, btwReply, routerReply, task, userAsks, userSays, worker, working } from '../coordinator/build.ts';
import { demoBtwArchived } from '../coordinator/btw-demo.ts';
import { type DemoCoordinator, freshCoordinator } from '../coordinator/home-demo.ts';
import { routerAt, VIBENCH } from '../coordinator/work-demo.ts';
import type { World } from '../fake-server.ts';
import { agentDirectory, agentPresets } from '../fixtures.ts';
import { coordinatorWorld } from './coordinators.ts';
import { CLAUDE_NEW } from './models.ts';

// A question asked on the side (kb/plans/2026-12-30-btw/index.md), in the Coordinator its pictures were drawn from:
// the Router is at work on something else all along. Times count back from now.

export const BTW_ID = 'crd_btw';

export const QUESTION = '我们有没有做过分开新旧版的工作？当时把旧版命名为什么了？';
export const ANSWER =
  '做过。旧版界面叫 **Signal Box**，搬到了 `/v1` 下面；新版就叫 Coordinator，从根地址打开。两个名字的说明在 `kb/docs/glossary.md`「容易混的词」。';

/** What the Thread has of it already: nothing, the answer (`archived`: its Worker gone since), or that there is none. */
export type BtwHeld = 'answered' | 'archived' | 'interrupted' | 'start_failed';

function btwCoordinator(held?: BtwHeld): DemoCoordinator {
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const session = { n: 1, id: 'as_btw' };
  const reason = 'Claude Code 没有登录';
  const entries: ThreadEntry[] = [
    userSays(1, ago(42), '发布 live', 1),
    routerReply(2, ago(38), 1, 'live 已经发布，独立验证通过（T18）。'),
    userSays(3, ago(4), '把 T19 的验证结果贴出来', 2),
    ...(held ? [userAsks(4, ago(3), 'btw', `/btw ${QUESTION}`, { session })] : []),
    ...(held === 'answered' || held === 'archived' ? [btwReply(5, ago(2), 'btw', ANSWER, [4])] : []),
    ...(held === 'interrupted' ? [btwReply(5, ago(2), 'btw', '', [4], { outcome: 'interrupted' })] : []),
    ...(held === 'start_failed' ? [btwFailed(5, ago(2), 'btw', [4], 'start_failed', reason)] : []),
  ];
  const btw = worker(
    'btw',
    { state: 'idle', reason: null, since: ago(2) },
    {
      role: 'btw',
      readOnly: true,
      model: 'claude-opus-5-6',
    },
  );
  const record = freshCoordinator(BTW_ID, 'p-vibench', 'dev_local', VIBENCH, new Date(ago(130)));
  const usual = { agent: 'claude' as const, model: 'claude-opus-5-6', effort: 'high' as const };
  const demo = {
    ...record.demo,
    now: new Date(),
    work: {
      ...record.demo.work,
      title: 'Coordinator 机制优化',
      router: routerAt('processing', ago(4), { n: 1, id: 'as_router' }),
      tasks: [
        task(18, '新旧界面分离，发布到 live', { status: 'done' }),
        task(19, 'Router 的三处措辞', { status: 'doing', workers: ['archive-wording-exec'] }),
      ],
      workers: [worker('archive-wording-exec', working(ago(20)), { role: 'execute' }), ...(held ? [btw] : [])],
      entries,
      blocks: [
        { n: 1, state: 'done' },
        { n: 2, state: 'processing' },
      ],
    },
  };
  return {
    ...record,
    script: 'none',
    live: true,
    defaults: { router: usual, default: usual },
    demo: held === 'archived' ? demoBtwArchived(demo, 'btw') : demo,
  };
}

/** The device has the models of today, and the user has a preset of two of them and one of another company's. */
const agents = () =>
  agentDirectory().map((entry) =>
    entry.agent === 'claude' && entry.inspection
      ? { ...entry, inspection: { ...entry.inspection, models: CLAUDE_NEW } }
      : entry,
  );
const presets = () =>
  agentPresets().flatMap((preset) => {
    if (preset.id === 'pre_sol_high') return [preset];
    if (preset.id === 'pre_opus_high') return [{ ...preset, model: 'claude-opus-5-6', modelName: 'Opus 5.6' }];
    if (preset.id === 'pre_sonnet_medium') return [{ ...preset, model: 'claude-sonnet-5-6', modelName: 'Sonnet 5.6' }];
    return [];
  });

export const btwWorld = (held?: BtwHeld, parts: Partial<World> = {}): World =>
  coordinatorWorld({ coordinators: [btwCoordinator(held)], agents: agents(), agentPresets: presets(), ...parts });
