import type { PageSays } from '@vibench/connection/page-marks';
import type { CoordinatorAcceptancePage } from '../../lib/api/types.ts';
import { idle, task, worker } from '../coordinator/build.ts';
import { type DemoCoordinator, freshCoordinator } from '../coordinator/home-demo.ts';
import { ago, type Submission, submitting } from '../coordinator/submitting.ts';
import before from '../data/marks/before.webp';
import now from '../data/marks/now.webp';
import phone from '../data/marks/phone.webp';
import settings from '../data/marks/settings.html?raw';
import type { World } from '../fake-server/world.ts';
import { coordinatorWorld } from './coordinators.ts';

// The files that places can be marked on (kb/plans/2026-12-23-viewer-annotation/index.md 功能 2), all of the reminders a
// library sends, asked for together: a page whose tabs and switches work, a picture, an acceptance page with a pair of
// pictures, and a Markdown file with one.
//
// A story cannot press in the page, whose frame is at an opaque origin: it has the page say what the marking script says
// of a press (`saying`). The rest is the script's own, the pictures too.

export const MARKS_ID = 'crd_marks';
export const PAGE = 'A8-1';
export const PICTURE = 'A10-1';
export const ITEMS = 'A12-1';
export const TEXT = 'A9-1';

const TASKS = { T14: '提醒设置：读者能关哪些、馆员能改什么' };

const TEXT_MD = `# 提醒设置：读者和馆员能改什么

读者改自己收到哪些提醒，馆员改每种提醒什么时候发。

![改好以后的样子](now.webp)

## 读者

每种提醒一个开关。逾期的不能关，页面上写明原因。

## 馆员

改提前几天、每天几点发。改了之后，已经排好的提醒按新的时间重新排。
`;

const ITEMS_PAGE: CoordinatorAcceptancePage = {
  kind: 'acceptance',
  format: 1,
  summary: '提醒设置改好了：每种提醒下面写着什么时候发，逾期的关不掉，也写了原因。已经合入，还没有发布。',
  items: [
    {
      id: 'C1',
      title: '每种提醒写明什么时候发',
      result: 'done',
      before: { image: 'before.webp' },
      now: { image: 'now.webp' },
    },
    { id: 'C2', title: '手机上也放得下', result: 'done', now: { image: 'phone.webp' } },
  ],
};

const URLS: Record<string, string> = { 'before.webp': before, 'now.webp': now, 'phone.webp': phone };
const along = (id: string, name: string) => ({
  ...{ path: name, fileId: `cfl_${id}_${name}`, name },
  ...{ mime: 'image/webp', size: 24 * 1024 },
});

/** Has the page in `frame` say this to the viewer. */
export const saying = (frame: HTMLIFrameElement, said: PageSays) => frame.contentWindow!.postMessage({ say: said }, '*');
const SAYS = `<script>addEventListener('message', ({ data }) => data.say && parent.postMessage({ vibenchMark: data.say }, '*'))</script>`;

type Submitted = [number, number, Submission<keyof typeof TASKS>];
const of = { worker: 'settings-design', task: 'T14' as const };
const PAGE_FILE: Submitted = [
  8,
  1,
  {
    ...of,
    title: '提醒设置的原型（可以点）',
    name: 'settings.html',
    mime: 'text/html',
    text: settings + SAYS,
    forUser: '开关的排法，和关掉逾期提醒时的说明。',
  },
];
const OTHERS: Submitted[] = [
  [
    9,
    1,
    {
      ...of,
      title: '提醒设置：读者和馆员能改什么',
      name: 'settings.md',
      text: TEXT_MD,
      forUser: '逾期的提醒不让关，这样行不行。',
      files: [along('a9', 'now.webp')],
    },
  ],
  [
    10,
    1,
    {
      ...of,
      title: '提醒设置在手机上的样子',
      name: 'phone.webp',
      mime: 'image/webp',
      text: '',
      forUser: '分组和说明的字看不看得清。',
    },
  ],
  [
    12,
    1,
    {
      ...of,
      title: '每种提醒写明什么时候发',
      name: 'reminders.acceptance.json',
      text: '',
      page: ITEMS_PAGE,
      files: Object.keys(URLS).map((name) => along('a12', name)),
    },
  ],
];

/** Of a prototype whose outer page reaches into the frame it made, which the sandbox refuses (#205). */
const BROKEN = `<script>
document.addEventListener('DOMContentLoaded', () => {
  const inner = document.createElement('iframe');
  inner.hidden = true;
  inner.srcdoc = '<p>图标</p>';
  inner.onload = () => { inner.contentWindow.ICONS = {}; };
  document.body.append(inner);
  document.querySelector('button.save').addEventListener('click', () => saveSettings());
});
</script>`;

/** The page of `marksWorld`, with scripts that fail: as it is read, and when 「保存」 is pressed. */
export function brokenPageWorld(): World {
  const world = marksWorld();
  const texts = Object.entries(world.coordinatorTexts!).map(([id, text]) => [id, text.replace(SAYS, BROKEN + SAYS)]);
  return { ...world, coordinatorTexts: Object.fromEntries(texts) };
}

export function marksWorld(parts: Partial<World> = {}): World {
  return filesWorld([PAGE_FILE, ...OTHERS], parts);
}

export const PLAN = 'A13-1';
export const SPEC = 'plan/index.md';
/** The other web pages of `eightWorld`. */
export const MORE_PAGES = ['A14-1', 'A15-1', 'A16-1'];

const SPEC_TEXT = `# 提醒设置的做法

逾期的提醒不让关，页面上写明原因。

![改好以后的样子](now.webp)

${Array.from({ length: 24 }, (_, at) => `## 第 ${at + 1} 步\n\n先改读者看到的开关，再改馆员看到的时间，每一步都能单独合入。`).join('\n\n')}
`;

const PLAN_PAGE: CoordinatorAcceptancePage = {
  kind: 'plan',
  format: 1,
  plan: SPEC,
  summary: '读者能自己关掉不想收的提醒，馆员能改每种提醒什么时候发。',
  items: [
    { id: 'C1', title: '每种提醒写明什么时候发', result: 'planned', after: { image: 'now.webp' } },
    { id: 'C2', title: '手机上也放得下', result: 'planned', after: { image: 'phone.webp' } },
    { id: 'C3', title: '短信提醒先不做', result: 'left_out', note: '要另外接一家服务，等这一期用起来再说。' },
  ],
};

/**
 * Eight files asked for together, to go from one to another (kb/plans/2026-12-30-artifact-switch/index.md): those of
 * `marksWorld`, a plan page with its spec, whose items are called as the acceptance page's are, and three more web pages.
 */
export function eightWorld(): World {
  const pages = MORE_PAGES.map((_, at): Submitted => [
    14 + at,
    1,
    {
      ...of,
      title: `提醒设置的另一种排法 ${at + 1}`,
      name: `settings-${at + 1}.html`,
      mime: 'text/html',
      text: settings.replace('<h1>提醒设置</h1>', `<h1>提醒设置，排法 ${at + 1}</h1>`) + SAYS,
      forUser: '开关的排法。',
    },
  ]);
  const plan: Submitted = [
    13,
    1,
    {
      ...of,
      title: '提醒设置的方案',
      name: 'settings.plan.json',
      text: '',
      page: PLAN_PAGE,
      files: [
        ...['now.webp', 'phone.webp'].map((name) => along('a13', name)),
        { path: SPEC, fileId: 'cfl_a13_spec', name: 'index.md', mime: 'text/markdown', size: 4 * 1024 },
        { ...along('a13', 'plan/now.webp'), name: 'now.webp' },
      ],
    },
  ];
  const world = filesWorld([PAGE_FILE, ...OTHERS, plan, ...pages]);
  return { ...world, coordinatorTexts: { ...world.coordinatorTexts, cfl_a13_spec: SPEC_TEXT } };
}

function filesWorld(files: Submitted[], parts: Partial<World> = {}): World {
  const where = { project: 'vibench', device: 'Atlas', cwd: '~/code/library' };
  const record = freshCoordinator(MARKS_ID, 'p-vibench', 'dev_local', where, new Date());
  const thread = submitting(TASKS);
  const { says, submits, asks, replies, entries, artifacts, texts, pages } = thread;
  says(60, '读者嫌提醒太多。先出个能点的原型，读者能关哪些、馆员能改什么都要看得出来。');
  replies(59, '交给 settings-design 了，原型好了请你看。');
  submits(12, '原型做好了，标签和开关都能点。', files);
  const ids = files.map(([n, version]) => `A${n}-${version}`);
  asks(11, ids);
  replies(11, '提醒设置的原型（A8-1）请你看。');
  const demo: DemoCoordinator = {
    ...record,
    script: 'none',
    pages,
    demo: {
      ...record.demo,
      now: new Date(),
      work: {
        ...record.demo.work,
        title: '图书馆的借阅提醒',
        workers: [worker('settings-design', idle(ago(12)))],
        tasks: [
          task(14, TASKS.T14, { createdAt: ago(59), updatedAt: ago(12), statusSince: ago(59), status: 'doing' }),
        ],
        artifacts,
        entries,
        blocks: Array.from({ length: thread.batch() }, (_, at) => ({ n: at + 1, state: 'done' as const })),
      },
    },
  };
  const picture = artifacts.find(({ n }) => n === 10);
  return coordinatorWorld({
    coordinators: [demo],
    coordinatorTexts: texts,
    fileUrls: {
      ...Object.fromEntries(
        artifacts.flatMap(({ files }) => files.map(({ fileId, name }) => [fileId, URLS[name]!] as const)),
      ),
      ...(picture && { [picture.fileId]: phone }),
    },
    ...parts,
  });
}
