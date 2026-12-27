import { DatabaseSync } from 'node:sqlite';
import { expect, it } from '@vibench/test-kit';
import { directWorld, NAME } from './support/direct.ts';
import { FakeFiles, FakeDeviceFiles } from './support/files.ts';
import { fc } from './support/property.ts';

it('每次命令或直接写入、撤销、另一连接提交后，刷新和事务里从头读逐字节一致', async () => {
  const device = new FakeDeviceFiles();
  const t = await directWorld({ task: true, deviceFiles: device, files: new FakeFiles() });
  const { w, id } = t;
  const api = w.coordinators;
  const read = () =>
    JSON.stringify([
      api.tasksWithNotes(id),
      api.questions(id),
      [...api.questionReferences(id)],
      api.artifacts(id),
      api.workerViews(id),
      api.flags(id),
      api.decisions(id),
      api.reviews(id),
      api.overviewCard(id),
      api.recap(id),
    ]);
  const compare = () => expect(read()).toBe(w.db.transaction(read));
  const call = (tool: string, args: object) => {
    expect(w.call(id, tool, args).ok).toBe(true);
    compare();
  };
  w.say(id, 'work');
  await w.settle();
  compare();
  device.write('/work/app/result.md', 'checked');
  expect(
    (
      await api.callToolAsync({ coordinatorId: id, sessionId: t.session() }, 'submit_artifact', {
        kind: 'other',
        path: 'result.md',
        title: 'Result',
      })
    ).ok,
  ).toBe(true);
  compare();
  call('message_worker', { name: NAME, message: 'report' });
  await t.reply('ready');
  compare();
  call('request_review', { artifacts: ['A1-1'] });
  call('ask_user', {
    questions: [
      { question: 'Ready?', impact: 'Release', options: [{ name: 'yes' }, { name: 'no' }], recommend: 'yes' },
    ],
  });
  api.answerGroup(id, api.question(id, 1)!.askedEntry, [{ n: 1, option: 'yes' }], 'alice');
  compare();
  const other = new DatabaseSync(String(w.client.prepare('PRAGMA database_list').get()!.file));
  const change = (db: DatabaseSync, title: string) => db.prepare('UPDATE crd_tasks SET title=? WHERE n=1').run(title);
  for (const [i, step] of fc.sample(fc.integer({ min: 0, max: 5 }), { seed: 279, numRuns: 60 }).entries()) {
    const text = 'step ' + i;
    if (step === 0) change(other, text);
    if (step === 1) change(w.client, text);
    if (step === 2) {
      w.client.exec('BEGIN');
      change(w.client, text);
      expect(read()).toContain(text);
      w.client.exec('ROLLBACK');
    }
    if (step === 3) api.cancelMessage(id, w.say(id, text));
    if (step === 4) expect(w.call(id, 'add_task_note', { task: 'T1', note: text }, t.session()).ok).toBe(true);
    if (step === 5) {
      t.take();
      compare();
      t.release();
    }
    await w.settle();
    compare();
  }
  other.close();
  call('set_task_status', { id: 'T1', status: 'done', approval_entry: 'E:1' });
  call('archive_worker', { name: NAME });
});

it('一直打开的每小时核对，结束一小时没人再读就释放', async () => {
  const { w, id } = await directWorld({ task: true, checkKept: false });
  const api = w.coordinators;
  api.tasksWithNotes(id)[0]!.title = 'stale';
  w.clock.advance(3_600_000);
  api.tasksWithNotes(id);
  await w.tick();
  expect(api.tasksWithNotes(id)[0]!.title).toBe('Translate');
  api.end(id);
  await w.settle();
  const ended = api.tasksWithNotes(id);
  await w.tick(3_600_001);
  expect(api.tasksWithNotes(id)).not.toBe(ended);
});

it('重新打开时查出旧内容，记下哪一块并推送修正', async () => {
  const { w, id } = await directWorld({ task: true, checkKept: false });
  const api = w.coordinators;
  const tasks = api.tasksWithNotes(id);
  expect(api.tasksWithNotes(id)).toBe(tasks);
  tasks[0]!.title = 'stale';
  const changes: string[] = [];
  api.onChange((key) => changes.push(key));
  api.recheck(id);
  for (let i = 0; i < 10 && !changes.length; i++) await w.tick(1000);
  expect(w.logs).toContainEqual(
    expect.objectContaining({
      level: 'error',
      fields: expect.objectContaining({ coordinatorId: id, part: 'tasksWithNotes' }),
    }),
  );
  expect(changes).toContain(id);
  expect(api.tasksWithNotes(id)[0]!.title).toBe('Translate');
});
