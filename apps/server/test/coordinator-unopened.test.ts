import { crdArtifacts } from '@vibench/coordinator';
import type { CoordinatorUpdatedEvent } from '@vibench/http';
import { expect, it } from '@vibench/test-kit';
import { and, eq } from 'drizzle-orm';
import { coordinatorProject } from './support/coordinator.ts';
import { fullOverview } from './support/overview.ts';
import { reviewing } from './support/reviews.ts';
import { waitFor } from './support/wait.ts';

// Which files submitted for the user they have not opened (kb/plans/2026-12-25-unreviewed-artifacts), through the
// Server's routes. Which files count is tested in packages/coordinator/test/unopened.test.ts, the check that tells the
// Router of them in file-check.test.ts there.

async function setup() {
  const env = await coordinatorProject();
  const t = await reviewing(env);
  const { server } = env;
  const updates: CoordinatorUpdatedEvent[] = [];
  server.runtime.bus.subscribe((event) => {
    if (event.type === 'coordinator.updated' && event.summary.id === t.id) updates.push(event);
  });
  const open = (n: number | string, version: number | string) =>
    server.api.put(`${t.path}/artifacts/${n}/versions/${version}/opened`, {});
  const unopened = async () =>
    (await fullOverview(server.api, t.path)).body.artifacts
      .filter((file) => file.unopened)
      .map(({ n, version }) => `A${n}-${version}`);
  const openedAt = (n: number, version: number) =>
    server.runtime.db
      .select({ at: crdArtifacts.openedAt })
      .from(crdArtifacts)
      .where(and(eq(crdArtifacts.coordinatorId, t.id), eq(crdArtifacts.n, n), eq(crdArtifacts.version, version)))
      .get()!.at;
  return { ...env, ...t, updates, open, unopened, openedAt };
}

it('a version is opened once: the page reads it, every page is told, and opening it again changes nothing', async () => {
  const { server, submit, updates, open, unopened, openedAt } = await setup();
  await submit('notes.md');
  await submit('draft.md', { for_user: '按钮的文字' });
  expect(await unopened()).toEqual(['A2-1']);

  updates.length = 0;
  expect(await open(2, 1)).toMatchObject({ status: 200, body: {} });
  await waitFor(() => updates.length > 0, 'the pages are told');
  expect(await unopened()).toEqual([]);
  const at = openedAt(2, 1);
  expect(at).not.toBeNull();

  server.clock.advance(1_000);
  expect(await open(2, 1)).toMatchObject({ status: 200, body: {} });
  expect(openedAt(2, 1)).toBe(at);

  // A new version starts unopened, and opening an old one says nothing of it.
  await submit('draft.md', { for_user: '按钮的文字' });
  await submit('draft.md', { for_user: '按钮的文字' });
  expect(await unopened()).toEqual(['A2-3']);
  expect((await open(2, 2)).status).toBe(200);
  expect(await unopened()).toEqual(['A2-3']);
});

it('refuses a version that is not there', async () => {
  const { server, submit, open } = await setup();
  await submit('draft.md', { for_user: '按钮的文字' });
  const missing = { status: 404, body: { error: { code: 'not_found' } } };
  expect(await open(1, 2)).toMatchObject(missing);
  expect(await open(2, 1)).toMatchObject(missing);
  expect(await server.api.put('/api/coordinators/crd_missing/artifacts/1/versions/1/opened', {})).toMatchObject(
    missing,
  );
  expect(await open('A1', 1)).toMatchObject({ status: 400, body: { error: { code: 'invalid_request' } } });
});
