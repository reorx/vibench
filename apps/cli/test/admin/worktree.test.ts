import { expect, test } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { runAdmin } from '../../src/admin/cli.ts';
import { ownerSocket } from '../../src/admin/owner.ts';
import { testContext } from './support/context.ts';
import { tempDir } from '../support/run.ts';

test('worktree scan previews by default and only --apply requests removal on the owner socket', async () => {
  const work = tempDir('vb-scan-');
  const { ctx, io } = testContext(work.path);
  mkdirSync(ctx.paths.current, { recursive: true });
  mkdirSync(ctx.paths.relay, { recursive: true });
  const calls: unknown[] = [];
  const server = Bun.serve({
    unix: ownerSocket(ctx.paths.relay),
    async fetch(request) {
      const call = (await request.json()) as { apply: boolean };
      calls.push(call);
      return Response.json({
        ok: true,
        result: [
          {
            deviceId: 'mac',
            repoPath: '/code/app',
            name: 'page',
            path: '/wt/page',
            branch: 'vibench/page',
            target: 'main',
            state: call.apply ? 'removed' : 'eligible',
          },
        ],
      });
    },
  });
  const run = (...args: string[]) =>
    runAdmin(
      ['worktree', 'scan', ...args],
      { env: { VIBENCH_HOME: work.path }, osHome: work.path, execPath: process.execPath, compiled: false },
      () => ctx,
    );
  try {
    expect(await run()).toBe(0);
    expect(io.stdout).toContain('可删除');
    expect(io.stdout).toContain('/wt/page');
    const before = io.stdout.length;
    expect(await run('--json', '--apply')).toBe(0);
    expect(JSON.parse(io.stdout.slice(before))[0].state).toBe('removed');
    expect(calls).toEqual([
      { command: 'worktree_scan', apply: false },
      { command: 'worktree_scan', apply: true },
    ]);
  } finally {
    await server.stop(true);
    work.remove();
  }
});
