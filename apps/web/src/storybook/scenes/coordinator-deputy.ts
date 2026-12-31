import type { CoordinatorEntryVNext, CoordinatorQuestion } from '../../lib/api/types.ts';
import {
  decided,
  idle,
  itemsOf,
  judging,
  left,
  questionGroup,
  routerCall,
  routerReply,
  systemEvent,
  userSays,
  worker,
  workerReply,
  working,
} from '../coordinator/build.ts';
import { type DemoCoordinator, freshCoordinator } from '../coordinator/home-demo.ts';
import type { WorkDemo } from '../coordinator/work-demo.ts';
import { coordinatorWorld } from './coordinators.ts';

// A Coordinator on autopilot (kb/plans/2026-12-24-autopilot/deputy.md): it asked three Questions for a Worker, which
// the deputy has first. `judged` plays what the deputy makes of them: it takes the first and leaves the other two;
// `overnight` goes on to a morning after, three more taken.

export const DEPUTY_ID = 'crd_deputy';
export const EXPORTER = 'export-chat';
export const ASKED = ['导出失败时，要不要自动重试？', '「导出」按钮放在哪里？', '要不要做成公开链接，谁拿到都能看？'];
export const RETRY = '重试一次，再失败就写明原因';
export const LEFT_WHY = ['两种放法都说得通，看你习惯', '会对外公开'];
/** The least sure of what was taken overnight. */
export const LEAST_SURE = '要不要连 Worker 的会话一起导出？';

type Work = WorkDemo['work'];

const at = (minute: number, hour = 7) => new Date(Date.UTC(2026, 11, 3, hour, minute)).toISOString();
const FIRST_ASKED = 5;

const choose = (names: [string, string], impact: string) => ({
  options: names.map((name) => ({ name })),
  recommend: names[0],
  impact,
});

function asked(): CoordinatorQuestion[] {
  const shared = { askedEntry: FIRST_ASKED, forWorker: EXPORTER, links: [EXPORTER, 'E:4'], createdAt: at(10) };
  return questionGroup(1, { ...shared, ...judging() }, [
    [ASKED[0]!, choose([RETRY, '不重试，直接写明原因'], '导出中断时用户看到什么。')],
    [ASKED[1]!, choose(['标题菜单里', '输入框下面'], '界面多不多一个按钮。')],
    [ASKED[2]!, choose(['先不做', '做成链接'], '对话内容会不会公开。')],
  ]);
}

export function deputyCoordinator(change: (work: Work) => Work = (work) => work): DemoCoordinator {
  const where = { project: 'vibench', device: 'Atlas', cwd: '~/code/vibench' };
  const record = freshCoordinator(DEPUTY_ID, 'p-vibench', 'dev_local', where, new Date(at(12)));
  const entries: CoordinatorEntryVNext[] = [
    systemEvent(1, at(1), { event: 'autopilot_switched', level: 'low', by: 'user', until: at(61) }, 1),
    userSays(2, at(1), '给对话加一个导出。晚上我不在，你看着办', 1),
    routerReply(3, at(2), 1, `交给 ${EXPORTER} 了。`),
    workerReply(4, at(9), EXPORTER, '导出的格式做好了，还有三件事要定。', { inBatch: 2 }),
    routerCall(FIRST_ASKED, at(10), 2, 'ask_user', {}, ['Q1', 'Q2', 'Q3']),
    routerReply(6, at(10), 2, '有三件事要定，问了你。'),
  ];
  const exporting = itemsOf(`as_${EXPORTER}`);
  const deputy = itemsOf('as_deputy');
  const work = change({
    ...record.demo.work,
    title: '对话导出',
    status: { goal: null, summary: null, next: '你答 Q2、Q3 后接着做。重试已经在做。', updatedAt: at(11) },
    workers: [
      worker(EXPORTER, working(at(11)), { role: 'execute' }),
      worker('deputy', idle(at(11)), { role: 'deputy', fullContext: true }),
    ],
    questions: asked(),
    entries,
    blocks: [1, 2].map((n) => ({ n, state: 'done' as const })),
  });
  return {
    ...record,
    script: 'none',
    autopilot: { level: 'low', by: 'user', until: at(61), part: 'work', next: 'off' },
    demo: {
      ...record.demo,
      sessions: {
        [`as_${EXPORTER}`]: [exporting.input(at(3), '做对话导出'), exporting.text(at(9), '导出的格式做好了。')],
        as_deputy: [
          { ...deputy.input(at(10), '请判断 Q1、Q2、Q3。'), origin: 'coordinator_questions' },
          deputy.text(at(11), 'Q1 以后随时能改，我来定。Q2、Q3 留给用户。'),
          deputy.end(at(11)),
        ],
      },
      work,
    },
  };
}

export const deputyWorld = (change?: (work: Work) => Work) =>
  coordinatorWorld({ coordinators: [deputyCoordinator(change)] });

const settle = (work: Work, results: Record<number, Partial<CoordinatorQuestion>>, when: string): Work['questions'] =>
  work.questions.map((each) =>
    each.status === 'open' && each.deputy?.state === 'judging'
      ? { ...each, ...results[each.n], statusSince: when, updatedAt: when }
      : each,
  );

/** The deputy is done with the three: what the user answered meanwhile stays the user's. */
export function judged(work: Work): Work {
  const seq = work.entries.length + 1;
  const why = '只影响失败的那一次，以后随时能改';
  const questions = settle(
    work,
    { 1: decided(RETRY, why, 95, seq), 2: left(LEFT_WHY[0], 60), 3: left(LEFT_WHY[1], 90) },
    at(11),
  );
  const mine = questions.filter((each, index) => each !== work.questions[index]);
  const took = mine.filter(({ status }) => status === 'answered').map(({ n }) => n);
  if (took.length === 0) return { ...work, questions };
  const event = {
    event: 'question_decided' as const,
    group: FIRST_ASKED,
    decided: took.map((n) => ({ n, option: RETRY, why, sure: 95 })),
    left: mine.filter(({ status }) => status === 'open').map(({ n }) => n),
  };
  const n = work.blocks.length + 1;
  return {
    ...work,
    questions,
    entries: [
      ...work.entries,
      systemEvent(seq, at(11), event, n),
      routerReply(seq + 1, at(11), n, `Q1 按 deputy 选的告诉 ${EXPORTER} 了，它先做这部分。`),
    ],
    blocks: [...work.blocks, { n, state: 'done' }],
  };
}

/** It came to nothing: the quota was used up, or five minutes went by. */
export const undecided = (work: Work): Work => ({
  ...work,
  questions: settle(work, { 1: left(), 2: left(), 3: left() }, at(15)),
});

/** The next morning: three more were asked and all of them taken. */
export function overnight(work: Work): Work {
  const before = judged(work);
  const seq = before.entries.length + 1;
  const n = before.blocks.length + 1;
  const more = [
    ['导出的文件用什么名字？', '日期加 Coordinator 的名字', '一眼认得出是哪一次，同名时自动加序号，不会覆盖', 90],
    [LEAST_SURE, '先不带，只导出你和 Coordinator 的对话', '文件小得多，以后加上也容易。不过你可能想把过程一起留着', 72],
    ['对话很长时，要不要分成几个文件？', '不分，都放在一个文件里', '一个文件好找也好发，真的太大了再分', 80],
  ] as const;
  const ids = more.map((_, index) => 4 + index);
  const event = {
    event: 'question_decided' as const,
    group: seq,
    decided: more.map(([, option, why, sure], index) => ({ n: ids[index]!, option, why, sure })),
    left: [],
  };
  return {
    ...before,
    questions: [
      ...before.questions,
      ...questionGroup(
        4,
        { askedEntry: seq, forWorker: EXPORTER, links: [EXPORTER], createdAt: at(0, 9) },
        more.map(([words, option, why, sure]) => [
          words,
          { ...choose([option, '换一种做法'], '导出的文件。'), ...decided(option, why, sure, seq + 2) },
        ]),
      ),
    ],
    entries: [
      ...before.entries,
      routerCall(
        seq,
        at(0, 9),
        n,
        'ask_user',
        {},
        ids.map((id) => `Q${id}`),
      ),
      routerReply(seq + 1, at(0, 9), n, '又有三件小事要定，问了你。'),
      systemEvent(seq + 2, at(1, 9), event, n + 1),
      routerReply(seq + 3, at(1, 9), n + 1, `都告诉 ${EXPORTER} 了。`),
    ],
    blocks: [...before.blocks, { n, state: 'done' }, { n: n + 1, state: 'done' }],
  };
}

/** Autopilot turned off: what the deputy still had waits for the user as any Question does. */
export function turnedOff(work: Work): Work {
  const n = work.blocks.length + 1;
  const off = systemEvent(
    work.entries.length + 1,
    at(16),
    { event: 'autopilot_switched', level: 'off', by: 'user', until: at(61) },
    n,
  );
  return {
    ...work,
    questions: settle(work, { 1: { deputy: null }, 2: { deputy: null }, 3: { deputy: null } }, at(16)),
    entries: [...work.entries, off],
    blocks: [...work.blocks, { n, state: 'done' }],
  };
}
