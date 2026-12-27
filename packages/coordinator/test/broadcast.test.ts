import { z } from 'zod';
import { fc } from './support/property.ts';
import { expect, it } from '@vibench/test-kit';
import { seam } from './support/world.ts';
import { FakeDeviceFiles } from './support/files.ts';

const path = '/home/.agents/coordinator.yaml';
const yaml = 'router: {models: [sonnet]}\nroles: [{name: plan, description: Plan, can_write_tasks: true}]';
const command = '/broadcast_model plan 用 haiku';
async function start(text = command) {
  const files = new FakeDeviceFiles();
  files.write(path, yaml);
  const w = await seam({ deviceFiles: files, deviceHome: '/home' });
  w.host.agentCatalog = () => ({ claude: { sonnet: [], haiku: [] }, codex: false });
  const id = w.create();
  const other = w.create();
  const instruction = 'E:' + w.say(id, text);
  await w.settle();
  await w.started(id);
  const caller = { coordinatorId: id, sessionId: w.current(id) };
  const args = { instruction, mode: 'temporary', roles: [{ name: 'plan', models: ['haiku'] }] };
  const call = (input: unknown = args) => w.coordinators.callToolAsync(caller, 'broadcast_models', input);
  return { w, id, caller, other, files, args, call };
}

it('keeps the original command and loads usage only in its batch', async () => {
  const { w, id } = await start();
  expect(w.batches(id)[0]!.text).toContain('broadcast_models');
  expect(w.coordinators.routerTools().find((t) => t.name === 'broadcast_models')).toMatchObject({
    description: 'broadcast_models',
    _meta: { 'anthropic/alwaysLoad': false },
  });
  expect(() => w.say(id, '/broadcast_model \n')).toThrow();
});

it('previews without writes, replaces every open snapshot once, and leaves the first session unopened', async () => {
  const { w, id, other, call, args } = await start();
  let count = 0;
  w.host.confirmGlobal = async ({ preview, text }) => {
    count++;
    expect(text).toBe(command);
    expect(preview.targets).toHaveLength(2);
    expect(w.coordinator(other).preference?.broadcast).toBeUndefined();
    return 'approve';
  };
  const result = await call();
  expect(result).toMatchObject({ ok: true });
  expect(w.coordinator(other).preference).toMatchObject({
    source: 'global',
    overrides: [],
    roles: [{ name: 'plan', canWriteTasks: true, models: [{ text: 'haiku' }] }],
  });
  expect(w.coordinator(id).routerSwitch).toBe(true);
  expect(w.coordinator(other).routerSwitch).toBe(false);
  expect(await call()).toEqual(result);
  expect(await call({ instruction: args.instruction, mode: 'restore' })).toMatchObject({ ok: false });
  expect(count).toBe(1);
});

for (const reason of ['reject', 'edit', 'open', 'interrupt', 'abort', 'batch', 'ordinary', 'invalid', 'sync']) {
  it('never applies on ' + reason, async () => {
    const { w, id, other, files, call, args, caller } = await start(
      reason === 'ordinary' ? '说 /broadcast_model plan' : command,
    );
    const before = w.coordinator(other);
    let seen = false;
    const controller = new AbortController();
    w.host.confirmGlobal = async () => {
      seen = true;
      if (reason === 'edit') files.write(path, yaml + '\n');
      if (reason === 'open') w.create();
      if (reason === 'interrupt') w.coordinators.interruptRouter(id, 1);
      if (reason === 'abort') controller.abort();
      return reason === 'reject' ? 'reject' : 'approve';
    };
    if (reason === 'sync') expect(w.coordinators.callTool(caller, 'broadcast_models', args).ok).toBe(false);
    else if (reason === 'batch' || reason === 'abort') {
      const rpc = {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'broadcast_models', arguments: args },
      };
      await w.coordinators.mcp(id, { who: 'router' }, caller.sessionId, reason === 'batch' ? [rpc] : rpc, {
        started: performance.now(),
        signal: controller.signal,
      });
    } else expect(await call(reason === 'invalid' ? { ...args, approve: true } : args)).toMatchObject({ ok: false });
    expect(seen).toBe(['reject', 'edit', 'open', 'interrupt', 'abort'].includes(reason));
    expect(w.coordinator(other)).toEqual(before);
  });
}

it('only new Workers use the copy and cannot override its permissions or choices', async () => {
  const { w, id, call } = await start();
  const open = (name: string, extra: object = {}) =>
    w.call(id, 'open_worker', { name, role: 'plan', message: 'go', ...extra });
  expect(open('before').ok).toBe(true);
  const old = w.coordinators.worker(id, 'before');
  w.host.confirmGlobal = async () => 'approve';
  expect(await call()).toMatchObject({ ok: true });
  expect(open('override', { model: 'sonnet' }).ok).toBe(false);
  expect(open('permission', { can_write_tasks: false }).ok).toBe(false);
  expect(open('after').ok).toBe(true);
  expect(w.coordinators.worker(id, 'after')).toMatchObject({ model: 'haiku', canWriteTasks: true });
  expect(w.coordinators.worker(id, 'before')).toEqual(old);
});

it('retries a stopped batch immediately, finishes the origin and restores fresh global values', async () => {
  const { w, id, other, files, call, caller } = await start();
  w.say(other, 'keep me');
  await w.settle();
  await w.started(other);
  await w.turn(other, { end: 'error' });
  w.host.confirmGlobal = async () => 'approve';
  expect(await call()).toMatchObject({ ok: true });
  await w.settle();
  expect(w.attempts(other).at(-1)).toMatchObject({ via: 'replace', routerSession: 2 });
  expect(w.current(id)).toBe(caller.sessionId);
  await w.turn(id, { reply: 'done' });
  files.write(path, 'coordinator: {models: [haiku]}\nroles: []');
  const instruction = 'E:' + w.say(id, '/broadcast_model 恢复到现在的全局配置');
  await w.settle();
  await w.started(id);
  expect(w.current(id)).not.toBe(caller.sessionId);
  expect(
    await w.coordinators.callToolAsync({ ...caller, sessionId: w.current(id) }, 'broadcast_models', {
      instruction,
      mode: 'restore',
    }),
  ).toMatchObject({ ok: true });
  expect(w.coordinator(other).preference).toMatchObject({
    broadcast: { mode: 'restore' },
    roles: [],
    router: { models: [{ text: 'haiku' }] },
  });
  w.restart();
  expect(w.coordinator(id).preference?.broadcast?.mode).toBe('restore');
});

it('rolls back earlier targets when a later write fails', async () => {
  const { w, id, other, call } = await start();
  const before = [w.coordinator(id), w.coordinator(other)];
  w.host.confirmGlobal = async () => 'approve';
  w.host.checkBroadcast = (tx, row) => {
    if (tx !== w.db && row.id === [id, other].sort()[1]) throw Error('not ready');
  };
  expect(await call()).toMatchObject({ ok: false });
  expect(w.coordinator(id).preference).toEqual(before[0]!.preference);
  expect(w.coordinator(other).preference).toEqual(before[1]!.preference);
});

it('keeps whitespace and special characters and ignores non-command prefixes', async () => {
  const { w, id } = await start('plain');
  fc.assert(
    fc.property(
      fc.string(),
      fc.constantFrom(' ', '\t', '\n'),
      fc.constantFrom('', 'x', ' ', '> '),
      (body, gap, prefix) => {
        const text = prefix + '/broadcast_model' + gap + '改' + body;
        const seq = w.say(id, text);
        const row = w.coordinators.thread(id, { after: seq - 1 }).at(-1)!;
        expect(row.content.text).toBe(text);
        expect(row.content.broadcastModel).toBe(prefix ? undefined : true);
      },
    ),
    { numRuns: 30 },
  );
});

it('gates a second global tool centrally, counts preflight and rechecking against absolute deadlines', async () => {
  let now = 100,
    advance = 0,
    previews = 0,
    writes = 0;
  const w = await seam({
    tools: [
      {
        name: 'test_global',
        scope: 'global',
        sideEffect: true,
        description: '',
        args: z.strictObject({ instruction: z.string() }),
        async preview() {
          now += advance;
          previews++;
          return {
            preview: { mode: 'restore', summary: [], targets: [] },
            fingerprint: 'ok',
            value: null,
            current: () => true,
          };
        },
        handler() {
          writes++;
          return { text: 'done' };
        },
      },
    ],
  });
  w.host.monotonicNow = () => now;
  const id = w.create(),
    instruction = 'E:' + w.say(id, command);
  await w.settle();
  await w.started(id);
  const actor = { coordinatorId: id, sessionId: w.current(id) };
  const run = () => w.coordinators.callToolAsync(actor, 'test_global', { instruction });
  w.host.confirmGlobal = async () => {
    throw Error('should not get here');
  };
  advance = 45000;
  expect(await run()).toEqual({ ok: false, reason: '确认已超时，本次未广播。' });
  advance = 0;
  w.host.confirmGlobal = async () => {
    now += 44999;
    advance = 10001;
    return 'approve';
  };
  expect(await run()).toEqual({ ok: false, reason: '核对已超时，本次未广播。' });
  advance = 0;
  w.host.confirmGlobal = async () => 'reject';
  expect((await run()).ok).toBe(false);
  expect(writes).toBe(0);
  expect(previews).toBe(4);
  w.host.confirmGlobal = async () => 'approve';
  expect(await run()).toEqual({ ok: true, text: 'done' });
  expect(writes).toBe(1);
});

it('uses only the home file and selects fallbacks per account without affecting ended coordinators', async () => {
  const { w, files, id, args, call } = await start();
  const third = w.create({ createdBy: 'user-2' });
  const ended = w.create();
  w.coordinators.end(ended);
  files.write('/work/app/.agents/coordinator.yaml', '[invalid');
  files.calls.length = 0;
  w.host.agentCatalog = (_device, user) => ({ claude: { sonnet: [], ...(user !== 'user-2' && { haiku: [] }) } });
  w.host.confirmGlobal = async ({ preview }) => {
    expect(preview.targets).toHaveLength(3);
    expect(preview.targets.find((t) => t.id === third)?.models.join(' ')).toContain('跳过 haiku');
    return 'approve';
  };
  expect(await call({ ...args, roles: [{ name: 'plan', models: ['haiku', 'sonnet'] }] })).toMatchObject({ ok: true });
  expect(w.coordinator(id).defaults.plan?.model).toBe('haiku');
  expect(w.coordinator(third).defaults.plan?.model).toBe('sonnet');
  expect(w.coordinator(ended).preference?.broadcast).toBeUndefined();
  expect(files.calls.filter((c) => c.kind === 'read').map((c) => c.path)).toEqual([path, path]);
});

it('rejects missing, malformed, oversized or ambiguous configuration and impossible model lists before approval', async () => {
  const { w, files, args, call } = await start();
  let approvals = 0;
  w.host.confirmGlobal = async () => {
    approvals++;
    return 'approve';
  };
  files.disk.delete(path);
  expect((await call()).ok).toBe(false);
  for (const contents of [
    '[invalid',
    '#'.repeat(65537),
    'roles: []',
    'roles: [{name: plan, description: A},{name: plan, description: B}]',
  ]) {
    files.write(path, contents);
    expect((await call()).ok).toBe(false);
  }
  files.write(path, yaml);
  for (const patch of [
    { worker: ['missing'] },
    { coordinator: ['sonnet:unknown'] },
    { mode: 'restore' },
    { roles: [...args.roles, ...args.roles] },
    { roles: [{ name: 'private', models: ['sonnet'] }] },
  ]) {
    expect((await call({ ...args, ...patch })).ok).toBe(false);
  }
  expect(approvals).toBe(0);
});

it('discards a stale concurrent preview, while unrelated words do not invalidate one', async () => {
  const { w, id, call } = await start();
  const pending = Promise.withResolvers<void>();
  const first = Promise.withResolvers<'approve'>();
  let calls = 0;
  w.host.confirmGlobal = async () => {
    if (++calls === 1) {
      pending.resolve();
      return first.promise;
    }
    w.say(id, 'unrelated');
    return 'approve';
  };
  const older = call();
  await pending.promise;
  expect((await call()).ok).toBe(true);
  first.resolve('approve');
  expect((await older).ok).toBe(false);
});
