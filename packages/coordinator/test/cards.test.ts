import { expect, it } from '@vibench/test-kit';
import { scripted } from './support/world.ts';

// Every Recap and Overview written in a Coordinator (kb/plans/2026-12-25-recap-overview-panel/index.md「Server」).

const MINUTE = 60_000;

async function start() {
  const w = await scripted();
  const id = w.create();
  w.say(id, 'begin');
  await w.settle();
  const call = (tool: string, args: unknown = {}) => w.call(w.router.sent.at(-1)!, tool, args);
  /** The Router ends its turn; what the user says next is its next batch, a minute later. */
  const say = async (...texts: string[]) => {
    w.router.play({ end: { replied: 'ready' } });
    await w.settle();
    await w.tick(MINUTE);
    for (const text of texts) w.say(id, text);
    await w.settle();
  };
  const lastCall = () => w.thread(id).findLast((entry) => entry.kind === 'router.call')!;
  const recap = async (headline: string) => {
    expect(call('get_recap_materials').ok).toBe(true);
    await w.tick(MINUTE);
    expect(call('write_recap', { headline, outcome: { text: 'done', refs: ['E:1'] } }).ok).toBe(true);
    return lastCall();
  };
  const overview = async (args: { lines: string; highlight?: string }) => {
    await w.tick(MINUTE);
    expect(call('write_overview', args).ok).toBe(true);
    return lastCall();
  };
  const cards = (kind: 'recap' | 'overview', of = id) => w.coordinators.cards(of, kind);
  const heads = (kind: 'recap' | 'overview') => cards(kind).map(({ headline }) => headline);
  const said = (text: string) => w.thread(id).findLast((entry) => entry.content.text === text)!;
  return { w, id, call, say, recap, overview, cards, heads, said };
}

it('Recap：最新的在前，时间是 /recap 那条的，编号是写成的那一条；已结束的也能读', async () => {
  const t = await start();
  expect(t.cards('recap')).toEqual([]);
  await t.say('/recap');
  const first = await t.recap('first');
  const asked = t.said('/recap').at;
  await t.say('/recap', '/recap 只说等我的');
  const second = await t.recap('**second**');
  expect(second.at).not.toBe(t.said('/recap 只说等我的').at);
  const all = [
    { seq: second.seq, at: t.said('/recap 只说等我的').at, headline: '**second**' },
    { seq: first.seq, at: asked, headline: 'first' },
  ];
  expect(t.cards('recap')).toEqual(all);
  expect(t.cards('overview')).toEqual([]);
  t.w.coordinators.end(t.id);
  expect(t.cards('recap')).toEqual(all);
});

it('被拒的、没写成的、取消的都不在', async () => {
  const t = await start();
  await t.say('/recap');
  // Refused: nothing was read for it.
  expect(t.call('write_recap', { headline: 'refused' }).ok).toBe(false);
  // Replied without writing one.
  await t.say('/recap');
  const written = await t.recap('written');
  // Refused: one is written already.
  expect(t.call('write_recap', { headline: 'again' }).ok).toBe(false);
  const cancelled = t.w.say(t.id, '/recap 不要了');
  t.w.coordinators.cancelMessage(t.id, cancelled);
  await t.say('go on');
  expect(t.cards('recap')).toEqual([expect.objectContaining({ seq: written.seq, headline: 'written' })]);
});

it('别的 Coordinator 的不混进来', async () => {
  const t = await start();
  await t.say('/recap');
  await t.recap('mine');
  expect(t.cards('recap', t.w.create())).toEqual([]);
});

it('Overview：时间是写成的；同一批写了两遍只有后一遍；没写最值得注意的就列各条线的名字，认不出线时取原文第一行', async () => {
  const t = await start();
  // Before there is any Task every line is taken as written.
  await t.say('/overview');
  const lines = await t.overview({ lines: '落地页\n 改文案\n分发\n 选装法' });
  for (const title of ['A', 'B']) expect(t.call('create_task', { title, content: 'scope' }).ok).toBe(true);
  await t.say('/overview');
  const said = await t.overview({ lines: '落地页\n T1 T2', highlight: '只差你看一眼（E:1）' });
  await t.say('/overview');
  await t.overview({ lines: '\n  第一行  \n第二行' });
  const raw = await t.overview({ lines: '还是认不出' });
  expect(t.cards('overview')).toEqual([
    { seq: raw.seq, at: raw.at, headline: '第一行' },
    { seq: said.seq, at: said.at, headline: '只差你看一眼' },
    { seq: lines.seq, at: lines.at, headline: '落地页、分发' },
  ]);
});

it('被退回补写的 Overview：回合还在进行时不在，回合结束了照列', async () => {
  const t = await start();
  for (const title of ['A', 'B']) expect(t.call('create_task', { title, content: 'scope' }).ok).toBe(true);
  await t.say('/overview');
  await t.overview({ lines: '甲\n T1' });
  expect(t.heads('overview')).toEqual([]);
  await t.say('next');
  expect(t.heads('overview')).toEqual(['甲']);
  await t.say('/overview');
  await t.overview({ lines: '乙\n T1' });
  expect(t.heads('overview')).toEqual(['甲']);
  await t.overview({ lines: '丙\n T2' });
  expect(t.heads('overview')).toEqual(['乙、丙', '甲']);
});
