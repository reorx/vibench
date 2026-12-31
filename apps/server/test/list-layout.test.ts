import { expect, it } from '@vibench/test-kit';
import { ListLayoutService } from '../src/domain/list-layout.ts';
import { listLayouts, users } from '../src/db/schema.ts';
import { createProject } from './support/harness.ts';
import { coordinatorProject } from './support/coordinator.ts';

const PATH = '/api/deck/layout';

async function open() {
  const { server, project } = await coordinatorProject();
  const a = project.id;
  const b = (await createProject(server, '/projects/b')).id;
  return { server, a, b, get: async () => (await server.api.get(PATH)).body };
}

it('首次读取前也记项目出现的顺序，最早的会话结束不换位，未开会话的新项目补在最后', async () => {
  const { server, a, b, get } = await open();
  const { coordinator, db } = server.runtime;
  const { id: user } = db.select().from(users).get()!;
  const first = await coordinator.create(a, user);
  await coordinator.create(b, user);
  await coordinator.create(a, user);
  coordinator.lifecycle(first, 'end', user);
  expect(await get()).toMatchObject({ pinned: [], projects: [b, a] });
  const c = (await createProject(server, '/projects/c')).id;
  const d = (await createProject(server, '/projects/d')).id;
  expect((await get()).projects).toEqual([b, a, c, d]);
  expect((await server.anonymous().get(PATH)).status).toBe(401);
});

it('只在项目出现和离开时给每个账号推它自己的顺序，最后一个结束就删除排位', async () => {
  const { server, a, b } = await open();
  const { db, bus, coordinator } = server.runtime;
  const mine = db.select().from(users).get()!;
  db.insert(users)
    .values({ ...mine, id: 'other', username: 'other' })
    .run();
  const layout = new ListLayoutService(db, server.clock.now, bus);
  const c = (await createProject(server, '/projects/c')).id;
  layout.save(mine.id, { projects: [a, b], pinned: ['mine'] });
  layout.save('other', { projects: [b, a] });
  const collect = (user: string) => {
    const orders: string[][] = [];
    bus.subscribe((event) => {
      if (event.type === 'deck.layout.updated') orders.push(event.layout.projects);
    }, user);
    return orders;
  };
  const own = collect(mine.id);
  const other = collect('other');
  const first = await coordinator.create(c, mine.id);
  const second = await coordinator.create(c, mine.id);
  coordinator.lifecycle(first, 'end', mine.id);
  coordinator.lifecycle(second, 'end', mine.id);
  expect(own).toEqual([
    [c, a, b],
    [a, b, c],
  ]);
  expect(other).toEqual([
    [c, b, a],
    [b, a, c],
  ]);
  for (const row of db.select().from(listLayouts).all()) expect(row.projects).not.toContain(c);
  expect(layout.get(mine.id).pinned).toEqual(['mine']);
  expect(layout.get('other').pinned).toEqual([]);
});

it('只改一半时另一半不动，保存后推送整份给自己的连接，两个账号互不影响', async () => {
  const { server, a, b, get } = await open();
  const { db, bus } = server.runtime;
  const mine = db.select().from(users).get()!;
  db.insert(users)
    .values({ ...mine, id: 'other', username: 'other' })
    .run();
  const own: unknown[] = [];
  const others: unknown[] = [];
  bus.subscribe((event) => own.push(event), mine.id);
  bus.subscribe((event) => others.push(event), 'other');

  const placed = await server.api.put(PATH, { projects: [b, a] });
  expect(placed.body).toMatchObject({ pinned: [], projects: [b, a] });
  const pinned = await server.api.put(PATH, { pinned: ['crd_2', 'crd_1'] });
  expect(pinned.body).toMatchObject({ pinned: ['crd_2', 'crd_1'], projects: [b, a] });
  expect(await get()).toEqual(pinned.body);
  expect(own).toEqual([placed, pinned].map(({ body }) => ({ type: 'deck.layout.updated', layout: body })));
  expect(others).toEqual([]);

  const service = new ListLayoutService(db, server.clock.now, bus);
  expect(service.get('other').pinned).toEqual([]);
  service.save('other', { projects: [a, b] });
  expect(await get()).toEqual(pinned.body);
});

it.each([
  ['一个字段都没有', {}],
  ['重复的 ID', { pinned: ['x', 'x'] }],
  ['不认识的字段', { pinned: [], width: 3 }],
])('%s：回 400，不保存', async (_name, body) => {
  const { server, get } = await open();
  const before = await get();
  expect((await server.api.put(PATH, body)).status).toBe(400);
  expect(await get()).toEqual(before);
});
