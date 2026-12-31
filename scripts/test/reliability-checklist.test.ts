import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { RULES, matchChecklist, parseAddedLines, formatChecklist } from '../reliability-checklist.ts';

const ids = (paths: string[], addedLines: Record<string, string[]> = {}, untracked: string[] = []) =>
  matchChecklist({ paths, addedLines, untracked }).map((r) => r.id);

test('R15 covers online components, leaving their tests and docs alone', () => {
  for (const file of [
    'apps/relay/src/admin.ts',
    'landing-design/publish/worker/migrations/next.sql',
    'deploy/hosted/cli.ts',
  ])
    assert.ok(ids([file]).includes('R15'));
  assert.deepEqual(ids(['apps/relay/test/example.ts', 'landing-design/publish/worker/README.md']), []);
});

test('the machine rules have exactly the documented IDs and titles, in order', () => {
  const doc = readFileSync(new URL('../../kb/docs/reliability-checklist.md', import.meta.url), 'utf8');
  assert.deepEqual(RULES.map(({ id, title }) => [id, title]), [...doc.matchAll(/^### (R\d+) · (.+)$/gm)].map((m) => [m[1], m[2]]));
});

test('R1 needs a response/version change and neither companion directory in the diff', () => {
  const p = 'apps/server/src/http/issues.ts';
  assert.deepEqual(ids([p], { [p]: ['return c.json(result);'] }), ['R1']);
  assert.deepEqual(ids([p], { [p]: ['const label = 1;'] }), []);
  for (const companion of ['apps/e2e/src/api.ts', 'apps/web/src/storybook/fake-server/issues.ts'])
    assert.deepEqual(ids([p, companion], { [p]: ['return c.json(result);'] }), []);
  assert.deepEqual(ids(['packages/connection/src/version.ts']), ['R1']);
});

test('R2 only reports untracked source files, never docs or tracked new files', () => {
  assert.deepEqual(ids(['scripts/new.ts']), []);
  assert.deepEqual(ids(['kb/x.ts', 'README.md'], {}, ['kb/x.ts', 'README.md']), []);
  assert.deepEqual(ids(['scripts/new.ts'], {}, ['scripts/new.ts']), ['R2']);
});

test('each content rule matches only the relevant path and added lines', () => {
  const cases: [string, string, string][] = [
    ['R3', 'apps/web/test/foo.test.tsx', 'await sleep(10);'],
    ['R4', 'apps/web/src/features/worktree/MergeDialog.tsx', 'const result = await api.merge();'],
    ['R5', 'apps/web/src/features/session/Send.tsx', "import { delivery } from '../../lib/delivery';"],
    ['R6', 'apps/web/src/features/workbench/Action.tsx', 'return <button>Resume</button>;'],
    ['R7', 'apps/web/src/lib/attention.ts', "return 'Waiting';"],
    ['R8', 'apps/dispatcher/src/agents/transport.ts', 'const p = spawn(command);'],
    ['R9', 'apps/web/src/pages/Other.tsx', 'return wide ? <Panel /> : <Sheet />;'],
    ['R10', 'apps/web/src/lib/size.ts', 'new ResizeObserver(update);'],
    ['R11', 'deploy/install.sh', 'echo done'],
    ['R12', 'packages/sessions/src/idle.ts', 'stop(session);'],
    ['R13', 'apps/dispatcher/src/dispatcher.ts', "process.on('SIGTERM', shutdown);"],
  ];
  for (const [id, path, line] of cases) assert.ok(ids([path], { [path]: [line] }).includes(id), id);
  assert.deepEqual(ids(['kb/note.md'], { 'kb/note.md': cases.map((c) => c[2]) }), []);
  assert.deepEqual(ids(['scripts/test/noop.test.ts'], { 'scripts/test/noop.test.ts': ['assert.equal(1, 1);'] }), []);
});

test('parse added lines preserves plus-prefixed source and quoted Unicode paths, ignores removed/context lines', () => {
  assert.deepEqual(parseAddedLines('diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-old\n context\n+++value\n+new\ndiff --git a/x b/x\n+++ "b/中文 x.ts"\n@@ -0,0 +1 @@\n+hello\n'), {
    'a.ts': ['++value', 'new'], '中文 x.ts': ['hello'],
  });
});

test('output gives reasons and a pointer; no matches says so', () => {
  const out = formatChecklist(matchChecklist({ paths: ['deploy/install.sh'] }));
  assert.match(out, /R11.*发布和安装/);
  assert.match(out, /deploy\/install.sh/);
  assert.ok(out.endsWith('kb/docs/reliability-checklist.md'));
  assert.match(formatChecklist([]), /没有命中\n.*要不要写复盘：kb\/docs\/reliability-checklist.md$/);
});

test('awaiting close during cleanup alone does not imply an immediate peer-state assertion', () => {
  const path = 'apps/dispatcher/test/session-env.test.ts';
  assert.deepEqual(ids([path], { [path]: ['await rpc.close();'] }), []);
});

test('R3 catches synchronous process calls in tests, but not imports or production code', () => {
  const path = 'apps/cli/test/admin/fake-database.test.ts';
  for (const call of ['spawnSync', 'execFileSync']) {
    const line = `const result = ${call}('node', ['fixture.mjs']);`;
    assert.deepEqual(ids([path], { [path]: [line] }), ['R3']);
    assert.deepEqual(ids(['scripts/run.ts'], { 'scripts/run.ts': [line] }), []);
    assert.deepEqual(ids([path], { [path]: [`import { ${call} } from 'node:child_process';`] }), []);
  }
});

test('R3 catches immediate visibility assertions after findBy in tests and stories', () => {
  for (const path of ['apps/web/test/menu.test.tsx', 'apps/web/src/pages/Other.stories.tsx']) {
    for (const line of [
      'await expect(await canvas.findByText(/9 tests passed/)).toBeVisible();',
      "await expect(await within(document.body).findByRole('dialog', { name: 'b-groups.html' })).toBeVisible();",
    ])
      assert.deepEqual(ids([path], { [path]: [line] }), ['R3']);
  }
});

test('R3 keeps visibility hints scoped to immediate assertions in the same test or story', () => {
  const path = 'apps/web/src/pages/Other.stories.tsx';
  const risky = 'await expect(await canvas.findByText("ready")).toBeVisible();';
  for (const line of [
    'await shown(await canvas.findByText("ready"));',
    'await waitFor(() => expect(element).toBeVisible());',
    'await expect(await canvas.findByText("ready")).toBeInTheDocument();',
    'const element = await canvas.findByText("ready");',
    'spawnSync("node", []);',
  ])
    assert.deepEqual(ids([path], { [path]: [line] }), []);
  const source = 'apps/web/src/lib/example.ts';
  assert.deepEqual(ids([source], { [source]: [risky] }), []);
  assert.deepEqual(ids([path, source], { [source]: [risky] }), []);
  assert.deepEqual(ids([path]), []);
});

test('R14 fires on the sessions package write paths, replica, device side and their migrations, and on nothing around them', () => {
  const has = (path: string, line?: string) => ids([path], line === undefined ? {} : { [path]: [line] }).includes('R14');
  // Writes of the four tables count in the files that write them, other lines of those files do not.
  for (const file of ['store', 'ingest', 'attribution', 'context', 'end', 'control', 'input']) {
    assert.ok(has(`packages/sessions/src/${file}.ts`, 'tx.update(asSessions).set({ status });'), file);
    assert.ok(has(`packages/sessions/src/${file}.ts`, "sql`DELETE FROM as_outbox`"), file);
    assert.ok(!has(`packages/sessions/src/${file}.ts`, 'const total = 1;'), file);
  }
  // Tables, triggers, the replica and the device side count by path.
  for (const path of [
    'packages/sessions/src/schema.ts',
    'packages/sessions/src/device/schema.ts',
    'packages/sessions/src/device/sync.ts',
    'packages/sessions/src/remote/proxy.ts',
    'packages/sessions/drizzle/20261209020802_device_store/migration.sql',
    'apps/dispatcher/src/local-runner.ts',
    'apps/dispatcher/src/device-sessions.ts',
    'apps/dispatcher/src/session-store.ts',
    'apps/server/src/domain/agent-sessions.ts',
  ])
    assert.ok(has(path), path);
  // A Server migration only when it is about the replica or the commands.
  const migration = 'apps/server/drizzle/20261209054930_sessions_replica/migration.sql';
  assert.ok(has(migration, 'CREATE TABLE as_replica_items (id text);'));
  assert.ok(has(migration, 'ALTER TABLE as_commands ADD COLUMN x text;'));
  assert.ok(!has(migration, 'ALTER TABLE issues ADD COLUMN x text;'));
  assert.ok(!has(migration));
  // Not the other files of the package, its tests, other Server domains, or documents.
  assert.ok(!has('packages/sessions/src/turn.ts', 'tx.update(asSessions);'));
  assert.ok(!has('packages/sessions/test/store.test.ts', 'tx.update(asSessions);'));
  assert.ok(!has('apps/server/src/domain/issues.ts', 'as_replica_items'));
  assert.ok(!has('apps/dispatcher/src/dispatcher.ts', 'asSessions'));
  assert.deepEqual(ids(['packages/sessions/src/remote/AGENTS.md', 'kb/plans/x.md'], {}), []);
});
