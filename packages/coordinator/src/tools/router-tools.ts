import { parseArtifactId, withArtifactIds } from '../components/artifacts.ts';
import { ENTRY_ID, isEntryId } from '../entry-id.ts';
import { boardStatus, listBoard, boardRecord } from '../board.ts';
import { readOverview } from '../components/overview-card.ts';
import { coordinatorRecord, listOthers } from '../roster.ts';
import { latestRecap } from '../components/recap.ts';
import { composeBoardList, readToolText } from '@vibench/prompts';
import {
  composeDecisionRecorded,
  composeRouterList,
  composeStatusWritten,
  isBlank,
  LIST_ERRORS,
  muteCheckReceipt,
  muteReasonError,
  reminderCancelledText,
  reminderSetText,
  reminderTextError,
  ROUTER_TOOL_TEXT,
  taskNoteReadOption,
  type RouterToolName,
} from '@vibench/prompts';
import { z } from 'zod';
import {
  allDecisions,
  answerLinks,
  decisionId,
  decisionRow,
  linksOwnWords,
  missingIds,
  recordDecision,
} from '../components/decisions.ts';
import { flagRow } from '../components/flags.ts';
import { REMINDER_ID, reminderId, reminderRow } from '../components/reminders.ts';
import { writeStatus } from '../components/status.ts';
import { taskRow } from '../components/tasks.ts';
import { type Composed, composeDecisionRecord, composeEntryRecord, decisionLine } from '../composer/tools.ts';
import { type Ctx, coordinatorRow, taskCheckLimits } from '../context.ts';
import type { CoordinatorFiles, Tx } from '../host.ts';
import type { CoordinatorRow } from '../schema.ts';
import { currentRouterSession, textFilesFor } from '../control/router.ts';
import { questions } from '../components/questions.ts';
import { lastEntrySeq, insertReminder, patchFlag, setTaskCheck, settleReminder } from '../store.ts';
import { reject, type ToolDef } from './table.ts';
import type { ThreadReader } from '../entries.ts';
import { listEntries, outputOf, type Place, placeOf, readableEntry, recordOf, searchTool } from './thread-tools.ts';

// The Router's Status, Decision and reading tools (phase 5), its reminder tools (10b) and the mute of the checks
// (kb/plans/2026-12-22-coordinator-self-check.md).

const describe = <T extends z.ZodType>(schema: T, tool: RouterToolName, param: string): T =>
  schema.describe((ROUTER_TOOL_TEXT[tool].params as Record<string, string>)[param] ?? '');

const recordLink = z
  .string()
  .regex(withArtifactIds(/(?:E:|[DQ])[1-9]\d*/))
  .refine((id) => (id.startsWith('A') ? !!parseArtifactId(id) : !id.startsWith('E:') || isEntryId(id)));

/** list's entries: 20 unless told, never more than 100. */
const LIST_DEFAULT = 20;
const LIST_MAX = 100;

/** What of another Coordinator can be read: not its Workers, reminders and saved cards. */
const SHARED_RECORD = /^(?:E:|[TDQFA])[1-9]/;

interface Reading {
  /** null: a Worker that reads no entries. */
  reader: ThreadReader | null;
  allNotes: boolean;
  /** Given when the reader cannot open files. */
  files?: CoordinatorFiles;
}

/** One entry (E:129), Decision (D12) or other record, composed for the reader; undefined when there is none. */
function readRecord(ctx: Ctx, tx: Tx, place: Place, id: string, reading: Reading): Composed | undefined {
  const { reader, allNotes, files } = reading;
  const coordinatorId = place.coordinator.id;
  if (place.of.coordinator && !SHARED_RECORD.test(id)) return undefined;
  if (id === '/overview') return reader === 'router' ? readOverview(tx, coordinatorId) : undefined;
  if (id === '/recap') return reader === 'router' ? latestRecap(tx, coordinatorId) : undefined;
  if (REMINDER_ID.test(id) && reader !== 'router') return undefined;
  const limit = reader === 'router' ? ctx.limits.truncate : Infinity;
  if (isEntryId(id)) {
    const entry = reader ? readableEntry(tx, place, id) : undefined;
    return entry && composeEntryRecord(tx, entry, limit, reader === 'router' ? 'router' : 'worker', files);
  }
  if (!/^D[1-9]\d*$/.test(id)) {
    const historical = place.asOf !== undefined && lastEntrySeq(tx, coordinatorId) > place.asOf;
    if (historical && !/^Q[1-9]\d*$/.test(id)) return undefined;
    return boardRecord(ctx, tx, coordinatorId, id, limit, allNotes, place.asOf);
  }
  const decision = decisionRow(tx, coordinatorId, Number(id.slice(1)));
  return decision && decision.createdEntry <= (place.asOf ?? Infinity)
    ? composeDecisionRecord(tx, decision, limit)
    : undefined;
}

function coordinatorOf(tx: Tx, coordinatorId: string): CoordinatorRow {
  const coordinator = coordinatorRow(tx, coordinatorId);
  if (!coordinator) throw new Error(`no coordinator ${coordinatorId}`);
  return coordinator;
}

export function routerTools(ctx: Ctx, worker = false, fullContext = false): ToolDef[] {
  const words = readToolText(worker, fullContext);
  const reader: ThreadReader | null = !worker ? 'router' : fullContext ? 'advisor' : null;
  const statusArgs = z.object({
    goal: describe(z.string().min(1), 'write_status', 'goal').optional(),
    summary: describe(z.string().min(1), 'write_status', 'summary').optional(),
    next: describe(z.string().min(1), 'write_status', 'next').optional(),
    title: describe(z.string().min(1), 'write_status', 'title').optional(),
  });
  const writeStatusTool: ToolDef<z.infer<typeof statusArgs>> = {
    name: 'write_status',
    description: ROUTER_TOOL_TEXT.write_status.description,
    args: statusArgs,
    scope: 'local',
    sideEffect: true,
    handler(tx, context, args) {
      const coordinator = coordinatorOf(tx, context.caller.coordinatorId);
      const written = writeStatus(tx, coordinator, args, ctx.now());
      if (!written.ok) {
        if (written.rejected === 'first') reject({ kind: 'status_first', missing: written.missing });
        reject({ kind: written.rejected === 'title' ? 'status_title' : 'status_nothing' });
      }
      const titled = coordinator.statusUpdatedAt === null && written.userTitle === null;
      return {
        text: composeStatusWritten({
          parts: titled ? [...written.parts, 'title'] : written.parts,
          userTitle: written.userTitle,
        }),
      };
    },
  };

  const decisionArgs = z.object({
    chose: describe(z.string().min(1), 'record_decision', 'chose'),
    why: describe(z.string().min(1), 'record_decision', 'why'),
    links: describe(z.array(recordLink), 'record_decision', 'links').optional(),
  });
  const recordDecisionTool: ToolDef<z.infer<typeof decisionArgs>> = {
    name: 'record_decision',
    description: ROUTER_TOOL_TEXT.record_decision.description,
    args: decisionArgs,
    scope: 'local',
    sideEffect: true,
    handler(tx, context, args) {
      const coordinatorId = context.caller.coordinatorId;
      const links = args.links ?? [];
      const missing = missingIds(tx, coordinatorId, links);
      if (missing.length) reject({ kind: 'not_found', ids: missing });
      // A Question keeps its answer: one is linked only beside the user's own words or the Decision it changes.
      const answers = answerLinks(tx, coordinatorId, links);
      if (answers.length && !linksOwnWords(tx, coordinatorId, links)) reject({ kind: 'decision_answer', ids: answers });
      const decision = recordDecision(tx, coordinatorId, {
        chose: args.chose,
        why: args.why,
        links,
        entry: context.seq,
        at: ctx.now(),
      });
      const id = decisionId(decision.n);
      return { text: composeDecisionRecorded(id), links: [id] };
    },
  };

  const readStatusTool: ToolDef<Record<string, never>> = {
    name: 'read_status',
    description: words.status,
    args: z.object({}),
    scope: 'local',
    sideEffect: false,
    handler(tx, context) {
      // The entries before this call: the call being made is not one to read about.
      const coordinator = coordinatorOf(tx, context.caller.coordinatorId);
      const place = placeOf(tx, context, reader ?? 'advisor');
      const status = boardStatus(ctx, tx, coordinator, worker, place.beforeSeq, { asOf: place.asOf });
      return { text: status.text, links: status.ids };
    },
  };

  const entry = z.string().regex(ENTRY_ID).refine(isEntryId);
  const boardArgs = z.object({
    what: z
      .enum([
        ...(['tasks', 'flags', 'workers', 'decisions', 'questions', 'artifacts', 'worktrees', 'coordinators'] as const),
        ...(worker ? [] : (['reminders'] as const)),
        ...(reader ? (['entries'] as const) : []),
      ])
      .describe(words.what),
    archived: z.boolean().optional().describe(words.archived),
  });
  const listArgs = boardArgs
    .extend({
      before: describe(entry, 'list', 'before').optional(),
      around: describe(entry, 'list', 'around').optional(),
      limit: describe(z.number().int().min(1).max(LIST_MAX), 'list', 'limit').optional(),
      coordinator: describe(z.string().min(1), 'list', 'coordinator').optional(),
    })
    .refine((args) => args.what === 'entries' || (args.around === undefined && args.coordinator === undefined), {
      message: LIST_ERRORS.only,
    })
    .refine((args) => args.before === undefined || args.around === undefined, { message: LIST_ERRORS.both });
  const listTool: ToolDef<z.infer<typeof listArgs>> = {
    name: 'list',
    description: words.list,
    args: reader ? listArgs : boardArgs,
    scope: 'local',
    sideEffect: false,
    handler(tx, context, args) {
      const coordinatorId = context.caller.coordinatorId;
      const place = placeOf(tx, context, reader ?? 'advisor', args.coordinator);
      const { asOf } = place;
      if (args.what === 'coordinators') {
        // As they are now, which a deputy that judges by an earlier moment is not to see.
        if (asOf !== undefined) reject({ kind: 'not_found', ids: [args.what] });
        return listOthers(tx, context.coordinator, args.archived);
      }
      if (args.what === 'decisions') {
        const decisions = allDecisions(tx, coordinatorId).filter((d) => d.createdEntry <= (asOf ?? Infinity));
        return {
          text: composeRouterList({ what: 'decisions', lines: decisions.map(decisionLine) }),
          links: decisions.map((decision) => decisionId(decision.n)),
        };
      }
      if (args.what !== 'entries') {
        if (asOf !== undefined && lastEntrySeq(tx, coordinatorId) > asOf) {
          if (args.what !== 'questions') reject({ kind: 'not_found', ids: [args.what] });
          const rows = questions(tx, coordinatorId)
            .filter((q) => q.askedEntry <= asOf)
            .map((q) => ({
              ...q,
              status: 'open' as const,
              answer: null,
              answeredBy: null,
              cancelledBy: null,
              deputy: null,
            }));
          return composeBoardList({ kind: 'questions', rows });
        }
        return listBoard(ctx, tx, coordinatorId, args.what, args.archived);
      }
      return outputOf(place, listEntries(tx, place, { ...args, limit: args.limit ?? LIST_DEFAULT }));
    },
  };

  const recordArgs = z.object({
    id: z.string().min(1).describe(words.id),
    notes: z.literal('all').optional().describe(taskNoteReadOption),
  });
  const readArgs = recordArgs.extend({ coordinator: z.string().min(1).optional().describe(words.coordinator) });
  const readTool: ToolDef<z.infer<typeof readArgs>> = {
    name: 'read',
    description: words.read,
    args: reader ? readArgs : recordArgs,
    scope: 'local',
    sideEffect: false,
    handler(tx, context, args) {
      const named = coordinatorRow(tx, args.id);
      if (named?.hostTag === context.coordinator.hostTag && (args.coordinator ?? named.id) === named.id) {
        if (!reader) reject({ kind: 'coordinator_record', id: named.id });
        const place = placeOf(tx, context, reader, named.id);
        if (place.asOf !== undefined) reject({ kind: 'not_found', ids: [named.id] });
        const limit = reader === 'router' ? ctx.limits.truncate : Infinity;
        return outputOf(place, recordOf(place, coordinatorRecord(ctx, tx, named, limit)));
      }
      const place = placeOf(tx, context, reader ?? 'advisor', reader ? args.coordinator : undefined);
      const mode = reader === 'router' ? currentRouterSession(tx, context.coordinator.id)?.mode : undefined;
      const files = mode && textFilesFor(ctx.host, mode);
      const record = readRecord(ctx, tx, place, args.id, { reader, allNotes: args.notes === 'all', files });
      if (!record) reject({ kind: 'not_found', ids: [args.id] });
      return outputOf(place, recordOf(place, record));
    },
  };

  const tools = [writeStatusTool, recordDecisionTool, readStatusTool, listTool, readTool] as ToolDef[];
  if (reader) tools.push(searchTool(ctx, reader) as ToolDef);
  if (worker) return tools;

  const setReminderArgs = z.object({
    after_minutes: describe(z.number().min(1).max(10080), 'set_reminder', 'after_minutes'),
    text: describe(
      z.string().refine((text) => !isBlank(text) && Array.from(text).length <= 500, reminderTextError),
      'set_reminder',
      'text',
    ),
  });
  const setReminderTool: ToolDef<z.infer<typeof setReminderArgs>> = {
    name: 'set_reminder',
    description: ROUTER_TOOL_TEXT.set_reminder.description,
    args: setReminderArgs,
    scope: 'local',
    sideEffect: true,
    handler(tx, { caller }, args) {
      const createdAt = ctx.now();
      const dueAt = new Date(Date.parse(createdAt) + args.after_minutes * 60_000).toISOString();
      const n = insertReminder(tx, { coordinatorId: caller.coordinatorId, dueAt, text: args.text, createdAt });
      const id = reminderId(n);
      return { text: reminderSetText(id, dueAt), links: [id] };
    },
  };

  const cancelReminderArgs = z.object({ id: describe(z.string().regex(REMINDER_ID), 'cancel_reminder', 'id') });
  const cancelReminderTool: ToolDef<z.infer<typeof cancelReminderArgs>> = {
    name: 'cancel_reminder',
    description: ROUTER_TOOL_TEXT.cancel_reminder.description,
    args: cancelReminderArgs,
    scope: 'local',
    sideEffect: true,
    handler(tx, { caller }, { id }) {
      const n = Number(id.slice(1));
      const coordinatorId = caller.coordinatorId;
      if (settleReminder(tx, coordinatorId, n, 'cancelled', ctx.now()))
        return { text: reminderCancelledText(id), links: [id] };

      const reminder = reminderRow(tx, coordinatorId, n);
      if (!reminder) reject({ kind: 'reminder_missing', id });
      reject({ kind: reminder.status === 'fired' ? 'reminder_fired' : 'reminder_cancelled', id });
    },
  };

  const muteCheckArgs = z.object({
    id: describe(z.string().regex(/^[TF][1-9]\d*$/), 'mute_check', 'id'),
    minutes: describe(z.number().min(0), 'mute_check', 'minutes'),
    reason: describe(
      z.string().refine((text) => !isBlank(text) && Array.from(text).length <= 300, muteReasonError),
      'mute_check',
      'reason',
    ),
  });
  const muteCheckTool: ToolDef<z.infer<typeof muteCheckArgs>> = {
    name: 'mute_check',
    description: ROUTER_TOOL_TEXT.mute_check.description,
    args: muteCheckArgs,
    scope: 'local',
    sideEffect: true,
    handler(tx, { caller, coordinator }, { id, minutes, reason }) {
      const { coordinatorId } = caller;
      const n = Number(id.slice(1));
      const isTask = id.startsWith('T');
      const row = isTask ? taskRow(tx, coordinatorId, n) : flagRow(tx, coordinatorId, n);
      if (!row) reject({ kind: 'not_found', ids: [id] });
      if (['done', 'dropped', 'closed'].includes(row.status)) reject({ kind: 'check_over', id });

      const limits = taskCheckLimits(ctx, coordinator);
      const longest = isTask ? limits.muteTaskMaxMs : limits.muteFlagMaxMs;
      const asked = minutes * 60_000;
      const now = ctx.now();
      const until = asked > 0 ? new Date(Date.parse(now) + Math.min(asked, longest)).toISOString() : null;
      const mute = { checkMutedUntil: until, checkMuteReason: until && reason };
      // The time counts from here: once the mute is over, or from now when it is taken back.
      if (isTask) setTaskCheck(tx, coordinatorId, [n], { checkCount: 0, checkAt: now, ...mute });
      else patchFlag(tx, coordinatorId, n, mute);
      return { text: muteCheckReceipt({ id, until, cut: asked > longest }), links: [id] };
    },
  };

  return [...tools, setReminderTool, cancelReminderTool, muteCheckTool] as ToolDef[];
}
