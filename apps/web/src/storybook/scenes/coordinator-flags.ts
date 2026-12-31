import {
  artifact,
  decision,
  flag,
  idle,
  questionGroup,
  routerCall,
  routerReply,
  task,
  userSays,
  worker,
  working,
} from '../coordinator/build.ts';
import { freshCoordinator } from '../coordinator/home-demo.ts';
import type { World } from '../fake-server.ts';
import { coordinatorWorld } from './coordinators.ts';

// A Flag with steps only the user can do (F13, it blocks T31) and one that blocks nothing (F15), in one Coordinator;
// another one waits with a Question.

export const FLAGS_ID = 'viewer';

const STEPS = [
  '先刷新网页，全程不要点 Send。',
  '',
  '1. **Mac 的 Safari**：打开 A9-1，点「在新窗口打开」。应该开出一个单独的窗口，刷新后还是它。',
  '2. **还在 Safari**：点「写意见」打几个字，把窗口拉到最窄再拉宽。字应该还在。',
  '3. **iPhone**：打开同一份文件，点「文件信息」→「在新窗口打开」。',
  '',
  '试完告诉我一声，哪一步不对就说是第几步。',
].join('\n');

/** What the Coordinator writes once the first two steps are known to be done. */
export const LEFT =
  '前两步过了，不用再试。只剩这一步：\n\n1. **iPhone**：打开 A9-1，点「文件信息」，往下滑到底，再点「在新窗口打开」。';

export function flagsWorld(): World {
  const now = new Date();
  const ago = (minutes: number) => new Date(+now - minutes * 60000).toISOString();
  const make = (id: string, title: string) => {
    const where = { project: 'vibench', device: 'Atlas', cwd: '~/code/vibench' };
    const record = freshCoordinator(id, 'p-vibench', 'dev_local', where, now);
    record.script = 'none';
    record.demo.work.title = title;
    return record;
  };
  const viewer = make(FLAGS_ID, '新的文件查看器');
  viewer.readSeq = 5;
  viewer.demo.work = {
    ...viewer.demo.work,
    status: {
      goal: '看文件、写意见、在新窗口打开，都在同一个查看器里做完。',
      summary: '新查看器已经发到这台 Mac。Safari 和 iPhone 还没有人试过。',
      next: ['- F13 试完，T31 就可以收尾', '- T32 的意见图片在做，今天交'].join('\n'),
      updatedAt: ago(26),
    },
    flags: [
      flag(13, '在 Safari 和 iPhone 上各试一次新查看器', {
        blocking: true,
        blockingSince: ago(134),
        impact: '这几处只有你能试，没试之前 T31 收不了尾。',
        state: STEPS,
        links: ['T31'],
        createdAt: ago(134),
      }),
      flag(15, '把「导入只用副本」这条决定转告另一个 Coordinator', {
        canActSince: ago(300),
        impact: '不转告的话，那边的测试可能碰到真实的笔记库。',
        state: '把下面这段发过去：\n\n> 真正的导入由我自己手动做，测试只用副本。',
        createdAt: ago(300),
      }),
    ],
    tasks: [
      task(31, '在新窗口里打开文件', { workers: ['viewer-dev'], status: 'submitted', createdAt: ago(600) }),
      task(32, '写意见时可以带图片', { workers: ['comment-images'], status: 'doing', createdAt: ago(200) }),
    ],
    decisions: [decision(4, '发完意见就关掉查看器', '看完一份就回到对话。')],
    workers: [worker('comment-images', working(ago(18))), worker('viewer-dev', idle(ago(140)))],
    artifacts: [artifact(9, '新查看器的方案', { worker: 'viewer-dev' })],
    entries: [
      userSays(1, ago(150), '新查看器做完了就发到这台 Mac。', 1),
      routerCall(2, ago(134), 1, 'open_flag', { title: '在 Safari 和 iPhone 上各试一次新查看器' }, ['F13']),
      routerReply(
        3,
        ago(133),
        1,
        '新查看器已经发到这台 Mac。Safari 和 iPhone 只有你能试，步骤写在 F13，大约三分钟。试完 T31 就收尾。',
      ),
      userSays(4, ago(30), '意见里带图片的什么时候能用？', 2),
      routerReply(5, ago(26), 2, 'T32 在做，今天交。它不等 F13。'),
    ],
    blocks: [
      { n: 1, state: 'done' },
      { n: 2, state: 'done' },
    ],
  };
  const search = make('search', 'Issue 全文搜索');
  search.readSeq = 1;
  search.demo.work = {
    ...search.demo.work,
    status: { goal: '搜得到 Issue 全文。', summary: '索引已建。', next: '- 等你定分词方案', updatedAt: ago(39) },
    workers: [worker('search-api', idle(ago(39)))],
    questions: questionGroup(2, { askedEntry: 2, forWorker: 'search-api', createdAt: ago(39) }, [
      [
        '中文分词用 FTS5 trigram，还是接 jieba？',
        { options: [{ name: 'trigram' }, { name: 'jieba' }], recommend: 'trigram' },
      ],
    ]),
    entries: [
      userSays(1, ago(60), '实现 Issue 全文搜索', 1),
      routerCall(2, ago(39), 1, 'ask_user', {}, ['Q2']),
      routerReply(3, ago(39), 1, '索引已交，现在只差你定下中文分词方案。'),
    ],
    blocks: [{ n: 1, state: 'done' }],
  };
  return coordinatorWorld({ coordinators: [viewer, search] });
}
