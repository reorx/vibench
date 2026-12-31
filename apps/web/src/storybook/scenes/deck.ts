import { flag, questionGroup, routerCall, worker, working } from '../coordinator/build.ts';
import { freshCoordinator } from '../coordinator/home-demo.ts';
import type { World } from '../fake-server.ts';
import { holdFile } from '../fake-server/files.ts';
import { ago, issue, project, session } from '../fixtures.ts';
import { coordinatorWorld } from './coordinators.ts';

// What the home page, a project's page and the sidebar show in their stories: vibench with Issues of every state and
// three open Coordinators, one that waits for answers, one that stopped and one at work.

/** vibench's id. */
export const VIBENCH_ID = 'p-vibench';
const demo = coordinatorWorld();
const projects = [
  ...demo.projects,
  ...['recipe-box', 'dotfiles', 'blog', 'cli'].map((name) =>
    project({ id: name, name, path: '~/Code/' + name, deviceId: 'dev_local' }),
  ),
];
const draft = { session: null, status: 'draft' } as const;
// DeckAIssue orders the five events around the two starts. Keep the search demo's own clock.
const search = demo.coordinators!.find((row) => row.id === 'c-search')!;
/** So many minutes after c-search was made. */
export const fromSearch = (minutes: number) => new Date(Date.parse(search.createdAt) + minutes * 60000).toISOString();
search.issueIds = ['i236'];
search.demo.now = new Date(fromSearch(155));
const work = search.demo.work;
const askedEntry = work.entries.at(-1)!.seq + 1;
const askedAt = fromSearch(65);
work.entries = [...work.entries, routerCall(askedEntry, askedAt, null, 'ask_user', {}, ['Q2', 'Q3'])];
work.questions = questionGroup(2, { askedEntry, forWorker: 'search-api', createdAt: askedAt }, [
  [
    '中文分词用哪种做法？',
    {
      impact: 'T3 写不了查询，T4、T7 排在后面',
      options: [{ name: 'trigram' }, { name: 'jieba' }],
      recommend: 'trigram',
    },
  ],
  ['两个字以下的搜索词用 LIKE 兜底吗？'],
]);

const baseline = freshCoordinator(
  'c-bench',
  VIBENCH_ID,
  'dev_local',
  { project: 'vibench', device: 'Atlas', cwd: '~/code/vibench' },
  new Date(fromSearch(35)),
);
baseline.script = 'none';
baseline.demo.now = new Date(search.demo.now);
baseline.issueIds = ['i236'];
baseline.demo.work.title = '搜索的性能基线';
baseline.demo.work.workers = [worker('bench', working(baseline.createdAt))];

const createdAt = fromSearch(-5 * 1440);
const mock = holdFile(
  demo,
  { file: () => 'fil_search', item: () => 'ii_search', version: () => 'iiv_search' },
  { name: 'search-mock.png', mime: 'image/png', size: 2051 },
  { issueId: 'i236', deviceId: null, path: null, at: createdAt, width: 720, height: 480 },
);
const searchIssue = issue({
  id: 'i236',
  number: 236,
  projectId: VIBENCH_ID,
  title: 'Issue 全文搜索',
  planned: true,
  description:
    'Issue 多了以后找不到旧的。要能按标题、描述、评论搜，三端（Web、CLI、托管 Web）一样。\n中文要能搜，结果里高亮关键词。',
  createdAt,
  updatedAt: createdAt,
  attachments: [
    {
      id: 'ii_search',
      fileId: mock.id,
      name: mock.name,
      mime: mock.mime,
      size: mock.size,
      width: mock.width,
      height: mock.height,
      createdAt,
    },
  ],
  run: draft,
});

const activity = { issueId: searchIssue.id, attention: null, sessionId: null, sessionItemId: null };
const starts = [search, baseline].map(({ id, createdAt, demo }) => ({
  ...activity,
  id: 'act_' + id,
  kind: 'coordinator_started' as const,
  data: { coordinatorId: id, title: demo.work.title, reopened: false },
  createdAt,
  updatedAt: createdAt,
}));
export const deckWorld = coordinatorWorld({
  projects,
  coordinators: [...demo.coordinators!, baseline],
  files: demo.files,
  activities: [
    {
      ...activity,
      id: 'act_created',
      kind: 'created',
      data: { title: searchIssue.title, description: searchIssue.description, extraRequirements: null },
      createdAt,
      updatedAt: createdAt,
    },
    {
      ...activity,
      id: 'act_scope',
      kind: 'comment',
      createdAt: fromSearch(-1440),
      updatedAt: fromSearch(-1440),
      data: { author: { type: 'user' }, text: '先搜标题和描述，评论以后再说。' },
    },
    ...starts,
    {
      ...activity,
      id: 'act_split',
      issueId: 'i220',
      kind: 'issue_created',
      createdAt: ago(8000),
      updatedAt: ago(8000),
      data: {
        issueId: 'i241',
        issueNumber: 241,
        title: 'Issue 列表按标签筛选',
        sessionId: 'ses_220',
        sessionName: '规划',
      },
    },
    {
      ...activity,
      id: 'act_agent',
      issueId: 'i220',
      kind: 'comment',
      createdAt: ago(7000),
      updatedAt: ago(7000),
      data: {
        author: { type: 'agent', issueId: 'i220', issueNumber: 220, sessionId: 'ses_220', sessionName: '规划' },
        text: '筛选拆成了另一个 Issue。',
      },
    },
    {
      ...activity,
      id: 'act_search',
      kind: 'comment',
      createdAt: fromSearch(75),
      updatedAt: fromSearch(75),
      data: {
        author: {
          type: 'coordinator',
          coordinatorId: 'c-search',
          title: 'Issue 全文搜索',
          worker: null,
          sessionId: 'as_router',
        },
        text: '方案定了：SQLite FTS5，Server、Web、CLI 共用一个搜索接口。索引表和迁移已经交了（T2）。\n停在：查询卡在中文分词的做法，在等你回答 Q2。还没做的：关键词高亮、给旧数据补索引。',
      },
    },
  ],
  issues: [
    searchIssue,
    // Run in Signal Box: a session that waits for the user, and an Issue that session created.
    issue({
      id: 'i220',
      number: 220,
      projectId: VIBENCH_ID,
      title: '标签的数据结构',
      dependsOn: ['i236'],
      description: '一个 Issue 可以有多个标签。',
      createdAt: ago(9000),
      run: {
        session: session({ id: 'ses_220', issueId: 'i220', status: 'idle' }),
        status: 'needs_attention',
        attention: { reason: 'plan', since: ago(600), note: null, reportId: null },
      },
    }),
    issue({
      id: 'i241',
      number: 241,
      projectId: VIBENCH_ID,
      title: 'Issue 列表按标签筛选',
      dependsOn: ['i236'],
      planned: true,
      description: '标签多选，和搜索一起用，筛选条件写进地址。',
      run: draft,
    }),
    issue({
      id: 'i238',
      number: 238,
      projectId: VIBENCH_ID,
      title: '托管 Web 断线后自动重连',
      description: '手机锁屏再打开，页面停在「连不上」，要手动刷新。',
      run: draft,
    }),
    issue({
      id: 'i88',
      number: 88,
      projectId: 'p-notes',
      title: '目录跟随阅读进度滚动',
      description: '保持当前小节在目录中可见。',
      run: draft,
    }),
    issue({
      id: 'i233',
      number: 233,
      projectId: VIBENCH_ID,
      title: '保存搜索记录',
      description: '只保留最近十条。',
      endedAt: ago(1200),
      createdAt: ago(7200),
      run: { session: null, status: 'done' },
    }),
  ],
});

/** Another project's Coordinator, with what has waited longest and what came last. */
const reading = freshCoordinator(
  'c-toc',
  'p-notes',
  'dev_local',
  { project: 'notes-site', device: 'Atlas', cwd: '~/code/notes-site' },
  new Date(fromSearch(-1440)),
);
reading.demo.work.title = '目录跟随阅读进度';
reading.demo.work.flags = [
  flag(1, '线上的旧文章没有小节标题', { blocking: true, createdAt: fromSearch(-1440) }),
  flag(2, '字体的授权快到期了，要你续', { blocking: true, createdAt: fromSearch(100) }),
];
/** With `c-toc` of notes-site, whose Flags are the oldest and the newest of what waits. */
export const waitsWorld: World = { ...deckWorld, coordinators: [...deckWorld.coordinators!, reading] };

/** One nobody works on. */
export const quiet = (id: string, title: string, minutes: number, projectId = VIBENCH_ID) => {
  const row = freshCoordinator(
    id,
    projectId,
    'dev_local',
    { project: 'vibench', device: 'Atlas', cwd: '~/code/vibench' },
    new Date(fromSearch(minutes)),
  );
  row.script = 'none';
  row.demo.work.title = title;
  // Ended now: 最近结束的 lists the last seven days.
  row.demo.now = new Date();
  return row;
};
