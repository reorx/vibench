import { crdCoordinators } from '@vibench/coordinator';
import { expect, it } from '@vibench/test-kit';
import { eq } from 'drizzle-orm';
import { coordinatorProject } from './support/coordinator.ts';
import { fullOverview } from './support/overview.ts';

// 一个 Coordinator 自己的 guidelines 的接口（kb/plans/2026-12-24-autopilot/guidelines.md）：收什么、答什么、在工作页的
// 全貌里看得到。改了之后 Coordinator 收到什么在 Coordinator 包里测。

async function setup() {
  const { server, project, host, user, coordinators } = await coordinatorProject();
  const id = await host.create(project.id, user);
  const other = await host.create(project.id, user);
  const path = `/api/coordinators/${id}`;
  const put = (lines: unknown, was: unknown) => server.api.put(`${path}/guidelines`, { lines, was });
  const held = async (of = path) => (await fullOverview(server.api, of)).body.meta.ownGuidelines;
  const events = () =>
    coordinators
      .thread(id, { limit: 1_000 })
      .flatMap(({ content, to, expects }) =>
        content.event === 'guidelines_changed' ? [{ ...content, to, expects }] : [],
      );
  return { server, api: server.api, coordinators, id, other, path, put, held, events };
}

it('整个列表一次交，答复和全貌里是新的，别的 Coordinator 不变', async () => {
  const t = await setup();
  expect(await t.held()).toEqual([]);
  const { preference } = t.coordinators.get(t.id)!;
  const lines = ['  界面改动先给我看截图', '测试怎么跑不用问我\n除非要花钱'];
  expect(await t.put(lines, [])).toMatchObject({
    status: 200,
    body: { rev: expect.any(Number), summary: { id: t.id }, meta: { ownGuidelines: lines } },
  });
  expect(await t.held()).toEqual(lines);
  expect(t.events()).toEqual([
    {
      ...{ event: 'guidelines_changed', by: 'user', lines, to: 'router', expects: 'info' },
      changes: [
        { kind: 'added', n: 1, text: lines[0] },
        { kind: 'added', n: 2, text: lines[1] },
      ],
    },
  ]);
  expect(t.coordinators.get(t.id)!.preference).toEqual(preference);
  expect(await t.held(`/api/coordinators/${t.other}`)).toEqual([]);

  // 和现在一样的什么都不记。
  expect(await t.put(lines, lines)).toMatchObject({ status: 200 });
  expect(t.events()).toHaveLength(1);
  expect(await t.put([], lines)).toMatchObject({ status: 200, body: { meta: { ownGuidelines: [] } } });
  expect(t.server.runtime.db.select().from(crdCoordinators).where(eq(crdCoordinators.id, t.id)).get()).toMatchObject({
    ownGuidelines: null,
  });
});

it('改的时候别处已经改过：409，什么都不写', async () => {
  const t = await setup();
  await t.put(['甲'], []);
  expect(await t.put(['乙'], [])).toMatchObject({
    status: 409,
    body: { error: { code: 'guidelines_changed' } },
  });
  expect(await t.held()).toEqual(['甲']);
  expect(t.events()).toHaveLength(1);
});

it('空的、太多、太长、字段不对的不收；结束之后不能改，重新打开后还在', async () => {
  const t = await setup();
  await t.put(['甲'], []);
  const invalid = { status: 400, body: { error: { code: 'invalid_request' } } };
  expect(await t.put(['甲', ' \n'], ['甲'])).toMatchObject(invalid);
  expect(
    await t.put(
      Array.from({ length: 21 }, (_, i) => `第 ${i + 1} 条`),
      ['甲'],
    ),
  ).toMatchObject(invalid);
  expect(await t.put(['字'.repeat(4_001)], ['甲'])).toMatchObject(invalid);
  expect(await t.api.put(`${t.path}/guidelines`, { lines: ['乙'] })).toMatchObject(invalid);
  expect(await t.api.put(`${t.path}/guidelines`, { lines: '乙', was: ['甲'] })).toMatchObject(invalid);
  expect(await t.api.put(`${t.path}/guidelines`, { lines: ['乙'], was: ['甲'], by: 'me' })).toMatchObject(invalid);

  expect(await t.api.post(`${t.path}/end`)).toMatchObject({ status: 200 });
  expect(await t.put(['乙'], ['甲'])).toMatchObject({ status: 409, body: { error: { code: 'coordinator_ended' } } });
  expect(await t.api.post(`${t.path}/reopen`)).toMatchObject({ status: 200 });
  expect(await t.held()).toEqual(['甲']);
  expect(await t.api.put('/api/coordinators/crd_none/guidelines', { lines: [], was: [] })).toMatchObject({
    status: 404,
  });
});
