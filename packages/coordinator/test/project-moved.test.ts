import { describe, expect, it } from '@vibench/test-kit';
import { crdWorktreeUses } from '../src/schema.ts';
import { currentSession } from '../src/workers/sessions.ts';
import { worktreeRow } from '../src/worktrees/records.ts';
import { DEVICE } from './support/world.ts';
import { worktreeWorld } from './support/worktree-world.ts';
import { WORKTREE_ROOT } from './support/worktrees.ts';

// The folder of a Project was moved on its device, and the host says where it is now
// (kb/plans/2026-12-25-project-management/index.md「换文件夹」): what the package keeps by the path goes along, and
// a session that ran in the old one is not resumed where nothing is: the next words go to a new one, with a brief.

// Longer in JavaScript than in SQLite.
const FROM = '/work/app🛒';
const TO = '/code/shop';
const HEAD = 'This is a new session';

async function world(routerMode: 'isolated' | 'in-project' = 'in-project') {
  const made = await worktreeWorld({ clocks: [] });
  const { w } = made;
  const id = w.create({ routerMode, cwd: FROM });
  w.say(id, 'go');
  await w.settle();
  await w.started(id);
  const other = w.create({ hostTag: 'another', cwd: `${FROM}-2` });
  const inside = `${FROM}/.worktrees/hand`;
  made.git.add(inside, 'hand', { repo: FROM });
  await made.openWorker('plain', {}, id);
  await made.openWorker('web', { cwd: `${FROM}/web` }, id);
  await made.openWorker('elsewhere', { cwd: `${FROM}-2` }, id);
  await made.openWorker('export', { new_worktree: 'export' }, id);
  await made.does('create_worktree', { name: 'hand', existing: { path: inside, branch: 'hand' } }, { of: id });
  const names = ['plain', 'web', 'elsewhere', 'export'];
  for (const name of names) await w.started(id, { sessionId: currentSession(w.db, id, name)!.sessionId });
  return {
    ...made,
    id,
    other,
    names,
    sessions: () => names.map((name) => currentSession(w.db, id, name)!.n),
    move: () => w.db.transaction((tx) => w.coordinators.projectMoved(tx, { deviceId: DEVICE, hostTag: 'test', from: FROM, to: TO })),
    switches: () => w.thread(id).filter((e) => e.content.event === 'session_switched').map((e) => e.content),
  };
}

describe('the folder of a Project moved', () => {
  it('what is kept by its path goes along, worktrees inside it too; what is elsewhere stays', async () => {
    const { w, id, other, worker, move } = await world();
    w.coordinators.end(id);
    expect(move()).toEqual([`${TO}/.worktrees/hand`]);
    expect([w.coordinator(id).cwd, w.coordinator(other).cwd]).toEqual([TO, `${FROM}-2`]);
    expect(['plain', 'web', 'elsewhere', 'export'].map((name) => worker(name, id).cwd)).toEqual([
      TO,
      `${TO}/web`,
      `${FROM}-2`,
      `${WORKTREE_ROOT}/app🛒/export`,
    ]);
    const at = (name: string) => worktreeRow(w.db, { deviceId: DEVICE, repoPath: TO, name });
    expect([at('export')?.path, at('hand')?.path]).toEqual([`${WORKTREE_ROOT}/app🛒/export`, `${TO}/.worktrees/hand`]);
    expect(new Set(w.db.select().from(crdWorktreeUses).all().map((use) => use.repoPath))).toEqual(new Set([TO]));
  });

  it('reopened, the Coordinator and the Workers that ran in it get a new session with a brief; the others go on in theirs', async () => {
    const { w, id, names, sessions, move, switches } = await world();
    const router = w.current(id);
    w.coordinators.end(id);
    move();
    w.coordinators.reopen(id);
    w.say(id, 'carry on');
    await w.settle();
    expect(w.current(id)).not.toBe(router);
    await w.started(id);
    expect(w.inputs(id)[0]!.text).toContain(HEAD);
    expect(w.sessions.get(w.current(id))!.cwd).toBe(TO);
    expect(names.map((name) => w.coordinators.nextInputSwitch(id, name))).toEqual(['moved', 'moved', null, null]);
    for (const name of names) w.coordinators.say(id, 'carry on', { to: name });
    await w.settle();
    expect(sessions()).toEqual([2, 2, 1, 1]);
    const plain = currentSession(w.db, id, 'plain')!.sessionId;
    await w.started(id, { sessionId: plain });
    expect(w.inputs(id, plain)[0]!.text).toContain(HEAD);
    expect(w.sessions.get(plain)!.cwd).toBe(TO);
    expect(switches()).toMatchObject([
      { who: 'plain', reason: 'moved' },
      { who: 'web', reason: 'moved' },
    ]);
    // Once: the new ones run where the Project is.
    expect(names.map((name) => w.coordinators.nextInputSwitch(id, name))).toEqual([null, null, null, null]);
  });

  it('a Router with a directory of its own goes on in its session', async () => {
    const { w, id, move } = await world('isolated');
    const router = w.current(id);
    await w.turn(id, { reply: 'Done.' });
    w.coordinators.end(id);
    move();
    w.coordinators.reopen(id);
    w.say(id, 'carry on');
    await w.settle();
    expect(w.current(id)).toBe(router);
  });

  it('idle before it ended, the Router is said to have moved', async () => {
    const { w, id, move, switches } = await world();
    await w.turn(id, { reply: 'Done.' });
    await w.tick(4_000);
    expect(w.coordinator(id).routerState).toBe('idle');
    w.coordinators.end(id);
    move();
    w.coordinators.reopen(id);
    w.say(id, 'carry on');
    await w.settle();
    expect(switches()).toMatchObject([{ who: 'router', reason: 'moved', from: 1, to: 2 }]);
  });
});
