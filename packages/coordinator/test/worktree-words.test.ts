import { configureAdvisor } from './support/advisor.ts';
import { expect, it } from '@vibench/test-kit';
import {
  WORKTREE_GUIDANCE,
  type WorktreeParty,
  type WorktreeRefusal,
  worktreeRefusalText,
  worktreeRemoving,
  worktreeStands,
} from '@vibench/prompts';
import type { LocalCommandPayload } from '@vibench/sessions';
import { clockRecordText } from '../src/composer/clocks.ts';
import type { EntryRow } from '../src/schema.ts';
import type { ClockRecordContent } from '../src/types.ts';
import { currentSession } from '../src/workers/sessions.ts';
import { worktreeWorld } from './support/worktree-world.ts';

// Every text about worktrees the Router and the Workers get, verbatim, as test/messages.test.ts does for the others:
// `VIBENCH_UPDATE_SNAPSHOTS=1 pnpm test test/worktree-words.test.ts`, then read the diff.

const snapshot = (name: string) => `./messages/${name}`;
const block = (title: string, text: string) => `### ${title}\n${text}`;

it('what the Router and the Workers are told of worktrees when they start, and their tools', async () => {
  const { w, id, openWorker, start } = await worktreeWorld();
  configureAdvisor(w, id);
  await openWorker('coder', { new_worktree: 'export-page' });
  await openWorker('checker', { worktree: 'export-page', role: 'advisor' });
  await openWorker('free');
  const router = w.runner.of('start', w.current(id))[0]!.payload as LocalCommandPayload<'session.start'>;
  expect(router.systemPrompt).toContain(`\n\n${WORKTREE_GUIDANCE}\n\n`);
  /** The paragraphs that speak of worktrees, of a prompt that has much else. */
  const about = (prompt = '') =>
    prompt
      .split('\n\n')
      .filter((paragraph) => paragraph.includes('worktree'))
      .join('\n\n');
  const texts = [
    block('Router', about(router.systemPrompt)),
    block('Worker opened in one', about(start('coder').systemAppend)),
    block('Worker that changes nothing, opened in one', about(start('checker').systemAppend)),
    block('Worker in the project directory', about(start('free').systemAppend)),
  ];
  await expect(`${texts.join('\n\n')}\n`).toMatchFileSnapshot(snapshot('worktree-prompts.txt'));
  const { sessionId } = currentSession(w.db, id, 'free')!;
  const tools = w.coordinators
    .toolsFor({ coordinatorId: id, sessionId })
    .filter(({ name }) => name.endsWith('_worktree'));
  await expect(`${JSON.stringify(tools, null, 2)}\n`).toMatchFileSnapshot(snapshot('worktree-tools-worker.json'));
});

it('what the tools and reads return', async () => {
  const { w, git, open, call } = await worktreeWorld();
  const said: string[] = [];
  const say = async (tool: string, args: unknown, who: { of?: string; as?: string } = {}) => {
    const result = await call(tool, args, who);
    w.clock.advance(60_000);
    const by = who.as ? `Worker ${who.as}` : 'Router';
    said.push(block(`${by}: ${tool} ${JSON.stringify(args)}`, result.ok ? result.text : `(rejected) ${result.reason}`));
  };
  const task = { title: 'Export page', content: 'The page that exports.' };
  await say('open_worker', {
    name: 'coder',
    message: 'go',
    new_worktree: 'export-page',
    new_task_title: task.title,
    new_task_content: task.content,
  });
  await say('open_worker', { name: 'checker', message: 'go', worktree: 'export-page' });
  git.work('vibench/export-page', { ahead: 3, dirty: 1 });
  const second = await open('Second');
  await call('open_worker', { name: 'importer', message: 'go' }, { of: second });
  await say('create_worktree', { name: 'import-page' }, { of: second, as: 'importer' });
  await say('use_worktree', { name: 'export-page' }, { of: second, as: 'importer' });
  await say('create_worktree', { name: 'import-page' });
  await say('create_worktree', { name: 'export-page' }, { as: 'coder' });
  git.add('/code/app-t160', 't160-page', { ahead: 1 });
  await say('create_worktree', { name: 'old-page', existing: { path: '/code/app-t160', branch: 't160-page' } });
  await say('list', { what: 'worktrees' });
  await say('read', { id: 'T1' });
  await say('remove_worktree', { name: 'old-page' });
  await say('remove_worktree', { name: 'export-page' });
  await say('archive_worker', { name: 'checker' });
  await call('use_worktree', { name: 'old-page' }, { of: second, as: 'importer' });
  await call('create_worktree', { name: 'notes' });
  git.work('vibench/notes', { tmp: true });
  await say('remove_worktree', { name: 'notes' });
  await say('list', { what: 'worktrees', archived: true });
  said.push(block('removal in progress', worktreeRemoving('export-page')));
  await expect(`${said.join('\n\n')}\n`).toMatchFileSnapshot(snapshot('worktree-replies.txt'));
});

it('what the system says of worktrees by itself', async () => {
  const at = '2026-12-25T08:00:00.000Z';
  const record = (content: ClockRecordContent) =>
    block(content.event, clockRecordText({ kind: 'system.event', at, content } as unknown as EntryRow)!);
  const one = { name: 'export-page', path: '/vb/worktrees/app/export-page', branch: 'vibench/export-page' };
  const since = '2026-12-18T07:00:00.000Z';
  const seen = { exists: true, branchExists: true, ahead: 0, dirty: 0, integrated: true };
  const texts = [
    record({ event: 'worktree_recycled', ...one, target: 'master', branchDeleted: true, preservedPath: null, since }),
    record({
      event: 'worktree_recycled',
      ...one,
      target: 'master',
      branchDeleted: true,
      preservedPath: '/work/app/tmp/2026-12-25-export-page',
      since: '2026-12-25T06:00:00.000Z',
    }),
    record({
      event: 'worktree_idle',
      madeBy: { id: 'other', title: 'First' },
      ...one,
      target: 'master',
      seen: { ...seen, ahead: 3, dirty: 2, integrated: false },
      since,
    }),
    record({
      event: 'worktree_idle',
      ...one,
      target: 'master',
      seen: { ...seen, exists: false, dirty: null, ahead: 1, integrated: false },
      since,
    }),
    record({
      event: 'worktree_restore_failed',
      name: one.name,
      path: one.path,
      workers: ['checker', 'coder'],
      problem: 'path is occupied: /vb/worktrees/app/export-page',
    }),
  ];
  await expect(`${texts.join('\n\n')}\n`).toMatchFileSnapshot(snapshot('worktree-records.txt'));
});

it('every reason a worktree is refused', async () => {
  const mine: WorktreeParty = { who: 'coder', coordinator: null };
  const other: WorktreeParty = { who: 'router', coordinator: { id: 'crd_2', title: 'Second' } };
  const name = 'export-page';
  const path = '/vb/worktrees/app/export-page';
  const all: WorktreeRefusal[] = [
    { kind: 'worktree_unavailable' },
    { kind: 'worktree_repo' },
    { kind: 'worktree_repo_place' },
    { kind: 'worktree_name' },
    { kind: 'worktree_place' },
    { kind: 'worktree_project_dir' },
    { kind: 'worktree_relative' },
    { kind: 'worktree_exists', name, madeBy: mine, caller: 'worker' },
    { kind: 'worktree_exists', name, madeBy: other, caller: 'router' },
    { kind: 'worktree_unknown', name, caller: 'router' },
    { kind: 'worktree_unknown', name, caller: 'worker' },
    { kind: 'worktree_recycled', name, caller: 'router' },
    { kind: 'worktree_recycled', name, caller: 'worker' },
    { kind: 'worktree_missing', name, path, caller: 'router' },
    { kind: 'worktree_removing', name },
    { kind: 'worktree_removed', name },
    { kind: 'worktree_taken', path, name: 'other-page' },
    { kind: 'worktree_not_there', path },
    {
      kind: 'worktree_in_use',
      name,
      by: [
        { ...mine, opened: true },
        { who: 'checker', coordinator: other.coordinator, opened: false },
      ],
    },
    { kind: 'worktree_dirty', name, files: ' M src/page.ts\n?? notes.txt' },
    { kind: 'worktree_failed', action: 'make', name, problem: 'target branch does not exist: gone' },
    { kind: 'worktree_failed', action: 'remove', name, problem: 'the device disconnected', unanswered: true },
  ];
  const texts = [
    ...all.map((reason) => block(reason.kind, worktreeRefusalText(reason))),
    block('after a refusal of open_worker', worktreeStands(name)),
  ];
  await expect(`${texts.join('\n\n')}\n`).toMatchFileSnapshot(snapshot('worktree-refusals.txt'));
});
