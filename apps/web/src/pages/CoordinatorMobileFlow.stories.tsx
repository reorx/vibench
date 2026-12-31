import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { question, routerCall, systemEvent, userSays, userTalks, workerReply } from '@/storybook/coordinator/build.ts';
import { demoEnd, replyAdvance } from '@/storybook/coordinator/work-demo.ts';
import imageUrl from '@/storybook/data/login-ok.png';
import { coordinatorOf, playCoordinator } from '@/storybook/fake-server/coordinators.ts';
import { storyRouter } from '@/storybook/route.ts';
import { answerDrafts, panelClock, queryClient, server } from '@/storybook/runtime.ts';
import { ARTIFACTS_ID, artifactsWorld } from '@/storybook/scenes/coordinator-artifacts.ts';
import { ASKING_ID, askingWorld } from '@/storybook/scenes/coordinator-questions.ts';
import { DEPUTY_ID, deputyWorld, judged, overnight } from '@/storybook/scenes/coordinator-deputy.ts';
import { mobileWorld } from '@/storybook/scenes/coordinator-mobile.ts';
import { phoneParts } from '@/storybook/phone-parts.ts';
import { openWaits } from '@/storybook/sidebar-parts.ts';
import { CoordinatorPage } from './CoordinatorPage.tsx';

const meta = {
  title: 'Coordinator/手机处理',
  id: 'coordinator-mobile-flow',
  component: CoordinatorPage,
  parameters: { url: paths.coordinators(), world: mobileWorld() },
} satisfies Meta<typeof CoordinatorPage>;
export default meta;
type Story = StoryObj<typeof meta>;

const body = () => within(document.body);
const button = (name: string | RegExp) => body().findByRole('button', { name });
const click = async (name: string | RegExp) => userEvent.click(await button(name));
const field = (name: string) => body().findByRole('textbox', { name });
const back = () => storyRouter.current!.navigate(-1);
/** Nothing of another Coordinator is offered while something here waits. */
const noNext = () =>
  expect(
    within(document.querySelector<HTMLElement>('.mob-actions')!).queryByRole('button', { name: /下一件|回到列表/ }),
  ).toBeNull();
const closeFlags = () =>
  playCoordinator(server, 'search', (demo) => ({
    ...demo,
    work: { ...demo.work, flags: demo.work.flags.map((flag) => ({ ...flag, status: 'closed' as const })) },
  }));
const tray = () => body().findByRole('dialog', { name: '答题' });
const questions = paths.coordinator('search', { target: { kind: 'question', n: 2 } });
const release = paths.coordinator('release', { target: { kind: 'router' } });
const site = paths.coordinator('search') + '?worker=fts5-check';

export const Journey: Story = {
  name: '01–13、15 · 交两题，跟进 F2 到解除，等原批次恢复，回到列表',
  beforeEach: openWaits,
  play: async () => {
    await userEvent.click(await phoneParts().wait('中文分词'));
    const panel = await tray();
    const thread = document.querySelector('.th-scroll')!;
    expect(panel.clientHeight).toBeLessThan(window.innerHeight);
    expect(thread.closest('[inert]')).toBeNull();
    await click(/trigram.*建议/);
    await body().findByRole('region', { name: 'Question Q3' });
    await click('Q2');
    await click('补充说明');
    await userEvent.type(await field('自己写回答'), '  先试  ');
    await click('Q3');
    await click('写一段话');
    await userEvent.type(await field('自己写回答'), ' 用 LIKE ');
    await click('核对答案');
    await userEvent.type(await field('整组补充'), '  测完再定  ');
    expect(server.coordinatorWrites).toEqual([]);
    // Read the top of the Thread while checking the answers. Submitting should show the receipt.
    thread.scrollTop = 0;
    thread.dispatchEvent(new Event('scroll'));
    await click('提交');
    await waitFor(() => expect(document.querySelector('.th .ub')).not.toBeNull());
    const note = await body().findByText('测完再定', { exact: false, selector: '.ub-line' });
    await waitFor(() =>
      expect(note.getBoundingClientRect().bottom).toBeLessThanOrEqual(thread.getBoundingClientRect().bottom + 1),
    );
    expect(server.coordinatorWrites).toEqual([
      {
        call: 'answer',
        id: 'search',
        group: 2,
        answers: [
          { n: 2, option: 'trigram', text: '  先试  ' },
          { n: 3, text: ' 用 LIKE ' },
        ],
        note: '  测完再定  ',
      },
    ]);
    playCoordinator(server, 'search', (demo) => replyAdvance(demo, () => '已转给开发。'));
    await body().findByText('已转给开发。');
    await click(/F2.*性能验证被阻塞.*查看/);
    await click(/fts5-check.*看现场/);
    await click('展开全屏');
    await click('回到半屏');
    await click('接管');
    await button('交回');
    await userEvent.type(await field('对 fts5-check 说'), ' 先测{Enter}一万条 ');
    expect(server.coordinatorWrites).toHaveLength(1);
    await click('发送给 fts5-check');
    await waitFor(() => expect(body().getByRole('button', { name: '交回' })).toBeEnabled());
    await click('交回');
    await click('写总结再交回');
    await body().findByText('正在给 Coordinator 写总结');
    playCoordinator(server, 'search', (demo) => {
      const sent = demo.work.entries.at(-1)!;
      const summary = {
        ...workerReply(sent.seq + 1, sent.at, 'fts5-check', '耗时 38 ms'),
        links: ['fts5-check', 'E:' + sent.seq],
      };
      return replyAdvance(
        { ...demo, work: { ...demo.work, entries: [...demo.work.entries, summary] } },
        () => '继续查另一台设备。',
      );
    });
    await within(document.querySelector<HTMLElement>('.right')!).findByText('Coordinator 已收到总结');
    await back();
    await within(document.querySelector<HTMLElement>('.center')!).findByText('继续查另一台设备。');
    expect(document.querySelector('.mob-actions')).not.toHaveTextContent('Coordinator 已收到总结');
    noNext();
    closeFlags();
    await click(/^前往下一件：.*发布流程整理/);
    await click('换一条会话再试');
    await body().findByText(/正在重试原来这一批/);
    noNext();
    playCoordinator(server, 'release', (demo) => replyAdvance(demo, () => '发布说明已生成。'));
    await body().findByText(/Coordinator 已恢复/);
    await click(/本轮已看完.*回到列表/);
    await body().findByText('没有等你处理的事');
    const entries = coordinatorOf(server, 'search').demo.work.entries;
    expect(entries.filter((e) => e.kind === 'user.answer')).toHaveLength(1);
    expect(entries.find((e) => e.kind === 'user.message' && e.to === 'fts5-check')).toMatchObject({
      content: { via: 'session', text: ' 先测\n一万条 ' },
      expects: null,
      placement: { inBatch: null },
    });
    expect(server.coordinatorWrites.map((w) => w.call)).toEqual(['answer', 'send', 'hand-back', 'switch-router']);
  },
};

/** search-api's two questions, then one of fts5-check's, then F2; another Coordinator waits behind them. */
function remainingWorld() {
  const world = mobileWorld();
  const { work } = world.coordinators![0]!.demo;
  const asked = { askedEntry: 3, forWorker: 'fts5-check', createdAt: new Date(Date.now() - 600_000).toISOString() };
  work.questions = [...work.questions, question(4, '短词搜索单独建索引吗？', asked)];
  return world;
}

export const Remaining: Story = {
  name: '答完一组，剩下的一组和 Flag 依次直接显示，全部处理完才出现下一件',
  beforeEach: openWaits,
  parameters: { world: remainingWorld() },
  play: async () => {
    const closed = () => waitFor(() => expect(body().queryByRole('dialog', { name: '答题' })).toBeNull());
    await userEvent.click(await phoneParts().wait('中文分词'));
    await click('核对答案');
    await click('提交');
    await closed();
    const left = await button(/fts5-check 问了 1 个问题.*回答/);
    expect(left).toBeVisible();
    noNext();
    // Shown, not opened: the panel waits for the user.
    expect(body().queryByRole('dialog', { name: '答题' })).toBeNull();
    await userEvent.click(left);
    await body().findByRole('region', { name: 'Question Q4' });
    await click('收起');
    await closed();
    await click(/fts5-check 问了 1 个问题.*回答/);
    await click(/是.*建议/);
    await click('提交');
    await closed();
    await button(/F2.*性能验证被阻塞.*查看/);
    noNext();
    closeFlags();
    await button(/^前往下一件：.*发布流程整理/);
  },
};

export const ReviewWords: Story = {
  name: '核对页逐字匹配提交后的回答，忽略纯空白补充，保留正文首尾空白',
  parameters: { url: questions },
  play: async () => {
    const words = async (n: number) => (await button('改答 Q' + n)).querySelector('small')!.nextSibling!.textContent;
    await click(/trigram.*建议/);
    await click('写一段话');
    await userEvent.type(await field('自己写回答'), '  保留  ');
    await click('核对答案');
    const pure = await words(2);
    await click('改答 Q2');
    await click('补充说明');
    await userEvent.type(await field('自己写回答'), '   ');
    await click('核对答案');
    const reviewed = [await words(2), await words(3)];
    await click('提交');
    await waitFor(() => expect(document.querySelectorAll('.th .ub-line')).toHaveLength(2));
    expect(server.coordinatorWrites[0]).toMatchObject({
      answers: [
        { n: 2, option: 'trigram' },
        { n: 3, text: '  保留  ' },
      ],
    });
    const sent = Array.from(document.querySelectorAll('.th .ub-line'), (line) => line.lastChild!.textContent);
    expect([pure, ...reviewed]).toEqual([sent[0], ...sent]);
  },
};

export const Sending: Story = {
  name: '同组提交在途时不能从题页进入核对',
  parameters: { url: questions },
  play: async () => {
    const review = await button('核对答案');
    void answerDrafts.submit(
      'search',
      2,
      () => new Promise(() => {}),
      () => '',
    );
    await waitFor(() => expect(body().getByRole('button', { name: '跳过这题' })).toBeDisabled());
    expect(review).toBeDisabled();
  },
};

export const LongThread: Story = {
  name: '在托盘上方翻到旧消息，提交回到自己的回答，随后看到 Router 回复',
  parameters: { url: paths.coordinator(ASKING_ID) + '?question=1', world: askingWorld() },
  play: async () => {
    await click(/trigram.*建议/);
    await userEvent.type(await field('整组补充'), '继续测性能');
    const thread = document.querySelector<HTMLElement>('.th-scroll')!;
    expect(thread.scrollHeight).toBeGreaterThan(thread.clientHeight);
    thread.scrollTop = 0;
    thread.dispatchEvent(new Event('scroll'));
    await click('提交');
    const words = within(thread);
    const receipt = await words.findByText(/继续测性能/, { selector: '.ub-line' });
    const inside = (node: HTMLElement) => {
      expect(node.getBoundingClientRect().top).toBeGreaterThanOrEqual(thread.getBoundingClientRect().top);
      expect(node.getBoundingClientRect().bottom).toBeLessThanOrEqual(thread.getBoundingClientRect().bottom + 1);
    };
    await waitFor(() => inside(receipt));
    playCoordinator(server, ASKING_ID, (demo) => replyAdvance(demo, () => '开始跑基准。'));
    const reply = await words.findByText('开始跑基准。');
    await waitFor(() => inside(reply));
  },
};

export const Review: Story = {
  name: '03–05 · 全屏材料返回、收起续答、全跳过、失败留稿',
  parameters: { world: artifactsWorld(), url: paths.coordinator(ARTIFACTS_ID) + '?question=1' },
  play: async () => {
    const panel = await tray();
    await userEvent.click(within(panel).getByRole('button', { name: '最大化' }));
    await within(panel).findByRole('region', { name: '完整消息' });
    await click('写一段话');
    await userEvent.type(await field('自己写回答'), '暂定');
    await userEvent.click(
      within(within(panel).getByRole('group', { name: '这组问题的参考文件' })).getByRole('button', { name: /A7/ }),
    );
    await waitFor(() => expect(storyRouter.current!.state.location.state.layers.at(-1)).toBe('viewer'));
    await back();
    expect(await field('自己写回答')).toHaveValue('暂定');
    expect(within(panel).getByRole('button', { name: '退出最大化' })).toBeVisible();
    expect(within(panel).getByRole('button', { name: /A 版/ })).toBeVisible();
    await click('跳过这题');
    await click('收起');
    await click(/问了 2 个问题.*回答/);
    await body().findByRole('region', { name: 'Question Q2' });
    await click('跳过这题');
    await body().findByText(/2 题没答.*「没回答」.*离开等待/);
    await userEvent.type(await field('整组补充'), '暂缓');
    server.world.answers.answerCoordinatorQuestionGroup = {
      fail: { status: 500, code: 'internal_error', message: '服务器出错' },
    };
    await click('提交');
    await body().findByText(/服务器出错/);
    expect(await field('整组补充')).toHaveValue('暂缓');
    delete server.world.answers.answerCoordinatorQuestionGroup;
    await click('提交');
    await waitFor(() => expect(body().queryByRole('dialog', { name: '答题' })).toBeNull());
    expect(server.coordinatorWrites.at(-1)).toMatchObject({ answers: [], note: '暂缓' });
  },
};

export const CancelFromReview: Story = {
  name: '最大化核对时取消一题，最后一题免勾选',
  parameters: { url: questions },
  play: async () => {
    await tray();
    await click('最大化');
    await click('核对答案');
    await userEvent.type(await field('整组补充'), '等演示');
    await click('取消问题');
    await userEvent.click(body().getByRole('checkbox', { name: /Q2/ }));
    await click('确认取消 Q2');
    await body().findByText('Q2 你已取消');
    await click('取消问题');
    await body().findByText('取消 Q3？');
    expect(body().queryByRole('checkbox')).toBeNull();
    await body().findByText('整组补充也会删除。');
    await userEvent.type(await field('取消原因（可选）'), '演示结束');
    await click('确认取消 Q3');
    await body().findByText('这组问题已经取消');
    panelClock.fire();
    await waitFor(() => expect(body().queryByRole('dialog', { name: '答题' })).toBeNull());
  },
};

export const Cancel: Story = {
  name: '首题取消仍能继续，全组取消解释后收起',
  parameters: { url: questions },
  play: async () => {
    await click('写一段话');
    const cancel = (n: number) =>
      playCoordinator(server, 'search', (demo) => ({
        ...demo,
        work: {
          ...demo.work,
          questions: demo.work.questions.map((q) =>
            q.n === n ? { ...q, status: 'cancelled', cancelReason: '已经决定' } : q,
          ),
        },
      }));
    cancel(2);
    await body().findByRole('region', { name: 'Question Q3' });
    expect(document.body).not.toHaveTextContent('这道题已经结束');
    await click('核对答案');
    await body().findByText(/1 题没答/);
    cancel(3);
    await body().findByText('这组问题已经取消');
    panelClock.fire();
    await waitFor(() => expect(body().queryByRole('dialog', { name: '答题' })).toBeNull());
    expect(server.coordinatorWrites).toEqual([]);
  },
};

function conflictWorld() {
  const world = mobileWorld();
  const demo = world.coordinators![1]!.demo;
  demo.work.questions = [
    question(1, '保留发布说明？', { askedEntry: 2 }),
    question(2, '发布到哪里？', { askedEntry: 3 }),
  ];
  return world;
}

export const Recovery: Story = {
  name: '07–08 · 两组草稿，200 后再次停止，重试成功再交',
  parameters: { url: release, world: conflictWorld() },
  play: async () => {
    await click(/其他待办/);
    const sheet = within(await body().findByRole('dialog', { name: '其他待办' }));
    await userEvent.click(sheet.getByText('保留发布说明？'));
    await click('核对答案');
    await userEvent.type(await field('整组补充'), '发布草稿');
    expect(await button('提交')).toBeDisabled();
    await click('收起');
    server.world.answers.switchCoordinatorRouter = { holdResponse: true };
    const change = await button('换一条会话再试');
    change.click();
    change.click();
    await waitFor(() => expect(server.responseHeld('switchCoordinatorRouter')).toBe(true));
    expect(server.coordinatorWrites.map((w) => w.call)).toEqual(['switch-router']);
    playCoordinator(server, 'release', (demo) => ({
      ...demo,
      work: {
        ...demo.work,
        router: {
          ...demo.work.router,
          state: 'stopped',
          reason: { code: 'turn_timeout', final: true, entry: 2 },
        },
      },
    }));
    expect(await button('换一条会话再试')).toBeDisabled();
    delete server.world.answers.switchCoordinatorRouter;
    server.releaseResponse('switchCoordinatorRouter');
    await waitFor(() => expect(body().getByRole('button', { name: '换一条会话再试' })).toBeEnabled());
    await click('换一条会话再试');
    await body().findByText(/正在重试原来这一批/);
    playCoordinator(server, 'release', (demo) => replyAdvance(demo));
    await body().findByText(/Coordinator 已恢复/);
    await click(/问了 1 个问题.*回答/);
    expect(await field('整组补充')).toHaveValue('发布草稿');
    await click('提交');
    await waitFor(() =>
      expect(server.coordinatorWrites.at(-1)).toMatchObject({ call: 'answer', group: 2, note: '发布草稿' }),
    );
  },
};

function smallWindowWorld() {
  const world = mobileWorld();
  const demo = world.coordinators!.find((row) => row.id === 'search')!.demo;
  const helper = demo.work.workers.find((row) => row.name === 'fts5-check')!;
  helper.fullContext = true;
  helper.role = 'reader';
  helper.agent = 'codex';
  helper.provider = null;
  helper.model = 'gpt-6.3-astra';
  helper.effort = 'xhigh';
  helper.cwd = '/Users/me/.vibench/worktrees/vibench/fts5-tokenizer';
  helper.worktree = {
    name: 'fts5-tokenizer',
    branch: 'vibench/fts5-tokenizer',
    target: 'master',
    state: 'active',
    ahead: 3,
    dirty: 2,
    integrated: false,
    observedAt: new Date(Date.now() - 4 * 60000).toISOString(),
  };
  helper.lastActivityAt = new Date(Date.now() - 8000).toISOString();
  helper.sessions[0]!.startedAt = new Date(Date.now() - 36 * 60000).toISOString();
  helper.contextSwitch = { tokens: 400000, cacheTokens: 30000 };
  helper.contextUsage = {
    usedTokens: 192000,
    windowTokens: 258000,
    percent: 73,
    at: new Date(Date.now() - 32 * 60000).toISOString(),
  };
  return world;
}

export const WorkerCard: Story = {
  name: '手机点 Worker 名字打开信息卡并置顶，自动换会话阈值在窗口外',
  parameters: { url: site, world: smallWindowWorld() },
  play: async () => {
    await click('展开全屏');
    await click('fts5-check 的信息');
    expect(await button('归档 Worker')).toBeEnabled();
    expect(body().getByRole('dialog', { name: 'Worker 信息' })).toHaveTextContent('400K · 窗口外');
    expect(body().getByRole('dialog', { name: 'Worker 信息' })).toHaveTextContent(
      '分支 vibench/fts5-tokenizer · 3 个提交还没合入 master · 2 个文件没提交',
    );
    await click('置顶');
    await button('取消置顶');
    await click('关闭 Worker 信息');
    expect(body().queryByRole('dialog', { name: 'Worker 信息' })).toBeNull();
  },
};

export const Interrupt: Story = {
  name: '10 · 打断在状态行，在途禁用，等系统时隐藏，旧会话只读',
  parameters: { url: site },
  play: async () => {
    await click('展开全屏');
    const stop = await button('打断');
    expect(stop.closest('.wd-state')).not.toBeNull();
    server.world.answers.interruptCoordinatorWorker = { hang: true };
    stop.click();
    stop.click();
    await waitFor(() => expect(stop).toBeDisabled());
    expect(server.coordinatorWrites.map((w) => w.call)).toEqual(['interrupt']);
    playCoordinator(server, 'search', (demo) => ({
      ...demo,
      work: {
        ...demo.work,
        workers: demo.work.workers.map((w) =>
          w.name !== 'fts5-check'
            ? w
            : {
                ...w,
                state: { state: 'waiting_system', since: demo.now.toISOString(), reason: { kind: 'device_offline' } },
                currentSession: { ...w.currentSession!, n: 2 },
                sessions: [
                  { ...w.sessions[0]!, id: 'as_old', endedAt: demo.now.toISOString() },
                  { ...w.sessions[0]!, n: 2 },
                ],
              },
        ),
      },
    }));
    await waitFor(() => expect(body().queryByRole('button', { name: '打断' })).toBeNull());
    await click('fts5-check 的信息');
    await userEvent.selectOptions(await body().findByRole('combobox', { name: 'Worker 会话' }), '1');
    await button('去当前会话');
    expect(body().queryByRole('textbox', { name: '对 fts5-check 说' })).toBeNull();
    await click('fts5-check 的信息');
    await expect(body().getByText('当前会话 · 第 2 条')).toBeVisible();
  },
};

export const AttachmentBack: Story = {
  name: '浏览器返回只关预览，保留 Worker、Router 草稿和已发附件所在的 Thread',
  parameters: { url: site },
  play: async () => {
    const png = await fetch(imageUrl).then((response) => response.blob());
    const preview = async (name: string) => {
      const before = storyRouter.current!.state.location;
      await click('查看附件 ' + name);
      await body().findByRole('dialog', { name });
      await back();
      await waitFor(() => expect(body().queryByRole('dialog', { name })).toBeNull());
      expect(storyRouter.current!.state.location).toEqual(before);
    };
    await field('对 fts5-check 说');
    const worker = within(document.querySelector<HTMLElement>('.right')!);
    await userEvent.upload(worker.getByLabelText('选择附件'), new File([png], 'worker.png', { type: 'image/png' }));
    await preview('worker.png');
    expect(await field('对 fts5-check 说')).toHaveValue('![[worker.png]]');
    await back();
    await field('对 Coordinator 说，或用 @名字 对某个 Worker 说');
    const thread = within(document.querySelector<HTMLElement>('.center')!);
    await userEvent.upload(thread.getByLabelText('选择附件'), [
      new File([png], 'router.png', { type: 'image/png' }),
      new File(['日志'], 'log.txt', { type: 'text/plain' }),
    ]);
    await preview('router.png');
    const send = await button('发送消息');
    await waitFor(() => expect(send).toBeEnabled());
    await userEvent.click(send);
    await preview('log.txt');
    await field('对 Coordinator 说，或用 @名字 对某个 Worker 说');
  },
};

export const Files: Story = {
  name: '10–11 · 附件未送达，归档确认，@ 与直接谈分流',
  parameters: { url: site },
  play: async () => {
    await button('发送给 fts5-check');
    playCoordinator(server, 'search', (demo) => {
      const message = userTalks(4, demo.now.toISOString(), 'fts5-check', '补充日志');
      message.placement.held = 'dropped';
      message.placement.heldDetail = {
        kind: 'attachments_failed',
        code: 'file_too_large',
        at: message.at,
        file: 'err.log',
        message: '过大',
      };
      return { ...demo, work: { ...demo.work, entries: [...demo.work.entries, message] } };
    });
    await within(document.querySelector<HTMLElement>('.right')!).findByText(/err.log/);
    await back();
    const input = await field('对 Coordinator 说，或用 @名字 对某个 Worker 说');
    await userEvent.type(input, '@fts5-check 检查');
    // With @fts5-check in it the field still says both ways and names no addressee (KI-171).
    await expect(input).toHaveAccessibleName('对 Coordinator 说，或用 @名字 对某个 Worker 说');
    await expect(input).not.toHaveAccessibleName(/fts5-check/);
    // Sent straight to fts5-check: the button names no addressee.
    expect(body().queryByRole('button', { name: '发送给 Coordinator' })).toBeNull();
    await click('发送消息');
    await body().findByText(/Coordinator 下一批会看到这句话/);
    await click(/另有 .* 个|全部 Worker/);
    await click(/已归档/);
    await click(/prototype/);
    const right = within(document.querySelector<HTMLElement>('.right')!);
    await userEvent.upload(right.getByLabelText('选择附件'), new File(['a'], 'test.txt', { type: 'text/plain' }));
    const send = await button('发送给 prototype');
    await waitFor(() => expect(send).toBeEnabled());
    await click('发送给 prototype');
    await click('重新启用它并发送');
    await body().findByText('要由你接管 prototype 吗？');
    await click('不用接管');
    await waitFor(() =>
      expect(server.coordinatorWrites.at(-1)).toMatchObject({ via: 'session', reactivate: true, files: ['test.txt'] }),
    );
    expect(server.coordinatorWrites[0]).not.toHaveProperty('via');
  },
};

export const HandBackScope: Story = {
  name: '收起现场后只跟踪本次交回，其他 Worker 交回不覆盖，结束后清除',
  parameters: { url: site },
  play: async () => {
    await click('接管');
    await button('交回');
    await userEvent.type(await field('对 fts5-check 说'), '试一次');
    await click('发送给 fts5-check');
    await waitFor(() => expect(body().getByRole('button', { name: '交回' })).toBeEnabled());
    await click('交回');
    await click('写总结再交回');
    await body().findByText('正在给 Coordinator 写总结');
    await back();
    const dock = within(document.querySelector<HTMLElement>('.mob-actions')!);
    await dock.findByText(/fts5-check · 已发起交回/);
    playCoordinator(server, 'search', (demo) => {
      const sent = demo.work.entries.at(-1)!;
      const other = systemEvent(sent.seq + 1, sent.at, { event: 'handed_back', worker: 'review' });
      const failed = {
        ...workerReply(sent.seq + 2, sent.at, 'fts5-check', ''),
        links: ['fts5-check', 'E:' + sent.seq],
      };
      return { ...demo, work: { ...demo.work, entries: [...demo.work.entries, other, failed] } };
    });
    await dock.findByText(/fts5-check · 总结没有完成/);
    expect(dock.queryByText(/review ·/)).toBeNull();
    playCoordinator(server, 'search', demoEnd);
    await waitFor(() => expect(document.querySelector('.mob-actions')).not.toHaveTextContent('总结没有完成'));
  },
};

export const LateHandBack: Story = {
  name: '换到另一个 Worker 再收起现场，先前的交回回执晚到不再提示',
  parameters: { url: site },
  play: async () => {
    await click('接管');
    await button('交回');
    await userEvent.type(await field('对 fts5-check 说'), '试一次');
    await click('发送给 fts5-check');
    server.world.answers.handBackCoordinatorWorker = { holdResponse: true };
    await waitFor(() => expect(body().getByRole('button', { name: '交回' })).toBeEnabled());
    await click('交回');
    await click('写总结再交回');
    await waitFor(() => expect(server.responseHeld('handBackCoordinatorWorker')).toBe(true));
    await back();
    await click(/另有 .* 个|全部 Worker/);
    const workers = () => within(document.querySelector<HTMLElement>('.right')!);
    await waitFor(() => expect(document.querySelector('.crd')).toHaveAttribute('data-surface', 'workers'));
    await userEvent.click(await workers().findByRole('button', { name: /search-api/ }));
    await field('对 search-api 说');
    await back();
    await workers().findByRole('button', { name: /fts5-check/ });
    delete server.world.answers.handBackCoordinatorWorker;
    server.releaseResponse('handBackCoordinatorWorker');
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    await back();
    await button('查看全局');
    expect(document.querySelector('.mob-actions')).not.toHaveTextContent('已发起交回');
  },
};

export const HandBackFailure: Story = {
  name: '交回被拒时保留接管状态，重试在途不能再交',
  parameters: { url: site },
  play: async () => {
    const right = within((await field('对 fts5-check 说')).closest<HTMLElement>('.right')!);
    await right.findByText('Coordinator 看得到你在这里说的话');
    await click('接管');
    await button('交回');
    await userEvent.type(await field('对 fts5-check 说'), '只在这里说');
    await click('发送给 fts5-check');
    server.world.answers.handBackCoordinatorWorker = {
      fail: { status: 500, code: 'internal_error', message: '无法交回' },
    };
    await waitFor(() => expect(body().getByRole('button', { name: '交回' })).toBeEnabled());
    await click('交回');
    await click('写总结再交回');
    await right.findByText(/无法交回/);
    expect(right.getByText(/Coordinator 看不到这段对话/)).toHaveTextContent('你已接管，Coordinator 看不到这段对话');
    expect(document.body).not.toHaveTextContent('Coordinator 已收到总结');
    await waitFor(() => expect(right.getByRole('button', { name: '交回' })).toBeEnabled());
    server.world.answers.handBackCoordinatorWorker = { hang: true };
    await waitFor(() => expect(body().getByRole('button', { name: '交回' })).toBeEnabled());
    await click('交回');
    await click('写总结再交回');
    expect(await button('交回')).toBeDisabled();
    await back();
    await click(/另有 .* 个|全部 Worker/);
    // In the list: the Thread's lines name it too.
    const list = within(document.querySelector<HTMLElement>('.right')!);
    await userEvent.click(await list.findByRole('button', { name: /fts5-check/ }));
    expect(await button('交回')).toBeDisabled();
    expect(server.coordinatorWrites.filter((w) => w.call === 'hand-back')).toHaveLength(2);
  },
};

export const Usage: Story = {
  name: '手动额度重试，不把离线和自动重试当作最终停止',
  parameters: { url: release },
  play: async () => {
    await button('换一条会话再试');
    const change = (
      state: 'waiting' | 'stopped',
      code: 'device_offline' | 'turn_timeout' | 'usage_limit',
      manual = false,
    ) =>
      playCoordinator(server, 'release', (demo) => ({
        ...demo,
        work: { ...demo.work, router: { ...demo.work.router, state, reason: { code, manual, entry: 1 } } },
      }));
    change('waiting', 'device_offline');
    await body().findByText('Coordinator 在等设备');
    expect(body().queryByRole('button', { name: /重试|再试/ })).toBeNull();
    change('stopped', 'turn_timeout');
    await within(await body().findByRole('status', { name: 'Coordinator 的状态' })).findByText(/马上自动重试/);
    expect(body().queryByRole('button', { name: /重试|再试/ })).toBeNull();
    change('waiting', 'usage_limit', true);
    const retry = await button('重试');
    retry.click();
    retry.click();
    await body().findByText(/正在重试原来这一批/);
    expect(server.coordinatorWrites.map((w) => w.call)).toEqual(['retry']);
  },
};

export const InvalidSession: Story = {
  name: '不存在的旧会话不会把话误发到当前会话',
  parameters: { url: site + '&workerSession=404' },
  play: async () => {
    await body().findByText('找不到这条 Worker 会话');
    expect(body().queryByRole('button', { name: '发送给 fts5-check' })).toBeNull();
    await click('去当前会话');
    await button('发送给 fts5-check');
  },
};

export const EndFromInbox: Story = {
  name: '在标题菜单确认 End 后回到原来的列表',
  play: async () => {
    const row = await phoneParts().row('Issue 全文搜索');
    const key = storyRouter.current!.state.location.key;
    await userEvent.click(row);
    await click('Issue 全文搜索 vibench');
    await userEvent.click(await body().findByRole('button', { name: 'End' }));
    await click('End');
    await phoneParts().tab('Coordinators');
    expect(storyRouter.current!.state.location.key).toBe(key);
  },
};

export const RetryList: Story = {
  name: '列表读不到，说原因，重试；进去再返回只退一层',
  parameters: {
    world: {
      ...mobileWorld(),
      answers: { listDeckCoordinators: { fail: { status: 500, code: 'internal_error', message: '列表读取失败' } } },
    },
  },
  play: async () => {
    await body().findByText(/^读不到Coordinator 列表。/);
    delete server.world.answers.listDeckCoordinators;
    await click('重试');
    const row = await phoneParts().row('Issue 全文搜索');
    const key = storyRouter.current!.state.location.key;
    await userEvent.click(row);
    // The way back is there before the content, on another button than the page's own.
    await body().findByRole('main', { name: 'Thread' });
    await click('返回');
    await phoneParts().row('Issue 全文搜索');
    expect(storyRouter.current!.state.location.key).toBe(key);
  },
};

const narrow = {
  globals: { viewport: { value: 'screen', isRotated: false } },
  parameters: {
    url: site,
    viewport: { options: { screen: { name: '窄', styles: { width: '360px', height: '800px' }, type: 'mobile' } } },
  },
};
/** The words take one line box, with the whole button to their right on the same line. */
async function expectOneLine(text: string, action: string) {
  const words = await body().findByText(text);
  const range = document.createRange();
  range.selectNodeContents(words);
  expect(range.getClientRects()).toHaveLength(1);
  const line = words.getBoundingClientRect();
  const hand = (await button(action)).getBoundingClientRect();
  expect(hand.right).toBeLessThanOrEqual(document.documentElement.clientWidth);
  expect(hand.left).toBeGreaterThan(line.right - 1);
  expect(Math.abs(hand.top + hand.height / 2 - (line.top + line.height / 2))).toBeLessThan(4);
}

export const TalkLine: Story = {
  name: '360 宽接管状态和写总结的进度各只占一行，按钮在右边完整可见',
  ...narrow,
  play: async () => {
    await click('接管');
    await button('交回');
    await userEvent.type(await field('对 fts5-check 说'), '只在这里说');
    await click('发送给 fts5-check');
    await expectOneLine('你已接管，Coordinator 看不到这段对话', '交回');
    await waitFor(() => expect(body().getByRole('button', { name: '交回' })).toBeEnabled());
    await click('交回');
    await click('写总结再交回');
    await expectOneLine('正在给 Coordinator 写总结', '接管');
    expect(body().getAllByText(/正在给 Coordinator 写总结/)).toHaveLength(1);
  },
};

export const SendNow: Story = {
  name: '手机上打断 Coordinator、立刻发送：按钮够手指点，停下后接着处理新的话',
  parameters: { url: paths.coordinator('search') },
  play: async () => {
    await button('发送消息');
    playCoordinator(server, 'search', (demo) => {
      const at = demo.now.toISOString();
      const seq = Math.max(...demo.work.entries.map((entry) => entry.seq)) + 1;
      const n = Math.max(...demo.work.blocks.map((block) => block.n)) + 1;
      return {
        ...demo,
        work: {
          ...demo.work,
          router: { ...demo.work.router, state: 'processing', since: at },
          blocks: [...demo.work.blocks, { n, state: 'processing', createdAt: at }],
          entries: [
            ...demo.work.entries,
            userSays(seq, at, '每次发布都把搜索索引重建一遍', n),
            routerCall(seq + 1, at, n, 'message_worker', { name: 'fts5-check', message: '每次发布都重建搜索索引' }),
            userSays(seq + 2, at, '说错了，只在表结构变了才重建，平时发布不动它'),
          ],
        },
      };
    });
    const thread = within(document.querySelector<HTMLElement>('.center')!);
    const now = await thread.findByRole('button', { name: '立刻发送' });
    for (const each of [now, thread.getByRole('button', { name: '打断' })])
      expect(each.getBoundingClientRect().height).toBeGreaterThanOrEqual(36);
    await userEvent.click(now);
    await expect(await thread.findByText(/你打断了这一轮。已经发给/)).toBeVisible();
    await expect(await thread.findByRole('button', { name: '打断' })).toBeVisible();
    expect(server.coordinatorWrites.map((write) => write.call)).toEqual(['interrupt-router']);
  },
};

export const CancelSend: Story = {
  name: '手机上取消发送：按钮一直在，取消后收成一行；Worker 会话里也一样',
  parameters: { url: site },
  play: async () => {
    await button('发送给 fts5-check');
    playCoordinator(server, 'search', (demo) => {
      const at = demo.now.toISOString();
      const seq = Math.max(...demo.work.entries.map((entry) => entry.seq)) + 1;
      const waiting = userTalks(seq + 1, at, 'fts5-check', '顺便看看 LIKE');
      waiting.placement.held = 'worker';
      return {
        ...demo,
        work: { ...demo.work, entries: [...demo.work.entries, userSays(seq, at, '重复的一句'), waiting] },
      };
    });
    const right = within(document.querySelector<HTMLElement>('.right')!);
    const cancel = await right.findByRole('button', { name: '取消发送' });
    expect(cancel.getBoundingClientRect().height).toBeGreaterThanOrEqual(36);
    await userEvent.click(cancel);
    await userEvent.click(await right.findByRole('button', { name: '已取消 1 条消息' }));
    await expect(right.getByText('顺便看看 LIKE')).toBeVisible();
    await back();
    const thread = within(document.querySelector<HTMLElement>('.center')!);
    await userEvent.click(await thread.findByRole('button', { name: '取消发送' }));
    await userEvent.click(await thread.findByRole('button', { name: '已取消 1 条消息' }));
    await expect(thread.getByText('重复的一句')).toBeVisible();
    expect(server.coordinatorWrites.map((write) => write.call)).toEqual(['cancel', 'cancel']);
  },
};

/** Left for a person to walk. */
export const DeputyEvening: Story = {
  tags: ['!test'],
  name: 'autopilot · deputy 定了一题、留了两题，自己走一遍',
  parameters: { url: paths.coordinator(DEPUTY_ID), world: deputyWorld(judged) },
};

export const Deputy: Story = {
  name: 'autopilot · 「deputy 替你定了」在待答的下面，点开是列表；改一道后回到进展，列表看过就没了',
  parameters: { url: paths.coordinator(DEPUTY_ID), world: deputyWorld(overnight) },
  play: async () => {
    await button(/export-chat 问了 2 个问题.*回答/);
    await click('deputy 替你定了 4 题 看一下');
    const list = within(await body().findByRole('dialog', { name: /deputy 替你定了 4 题/ }));
    expect(list.getAllByRole('listitem').map((row) => row.dataset.question)).toEqual(['5', '6', '4', '1']);
    await userEvent.click(list.getByRole('button', { name: '改 Q5' }));
    const panel = await tray();
    await body().findByRole('region', { name: 'Question Q5' });
    expect(within(panel).queryByRole('button', { name: 'Q4' })).toBeNull();
    await userEvent.click(within(panel).getByRole('button', { name: /换一种做法/ }));
    await click('提交');
    await waitFor(() => expect(body().queryByRole('dialog')).toBeNull());
    expect(server.coordinatorWrites.filter(({ call }) => call === 'answer')).toEqual([
      expect.objectContaining({ answers: [{ n: 5, option: '换一种做法' }], change: true }),
    ]);
    expect(storyRouter.current!.state.location.state?.layers).toBeUndefined();
    expect(body().queryByRole('button', { name: /替你定了/ })).toBeNull();
    await button(/export-chat 问了 2 个问题.*回答/);
  },
};

export const DeputyStillJudging: Story = {
  name: 'autopilot · 还在看时先答一题：交了就收起，剩下的不催；返回能关掉列表',
  parameters: { url: paths.coordinator(DEPUTY_ID), world: deputyWorld() },
  play: async () => {
    const thread = within(await body().findByRole('main', { name: 'Thread' }));
    const card = await thread.findByRole('region', { name: '问题组 Q1–Q3' });
    expect(document.querySelector('.mob-need')).toBeNull();
    await userEvent.click(within(card).getByRole('button', { name: '去回答' }));
    await click('Q2');
    await click(/标题菜单里/);
    await click('核对答案');
    await click('提交');
    await waitFor(() => expect(body().queryByRole('dialog', { name: '答题' })).toBeNull());
    expect(within(card).getAllByText('deputy 在看')).toHaveLength(2);
    playCoordinator(server, DEPUTY_ID, (demo) => ({ ...demo, work: judged(demo.work) }));
    await click('deputy 替你定了 1 题 看一下');
    await body().findByRole('dialog', { name: /deputy 替你定了 1 题/ });
    await back();
    await waitFor(() => expect(body().queryByRole('dialog')).toBeNull());
    expect(body().queryByRole('button', { name: /替你定了/ })).toBeNull();
  },
};
