import { flagWaits } from '../../lib/coordinator-flags.ts';
import {
  broadcastResult,
  globalErrors,
  BUILTIN_PREFERENCE_YAML,
  guidelineChanges,
  guidelinesProblem,
  modelText,
} from '@vibench/prompts';
import { effectivePreference } from '../../../../../packages/coordinator/src/preference/effective.ts';
import { followPreference } from '../../../../../packages/coordinator/src/preference/follow.ts';
import { ROUTER_AGENTS } from '../../../../../packages/coordinator/src/preference/router-agents.ts';
import type { ContextMakeup, ContextRow, ContextPage } from '@vibench/http';
import { changeAutopilot } from './autopilot.ts';
import type { ApiClient } from '@/lib/api/client.ts';
import type {
  DeckStartInput,
  CreateCoordinatorInput,
  CoordinatorModelChoice,
  CoordinatorRouterModelInput,
  CoordinatorPreference,
  CoordinatorPreferredModel,
  AgentEntry,
  AgentId,
  DeviceCoordinatorPreferenceResponse,
  CoordinatorArtifact,
  CoordinatorAttachment,
  CoordinatorEntryVNext,
  CoordinatorMessageReview,
  CoordinatorMeta,
  CoordinatorQuestion,
  CoordinatorQuestionGroupAnswerInput,
  CoordinatorRef,
  CoordinatorSpot,
  CoordinatorRouterMode,
  Item,
} from '@/lib/api/types.ts';
import { artifactId, parseArtifactId } from '@/lib/coordinator-artifacts.ts';
import { checkTitle } from '@/lib/coordinator-lifecycle.ts';
import { projectPresence } from './list-layout.ts';
import { answerInput, changeable, isJudging } from '@/lib/coordinator-question.ts';
import { filesOf, refPictures, refSpot } from '@/lib/coordinator-annotations.ts';
import { mentionedAtStart } from '@/lib/coordinator-mention.ts';
import { btwQuestion, EMPTY_BTW, questionWords } from '@/lib/coordinator-btw.ts';
import { canCancel, isCancelled, talkedInSession } from '@/lib/coordinator-thread.ts';
import { isBtw } from '@/lib/coordinator-view.ts';
import { fileKind } from '@/lib/files.ts';
import { isBlank } from '@/lib/forms.ts';
import { textOpening } from '@/lib/text-opening.ts';
import { ATTACHMENTS_PER_ISSUE } from '@vibench/connection/attachments';
import { composeDeckStart, QUESTIONS_CANCELLED_REASON, renderWithAttachments, WORKER_HANDBACK } from '@vibench/prompts';
import type { HeldUpload } from './attachments.ts';
import { markDocument } from '@vibench/connection/mark-document';
import { pageBlob, SAMPLE_IMAGE } from './files.ts';
import { record as activity } from './activities.ts';
import { routerCall, workerMessage, itemsOf, systemEvent, userMentions, userTalks } from '../coordinator/build.ts';
import { lastSaid } from '../coordinator/acceptance-pages.ts';
import { type DemoCoordinator, freshCoordinator } from '../coordinator/home-demo.ts';
import {
  blocksFor,
  blockView,
  cardsView,
  defaultsHeld,
  detailView,
  overviewView,
  questionGroupDetail,
  questionViews,
  metaView,
  routerView,
  summaryView,
  threadPageView,
} from '../coordinator/project.ts';
import { demoBtw, demoBtwAnswer, demoBtwArchived, demoBtwFurther, demoBtwLeft, demoEndWithBtw } from '../coordinator/btw-demo.ts';
import { verdictRefusal } from '../coordinator/reviews.ts';
import { searchView } from '../coordinator/search.ts';
import {
  demoAnswer,
  demoInterruptRouter,
  demoGuidelines,
  demoQuotaAlerts,
  demoRename,
  demoReopen,
  demoRetry,
  demoRouterStopped,
  demoReport,
  demoShelf,
  demoSend,
  demoStartFailed,
  demoSwitched,
  demoSwitchRequested,
  nextSeq,
  type WorkDemo,
  sentAs,
} from '../coordinator/work-demo.ts';
import { apiError, notFound, type Stage } from './stage.ts';
import { listItems } from './sessions.ts';
import { directoryEntries } from './agent-directory.ts';

// The Coordinators (kb/plans/coordinator/first-ui.md「HTTP 与数据」): listed, made, read page by page,
// spoken to, renamed, ended, reopened and retried. What a Coordinator holds and how its work goes on
// is the demo's (src/storybook/coordinator/): a story plays a step with `playCoordinator`, which
// pushes what the server would. A Worker's session is read and pushed by its own id like any session.

type Calls = Pick<
  ApiClient,
  | 'listCoordinators'
  | 'createCoordinator'
  | 'listCoordinatorWorkerItems'
  | 'getCoordinator'
  | 'getCoordinatorTask'
  | 'getCoordinatorQuestionGroup'
  | 'listCoordinatorCards'
  | 'markCoordinatorActive'
  | 'markCoordinatorRead'
  | 'markCoordinatorDeputySeen'
  | 'markCoordinatorArtifactOpened'
  | 'inspectContext'
  | 'getCoordinatorThread'
  | 'searchCoordinator'
  | 'getCoordinatorEntry'
  | 'getCoordinatorBlock'
  | 'sendCoordinatorMessage'
  | 'listCoordinatorAnnotations'
  | 'getCoordinatorPage'
  | 'cancelCoordinatorMessage'
  | 'interruptCoordinatorWorker'
  | 'archiveCoordinatorWorker'
  | 'takeOverCoordinatorWorker'
  | 'handBackCoordinatorWorker'
  | 'coordinatorFileUrl'
  | 'coordinatorFileInfo'
  | 'readCoordinatorFile'
  | 'coordinatorPageUrl'
  | 'coordinatorMarkUrl'
  | 'readCoordinatorFileText'
  | 'answerCoordinatorQuestionGroup'
  | 'cancelCoordinatorQuestions'
  | 'renameCoordinator'
  | 'getDeviceCoordinatorPreference'
  | 'updateCoordinator'
  | 'setCoordinatorGuidelines'
  | 'switchCoordinatorRouterModel'
  | 'setCoordinatorRouterThreshold'
  | 'switchCoordinatorRouter'
  | 'switchCoordinatorWorker'
  | 'setCoordinatorWorkerDisplay'
  | 'reloadCoordinatorPreference'
  | 'endCoordinator'
  | 'reopenCoordinator'
  | 'decideCoordinatorTool'
  | 'retryCoordinatorRouter'
  | 'interruptCoordinatorRouter'
>;

function login(entry?: AgentEntry): DeviceCoordinatorPreferenceResponse['agents'][number]['login'] {
  const answer = entry?.inspection;
  // Stale without an error is only older than a minute, and the Server goes by it.
  if (!answer || entry.error || entry.agent !== answer.agent) return 'unknown';
  if (answer.error && !['agent_not_found', 'agent_not_authenticated'].includes(answer.error.code)) return 'unknown';
  if (!answer.installed || answer.error?.code === 'agent_not_found') return 'not_installed';
  return answer.authenticated && !answer.error ? 'ready' : 'not_logged_in';
}

/** How long the Router takes to stop, for the page to be seen saying so. */
const ROUTER_STOPS_MS = 400;

function devicePreference(stage: Stage, deviceId: string): DeviceCoordinatorPreferenceResponse {
  if (!stage.device(deviceId).online)
    throw apiError({ status: 503, code: 'dispatcher_offline', message: 'Dispatcher 不在线' });
  const entries = directoryEntries(stage, deviceId);
  const agents = (['claude', 'codex', 'agy'] as const).map((agent) => {
    const entry = entries.find((e) => e.agent === agent && e.provider !== 'api');
    return { agent, canRunCoordinator: ROUTER_AGENTS.includes(agent), login: login(entry) };
  });
  const preference = fileSettings(stage, { deviceId, path: '' });
  preference.files = preference.files.filter((f) => f.scope === 'global');
  const coordinator = selected(preference.router.models);
  const worker = selected(preference.worker.models) ?? coordinator;
  const models =
    coordinator && worker
      ? {
          coordinator,
          worker,
          roles: preference.roles.map(({ name, models }) => ({ name, choice: selected(models) ?? worker })),
        }
      : null;
  return { preference, agents, models };
}
function selected(models: CoordinatorPreferredModel[]) {
  const choice = models.find((m) => m.choice)?.choice;
  return choice?.model ? { agent: choice.agent, model: choice.model, effort: choice.effort } : null;
}

/** One counter for every read, answer and push, as the server's process has one. */
let revision = 0;
const nextRev = () => ++revision;

export function coordinatorsOf(stage: Stage): DemoCoordinator[] {
  return (stage.world.coordinators ??= []);
}

export function coordinatorOf(stage: Stage, id: string): DemoCoordinator {
  const record = coordinatorsOf(stage).find((held) => held.id === id);
  if (!record) throw notFound();
  return record;
}

/** The items of an `as_` session, whichever Coordinator it is of; undefined when none has it. */
export function coordinatorSessionItems(stage: Stage, sessionId: string): Item[] | undefined {
  for (const record of coordinatorsOf(stage)) {
    const items = record.demo.sessions[sessionId];
    if (items) return items;
    if (record.demo.work.router.sessions.some((session) => session.id === sessionId)) return [];
    if (record.demo.work.workers.some((worker) => worker.sessions.some((session) => session.id === sessionId)))
      return [];
  }
  return undefined;
}

/** A push goes to every login: it says nothing of what one user has read. */
const NOT_SHARED = { readSeq: null, deputySeenSeq: null, deputyUnseen: null };

function pushCoordinator(stage: Stage, id: string): void {
  stage.push({
    type: 'coordinator.updated',
    rev: nextRev(),
    summary: { ...structuredClone(summaryView(coordinatorOf(stage, id))), ...NOT_SHARED },
  });
}

/**
 * Applies a change to what a Coordinator holds and pushes what the server would: the items its
 * sessions got or changed, to those subscribed, and the summary to everyone. `quiet` loses them all,
 * as a dropped connection does.
 */
/** Mirror coordinator-context.ts makeup: what the server knows of the session, and what its device counts. */
function makeupOf(stage: Stage, record: DemoCoordinator, sid: string): ContextMakeup {
  const { id, name, online } = stage.device(record.deviceId);
  const { session } = routerView(record);
  const worker = record.demo.work.workers.find(({ sessions }) => sessions.some((held) => held.id === sid));
  if (sid !== session?.id && !worker) throw notFound();
  const about = {
    agent: worker?.agent ?? session!.choice.agent,
    model: worker ? worker.model : session!.choice.model,
    effort: worker ? worker.observedEffort : (session!.observedEffort ?? session!.choice.effort),
    device: { id, name },
  };
  if (!online) return { ...about, state: 'offline', usedTokens: null, windowTokens: null };
  const counted = stage.world.contexts?.[sid];
  if (counted) return { ...about, ...structuredClone(counted) };
  const { usedTokens = null, windowTokens = null } = (worker ?? session!).contextUsage ?? {};
  if (usedTokens === null) return { ...about, state: 'empty', usedTokens, windowTokens };
  const [start, input, output] = [0.2, 0.05, 0.25].map((share) => Math.round(usedTokens * share)) as [number, number, number];
  const tokens = usedTokens - start - input - output;
  return {
    ...about,
    state: 'available',
    usedTokens,
    windowTokens,
    start: { tokens: start, parts: [] },
    input,
    output,
    summary: 0,
    tools: tokens > 0 ? [{ name: 'Bash', calls: 1, tokens, largest: [{ text: 'git status --short', tokens }] }] : [],
  };
}

export function playCoordinator(
  stage: Stage,
  id: string,
  change: (demo: WorkDemo) => WorkDemo,
  { quiet = false }: { quiet?: boolean } = {},
): void {
  const record = coordinatorOf(stage, id);
  // Each explicitly scripted change represents a separate second of work.
  stage.coordinatorElapsed += 1000;
  const before = record.demo.sessions;
  const state = record.demo.work.life.state;
  record.demo = change(record.live ? { ...record.demo, now: new Date() } : record.demo);
  if (state !== record.demo.work.life.state) lifecycle(stage, record, true);
  if (quiet) return;
  for (const [sessionId, items] of Object.entries(record.demo.sessions)) {
    const held = new Map((before[sessionId] ?? []).map((item) => [item.id, item]));
    for (const item of items) {
      const old = held.get(item.id);
      if (old === item) continue;
      stage.push({
        type: old ? 'session.item.updated' : 'session.item.created',
        sessionId,
        item: structuredClone(item),
      });
    }
  }
  pushCoordinator(stage, id);
}

/** The Server's autopilotChange (apps/server/src/http/schemas.ts). */
function autopilotChange(input: unknown): boolean {
  if (typeof input !== 'object' || input === null) return false;
  const { follow, level, minutes, ...unknown } = input as Record<string, unknown>;
  if (Object.keys(unknown).length) return false;
  if (follow !== undefined) return follow === true && minutes === undefined && level === undefined;
  return (
    ['off', 'low', 'mid', 'high'].includes(level as string) &&
    (minutes === undefined || [30, 60, 120].includes(minutes as number))
  );
}

/** The Server's noticeMute (apps/server/src/http/schemas.ts): until a time, or `null` until the user turns it off. */
function noticeMuteChange(input: unknown): boolean {
  if (typeof input !== 'object' || input === null) return input === null;
  const { until, ...unknown } = input as Record<string, unknown>;
  const time = typeof until === 'string' && /^\d{4}-\d\d-\d\dT.*(Z|[+-]\d\d:\d\d)$/.test(until) && !Number.isNaN(Date.parse(until));
  return (until === null || time) && !Object.keys(unknown).length;
}

const ended = () => apiError({ status: 409, code: 'coordinator_ended', message: '这个 Coordinator 已经结束' });
const invalid = (message: string) => apiError({ status: 400, code: 'invalid_request', message });

const MODES: readonly string[] = ['isolated', 'in-project'] satisfies CoordinatorRouterMode[];

function checkMode(mode: string): CoordinatorRouterMode {
  if (!MODES.includes(mode)) throw invalid('routerMode must be isolated or in-project');
  return mode as CoordinatorRouterMode;
}

/**
 * Another try of the Router's batch, in a new session (the fake always opens one), as packages/coordinator's
 * startAttempt opens it: only legacy coordinators without preferences keep the replaced session's
 * mode on automatic switches. Explicit switches are recorded in the Thread. A session
 * that cannot be opened (routerStartFails) leaves the Router stopped on start_failed, a request kept.
 */
function retryInNewSession(record: DemoCoordinator, demo: WorkDemo, asked: boolean): WorkDemo {
  if (record.routerStartFails !== undefined) return demoStartFailed(demo, record.routerStartFails, asked);
  const setting = record.routerMode ?? 'isolated';
  // The last registered session, the current one or one retired when the package gave up (lastRouterSession).
  const from = demo.work.router.session ?? demo.work.router.sessions.at(-1);
  const retried = demoRetry(demo);
  const opened = retried.work.router.session;
  if (opened) keepMode(record, opened.n, asked || record.preference || !from ? setting : sessionMode(record, from));
  return asked && from ? demoSwitched(retried, from.n) : retried;
}

/** The mode a Router session was opened with: as kept, else the one stamped on it, else the setting. */
function sessionMode(record: DemoCoordinator, session: { n: number; mode?: string }): string {
  return record.routerSessionModes?.[session.n] ?? session.mode ?? record.routerMode ?? 'isolated';
}

/** Session n keeps `mode` from here on, unless it has one already. */
function keepMode(record: DemoCoordinator, n: number, mode: string): void {
  if (record.routerSessionModes?.[n] !== undefined) return;
  record.routerSessionModes = { ...record.routerSessionModes, [n]: mode };
}

/**
 * The uploads the user's words go with, as the server takes them (coordinator-files.ts
 * takeAttachments): at most 20, each once, all held, no two of a name, or 409 attachments_invalid
 * and nothing taken. Each becomes a stored file of the Coordinator; the pretend device has it at once.
 */
/** The uploads a message names, as the server's takeAttachments checks them (409 attachments_invalid); none taken. */
function heldUploads(stage: Stage, ids: string[]): HeldUpload[] {
  const refuse = (message: string) => apiError({ status: 409, code: 'attachments_invalid', message });
  if (ids.length > ATTACHMENTS_PER_ISSUE) throw refuse(`一条消息最多 ${ATTACHMENTS_PER_ISSUE} 个附件`);
  if (new Set(ids).size !== ids.length) throw refuse('同一个附件出现了两次');
  const uploads = ids.map((upload) => stage.world.uploads?.[upload]);
  if (uploads.some((upload) => upload === undefined)) throw refuse('有附件的上传已过期或不存在，请重新添加');
  const held = uploads as HeldUpload[];
  const clash = held.find((upload, index) => held.findIndex((other) => other.name === upload.name) !== index);
  if (clash) throw refuse(`附件重名：${clash.name}`);
  return held;
}

function takeUploads(stage: Stage, uploads: HeldUpload[]): CoordinatorAttachment[] {
  return uploads.map((upload) => {
    const fileId = `cfl_${stage.newId()}`;
    (stage.world.fileUrls ??= {})[fileId] = upload.url;
    delete stage.world.uploads![upload.id];
    const { name, mime, size, width, height } = upload;
    return { fileId, name, mime, size, width, height, delivered: true };
  });
}

/**
 * Where the bytes of a Coordinator's stored file are: the address the story gave, its text (an HTML
 * page as a blob, same-origin like the server's), or for an Artifact that is an image a sample
 * screenshot. Undefined for a file the story holds nothing of, and for an Artifact whose content was cleared.
 */
function storedUrl(stage: Stage, id: string, fileId: string): string | undefined {
  const given = stage.world.fileUrls?.[fileId];
  if (given) return given;
  const artifacts = stage.world.coordinators?.find((each) => each.id === id)?.demo.work.artifacts ?? [];
  const held = storedFile(artifacts, fileId);
  if (!held || held.owner.clearedAt) return undefined;
  const text = stage.world.coordinatorTexts?.[fileId];
  const kind = fileKind(held.file.mime);
  if (kind === 'page' && text) return pageBlob(text);
  if (kind === 'image') return SAMPLE_IMAGE;
  return `data:${held.file.mime};charset=utf-8,${encodeURIComponent(text ?? '')}`;
}

/** An Artifact's snapshot or one of the files it brought, by the file's id, with the Artifact. */
function storedFile(artifacts: readonly CoordinatorArtifact[], fileId: string) {
  for (const owner of artifacts) {
    if (owner.fileId === fileId) return { owner, file: owner as { mime: string } };
    const file = owner.files.find((each) => each.fileId === fileId);
    if (file) return { owner, file };
  }
  return undefined;
}

/** As the Server's `file` (domain/coordinators.ts): the record of a cleared Artifact is there, its bytes are gone. */
function stillStored(record: DemoCoordinator, fileId: string): void {
  if (storedFile(record.demo.work.artifacts, fileId)?.owner.clearedAt)
    throw apiError({ status: 410, code: 'artifact_cleared', message: '这版 Artifact 的内容已清理' });
}

function workerOf(record: DemoCoordinator, name: string): DemoWorker {
  const worker = record.demo.work.workers.find((held) => held.name === name);
  if (!worker) throw apiError({ status: 404, code: 'not_found', message: 'Worker不存在' });
  return worker;
}

function open(stage: Stage, id: string): DemoCoordinator {
  const record = coordinatorOf(stage, id);
  if (record.demo.work.life.state === 'ended') throw ended();
  return record;
}

/**
 * Every item is checked before any Question closes; those naming one no longer open are ignored, but for one the
 * deputy took: the user's answer takes its place.
 */
function acceptedAnswers(
  rows: readonly CoordinatorQuestion[],
  items: CoordinatorQuestionGroupAnswerInput['answers'],
): CoordinatorQuestionGroupAnswerInput['answers'] {
  const seen = new Set<number>();
  return items.flatMap((item) => {
    const row = rows.find((each) => each.n === item.n);
    if (!row || seen.has(item.n)) throw invalid('Choose a different Question from this group for each answer');
    seen.add(item.n);
    if (row.status !== 'open' && !changeable(row)) return [];
    if (item.option !== undefined && !row.options.some((option) => option.name === item.option))
      throw invalid('Choose an option from this Question');
    const answer = answerInput(item.option, item.text ?? '');
    if (!answer) throw invalid('Choose an option or supply non-blank text');
    const { needless, differs, why } = item;
    return [
      { n: item.n, ...answer, ...(needless && { needless }), ...(differs && { differs }), ...(why && { why }) },
    ];
  });
}

function publishChange(stage: Stage, { id, projectId }: DemoCoordinator) {
  stage.push({ type: 'deck.changed', projectId, coordinatorId: id });
}

function lifecycle(stage: Stage, record: DemoCoordinator, changed: boolean) {
  projectPresence(stage, record);
  const { life, title, entries } = record.demo.work;
  const data = { coordinatorId: record.id, title };
  for (const id of record.issueIds ?? []) {
    const at = entries.at(-1)?.at;
    if (life.state === 'ended') activity(stage, id, 'coordinator_ended', data, null, null, at);
    else activity(stage, id, 'coordinator_started', { ...data, reopened: changed }, null, null, at);
  }
  stage.push({
    type: 'deck.changed',
    projectId: record.projectId,
    coordinatorId: record.id,
    issueIds: record.issueIds ?? [],
  });
}

/** What the device's agents can run, as the resolver takes it. */
function catalogOf(stage: Stage, deviceId: string) {
  const catalog: Parameters<typeof effectivePreference>[1]['catalog'] = {};
  for (const entry of directoryEntries(stage, deviceId)) {
    if (entry.provider === 'api') continue;
    const status = login(entry);
    if (status === 'ready')
      catalog[entry.agent] = Object.fromEntries(entry.inspection!.models.map((m) => [m.id, m.efforts]));
    else if (status !== 'unknown') catalog[entry.agent] = false;
  }
  return catalog;
}

/** The models of the Worker default and the roles; without its own, the default is the Coordinator's. */
function workerDefaults(
  { worker, roles }: Pick<CoordinatorPreference, 'worker' | 'roles'>,
  router: CoordinatorMeta['defaults']['router'],
): CoordinatorMeta['defaults'] {
  return {
    router,
    default: selected(worker.models) ?? router,
    ...Object.fromEntries(
      roles.flatMap((r) => {
        const choice = selected(r.models);
        return choice ? [[r.name, choice]] : [];
      }),
    ),
  };
}

/** The running session keeps what it was opened with. */
function keepRouterChoice(record: DemoCoordinator): void {
  const { session } = record.demo.work.router;
  if (session && record.routerChoice?.sessionId !== session.id)
    record.routerChoice = { sessionId: session.id, choice: defaultsHeld(record).router };
}

/**
 * The device's models changed: the Coordinator's words resolved again, with a record for the Router's reference
 * (packages/coordinator preference/runtime.ts followCatalog). Whether any changed.
 */
function followModels(stage: Stage, record: DemoCoordinator): boolean {
  if (!record.preference || record.demo.work.life.state === 'ended') return false;
  type Held = Parameters<typeof followPreference>[0];
  const followed = followPreference(record.preference as Held, catalogOf(stage, record.deviceId));
  const { moved, skipped } = followed;
  const router = selected(followed.preference.router.models);
  if (!router || (moved.length === 0 && skipped.length === 0)) return false;
  keepRouterChoice(record);
  const { provider } = defaultsHeld(record).router;
  const preference = { ...followed.preference, appliedAt: new Date(stage.now()).toISOString() };
  Object.assign(record, {
    preference,
    defaults: workerDefaults(preference, provider === 'api' && router.agent === 'claude' ? { ...router, provider } : router),
  });
  playCoordinator(stage, record.id, (demo) => {
    const content = { event: 'models_changed' as const, moved, skipped, preference };
    const entry = referenceRecord(nextSeq(demo), demo.now.toISOString(), content, []);
    return { ...demo, work: { ...demo.work, entries: [...demo.work.entries, entry] } };
  });
  publishChange(stage, record);
  return true;
}

/** A refresh asked the device's agents again: what they list now, and the open Coordinators that follow it. */
export function recheckAgents(stage: Stage, deviceId: string, agent?: AgentId): void {
  const found = stage.world.foundOnRefresh?.[deviceId];
  const held = found ?? stage.world.directories?.[deviceId];
  if (!held || !stage.device(deviceId).online) return;
  const before = stage.world.directories?.[deviceId] ?? stage.world.agents;
  const asked = (entry: AgentEntry) => agent === undefined || entry.agent === agent;
  const checkedAt = new Date(stage.now()).toISOString();
  const now = held.filter(asked).map((entry) => (entry.error ? entry : { ...entry, checkedAt, stale: false }));
  stage.world.directories = { ...stage.world.directories, [deviceId]: [...now, ...before.filter((e) => !asked(e))] };
  for (const record of coordinatorsOf(stage)) if (record.deviceId === deviceId) followModels(stage, record);
}

// The story's global file overrides the mode and roles. Use the real resolver for the
// remaining fields so that an installation with no Claude login can still preview its models.
function fileSettings(stage: Stage, { deviceId, path }: { deviceId: string; path: string }): CoordinatorPreference {
  const line = stage.world.coordinatorProjectErrorLine;
  const base = effectivePreference(
    [
      {
        scope: 'project',
        path: path + '/.agents/coordinator.yaml',
        state: line ? 'invalid' : 'missing',
        problems: line ? ['第 ' + line + ' 行：roles 应为列表'] : [],
        data: null,
      },
      {
        scope: 'global',
        path: '~/.agents/coordinator.yaml',
        state: 'ok',
        problems: [],
        data: { router: { read_project: true }, roles: [] },
      },
    ],
    { catalog: catalogOf(stage, deviceId), builtin: BUILTIN_PREFERENCE_YAML, appliedAt: new Date(stage.now()).toISOString() },
  );
  return { ...base, ...structuredClone(stage.world.coordinatorFile) };
}

/** GET /api/deck/preference: the files alone, with a model that cannot run kept as a problem. */
export function previewPreference(stage: Stage, projectId: string) {
  const project = stage.project(projectId);
  if (!stage.device(project.deviceId).online)
    throw apiError({ status: 503, code: 'dispatcher_offline', message: 'Dispatcher 不在线' });
  return fileSettings(stage, project);
}

function applyFile(
  stage: Stage,
  record: DemoCoordinator,
  input: Omit<CreateCoordinatorInput, 'projectId'>,
  dropped?: string[],
) {
  const { provider, routerMode, features } = input;
  const held = fileSettings(stage, { deviceId: record.deviceId, path: record.demo.work.where.cwd });
  const line = stage.world.coordinatorProjectErrorLine;
  if (dropped && line)
    throw apiError({
      status: 422,
      code: 'coordinator_preference_invalid',
      message: '项目文件 ' + held.files[0]!.path + ' 格式错误（第 ' + line + ' 行）',
    });
  let { routerModel } = input;
  const entries = directoryEntries(stage, record.deviceId);
  const runs = (agent: AgentId) => entries.some((entry) => entry.agent === agent && entry.canRunCoordinator);
  if (routerModel && !runs(routerModel.agent)) throw invalid('该 Agent 还不能运行 Coordinator');
  const available = (choice: CoordinatorModelChoice) => {
    const entry = entries.find(
      (e) => e.agent === choice.agent && (choice.agent !== 'claude' || e.provider === (provider ?? 'subscription')),
    );
    if (entry?.error && (entry.error.code === 'claude_halted' || (choice.agent === 'claude' && provider === 'api')))
      throw apiError({ ...entry.error, status: 409 });
    return (
      runs(choice.agent) &&
      login(entry) === 'ready' &&
      entry?.inspection?.models.some(
        (m) => m.id === choice.model && (choice.effort === null || m.efforts.includes(choice.effort)),
      )
    );
  };
  if (dropped && routerModel && !available(routerModel)) {
    dropped.push('router.models');
    routerModel = undefined;
  }
  const written = held.router.models.find((m) => m.choice)?.choice;
  const choice = routerModel ?? (written?.model ? { ...written, model: written.model } : undefined);
  if (!choice || !available(choice))
    throw apiError({
      status: 422,
      code: 'coordinator_model_unavailable',
      message: '设备上没有可用的 Coordinator 模型',
    });
  const router = choice.agent === 'claude' && provider === 'api' ? { ...choice, provider } : choice;
  const defaults = workerDefaults(held, router);
  const mode = routerMode === undefined ? (held.router.readProject ? 'in-project' : 'isolated') : checkMode(routerMode);
  const workerMessages = features?.worker_messages ?? held.router.workerMessages;
  const notify = features?.notify_router ?? held.router.notify;
  const overrides: CoordinatorPreference['overrides'] = [];
  if (routerModel) overrides.push({ path: 'router.models', by: 'start' });
  if (features?.worker_messages !== undefined) overrides.push({ path: 'router.workerMessages', by: 'start' });
  if (features?.notify_router !== undefined) overrides.push({ path: 'router.notify', by: 'start' });
  if (routerMode) overrides.push({ path: 'router.readProject', by: 'start' });
  const preference: CoordinatorPreference = {
    ...held,
    router: {
      ...(routerModel && { fileModels: held.router.models }),
      models: routerModel ? [{ text: modelText(choice), choice: routerModel, problem: null }] : held.router.models,
      notify,
      workerMessages,
      contextLimit: held.router.contextLimit,
      workHours: held.router.workHours,
      checks: held.router.checks,
      readProject: mode === 'in-project',
    },
    overrides,
  };
  const { session, sessions } = record.demo.work.router;
  const last = session ?? sessions.at(-1);
  if (last) keepMode(record, last.n, sessionMode(record, last));
  keepRouterChoice(record);
  Object.assign(record, { preference, defaults, routerMode: mode, notifyRouter: notify, workerMessages });
  return preference;
}

function prepare(stage: Stage, input: CreateCoordinatorInput) {
  const project = stage.project(input.projectId);
  const device = stage.device(project.deviceId);
  if (!device.online) throw apiError({ status: 503, code: 'dispatcher_offline', message: 'Dispatcher 不在线' });
  const where = { project: project.name, device: device.name, cwd: project.path };
  const record = freshCoordinator('crd_' + stage.newId(), project.id, device.id, where, new Date(stage.now()));
  applyFile(stage, record, input);
  return record;
}

// Like deckStartMetadata on the server, resolve labels at read time without
// changing the original message, its offsets or the Coordinator's own title.
function currentLabels(stage: Stage, projectId: string, entry: CoordinatorEntryVNext): CoordinatorEntryVNext {
  if (!entry.deckStart) return entry;
  const { deckStart, ...rest } = entry;
  const issues = deckStart.issues.flatMap(({ id }) => {
    const issue = stage.world.issues.find((i) => i.id === id && i.projectId === projectId);
    return issue ? [{ id, number: issue.number, title: issue.title }] : [];
  });
  return issues.length ? { ...rest, deckStart: { ...deckStart, issues } } : rest;
}

function startName(stage: Stage, projectId: string, raw: string) {
  if (typeof raw !== 'string' || checkTitle(raw)) throw invalid('名称无效');
  const title = raw.trim();
  if (!/^\d{2}-\d{2}$/.test(title)) return title;
  const since = Date.parse(stage.now()) - 30 * 86400_000;
  let next = 0n;
  for (const row of coordinatorsOf(stage)) {
    if (row.projectId !== projectId || (row.demo.work.life.state === 'ended' && Date.parse(row.createdAt) < since))
      continue;
    const match = row.demo.work.title?.match(/^(\d{2}-\d{2})(?:-(\d+))?$/);
    if (match?.[1] !== title) continue;
    const number = BigInt(match[2] ?? '0');
    if (number >= next) next = number + 1n;
  }
  return next ? title + '-' + next : title;
}

export function startDeck(stage: Stage, input: DeckStartInput) {
  const { issueIds, text, attachments = [] } = input;
  if (!issueIds.length && !attachments.length && isBlank(text)) throw invalid('请填写消息、选择 Issue 或添加附件');
  if (new Set(issueIds).size !== issueIds.length) throw invalid('请勿重复选择 Issue');
  const record = prepare(stage, input);
  const issues = issueIds.map((id) => {
    const issue = stage.world.issues.find((i) => i.id === id && i.projectId === input.projectId);
    if (!issue) throw invalid('所选 Issue 不在这个项目中');
    return { id, number: issue.number, title: issue.title };
  });
  const uploads = heldUploads(stage, attachments);
  record.issueIds = [...issueIds];
  if (input.title !== undefined) {
    record.demo = demoRename(record.demo, startName(stage, input.projectId, input.title));
  } else if (issues.length === 1) {
    // Match initialTitle in packages/coordinator.
    const line = issues[0]!.title.replace(/[\r\n\u0085\u2028\u2029]+/gu, ' ').trim();
    const title = [...line].slice(0, 80).join('').trimEnd();
    if (title) record.demo = demoRename(record.demo, title);
  }
  const {
    text: message,
    prefixEnd,
    userTextStart,
  } = composeDeckStart(
    issues.map((i) => i.number),
    text,
  );
  record.demo = demoSend(record.demo, message, takeUploads(stage, uploads));
  const entry = record.demo.work.entries.at(-1)!;
  const firstSeq = entry.seq;
  if (issues.length) entry.deckStart = { firstSeq, prefixEnd, userTextStart, issues };
  coordinatorsOf(stage).push(record);
  lifecycle(stage, record, false);
  pushCoordinator(stage, record.id);
  return { coordinator: detailView(record, nextRev()), firstSeq };
}

export function notifyRouter(
  stage: Stage,
  id: string,
  session: NonNullable<CoordinatorEntryVNext['session']>,
  turn: number,
  text: string,
) {
  if (open(stage, id).notifyRouter !== true) return false;
  playCoordinator(stage, id, (demo) => {
    const entry = workerMessage(nextSeq(demo), demo.now.toISOString(), session, turn, text);
    return { ...demo, work: { ...demo.work, entries: [...demo.work.entries, entry] } };
  });
  return true;
}

export function coordinatorCalls(stage: Stage): Calls {
  const answer = (record: DemoCoordinator) => ({
    rev: nextRev(),
    summary: summaryView(record),
    meta: metaView(record),
    router: routerView(record),
  });
  const act = (id: string, change: (demo: WorkDemo) => WorkDemo) => {
    playCoordinator(stage, id, change);
    return answer(coordinatorOf(stage, id));
  };
  function switchRouter(id: string, input?: CoordinatorRouterModelInput) {
    stage.coordinatorWrites.push({ call: 'switch-router', id });
    return stage.answer(input ? 'switchCoordinatorRouterModel' : 'switchCoordinatorRouter', () => {
      const record = open(stage, id);
      const { router, blocks } = record.demo.work;
      const now =
        router.state === 'stopped' && router.reason?.code !== 'end' && blocks.some((b) => b.state === 'processing');
      const switched = now ? ('now' as const) : router.sessions.length ? ('next' as const) : ('none' as const);
      if (input) {
        if (!stage.device(record.deviceId).online)
          throw apiError({ status: 503, code: 'dispatcher_offline', message: 'Dispatcher 不在线' });
        const prior = defaultsHeld(record);
        const chosen = 'model' in input ? input.model : undefined;
        const configured =
          chosen &&
          chosen.agent === prior.router.agent &&
          chosen.model === prior.router.model &&
          chosen.effort === prior.router.effort;
        const running =
          router.session &&
          (record.routerChoice?.sessionId === router.session.id ? record.routerChoice.choice : prior.router);
        if (
          configured &&
          (router.switchRequested ||
            !running ||
            (chosen.agent === running.agent && chosen.model === running.model && chosen.effort === running.effort))
        ) {
          const { meta, ...same } = answer(record);
          return { ...same, switched: router.switchRequested ? ('next' as const) : ('none' as const) };
        }
        const temp = { ...record };
        const file = applyFile(
          stage,
          temp,
          { routerModel: chosen, provider: prior.router.provider === 'api' ? 'api' : 'subscription' },
          chosen ? undefined : [],
        );
        const previous = record.preference ?? file;
        const overrides = previous.overrides.filter((o) => o.path !== 'router.models');
        if (chosen) overrides.push({ path: 'router.models', by: 'user' });
        const fileModels = chosen
          ? (previous.router.fileModels ??
            (previous.overrides.some((o) => o.path === 'router.models' && o.by !== 'session')
              ? undefined
              : previous.router.models))
          : undefined;
        if (!configured)
          record.preference = {
            ...previous,
            overrides,
            router: { ...previous.router, fileModels, models: file.router.models },
          };
        record.routerChoice = temp.routerChoice;
        const { agent, model, effort } = defaultsHeld(temp).router;
        record.defaults = { ...prior, router: defaultsHeld(temp).router };
        playCoordinator(stage, id, (demo) => {
          const entry = systemEvent(nextSeq(demo), demo.now.toISOString(), {
            event: 'switch_requested',
            who: 'router',
            model: { agent, model: model!, effort },
            ...(!chosen ? { followsFile: true as const } : {}),
          });
          return {
            ...demo,
            work: {
              ...demo.work,
              entries: [...demo.work.entries, { ...entry, to: null, expects: null }],
              router: { ...router, switchRequested: switched === 'next' },
            },
          };
        });
      } else if (switched === 'next' && !router.switchRequested) playCoordinator(stage, id, demoSwitchRequested);
      const { meta, ...result } = now ? act(id, (demo) => retryInNewSession(record, demo, true)) : answer(record);
      return { ...result, switched };
    });
  }
  return {
    listCoordinators: () =>
      stage.answer('listCoordinators', () => ({
        rev: nextRev(),
        coordinators: coordinatorsOf(stage)
          .map((r) => summaryView(r))
          .sort(
            (a, b) =>
              Number(a.state === 'ended') - Number(b.state === 'ended') ||
              (b.state === 'ended'
                ? (b.lastActivityAt ?? b.createdAt).localeCompare(a.lastActivityAt ?? a.createdAt)
                : b.lastUserAt.localeCompare(a.lastUserAt)) ||
              a.id.localeCompare(b.id),
          ),
      })),
    getDeviceCoordinatorPreference: (id) =>
      stage.answer('getDeviceCoordinatorPreference', () =>
        structuredClone(stage.world.devicePreference ?? devicePreference(stage, id)),
      ),
    createCoordinator: (projectId, provider, options) => {
      stage.coordinatorWrites.push({
        call: 'create',
        id: projectId,
        ...(provider && { provider }),
        ...options,
      });
      return stage.answer('createCoordinator', () => {
        const record = prepare(stage, { projectId, provider, ...options });
        coordinatorsOf(stage).push(record);
        projectPresence(stage, record);
        pushCoordinator(stage, record.id);
        publishChange(stage, record);
        return detailView(record, nextRev());
      });
    },
    getCoordinator: (id, have) =>
      stage
        .answer('getCoordinator', () => detailView(coordinatorOf(stage, id), nextRev()))
        .then((detail) => overviewView(detail, have)),
    getCoordinatorTask: (id, n) =>
      stage.answer('getCoordinatorTask', () => {
        if (!Number.isSafeInteger(n) || n < 1) throw invalid('Invalid Task number');
        const found = coordinatorOf(stage, id).demo.work.tasks.find((row) => row.n === n);
        if (!found) throw notFound();
        const { summary: _summary, latestNote: _latest, ...task } = found;
        return task;
      }),
    getCoordinatorQuestionGroup: (id, group) =>
      stage.answer('getCoordinatorQuestionGroup', () => {
        if (!Number.isSafeInteger(group) || group < 1) throw invalid('Invalid Question group');
        const found = questionGroupDetail(coordinatorOf(stage, id), group);
        if (!found) throw notFound();
        return found;
      }),
    listCoordinatorCards: (id, kind) =>
      stage.answer('listCoordinatorCards', () => ({ cards: cardsView(coordinatorOf(stage, id), kind) })),
    markCoordinatorActive: (id, { idleMs }) =>
      stage.answer('markCoordinatorActive', () => {
        coordinatorOf(stage, id);
        if (!Number.isInteger(idleMs) || idleMs < 0 || idleMs > 600_000) throw invalid('Invalid idleMs');
        return {};
      }),
    markCoordinatorRead: (id, { seq }) =>
      stage.answer('markCoordinatorRead', () => {
        const record = coordinatorOf(stage, id);
        if (!Number.isInteger(seq) || seq < 1 || seq >= nextSeq(record.demo)) throw invalid('Invalid seq');
        const settled = record.settledReply?.seq ?? 0;
        const before = record.readSeq ?? 0;
        record.readSeq = Math.max(before, seq);
        // The mark of what is new goes on the user's other pages too.
        if (before < settled && settled <= record.readSeq)
          stage.push({ type: 'deck.changed', projectId: record.projectId, coordinatorId: id });
        return { readSeq: record.readSeq };
      }),
    markCoordinatorDeputySeen: (id, { seq }) =>
      stage.answer('markCoordinatorDeputySeen', () => {
        const record = coordinatorOf(stage, id);
        if (!Number.isInteger(seq) || seq < 1 || seq >= nextSeq(record.demo)) throw invalid('Invalid seq');
        record.deputySeenSeq = Math.max(record.deputySeenSeq ?? 0, seq);
        return { deputySeenSeq: record.deputySeenSeq };
      }),
    // markArtifactOpened (packages/coordinator): the first time counts, and only then is anybody told.
    markCoordinatorArtifactOpened: (id, { n, version }) =>
      stage.answer('markCoordinatorArtifactOpened', () => {
        const record = coordinatorOf(stage, id);
        const held = record.demo.work.artifacts.find((each) => each.n === n && each.version === version);
        if (!held) throw notFound();
        if (held.unopened) {
          held.unopened = false;
          pushCoordinator(stage, id);
        }
        return {};
      }),
    listCoordinatorWorkerItems: (id, name, ordinal, query) =>
      stage.answer('listCoordinatorWorkerItems', () => {
        const worker = coordinatorOf(stage, id).demo.work.workers.find((held) => held.name === name);
        const session = worker?.sessions.find((held) => held.n === ordinal);
        if (!session) throw notFound();
        return { sessionId: session.id, ...listItems(stage, session.id, query) };
      }),
    inspectContext: (id, signal) => {
      const { work } = coordinatorOf(stage, id).demo;
      const sid = 'as_' + id;
      const rows: ContextRow[] = [];
      for (const e of work.entries) {
        const base = { sid, turn: e.turn, at: e.at, source: 'thread' as const };
        if (e.kind === 'router.call' || e.kind === 'worker.call') {
          const c = e.content;
          const text = JSON.stringify(c.args ?? {}, null, 2);
          const output = 'result' in c && typeof c.result === 'string' ? c.result : undefined;
          rows.push({
            ...base,
            key: 't' + e.seq,
            text,
            kind: 'call',
            tool: c.tool,
            length: text.length,
            pair: output ? 'u' + e.seq : undefined,
            state: output ? '完成' : '只保留引用',
          });
          if (output)
            rows.push({
              ...base,
              kind: 'result',
              key: 'u' + e.seq,
              text: output,
              length: output.length,
              pair: 't' + e.seq,
              tool: c.tool,
            });
        } else if (e.kind === 'user.message')
          rows.push({ ...base, key: 'i' + e.seq, text: e.content.text, length: e.content.text.length, kind: 'input' });
      }
      const check = (s: string) => {
        signal.throwIfAborted();
        if (s !== sid) throw notFound();
      };
      const find = (key: string) => {
        const row = rows.find((r) => r.key === key);
        if (!row) throw notFound();
        return row;
      };
      const page = (s: string, q?: string): ContextPage => {
        check(s);
        return {
          availability: 'offline',
          brief: { state: 'unknown' },
          first: rows.find((r) => r.kind === 'input'),
          rows: rows.map((r) => ({
            ...r,
            text: r.text.slice(0, 240),
            hits: q
              ? [...r.text.matchAll(new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'))].map((m) => m.index)
              : undefined,
          })),
        };
      };
      return {
        directory: async () => ({
          title: work.title ?? id,
          at: work.entries.at(-1)?.at ?? '',
          sessions: rows.length
            ? [
                {
                  id: sid,
                  name: 'Router',
                  router: true,
                  n: 1,
                  archived: false,
                  start: rows[0]!.at,
                  end: null,
                  device: work.where.device,
                  agent: '未知',
                  observed: null,
                  model: null,
                },
              ]
            : [],
        }),
        page: async (s) => page(s),
        search: async (input) => page(input.sid, input.query),
        makeup: (s) => {
          stage.contextReads.push(s);
          return stage.answer('inspectContext', () => {
            signal.throwIfAborted();
            return makeupOf(stage, coordinatorOf(stage, id), s);
          });
        },
        call: async (seq) => find('t' + seq),
        record: async (s, key, cursor = 0) => {
          check(s);
          const r = find(key),
            text = r.text.slice(cursor, cursor + 32768);
          return { row: { ...r, text }, next: cursor + text.length < r.length ? cursor + text.length : undefined };
        },
      };
    },
    getCoordinatorThread: (id, query = {}) => {
      stage.threadReads.push({ id, query: { ...query } });
      return stage.answer('getCoordinatorThread', () => {
        const record = coordinatorOf(stage, id);
        const page = threadPageView(record, query, nextRev());
        return { ...page, entries: page.entries.map((entry) => currentLabels(stage, record.projectId, entry)) };
      });
    },
    searchCoordinator: (id, input, signal) =>
      stage
        .answer('searchCoordinator', () => searchView(coordinatorOf(stage, id).demo, input))
        .then((found) => {
          signal.throwIfAborted();
          return found;
        }),
    getCoordinatorEntry: (id, seq) =>
      stage.answer('getCoordinatorEntry', () => {
        const record = coordinatorOf(stage, id);
        const entry = record.demo.work.entries.find((held) => held.seq === seq);
        if (!entry) throw apiError({ status: 404, code: 'entry_not_found', message: 'Thread 条目不存在' });
        return {
          rev: nextRev(),
          entry: currentLabels(stage, record.projectId, entry),
          blocks: blocksFor(record, [entry]),
        };
      }),
    getCoordinatorBlock: (id, n) =>
      stage.answer('getCoordinatorBlock', () => {
        const record = coordinatorOf(stage, id);
        if (!record.demo.work.blocks.some((block) => block.n === n)) throw notFound();
        const block = blockView(record, n);
        return { rev: nextRev(), block, attempts: block.attempts };
      }),
    // saveGroupAnswer (packages/coordinator/src/components/questions.ts) and its refusals, in its order.
    cancelCoordinatorQuestions: (id, group, input) => {
      stage.coordinatorWrites.push({ call: 'cancelQuestions', id, group, ...structuredClone(input) });
      return stage.answer('cancelCoordinatorQuestions', () => {
        const { numbers, reason } = input;
        const rows = open(stage, id).demo.work.questions.filter((q) => q.askedEntry === group);
        if (!rows.length) throw notFound();
        if (
          !Array.isArray(numbers) ||
          !numbers.length ||
          numbers.length > 6 ||
          Object.keys(input).some((k) => k !== 'numbers' && k !== 'reason') ||
          (reason !== undefined && typeof reason !== 'string')
        )
          throw invalid('Invalid cancellation');
        const targets = rows.filter((q) => numbers.includes(q.n)).sort((a, b) => a.n - b.n);
        if (targets.length !== numbers.length) throw invalid('Select distinct Questions from this group');
        if (targets.some((q) => q.status !== 'open'))
          throw apiError({ status: 409, code: 'question_not_open', message: 'A selected Question is closed' });
        const links = targets.map((q) => 'Q' + q.n);
        const text = reason?.trim() ? reason : null;
        playCoordinator(stage, id, (demo) => {
          const at = demo.now.toISOString();
          const entry = systemEvent(
            nextSeq(demo),
            at,
            { event: 'user_cancelled_questions', questions: links, ...(text && { reason: text }) },
            null,
            links,
          );
          const questions = demo.work.questions.map((q) =>
            !numbers.includes(q.n)
              ? q
              : {
                  ...q,
                  status: 'cancelled' as const,
                  cancelledBy: 'user' as const,
                  cancelReason: text,
                  statusSince: at,
                  updatedAt: at,
                },
          );
          return { ...demo, work: { ...demo.work, questions, entries: [...demo.work.entries, entry] } };
        });
        return {
          rev: nextRev(),
          questions: questionViews(coordinatorOf(stage, id)).filter((q) => q.askedEntry === group),
          entry: coordinatorOf(stage, id).demo.work.entries.at(-1)!,
        };
      });
    },
    answerCoordinatorQuestionGroup: (id, group, input) => {
      stage.coordinatorWrites.push({ call: 'answer', id, group, ...structuredClone(input) });
      return stage.answer('answerCoordinatorQuestionGroup', () => {
        open(stage, id);
        const asked = () =>
          coordinatorOf(stage, id)
            .demo.work.questions.filter((held) => held.askedEntry === group)
            .sort((a, b) => a.n - b.n);
        const rows = asked();
        if (!rows.length) throw notFound();
        const accepted = acceptedAnswers(rows, input.answers);
        const waiting = rows.filter((row) => row.status === 'open');
        if (accepted.length === 0 && waiting.length === 0)
          throw apiError({ status: 409, code: 'question_not_open', message: 'Question group is closed' });
        if (input.note !== undefined && typeof input.note !== 'string') throw invalid('Invalid note');
        // Only what the deputy still has, and no words: there is nothing to record.
        if (accepted.length === 0 && !input.note?.trim() && (input.change || waiting.every(isJudging)))
          throw invalid('Answer at least one Question');
        playCoordinator(stage, id, (demo) => demoAnswer(demo, group, accepted, input.note, input.change));
        return {
          rev: nextRev(),
          questions: questionViews(coordinatorOf(stage, id)).filter((q) => q.askedEntry === group),
          entry: coordinatorOf(stage, id).demo.work.entries.at(-1)!,
        };
      });
    },
    reloadCoordinatorPreference: (id) => {
      stage.coordinatorWrites.push({ call: 'reload', id });
      return stage.answer('reloadCoordinatorPreference', () => {
        const record = open(stage, id);
        const overrides = record.preference?.overrides ?? [];
        const selected = (path: string) => overrides.some((o) => o.by !== 'session' && o.path === path);
        const dropped = overrides.filter((o) => o.by === 'session').map((o) => o.path);
        const { agent, model, effort, provider } = defaultsHeld(record).router;
        const preference = applyFile(
          stage,
          record,
          {
            provider: provider === 'api' ? 'api' : 'subscription',
            routerMode: selected('router.readProject') ? record.routerMode : undefined,
            routerModel: selected('router.models') && model ? { agent, model, effort } : undefined,
            features: {
              notify_router: selected('router.notify') ? record.notifyRouter : undefined,
              worker_messages: selected('router.workerMessages') ? record.workerMessages : undefined,
            },
          },
          dropped,
        );
        const { router: _router, ...updated } = act(id, (demo) => {
          const override = preference.overrides.find((o) => o.path === 'router.models');
          if (override && overrides.some((o) => o.path === override.path && o.by === 'user')) override.by = 'user';
          const event = systemEvent(nextSeq(demo), preference.appliedAt, {
            event: 'preference_changed',
            preference,
            dropped,
          });
          return { ...demo, work: { ...demo.work, entries: [...demo.work.entries, event] } };
        });
        publishChange(stage, record);
        return { ...updated, dropped };
      });
    },
    // CoordinatorService.say and the package's say (commands.ts): to the Router, or to a Worker and its refusals.
    sendCoordinatorMessage: (
      id,
      text,
      attachments = [],
      { to, via, takenOver, reactivate, refs = [], review = [], handled, shelve, sendId, model } = {},
    ) => {
      stage.coordinatorWrites.push({
        call: 'send',
        id,
        text,
        ...(to !== undefined && { name: to }),
        ...(via !== undefined && { via }),
        ...(reactivate !== undefined && { reactivate }),
        ...(refs.length > 0 && { refs }),
        ...(review.length > 0 && { review }),
        ...(shelve && { shelve }),
        ...(handled !== undefined && { handled }),
        ...(model && { model }),
        ...(attachments.length > 0 && {
          files: attachments.map((upload) => stage.world.uploads?.[upload]?.name ?? upload),
        }),
      });
      return stage.answer('sendCoordinatorMessage', () => {
        // Sent again under the same name: the entry it wrote then, whatever has changed since.
        const written =
          sendId !== undefined && coordinatorOf(stage, id).demo.work.entries.find((entry) => entry.sendId === sendId);
        if (written) return { rev: nextRev(), entry: written };
        const record = open(stage, id);
        const question = btwQuestion(text);
        if (question === null && model !== undefined) throw badMessage('只有 /btw 可以指定模型。');
        if (question !== null && via === undefined) {
          if (question === '') throw badMessage(EMPTY_BTW);
          if (review.length > 0 || refs.some((ref) => 'text' in ref))
            throw badMessage('对文件的意见只发给 Coordinator。要顺便问，请另发一条。');
          if ([to, takenOver, reactivate, handled, shelve].some((v) => v !== undefined))
            throw badMessage('请单独发送 /btw 问题。');
          checkRefs(record, refs, [], null);
          const files = takeUploads(stage, heldUploads(stage, attachments));
          const { agent, model: usual, effort } = defaultsHeld(record).default!;
          const choice = model ?? { agent, model: usual!, effort };
          playCoordinator(stage, id, (demo) => demoBtw(demo, text, choice, { files, refs, sendId }));
          publishChange(stage, record);
          answerLater(stage, record, record.demo.work.workers.at(-1)!.name);
          return { rev: nextRev(), entry: record.demo.work.entries.at(-1)! };
        }
        if (shelve) {
          if (
            attachments.length ||
            refs.length ||
            review.length ||
            [to, via, takenOver, reactivate, handled].some((v) => v !== undefined) ||
            (!shelve.on && !isBlank(text))
          )
            throw apiError({ status: 400, code: 'invalid_message', message: '搁置 Flag 时只能写附言。' });
          const flag = record.demo.work.flags.find(({ n }) => shelve.flag === 'F' + n);
          if (!flag) throw notFound();
          if (shelve.on && !flagWaits(flag))
            throw apiError({
              status: 409,
              code: 'flag_not_waiting',
              message: flag.status === 'closed' ? '这个 Flag 已经关闭。' : '这个 Flag 已经不在等你处理。',
            });
          if (!shelve.on && !flag.shelved)
            throw apiError({ status: 409, code: 'flag_not_shelved', message: '这个 Flag 现在没有搁置。' });
          playCoordinator(stage, id, (demo) => demoShelf(demo, flag, shelve.on, text, sendId));
          publishChange(stage, record);
          return { rev: nextRev(), entry: record.demo.work.entries.at(-1)! };
        }
        if (handled !== undefined) {
          if (
            attachments.length > 0 ||
            [to, via, takenOver, reactivate].some((v) => v !== undefined) ||
            refs.length ||
            review.length
          )
            throw invalid('报告 Flag 已处理时只能写附言，只发给 Coordinator。');
          const flag = record.demo.work.flags.find(({ n }) => handled === `F${n}`);
          if (!flag) throw notFound();
          playCoordinator(stage, id, (demo) => demoReport(demo, flag, text, sendId));
          publishChange(stage, record);
          return { rev: nextRev(), entry: record.demo.work.entries.at(-1)! };
        }
        const annotates = refs.some((ref) => 'text' in ref);
        if (isBlank(text) && attachments.length === 0 && !annotates && !review.length) throw invalid('消息不能是空的');
        if (
          review.some(({ verdict }) => verdict === 'read') &&
          (review.length !== 1 || text || refs.length || attachments.length)
        )
          throw badMessage('标为已读时不能同时发意见、附件或其他表态');
        checkRefs(record, refs, review, to ?? mentionedAtStart(text), via);
        if (to === undefined && (via !== undefined || reactivate !== undefined))
          throw invalid('指定 Worker 后才能在会话里直接谈或重新启用');
        // As the server (coordinators.ts say): the uploads are taken first, in the transaction a refusal rolls back.
        const uploads = heldUploads(stage, attachments);
        checkPictures(refs, uploads);
        const worker = addressee(record, text, to);
        if (worker && isBtw(worker)) {
          if (via !== 'session') throw notAllowed('请打开顺便问的 Worker 接着问。');
          const files = takeUploads(stage, uploads);
          playCoordinator(stage, id, (demo) => demoBtwFurther(demo, worker.name, text, { files, sendId }));
          publishChange(stage, record);
          answerLater(stage, record, worker.name);
          return { rev: nextRev(), entry: record.demo.work.entries.at(-1)! };
        }
        if (worker?.status === 'archived' && !(to !== undefined && reactivate === true))
          throw refused('worker_archived', `Worker ${worker.name} is archived`);
        if (via === 'session' && typeof takenOver !== 'boolean') throw invalid('请提供接管状态');
        if (via === 'session' && takenOver !== !!worker?.takeover)
          throw refused('takeover_changed', '接管状态刚变了，请确认后再发');
        checkVerdicts(record, review);
        const files = takeUploads(stage, uploads);
        playCoordinator(stage, id, (demo) =>
          worker
            ? demoToWorker(demo, id, worker.name, text, via, files, sendId)
            : demoSend(demo, text, files, refs, review, sendId),
        );
        publishChange(stage, record);
        const entry = record.demo.work.entries.at(-1)!;
        return { rev: nextRev(), entry };
      });
    },
    // readArtifactAnnotations (reads.ts): what the messages the Router sees said of this version.
    listCoordinatorAnnotations: (id, artifact) =>
      stage.answer('listCoordinatorAnnotations', () => {
        const record = coordinatorOf(stage, id);
        if (!hasVersion(record, artifact)) throw notFound();
        const annotations = [...record.demo.work.entries]
          .sort((a, b) => a.seq - b.seq)
          .flatMap((entry) => {
            if (entry.kind !== 'user.message' || isCancelled(entry) || talkedInSession(entry)) return [];
            return (entry.content.refs ?? []).flatMap((ref) =>
              ref.to === artifact && 'text' in ref
                ? [
                    {
                      entry: entry.seq,
                      at: entry.at,
                      quote: 'quote' in ref ? ref.quote : null,
                      item: 'item' in ref ? ref.item : null,
                      file: ('file' in ref && ref.file) || null,
                      spot: refSpot(entry, ref),
                      text: ref.text,
                      images: refPictures(entry, ref),
                    },
                  ]
                : [],
            );
          });
        return { annotations };
      }),
    // artifactPage (reads.ts): kept with the version, also once its files are cleared.
    getCoordinatorPage: (id, artifact) =>
      stage.answer('getCoordinatorPage', () => {
        const { pages = {}, pageChecks, pageMarks, demo } = coordinatorOf(stage, id);
        const page = pages[artifact];
        const held = demo.work.artifacts.find((each) => artifactId(each) === artifact);
        if (!page || !held) throw notFound();
        return structuredClone({
          page,
          said: lastSaid(demo.work.entries, pages, artifact),
          checked:
            page.kind === 'plan'
              ? null
              : (pageChecks?.[artifact] ?? { by: 'self', worker: held.worker, entry: held.turnEndEntry }),
          // Settled when the turn ends (workers/page-marks.ts).
          unmatched: held.turnEndEntry === null ? [] : (pageMarks?.[artifact] ?? []),
        });
      }),
    // cancelMessage (commands.ts): words nobody was given yet, never sent from then on. Again: nothing changes.
    cancelCoordinatorMessage: (id, seq) => {
      stage.coordinatorWrites.push({ call: 'cancel', id, seq });
      return stage.answer('cancelCoordinatorMessage', () => {
        const record = open(stage, id);
        const find = () => coordinatorOf(stage, id).demo.work.entries.find((entry) => entry.seq === seq);
        const said = find();
        if (said?.kind !== 'user.message')
          throw apiError({ status: 404, code: 'entry_not_found', message: '没有这条消息' });
        if (!isCancelled(said)) {
          if (said.placement.held === 'dropped')
            throw refused('message_not_sent', 'the message was not sent: there is nothing to cancel');
          if (!canCancel(said)) throw refused('message_already_sent', 'the message was already sent');
          playCoordinator(stage, id, (demo) => demoCancel(demo, seq));
          publishChange(stage, record);
        }
        return { rev: nextRev(), entry: find()! };
      });
    },
    // interruptWorker (commands.ts): only a Worker with a turn going on.
    interruptCoordinatorWorker: (id, name) => {
      stage.coordinatorWrites.push({ call: 'interrupt', id, name });
      return stage.answer('interruptCoordinatorWorker', () => {
        const worker = workerOf(open(stage, id), name);
        if (worker.status !== 'active' || !worker.interruptible)
          throw refused('worker_not_working', `Worker ${name} is not working: there is no turn to interrupt`);
        playCoordinator(stage, id, (demo) => demoInterrupt(demo, name));
        return { rev: nextRev(), entry: coordinatorOf(stage, id).demo.work.entries.at(-1)! };
      });
    },
    archiveCoordinatorWorker: (id, name) => {
      stage.coordinatorWrites.push({ call: 'archive', id, name });
      return stage.answer('archiveCoordinatorWorker', () => {
        const worker = workerOf(open(stage, id), name);
        if (worker.status !== 'active') throw refused('worker_archived', 'Worker 已归档');
        playCoordinator(stage, id, (demo) => demoArchive(demo, name));
        return { rev: nextRev(), entry: coordinatorOf(stage, id).demo.work.entries.at(-1)! };
      });
    },
    takeOverCoordinatorWorker: (id, name) =>
      stage.answer('takeOverCoordinatorWorker', () => {
        const worker = workerOf(open(stage, id), name);
        if (isBtw(worker)) throw notAllowed(BTW_KEPT);
        if (worker.status !== 'active') throw refused('worker_archived', 'Worker 已归档');
        if (worker.takeover) throw refused('worker_taken_over', '已经接管');
        playCoordinator(stage, id, (demo) => {
          const since = demo.now.toISOString();
          return {
            ...demo,
            work: {
              ...demo.work,
              workers: changeWorker(demo, name, (held) => ({
                ...held,
                takeover: { since, talked: false },
                takeoverAsked: true,
              })),
              entries: [
                ...demo.work.entries,
                referenceRecord(nextSeq(demo), since, { event: 'taken_over', worker: name }, [name]),
              ],
            },
          };
        });
        return { rev: nextRev(), entry: coordinatorOf(stage, id).demo.work.entries.at(-1)! };
      }),
    handBackCoordinatorWorker: (id, name, summary = true) => {
      stage.coordinatorWrites.push({ call: 'hand-back', id, name });
      return stage.answer('handBackCoordinatorWorker', () => {
        const worker = workerOf(open(stage, id), name);
        if (isBtw(worker)) throw notAllowed(BTW_KEPT);
        if (worker.status !== 'active' || !worker.takeover)
          throw refused('nothing_to_hand_back', `Worker ${name} has no direct conversation to hand back`);
        playCoordinator(stage, id, (demo) => demoHandBack(demo, name, summary));
        return { rev: nextRev(), entry: coordinatorOf(stage, id).demo.work.entries.at(-1)! };
      });
    },
    // A Coordinator's stored files read where their upload was read (the story's own bytes), or, an
    // Artifact's, as the text the story gave it; a fragment's skeleton is not played here.
    coordinatorFileUrl: (id, fileId) => storedUrl(stage, id, fileId) ?? `/api/coordinators/${id}/files/${fileId}`,
    coordinatorFileInfo: (id, fileId) =>
      stage.answer('coordinatorFileInfo', () => {
        const record = coordinatorOf(stage, id);
        const { work } = record.demo;
        stillStored(record, fileId);
        const file =
          work.entries.flatMap((entry) => entry.attachments ?? []).find((file) => file.fileId === fileId) ??
          work.artifacts.find((file) => file.fileId === fileId);
        if (!file) throw notFound();
        return { name: file.name, mime: file.mime, size: file.size };
      }),
    readCoordinatorFile: async (id, fileId) => {
      const url = await stage.answer('readCoordinatorFile', () => {
        stillStored(coordinatorOf(stage, id), fileId);
        const held = storedUrl(stage, id, fileId);
        if (!held) throw notFound();
        return held;
      });
      return (await fetch(url)).blob();
    },
    coordinatorPageUrl: (id, fileId) =>
      storedUrl(stage, id, fileId) ?? `/api/coordinators/${id}/files/${fileId}?view=page`,
    coordinatorMarkUrl: (id, fileId) => {
      const text = stage.world.fileUrls?.[fileId] ? undefined : stage.world.coordinatorTexts?.[fileId];
      return (
        (text && storedUrl(stage, id, fileId) && pageBlob(markDocument(text))) ??
        storedUrl(stage, id, fileId) ??
        `/api/coordinators/${id}/files/${fileId}?view=mark`
      );
    },
    readCoordinatorFileText: (id, fileId, limit) => {
      stage.fileReads.push(fileId);
      return stage.answer('readCoordinatorFileText', () => {
        stillStored(coordinatorOf(stage, id), fileId);
        const text = stage.world.coordinatorTexts?.[fileId];
        if (text === undefined) throw notFound();
        return textOpening(new TextEncoder().encode(text), limit);
      });
    },
    renameCoordinator: (id, title) => {
      stage.coordinatorWrites.push({ call: 'rename', id, text: title });
      return stage.answer('renameCoordinator', () => {
        const record = open(stage, id);
        const problem = checkTitle(title);
        if (problem) throw invalid(problem);
        const { router: _router, ...renamed } = act(id, (demo) => demoRename(demo, title));
        publishChange(stage, record);
        return renamed;
      });
    },
    updateCoordinator: (id, input) => {
      const { title, quotaAlerts: on, autopilot, noticeMute: mute, ...unknown } = input;
      stage.coordinatorWrites.push({
        call: 'update',
        id,
        ...(title !== undefined && { text: title }),
        ...(on !== undefined && { quotaAlerts: on }),
        ...(autopilot !== undefined && { autopilot }),
        ...(mute !== undefined && { noticeMute: mute }),
      });
      return stage.answer('updateCoordinator', () => {
        const record = open(stage, id);
        const none = [title, on, autopilot, mute].every((each) => each === undefined);
        const typed =
          ['string', 'undefined'].includes(typeof title) &&
          ['boolean', 'undefined'].includes(typeof on) &&
          (autopilot === undefined || autopilotChange(autopilot)) &&
          (mute === undefined || noticeMuteChange(mute));
        if (none || !typed || Object.keys(unknown).length)
          throw invalid('Give a title, quotaAlerts, autopilot or noticeMute');
        const problem = title === undefined ? null : checkTitle(title);
        if (problem) throw invalid(problem);
        const since = stage.now();
        if (mute?.until && Date.parse(mute.until) <= Date.parse(since))
          throw invalid('选的时间已经过了，请核对这台设备的时间');
        if (mute !== undefined)
          record.noticeMute = mute && { until: mute.until && new Date(mute.until).toISOString(), since };
        const switched = on !== undefined && on !== (record.quotaAlerts ?? true);
        if (switched) record.quotaAlerts = on;
        const put = autopilot ? changeAutopilot(stage, record, autopilot) : (demo: WorkDemo) => demo;
        const { router: _router, ...updated } = act(id, (demo) => {
          const named = title === undefined ? demo : demoRename(demo, title);
          return put(switched ? demoQuotaAlerts(named, on, stage.world.user.id) : named);
        });
        publishChange(stage, record);
        return updated;
      });
    },
    setCoordinatorGuidelines: (id, input) => {
      stage.coordinatorWrites.push({ call: 'guidelines', id, guidelines: input });
      return stage.answer('setCoordinatorGuidelines', () => {
        const record = open(stage, id);
        const { lines, was, ...unknown } = input;
        const typed = [lines, was].every((list) => Array.isArray(list) && list.every((line) => typeof line === 'string'));
        if (!typed || Object.keys(unknown).length) throw invalid('Give lines and was');
        const held = record.ownGuidelines ?? [];
        if (guidelineChanges(held, was).length)
          throw apiError({ status: 409, code: 'guidelines_changed', message: '这些 Guidelines 刚在别处改过' });
        const problem = guidelinesProblem(lines);
        if (problem) throw invalid(`the guidelines cannot be kept: ${problem.kind}`);
        const changes = guidelineChanges(held, lines);
        record.ownGuidelines = [...lines];
        const { router: _router, ...updated } = act(id, (demo) =>
          changes.length ? demoGuidelines(demo, [...lines], changes) : demo,
        );
        publishChange(stage, record);
        return updated;
      });
    },
    setCoordinatorRouterThreshold: (id, input) => {
      stage.coordinatorWrites.push({ call: 'switch-threshold', id });
      return stage.answer('setCoordinatorRouterThreshold', () => {
        const record = open(stage, id);
        const { session, switchRequested } = routerView(record);
        const { sessionId, expectedOverrideTokens, windowTokens, tokens } = input;
        if (
          typeof sessionId !== 'string' ||
          !sessionId.trim() ||
          Object.keys(input).length !== 4 ||
          [expectedOverrideTokens, tokens].some(
            (n) => n !== null && (!Number.isSafeInteger(n) || n <= 0 || n % 1000 !== 0),
          ) ||
          (windowTokens !== null && (!Number.isSafeInteger(windowTokens) || windowTokens <= 0))
        )
          throw invalid('阈值或会话参数无效');
        const capacity = session?.contextUsage?.windowTokens ?? null;
        if (
          !session ||
          session.id !== sessionId ||
          switchRequested ||
          session.contextSwitch.overrideTokens !== expectedOverrideTokens ||
          (tokens !== null && (!capacity || capacity !== windowTokens))
        )
          throw apiError({ status: 409, code: 'router_threshold_changed', message: '会话或阈值已变化' });
        if (tokens !== null && tokens >= capacity!) throw invalid('阈值须小于窗口容量');
        const limits = session.contextSwitch;
        const contextSwitch = {
          ...limits,
          overrideTokens: tokens === limits.defaultTokens ? null : tokens,
          tokens: tokens ?? limits.defaultTokens,
        };
        const { meta, ...result } = act(id, (demo) => ({
          ...demo,
          work: {
            ...demo.work,
            router: { ...demo.work.router, session: { ...demo.work.router.session!, contextSwitch } },
          },
        }));
        return result;
      });
    },
    // switchRouterSession (packages/coordinator/src/commands.ts): now on a stopped batch, none before a first session.
    switchCoordinatorRouter: (id) => switchRouter(id),
    switchCoordinatorRouterModel: (id, input) => switchRouter(id, input),
    setCoordinatorWorkerDisplay: (id, name, input) =>
      stage.answer('setCoordinatorWorkerDisplay', () => {
        const { pinned, color } = input;
        if (
          (pinned === undefined && color === undefined) ||
          Object.keys(input).some((k) => k !== 'color' && k !== 'pinned') ||
          (pinned !== undefined && typeof pinned !== 'boolean') ||
          (color != null && !['blue', 'green', 'magenta', 'teal', 'violet'].includes(color))
        )
          throw invalid('Invalid display settings');
        const record = coordinatorOf(stage, id);
        const worker = workerOf(record, name);
        if (pinned && worker.status === 'archived')
          throw apiError({ status: 409, code: 'worker_archived', message: '已归档，不能置顶' });
        playCoordinator(stage, id, (demo) => ({
          ...demo,
          work: {
            ...demo.work,
            workers: changeWorker(demo, name, (held) => ({
              ...held,
              pinnedAt:
                pinned === false ? null : (held.pinnedAt ?? (pinned ? new Date(stage.now()).toISOString() : null)),
              color: color === undefined ? held.color : color,
            })),
          },
        }));
        return { worker: detailView(record, nextRev()).workers.find((w) => w.name === name)! };
      }),
    // switchWorkerSession (packages/coordinator/src/commands.ts) and the Server's refusals for it.
    switchCoordinatorWorker: (id, name) => {
      stage.coordinatorWrites.push({ call: 'switch-worker', id, name });
      return stage.answer('switchCoordinatorWorker', () => {
        const record = open(stage, id);
        const worker = record.demo.work.workers.find((held) => held.name === name);
        if (!worker) throw apiError({ status: 404, code: 'not_found', message: 'Worker不存在' });
        if (worker.status !== 'active')
          throw apiError({ status: 409, code: 'coordinator_switch_refused', message: `Worker ${name} is archived` });
        if (!worker.fullContext)
          throw apiError({
            status: 409,
            code: 'coordinator_switch_refused',
            message: `Worker ${name} does not have full context`,
          });
        if (!worker.switchRequested)
          playCoordinator(stage, id, (demo) => ({
            ...demo,
            work: {
              ...demo.work,
              workers: demo.work.workers.map((held) => (held.name === name ? switchRequested(held) : held)),
            },
          }));
        return { rev: nextRev() };
      });
    },
    endCoordinator: (id) => {
      stage.coordinatorWrites.push({ call: 'end', id });
      return stage.answer('endCoordinator', () => {
        const record = open(stage, id);
        if (record.autopilot) record.autopilot = { ...record.autopilot, level: 'off', by: 'schedule' };
        return act(id, demoEndWithBtw);
      });
    },
    reopenCoordinator: (id) => {
      stage.coordinatorWrites.push({ call: 'reopen', id });
      return stage.answer('reopenCoordinator', () => {
        if (coordinatorOf(stage, id).demo.work.life.state !== 'ended')
          throw apiError({ status: 409, code: 'coordinator_not_ended', message: '这个 Coordinator 没有结束' });
        const reopened = act(id, demoReopen);
        // Closed, it did not follow what the device lists.
        return followModels(stage, coordinatorOf(stage, id)) ? answer(coordinatorOf(stage, id)) : reopened;
      });
    },
    // interruptRouter (commands.ts). The turn ends a moment after the answer.
    interruptCoordinatorRouter: (id, { batch }) => {
      stage.coordinatorWrites.push({ call: 'interrupt-router', id, batch });
      return stage.answer('interruptCoordinatorRouter', () => {
        const record = open(stage, id);
        const { router, blocks } = record.demo.work;
        const current = blocks.findLast((block) => block.state === 'processing')?.n;
        const asked = current === batch && !router.interrupting;
        if (asked && router.state !== 'processing')
          throw refused('router_not_processing', `the Coordinator is ${router.state}: there is no turn to interrupt`);
        const { meta: _meta, ...stopping } = asked ? act(id, demoInterruptRouter) : answer(record);
        if (asked) stage.later(ROUTER_STOPS_MS, () => coordinatorOf(stage, id).demo.work.router.interrupting && act(id, demoRouterStopped));
        return stopping;
      });
    },
    decideCoordinatorTool: (id, key, { decision }) =>
      stage.answer('decideCoordinatorTool', () => {
        const record = open(stage, id);
        const request = record.toolConfirmations?.find((r) => r.key === key && r.phase === 'pending');
        if (!request)
          throw apiError({ status: 409, code: 'tool_confirmation_expired', message: '确认已失效，请查看最新结果' });
        record.toolConfirmations = record.toolConfirmations?.filter((r) => r.key !== key);
        act(id, (demo) => {
          const { entries, blocks } = demo.work;
          const args = { instruction: request.instruction, mode: request.preview.mode };
          const { mode, targets, summary } = request.preview;
          const call = routerCall(
            nextSeq(demo),
            demo.now.toISOString(),
            blocks.at(-1)?.n ?? null,
            request.tool,
            args,
            [],
            {
              result: broadcastResult(
                mode,
                targets.map((t) => t.switched),
                summary,
              ),
            },
          );
          if (decision === 'reject' && call.kind === 'router.call') {
            call.rejected = true;
            call.content = { tool: request.tool, args, rejection: globalErrors.cancelled };
          }
          return { ...demo, work: { ...demo.work, entries: [...entries, call] } };
        });
        publishChange(stage, record);
        return { ok: true };
      }),
    retryCoordinatorRouter: (id) => {
      stage.coordinatorWrites.push({ call: 'retry', id });
      return stage.answer('retryCoordinatorRouter', () => {
        const record = open(stage, id);
        const { state, reason } = record.demo.work.router;
        // Waiting for its device, the batch goes on by itself once the device is back.
        const forDevice = state === 'waiting' && ['device_offline', 'claude_halted'].includes(reason?.code ?? '');
        if (forDevice || !['stopped', 'waiting'].includes(state))
          throw apiError({ status: 409, code: 'coordinator_retry_refused', message: '现在没有可以重试的一批' });
        const { meta: _meta, ...retried } = act(id, (demo) =>
          retryInNewSession(record, demo, demo.work.router.switchRequested),
        );
        return retried;
      });
    },
  };
}

/**
 * A Worker the user asked to switch, with the prediction the core gives for it now (workers/sessions.ts
 * switchForInput): a dead session stays dead; a free one switches at its next input because it was asked; one at
 * work predicts nothing until it is free.
 */
function switchRequested(held: WorkDemo['work']['workers'][number]): WorkDemo['work']['workers'][number] {
  const free = held.state?.state !== 'working';
  const nextInputSwitch = held.nextInputSwitch === 'dead' || !free ? held.nextInputSwitch : 'requested';
  return { ...held, switchRequested: true, nextInputSwitch };
}

type DemoWorker = WorkDemo['work']['workers'][number];

/**
 * Who the words are for, as packages/coordinator control/address.ts tells: `to` given, that Worker (404 when there is
 * none); otherwise an `@name` at the start, followed by whitespace or the end, that is one of its Workers; else the
 * Router (undefined).
 */
function addressee(record: DemoCoordinator, text: string, to: string | undefined): DemoWorker | undefined {
  const workers = record.demo.work.workers;
  if (to !== undefined) {
    const named = workers.find((held) => held.name === to);
    if (!named) throw apiError({ status: 404, code: 'not_found', message: 'Worker不存在' });
    return named;
  }
  const head = /^@(\S*)/u.exec(text);
  return head ? workers.find((held) => held.name === head[1] && !isBtw(held)) : undefined;
}

function hasVersion(record: DemoCoordinator, key: string): boolean {
  const id = parseArtifactId(key);
  return record.demo.work.artifacts.some((each) => each.n === id?.n && each.version === id.version);
}

/** What words that point at something are refused for (packages/coordinator commands.ts say, components/message-refs.ts). */
function checkRefs(
  record: DemoCoordinator,
  refs: readonly CoordinatorRef[],
  review: readonly CoordinatorMessageReview[],
  name: string | null,
  via?: 'session',
) {
  if (refs.length === 0 && review.length === 0) return;
  // The words of a comment on the whole file are read for an @name too.
  name ??= refs.map((ref) => ('text' in ref && !('quote' in ref) ? mentionedAtStart(ref.text) : null)).find(Boolean) ?? null;
  if (name !== null || via !== undefined)
    throw invalid(
      review.length > 0 || refs.some((ref) => 'text' in ref)
        ? '对文件的意见、已读、LGTM 和搁置只发给 Coordinator。要直接对 Worker 说，请另发一条消息。'
        : `回复只发给 Coordinator。要直接对 ${name || 'Worker'} 说，先取消回复。`,
    );
  if (refs.length > 50) throw invalid('一条消息最多带 50 项指向');
  for (const ref of refs) {
    if ('text' in ref) {
      const annotation = 'quote' in ref;
      if (annotation && (isBlank(ref.quote) || ref.quote.length > 2000)) throw invalid('引文不能为空或超过 2,000 个字符');
      if ((isBlank(ref.text) && !ref.images?.length) || ref.text.length > 8192)
        throw invalid(annotation ? '批注不能为空或超过 8,192 个字符' : '意见不能为空或超过 8,192 个字符');
      if (!hasVersion(record, ref.to)) throw invalid('指定的 Artifact 版本不存在');
      if ('item' in ref && !record.pages?.[ref.to]?.items.some((item) => item.id === ref.item))
        throw invalid(`${ref.to} 上没有 ${ref.item} 这一项`);
      if ('file' in ref && ref.file !== undefined) {
        const { files } = record.demo.work.artifacts.find((each) => artifactId(each) === ref.to)!;
        if (!files.some(({ path }) => path === ref.file)) throw invalid(`${ref.to} 没有附带 ${ref.file}`);
        if (!/\.(?:md|markdown)$/i.test(ref.file)) throw invalid(`${ref.file} 不是 Markdown，不能选一段写批注`);
      }
      if ('spot' in ref) checkSpot(record, ref.to, ref.spot);
      continue;
    }
    const target = record.demo.work.entries.find((entry) => ref.to === `E:${entry.seq}`);
    if (!target || isCancelled(target) || talkedInSession(target)) throw invalid('回复的消息不存在');
  }
}

/** Mirror checkSpot (packages/coordinator/src/components/message-refs.ts). */
function checkSpot(record: DemoCoordinator, to: string, { file, picture, element, rect, pageWidth = 1 }: CoordinatorSpot) {
  if (![rect.x, rect.y, rect.w, rect.h, pageWidth].every(Number.isFinite) || rect.w < 0 || rect.h < 0 || pageWidth <= 0)
    throw invalid('标注的位置不对');
  if (element && (element.words.length > 120 || element.selector.length > 300)) throw invalid('标注的元素说明太长');
  const { files } = record.demo.work.artifacts.find((each) => artifactId(each) === to)!;
  if (file !== undefined && !files.some(({ path }) => path === file)) throw invalid(`${to} 没有附带 ${file}`);
  if (!picture) return;
  const shown = record.pages?.[to]?.items.find((item) => item.id === picture.item)?.[picture.side];
  if (!shown || !('image' in shown)) throw invalid(`${to} 的 ${picture.item} 没有这张图`);
}

/** Mirror checkPictures (packages/coordinator/src/components/message-refs.ts). */
function checkPictures(refs: readonly CoordinatorRef[], uploads: readonly HeldUpload[]) {
  const images = refs.flatMap((ref) => ('text' in ref ? filesOf(ref) : []));
  for (const [at, n] of images.entries()) {
    const file = uploads[n];
    if (!file) throw invalid('意见里的图片不在这条消息的附件里');
    if (!file.mime.startsWith('image/')) throw invalid(`${file.name} 不是图片，不能放进意见`);
    if (images.indexOf(n) < at) throw invalid(`${file.name} 在意见里用了两次`);
  }
}

/** Mirror checkVerdicts (packages/coordinator/src/components/reviews.ts). */
function checkVerdicts({ demo: { work } }: DemoCoordinator, review: readonly CoordinatorMessageReview[]) {
  const refusal = verdictRefusal(work.entries, work.artifacts, review);
  if (refusal === 'kind') throw badMessage('结果只能标为已读或写意见，其他文件才能点 LGTM 或搁置');
  if (refusal === 'missing') throw invalid('指定的 Artifact 版本不存在');
  if (refusal === 'repeated') throw invalid('一条消息里，一个文件只能处理一次');
  if (refusal) throw apiError({ status: 409, code: 'review_not_open', message: '这个文件已经不在等你审阅' });
}

const badMessage = (message: string) => apiError({ status: 400, code: 'invalid_message', message });
const notAllowed = (message: string) => apiError({ status: 409, code: 'coordinator_retry_refused', message });
const BTW_KEPT = '顺便问的 Worker 只回答你的问题，无需接管或交回。';

/** World.btwAnswersIn. Interrupted or archived meanwhile, it answers nothing. */
function answerLater(stage: Stage, record: DemoCoordinator, name: string) {
  const { btwAnswersIn } = stage.world;
  if (btwAnswersIn === undefined) return;
  stage.later(btwAnswersIn, () => {
    if (workerOf(record, name).state?.state !== 'working') return;
    const said = record.demo.work.entries.findLast((entry) => entry.kind === 'user.message' && entry.to === name);
    const question = said?.kind === 'user.message' ? questionWords(said.content.text) : '';
    playCoordinator(stage, record.id, (demo) =>
      demoBtwAnswer(demo, name, `演示：收到「${question}」。真的 Worker 会在这里写回答。`),
    );
    publishChange(stage, record);
  });
}

const refused = (code: string, message: string) => apiError({ status: 409, code: `coordinator_${code}`, message });

/** A record of the system for the Router's reference, naming the Worker (packages/coordinator commands.ts). */
function referenceRecord(
  seq: number,
  iso: string,
  content: Extract<CoordinatorEntryVNext, { kind: 'system.event' }>['content'],
  links: string[],
): CoordinatorEntryVNext {
  return { ...systemEvent(seq, iso, content), expects: 'info', links };
}

/**
 * Items added to the end of a Worker's current session, numbered as the server's timeline numbers them: an input
 * while it works belongs to the turn going on, one after a turn's end to the next.
 */
function sessionTail(demo: WorkDemo, worker: DemoWorker) {
  const { n, id: sessionId } = worker.currentSession ?? worker.sessions.at(-1)!;
  const held = demo.sessions[sessionId] ?? [];
  const last = held.at(-1);
  const ended =
    last === undefined ? 0 : last.kind === 'turn_end' ? (last.turn ?? 0) : Math.max(0, (last.turn ?? 1) - 1);
  return {
    sessionId,
    session: { n, id: sessionId },
    held,
    make: itemsOf(sessionId, Math.max(0, ...held.map((item) => item.id)), ended),
  };
}

function withItems(demo: WorkDemo, sessionId: string, items: Item[]): WorkDemo['sessions'] {
  return { ...demo.sessions, [sessionId]: [...(demo.sessions[sessionId] ?? []), ...items] };
}

const changeWorker = (demo: WorkDemo, name: string, change: (held: DemoWorker) => DemoWorker) =>
  demo.work.workers.map((held) => (held.name === name ? change(held) : held));

/**
 * The user's words to a Worker (packages/coordinator commands.ts sayToWorker), as far as the stories need: an archived
 * one reactivated first. Private speech cancels Questions. Its session gets the words as an
 * input without an `origin`, and the entry names that session. A person's words clear its failures in a row
 * (workers/sessions.ts sendToWorker, `human`).
 */
function demoToWorker(
  demo: WorkDemo,
  id: string,
  name: string,
  text: string,
  via: 'session' | undefined,
  files: CoordinatorAttachment[],
  sendId?: string,
): WorkDemo {
  const iso = demo.now.toISOString();
  let seq = nextSeq(demo);
  const entries = [...demo.work.entries];
  let worker = demo.work.workers.find((held) => held.name === name)!;
  if (worker.status === 'archived') {
    entries.push(referenceRecord(seq++, iso, { event: 'worker_reactivated', worker: name }, [name]));
    worker = { ...worker, status: 'active', archivedAt: null, currentSession: worker.sessions.at(-1) ?? null };
  }
  let questions = demo.work.questions;
  if (via === 'session' && worker.takeover) {
    const cancelled = questions
      .filter((each) => (each.status === 'open' || each.status === 'proposed') && each.forWorker === name)
      .map((each) => each.n);
    questions = questions.map((each) =>
      cancelled.includes(each.n)
        ? {
            ...each,
            status: 'cancelled',
            cancelledBy: 'system',
            cancelReason: QUESTIONS_CANCELLED_REASON,
            statusSince: iso,
            updatedAt: iso,
          }
        : each,
    );
    const ids = cancelled.map((n) => `Q${n}`);
    if (ids.length > 0)
      entries.push(
        referenceRecord(seq++, iso, { event: 'questions_cancelled', worker: name, questions: ids }, [name, ...ids]),
      );
  }
  const tail = sessionTail(demo, worker);
  const said =
    via === 'session'
      ? userTalks(seq, iso, name, text, false, tail.session)
      : userMentions(seq, iso, name, text, null, tail.session);
  if (via === 'session' && !worker.takeover) said.expects = 'info';
  if (files.length > 0) {
    said.attachments = files;
    Object.assign(said.content, { attachments: files.map((file) => file.fileId) });
  }
  entries.push(said);
  const delivered = files.map(({ fileId, name, size, mime }) => ({
    itemId: fileId,
    name,
    size,
    mime,
    path: `/Users/me/.vibench/attachments/${id}/${fileId}/${name}`,
  }));
  const input = tail.make.input(iso, renderWithAttachments(text, delivered));
  delete input.origin;
  const talking = {
    ...worker,
    takeoverAsked: worker.takeoverAsked || via === 'session',
    takeover: via === 'session' && worker.takeover ? { ...worker.takeover, talked: true } : worker.takeover,
    failStreak: 0,
    failing: false,
  };
  return {
    ...demo,
    fresh: [],
    sessions: withItems(demo, tail.sessionId, [input]),
    work: {
      ...demo.work,
      entries: sentAs(entries, sendId),
      questions,
      workers: changeWorker(demo, name, () => talking),
    },
  };
}

/** The words never go; what saying them did stays, but a talk of only those is none (reads.ts `talked`). */
function demoCancel(demo: WorkDemo, seq: number): WorkDemo {
  const at = demo.now.toISOString();
  const entries = demo.work.entries.map((entry) =>
    entry.seq === seq
      ? {
          ...entry,
          placement: { ...entry.placement, held: 'dropped' as const, heldDetail: { kind: 'cancelled' as const, at } },
        }
      : entry,
  );
  const talked = (name: string, since: string) =>
    entries.some(
      (entry) =>
        entry.kind === 'user.message' &&
        entry.to === name &&
        entry.expects === null &&
        entry.at >= since &&
        !isCancelled(entry),
    );
  // Not reported then (packages/coordinator components/flags.ts forgetReport).
  const flags = demo.work.flags.map((held) =>
    held.reported?.entry === seq
      ? { ...held, reported: null }
      : held.shelved?.entry === seq
        ? { ...held, shelved: null }
        : held,
  );
  const { to } = entries.find((entry) => entry.seq === seq)!;
  const workers = demo.work.workers.map((held) =>
    held.name === to && held.takeover
      ? { ...held, takeover: { ...held.takeover, talked: talked(held.name, held.takeover.since) } }
      : held,
  );
  const next = { ...demo, fresh: [], work: { ...demo.work, entries, flags, workers } };
  const said = entries.find((entry) => entry.seq === seq)!;
  // A question on the side has a Worker of its own, which goes with it.
  return said.kind === 'user.message' && said.content.btw && said.content.via !== 'session'
    ? demoBtwArchived(next, to!)
    : next;
}

/** The hand-back (commands.ts handBack): recorded, and its request goes into the session; the Worker is at work on it. */
function demoHandBack(demo: WorkDemo, name: string, summary: boolean): WorkDemo {
  const iso = demo.now.toISOString();
  if (!summary)
    return {
      ...demo,
      work: {
        ...demo.work,
        workers: changeWorker(demo, name, (held) => ({ ...held, takeover: null, takeoverAsked: true })),
        entries: [
          ...demo.work.entries,
          referenceRecord(nextSeq(demo), iso, { event: 'handed_back', worker: name, summary: false }, [name]),
        ],
      },
    };
  const worker = demo.work.workers.find((held) => held.name === name)!;
  const tail = sessionTail(demo, worker);
  const input = tail.make.input(iso, WORKER_HANDBACK);
  input.origin = 'coordinator_handback';
  return {
    ...demo,
    fresh: [],
    sessions: withItems(demo, tail.sessionId, [input]),
    work: {
      ...demo.work,
      entries: [
        ...demo.work.entries,
        referenceRecord(nextSeq(demo), iso, { event: 'handed_back', worker: name }, [name]),
      ],
      workers: changeWorker(demo, name, (held) => ({
        ...held,
        takeover: null,
        takeoverAsked: true,
        failStreak: 0,
        failing: false,
        interruptible: true,
        state: { state: 'working', reason: null, since: iso },
      })),
    },
  };
}

function demoArchive(demo: WorkDemo, name: string): WorkDemo {
  if (demo.work.workers.some((held) => held.name === name && isBtw(held))) {
    const left = demoBtwLeft(demo, name, 'ended');
    const content = { event: 'worker_archived' as const, worker: name };
    const record = systemEvent(nextSeq(left), demo.now.toISOString(), content, null, [name]);
    const entries = [...left.work.entries, { ...record, to: null, expects: null }];
    return demoBtwArchived({ ...left, work: { ...left.work, entries } }, name);
  }
  const { work } = demo;
  const iso = demo.now.toISOString();
  const assigned = work.tasks.filter((t) => t.workers.includes(name) && !['done', 'dropped'].includes(t.status));
  const blocked = assigned.filter((t) => {
    if (t.status !== 'doing' && t.status !== 'submitted') return false;
    const active = work.workers.filter(
      (w) => t.workers.includes(w.name) && w.status === 'active' && !w.independentCheck,
    );
    return active.length === 1 && active[0]!.name === name;
  });
  if (blocked.length) {
    const ids = blocked.map((t) => 'T' + t.n).join('、');
    throw refused(
      'worker_last_implementer',
      `它是 ${ids} 的唯一执行者，请先让 Coordinator 安排其他 Worker 接手或结束任务。`,
    );
  }
  const open = work.questions.filter((q) => (q.status === 'open' || q.status === 'proposed') && q.forWorker === name);
  const links = [name, ...assigned.map((t) => 'T' + t.n), ...open.map((q) => 'Q' + q.n)];
  const entries = work.entries.map((entry) => {
    if (entry.placement.held !== 'worker' && entry.placement.held !== 'attachments') return entry;
    if (
      entry.to !== name &&
      !(entry.kind === 'system.event' && entry.content.event === 'handed_back' && entry.content.worker === name)
    )
      return entry;
    const heldDetail = { kind: 'worker_archived', code: 'worker_archived', at: iso } as const;
    return { ...entry, placement: { ...entry.placement, held: 'dropped' as const, heldDetail } };
  });
  entries.push(systemEvent(nextSeq(demo), iso, { event: 'worker_archived', worker: name }, null, links));
  return {
    ...demo,
    work: {
      ...work,
      entries,
      tasks: work.tasks.map((t) => ({ ...t, workers: t.workers.filter((w) => w !== name) })),
      workers: changeWorker(demo, name, (w) => ({
        ...w,
        status: 'archived',
        archivedAt: iso,
        state: null,
        pinnedAt: null,
        takeover: null,
        interruptible: false,
        currentSession: null,
        sessions: w.sessions.map((s) => (s.endedAt ? s : { ...s, endedAt: iso })),
      })),
    },
  };
}

/** The user's interrupt (commands.ts interruptWorker): recorded, and the turn ends interrupted. */
function demoInterrupt(demo: WorkDemo, name: string): WorkDemo {
  const iso = demo.now.toISOString();
  const worker = demo.work.workers.find((held) => held.name === name)!;
  if (isBtw(worker)) {
    const content = { event: 'interrupt_requested' as const, worker: name };
    const record = { ...systemEvent(nextSeq(demo), iso, content, null, [name]), to: null, expects: null };
    const asked = { ...demo, work: { ...demo.work, entries: [...demo.work.entries, record] } };
    return demoBtwAnswer(asked, name, '', { outcome: 'interrupted' });
  }
  const tail = sessionTail(demo, worker);
  const end = { ...tail.make.end(iso), outcome: 'interrupted' as const };
  return {
    ...demo,
    fresh: [],
    sessions: withItems(demo, tail.sessionId, [end]),
    work: {
      ...demo.work,
      entries: [
        ...demo.work.entries,
        referenceRecord(nextSeq(demo), iso, { event: 'interrupt_requested', worker: name }, [name]),
      ],
      workers: changeWorker(demo, name, (held) => ({
        ...held,
        interruptible: false,
        state: { state: 'idle', reason: null, since: iso },
      })),
    },
  };
}
