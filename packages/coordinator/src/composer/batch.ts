import { btwQuestion } from '../components/btw.ts';
import { notCancelled } from '../entries.ts';
import { flagRow } from '../components/flags.ts';
import { replyTargets, type MessageRef } from '../components/message-refs.ts';
import { artifactId, displayArtifact, parseArtifactId } from '../components/artifacts.ts';
import { pageAt, pageFacts } from '../components/pages.ts';
import { entriesAbout, latestVersion, reviewRequests, reviewRows } from '../components/reviews.ts';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { SESSION_IMAGES_MAX, type SessionImage } from '@vibench/protocol';
import { isNativeImage } from '@vibench/sessions';
import { matchedKind, matchedSeq, visibleToRouter } from '../entries.ts';
import { localTime, previousRecap } from '../components/recap.ts';
import { broadcastInstructions, overviewInstructions, recapInstructions } from '@vibench/prompts';
import { waitsForUser } from '../components/deputy.ts';
import { questionRow, questions } from '../components/questions.ts';
import { entryId, isEntryId } from '../entry-id.ts';
import { displayArgs } from './call-args.ts';
import {
  approvalReminder,
  attachedTexts,
  autopilotReportText,
  fileReviewedText,
  type AutopilotSetting,
  autopilotSwitchedText,
  type DecidedInput,
  flagReminder,
  type HandledFlag,
  listedNotDone,
  notMentioned,
  proposalReminder,
  pointedSummary,
  type ShelvedFlag,
  shelfSummary,
  reviewReminder,
  type ReviewReminderReason,
  stillWaiting,
  submittedAfter,
  btwFirstInput,
  btwForRouter,
  composePointedMessage,
  composePrompt,
  composeRouterBatch,
  questionAnswersText,
  questionAnswersSummary,
  questionDecidedLine,
  questionDecidedText,
  guidelinesChangedText,
  type ModelsChanged,
  modelsChanged,
  preferenceChanged,
  type PreferenceView,
  type ThreadEntry,
  workerTurnText,
  workerNotificationText,
  workerEventText,
  sessionSwitchedText,
  switchRequestedText,
  type SessionSwitched,
  type QuestionAnswerItem,
  type RouterBatchEntryHeader,
} from '@vibench/prompts';
import type { CoordinatorFiles, Tx } from '../host.ts';
import { attachmentRows, pictureNumbers, picturesOf, shotOf } from '../components/attachments.ts';
import { assignedWorkerTasks, staleTaskApprovals } from '../components/tasks.ts';
import { type AttachmentRow, crdEntries, crdReplyFiles, crdWorkers, type EntryRow } from '../schema.ts';
import type {
  ChangedAnswer,
  Expects,
  GuidelinesChangedContent,
  MessageReview,
  QuestionAnswer,
  QuestionDecidedContent,
  RouterCallContent,
} from '../types.ts';
import { clip, cut, firstSentence, LINE_LIMIT } from './truncate.ts';
import { backgroundInput, clockRecordText } from './clocks.ts';
import { attachedText } from './attached-text.ts';
import { directRecordText } from './direct.ts';
import { interruptedRecordText } from './interrupted.ts';

// The batch (kb/plans/coordinator/coordinator-loop.md「Composer」). The words are @vibench/prompts'; here
// the values are read out, the long ones cut, and the time and the tag suffix given.

/** The preferred tag suffix: six base-36 characters from the host's random number. */
export function batchSuffix(random: number): string {
  return Math.floor(random * 36 ** 6)
    .toString(36)
    .padStart(6, '0');
}

function answerItems(entry: EntryRow): QuestionAnswerItem[] {
  const { answers, option, text } = entry.content;
  if (Array.isArray(answers)) {
    const changed = (entry.content.changed ?? []) as ChangedAnswer[];
    return (answers as QuestionAnswer[]).map((answer) => {
      const ref = `Q${answer.n}`;
      const hints = { needless: answer.needless, preferences: answer.preferences };
      if (answer.skipped) return { ref, skipped: true, ...hints };
      const was = changed.find(({ n }) => n === answer.n)?.from;
      return { ref, ...hints, option: answer.option, text: answer.text, ...(was !== undefined && { was }) };
    });
  }
  return [
    {
      ref: entry.links[0] ?? '',
      option: typeof option === 'string' ? option : undefined,
      text: typeof text === 'string' ? text : undefined,
    },
  ];
}

/** A brief pairs answers with their questions. Other readers keep the original batch format. */
export function answerText(
  entry: EntryRow,
  questions?: ReadonlyMap<string, string>,
  words: (text: string) => string = (text) => text,
): string {
  const items = answerItems(entry).map((item) => ({
    ...item,
    question: questions?.get(item.ref),
    ...(item.skipped || item.text === undefined ? {} : { text: words(item.text) }),
  }));
  const note = entry.content.note;
  return questionAnswersText(items, typeof note === 'string' ? words(note) : undefined);
}

function answerLine(entry: EntryRow, questions?: ReadonlyMap<string, string>): string {
  const items = answerItems(entry).map((item) => {
    const title = questions?.get(item.ref);
    // Leave room for the choice even when the question alone would fill the line.
    const question = title ? clip(title.replace(/\s+/gu, ' '), LINE_LIMIT / 2) : undefined;
    if (item.skipped) return { ...item, question };
    return {
      ref: item.ref,
      question,
      option: item.option === undefined ? undefined : firstSentence(item.option),
      text: item.text === undefined ? undefined : firstSentence(item.text),
      ...(item.was !== undefined && { was: firstSentence(item.was) }),
    };
  });
  const note = typeof entry.content.note === 'string' ? firstSentence(entry.content.note) : '';
  return clip([questionAnswersSummary(items), note].filter(Boolean).join(' · '));
}

function decidedItems({ content }: Pick<EntryRow, 'content'>, questions?: ReadonlyMap<string, string>): DecidedInput {
  const { decided, left, returned } = content as unknown as QuestionDecidedContent;
  return {
    decided: decided.map(({ n, ...taken }) => ({ ref: `Q${n}`, question: questions?.get(`Q${n}`), ...taken })),
    returned,
    left: left.map((n) => `Q${n}`),
  };
}

/** What the deputy took of a group, each beside its Question when their titles are given. */
export function decidedText(entry: Pick<EntryRow, 'content'>, questions?: ReadonlyMap<string, string>): string {
  return questionDecidedText(decidedItems(entry, questions));
}

/** What the user did with files and wrote on them in this message; handled: the Flag they report in it. */
function onFiles({ content }: Pick<EntryRow, 'content'>) {
  const refs = (content.refs ?? []) as MessageRef[];
  return {
    review: (content.review ?? []) as MessageReview[],
    comments: refs.filter((ref) => 'text' in ref).map((ref) => ref.to),
    shelved: content.shelved as ShelvedFlag | undefined,
    handled: content.handled as HandledFlag | undefined,
  };
}

/** The user's words, after what they did with files or the Flag they report; with neither, that they wrote on some (userWords has it all). */
function saidText(entry: EntryRow): string {
  const text = String(entry.content.text);
  const { review, comments, handled, shelved } = onFiles(entry);
  if (shelved) return [shelfSummary(shelved), text].filter(Boolean).join(' ');
  if (handled) return `[reports ${handled.flag} as handled] ${text}`;
  if (!review.length && (!comments.length || text.trim())) return text;
  const counts = new Map<string, number>();
  for (const id of comments) counts.set(id, (counts.get(id) ?? 0) + 1);
  const summary = '[' + pointedSummary(review, counts) + ']';
  return text.trim() ? summary + ' ' + text : summary;
}

/** What an entry says, whole: the user's words, a reply, or the content as JSON. */
export function entryText(entry: EntryRow): string {
  return renderEntryText(entry);
}

/** Only a full Router read or batch needs the history behind a check. */
function renderEntryText(entry: EntryRow, tx?: Tx): string {
  const content = entry.content as Record<string, unknown>;
  if (entry.kind === 'user.answer') return answerText(entry);
  if (entry.kind === 'user.message') return saidText(entry);
  if (entry.kind === 'worker.message') return String(content.text);
  if (entry.kind === 'router.turn_end' || entry.kind === 'worker.turn_end') return String(content.reply);
  if (entry.kind === 'system.event' && content.event === 'preference_changed')
    return preferenceChanged(content.preference as PreferenceView, content.dropped as string[]);
  if (entry.kind === 'system.event' && content.event === 'models_changed')
    return modelsChanged(content as unknown as ModelsChanged);
  if (entry.kind === 'system.event' && content.event === 'guidelines_changed') return ownGuidelinesText(entry);
  if (entry.kind === 'system.event' && content.event === 'question_decided') return decidedText(entry);
  if (entry.kind === 'system.event' && content.event === 'file_reviewed')
    return fileReviewedText(content as unknown as Parameters<typeof fileReviewedText>[0]);
  if (entry.kind === 'system.event' && content.event === 'autopilot_report')
    return autopilotReportText(content as unknown as Parameters<typeof autopilotReportText>[0]);
  if (entry.kind === 'system.event' && content.event === 'autopilot_switched')
    return autopilotSwitchedText(content.level as AutopilotSetting);
  if (entry.kind === 'system.event' && content.workerSession) return workerEventText(content, entry.links);
  if (entry.kind === 'system.event' && content.event === 'proposal_reminder') return proposalReminder(entry.links);
  if (entry.kind === 'system.event' && content.event === 'approval_reminder') return approvalReminder(entry.links);
  if (entry.kind === 'system.event' && content.event === 'flag_reminder') return flagReminder(entry.links);
  if (entry.kind === 'system.event' && content.event === 'review_reminder')
    return reviewReminder(content.files as { id: string; why: ReviewReminderReason }[]);
  if (entry.kind === 'system.event' && content.event === 'session_switched')
    return sessionSwitchedText(content as unknown as SessionSwitched, entry.links);
  if (entry.kind === 'system.event' && content.event === 'switch_requested')
    return switchRequestedText(content.model as Parameters<typeof switchRequestedText>[0]);
  const clock = clockRecordText(entry, tx);
  if (clock !== null) return clock;
  const direct = directRecordText(entry);
  if (direct !== null) return direct;
  if (entry.kind === 'system.event' && content.event === 'router_interrupted') return interruptedRecordText(entry);
  if (entry.kind === 'router.call' && !content.builtin)
    return JSON.stringify({ ...content, args: displayArgs(String(content.tool), content.args) });
  return JSON.stringify(content);
}

export function ownGuidelinesText(entry: Pick<EntryRow, 'content'>, brief = false): string {
  const { by, lines } = entry.content as unknown as GuidelinesChangedContent;
  return guidelinesChangedText(by, lines, brief);
}

/** Worker names are permanent within a Coordinator. Archived Workers still own their old replies. */
export function fullContextNames(tx: Tx, id: string): Set<string> {
  const rows = tx
    .select({ name: crdWorkers.name })
    .from(crdWorkers)
    .where(and(eq(crdWorkers.coordinatorId, id), eq(crdWorkers.fullContext, true)))
    .all();
  return new Set(rows.map((row) => row.name));
}

const WHOLE_EVENTS = [
  'user_cancelled_questions',
  'reminder_due',
  'preference_changed',
  'quota_alert',
  'guidelines_changed',
  'autopilot_switched',
  'autopilot_report',
  'file_reviewed',
  'question_decided',
];

/** What an entry says to the Router, with the truncation rules for its kind. files: as userWords takes them. */
export function entryBody(
  tx: Tx,
  entry: EntryRow,
  limit: number,
  fullContext?: ReadonlySet<string>,
  brief = false,
  files?: TextFiles,
): string {
  if (entry.kind === 'system.event' && entry.content.event === 'autopilot_report') {
    const report = entry.content as unknown as Parameters<typeof autopilotReportText>[0];
    const details = new Map<string, string>();
    for (const ref of report.started) {
      const n = parseArtifactId(ref)!.n;
      const event = entriesAbout(tx, entry.coordinatorId, n).find(
        (e) => e.kind === 'system.event' && e.content.event === 'file_reviewed' && e.content.id === ref,
      );
      const leave = event?.content.leave as { item: string }[] | undefined;
      if (leave?.length) details.set(ref, leave.map((c) => c.item).join(', '));
    }
    return autopilotReportText(report, details);
  }
  const text = renderEntryText(entry, tx);
  if (entry.kind === 'worker.turn_end') {
    const c = entry.content;
    if (c.btw) {
      const { asked } = c.btw as { asked: string[] };
      const questions = tx
        .select({ content: crdEntries.content })
        .from(crdEntries)
        .where(
          and(
            eq(crdEntries.coordinatorId, entry.coordinatorId),
            inArray(
              crdEntries.seq,
              asked.map((ref) => Number(ref.slice(2))),
            ),
            eq(crdEntries.kind, 'user.message'),
            eq(crdEntries.to, entry.from),
            notCancelled(),
          ),
        )
        .orderBy(crdEntries.seq)
        .all()
        .map(({ content }) => btwQuestion(String(content.text)) ?? String(content.text));
      const points = Array.from(text);
      return btwForRouter({
        questions,
        answer: points.slice(0, limit).join(''),
        more: points.length > limit ? entryId(entry.seq) : undefined,
      });
    }
    const replyLimit = (fullContext ?? fullContextNames(tx, entry.coordinatorId)).has(entry.from) ? Infinity : limit;
    const approvals = brief ? undefined : staleTaskApprovals(tx, entry.coordinatorId, { turn: entry.seq });
    const assigned = brief
      ? undefined
      : assignedWorkerTasks(tx, entry.coordinatorId, entry.from, entry.inBatch).map((t) => ({
          ...t,
          staleApproval: approvals?.get(t.n),
        }));
    return workerTurnText(
      cut(text, replyLimit),
      {
        ...c,
        proposals:
          !brief && Array.isArray(c.proposed)
            ? c.proposed.flatMap((ref: string) => questionRow(tx, entry.coordinatorId, Number(ref.slice(1))) ?? [])
            : undefined,
        background: backgroundInput(c.backgroundTaskDetails, entry.at),
        assigned,
        artifacts: Array.isArray(c.artifacts) ? submitted(tx, entry, c.artifacts, brief) : undefined,
        error: typeof c.error === 'string' ? cut(c.error, limit) : c.error,
      },
      entry.links.filter(isEntryId),
      tx
        .select({
          path: crdReplyFiles.path,
          artifact: crdReplyFiles.artifact,
          artifactVersion: crdReplyFiles.artifactVersion,
        })
        .from(crdReplyFiles)
        .where(
          and(
            eq(crdReplyFiles.coordinatorId, entry.coordinatorId),
            eq(crdReplyFiles.entry, entry.seq),
            eq(crdReplyFiles.unsubmitted, true),
          ),
        )
        .orderBy(asc(crdReplyFiles.n))
        .all()
        .map(({ path, artifact, artifactVersion }) => ({
          path,
          artifact: artifact === null ? null : artifactId(artifact, artifactVersion ?? 1),
        })),
      brief,
    );
  }
  if (entry.kind === 'user.message') return userWords(tx, entry, files);
  if (entry.kind === 'worker.message' && entry.to === 'router')
    return workerNotificationText(cut(text, limit), entry.expects === 'act', brief);
  if (entry.kind === 'user.answer') return text;
  if (entry.kind === 'system.event' && entry.content.event === 'router_interrupted')
    return interruptedRecordText(entry, tx);
  // Each reminder is bounded at creation and has already been settled by the time this entry is read. A quota alert
  // ends in the user's words, bounded by the file.
  if (entry.kind === 'system.event' && WHOLE_EVENTS.includes(String(entry.content.event))) return text;
  return cut(text, limit);
}

/**
 * The files of a turn with what the user is to check in each and, now, where the file stands with them; of a page,
 * what the sessions do not bear out, settled after the turn was recorded (workers/page-marks.ts).
 */
function submitted(
  tx: Tx,
  entry: EntryRow,
  artifacts: { id: string; for_user?: string; page?: unknown }[],
  brief: boolean,
) {
  const reviews = brief ? [] : reviewRows(tx, entry.coordinatorId);
  return artifacts.map((a) => {
    const id = displayArtifact(a.id);
    const row = reviews.find((review) => review.n === parseArtifactId(id)?.n);
    return {
      ...a,
      id,
      marks: a.page && pageAt(tx, entry.coordinatorId, id)?.row.pageChecks?.unmatched,
      forUser: a.for_user,
      review: row && {
        state: row.state,
        version: artifactId(row.n, row.version),
        entry: entryId(row.stateEntry),
      },
    };
  });
}

/** Compose the reply excerpt and attachment paths exactly as for other messages. */
export function btwInput(tx: Tx, entry: EntryRow) {
  const text = btwQuestion(String(entry.content.text))!;
  return btwFirstInput({ text: userWords(tx, { ...entry, content: { ...entry.content, text } }) });
}

/**
 * The user's words as an agent gets them: with attachments (9b), each placeholder replaced by the path on
 * the device, those not mentioned listed after; an attachment not delivered keeps its placeholder. files: for
 * a reader that cannot open them, what the text files say stands after it all.
 */
export function userWords(tx: Tx, entry: EntryRow, files?: TextFiles): string {
  return withTexts(tx, entry, message(tx, entry).text, files);
}

/** Where the bytes of attached files are read, for a Router that has no tool to open them. */
export type TextFiles = Pick<CoordinatorFiles, 'read'>;

const attachmentsOf = (tx: Tx, entry: EntryRow): AttachmentRow[] =>
  Array.isArray(entry.content.attachments) ? attachmentRows(tx, entry.coordinatorId, [entry.seq]) : [];

function withTexts(tx: Tx, entry: EntryRow, message: string, files?: TextFiles): string {
  if (!files) return message;
  const texts = attachmentsOf(tx, entry).flatMap(({ path, name, mime, fileId }) => {
    const text = path === null ? undefined : attachedText(mime, () => files.read(entry.coordinatorId, fileId));
    return text === undefined ? [] : { name, text };
  });
  return texts.length ? message + '\n\n' + attachedTexts(texts) : message;
}

const goesAsImage = (entry: EntryRow, a: AttachmentRow) => entry.to === 'router' && isNativeImage(a);

/**
 * Only the current batch sends images. Briefs, reads and Worker inputs keep paths. A picture in a comment stands under
 * it, and one not on the device is written as its placeholder.
 */
function message(tx: Tx, entry: EntryRow, imageOffset?: number): { text: string; images: SessionImage[] } {
  const refs = (entry.content.refs ?? []) as MessageRef[];
  const files = attachmentsOf(tx, entry);
  const pictures = refs.flatMap((ref) => ('text' in ref ? pictureNumbers(ref) : [])).flatMap((n) => files[n] ?? []);
  const attachments = files.flatMap((a) => {
    if (a.path === null) return [];
    const native = imageOffset !== undefined && goesAsImage(entry, a);
    return [{ itemId: a.fileId, name: a.name, mime: a.mime, size: a.size, path: a.path, native }];
  });
  const { text, images, shown } = composePrompt({
    description: String(entry.content.text),
    attachments,
    imageOffset,
    ...(pictures.length > 0 && { shown: pictures.map(({ fileId, name }) => ({ itemId: fileId, name })) }),
  });
  const { review, handled, shelved } = onFiles(entry);
  if (shelved) {
    const flag = flagRow(tx, entry.coordinatorId, Number(shelved.flag.slice(1)));
    const tasks = flag?.blocking ? flag.links.filter((ref) => /^T[1-9]\d*$/.test(ref)) : [];
    return { images, text: composePointedMessage(text, [], [], undefined, { ...shelved, tasks }) };
  }
  if (!refs.length && !review.length && !handled) return { text, images };
  const targets = replyTargets(tx, entry.coordinatorId, refs);
  const resolved = refs
    .map((ref) => {
      if (!('text' in ref)) {
        const row = targets.get(ref.to);
        return row && { to: ref.to, from: row.from, excerpt: entryLine(tx, row).text };
      }
      const said = { ...ref, pictures: picturesOf(ref, files).map(({ fileId }) => shown!.get(fileId)!) };
      if ('spot' in said) {
        const shot = shotOf(said, files);
        return { ...said, spot: { ...said.spot, shot: shot && shown!.get(shot.fileId)! } };
      }
      return 'item' in said ? { ...said, title: itemTitle(tx, entry.coordinatorId, said) } : said;
    })
    .filter((ref) => ref !== undefined);
  return { images, text: composePointedMessage(text, resolved, review, handled) };
}

/**
 * An entry in a list line: its id, kind, who it is from and its first sentence (a call: the call,
 * clipped). Words that are blank but have attachments, and are not on a file: the attachments' names.
 */
export function entryLine(tx: Tx, entry: EntryRow, questions?: ReadonlyMap<string, string>): ThreadEntry {
  const { seq, kind, from, to } = entry;
  if (kind === 'router.call') {
    const call = entry.content as unknown as RouterCallContent;
    return {
      seq,
      kind,
      from,
      text: '',
      call: {
        tool: call.tool,
        args: JSON.stringify(displayArgs(call.tool, call.args ?? {})),
        returned: entry.links.map(displayArtifact),
        rejected: entry.rejected,
        limit: LINE_LIMIT,
      },
    };
  }
  const text = kind === 'user.answer' ? answerLine(entry, questions) : lineText(tx, entry);
  return { seq, kind, from, to, text: text.replace(/[\r\n\u2028\u2029]/gu, ' ') };
}

function lineText(tx: Tx, entry: EntryRow): string {
  if (entry.kind === 'system.event' && entry.content.event === 'question_decided')
    return questionDecidedLine(decidedItems(entry));
  if (entry.kind === 'system.event' && entry.content.event === 'autopilot_switched')
    return autopilotSwitchedText(entry.content.level as AutopilotSetting, true);
  if (entry.kind === 'user.message' && Array.isArray(entry.content.attachments)) {
    const sentence = firstSentence(entryText(entry));
    if (sentence.trim()) return sentence;
    return clip(
      attachmentRows(tx, entry.coordinatorId, [entry.seq])
        .map((a) => a.name)
        .join(', '),
    );
  }
  return firstSentence(entryText(entry));
}

export function batchEntryHeader(
  entry: Pick<EntryRow, 'seq' | 'kind' | 'from' | 'to' | 'at' | 'expects'>,
): RouterBatchEntryHeader {
  return {
    id: entryId(entry.seq),
    kind: entry.kind,
    from: entry.from,
    to: entry.to === 'router' ? null : entry.to,
    at: entry.at,
    expects: entry.expects as Expects,
  };
}

/** The user can only write on an item the version has (message-refs.ts). */
function itemTitle(tx: Tx, id: string, { to, item }: { to: string; item: string }): string {
  return pageAt(tx, id, to)!.page.items.find((each) => each.id === item)!.title;
}

/** What the user's words on acceptance pages leave unsaid, a line each. */
function pageNotes(tx: Tx, entry: EntryRow): string[] {
  const { notMentioned: left, notDone } = pageFacts(tx, entry.coordinatorId, entry);
  return [
    ...left.map(({ version, items }) => notMentioned(version, items)),
    ...notDone.map(({ version, items }) => listedNotDone(version, items)),
  ];
}

/** The files the user dealt with in this message whose latest version is not the one they saw. */
function laterVersions(tx: Tx, entry: EntryRow): string[] {
  const { review, comments } = onFiles(entry);
  const seen = new Map<number, number>();
  for (const id of [...review.map(({ artifact }) => artifact), ...comments]) {
    const { n, version = 1 } = parseArtifactId(id)!;
    seen.set(n, Math.max(version, seen.get(n) ?? 0));
  }
  return [...seen].flatMap(([n, version]) => {
    const latest = latestVersion(tx, entry.coordinatorId, n);
    return latest.version > version ? [artifactId(n, latest.version)] : [];
  });
}

/** What the user still has in front of them: files first, then Questions, each named. The deputy's are not. */
function waitingIds(tx: Tx, id: string): string[] {
  return [
    ...reviewRequests(tx, id).flatMap((request) => request.artifacts.map((a) => a.id)),
    ...questions(tx, id)
      .filter(waitsForUser)
      .map((q) => 'Q' + q.n),
  ];
}

const dealtWith = (entry: EntryRow) => {
  if (entry.kind === 'user.answer') return true;
  const { review, comments } = onFiles(entry);
  return entry.kind === 'user.message' && review.length + comments.length > 0;
};

/** The entries that go in one batch. Each upload group fits one send: the next group and all later entries wait. */
export function oneBatch(tx: Tx, pending: EntryRow[]): EntryRow[] {
  let images = 0;
  const next = pending.findIndex((entry) => {
    if (entry.kind !== 'user.message') return false;
    images += attachmentsOf(tx, entry).filter((a) => a.path !== null && goesAsImage(entry, a)).length;
    return images > SESSION_IMAGES_MAX;
  });
  return next < 0 ? pending : pending.slice(0, next);
}

/** files: given when the Router the batch goes to cannot open files. */
export function composeBatch(
  tx: Tx,
  batch: EntryRow[],
  sentAt: string,
  suffix: string,
  limit: number,
  files?: TextFiles,
) {
  const images: SessionImage[] = [];
  const entries: Parameters<typeof composeRouterBatch>[0]['entries'] = [];
  /** The last entry in which the user dealt with something of what waits for them. */
  let dealt: { entry: EntryRow; at: number } | undefined;
  let names: ReadonlySet<string> | undefined;
  for (const entry of batch) {
    if (entry.kind === 'worker.turn_end') names ??= fullContextNames(tx, entry.coordinatorId);
    const user = entry.kind === 'user.message' ? message(tx, entry, images.length) : null;
    if (user) images.push(...user.images);
    let text = user
      ? withTexts(tx, entry, user.text, entry.to === 'router' ? files : undefined)
      : entryBody(tx, entry, limit, names);
    if (user && entry.content.broadcastModel) text += '\n\n' + broadcastInstructions(entry.seq);
    if (user && entry.content.overview) text += '\n\n' + overviewInstructions;
    if (user && entry.content.recap)
      text += '\n\n' + recapInstructions(localTime(entry.at), previousRecap(tx, entry.coordinatorId, entry.seq)?.seq);
    if (dealtWith(entry)) {
      if (user)
        text = [text, ...pageNotes(tx, entry), submittedAfter(laterVersions(tx, entry))].filter(Boolean).join('\n\n');
      dealt = { entry, at: entries.length };
    }
    entries.push({ ...batchEntryHeader(entry), text });
  }
  // Once, as things stand now: the Router could take one answer for the whole of what it asked (K8).
  const waiting = dealt && stillWaiting(waitingIds(tx, dealt.entry.coordinatorId));
  if (dealt && waiting) entries[dealt.at]!.text += '\n\n' + waiting;
  return { text: composeRouterBatch({ sentAt, suffix, entries }), images };
}

/** Retry the stored text. Recover the image order from its immutable inputs, never from paths in text. */
export function retryImages(tx: Tx, id: string, batch: number): SessionImage[] {
  const entries = tx
    .select()
    .from(crdEntries)
    .where(
      and(
        eq(crdEntries.coordinatorId, id),
        eq(crdEntries.inBatch, batch),
        visibleToRouter(),
        eq(matchedKind, 'user.message'),
        eq(crdEntries.to, 'router'),
      ),
    )
    .orderBy(matchedSeq)
    .all();
  // Batches created before the image limit was applied may span more than one upload group.
  return entries.flatMap((entry) => message(tx, entry, 0).images).slice(0, SESSION_IMAGES_MAX);
}
