import type { CoordinatorCardsResponse } from '@vibench/http';
import { expect, it } from '@vibench/test-kit';
import { coordinatorProject, started } from './support/coordinator.ts';

// GET /api/coordinators/:id/cards (API 205). What is in the list is packages/coordinator/test/cards.test.ts's.

const denied = (code: string, status: number) => ({ status, body: { error: { code } } });

it('列出写成的 Recap 或 Overview，已结束的也能读；别的 kind、不存在的和没登录的被拒', async () => {
  const { server, dispatcher, project, user, host, coordinators } = await coordinatorProject();
  const id = await host.create(project.id, user);
  const cards = `/api/coordinators/${id}/cards`;
  await server.api.post(`/api/coordinators/${id}/messages`, { text: '/recap' });
  const { sessionId } = (await dispatcher.waitForCommand('session.start')).payload;
  await started(dispatcher, sessionId);
  const caller = { coordinatorId: id, sessionId };
  expect(coordinators.callTool(caller, 'get_recap_materials', {})).toMatchObject({ ok: true });
  expect(coordinators.callTool(caller, 'write_recap', { headline: '都做完了' })).toMatchObject({ ok: true });

  const [asked, , written] = coordinators.thread(id);
  const listed = { status: 200, body: { cards: [{ seq: written!.seq, at: asked!.at, headline: '都做完了' }] } };
  expect(await server.api.get<CoordinatorCardsResponse>(`${cards}?kind=recap`)).toMatchObject(listed);
  expect(await server.api.get(`${cards}?kind=overview`)).toMatchObject({ status: 200, body: { cards: [] } });
  await server.api.post(`/api/coordinators/${id}/end`, {});
  expect(await server.api.get(`${cards}?kind=recap`)).toMatchObject(listed);

  for (const query of ['', '?kind=', '?kind=review', '?kind=recap&limit=1'])
    expect(await server.api.get(cards + query)).toMatchObject(denied('invalid_request', 400));
  expect(await server.api.get('/api/coordinators/missing/cards?kind=recap')).toMatchObject(denied('not_found', 404));
  expect(await server.anonymous().get(`${cards}?kind=recap`)).toMatchObject(denied('unauthorized', 401));
});
