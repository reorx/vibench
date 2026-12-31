import {
  worktreeMadeText,
  worktreeRemoved,
  worktreeRemoving,
  worktreeRules,
  worktreeToolText,
  worktreeUsed,
} from '@vibench/prompts';
import { z } from 'zod';
import { assignedWorkerTasks, availableTask } from '../components/tasks.ts';
import type { Ctx } from '../context.ts';
import { refuse } from '../refusal.ts';
import type { WorkerRow, WorktreeRow } from '../schema.ts';
import { recordWorktreeUse } from '../store.ts';
import { type MadeWorktree, makeWorktree, removeWorktree, usableWorktree, resolveRepo } from '../worktrees/device.ts';
import { gitOf } from '../worktrees/lines.ts';
import { worktreeKey, worktreeRow } from '../worktrees/records.ts';
import { removalBlockers, ROUTER } from '../worktrees/usage.ts';
import type { ToolDef } from './table.ts';

const repoArg = z.string().min(1).optional().describe(worktreeToolText.repo);
const forGit = (ctx: Ctx) => () => !!ctx.host.worktrees;

export const madeText = ({ row, how }: MadeWorktree): string => worktreeMadeText({ ...row, ...gitOf(row), how });

/** The Task it is for: the one given, else the only one the Worker has not finished. */
function taskFor(ctx: Ctx, coordinatorId: string, worker: WorkerRow | null, given: string | undefined) {
  if (given !== undefined) return availableTask(ctx.db, coordinatorId, Number(given.slice(1))).n;
  const open = worker
    ? assignedWorkerTasks(ctx.db, coordinatorId, worker.name).filter(
        ({ status }) => !['done', 'dropped'].includes(status),
      )
    : [];
  return open.length === 1 ? open[0]!.n : undefined;
}

export function createWorktreeTool(ctx: Ctx, caller: 'router' | 'worker') {
  const args = z.object({
    repo: repoArg,
    name: z.string().describe(worktreeToolText.name),
    base: z.string().min(1).optional().describe(worktreeToolText.base),
    task: z
      .string()
      .regex(/^T[1-9]\d*$/)
      .optional()
      .describe(worktreeToolText.task(caller)),
    existing: z
      .object({
        path: z.string().min(1).describe(worktreeToolText.existingPath),
        branch: z.string().min(1).describe(worktreeToolText.existingBranch),
      })
      .optional()
      .describe(worktreeToolText.existing),
  });
  const tool: ToolDef<z.infer<typeof args>> = {
    name: 'create_worktree',
    description: worktreeToolText.create(caller),
    args,
    scope: 'local',
    sideEffect: true,
    for: forGit(ctx),
    // It is recorded as soon as the device has made it (worktrees/device.ts): the call only says what came of it.
    async prepare({ coordinator, worker }, { task, repo, ...request }) {
      const by = worker?.name ?? ROUTER;
      const n = taskFor(ctx, coordinator.id, worker, task);
      return {
        ok: true,
        value: await makeWorktree(
          ctx,
          { coordinator, by, repo: await resolveRepo(ctx, coordinator, repo) },
          { ...request, task: n },
        ),
      };
    },
    handler(_tx, _context, _args, prepared) {
      const made = prepared as MadeWorktree;
      const { task } = made.row;
      return { text: `${madeText(made)} ${worktreeRules(caller)}`, links: task === null ? [] : [`T${task}`] };
    },
  };
  return tool as ToolDef;
}

export function useWorktreeTool(ctx: Ctx) {
  const args = z.object({ name: z.string().describe(worktreeToolText.existingName), repo: repoArg });
  const tool: ToolDef<z.infer<typeof args>> = {
    name: 'use_worktree',
    description: worktreeToolText.use,
    args,
    scope: 'local',
    sideEffect: true,
    for: forGit(ctx),
    waits: (a) => a.repo !== undefined,
    async prepare({ coordinator }, { repo }) {
      return { ok: true, value: await resolveRepo(ctx, coordinator, repo) };
    },
    handler(tx, { coordinator, worker }, { name }, prepared) {
      const by = worker!.name;
      const row = usableWorktree(ctx, tx, { coordinator, by, repo: prepared as string | undefined }, name);
      const { deviceId, repoPath } = row;
      const use = { deviceId, repoPath, worktree: name, coordinatorId: coordinator.id, worker: by };
      recordWorktreeUse(tx, { ...use, how: 'used', at: ctx.now() });
      return { text: worktreeUsed({ ...row, ...gitOf(row) }) };
    },
  };
  return tool as ToolDef;
}

/** The Router's: a Worker does not know who else counts on one. */
export function removeWorktreeTool(ctx: Ctx) {
  const args = z.object({
    name: z.string().describe(worktreeToolText.existingName),
    repo: repoArg,
    discard_uncommitted: z.boolean().optional().describe(worktreeToolText.discard),
  });
  const tool: ToolDef<z.infer<typeof args>> = {
    name: 'remove_worktree',
    description: worktreeToolText.remove,
    args,
    scope: 'local',
    sideEffect: true,
    for: forGit(ctx),
    // As create_worktree, it is recorded as soon as the device has done it.
    async prepare({ coordinator }, { name, repo, discard_uncommitted: discard = false }) {
      const key = worktreeKey(coordinator, name, await resolveRepo(ctx, coordinator, repo));
      if (!worktreeRow(ctx.db, key)) refuse({ kind: 'worktree_unknown', name, caller: 'router' });
      const { id } = coordinator;
      const pending = removeWorktree(ctx, key, {
        by: id,
        discard,
        may(_, uses) {
          const by = removalBlockers(uses, id).map(({ coordinatorId, title, worker, opened }) => ({
            who: worker,
            coordinator: coordinatorId === id ? null : { id: coordinatorId, title },
            opened,
          }));
          if (by.length) refuse({ kind: 'worktree_in_use', name, by });
        },
      });
      // The MCP forwarder waits 60 seconds. Leave room for its reply.
      const removed = await ctx.host.worktrees!.waitForRemoval(pending, 45_000);
      return { ok: true, value: removed };
    },
    handler(_tx, _context, { name }, prepared) {
      if (prepared === null) return { text: worktreeRemoving(name) };
      const removed = prepared as WorktreeRow;
      return { text: worktreeRemoved({ ...removed, branchDeleted: !!removed.branchDeleted }) };
    },
  };
  return tool as ToolDef;
}
