import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { demoAnswer, demoRetry, replyAdvance } from '@/storybook/coordinator/work-demo.ts';
import { ARTIFACTS_ID, artifactsWorld } from '@/storybook/scenes/coordinator-artifacts.ts';
import { flag, idle, itemsOf, task, worker, working } from '@/storybook/coordinator/build.ts';
import { paths, v1 } from '@/app/paths.ts';
import { dateName } from '@/lib/coordinator-name.ts';
import { coordinatorOf, playCoordinator } from '@/storybook/fake-server/coordinators.ts';
import { storyRouter } from '@/storybook/route.ts';
import imageUrl from '@/storybook/data/login-ok.png';
import { server, stream, sync } from '@/storybook/runtime.ts';
import { phoneParts } from '@/storybook/phone-parts.ts';
import { mobileWorld, repeatedWorld } from '@/storybook/scenes/coordinator-mobile.ts';
import { coordinatorWorld, longCoordinator, LONG_ID, upgradedWorld } from '@/storybook/scenes/coordinators.ts';
import { openWaits } from '@/storybook/sidebar-parts.ts';
import { CoordinatorPage } from './CoordinatorPage.tsx';

const meta = {
  title: 'Coordinator/手机',
  id: 'coordinator-mobile',
  component: CoordinatorPage,
  parameters: { url: paths.coordinators(), world: mobileWorld() },
} satisfies Meta<typeof CoordinatorPage>;
export default meta;
type Story = StoryObj<typeof meta>;

function size(width: number, theme = 'light', height = 812) {
  return {
    globals: { viewport: { value: 'screen', isRotated: false }, theme },
    parameters: {
      viewport: {
        options: { screen: { name: '手机', styles: { width: width + 'px', height: height + 'px' }, type: 'mobile' } },
      },
    },
  };
}

const button = (name: string | RegExp) => within(document.body).findByRole('button', { name });
/** Nothing of another Coordinator is offered while something here waits. */
const noNext = () =>
  expect(
    within(document.querySelector<HTMLElement>('.mob-actions')!).queryByRole('button', { name: /下一件|回到列表/ }),
  ).toBeNull();
const back = () => storyRouter.current!.navigate(-1);
const column = () => within(document.querySelector<HTMLElement>('.crd .right')!);
const fits = () => {
  for (const element of document.querySelectorAll('.crd, .crd .scroll, .crd .center, .crd .dock'))
    expect(element.scrollWidth).toBeLessThanOrEqual(element.clientWidth + 1);
};

export const Dashboard: Story = { tags: ['!test'], name: '01 · 从列表开始，自己走一遍', ...size(375) };

export const Work: Story = { tags: ['!test'], name: '02 · 看进展', globals: size(375).globals, parameters: { ...size(375).parameters, url: paths.coordinator('search') } };

export const Inbox: Story = {
  name: '01 · 从待处理打开首组，取消首题再收起',
  ...size(375),
  beforeEach: openWaits,
  play: async () => {
    const first = await phoneParts().wait('中文分词');
    phoneParts().fits();
    expect(coordinatorOf(server, 'direct').readSeq).toBeUndefined();
    await userEvent.click(first);
    await within(document.body).findByRole('region', { name: 'Question Q2' });
    playCoordinator(server, 'search', (demo) => ({
      ...demo,
      work: {
        ...demo.work,
        questions: demo.work.questions.map((q) =>
          q.n === 2 ? { ...q, status: 'cancelled', cancelReason: '方案已定' } : q,
        ),
      },
    }));
    await within(await within(document.body).findByRole('dialog', { name: '答题' })).findByText(/方案已定/);
    await back();
    await button('查看全局');
    await waitFor(() => expect(document.querySelector('.apn')).toBeNull());
    await button(/search-api 问了 1 个问题.*回答/);
    noNext();
  },
};

export const SameNumber: Story = {
  name: '同名、同题号、不同项目，Router 优先，仍可选题',
  beforeEach: openWaits,
  parameters: { world: repeatedWorld() },
  play: async () => {
    await userEvent.click(await phoneParts().wait('Coordinator 停下了'));
    await userEvent.click(await button(/其他待办/));
    const sheet = await within(document.body).findByRole('dialog', { name: '其他待办' });
    await userEvent.click(within(sheet).getByRole('button', { name: /search-api 问了 1 个问题/ }));
    await within(document.body).findByRole('region', { name: 'Question Q3' });
    expect(storyRouter.current!.state.location.pathname).toBe(paths.coordinator('release'));
  },
};

const narrow = size(320, 'dark');
function longWorld() {
  const record = longCoordinator();
  record.demo.work.status.next = '这是一段很长的说明' + 'LongEnglishWord'.repeat(20);
  record.demo.work.title = '全文检索' + 'LongEnglishWord'.repeat(10);
  record.readSeq = 7;
  record.settledReply = { seq: 10, at: record.createdAt, preview: '第 5 个回答' };
  return coordinatorWorld({ coordinators: [record] });
}
export const OldReply: Story = {
  name: '旧回复要补页，打开全局再返回，锚点保留',
  globals: narrow.globals,
  parameters: {
    ...narrow.parameters,
    url: paths.coordinator(LONG_ID, { target: { kind: 'reply', n: 10 } }),
    world: longWorld(),
  },
  play: async () => {
    const canvas = within(document.body);
    await userEvent.click(await button('查看全局'));
    await canvas.findByRole('button', { name: '关闭全局' });
    const thread = within(document.querySelector<HTMLElement>('.th-scroll')!);
    await thread.findByText('第 5 个回答');
    const offset = () =>
      thread.getByText('第 5 个回答').getBoundingClientRect().top -
      document.querySelector('.th-scroll')!.getBoundingClientRect().top;
    await waitFor(() => expect(offset()).toBeLessThan(document.querySelector('.th-scroll')!.clientHeight));
    const top = offset();
    fits();
    await back();
    await waitFor(() => expect(sync.coordinators.detail(LONG_ID)!.detail.readSeq).toBeGreaterThanOrEqual(10));
    expect(offset()).toBeCloseTo(top, 0);
  },
};

const wide = size(430);
export const WorkerSwitch: Story = {
  name: '两个 Worker 同号，前一个的晚回执不串，断线重连',
  globals: wide.globals,
  parameters: { ...wide.parameters, url: paths.coordinator('search') },
  play: async () => {
    await button('查看全局');
    server.world.answers.listCoordinatorWorkerItems = { holdResponse: true };
    await userEvent.click(await button(/另有 .* 个|全部 Worker/));
    const workers = () => within(document.querySelector<HTMLElement>('.crd .right')!);
    await userEvent.click(await workers().findByRole('button', { name: /search-api/ }));
    await waitFor(() => expect(server.responseHeld('listCoordinatorWorkerItems')).toBe(true));
    delete server.world.answers.listCoordinatorWorkerItems;
    await back();
    await userEvent.click(await workers().findByRole('button', { name: /fts5-check/ }));
    server.releaseResponse('listCoordinatorWorkerItems');
    await workers().findByText('第二个会话的回复');
    expect(workers().queryByText('第一个会话的回复')).toBeNull();
    server.world.stream = 'connecting';
    stream.reconnect();
    await waitFor(() => expect(stream.state).toBe('connecting'));
    server.world.stream = 'open';
    stream.reconnect();
    await waitFor(() => expect(server.subscribed('as_fts5-check')).toBe(true));
    expect(server.subscribed('as_search-api')).toBe(false);
    fits();
  },
};

export const LastFlag: Story = {
  name: '09、15 · 最后一件没解除，没有下一件，回列表 F2 仍在',
  beforeEach: openWaits,
  parameters: { url: paths.coordinators(), world: flagOnly() },
  play: async () => {
    await userEvent.click(await phoneParts().wait('性能验证被阻塞'));
    await within(document.body).findByText(/尚未解除/);
    await userEvent.click(await button(/fts5-check.*看现场/));
    await within(document.body).findByLabelText('fts5-check 的 session');
    await back();
    await userEvent.click(await button('收起 F2 详情'));
    noNext();
    await userEvent.click(await button('返回'));
    await phoneParts().wait('性能验证被阻塞');
    expect(server.coordinatorWrites).toEqual([]);
  },
};

function overflow() {
  const world = flagOnly();
  world.coordinators[0]!.demo.work.flags = Array.from({length: 23}, (_,i) => flag(i+1,'等你处理第'+(i+1)+'件',{blocking:true}));
  return world;
}

export const BeyondLimit: Story = {
  name: '超过 20 件全列出来，点最后一件继续',
  beforeEach: openWaits,
  parameters: {world: overflow()},
  play: async () => {
    const last = await phoneParts().wait('等你处理第23件');
    expect(phoneParts().asks()).toHaveLength(23);
    expect(server.threadReads).toHaveLength(0);
    await userEvent.click(last);
    await within(document.body).findByText(/尚未解除/);
    expect(storyRouter.current!.state.location.search).toBe('?flag=23');
    await button(/其他待办 · 22 件/);
    noNext();
    fits();
  },
};

export const Gone: Story = {
  name: '失效链接可清除，结束后只能看，重开后可发话',
  parameters: { world: upgradedWorld(), url: paths.coordinator('c-search',{target:{kind:'reply',n:9999}}) },
  play: async () => {
    const body=within(document.body);
    await body.findByText(/找不到这条回复/);
    expect(body.queryByRole('textbox',{name:'对 Coordinator 说，或用 @名字 对某个 Worker 说'})).toBeNull();
    await userEvent.click(await button('回到当前进展'));
    await userEvent.click(await button('Reopen'));
    await body.findByRole('textbox',{name:'对 Coordinator 说，或用 @名字 对某个 Worker 说'});
    fits();
  },
};

export const Create: Story = {
  name: '320px 从列表新开一个，标题菜单返回',
  globals:narrow.globals,
  parameters:narrow.parameters,
  play: async () => {
    const body=within(document.body);
    await userEvent.click(await button('新开一个 Coordinator'));
    const dialog = within(await body.findByRole('dialog',{name:'新开一个 Coordinator'}));
    const choose = await dialog.findByRole('button',{name:'选项目'});
    await waitFor(()=>expect(choose).toBeEnabled());
    await userEvent.click(choose);
    const picker = within(await body.findByRole('menu'));
    for (const name of document.querySelectorAll('[role="menuitem"] > span')) {
      expect(name.scrollWidth, name.textContent ?? '').toBeLessThanOrEqual(name.clientWidth);
    }
    await userEvent.click(await picker.findByRole('menuitem',{name:/notes-site/}));
    await userEvent.type(await dialog.findByRole('textbox',{name:'写一句话开工'}),'给页脚加上日期');
    await userEvent.click(dialog.getByRole('button',{name:'开工'}));
    await button('查看全局');
    fits();
    await userEvent.click(await button(new RegExp('^' + dateName() + '\\b')));
    await body.findByRole('dialog',{name:'Coordinator 的菜单'});
    fits();
    await back();
    await waitFor(()=>expect(body.queryByRole('dialog')).toBeNull());
  },
};

export const Navigation: Story = {
  name: '390px 从旧版的菜单进来，待处理逐一处理，最后只剩 F2',
  globals: size(390).globals,
  parameters: {...size(390).parameters, url: v1.home()},
  play: async () => {
    const body = within(document.body);
    // The lazy placeholder also has a navigation sheet. Its links are detached when
    // HomePage takes over, so start from the page's own header.
    await body.findByRole('region', { name: '轮到你' });
    await userEvent.click(await button('导航与账号'));
    const sheet = within(await body.findByRole('dialog', { name: '导航与账号' }));
    const link = await sheet.findByRole('link', { name: /Coordinator.*新版/ });
    await waitFor(() => expect(link).toBeVisible());
    await userEvent.click(link);
    const phone = phoneParts();
    await userEvent.click(await phone.tab('待处理'));
    await userEvent.click(await phone.wait('中文分词'));
    await body.findByRole('region', {name: 'Question Q2'});
    // The shell reacts to results from elsewhere. The tray's submission and retry are separate flows.
    playCoordinator(server, 'search', demo => demoAnswer(demo, 2, [{n:2, text:'trigram'}, {n:3, text:'用 LIKE'}]));
    await waitFor(() => expect(body.queryByRole('dialog', {name:'答题'})).toBeNull());
    await userEvent.click(await button(/F2.*性能验证被阻塞.*查看/));
    await body.findByText(/尚未解除/);
    noNext();
    await userEvent.click(await button('返回'));
    await userEvent.click(await phone.wait('Coordinator 停下了'));
    await button('查看全局');
    noNext();
    playCoordinator(server, 'release', (demo) => replyAdvance(demoRetry(demo)));
    // Past the end of the list, from its top again.
    await userEvent.click(await button(/^前往下一件：.*性能验证/));
    await body.findByText(/尚未解除/);
    noNext();
    await userEvent.click(await button('返回'));
    await phone.wait('性能验证被阻塞');
    expect(phone.asks()).toEqual(['性能验证被阻塞']);
    expect(server.coordinatorWrites).toEqual([]);
  },
};

/** The line to the next item, from 发布流程整理 once it recovers: closed, taken back, closed again. */
export const CloseNext: Story = {
  name: '关掉指向下一件的一行：撤销后再关，本页不再提示',
  ...size(375),
  beforeEach: openWaits,
  play: async () => {
    const body = within(document.body);
    await userEvent.click(await phoneParts().wait('Coordinator 停下了'));
    await button('查看全局');
    playCoordinator(server, 'release', (demo) => replyAdvance(demoRetry(demo)));
    await button(/^前往下一件：/);
    await userEvent.click(await button('关闭这条提示'));
    await body.findByText('已关闭，1 小时内本页不再提示下一件');
    expect(body.queryByRole('button', { name: /^前往下一件：/ })).toBeNull();
    await userEvent.click(await button('撤销'));
    await button(/^前往下一件：/);
    expect(body.queryByText(/已关闭/)).toBeNull();
    await userEvent.click(await button('关闭这条提示'));
    await body.findByText('已关闭，1 小时内本页不再提示下一件');
    fits();
  },
};

export const AccessLost: Story = {
  name: '工作中失去权限，停止展示缓存，重读恢复',
  parameters:{url:paths.coordinator('search',{target:{kind:'task',n:3}})},
  play: async () => {
    await button('关闭全局');
    await waitFor(()=>expect(document.querySelector('.left .fresh')).toHaveTextContent('搜索接口和排序'));
    await back();
    await button('查看全局');
    server.world.answers.getCoordinator={fail:{status:403, code:'forbidden',message:'无法访问这个 Coordinator'}};
    document.dispatchEvent(new Event('visibilitychange'));
    await within(document.body).findByText('无法访问这个 Coordinator');
    expect(document.querySelector('.th-scroll')).toBeNull();
    delete server.world.answers.getCoordinator;
    await userEvent.click(await button('再读一次'));
    await button('查看全局');
  },
};

export const Layers: Story = {
  name: '全局打开文件，返回先关查看器再关全局',
  parameters:{url:paths.coordinator(ARTIFACTS_ID),world:artifactsWorld()},
  play: async () => {
    await userEvent.click(await button('查看全局'));
    await button('关闭全局');
    await userEvent.click(document.querySelector<HTMLElement>('[data-artifact="A8"]')!);
    await within(document.body).findByRole('dialog');
    await back();
    await waitFor(()=>expect(within(document.body).queryByRole('dialog')).toBeNull());
    await button('关闭全局');
    await back();
    // navigate(-1) returns before the popstate that closes the layer: wait for it. 查看全局 is there
    // all along (the Thread is only inert under the layer), so finding it waits for nothing.
    await waitFor(() => expect(document.querySelector('.crd')).not.toHaveAttribute('data-surface'));
    await button('查看全局');
  },
};

function flagOnly() {
  const data = mobileWorld();
  const record = data.coordinators![0]!;
  record.demo.work.questions = [];
  return { ...data, coordinators: [record] };
}

export const WorkerTaskTitles: Story = {
  name: 'Worker 列表里的长 Task 标题和短标题等高，连续英文也不撑宽列表',
  parameters: {
    url: paths.coordinator('search'),
    world: (() => {
      const world = flagOnly();
      const work = world.coordinators[0]!.demo.work;
      const since = world.coordinators[0]!.createdAt;
      work.workers = ['search-index', 'cli', 'search-api'].map((name) =>
        worker(name, working(since), { role: 'execute', activity: { text: 'Read docs/search-api.md', since } }),
      );
      work.tasks = [
        task(1, '建立索引', { status: 'doing', workers: ['search-index'] }),
        task(2, 'SearchResultHighlightAndPaginationIntegrationTest'.repeat(2), { status: 'doing', workers: ['cli'] }),
        task(3, '实现 Issue 全文搜索接口和结果排序（标题匹配优先，支持分页和高亮）', {
          status: 'doing',
          workers: ['search-api'],
          note: '接口已写好，正在补测试',
        }),
      ];
      return world;
    })(),
  },
  play: async () => {
    await within(document.body).findByRole('main', { name: 'Thread' });
    if (document.querySelector('.crd.mobile')) await userEvent.click(await button(/另有 .* 个|全部 Worker/));
    const workers = await column().findByRole('region', { name: '工作中' });
    const rows = [...workers.querySelectorAll<HTMLElement>('.kid')];
    expect(rows.map((row) => row.clientHeight)).toEqual(Array(3).fill(rows[0]!.clientHeight));
    expect(rows.every((row) => row.scrollWidth <= row.clientWidth)).toBe(true);
  },
};

/** No Worker stalled, so the Flag card's button follows the Flag's words. */
function namedWorld() {
  const world = flagOnly();
  const record = world.coordinators[0]!;
  const work = record.demo.work;
  work.workers = work.workers.map((each) => ({ ...each, stalled: null }));
  work.flags = [
    flag(2, '原型的结论还没有人看', {
      blocking: true,
      impact: '**prototype** 留下的结论决定 T3 怎么做。',
      state: '1. 打开原型。\n2. 输入验证码 ' + '1234567890'.repeat(8),
      createdAt: record.createdAt,
    }),
  ];
  const items = itemsOf('as_prototype');
  record.demo.sessions['as_prototype'] = [
    items.input(record.createdAt, 'prototype 的任务'),
    items.text(record.createdAt, '原型的结论：trigram 够用'),
    items.end(record.createdAt),
  ];
  return world;
}

function longFlagWorld() {
  const world = namedWorld();
  const item = world.coordinators[0]!.demo.work.flags[0]!;
  item.title = '请确认原型的检索结果并记录反馈，完成后再继续处理下一步';
  item.state = ('打开以下目录，逐项核对检索结果。\n/' + 'prototype/'.repeat(12) + '\n\n').repeat(5);
  return world;
}

/** 「收起」 stands beside the title only: the words below use the card's whole width, also while they scroll under it. */
function flagFills(collapse: HTMLElement) {
  const card = document.querySelector<HTMLElement>('.mob-flag')!;
  const title = card.querySelector('strong')!;
  const outer = card.getBoundingClientRect();
  for (const words of card.querySelectorAll('p')) {
    const inner = words.getBoundingClientRect();
    expect(outer.right - inner.right).toBeCloseTo(inner.left - outer.left, 0);
  }
  const line = parseFloat(getComputedStyle(title).lineHeight);
  expect(title.getBoundingClientRect().height).toBeGreaterThan(line * 1.5);
  expect(title.getBoundingClientRect().right).toBeLessThanOrEqual(collapse.getBoundingClientRect().left);
  const scroller = card.closest('.mob-actions')!;
  scroller.scrollTop = scroller.scrollHeight;
  expect(scroller.scrollTop).toBeGreaterThan(0);
  for (const element of [title, collapse]) {
    const { left, top, width, height } = element.getBoundingClientRect();
    expect(element.contains(document.elementFromPoint(left + width / 2, top + height / 2))).toBe(true);
  }
}

export const CollapseFlag: Story = {
  name: '收起长 Flag 后草稿和待办仍在，能从摘要重新打开',
  parameters: { url: paths.coordinator('search'), world: longFlagWorld() },
  play: async () => {
    const body = within(document.body);
    const draft = await body.findByLabelText('对 Coordinator 说，或用 @名字 对某个 Worker 说');
    const chip = () =>
      within(document.querySelector<HTMLElement>('.mob-strip')!).findByRole('button', { name: /^F2 · 请确认/ });
    await userEvent.type(draft, '稍后继续');
    await userEvent.click(await chip());
    await body.findByText(/尚未解除/);
    expect(storyRouter.current!.state.location.search).toBe('?flag=2');
    inView(draft);
    flagFills(await button('收起 F2 详情'));
    await userEvent.click(await button('收起 F2 详情'));
    await waitFor(() => expect(document.querySelector('.mob-flag')).toBeNull());
    expect(storyRouter.current!.state.location.search).toBe('');
    expect(draft).toBeInTheDocument();
    expect(draft).toHaveValue('稍后继续');
    await chip();
    await userEvent.click(await button(/请确认.*查看/));
    await body.findByText(/尚未解除/);
    expect(server.coordinatorWrites).toEqual([]);
  },
};

export const FlagWorker: Story = {
  name: 'A7 · Flag 卡片直达点名的 Worker，已归档的也直接打开',
  parameters: { url: paths.coordinator('search', { target: { kind: 'flag', n: 2 } }), world: namedWorld() },
  play: async () => {
    const body = within(document.body);
    const card = () => within(document.querySelector<HTMLElement>('.mob-flag')!);
    await button('查看 prototype（已归档）');
    // As in its details: the steps are a list, the bold is bold, and a long number breaks.
    const steps = card().getAllByRole('listitem');
    expect(steps.map((step) => step.textContent)).toEqual(['打开原型。', '输入验证码 ' + '1234567890'.repeat(8)]);
    expect(card().getByText('prototype', { selector: 'strong' })).toBeVisible();
    for (const step of steps) expect(step.scrollWidth).toBeLessThanOrEqual(step.clientWidth);
    fits();
    await userEvent.click(await button('查看 prototype（已归档）'));
    const direct = (await body.findByText('原型的结论：trigram 够用')).closest('.session-scroll')!.textContent;
    await back();
    await userEvent.click(await button(/另有 .* 个|全部 Worker/));
    const archived = await column().findByRole('button', { name: /^已归档 ·/ });
    expect(archived).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(archived);
    await userEvent.click(await column().findByRole('button', { name: /prototype/ }));
    expect((await body.findByText('原型的结论：trigram 够用')).closest('.session-scroll')!.textContent).toBe(direct);
    await back();
    await back();
    await waitFor(() => expect(document.querySelector('.crd')).not.toHaveAttribute('data-surface'));
    await button('查看 prototype（已归档）');
    await userEvent.click(await button('收起 F2 详情'));
    await waitFor(() => expect(document.querySelector('.mob-flag')).toBeNull());
  },
};

export const FlagWords: Story = {
  name: 'A7 · Router 改了 Flag 的文字，按钮跟着变；没有 Worker 时保留详情、收起、搁置和已处理',
  parameters: FlagWorker.parameters,
  play: async () => {
    const body = within(document.body);
    const card = () => within(document.querySelector<HTMLElement>('.mob-flag')!);
    await button('查看 prototype（已归档）');
    // Two names go to the list, none with one Worker goes to that one.
    playCoordinator(server, 'search', (demo) => ({
      ...demo,
      work: { ...demo.work, flags: demo.work.flags.map((f) => ({ ...f, state: '`search-api` 在等 fts5-check' })) },
    }));
    await userEvent.click(await card().findByRole('button', { name: '全部 Worker' }));
    await body.findByRole('region', { name: '已归档' });
    await back();
    playCoordinator(server, 'search', (demo) => ({
      ...demo,
      work: {
        ...demo.work,
        flags: demo.work.flags.map((f) => ({ ...f, impact: '', state: null })),
        workers: [worker('search-api', idle(demo.now.toISOString()))],
      },
    }));
    await card().findByRole('button', { name: '查看 search-api' });
    playCoordinator(server, 'search', (demo) => ({ ...demo, work: { ...demo.work, workers: [] } }));
    // No Worker to go to: the Flag actions remain.
    await waitFor(() =>
      expect(
        card()
          .getAllByRole('button')
          .map((b) => b.getAttribute('aria-label') ?? b.textContent),
      ).toEqual(['查看 F2', '收起 F2 详情', '搁置', '已处理']),
    );
    await userEvent.click(card().getByRole('button', { name: '收起 F2 详情' }));
    await waitFor(() => expect(document.querySelector('.mob-flag')).toBeNull());
  },
};

export const ArchivedOnly: Story = {
  name: 'A7 · 只有已归档一组时默认展开，能折起',
  parameters: {
    url: paths.coordinator('search'),
    world: (() => {
      const world = flagOnly();
      const work = world.coordinators[0]!.demo.work;
      work.workers = work.workers.map((each) => ({ ...each, status: 'archived' as const, stalled: null }));
      return world;
    })(),
  },
  play: async () => {
    await userEvent.click(await button('全部 Worker'));
    const archived = await column().findByRole('button', { name: /^已归档 ·/ });
    expect(archived).toHaveAttribute('aria-expanded', 'true');
    await userEvent.click(archived);
    expect(archived).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(archived);
    expect(archived).toHaveAttribute('aria-expanded', 'true');
  },
};

export const CloseToWork: Story = {
  name: 'A6 · 从列表进现场，X 回工作屏；面包屑、后退和 Escape 一次一层',
  play: async () => {
    const body = within(document.body);
    const surface = () => document.querySelector('.crd')!.getAttribute('data-surface');
    await body.findByRole('tablist', { name: '列表' });
    await storyRouter.current!.navigate(paths.coordinator('search'));
    await userEvent.click(await button(/另有 .* 个|全部 Worker/));
    await userEvent.click(await column().findByRole('button', { name: /search-api/ }));
    await body.findByLabelText('search-api 的 session');
    await userEvent.click(await button('关闭Worker'));
    await waitFor(() => expect(surface()).toBeNull());
    expect(body.queryByRole('region', { name: '工作中' })).toBeNull();
    await back();
    await waitFor(() => expect(storyRouter.current!.state.location.pathname).toBe(paths.coordinators()));
    await storyRouter.current!.navigate(paths.coordinator('search'));
    await userEvent.click(await button(/另有 .* 个|全部 Worker/));
    await userEvent.click(await column().findByRole('button', { name: /search-api/ }));
    await userEvent.click(await within(await body.findByRole('navigation', { name: 'Workers 的位置' })).findByRole('button', { name: 'Workers' }));
    await waitFor(() => expect(surface()).toBe('workers'));
    await userEvent.click(await column().findByRole('button', { name: /search-api/ }));
    await body.findByLabelText('search-api 的 session');
    await back();
    await waitFor(() => expect(surface()).toBe('workers'));
    await userEvent.click(await column().findByRole('button', { name: /search-api/ }));
    await body.findByLabelText('search-api 的 session');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(surface()).toBe('workers'));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(surface()).toBeNull());
    expect(storyRouter.current!.state.location.pathname).toBe(paths.coordinator('search'));
    // A deep link seeds a work entry under the panel: X lands there, one more back leaves the work screen.
    await storyRouter.current!.navigate(paths.coordinators());
    await body.findByRole('tablist', { name: '列表' });
    await storyRouter.current!.navigate(paths.coordinator('search') + '?worker=search-api');
    await body.findByLabelText('search-api 的 session');
    await waitFor(() => expect(surface()).toBe('worker'));
    await userEvent.click(await button('关闭Worker'));
    await waitFor(() => expect(surface()).toBeNull());
    expect(storyRouter.current!.state.location.pathname).toBe(paths.coordinator('search'));
    await back();
    await waitFor(() => expect(storyRouter.current!.state.location.pathname).toBe(paths.coordinators()));
  },
};

const box = (element: Element) => element.getBoundingClientRect();
const image = async (...names: string[]) => {
  const bytes = await fetch(imageUrl).then((response) => response.blob());
  return names.map((name) => new File([bytes], name, { type: 'image/png' }));
};
/** ＋, the input and send: the same height on one line, their bottoms level on more. */
function level(plus: Element, field: Element, send: Element) {
  const bottoms = [plus, field, send].map((element) => box(element).bottom);
  expect(Math.max(...bottoms) - Math.min(...bottoms)).toBeLessThanOrEqual(1);
  expect(box(plus).height).toBeCloseTo(box(send).height, 0);
}
/** Seen without scrolling: inside its dock as it stands, and on the screen. */
function inView(...elements: Element[]) {
  for (const element of elements) {
    const dock = box(element.closest('.dock')!);
    const where = element.getAttribute('aria-label') ?? element.tagName;
    expect(box(element).top, where).toBeGreaterThanOrEqual(dock.top - 1);
    expect(box(element).bottom, where).toBeLessThanOrEqual(Math.min(dock.bottom, window.innerHeight) + 1);
  }
}
/** The input line of a column: ＋, the input, send, the hidden file field and the files above the line. */
async function inputLine(selector: string, label: string, sendName: string) {
  const field = await within(document.body).findByRole('textbox', { name: label });
  const scope = within(field.closest<HTMLElement>(selector)!);
  return {
    scope,
    field,
    plus: scope.getByRole('button', { name: '加附件' }),
    send: scope.getByRole('button', { name: sendName }),
    picker: scope.getByLabelText('选择附件'),
    files: () => field.closest('.composer')!.querySelector('.composer-files'),
  };
}

export const InputRow: Story = {
  name: 'A3、A8 · 输入行：圆形＋，加图不挤输入框，缩略图在上面一行横滑，四行字按钮贴底',
  parameters: { url: paths.coordinator('search') },
  play: async () => {
    const line = await inputLine('.crd .center', '对 Coordinator 说，或用 @名字 对某个 Worker 说', '发送消息');
    const { field, plus, send } = line;
    level(plus, field, send);
    expect(box(field).height).toBeCloseTo(box(plus).height, 0);
    const width = box(field).width;
    await userEvent.upload(line.picker, await image('IMG_6059.png'));
    await userEvent.type(field, ' 看这张图');
    expect(field).toHaveValue('![[IMG_6059.png]] 看这张图');
    // Recap beside the empty input gives its room to the words: the input gets wider, never narrower.
    expect(box(field).width).toBeGreaterThan(width);
    expect(box(field).height).toBeCloseTo(box(plus).height, 0);
    expect(document.body).not.toHaveTextContent('个附件，最多 20 个');
    expect(box(line.files()!).bottom).toBeLessThanOrEqual(box(field).top);
    await userEvent.upload(line.picker, await image('a.png', 'b.png', 'c.png', 'd.png', 'e.png'));
    const tiles = line.files()!.querySelector('ul')!;
    await waitFor(() => expect(tiles.children).toHaveLength(6));
    expect(tiles.scrollWidth).toBeGreaterThan(tiles.clientWidth);
    expect(new Set([...tiles.children].map((tile) => Math.round(box(tile).top))).size).toBe(1);
    inView(plus, field, send);
    await userEvent.type(field, '{Enter}二{Enter}三{Enter}四');
    expect(box(field).height).toBeGreaterThan(box(plus).height * 2);
    level(plus, field, send);
    inView(plus, field, send);
  },
};

export const InputTiles: Story = {
  name: 'A8 · 一行式缩略图：上传中、失败重试、未引用插入、看大图、看文字、移除；一次 21 个说明没有添加',
  parameters: { url: paths.coordinator('search') },
  play: async () => {
    const line = await inputLine('.crd .center', '对 Coordinator 说，或用 @名字 对某个 Worker 说', '发送消息');
    const { scope, field } = line;
    server.world.answers.uploadAttachment = { holdResponse: true };
    await userEvent.upload(line.picker, await image('IMG_6059.png'));
    await scope.findByText(/上传中 50%/);
    expect(scope.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '50');
    expect(line.send).toBeDisabled();
    await waitFor(() => expect(server.responseHeld('uploadAttachment')).toBe(true));
    delete server.world.answers.uploadAttachment;
    server.releaseResponse('uploadAttachment');
    await waitFor(() => expect(scope.queryByText(/上传中 50%/)).toBeNull());
    server.world.answers.uploadAttachment = { fail: { status: 500, code: 'internal_error', message: '磁盘满了' } };
    await userEvent.upload(line.picker, await image('fail.png'));
    await scope.findByText('有附件上传失败：磁盘满了。重试或删掉之后才能发');
    expect(scope.getByText('上传失败')).toBeVisible();
    delete server.world.answers.uploadAttachment;
    await userEvent.click(scope.getByRole('button', { name: '重试' }));
    // While the picture is measured a tile says 上传中… without a percentage. Sending opens only once every file is up.
    await waitFor(() => expect(line.send).toBeEnabled());
    await userEvent.clear(field);
    await userEvent.click(scope.getAllByRole('button', { name: '插入到消息' })[0]!);
    expect(field).toHaveValue('![[IMG_6059.png]]');
    expect(scope.getAllByText(/未在消息中引用/)).toHaveLength(1);
    await userEvent.click(scope.getByRole('button', { name: '查看附件 IMG_6059.png' }));
    await within(document.body).findByRole('dialog', { name: 'IMG_6059.png' });
    await back();
    await waitFor(() => expect(within(document.body).queryByRole('dialog', { name: 'IMG_6059.png' })).toBeNull());
    // A text not sent yet opens too: its words as they are, not drawn as Markdown.
    const words = '# 不是标题\n10:42:07 <b>原样</b>\t完';
    await userEvent.upload(line.picker, new File([words], 'paste-1225-104207.txt', { type: 'text/plain' }));
    await userEvent.click(await scope.findByRole('button', { name: '查看附件 paste-1225-104207.txt' }));
    const text = await within(document.body).findByRole('dialog', { name: 'paste-1225-104207.txt' });
    await waitFor(() => expect(text.querySelector('pre')?.textContent).toBe(words));
    await back();
    await waitFor(() => expect(text).not.toBeInTheDocument());
    await userEvent.click(scope.getByRole('button', { name: '删除附件 paste-1225-104207.txt' }));
    await userEvent.click(scope.getByRole('button', { name: '删除附件 fail.png' }));
    await waitFor(() => expect(scope.queryByRole('button', { name: /fail\.png/ })).toBeNull());
    await userEvent.upload(
      line.picker,
      Array.from({ length: 21 }, (_, i) => new File(['x'], 'f' + (i + 1) + '.txt', { type: 'text/plain' })),
    );
    expect(await scope.findByRole('status', { name: '没有添加的文件' })).toHaveTextContent('没有添加 f20.txt：一句话最多 20 个附件');
    inView(line.plus, field, line.send);
  },
};

const short = size(390, 'light', 400);
export const InputShort: Story = {
  name: 'A8 · 视口高 400：加 6 张图、一次 21 个被拒，Worker 和 Router 的输入行仍看得见',
  globals: short.globals,
  parameters: { ...short.parameters, url: paths.coordinator('search') + '?worker=fts5-check' },
  play: async () => {
    const worker = await inputLine('.crd .right', '对 fts5-check 说', '发送给 fts5-check');
    level(worker.plus, worker.field, worker.send);
    await userEvent.upload(worker.picker, await image('1.png', '2.png', '3.png', '4.png', '5.png', '6.png'));
    await waitFor(() => expect(worker.files()!.querySelectorAll('li')).toHaveLength(6));
    inView(worker.plus, worker.field, worker.send);
    await userEvent.upload(
      worker.picker,
      Array.from({ length: 21 }, (_, i) => new File(['x'], 'g' + (i + 1) + '.txt', { type: 'text/plain' })),
    );
    expect(await worker.scope.findByRole('status', { name: '没有添加的文件' })).toHaveTextContent('没有添加 g15.txt');
    inView(worker.plus, worker.field, worker.send);
    await back();
    const router = await inputLine('.crd .center', '对 Coordinator 说，或用 @名字 对某个 Worker 说', '发送消息');
    await userEvent.upload(router.picker, await image('1.png', '2.png', '3.png', '4.png', '5.png', '6.png'));
    await waitFor(() => expect(router.files()!.querySelectorAll('li')).toHaveLength(6));
    inView(router.plus, router.field, router.send);
  },
};

export const ShortNoFiles: Story = {
  name: 'A8 · 视口高 400、没有附件：多行草稿的输入框和原来一样最高 104',
  globals: short.globals,
  parameters: { ...short.parameters, url: paths.coordinator('search') + '?worker=fts5-check' },
  play: async () => {
    const lines = '一{Enter}二{Enter}三{Enter}四{Enter}五{Enter}六';
    const worker = await inputLine('.crd .right', '对 fts5-check 说', '发送给 fts5-check');
    await userEvent.type(worker.field, lines);
    expect(box(worker.field).height).toBeCloseTo(104, 0);
    await back();
    const router = await inputLine('.crd .center', '对 Coordinator 说，或用 @名字 对某个 Worker 说', '发送消息');
    await userEvent.type(router.field, lines);
    expect(box(router.field).height).toBeCloseTo(104, 0);
    inView(router.plus, router.field, router.send);
  },
};

/** T61: the phone's chip, list and session of a Worker whose turn is over, its background task still running. */
function backgroundWorld() {
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const world = mobileWorld();
  const search = world.coordinators!.find((each) => each.id === 'search')!;
  search.demo.work = {
    ...search.demo.work,
    flags: [],
    questions: [],
    workers: search.demo.work.workers
      .filter((held) => held.name === 'fts5-check' || held.name === 'review')
      .map((held) =>
        held.name === 'fts5-check'
          ? {
              ...held,
              interruptible: false,
              activity: null,
              backgroundTasks: 1,
              lastTurnEndedAt: ago(3),
              stalled: { line: 'turn' as const, since: ago(75) },
            }
          : held,
      ),
  };
  return world;
}

/** The phone's chip and list of a Worker whose Codex gets no answer from the model, long enough to be stalled. */
function retryingWorld() {
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const world = mobileWorld();
  const search = world.coordinators!.find((each) => each.id === 'search')!;
  search.demo.work = {
    ...search.demo.work,
    flags: [],
    questions: [],
    workers: search.demo.work.workers
      .filter((held) => held.name === 'fts5-check' || held.name === 'review')
      .map((held) =>
        held.name === 'fts5-check'
          ? {
              ...held,
              agent: 'codex',
              interruptible: true,
              stalled: { line: 'silent' as const, since: ago(15) },
              retrying: { cause: 'unreachable', since: ago(14) },
            }
          : held,
      ),
  };
  return world;
}

const phone = size(390);
/** The state is whole in every chip, whatever the name's length. */
function chipStatesWhole() {
  for (const state of document.querySelectorAll<HTMLElement>('.mob-strip > .mob-chip > .chip-state')) {
    expect(state.scrollWidth).toBeLessThanOrEqual(state.clientWidth);
    expect(state.getBoundingClientRect().right).toBeLessThanOrEqual(state.parentElement!.getBoundingClientRect().right);
  }
}

export const CodexRetrying: Story = {
  name: 'Codex 连不上网络的 Worker：标签写正在重连，列表写原因和多久，都不写停滞',
  globals: phone.globals,
  parameters: { ...phone.parameters, url: paths.coordinator('search'), world: retryingWorld() },
  play: async () => {
    const chip = await button('工作中 fts5-check 正在重连');
    await expect(chip.querySelector('.chip-state')).toHaveClass('amber');
    chipStatesWhole();
    fits();
    await userEvent.click(await button(/另有 .* 个|全部 Worker/));
    const row = await column().findByRole('button', { name: /fts5-check/ });
    await expect(row).toHaveTextContent(/连不上 ChatGPT，正在重连 · \d+ 分钟/);
    await expect(row).not.toHaveTextContent('停滞');
    fits();
  },
};

export const BackgroundWait: Story = {
  name: '只剩后台任务的 Worker：标签、列表和会话头部写等后台任务，不写停滞',
  globals: phone.globals,
  parameters: { ...phone.parameters, url: paths.coordinator('search'), world: backgroundWorld() },
  play: async () => {
    const chip = await button('工作中 fts5-check 等后台任务');
    chipStatesWhole();
    fits();
    await userEvent.click(await button(/另有 .* 个|全部 Worker/));
    const row = await column().findByRole('button', { name: /fts5-check/ });
    await expect(row).toHaveTextContent(/等后台任务 · 1 小时 \d+ 分/);
    await expect(row.querySelector('.amber')).toHaveTextContent(/^1 小时 \d+ 分$/);
    fits();
    await back();
    await userEvent.click(chip);
    await waitFor(() => expect(document.querySelector('.wd-state')).toHaveTextContent(/等后台任务 · 1 小时 \d+ 分/));
    expect(document.body).not.toHaveTextContent('停滞');
    fits();
  },
};
