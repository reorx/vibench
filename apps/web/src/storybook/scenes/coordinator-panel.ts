// Four days of a Coordinator that prepares a release, with five Recaps and four Overviews: what the windows of the two
// commands list as their history (kb/plans/2026-12-25-recap-overview-panel/index.md, the prototype's scene).
import type { CoordinatorOverviewCard, CoordinatorRecap } from '@/lib/api/types.ts';
import type { ThreadEntry } from '@/lib/coordinator-thread.ts';
import {
  flag,
  overviewMaterials,
  overviewWritten,
  question,
  recapMaterials,
  recapWritten,
  routerReply,
  task,
  userOverview,
  userRecap,
  userSays,
  worker,
  working,
} from '../coordinator/build.ts';
import { type DemoCoordinator, freshCoordinator } from '../coordinator/home-demo.ts';
import { routerAt, VIBENCH } from '../coordinator/work-demo.ts';
import { RELEASE, RELEASE_CARD } from './coordinator-overview-data.ts';
import { coordinatorWorld } from './coordinators.ts';

export const PANEL_ID = 'crd_panel';

const at = (daysAgo: number, clock: string) => {
  const [hour, minute] = clock.split(':').map(Number) as [number, number];
  const date = new Date();
  date.setDate(date.getDate() - daysAgo);
  date.setHours(hour, minute, 0, 0);
  return date.toISOString();
};
const said = (text: string) => ({ text, refs: [] as string[] });

const RECAPS: CoordinatorRecap[] = [
  {
    headline: '六件审计的清理都做完了；落地页的第一版等你看，看完才能写文案。',
    waiting: [said('看一遍落地页第一版（T2），重点看首屏那一段。')],
    done: [said('隐私、截图和 .gitignore 三件审计必做项已合入（T7、T8、T10）。')],
    running: [said('分发方案：在比较安装脚本和 Homebrew 两种装法（T5）。')],
  },
  {
    headline: '向导的页面设计已经合入；分发定了先做安装脚本，Homebrew 放到 1.0.0 之后。',
    done: [said('设置向导的页面视觉设计已合入（T11）。')],
    decided: [said('安装只走一条命令，Homebrew 等 1.0.0 之后再加。')],
    running: [said('设置向导在实现，预计今晚交（T23）。')],
  },
  {
    headline: '落地页和调查页已经上线；现在只等你定现场实测的时间。',
    waiting: [said('定下现场实测什么时候开始，约 30 分钟（Q57）。')],
    done: [said('vibench.dev 整站首次发布，手机和电脑都看过（T26）。')],
    running: [said('更新提示：电脑上做完了，差手机（T14）。')],
  },
  {
    headline: 'nightly 双站昨晚上线，没有出错；没有等你的事。',
    done: [
      said('托管站双站上线，切换时中断约 40 秒（T17）。'),
      said('落地页「菜谱站」改成了「网站」，已经重新发布（T29）。'),
    ],
    running: [said('后台服务包成 Vibench.app：在写两台机器的实测步骤（T16）。')],
  },
  {
    headline: '落地页的十二条建议都改好了，等你看完就第二次发布；现场实测的路线也排好了。',
    waiting: [
      said('看一遍落地页第二轮的改动（T32），看完就发布。'),
      said('定下现场实测什么时候开始，约 25–35 分钟（Q57）。'),
    ],
    done: [said('三件要你在场的实测合成了一条路线，约 30 分钟走完（T30）。')],
    running: [said('更新提示：代码做完，差手机实测（T14）。')],
  },
];

const HIGHLIGHTS = [
  '四条线都开了头，最该先定的是分发：安装方式不定，向导的最后一步写不了。',
  '向导做完了，后台服务的授权实测没人能替你做，它挡着分发一期。',
  '离 1.0.0 还差两件：安装脚本和发布命令。两件都等现场实测的结果。',
];

const written = (highlight: string): CoordinatorOverviewCard => ({
  ...RELEASE_CARD,
  highlight: said(highlight),
  waiting: [],
  lines: RELEASE_CARD.lines.slice(0, 4),
  cited: { Q57: 'open', Q60: 'answered' },
});

export function panelCoordinator(): DemoCoordinator {
  const entries: ThreadEntry[] = [];
  const blocks: { n: number; state: string }[] = [];
  const next = () => entries.length + 1;
  const talk = (when: string, words: string, reply: string) => {
    const n = blocks.length + 1;
    entries.push(userSays(next(), when, words, n));
    entries.push(routerReply(next(), when, n, reply));
    blocks.push({ n, state: 'done' });
  };
  const recap = (when: string, card: CoordinatorRecap, words = '/recap') => {
    const n = blocks.length + 1;
    const range = { from: Math.max(1, entries.length - 5), until: entries.length };
    entries.push(userRecap(next(), when, words, n));
    entries.push(recapMaterials(next(), when, n, range));
    entries.push(recapWritten(next(), when, n, card, range));
    entries.push(routerReply(next(), when, n, 'Recap 写好了。'));
    blocks.push({ n, state: 'done' });
  };
  const overview = (when: string, card: CoordinatorOverviewCard) => {
    const n = blocks.length + 1;
    entries.push(userOverview(next(), when, '/overview', n));
    entries.push(overviewMaterials(next(), when, n));
    entries.push(overviewWritten(next(), when, n, card));
    entries.push(routerReply(next(), when, n, 'Overview 写好了。'));
    blocks.push({ n, state: 'done' });
  };
  talk(at(3, '09:12'), '把落地页、分发和 onboarding 推到 1.0.0', '好，先拆成几条线，文档那条也算上。');
  talk(at(3, '11:40'), '审计里必做的几项先做，做完再动落地页', '好。T7、T8、T10 先开，落地页的草图同时画。');
  overview(at(3, '18:40'), written(HIGHLIGHTS[0]!));
  recap(at(2, '09:05'), RECAPS[0]!);
  talk(
    at(2, '09:20'),
    '首屏可以，第二屏的字太多，删掉一半',
    '已经转给 landing-page。删完之后，第二屏只留一句话和一张图，手机上不用滚动就能看完。',
  );
  talk(
    at(2, '14:20'),
    '安装就走一条命令，Homebrew 以后再说',
    '记下了。分发方案按这个改，今天晚些时候给你看定稿：一条命令装好后台服务和命令行，升级也走同一条命令。',
  );
  recap(at(2, '21:48'), RECAPS[1]!, '/recap 从上次 Recap 之后开始');
  overview(at(1, '08:30'), written(HIGHLIGHTS[1]!));
  talk(
    at(1, '10:05'),
    '调查页可以上线了，文案我看过，没问题',
    '好，和落地页一起发布。发布完我会在手机和电脑上各看一遍，再告诉你地址。',
  );
  recap(at(1, '13:10'), RECAPS[2]!);
  talk(
    at(1, '16:30'),
    '「菜谱站」改成「网站」，单独重新发一次',
    '好，只改这一处，今晚重新发布。别的改动留到第二次发布一起带上。',
  );
  overview(at(1, '22:15'), written(HIGHLIGHTS[2]!));
  recap(at(0, '08:52'), RECAPS[3]!, '/recap 从上次 Recap 之后开始');
  talk(
    at(0, '10:30'),
    '落地页我提了十二条建议，都在 A31 的批注里，逐条改',
    '收到十二条，都交给 landing-v2 了。\n\n- 八条是文字，今天中午前改完\n- 四条动到布局，其中「故事里的一天」要先画再写',
  );
  talk(
    at(0, '12:15'),
    '三件要我在场的实测，能不能合成一次做完？',
    '能。合成一条路线，约 30 分钟：先在 Mac 上授权后台服务，再用手机走一遍配对和更新提示，最后在 nightly 上核对两站的版本。路线排好后发给你。',
  );
  recap(at(0, '14:06'), RECAPS[4]!);
  talk(at(0, '15:20'), '路线看过了，时间我晚点定', '好，Q57 先留着。你定了时间，我提前十分钟把两台机器准备好。');
  overview(at(0, '16:58'), { ...RELEASE_CARD, cited: { Q57: 'open', Q60: 'answered' } });
  const start = at(3, '09:12');
  const record = freshCoordinator(PANEL_ID, 'p-vibench', 'dev_local', VIBENCH, new Date(start));
  return {
    ...record,
    script: 'none',
    demo: {
      ...record.demo,
      now: new Date(),
      work: {
        ...record.demo.work,
        title: '1.0.0 发布',
        router: routerAt('idle', at(0, '16:58'), { n: 1, id: 'as_router' }),
        tasks: RELEASE.map(({ n, title, status, deps, workers }) =>
          task(n, title, { status: status as never, dependsOn: deps, workers }),
        ),
        questions: [
          question(57, '现场实测什么时候开始？', {
            askedEntry: 2,
            status: 'answered',
            answer: { text: '晚点定' } as never,
          }),
        ],
        flags: [flag(8, '设置向导还没提交的改动挡着合入', { status: 'closed' })],
        workers: [
          worker('landing-v2', working(at(0, '15:30')), { role: 'design' }),
          worker('update-notice', working(at(0, '16:10')), { role: 'develop' }),
        ],
        entries,
        blocks,
      },
    },
  } as DemoCoordinator;
}

export const panelWorld = () => coordinatorWorld({ coordinators: [panelCoordinator()] });
