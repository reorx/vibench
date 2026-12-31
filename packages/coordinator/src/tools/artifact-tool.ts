import { beginReviews, reviewsPlans } from '../autopilot/files.ts';
import { reviewed } from '../components/reviews.ts';
import { askDeputy } from '../workers/deputy.ts';
import {
  artifactParam,
  artifactRefusalText,
  artifactSubmitted,
  FOR_USER_LIMIT,
  forUserInvalid,
  type PageMark,
  type PageProblem,
  pageRefused,
  pageSubmitted,
  planIncluded,
  submitArtifactText,
} from '@vibench/prompts';
import { z } from 'zod';
import type { Ctx } from '../context.ts';
import { baseName, resolvePath } from '../files/paths.ts';
import { checkPage, checkPictures, PLAN_DIRECTORY, pageForUser, pageKindOf } from '../files/acceptance-page.ts';
import { readBundle, readPlan, type Snapshot } from '../files/artifact-bundle.ts';
import { artifactId, latestAtPath } from '../components/artifacts.ts';
import { lastSaid, pageAt, unjudged } from '../components/pages.ts';
import type { Tx } from '../host.ts';
import type { AcceptancePage, PageItem } from '../types.ts';
import { insertArtifact, insertArtifactFile, nextArtifact, setArtifactForUser } from '../store.ts';
import { pageMarks } from '../workers/page-marks.ts';
import { ToolRejection, type Prepared, type ToolDef } from './table.ts';

// submit_artifact (kb/plans/coordinator/artifacts.md, D266–D276): a Worker's file as a snapshot. The
// file is read from the device before the transaction (prepare, at most artifactReadMs); the bytes, the
// Artifact and the call are written in one. Every Worker has it, whatever its Task switch; the Router
// does not (B2 of kb/reviews/2026-12-08-rl-att-rev.md).

const args = z.object({
  kind: z.enum(['plan', 'result', 'other']).optional().describe(artifactParam.kind),
  path: z.string().min(1).describe(artifactParam.path),
  title: z.string().trim().min(1).describe(artifactParam.title),
  for_user: z
    .string()
    .trim()
    .refine((s) => s !== '' && !/[\r\n]/.test(s) && Array.from(s).length <= FOR_USER_LIMIT, forUserInvalid)
    .optional()
    .describe(artifactParam.for_user),
});

/** Submissions of one session one after another: one snapshot's bytes in memory at a time per session. */
const queues = new WeakMap<Ctx, Map<string, Promise<unknown>>>();
function inTurn<T>(ctx: Ctx, sessionId: string, run: () => Promise<T>): Promise<T> {
  const bySession = queues.get(ctx) ?? new Map<string, Promise<unknown>>();
  queues.set(ctx, bySession);
  const next = (bySession.get(sessionId) ?? Promise.resolve()).then(run, run);
  const settled = next.then(
    () => {},
    () => {},
  );
  bySession.set(sessionId, settled);
  void settled.then(() => {
    if (bySession.get(sessionId) === settled) bySession.delete(sessionId);
  });
  return next;
}

/** The items the user commented on in the versions before that this one no longer has, each once. */
function goneItems(tx: Tx, id: string, key: string) {
  const gone = lastSaid(tx, id, pageAt(tx, id, key)!).flatMap(({ item, missing, artifact }) =>
    item && missing ? [{ item: item.id, version: artifact }] : [],
  );
  return [...new Map(gone.map((each) => [each.version + ' ' + each.item, each])).values()];
}

/** The items the version before had for the user, who has not judged them, that this one has no more, or not for them. */
function droppedItems(tx: Tx, id: string, previous: string | undefined, items: readonly PageItem[]) {
  const before = previous && pageAt(tx, id, previous);
  if (!before) return [];
  const flagged = new Set(items.filter(({ result }) => result === 'needs_user').map((item) => item.id));
  return unjudged(tx, id, before)
    .filter((item) => !flagged.has(item.id))
    .map((item) => ({ item: item.id, version: previous }));
}

/** The marks as their Worker finds them: a picture by its file. */
const notBorneOut = (items: readonly PageItem[], marks: readonly PageMark[]) =>
  marks.map((mark) => {
    const shown = items.find(({ id }) => id === mark.item)?.[mark.side];
    return { ...mark, ...(shown && 'image' in shown && { name: shown.image }) };
  });

export function artifactTool(ctx: Ctx): ToolDef {
  const refuse = (refusal: Parameters<typeof artifactRefusalText>[0]): Prepared<Snapshot> => ({
    ok: false,
    reason: artifactRefusalText(refusal),
  });
  const def: ToolDef<z.infer<typeof args>> = {
    name: 'submit_artifact',
    description: submitArtifactText,
    args,
    scope: 'local',
    sideEffect: true,
    prepare: ({ caller, worker, coordinator }, a) => {
      // The time is the caller's from when the call came, also while it waits behind another (rl-att-mcp 5).
      const deadline = Date.parse(ctx.now()) + ctx.limits.artifactReadMs;
      return inTurn(ctx, caller.sessionId, async (): Promise<Prepared<Snapshot>> => {
        if (!ctx.host.files || !worker) return refuse({ kind: 'unavailable' });
        const home = ctx.host.deviceHome?.(coordinator.deviceId);
        if ((a.path === '~' || a.path.startsWith('~/')) && home === undefined) return refuse({ kind: 'home_unknown' });
        const path = resolvePath(a.path, { cwd: worker.cwd, ...(home === undefined ? {} : { home }) });
        if (!path) return refuse({ kind: 'not_a_file' });
        const kind = pageKindOf(baseName(path));
        if (kind && a.kind) return refuse({ kind: 'page_kind' });
        if (!kind && !a.kind) return refuse({ kind: 'missing_kind' });
        const left = deadline - Date.parse(ctx.now());
        if (left <= 0) return refuse({ kind: 'timeout' });
        const read = await ctx.files.readFile(coordinator.deviceId, path, {
          maxBytes: ctx.limits.artifactMaxBytes,
          deadlineMs: left,
        });
        if (!read.ok) {
          const code = read.error.code;
          if (code === 'too_large') return refuse({ kind: 'too_large', maxBytes: ctx.limits.artifactMaxBytes });
          return refuse({
            kind:
              code === 'path_not_found' ||
              code === 'not_a_file' ||
              code === 'changed' ||
              code === 'timeout' ||
              code === 'unreachable'
                ? code
                : 'unreadable',
          });
        }
        const main = { ...read.value, path, name: baseName(path) };
        if (!kind) return { ok: true, value: await readBundle(ctx, coordinator.deviceId, deadline, main) };
        const { page, pictures, plan, problems } = checkPage(main.bytes, kind, a.title, a.for_user);
        const named = pictures.map(({ name }) => name);
        const snapshot = await readBundle(ctx, coordinator.deviceId, deadline, main, { named });
        problems.push(...checkPictures(pictures, snapshot.files, snapshot.skipped));
        if (plan === undefined)
          return page && !problems.length
            ? { ok: true, value: { ...snapshot, page } }
            : { ok: false, reason: pageRefused(problems, kind) };
        // Read also when something else is wrong: whether it is there is told together.
        const planPath = resolvePath(plan, { cwd: worker.cwd, ...(home === undefined ? {} : { home }) });
        const whole = planPath
          ? await readPlan(ctx, coordinator.deviceId, deadline, snapshot, planPath)
          : 'home_unknown';
        if (typeof whole === 'string') {
          const problem: PageProblem = { at: { field: 'plan' }, kind: 'plan_unread', name: plan, reason: whole };
          return { ok: false, reason: pageRefused([...problems, problem], kind) };
        }
        return page && !problems.length
          ? { ok: true, value: { ...whole, page: { ...page, plan: planPath! } } }
          : { ok: false, reason: pageRefused(problems, kind) };
      });
    },
    handler(tx, { caller, worker, seq, turn, coordinator }, a, prepared) {
      const snapshot = prepared as Snapshot;
      const id = caller.coordinatorId;
      const follows = snapshot.page?.follows;
      if (follows !== undefined && !pageAt(tx, id, follows)?.page.plan)
        throw new ToolRejection(artifactRefusalText({ kind: 'invalid_follows' }));
      // The same file submitted again in the same turn (a retry after the reply was lost to a timeout or
      // an interrupt: the model calls again with the same arguments, rl-att-mcp「对设计的结论」3): the
      // Artifact it already made. Only in the same turn, so the turn_end's list stays right.
      const last = latestAtPath(tx, id, snapshot.path);
      const same =
        last &&
        last.sessionId === caller.sessionId &&
        last.turn === turn &&
        last.sha256 === snapshot.sha256 &&
        last.bundleSha256 === snapshot.bundleSha256 &&
        last.title === a.title &&
        last.kind === (a.kind ?? null) &&
        !last.clearedAt;
      const n = last?.n ?? nextArtifact(tx, id);
      const version = last ? (last.version ?? 1) + (same ? 0 : 1) : 1;
      const key = artifactId(n, version);
      const { page } = snapshot;
      const pictures = snapshot.files.filter((file) => !file.path.startsWith(PLAN_DIRECTORY));
      const changedAt = Object.fromEntries(pictures.map((file) => [file.path, file.modifiedAt]));
      const previous = version > 1 ? artifactId(n, version - 1) : undefined;
      // Of a page, read once the version is written: what the user said of those before goes with it, what they have
      // still to judge of the one before, and what of it the Worker can still look at before its turn ends.
      const pageText = (page: AcceptancePage) => {
        const marks = notBorneOut(page.items, pageMarks(ctx.host, tx, pageAt(tx, id, key)!.row));
        const dropped = droppedItems(tx, id, previous, page.items);
        const { plan } = snapshot;
        return [
          ...(plan ? [planIncluded(plan.included, plan.skipped)] : []),
          pageSubmitted(page, goneItems(tx, id, key), key, marks, dropped),
        ].join('\n');
      };
      const result = () => ({
        text: page
          ? artifactSubmitted(key, previous) + '\n' + pageText(page)
          : artifactSubmitted(key, previous, snapshot.files.length, snapshot.skipped),
        links: [key],
      });
      if (same) {
        // The first call left out what the user is to check: the version has it now. Without it: a plain retry.
        // A page says it itself.
        if (a.for_user && !page && a.for_user !== last.forUser) {
          setArtifactForUser(tx, id, n, version, a.for_user);
          ctx.changed(id);
        }
        return result();
      }
      const file = ctx.host.files!.put(tx, id, { name: snapshot.name, bytes: snapshot.bytes, sha256: snapshot.sha256 });
      insertArtifact(tx, {
        coordinatorId: id,
        n,
        version,
        clearedAt: null,
        worker: worker!.name,
        sessionId: caller.sessionId,
        turn,
        entry: seq,
        title: a.title,
        kind: a.kind ?? null,
        forUser: page ? pageForUser(page) : (a.for_user ?? null),
        page: page ?? null,
        pageChecks: page ? { changedAt, unmatched: null } : null,
        path: snapshot.path,
        name: snapshot.name,
        mime: file.mime,
        size: snapshot.size,
        sha256: snapshot.sha256,
        bundleSha256: snapshot.bundleSha256,
        bundleSize: snapshot.bundleSize,
        fileId: file.id,
        openedAt: null,
        checkListedAt: null,
        createdAt: ctx.now(),
      });
      for (const { path: relPath, name, bytes, sha256, size } of snapshot.files) {
        const mime = /\.css$/i.test(name) ? 'text/css' : /\.m?js$/i.test(name) ? 'text/javascript' : undefined;
        const member = ctx.host.files!.put(tx, id, { name, bytes, sha256, ...(mime && { mime }) });
        insertArtifactFile(tx, {
          coordinatorId: id,
          n,
          version,
          relPath,
          fileId: member.id,
          name,
          mime: member.mime,
          size,
          sha256,
        });
      }
      if (last) reviewed(tx, id, { seq, kind: 'worker.call', content: { tool: 'submit_artifact' } }, [key]);
      if (last && reviewsPlans(coordinator.autopilotLevel)) {
        const files = beginReviews(tx, id, ctx.now(), [n]);
        if (files.length) askDeputy(ctx, tx, id, [], seq, files);
      }
      ctx.changed(id);
      return result();
    },
  };
  return def as ToolDef;
}
