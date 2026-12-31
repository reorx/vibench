import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import type { Item } from '@/lib/api/types.ts';
import { itemsOf } from '@/storybook/coordinator/build.ts';
import type { World } from '@/storybook/fake-server.ts';
import { server, stream } from '@/storybook/runtime.ts';
import { coordinatorWorld, LONG_ID, longCoordinator } from '@/storybook/scenes/coordinators.ts';
import { CoordinatorPage } from './CoordinatorPage.tsx';

// A Worker's session read from its newest messages back: the first stretch shows at once, the next
// goes in front by itself, and more follows as the reader scrolls up, the line they read staying put.
// Where the order matters the answers are held, and the story lets them go one by one.

const meta = {
  title: 'Coordinator/Worker 会话分段加载',
  id: 'coordinator-session-paging',
  component: CoordinatorPage,
  parameters: { url: `${paths.coordinator(LONG_ID)}?worker=long` },
  globals: { viewport: { value: 'wide', isRotated: false } },
} satisfies Meta<typeof CoordinatorPage>;
export default meta;
type Story = StoryObj<typeof meta>;

const LONG = { timeout: 4000 };
const AT = '2026-12-03T07:00:00.000Z';
const TURNS = 80;
const CALL = 'listCoordinatorWorkerItems';

function sessionWorld(items: Item[], parts: Partial<World> = {}): World {
  const record = longCoordinator();
  return coordinatorWorld({
    coordinators: [{ ...record, demo: { ...record.demo, sessions: { as_long: items } } }],
    ...parts,
  });
}

/** Turns of four items each: a task, a step, what was said of it, the end. */
function turns(): Item[] {
  const make = itemsOf('as_long');
  return Array.from({ length: TURNS }, (_, at) => [
    make.input(AT, `第 ${at + 1} 个任务`),
    make.step(AT, 'Bash', `echo ${at + 1}`),
    make.text(AT, `第 ${at + 1} 个任务做完了。`),
    make.end(AT),
  ]).flat();
}

/** One turn that goes on and on: a line said, then two steps, over and over. */
function oneTurn(): Item[] {
  const make = itemsOf('as_long');
  return [
    make.input(AT, '从头查一遍'),
    ...Array.from({ length: 60 }, (_, at) => [
      make.text(AT, `查第 ${at + 1} 处。`),
      make.step(AT, 'Read', `cases/${at + 1}-a.ts`),
      make.step(AT, 'Read', `cases/${at + 1}-b.ts`),
    ]).flat(),
  ];
}

const held = { answers: { [CALL]: { holdResponse: true } } } as const;

const frames = async (count = 2) => {
  for (let at = 0; at < count; at += 1) await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
};

/** Scrolled there, and the page told of it: measured right after, nothing has been put in front since. */
async function scrollTo(pane: HTMLElement, top: number) {
  if (Math.abs(pane.scrollTop - top) < 1) return;
  const told = new Promise<void>((resolve) => pane.addEventListener('scroll', () => resolve(), { once: true }));
  pane.scrollTop = top;
  await told;
}

/** What was asked for, the Worker page's own pages only: a catch-up reads past what is held. */
const asked = () =>
  server.timelineReads
    .filter(({ query }) => [20, 30, 50].includes(query.limit ?? 0))
    .map(({ query }) => [query.limit, query.before]);

async function opened(canvasElement: HTMLElement) {
  const workers = await within(canvasElement).findByRole('complementary', { name: 'Workers' }, LONG);
  await waitFor(() => expect(workers.querySelector('.session-scroll')).not.toBeNull(), LONG);
  const pane = () => workers.querySelector<HTMLElement>('.session-scroll')!;
  return {
    session: within(workers),
    pane,
    below: () => pane().scrollHeight - pane().clientHeight - pane().scrollTop,
    top: (element: HTMLElement) => element.getBoundingClientRect().top - pane().getBoundingClientRect().top,
    tasks: () => within(workers).queryAllByText(/^第 \d+ 个任务$/),
  };
}

const letGo = async () => {
  await waitFor(() => expect(server.responseHeld(CALL)).toBe(true), LONG);
  server.releaseResponse(CALL);
};

export const FixedWorkerInfo: Story = {
  name: '会话底部点名字就能看上下文和换会话规则',
  parameters: { world: sessionWorld(turns(), held) },
  play: async ({ canvasElement }) => {
    const { session, pane, below, tasks } = await opened(canvasElement);
    await letGo();
    await letGo();
    await waitFor(() => expect(tasks().length).toBeGreaterThan(5), LONG);
    await frames();
    expect(pane().scrollTop).toBeGreaterThan(0);
    expect(below()).toBeLessThan(2);
    await userEvent.click(session.getByRole('button', { name: 'long 的信息' }));
    const card = session.getByRole('dialog', { name: 'Worker 信息' });
    expect(card).toHaveTextContent('不按用量换会话');
    const archive = within(card).getByRole('button', { name: '归档 Worker' });
    await userEvent.click(archive);
    expect(within(card).getByRole('button', { name: '确认归档' })).toBeVisible();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(archive).toHaveFocus());
    await userEvent.click(within(card).getByRole('button', { name: '查看换会话规则' }));
    const rules = await within(document.body).findByRole('dialog', { name: '什么时候换会话' });
    expect(rules).toHaveTextContent('原会话无法恢复');
    await userEvent.keyboard('{Escape}');
    expect(card).toBeVisible();
    await frames();
    expect(below()).toBeLessThan(2);
  },
};

export const NewestFirst: Story = {
  name: '先显示最新的 20 条，更早的 30 条随后接在上方；停在底部的仍在底部，往上看的那一行不动',
  parameters: { world: sessionWorld(turns(), held) },
  play: async ({ canvasElement }) => {
    const { session, pane, below, top, tasks } = await opened(canvasElement);
    await letGo();
    await expect(await session.findByText(`第 ${TURNS} 个任务`, undefined, LONG)).toBeVisible();
    await expect(tasks()).toHaveLength(5);
    // Asked for once the first page is drawn, so said in the render after it.
    await expect(await session.findByText('正在读取更早的内容', undefined, LONG)).toBeInTheDocument();
    await frames();
    await expect(below()).toBeLessThanOrEqual(1);

    await letGo();
    await waitFor(() => expect(tasks().length).toBeGreaterThan(5), LONG);
    await frames();
    await expect(below()).toBeLessThanOrEqual(1);
    await expect(asked().slice(0, 2)).toEqual([
      [20, undefined],
      [30, 4 * TURNS - 19],
    ]);

    // Scrolled up, not to the top yet: the next 50 are on their way already.
    await scrollTo(pane(), pane().clientHeight);
    await waitFor(() => expect(server.responseHeld(CALL)).toBe(true), LONG);
    const line = tasks().find((task) => top(task) > 0)!;
    const [before, count] = [top(line), tasks().length];
    server.releaseResponse(CALL);
    await waitFor(() => expect(tasks().length).toBeGreaterThan(count), LONG);
    await frames();
    await expect(Math.abs(top(line) - before)).toBeLessThanOrEqual(1);
    await expect(asked()[2]).toEqual([50, 4 * TURNS - 49]);
  },
};

export const ScrollBack: Story = {
  name: '往上滚一直看到第一条，不用点按钮；每段接上时正在看的那一行不动',
  parameters: { world: sessionWorld(turns(), held) },
  play: async ({ canvasElement }) => {
    const { session, pane, top, tasks } = await opened(canvasElement);
    await letGo();
    await session.findByText(`第 ${TURNS} 个任务`, undefined, LONG);
    while (!session.queryByText('第 1 个任务')) {
      await scrollTo(pane(), 0);
      await waitFor(() => expect(server.responseHeld(CALL)).toBe(true), LONG);
      const [line] = tasks();
      const [words, before, count] = [line!.textContent!, top(line!), tasks().length];
      server.releaseResponse(CALL);
      await waitFor(() => expect(tasks().length).toBeGreaterThan(count), LONG);
      await frames();
      await expect(Math.abs(top(session.getByText(words)) - before), words).toBeLessThanOrEqual(1);
    }
    await expect(tasks()).toHaveLength(TURNS);
    await expect(session.queryByRole('button', { name: /^更早的/ })).toBeNull();
    await expect(session.queryByText('正在读取更早的内容')).toBeNull();
    // Each stretch once, one after the other.
    const before = asked().map(([, from]) => from);
    await expect(new Set(before).size).toBe(before.length);
  },
};

export const OlderFails: Story = {
  name: '更早的读不到：说原因，已显示的留着，再滚也不自己重试；点重试接着读',
  parameters: { world: sessionWorld(turns(), held) },
  play: async ({ canvasElement }) => {
    const { session, pane, tasks } = await opened(canvasElement);
    await letGo();
    await session.findByText(`第 ${TURNS} 个任务`, undefined, LONG);
    await waitFor(() => expect(server.responseHeld(CALL)).toBe(true), LONG);
    server.releaseResponse(CALL, { status: 503, code: 'device_offline', message: '设备不在线' });
    const said = await session.findByRole('alert', undefined, LONG);
    await expect(said).toHaveTextContent(/^读不到更早的内容：.+重试$/);
    await expect(tasks()).toHaveLength(5);

    // It would work now: nothing asks until the user does.
    delete server.world.answers[CALL];
    const reads = asked().length;
    for (const place of [pane().scrollHeight, 0, 40, 0]) {
      pane().scrollTop = place;
      await frames(6);
    }
    await expect(asked()).toHaveLength(reads);
    await expect(said).toBeInTheDocument();

    await userEvent.click(within(said).getByRole('button', { name: '重试' }));
    await waitFor(() => expect(tasks().length).toBeGreaterThan(5), LONG);
    await expect(session.queryByRole('alert')).toBeNull();
  },
};

export const StreamAway: Story = {
  name: '实时更新一直接不通：最新的消息照样显示',
  parameters: { world: sessionWorld(turns(), { stream: 'connecting' }) },
  play: async ({ canvasElement }) => {
    const { session } = await opened(canvasElement);
    // Well within the 2.5 seconds the page once waited for the push channel.
    await expect(await session.findByText(`第 ${TURNS} 个任务`, undefined, { timeout: 1500 })).toBeVisible();
    await expect(stream.state).toBe('connecting');
  },
};

export const OpenedStepsStay: Story = {
  name: '点开的步骤在同一回合补上更早的内容后仍然开着，那一行不动',
  parameters: { world: sessionWorld(oneTurn(), held) },
  play: async ({ canvasElement }) => {
    const { session, pane, top } = await opened(canvasElement);
    await letGo();
    await letGo();
    // Folded to its last steps the turn leaves room: the 50 before are asked for, and held.
    await session.findByText(/^前面还有 1\d 段/, undefined, LONG);
    await waitFor(() => expect(server.responseHeld(CALL)).toBe(true), LONG);
    await userEvent.click(session.getByRole('button', { name: /^前面还有 1\d 段/ }));
    const group = session.getByText('查第 46 处。').closest<HTMLElement>('.step-group')!;
    await userEvent.click(group.querySelector<HTMLElement>('.step-summary')!);
    const step = () => pane().querySelector<HTMLElement>('[data-anchor="step-138"]')!;
    await expect(step()).toHaveTextContent('46-a.ts');
    await scrollTo(pane(), 0);
    await expect(pane().scrollHeight - pane().clientHeight).toBeGreaterThan(50);
    const before = top(step());

    server.releaseResponse(CALL);
    await expect(await session.findByText('查第 40 处。', undefined, LONG)).toBeInTheDocument();
    await frames();
    await expect(Math.abs(top(step()) - before)).toBeLessThanOrEqual(1);
  },
};
