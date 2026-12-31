import { configureAdvisor } from './support/advisor.ts';
import { expect, it } from '@vibench/test-kit';
import { eq } from 'drizzle-orm';
import { taskWorkers } from '../src/components/tasks.ts';
import { workerBrief } from '../src/composer/brief.ts';
import { workerComposer } from '../src/composer/first-input.ts';
import { crdWorkers } from '../src/schema.ts';
import { currentSession, workerRow } from '../src/workers/sessions.ts';
import { fc, runs } from './support/property.ts';
import { seam } from './support/world.ts';
import { testCtx } from './support/worker.ts';

async function setup() {
  const w = await seam();
  const id = w.create();
  configureAdvisor(w, id);
  w.say(id, 'start');
  await w.settle();
  await w.started(id);
  expect(w.call(id, 'create_task', { title: 'assigned', content: 'body' }).ok).toBe(true);
  expect(w.call(id, 'create_task', { title: 'unrelated', content: 'outside scope' }).ok).toBe(true);
  return { w, id };
}

const roles = ['advisor', 'design', 'plan', 'execute', 'review', 'verify'];

it.each(roles)('preserves %s when opening Workers and when rebuilding a session', async (role) => {
  const { w, id } = await setup();
  const name = 'worker-' + role;
  const full = role === 'advisor';
  const write = role === 'plan';
  expect(w.call(id, 'open_worker', { name, role, task: 'T1', message: 'go' }).ok).toBe(true);
  const sessionId = currentSession(w.db, id, name)!.sessionId;
  await w.settle();
  await w.started(id, { sessionId });
  const start = w.runner.of('start', sessionId)[0]!.payload;
  expect(start).toMatchObject({
    builtinTools: full ? 'read_bash_write' : 'all',
    mcpStrict: full,
    loadSettings: true,
    interactive: false,
  });
  const tools = w.coordinators.toolsFor({ coordinatorId: id, sessionId });
  expect(tools.some((t) => t.name === 'create_task')).toBe(write);
  expect(w.call(id, 'create_task', { title: 'extra', content: 'work' }, sessionId).ok).toBe(write);
  const inspect = () => {
    const worker = workerRow(w.db, id, name)!;
    const launch = workerComposer(w.db, id, w.host).launch(worker).launch;
    const brief = workerBrief(testCtx(w), w.db, id, name, { suffix: 'abcdef' });
    return {
      builtinTools: launch.builtinTools,
      strict: launch.mcpStrict,
      tools: w.coordinators.toolsFor({ coordinatorId: id, sessionId }),
      fullBrief: brief.includes('outside scope'),
      implementer: taskWorkers(w.db, id, 1, { implementersOnly: true }).includes(name),
    };
  };
  const baseline = inspect();
  expect(baseline).toEqual({
    builtinTools: full ? 'read_bash_write' : 'all',
    strict: full,
    tools,
    fullBrief: full,
    implementer: !['review', 'verify'].includes(role),
  });
  // Change only the label. Even "advisor" must confer no privileges on an ordinary Worker.
  w.db
    .update(crdWorkers)
    .set({ role: role === 'execute' ? 'advisor' : 'custom-' + role })
    .where(eq(crdWorkers.name, name))
    .run();
  expect(inspect()).toEqual(baseline);
  expect(w.call(id, 'read', { id: 'E:1' }, sessionId).ok).toBe(full);
  const request = () => w.coordinators.switchWorkerSession(id, name, 'user');
  if (full) request();
  else expect(request).toThrow();
});

it('opens read-only Codex with instructions, all tools and no strict MCP flag', async () => {
  const { w, id } = await setup();
  const result = w.call(id, 'open_worker', { name: 'guide', role: 'advisor', agent: 'codex', message: 'go' });
  expect(result).toMatchObject({ ok: true, text: expect.stringMatching(/instructions only/i) });
  const sessionId = currentSession(w.db, id, 'guide')!.sessionId;
  await w.settle();
  await w.started(id, { sessionId });
  const start = w.runner.of('start', sessionId)[0]!.payload;
  expect(start).toMatchObject({ builtinTools: 'all' });
  expect(start).not.toHaveProperty('mcpStrict');
  expect(start).not.toHaveProperty('claudeTools');
  expect(w.inputs(id, sessionId)[0]!.text).toContain('Leave project files unchanged');
});

it('applies each behavior independently for arbitrary role names', async () => {
  const { w, id } = await setup();
  const name = 'helper';
  expect(w.call(id, 'open_worker', { name, task: 'T1', message: 'go' }).ok).toBe(true);
  const sessionId = currentSession(w.db, id, name)!.sessionId;
  const composer = workerComposer(w.db, id, w.host);
  fc.assert(
    fc.property(
      fc.record({
        role: fc.stringMatching(/^custom-[a-z]{1,12}$/),
        readOnly: fc.boolean(),
        fullContext: fc.boolean(),
        independentCheck: fc.boolean(),
        canWriteTasks: fc.boolean(),
      }),
      (fields) => {
        w.db.update(crdWorkers).set(fields).where(eq(crdWorkers.name, name)).run();
        const worker = workerRow(w.db, id, name)!;
        const { launch } = composer.launch(worker);
        expect(launch.mcpStrict).toBe(fields.readOnly);
        expect(launch.claudeTools).toEqual(
          fields.readOnly ? undefined : { without: ['Workflow', 'ScheduleWakeup', 'ListAgents'] },
        );
        expect(launch.systemAppend.includes('Leave project files unchanged')).toBe(fields.readOnly);
        expect(launch.systemAppend.includes('Inspect the diff independently')).toBe(fields.independentCheck);
        expect(launch.systemAppend.includes('shared paths')).toBe(fields.canWriteTasks);
        const tools = w.coordinators.toolsFor({ coordinatorId: id, sessionId });
        expect(tools.some((tool) => tool.name === 'create_task')).toBe(fields.canWriteTasks);
        expect(tools.filter((tool) => tool._meta).map((tool) => tool.name)).toEqual(
          fields.canWriteTasks ? ['drop_task'] : [],
        );
        expect(tools.find((tool) => tool.name === 'read')!.description.includes('entry, Worker or Coordinator')).toBe(
          fields.fullContext,
        );
        expect(taskWorkers(w.db, id, 1, { implementersOnly: true }).includes(name)).toBe(!fields.independentCheck);
      },
    ),
    { numRuns: runs(32) },
  );
});
