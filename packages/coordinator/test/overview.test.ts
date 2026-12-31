import { configureAdvisor } from './support/advisor.ts';
import { it, expect } from '@vibench/test-kit';
import { scripted, seam } from './support/world.ts';
import { currentSession } from '../src/workers/sessions.ts';
import { crdRouterSessions } from '../src/schema.ts';
import { routerBrief } from '../src/composer/brief.ts';
import { makeCtx } from '../src/context.ts';
import type { OverviewCard } from '../src/types.ts';
import { overviewMaterials } from '@vibench/prompts';

it('advertises plain text and preserves order instructions even when the model returns arrays and parenthesized sources', async () => {
  const { w, id, say, call, card } = await start();
  await say('/overview');
  expect(w.batches(id).at(-1)!.text).toContain('Keep the previous order');
  const tool = w.coordinators.routerTools().find((t) => t.name === 'write_overview')!;
  expect(tool.inputSchema).toMatchObject({
    properties: { lines: { type: 'string' }, waiting: { type: 'string' }, highlight: { type: 'string' } },
  });
  expect(call('write_overview', { lines: ['支付：待核对（E:1）', '  T1-T2'], waiting: ['T1：请确认（E:1）'] }).ok).toBe(
    true,
  );
  expect(card().lines[0]?.now).toEqual({ text: '待核对', refs: ['E:1'] });
  expect(card().waiting[0]?.text).toBe('请确认');
});

it('bounds materials even with a long previous line and preserves all 140 Task IDs', () => {
  const finished = Array.from({ length: 140 }, (_, i) => ({ id: 'T' + (i + 1), detail: '字'.repeat(300) }));
  const text = overviewMaterials({
    goal: [],
    first: [],
    previous: [{ id: 'A'.repeat(21000), detail: '' }],
    unplaced: [],
    active: [],
    finished,
    open: [],
    decisions: [],
    workers: [],
  });
  expect(Array.from(text).length).toBeLessThanOrEqual(20000);
  for (const { id } of finished) expect(text.includes(id)).toBe(true);
});
const write = 'write_overview',
  get = 'get_overview_materials';
async function start() {
  const w = await scripted(),
    id = w.create();
  w.say(id, 'begin');
  await w.settle();
  const call = (tool: string, args: unknown = {}) => w.call(w.router.sent.at(-1)!, tool, args);
  const say = async (text: string, reply = 'ready') => {
    w.router.play({ end: { replied: reply } });
    await w.settle();
    w.say(id, text);
    await w.settle();
  };
  for (const title of ['Alpha', 'Beta']) expect(call('create_task', { title, content: 'scope' }).ok).toBe(true);
  return {
    w,
    id,
    call,
    say,
    card: () =>
      w.thread(id).findLast((r) => r.content.overview && r.kind === 'router.call')?.content.overview as OverviewCard,
  };
}
for (const lines of ['A\n T1', 'A\n T1 T2\nB\n T2', 'unstructured'])
  for (const good of [true, false])
    it('saves, returns once and handles ' + JSON.stringify(lines) + ' correction ' + good, async () => {
      const { w, id, call, say, card } = await start();
      await say('/overview');
      expect(call(write, { lines, highlight: 'focus E:1', waiting: 'T1: decide T2 Q999' })).toMatchObject({
        ok: true,
        text: expect.stringContaining('T2'),
      });
      expect(card().returned).toBe(true);
      expect(card().tasks).toEqual([1, 2].map((n) => ({ n, status: 'todo', workers: [] })));
      expect(card().highlight).toEqual({ text: 'focus', refs: ['E:1'] });
      expect(card().waiting[0]).toEqual({ text: 'decide T2 Q999', tasks: [1], refs: ['T2'] });
      const patch = good ? (lines === 'unstructured' ? 'A\n T1 T2' : 'B\n T2') : 'bad';
      expect(call(write, { lines: patch }).ok).toBe(true);
      expect(card().returned).toBeUndefined();
      expect(card().highlight?.text).toBe('focus');
      expect(card().unplaced).toEqual(good || lines.includes('T2') ? [] : lines.includes('T1') ? [2] : [1, 2]);
      if (!good && lines === 'unstructured') expect(card().raw).toContain('unstructured');
      expect(card().lines.flatMap((l) => l.rows.flatMap((r) => r.tasks))).toEqual(
        good || lines.includes('T2') ? [1, 2] : lines.includes('T1') ? [1] : [],
      );
      const seq = w.coordinators.overviewCard(id).previous!.seq;
      expect(call(write, { lines: 'A' }).ok).toBe(true);
      expect(w.coordinators.overviewCard(id).previous!.seq).toBe(seq);
    });
it('gates writes, keeps text, snapshots references, rewrites and includes previous groups and new tasks', async () => {
  const { w, id, call, say, card } = await start();
  expect(call(write, { lines: 'A' }).ok).toBe(false);
  expect(call(get).ok).toBe(false);
  expect(call('read', { id: '/overview' }).ok).toBe(false);
  await say('/overview focus');
  expect(w.batches(id).at(-1)!.text).toContain('get_overview_materials');
  expect(call(write, { lines: '  ' }).ok).toBe(false);
  expect(call(write, { lines: 'A\n T1' }).ok).toBe(true);
  expect(call(write, { highlight: 'new', lines: ['Release', ' T1 T2', ' pending docs'], extra: true }).ok).toBe(true);
  expect(card().lines.map((l) => l.name)).toEqual(['Release']);
  expect(call('create_task', { title: 'new task', content: 'more' }).ok).toBe(true);
  await say('/overview');
  expect(call(get)).toMatchObject({
    ok: true,
    text: expect.stringMatching(/Release[\s\S]*pending docs[\s\S]*Unplaced[\s\S]*T3/),
  });
  expect(call('read', { id: '/overview' })).toMatchObject({
    ok: true,
    text: expect.stringMatching(/Release[\s\S]*T1.*todo.*todo/),
  });
});
it('switches legacy sessions once, filters history and keeps Recap anchored', async () => {
  const { w, id, call, say } = await start();
  w.db.update(crdRouterSessions).set({ overviewTools: false }).run();
  await say('/overview');
  expect(w.router.sent.at(-1)!.via).toBe('replace');
  expect(call(get).ok).toBe(true);
  expect(call(write, { lines: 'Group\n T1 T2', highlight: 'headline' }).ok).toBe(true);
  await say('/recap', 'overview-finished');
  expect(w.router.sent.at(-1)!.via).toBe('deliver');
  expect(w.coordinators.recap(id).last?.text).toBe('begin');
  const material = call('get_recap_materials');
  expect(material.ok && material.text).not.toMatch(/overview-finished|\/overview/);
  expect(routerBrief(makeCtx(w.host), w.db, w.coordinator(id))).not.toMatch(
    /overview-finished|\/overview|write_overview|get_overview_materials/,
  );
});
it('snapshots cited flags and links only references, not every assigned Task', async () => {
  const { call, say, card, w: world, id: coordinator } = await start();
  expect(call('open_flag', { title: 'Confirm limits', impact: 'Payment', blocking: true, links: ['T1'] }).ok).toBe(
    true,
  );
  await say('/overview');
  expect(call(get).ok).toBe(true);
  expect(world.thread(coordinator).at(-1)!.links).not.toContain('T1');
  expect(call(write, { lines: 'Release\n T1 T2', highlight: 'Confirm F1 E:1' }).ok).toBe(true);
  expect(card().cited).toEqual({ F1: 'open' });
  expect(world.thread(coordinator).at(-1)!.links).toEqual(['F1', 'E:1']);
});
it('never gives Workers the tools or read access', async () => {
  const w = await seam(),
    id = w.create();
  configureAdvisor(w, id);
  w.say(id, '/overview');
  await w.settle();
  await w.started(id);
  expect(w.call(id, write, { lines: 'Docs\n Outline' }).ok).toBe(true);
  expect(w.call(id, 'open_worker', { name: 'guide', role: 'advisor', message: 'help' }).ok).toBe(true);
  const sessionId = currentSession(w.db, id, 'guide')!.sessionId;
  await w.started(id, { sessionId });
  expect(w.coordinators.toolsFor({ coordinatorId: id, sessionId }).map((t) => t.name)).not.toContain(write);
  expect(w.call(id, 'read', { id: '/overview' }, sessionId)).toMatchObject({
    ok: false,
    reason: expect.stringMatching(/Unavailable/),
  });
});
