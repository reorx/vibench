/** API 231. Read accepts a result. */
export const API_RESULT_READ = {
  message:
    'review verdict read alone without text, refs or attachments, only on the latest waiting result (409 review_not_open). Wrong kind, including LGTM or shelving on results, or mixed read: 400 invalid_message',
  delivery:
    'reply only when the result belongs to an unfinished Task and no other file from that request waits, otherwise info',
  views:
    'read in reviews.state, user.message and search review.verdict, and file_check dealt.state. Accepts that version for Task completion and settles page items.',
} as const;

/** API 230. Side questions never start a Router batch. */
export const API_BTW = {
  message:
    'POST /api/coordinators/:id/messages: /btw (case insensitive) accepts model?: CoordinatorModelChoice, replies and attachments; 400 invalid_message for missing question, annotations, direct addressing, unavailable model or model outside /btw',
  entries:
    'user.message btw:true, worker.turn_end btw:{asked} (completed info, otherwise private), or private system.event btw_failed {worker, asked, reason, error?}',
  search:
    'POST /api/coordinators/:id/search hits: btw:true on a question and on its answer; questions, follow-ups too, are in scope mine',
  pending: 'router.pending.count leaves out answers to side questions',
  worker:
    'btw is read-only, cannot be taken over, archives after ten idle minutes, and reactivates on follow-up without confirmation',
} as const;

/** API 229. */
export const API_START_NAMES = {
  title: 'DeckStartInput.title? like rename; MM-DD numbered per Project among open and last 30 days',
  settings: 'GET, PUT /api/deck/start-settings {dateName: boolean}, default true',
  push: 'deck.start_settings.updated {settings} to own connections; CoordinatorPushNotice.coordinator.project? is the project name',
} as const;

/** API 228. The sidebar groups and orders by these. */
export const API_SIDEBAR = {
  rows: 'GET /api/deck/coordinators rows: phase {kind: waiting|working|idle, since} | null once ended; unread for the user who reads; progress: at most 280 characters of the Status summary | null',
  layout:
    'GET, PUT /api/deck/layout {pinned, projects, updatedAt}; PUT {pinned?, projects?}, at least one, each replaces its list; 400 invalid_request on repeated IDs',
  first:
    'first open Coordinator moves its Project to the front, last end drops its place; pinned counts as open; unplaced Projects follow by creation',
  push: {
    type: 'deck.layout.updated',
    fields: ['layout'],
    onEverySave: true,
    onProjectEnteringOrLeaving: true,
    to: 'own connections',
  },
  read: 'PUT /coordinators/:id/read that reaches the last finished reply also sends deck.changed to own connections',
} as const;

/** API 225. Activity still drives timestamps and unread marks. */
export const API_USER_ORDER = {
  summary: 'lastUserAt: latest of creation, reopening and last user.message and user.answer by seq',
  open: 'GET /coordinators and /deck/coordinators: open rows by lastUserAt descending then ID ascending',
  projects: 'GET /deck/projects: latest Coordinator lastUserAt or Issue creation descending then ID ascending',
} as const;

/** API 223, 233. Apple Web Push when the host knows the Web origin. */
export const API_DECLARATIVE_PUSH = {
  endpoint: '*.push.apple.com',
  web_push: 8030,
  mutable: true,
  notification: {
    title: 'generic',
    body: 'generic',
    navigate: 'Web origin + /notification entry for this envelope, / if unknown',
    data: 'unchanged PushNotice',
  },
  otherwise: 'PushNotice',
} as const;

/** API 220. All selected Questions must still be open. */
export const API_CANCEL_QUESTIONS = {
  post: 'POST /api/coordinators/:id/question-groups/:group/cancel {numbers: 1..6 distinct positive integers, reason?: string} returns {rev, questions, entry}; 400 invalid_request, 404 not_found, 409 question_not_open',
  record: 'cancelledBy user; system.event user_cancelled_questions {questions, reason?} expects act',
} as const;

/** API 218. The decision wakes a single pending MCP request. */
export const API_TOOL_CONFIRMATIONS = {
  post: 'POST /api/coordinators/:id/tool-confirmations/:key {decision: approve|reject} returns {ok:true}; 403 tool_confirmation_forbidden; 409 tool_confirmation_expired',
  visibility:
    'Only human Web logins: meta.toolConfirmations on overview, pendingToolConfirmations on summaries, coordinator.updated and Deck rows. No key on push.',
  broadcast:
    'user.message broadcastModel; preference.broadcast; switch_requested.broadcast; broadcast_models router.call carries the outcome',
} as const;

/**
 * API 185 (kb/plans/2026-12-22-instant-send/index.md). The one write a client sends again by itself: a message to a
 * Coordinator or one of its Workers, told apart by the name the sender gave it.
 */
export const API_SEND_ID = {
  request: 'POST /coordinators/:id/messages sendId?, 1-64 characters, the sender makes it, one per Coordinator',
  again:
    'a sendId already in the Thread writes nothing and answers with that entry, whatever changed since: ended, takeover, reactivate, attachments taken by the first',
  entry: 'user.message sendId?, also on truncated previews; absent when sent without one',
} as const;

/** API 180 (kb/plans/2026-12-22-coordinator-self-check.md). Every unfinished Task is checked on its own. */
export const API_TASK_CHECK = {
  record:
    'system.event task_check { tasks: { id, status, since, count, workers: { name, state: idle|error|waiting }[], assigned, dependsOn }[] }, expects act, links the Tasks and Workers',
  mute: 'checkMute { until, reason } or null on tasks[] of the detail, the Task detail and flags[]; null once until has passed',
  tool: 'router.call mute_check { id: T<n>|F<n>, minutes, reason }',
  preference:
    'router.checks? { taskAfterMs, muteTaskMaxMs, muteFlagMaxMs } in ms, null the default; absent in older snapshots',
} as const;

/** API 184 (the same plan). The open Flags are looked at in the working hours. */
export const API_FLAG_CHECK = {
  record:
    'system.event flag_check { everyMs, flags: { id, openedAt, updatedAt, stale, finished: { id, status }[] }[] }, expects act, links the Flags; none when a look finds nothing',
  preference:
    'router.workHours? string[] as written, null the default; router.checks.flagEveryMs? in ms, null the default; absent in older snapshots',
  meta: 'meta.checks { workHours, taskAfterMs, flagEveryMs, muteTaskMaxMs, muteFlagMaxMs }: in force now, the file’s or the defaults; hours in the zone of the host',
} as const;

/**
 * API 212 (kb/plans/2026-12-25-unreviewed-artifacts/index.md). Which files submitted for the user they have not opened:
 * the pages mark them, and the Router is told of those nobody has asked the user to look at.
 */
export const API_UNOPENED_ARTIFACTS = {
  opened:
    'PUT /api/coordinators/:id/artifacts/:n/versions/:version/opened, no body, answers {}; the first time is kept, again changes nothing; 404 not_found without that version. Sent when a viewer shows the version. Versions from before the update count as opened',
  detail:
    'artifacts[].unopened: the latest version of a page or a file with forUser, not opened, its content not cleared',
  record:
    'system.event file_check { everyMs, files: { id: A<n>-<version>, page: as artifacts[].page, task: { id, status } | null, submittedAt, dealt: { id, state: lgtm|read|comments } | null }[] }, expects act, links the files; each version once; none when a look finds nothing',
  preference: 'router.checks.fileEveryMs? in ms, null the default; absent in older snapshots',
  meta: 'meta.checks.fileEveryMs: in force now, the file’s or the default; workHours govern this check too',
} as const;

/**
 * API 196 (kb/plans/2026-12-23-in-app-update/transaction.md T6). Between the start of a new version and its
 * confirmation the Server takes nothing: whatever was asked did not happen, and the page may ask again.
 */
export const API_UPDATING = {
  answer:
    '503 updating, no-store, without the version headers: also of /api/version, /agent/v1, /mcp, /dispatcher, /cli',
  except: {
    '/healthz': 'as always',
    'GET /api/auth/me':
      '401 as always without a login cookie and an Authorization header; 503 with one, whether it is good or not',
  },
} as const;

/**
 * API 197 (kb/plans/2026-12-23-in-app-update/index.md). The web downloads a new version and restarts into it. Only a web
 * login: neither a command line client nor a session.
 */
export const API_UPDATE = {
  read: 'UpdateStatus; daily, blocked, ready, impact and run are new. GET looks nothing up',
  check:
    'looks for a new version now, at most 15 s and 10 s more for the programs of other platforms, and answers with what it found or error; 409 update_blocked for own_build and not_installed only',
  download: {
    request: '{ version: x.y.z }, the version the user saw; an address or a path cannot be given',
    again: '202, and nothing starts, while that version is being downloaded or once it is ready',
    refused:
      '409 update_changed: latest is another one or none, looked up again before the answer; 409 update_blocked as blocked says, also while another version is downloaded',
  },
  restart: {
    request: '{ version: x.y.z }, that of ready',
    again: '202, and nothing starts, while it is restarting into that version',
    replaces: 'a download of another version under way is cancelled first',
    refused: '409 update_not_ready: ready is another one or none; 409 update_blocked as blocked says',
  },
  cancel:
    'the download, or the checks before the restart (ready stays): answered once it is over, with run cancelled; 200 with nothing under way; 409 update_not_cancellable once it restarts or when a terminal began it',
  notStarted:
    '502 update_start_failed: the program that does it did not start, nothing changed; message names the command',
  succeeded: 'run.state alone tells: written before the doors open. failed with outcome stuck runs the new version too',
  push: 'update.changed after each step and outcome, a new or gone latest or ready; at most once a second while it downloads',
} as const;

/**
 * API 198 (kb/plans/2026-12-24-continuous-release/release.md「跳过的版本的说明」, device-programs.md「主机晚一点提示」).
 */
export const API_UPDATE_NOTES = {
  skipped:
    'latest, ready and run each have skipped: { version, notes }[], the versions between the installed one and theirs, newest first; [] when none was skipped or the release or the file does not tell. notes stays their own',
  waiting:
    '{ version, platforms, devices: names } or null: a newer version is public before the device programs of these platforms, which devices online or seen in the last 7 days need. latest is null until they are there or 24 h have passed since the version was first seen, kept over a restart; after that both are set',
  again: 'while latest is held back it is looked up every hour, when daily; else once a day as before',
} as const;

/** API 232. One day per host, temporary manual overrides per Coordinator. */
export const API_AUTOPILOT = {
  patch:
    'PATCH /api/coordinators/:id { autopilot?: { level: off|low|mid|high, minutes?: 30|60|120 } | { follow: true } }. 409 deputy_unavailable or coordinator_ended',
  meta: 'meta.autopilot { level, by: user|schedule, until, part: work|rest, next }. End clears the override.',
  settings:
    'GET /api/autopilot and its PUTs return { day, timeZone, always, preferences, preferencesBy, coordinators (manual), deputy: {ready, reason} }',
  day: 'PUT /api/autopilot/day { day, was }: sorted distinct starts HH:MM, rest level or null for work. 409 autopilot_day_changed',
  preferences:
    'PUT /api/autopilot/preferences { text, was }: exact text up to 10000 code points. 409 deputy_preferences_changed',
  prompt:
    'GET /api/autopilot/prompt returns the template in force { text, builtin, fixed, changedAt, outdated }. PUT { text, was }: exact text, 1 to 20000 code points, not blank, else 400 invalid_deputy_prompt; the builtin text word for word goes back to it. 409 deputy_prompt_changed',
  push: 'autopilot.updated after day, always, preferences or prompt change',
  feedback:
    'questions[].feedback holds needless, differs, why, deputy rating, preferences and at. Only needless and passage texts enter user.answer. PATCH feedback clears individual fields with false or null.',
  look: 'POST look starts one comparison for the group. looking and left with look asked|always wait for the user. Before submission only state, look, shown, ready until POST shown returns the Question and records exposure. While a trial is blind, its session items and context return 404 and item pushes are withheld.',
  accuracy:
    'GET accuracy compares the latest 100 blind user answers to the deputy with the system prompt in force, by level. Each taken question has coordinatorId, n, question, title (nullable, including ended Coordinators), result same|excused|differs.',
  passages:
    'POST preferences/passages appends exact text with source and optional project, returns version. DELETE that version returns 409 deputy_preferences_changed after edits.',
  summary:
    'summary.autopilot; summary.deputySeenSeq and deputyUnseen (Questions the deputy took after it) for the user who reads, null on shared events; autopilot and deputyUnseen on rows of GET /deck/coordinators',
  question:
    'questions[].deputy { state, why, sure, entry, touches, missing, again? } | null. returned: cancelledBy deputy. judging: with the deputy, open and in no attention yet. left: for the user, why and sure null when it came to nothing. decided: answered, answeredBy deputy, always the recommended option, entry the question_decided; the user can change it until the end',
  answer:
    'POST /coordinators/:id/question-groups/:group/answer change?: true: only the Questions listed, the others of the group stay. Without it those the deputy still has are not skipped. A Question the deputy took is given the user’s answer either way; 409 question_not_open with nothing taken and none open',
  seen: 'PUT /api/coordinators/:id/deputy-seen { seq } returns { deputySeenSeq } without rev or event, by the rules of PUT read',
  review: 'reviews[].started: ISO or null, deputy: { state, since, version, choices } or null. No due time.',
  records: [
    'autopilot_switched { level, by: user|schedule|system, until, reason? }',
    'question_decided { group: askedEntry, decided: { n, option, why, sure }[], left: n[], returned?: { n, missing }[] }',
    'file_reviewed { id, leave, failed?: true }, autopilot_report { unsure, live, started, taken }, deputy_preferences_changed { old, new }',
  ],
  entry: 'user.answer changed?: { n, from: the option the deputy had taken }[]',
  preference: 'deputy? { models }, absent in older snapshots',
  messageOrigin: 'coordinator_questions',
} as const;

/** API 224: the Flag's audience is independent of which Tasks it holds up. */
export const API_FLAG_ATTENTION = {
  message:
    'shelve?: { flag: F<n>, on: boolean } with text and sendId alone, blank on undo. Mixed actions: 400 invalid_message. Missing: 404 not_found. Stale: 409 flag_not_waiting or flag_not_shelved',
  entry: 'user.message and search hits: shelved?: { flag, title, on }. Blank text expects info, a note expects reply',
  flag: 'canActSince: string | null, shelved: { entry, at } | null. Attention and notices: open with canActSince and neither report nor shelf, regardless of blocking',
  clocks: 'quiet.flags?: { id, tasks, shelved }[], flag_check.flags[].attention?: waiting|later|shelved|reported',
} as const;

/** API 199 (kb/plans/2026-12-24-flag-handled/index.md). The user reports a Flag as handled: a message that says which. */
export const API_FLAG_HANDLED = {
  request:
    'POST /coordinators/:id/messages handled?: F<n>, with text and sendId alone, else 400 invalid_message; no such Flag: 404 not_found; closed or reported already: taken. Blank text: the default note is written in its place',
  flag: 'flags[].reported: { entry, at, checking } | null. Null again once the Router, having read it, closed the Flag or updated it without checking, passed it over in two turns, or the message was cancelled',
  attention: 'none for a Flag while it is reported, checking or not; status and blocking stay as they are',
  entry: 'user.message handled?: { flag, title }, also on search hits and truncated previews; links the Flag',
  tool: 'router.call update_flag { checking? }',
  reminder: 'system.event flag_reminder, expects act, links the Flags; once a report',
} as const;

/** API 205 (kb/plans/2026-12-25-recap-overview-panel/index.md). Every Recap or Overview written in a Coordinator. */
export const API_COORDINATOR_CARDS = {
  read: 'GET /api/coordinators/:id/cards?kind=recap|overview returns CoordinatorCardsResponse, all at once, the latest on top; an ended Coordinator is read too. 404 not_found; 400 invalid_request for another kind or none',
  seq: 'the successful write_recap or write_overview entry, of one batch the last; an Overview sent back for more is not there while its turn goes on',
  at: 'Recap: the last /recap message of the batch, else when it was written; Overview: when it was written',
  headline:
    'Markdown as written: args.headline of the Recap; overview.highlight.text, else the names of overview.lines joined by 、, else the first line of overview.raw',
} as const;

/** API 203 (kb/plans/2026-12-25-db-growth/index.md). The full input and output of old steps are cleared. */
export const API_STEP_DETAIL = {
  item: 'GET /api/sessions/:sessionId/items/:itemId detail { cleared: true } alone once the session ended detailKeepDays days ago; the item is as before, updatedAt too, and nothing is pushed',
  kept: 'the steps whose command makes commits (git commit, merge, cherry-pick, rebase, revert, am, pull)',
  storage: 'detailKeepDays on the items replica and deviceStore, 0 when nothing is cleared',
} as const;

/** API 201 (kb/plans/2026-12-24-autopilot/guidelines.md). A Coordinator's own guidelines, line by line. */
export const API_OWN_GUIDELINES = {
  meta: 'meta.ownGuidelines: string[], [] without; kept over a reload, a new session, End and Reopen',
  request:
    'PUT /api/coordinators/:id/guidelines { lines, was }, the whole list and the one the user saw, answered as PATCH; the same list writes nothing. was is not the list now: 409 guidelines_changed, nothing written; a blank line, over 20 lines or 4000 characters in all: 400 invalid_request; 409 coordinator_ended',
  record:
    'system.event guidelines_changed { by: user|router, lines, changes: { kind: added|changed|removed, n, text, from? }[] }: by user to router, expects info; by router to null, expects null',
  tool: 'router.call set_preference { guideline?: { n?, text } }; guidelines is no longer taken',
} as const;

/** API 193 (kb/plans/2026-12-23-viewer-annotation/index.md). A comment on an Artifact takes pictures. */
export const API_COMMENT_PICTURES = {
  request:
    'images?: 1-20 distinct indexes of attachments, on a ref with text; text may be blank with them. Each an image, in one ref only, else 400 invalid_request and the uploads stay',
  read: 'images: the files of the comment as in attachments of the entry, [] without; on GET artifacts/:key/annotations and on said[] of GET artifacts/:key/page',
  files: 'attachments of the entry lists them with the others, in the order given',
} as const;

/** API 195 (the same plan, 功能 2–4). A comment on a place the user marked on a web page or a picture. */
export const API_FILE_MARKS = {
  request:
    'refs {to:A<n>-<version>,spot,text,images?}. spot: {file?: path among files, picture?: {item,side: before|now|after} an image on that page, element?: {words: 0..120, selector: 0..300}, rect: {x,y,w,h} finite, w and h not negative, in shares of a picture or CSS px from the element, pageWidth?: over 0, shot: index of an image among attachments, in no other place, or null}. text may be blank only with images. Else 400 invalid_request',
  read: 'spot: null or as sent with shot: the file as in images, or null; on GET artifacts/:key/annotations and on said[] of GET artifacts/:key/page, where item is that of spot.picture',
  page: 'GET …/files/:fileId?view=mark, see API_MARK_VIEW',
  srcdoc:
    'API 221: element.selector may prefix a frame selector with >>> between levels. pageWidth is the width of the innermost page.',
} as const;

/** API 219. A usage-limit handoff keeps the batch and the configured choice. */
export const API_QUOTA_SWITCH = {
  preference: 'router.fileModels? before a manual override',
  example: {
    event: 'session_switched',
    who: 'router',
    reason: 'usage_limit',
    from: 1,
    to: 2,
    fromModel: { agent: 'claude', model: 'claude-sonnet-5-6', effort: 'high' },
    toModel: { agent: 'codex', model: 'gpt-6.3-astra', effort: 'medium' },
  },
} as const;

/** API 192 (kb/plans/2026-12-23-router-interrupt/index.md). The user stops the block the Router is on. */
export const API_ROUTER_INTERRUPT = {
  request:
    'POST /api/coordinators/:id/router/interrupt { batch: the block the user saw }, answered as router/retry; that block over, or stopped already: 200, nothing changes; 409 coordinator_router_not_processing while the Router waits or has stopped',
  router:
    'interrupting: asked, the block not ended yet. holdUntil: stopped with nothing of the user waiting, the Router takes nothing else before then; null otherwise',
  block:
    'state interrupted, over and not retried; the attempt’s outcome interrupted; a reply that came first: done as ever',
  record:
    'system.event router_interrupted { batch, words, calls, left }, entry numbers, to router; expects act when left has any, else info',
  switched: 'session_switched reason interrupted: the turn did not end within 15 s, or nobody saw it end',
} as const;

/** API 190 (#177). What of a group the user cannot answer any more is left out of the line that says it waits. */
export const API_GROUP_WAITING = {
  attention:
    'question of GET /coordinators, coordinator.updated and GET /deck/attention: n, question, impact, forWorker of the first still open; count of those still open; askedEntry and since of the group',
  deck: 'firstN, lastN: the first and the last still open',
} as const;

/** API 191 (kb/plans/2026-12-23-issue-default-model/index.md, #155). A model kept as a name without a version. */
export const API_LATEST_MODEL = {
  names:
    'opus, sonnet: the newest model of that name on the device, chosen as a session opens; kept and returned as written',
  directory:
    'AgentEntry.latest? { opus?, sonnet? }: the id each names in this entry’s models now; Claude only, absent with none',
  mayName: [
    'Issue.run.model, choices.model of GET /api/issue-choices, settings.model of GET /api/side-agent-settings',
    'selection.model of a merge, rebase or template preview',
  ],
  defaults: {
    createIssue: 'model opus when omitted',
    execute: 'claude, opus, xhigh; the model’s highest effort without xhigh',
    reporter: 'claude, sonnet, effort null',
  },
  session: 'model stays the id it opened with',
} as const;

/** API 204 (kb/plans/2026-12-25-coordinator-worktrees.md). The git worktrees that the Router and the Workers have made. */
export const API_COORDINATOR_WORKTREES = {
  worker:
    'worktree of a Worker registration { name, branch, target, state: active|missing|recycled, ahead, dirty, integrated, observedAt }, null when its session runs in none; ahead, dirty and integrated null when git could not say; integrated also null while nothing was committed on it',
  events: [
    'system.event worktree_recycled { name, path, branch, target, branchDeleted, preservedPath, since }, expects info',
    'system.event worktree_idle { madeBy?: { id, title } | null (API 226: original Coordinator if different), name, path, branch, target, seen { exists, branchExists, ahead, dirty, integrated }, since }, expects act, once until it is used again',
    'system.event worktree_restore_failed { name, path, workers, problem }, expects act, right after coordinator_reopened',
  ],
  preference: 'worktrees? { recycleAfterMs } in ms, null the default; absent in older snapshots',
  meta: 'meta.checks.worktreeAfterMs: idle reminder and occupied/never-used limit, otherwise one hour after last use',
  storage: 'owner of a worktree part may be a coordinator, then with worktree { name, worker: string|null }',
  reactivate:
    'POST /coordinators/:id/messages with reactivate first brings back the recycled worktree the session runs in; 409 coordinator_worktree_unavailable with the reason when it cannot, and nothing is written',
  reopen: 'POST /coordinators/:id/reopen first brings back those of its Workers; it is reopened whatever comes of it',
} as const;

/** API 189 (kb/plans/2026-12-23-quota-alert.md). A 7-day quota below a line of the file is told to the Router once. */
export const API_QUOTA_ALERT = {
  records: [
    'system.event quota_alert { agent, window, left, below, resetsAt, instructions }, expects info, once until it recovers; window is the quota’s own name, 7 days only; left a whole percentage, 0 used up',
    'system.event quota_recovered { agent, window, below, alertSeq }, expects info: reset, or back at the line',
    'system.event quota_alerts_switched { on, by: user id, inForce: { agent, window, below, alertSeq }[] }: to router, expects info when turned off with some in force; else to null, expects null, inForce []',
  ],
  preference:
    'quotaAlerts? { agent, below, instructions }[] of the file used, [] none; absent in older snapshots; agent and below together are unique',
  meta: 'meta.features.quota_alerts, default true, also without rules; kept when the preference changes',
  deck: 'quotaAlerts on|off of a row, ended ones too; null: no rules',
  patch:
    'PATCH /api/coordinators/:id { title?, quotaAlerts? }, at least one; a refused title changes neither; the same setting writes nothing; 409 coordinator_ended',
} as const;

/** API 177 (kb/plans/2026-12-22-background-wait-check.md). A Worker with its turn over is asked about its background tasks. */
export const API_WAIT_CHECK = {
  record:
    'system.event worker_wait_check { worker, session, count, oldestSince, tasks, backgroundTaskDetails }, expects info, inputSession is the session asked',
  messageOrigin: 'coordinator_wait_check',
  stalled:
    'line turn on workerStates[].stalled: only background tasks run and the oldest, begun at since, is past the first check. No silent line while only background tasks run',
} as const;

/** API 176. The agent of a session gets no answer from the model and tries again by itself. */
export const API_SESSION_RETRY = {
  fields: ['Session.retrying', 'workerStates[].retrying', 'archivedWorkerStates[].retrying', 'router.retrying'],
  shape: '{ cause, since } or null',
  cause: { unreachable: 'nothing answered', overloaded: 'the model has no room', error: 'an error came back' },
  since: 'the first report of it since the model last answered; another cause keeps it',
  cleared: "by the model's next answer, the turn's end and the process's end; null for read-only sessions",
  agents: ['codex'],
} as const;

/** API 176. GET /api/projects/:projectId/issues/refs: access and errors as the full list's. */
export const API_ISSUE_REFS = {
  response: 'IssueRefsResponse: every Issue of the project, closed ones too, the highest number first',
  summary: 'the description up to 200 UTF-16 code units, cut before the grapheme cluster that would pass them',
} as const;

/** API 164. GET /api/auth/methods, anonymous. */
export const API_AUTH_METHODS = {
  accountMissing: 'local entrance: true while the database has no user; device channel: always false, never read',
} as const;

/** API 168. Installed Web listener only, before routing and version checks. */
export const API_WEB_ENTRY = {
  hosts:
    'localhost or 127.0.0.1 at actual HTTP port, configured Portless name.localhost at HTTPS 443, configured LAN IPv4 at actual HTTP port on LAN listener only',
  forbidden: '403 web_host_forbidden, no-store, both version headers, HEAD without body',
} as const;

/** API 157. Cookie-only, no-store. A mismatched session returns 404, invalid cursors 400. */
export const API_CONTEXT = {
  directory: 'ContextDirectory',
  page: 'ContextPage',
  search: 'ContextSearch → ContextPage',
  record: 'ContextRecord',
  call: 'ContextRow',
  makeup:
    'API 216: ContextMakeup, one sessions.context to the device per request, nothing kept. offline, timeout and failed are states of a 200',
} as const;

/** API 160. One attempt via the installed browser listener and the official relay. */
export const API_RELAY_JOIN = {
  request:
    'RelayJoinRequest only, code matches ^ri_[A-Za-z0-9_-]{43}$ or ^vb_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$, JSON <= 1024 bytes, password cookie only, Origin matching this Web Host, same-origin Sec-Fetch-Site if present, 5 attempts/minute per host machine',
  response:
    'HostRelayStatus, no-store. On join_unknown read status, never replay the code. relay_full, relay_waiting, relay_full_manual, invite_expired_linked, invite_expired and relay_checking never used the code; relay_full_manual applies to all codes. No place is reserved. Only invite_expired_linked offers renewal by email.',
  errors: {
    invalid_request: 400,
    invite_invalid: 400,
    unauthorized: 401,
    relay_join_forbidden: 403,
    already_joined: 409,
    invite_used: 409,
    relay_full: 409,
    relay_waiting: 409,
    relay_full_manual: 409,
    invite_expired: 410,
    invite_expired_linked: 410,
    invite_revoked: 410,
    request_too_large: 413,
    rate_limited: 429,
    join_unknown: 502,
    relay_unreachable: 503,
    relay_unavailable: 503,
    relay_checking: 503,
    relay_state_error: 503,
  },
} as const;

/** API 140: macOS system permissions on DeviceDetail, check/request routes, and setup-guide step 1 fact. */
export const API_DEVICE_PERMISSIONS = {
  detail: 'DeviceDetail.permissions: DevicePermissionReport | null (stale when offline or checkedAt < lastConnectedAt)',
  routes: ['POST /api/devices/:id/permissions/check', 'POST /api/devices/:id/permissions/:permission/request'],
  automation:
    'permission=automation sends permission.request for each ungranted target (finder, system_events); mode=settings opens once; screen_locked short-circuits',
  /** API 166. It was always unknown, and a request never answered already_granted. */
  localNetwork:
    'local_network in items is granted, denied or not_determined as macOS recorded it, unknown when the record cannot be read; a request answers already_granted when granted and settings_opened when denied',
  outcomes: ['already_granted', 'prompted', 'settings_opened', 'screen_locked', 'unavailable'],
  modes: ['ask', 'settings'],
  setupGuide:
    'permissions step is done when full_disk_access, accessibility and screen_recording are all granted in the stored report',
  errors: {
    invalid_request: 400,
    not_found: 404,
    device_check_changed: 409,
    dispatcher_disconnected: 502,
    dispatcher_offline: 503,
    command_timeout: 504,
  },
} as const;

/** API 136: 设置向导 (kb/plans/2026-12-17-onboarding/setup-guide.md), its steps, the user's decisions and what it reads. */
export const API_SETUP_GUIDE = {
  routes: ['GET /api/setup-guide', 'POST /api/setup-guide'],
  response: 'SetupGuide on both; steps are worked out from the facts at every read, completedAt is never taken back',
  confirm_defaults:
    'writes ~/.agents/coordinator.yaml on the Server device when there is none, never changes one; sets the default of an Issue started on its own only while Claude is known not to be logged in and the user chose none',
  /** API 202 (kb/plans/2026-12-25-install-app/index.md). The step app is the last one, and can be skipped. */
  app_installed:
    'step app is done once a page of the host said app_installed: it runs in the window of the App, or its browser just installed it. The first time is kept; a hosted page never says it',
  push: "setup_guide.updated, no fields: read the guide again. After every POST, and when a passkey or a phone's push subscription comes or goes",
  errors: {
    invalid_request: 400,
    not_found: 404,
    preference_unreadable: 422,
    coordinator_model_unavailable: 422,
    dispatcher_offline: 503,
    other: "fs.create's own code and message",
  },
  agents: 'GET /api/devices/:id/agents?agent= asks one Agent alone, both of the entries of Claude; unknown is 400',
  projects: {
    add: "POST /api/projects accepts directories, expanding ~/ with the device's home. Saves gitRoot ?? dir. 400 path_too_broad",
    response:
      'API 150: POST returns AddProjectResponse with selected real dir and saved project. GET /api/projects/:projectId?refreshGit=1 checks the device and updates git.',
    again:
      'API 206: the folder of a deleted Project restores it: 200, restored true, its old name; 201 and false otherwise. 409 project_exists has error.projectId',
    git: 'Project.git is the last observation. Issue start and new session recheck and return 409 project_not_git outside a repository root.',
  },
} as const;

/** API 206 (kb/plans/2026-12-25-project-management/index.md). Project 管理, for a web login only. */
export const API_PROJECT_MANAGEMENT = {
  list: 'GET /api/deck/project-list ProjectListResponse. folder null: not looked at. Reading looks in the background, except where macOS guards the place, and a change is pushed as deck.changed',
  details: 'GET /api/projects/:projectId/details ProjectDetailsResponse; looks at a guarded folder too',
  rename: 'PATCH { name } not blank, saved as written; the folder keeps its name',
  move: {
    request:
      'API 207: PATCH { path } alone: where its folder is now; the whole repository the path is in, as adding does',
    refused:
      '409 project_in_use with error.use while a Coordinator is open or the session of an Issue runs; 409 project_exists with error.projectId; 409 project_deleted_there; 400 path_too_broad; the codes of the device for a folder that cannot be read',
    does: 'the Project, its Coordinators, their Workers in the folder and its git worktrees go along; git worktree repair is run there. A session that ran in the old folder is switched for a new one at the next input, session_switched reason moved',
  },
  remove: {
    request: 'DELETE { coordinatorIds, issueIds }: exactly the ids of the ProjectUse the user agreed to stop',
    refused: '409 project_in_use with error.use, the ProjectUse now: nothing was done, ask again',
    does: 'ends the Coordinators, stops the sessions of the Issues and marks deletedAt in one transaction; the folder is not touched. restorable false: it had no Issue and no Coordinator and nothing is kept',
  },
  restore:
    'POST restore { project }; what was ended stays ended; the same answer when it is not deleted; 409 device_removed',
  deleted: {
    lists:
      'no list, count or push has it. Lists asked for by its projectId: 404 project_deleted. GET /api/storage has （已删除） after its name',
    reads: 'GET /api/projects/:projectId (deletedAt), its Issues and Coordinators by their address as before',
    writes: '409 project_deleted for whatever starts, sends, reopens or changes one of them',
  },
} as const;

/**
 * API 207 (kb/plans/2026-12-25-project-management/index.md). Choosing a folder on a device, for a web login only. What the
 * device refuses comes with its own code; 409 privacy_pending: macOS is asking on the device, ask again until it is not.
 */
export const API_DEVICE_FOLDERS = {
  places:
    'GET /api/devices/:id/folders/places FolderPlacesResponse: parent first, at most two; recent without what is a Project already and what is too broad, [] when it cannot be read. Never makes macOS ask',
  list: 'GET /api/devices/:id/folders?path=&hidden=1 FoldersResponse; path is absolute, ~ or ~/…; at most 2000',
  check:
    'GET /api/devices/:id/folders/check?path= FolderCheckResponse: nothing is refused, tooBroad and project say it',
  create: 'POST /api/devices/:id/folders { parent, name } 201; 422 file_exists',
  dialog: {
    offered:
      'systemDialog of places: the page was opened at a local address of the Server, whose own device this is, a Mac',
    open: 'POST /api/devices/:id/folders/dialog 202 { id }, one still open there is closed first; 403 system_dialog_unavailable',
    read: 'GET …/dialog/:dialogId once a second; a page that stops for 90 seconds has it closed, and so has DELETE 204; then 404',
  },
} as const;

/** API 133: Coordinator reads and gzip negotiation ship together. */
export const API_COORDINATOR_OVERVIEW = {
  overview:
    'GET /api/coordinators/:id?have=part.digest,... returns CoordinatorOverviewRead with all digests and only changed parts. Ignore unknown names, reject malformed have with 400.',
  task: 'API 173: GET /api/coordinators/:id/tasks/:n returns CoordinatorTaskDetail or 404. Overviews replace content and notes with summary and latestNote. Both include evidence and approval (null unless done, then kind independent/user/self/coordinator, by Worker name or null, staleSince first visible later implementation turn seq or null). Worker message previews use the first line, up to 200 code points.',
  questions:
    'API 183: about of each Question is {worker, task} as they stood when it was asked or proposed: forWorker, else the one Worker with a reply in the batch it was asked from (null for none or several), and its Task then as Artifact about reads it. GET /api/coordinators/:id/question-groups/:group (askedEntry) returns CoordinatorQuestionGroupDetail or 404: askedAt null while proposed, answer null without a submission.',
  tunnel:
    'Accept-Encoding: gzip opts into Content-Encoding: gzip without Content-Length for allowlisted tunnel GET 200 JSON responses of at least 1024 bytes (Coordinator, session, Issue, project, Deck).',
} as const;

/** API 132: Worker background tasks in the Thread. */
export const API_WORKER_BACKGROUND_TASKS = {
  records: ['worker.turn_end', 'worker_stalled', 'worker_wait_check'],
  backgroundTaskDetails:
    'optional array of {description: string | null, startedAt: ISO, timedOut: boolean}. No description during takeover or after private attachments.',
  output:
    'API 179: each may also have taskType, command (first line, up to 200 characters), outputPath, outputBytes and outputAt (ISO), as they were when the record was written. Absent: not known. command and outputPath are absent where description is null.',
} as const;

/** API 167: the installed and the latest version of the Agents on a device, and their own update commands. */
export const API_AGENT_VERSIONS = {
  versions:
    'GET /api/devices/:id/agents/versions returns {versions: AgentVersion[]}, one for each Agent. Asks the device when the last answer is older than 10 minutes (1 minute for one without a latest version) or another version was seen since; not while it is offline, Claude is paused or the Agent is being updated.',
  sessions: 'sessions of the Agent with a process in the last monitor.state sample',
  appUpdates:
    'API 181: error.code agent_update_unsupported of a version, latest null: the command line is inside the app its message names, which updates it. An update of it fails with the same code and nothing is run.',
  update:
    'POST /api/devices/:id/agents/:agent/update returns 202 {version: AgentVersion} with update.state running. When it succeeds the models are checked again before the state is idle.',
  failed:
    "update {state: 'failed', at, output, error}: output is at most 4 KB; kept until the next update, in memory. What the device answers is here and not a status of the POST, also agent_not_found. After dispatcher_disconnected and command_timeout a later version other than before makes it idle.",
  errors: {
    invalid_request: 400,
    not_found: 404,
    claude_halted: 409,
    agent_update_running: 409,
    dispatcher_offline: 503,
  },
} as const;

/** API 128: Antigravity supports plan review, questions and Gemini quota. */
export const API_AGY_VALUE = {
  type: "AgentId: 'claude' | 'codex' | 'agy'",
  requests: 'agent fields accept agy without a Provider',
  directory: 'GET /api/devices/:id/agents includes agy with planMode and questions enabled',
  quota: 'gemini-5h and gemini-weekly report percent used and optional reset time',
} as const;

/**
 * API 178 (artifact-review.md): files the user is asked to review. Artifacts carry what to check and the Task they were
 * submitted for, reviews says where each file stands, a request waiting for the user is an attention item.
 */
export const API_COORDINATOR_REVIEWS = {
  detail: {
    artifacts: 'forUser: string | null, about: { task: T<n> | null, text } | null',
    reviews:
      'by file number, only files asked for or commented on: {n,state: waiting|lgtm|read|comments|shelved|withdrawn,version,request: {entry,at,note} | null,entry,at,comments,reason}',
  },
  attention:
    'one item a request: {kind: review,entry,artifacts: {id: latest version,title,forUser}[] still waiting,note,since}, sorted with Questions by since between the Router and Flags. Shelved files never count.',
  message: {
    review:
      '{artifact: A<n>-<version>,verdict: lgtm|read|shelved}[], one a file, Router only, blank body allowed. LGTM needs a request not withdrawn, shelving one still waiting, else 409 review_not_open. Shelving with nothing said expects info. Read: see API_RESULT_READ.',
    refs: 'a ref {to: A<n>-<version>,text} without quote is a comment on the whole file, for any file',
    cancel: 'cancelling the message restores the states from before it',
  },
  workerState: 'waiting_user.waitingFor review: a file of its waits and no Question of its does',
  thread:
    'router.call request_review {artifacts,note?} and withdraw_review {artifacts,reason}, worker.turn_end artifacts for_user?, system.event review_reminder {files: {id,why: for_user|revised|plan}[]}, quiet shelved?: {id,task}[]',
  overviewCard: 'reviews?: {artifact,state: waiting|shelved,version,title,task}[] when it was written',
  search: 'user.message hits carry review?',
} as const;

/**
 * API 182 (verification-evidence.md): acceptance pages, files named *.acceptance.json that say item by item what a Task
 * changed for the user. result: done|not_done|not_checked|needs_user. API 187 (kb/plans/2026-12-22-plan-page/index.md):
 * plan pages, files named *.plan.json, the same of a plan, which goes along. result: planned|needs_user|unsure|left_out.
 */
export const API_COORDINATOR_PAGES = {
  detail: {
    artifacts:
      'page: {kind: acceptance|plan (API 187),done,not_done,not_checked,needs_user,planned,unsure,left_out} item counts | null for another file. forUser of a page: the titles of its needs_user items.',
    tasks:
      'page: A<n>-<latest version> of the page some version of which was submitted for the Task, whoever submitted it since | null. An acceptance page before a plan page (API 187).',
  },
  read: 'GET /api/coordinators/:id/artifacts/:key/page exact version, 404 when it is no page: {page: {kind: acceptance|plan,format: 1,plan?: member path of the plan, only on a plan page,summary,items: {id: C<n>,title,result,note?,before?,now?,after? (a plan page, in place of now)}[]}, said, checked}. before, now and after: {image: member path} | {text}. Whole after the files were cleared.',
  said: '{entry,at,artifact,item: {id,title as on that version} | null (whole page),missing: this version has no such item,quote: the passage it is on | null (API 188),file: member path the quote is from | null (main file, or no quote; API 188),text}[] of earlier versions, oldest first, until the user writes on a later one before this or gives LGTM without comments',
  checked:
    '{by: independent|self,worker,entry: its worker.turn_end | null until it ends}. independent: a Worker with independent_check submitted the version, had the last completed turn on a Task of the page before the review request or done, or its turn approved one. null: a plan page (API 187).',
  message:
    'a ref {to: A<n>-<version>,item: C<n>,text} is a comment on that item, 400 when the version has none. The Router reads its title, the needs_user items never mentioned on that version, and on LGTM the not_done ones.',
  /** API 186. */
  unmatched:
    'on the page read: {item: C<n>,side: before|now|after,kind: image|text}[], only images of a plan page. image: not opened since it last changed; text: in nothing a tool put out. Settled when the turn that submitted the version ends, [] before and whenever it cannot be told.',
  annotations: 'item: C<n> | null',
  /** API 187. */
  files: 'the plan of a plan page and what it references are among files as plan/<path from the directory of the plan>',
  thread:
    'worker.turn_end artifacts page?: {plan?: absolute path of the plan on the device,summary,items: {id,title,result,note?,before?: image|text,now?: image|text,after?: image|text}[]}',
} as const;

/** API 139: on-demand Overview cards, separate from the Coordinator overview read. */
export const API_COORDINATOR_OVERVIEW_CARD = {
  status: 'overviewCard.previous: latest saved {seq,at} or null',
  thread:
    'user.message overview?: true, write_overview overview?: CoordinatorOverviewCard with cited statuses and Task snapshots, session_switched reason overview',
  reply: 'Notify with highlight or reply, preserve settledReply',
} as const;

/** API 124: Coordinator recap and its inclusive Thread range. */
export const API_COORDINATOR_RECAP = {
  detail: 'recap: {last: {seq,at,text,after} | null, earlier: up to two {seq,at,text}, previous: {seq,at} | null}',
  thread:
    'user.message recap?: true; successful get_recap_materials and write_recap calls have recap: {from,until} inclusive; write_recap args: CoordinatorRecap',
  reply: 'Recap headline for notifications, settledReply preserved',
} as const;

/** API 113: a Thread record when the user asks for a new Router session that takes effect on the next batch. */
export const API_ROUTER_SWITCH_REQUESTED = {
  entry: "system.event { event: 'switch_requested', who: 'router' }, from system, to null, expects null, links []",
  model:
    'switch-model accepts model or followFile:true, records model and optional followsFile:true for all outcomes. Override by user survives reload while available.',
  when: 'POST /api/coordinators/:id/router/switch-session answers next and no switch was asked for yet; not for none, now or an advisor',
  effect:
    'for the user only: not sent to the Router, not in a brief, no push, no notice; the Agents read it as one sentence',
  response: 'switch-session response unchanged; router.switchRequested says whether the request still waits',
} as const;

/** API 112: questions survive continuation and can be cancelled. */
export const API_RELEASED_QUESTIONS = {
  session: 'waitingRequestId: blocking question id or null',
  request:
    'closedReason: continued (permissions and history), user or superseded; answerDelivery: pending, failed or unknown',
  cancel: 'no body, returns { item }; detached cancellation never resumes; idle turn_end without push',
  errors: {
    invalid_request: 400,
    request_not_pending: 409,
    request_delivery_unresolved: 409,
    session_read_only: 409,
    issue_ended: 409,
    claude_halted: 409,
    dispatcher_offline: 503,
  },
  concurrency: 'allow detached answers while starting; only permissions block other inputs',
} as const;

/** API 111, 144: a Coordinator's notices in Web Push (Questions, replies, blocking Flags, a Router stop) and where a click goes. */
export const API_COORDINATOR_PUSH = {
  onReturn: {
    notices: 'sent to this account and endpoint in the last 24 hours, latest 100 oldest first, key/event/entry only',
    opened: 'record a recovered delivery by endpoint and key without notice text',
  },
  notice: 'coordinator',
  fields: [
    'noticeId',
    'coordinator {id,title}',
    'event',
    'ref',
    'occurrence',
    'text',
    'question?',
    'review?',
    'reply?',
    'router?',
  ],
  events: {
    question:
      'ref Q<first n of the group>; question {forWorker,count in group,files 0,askedEntry,waitedMinutes null,across null}; occurrence 1 (legacy repeats 2+ carry minutes)',
    review:
      'API 178: ref E:<seq of request_review>; text the first file’s title; review {count of files,artifact: first version,forUser: at most 200 code points | null}; occurrence 1',
    question_reminder:
      'ref Q<first n of oldest open group>; text first open question; question {forWorker,count and files across unmuted open Coordinators,filesKind,askedEntry,waitedMinutes of oldest,across null or {coordinators,top two [{title,project?,things}]}}; occurrence per host. API 178: a file waiting the longest makes ref E:<its request>, text its title, forWorker who submitted it, count maybe 0',
    reply: 'ref E:<reply seq>; reply {why: answer|settled|worker, worker}',
    flag: 'ref F<n>; text the title; occurrence the entry that made it blocking',
    router_stopped: 'ref E:<seq of the stop>; text the first line of the error; router {code,waiting}',
  },
  noticeId: '<coordinator id>:<notice id>, the same on every send of it',
  topic: 'crd:<coordinator id>:<event>:<ref> or crd:question_reminder (hashed with the scope and host)',
  tag: 'vibench:<scope>:crd:<coordinator id>:<event>:<ref> or vibench:<scope>:crd:question_reminder, renotify',
  limit:
    'hosted envelope <= PUSH_PAYLOAD_LIMIT: title to 80 code points, then text cut to whole code points; IDs never cut',
  delivery: 'at least once per subscription while it still holds; maybe twice after a crash between send and booking',
  click:
    '/notification?host&version&coordinator=<id>&(question|flag|reply=<n>|focus=router|worker=<name>) -> /coordinators/:id with the same focus; across Coordinators: page=waits -> /?list=waits',
} as const;
/** API 110: distinguish project activity even when the latest time does not advance. */
export const API_DECK_PROJECT_ACTIVITY = {
  route: 'GET /api/deck/projects',
  field: 'rows[].watermark.activityTotal',
  encoding: 'required exact nonnegative decimal string, zero for an empty project',
  value:
    'sum of (Issue updatedAt in Unix milliseconds + 1) plus all Coordinators, all Thread entries and max comment position (or 0)',
  comparison:
    'compare every watermark field, use integer order for activityTotal on tied asOf, keep lastActivityAt for sorting',
  excluded: 'execution-only revision changes, renaming Coordinators, reading or batching existing entries',
} as const;
/** API 109: Deck, conditional Issue edits and Worker notifications. */
export const API_DECK = {
  responses: {
    'GET /api/deck/projects': 'DeckProjectsResponse',
    'GET /api/deck/issues': 'DeckIssuesResponse',
    'GET /api/deck/issues/:id': 'DeckIssueResponse',
    'GET /api/deck/coordinators': 'DeckCoordinatorsResponse',
    'GET /api/deck/attention': 'DeckAttentionResponse',
    'GET /api/deck/issue-events': 'DeckIssueEventsResponse',
    'GET /api/deck/stats': 'DeckStatsResponse',
    'GET /api/devices/:id/coordinator-preference': 'DeviceCoordinatorPreferenceResponse',
    'GET /api/deck/preference': 'DeckPreferenceResponse',
    'POST /api/deck/issues': 'DeckIssueWriteResponse',
    'PATCH /api/deck/issues/:id': 'DeckIssueWriteResponse',
    'PUT /api/deck/issues/:id/planned': 'DeckIssueWriteResponse',
    'PUT /api/deck/issues/:id/state': 'DeckIssueWriteResponse',
    'POST /api/deck/start': 'DeckStartResponse',
  },
  strict: true,
  legacy: {
    'PATCH /api/issues/:issueId':
      'UpdateIssueInput.expectedRevision required; compare before editing; return {issue: Issue}',
    'POST /api/issues/:issueId/start':
      'StartIssueInput.expectedRevision optional; use saved revision on save then start; stale version fails before dispatch',
    'GET /api/coordinators/:id/thread':
      'CoordinatorEntryVNext.deckStart? even on truncated or paged first message; worker.message with content.text, including pending entries',
    'GET /api/coordinators/:id/thread/:seq': 'same deckStart on full message; worker.message with full content.text',
    unchanged: ['MoveIssueInput', 'IssueInput', 'POST /api/issues/:issueId/comments'],
  },
  write: 'expectedUpdatedAt required except create and start; no writes, events or automatic retries on conflict',
  start:
    'DeckStartInput; preserve explicit model overrides and user text; provider for Router only; routerModel, routerMode, features.notify_router and features.worker_messages override the file; 201 after first message queued; no follow-up send or blind replay',
  preference:
    'API 120: projectId required; the configuration a start without overrides would use now, read from the device; unavailable models kept with their problem; overrides empty; stores nothing; 503 dispatcher_offline',
  deckStart:
    'Only on tagged initial user.message; firstSeq, prefixEnd and userTextStart (UTF-16 offsets), ordered issues [{id,number,title}] with current titles in preview and full entry',
  workerNotification: {
    feature:
      'meta.features includes notify_router (default false) and worker_messages (default true). Preserve stored values. CoordinatorPreference.router.workerMessages defaults true, override path router.workerMessages.',
    kind: 'worker.message',
    content: { text: 'string' },
    from: 'Worker name',
    to: 'router or recipient Worker',
    expects: 'act for notification (legacy info), info for peer',
    links: ['sender', 'recipient for peer only'],
    origin:
      'Sender session and turn. Peer inputSession identifies recipient session, MessageOrigin coordinator_worker. input_failed and input_unknown include optional from for a single peer message.',
    placement:
      'Visible during the turn. Only act wakes the Router. Same seq when inBatch changes from null to the next batch number. byBatch and byAttempt remain null.',
    delivery:
      'Independent of worker.turn_end. Read via the existing Thread routes and coordinator.updated invalidation.',
  },
  pagination: {
    limit: {
      default: 50,
      min: 1,
      max: 200,
    },
    issues: 'exclusive cursor for scope + group + trimmed q; recent within 24h, subset of closed',
    filter: 'q filters rows and counts by number (# optional) or case-insensitive literal title substring',
    activities: 'exclusive before position, ascending within page',
    coordinators: 'open and ended within 7 days',
    stats:
      'host-local Monday; projects and stats split waitingCount (Coordinator) and issueWaitingCount (Issue events)',
  },
  activities: ['coordinator_started', 'coordinator_ended', 'state_changed'],
  push: 'deck.changed {projectId,issueIds?,coordinatorId?} after commit; also consume issue.updated, issue.activity.updated, coordinator.updated',
  errors: {
    400: ['invalid_request', 'invalid_dependency', 'dependency_cycle'],
    404: ['not_found'],
    409: [
      'issue_edit_conflict',
      'issue_admission_in_progress',
      'issue_not_movable',
      'attachments_invalid',
      'project_changed',
      'claude_halted',
      'claude_api_key_missing',
      'claude_api_transport_unprotected',
    ],
    422: [
      'agent_not_found',
      'agent_not_authenticated',
      'coordinator_model_unavailable',
      'coordinator_device_not_local',
      'coordinator_device_home_unknown',
    ],
    503: ['dispatcher_offline', 'agent_check_unanswered'],
  },
  otherErrors: 'API 108 envelope including commandFailed, authentication, version and size checks',
} as const;
/** API 108: the same nested Issue is used by HTTP responses and issue.updated. */
export const API_ISSUE_VIEW = {
  state: ['open', 'done', 'dropped'],
  run: 'required, including drafts; run.status and run.endedAt are independent of state and endedAt',
  removed: 'flat execution fields and categoryId; use run and board.categoryId',
  updatedAt: 'last change to the issue itself',
  revision: 'version of the entire view; unchanged on queue position or checkedAt refresh alone',
  requests: 'unchanged, flat fields',
} as const;
/** API 107: separate the issue, its execution and board placement in responses and issue.updated. */
export const API_ISSUE_LAYERS = {
  stateFromStatus: { done: 'done', cancelled: 'dropped', otherwise: 'open' },
  planned: false,
  run: 'always present, including drafts; flat execution fields retained through API 107',
  board: 'board.categoryId also sent as categoryId through API 107',
  revision: 'version of the entire issue view, equal to updatedAt through API 107',
  attachments: 'listed in issue.attachments, omitted from GET /api/issues/:issueId/items',
} as const;
/** API 61: command-line writes and their provenance in issue timelines. */
export const API_CLI_WRITES = {
  write: ['POST /api/attachments', 'POST /api/projects/:projectId/issues', 'POST /agent/v1/issues/:number/comments'],
  start: 'POST /api/projects/:projectId/issues with start=true',
  session: [
    'GET /api/issue-choices',
    'POST /api/attachments',
    'POST /api/projects/:projectId/issues in own project with start=false',
  ],
  sessionDeviceEntryApi: 404,
  sessionDraftLimit: 10,
  errors: { session_not_allowed: 403, client_not_allowed: 403, issue_limit: 429 },
  activities: ['created.by', 'issue_created', 'comment.author.client', 'session_started.by.client', 'queued.by.client'],
  authorizationMinutes: 20,
} as const;

/** API 60: direct CLI access, approval links, and project reads. */
export const API_CLI_DIRECT_ACCESS = {
  authorizePage: '/account/cli/authorize?code=XXXX-XXXX',
  deviceEntry: {
    anonymousPost: ['/api/cli/authorizations', '/api/cli/authorizations/token'],
    bearerGet: ['/api/projects', '/api/workbench', '/api/issue-choices', '/api/cli/whoami'],
    bearerPost: ['/api/cli/logout'],
    otherApiOrCookie: 404,
  },
  tunnel: { authorizationRequests: '403 tunnel_not_allowed', bearer: 'not forwarded' },
  agentIssues: { always: ['attention', 'updatedAt'] },
  clientPlan: { downloadPath: null },
} as const;
/** API 55: AgentPlan replaces source filePath with a device-local downloadPath;
 * each AgentPlanVersion adds the SHA-256 of its exact UTF-8 content for safe downloads. */
export const API_AGENT_PLAN_DOWNLOAD = {
  routes: ['GET /agent/v1/plan', 'GET /agent/v1/issues/:number/plan'],
  removedFields: ['AgentPlan.filePath'],
  addedFields: ['AgentPlan.downloadPath', 'AgentPlanVersion.sha256'],
  downloadPath: 'calling device home/issues/target issue ID/plan.md; null without a device home',
  sha256: 'exact version content encoded as UTF-8',
} as const;
/** API 27: explicit choices when plan execution shares a working directory. */
export const API_MAIN_BRANCH = {
  executeFields: ['switchToWorktree', 'acknowledgeMainBusy'],
  switchFields: ['acknowledgeDirty'],
  errors: {
    main_branch_busy: { status: 409, fields: ['issues'] },
    worktree_busy: 409,
    issue_device_locked: 409,
    master_dirty: 409,
    issue_not_editable: 409,
    issue_ended: 409,
    dispatcher_offline: 503,
  },
} as const;
/** Public methods, request validation expressions and direct response statuses.
 * Update with route changes; the fingerprint also extracts app.ts independently.
 * Domain errors are documented in kb/docs/server-api.md and require semantic review. */
export const API_GATE = {
  discovery: 'GET /api/version',
  errors: [400, 428, 409],
  headers: ['X-Vibench-Api-Version', 'X-Vibench-Tunnel-Version'],
  fileStatuses: [200, 206, 304, 416],
} as const;
/** Request bodies at both entrances (src/http/body.ts): over the cap is 413 request_too_large (API 5). */
export const API_BODY_LIMITS = {
  status: 413,
  code: 'request_too_large',
  anonymous: 65536,
  authenticated: 16777216,
} as const;
/**
 * API 28: verifications, Code Reviews and batches of artifacts are one submission type, told apart by
 * kind and numbered within the issue and kind; evidence and reports are files of a submission, not
 * items. Every stored file is read by its own id. Activities, the session view and the attention
 * push say number instead of round; a batch of artifacts is artifacts_submitted.
 */
export const API_SUBMISSIONS = {
  list: 'GET /api/issues/:issueId/submissions',
  kinds: ['verification', 'review', 'artifacts'],
  roles: ['report', 'evidence', 'artifact', 'verification_plan'],
  ids: ['sub_', 'acs_', 'aup_'],
  file: 'GET /api/issues/:issueId/files/:fileId',
  fileState: 'GET /api/issues/:issueId/files/:fileId/state',
  fileChangedHeader: 'X-File-Changed',
  fileErrors: { file_gone: 410, file_unreadable: 502, device_offline: 503 },
  itemTypes: ['plan', 'artifact'],
  activities: {
    verification_submitted: ['number', 'verdict'],
    review_submitted: ['number'],
    artifacts_submitted: ['submissionId', 'title', 'count'],
  },
  agentReply: 'submissions',
  sessionNumbers: ['verification.number', 'review.number'],
  promptVariables: ['verificationNumber', 'reviewNumber'],
  titleMaxCharacters: 80,
  reservedNames: ['verification-list.md', 'verification-report.md', 'review-report.md'],
  agentErrors: { file_too_large: 413, file_type_not_allowed: 415, invalid_file_name: 422, file_manifest_mismatch: 422 },
} as const;
/**
 * API 29: an HTML file as the Mac's own page shows it, in its frame and in a new tab
 * (`?view=page`). A page fragment (past a BOM, white space and comments, its first 1024 bytes
 * start with neither <!doctype nor <html) is the shared skeleton (@vibench/connection/artifact-page)
 * and then the file, whole, less a byte order mark: 200 with no ranges, never immutable, its ETag the
 * skeleton's and the file's SHA-256 hashed together. A complete document and any other type are the
 * file as without it. Any view but page, embed (API 49, API_EMBED_VIEW) and mark (API 195,
 * API_MARK_VIEW) is 400.
 */
export const API_PAGE_VIEW = {
  file: 'GET /api/issues/:issueId/files/:fileId',
  query: { view: ['page', 'embed', 'mark'] },
  sniffBytes: 1024,
  fragment: { status: 200, acceptRanges: 'none', cacheControl: 'private, no-cache', range: 'ignored' },
  invalidView: { status: 400, code: 'invalid_request' },
} as const;
/**
 * API 30: every design initial session's first message is the design prompt, origin design, with
 * Claude's design skills or without; the preview answers the same, so a design with the skills is no
 * longer the description as it stands. The design prompt has one more variable, pageFormat, which
 * the server fills in: with the skills a sentence naming artifact-design, without them (Codex, or
 * the switch off) the page format. It is not required and not changed on the prompts page.
 */
export const API_DESIGN_PROMPT = {
  preview: { origin: { design: 'always', planning: 'withoutPlanMode' } },
  promptVariables: { design: ['pageFormat'] },
  pageFormat: ['designSkills', 'pageSpec'],
} as const;
/**
 * API 11: Issue attachments. The upload body is the file's raw bytes (any content-type), at most the
 * authenticated body cap; an issue keeps at most 20, saved as the complete list of ids. A start whose
 * attachment cannot be put on the device answers startError attachment_delivery_failed.
 */
export const API_ATTACHMENTS = {
  upload: 'POST /api/attachments',
  maxBytes: 16777216,
  perIssue: 20,
  ids: ['ii_', 'upl_'],
  heldMs: 86400000,
  stagedPerCaller: { count: 40, bytes: 335544320, callers: ['client', 'session', 'user'] },
  binding:
    'match the uploading principal or reject with attachments_invalid; only original Issue create/edit accept unowned pre-62 uploads',
  edits:
    'same-name replacement records one edited activity even with equal name lists; retaining the same IDs records no attachment change',
  errors: { invalid_attachment: 400, attachments_invalid: 409, upload_limit: 429 },
  startError: 'attachment_delivery_failed',
} as const;

/** API 13: project-local immutable numbers and persisted actual task branches. */
export const API_ISSUE_NUMBERS = {
  issue: ['number', 'taskBranch'],
  dependencies: 'number',
  attentionNotice: 'issue.number',
} as const;
/** API 14: drafts may end without sessions; reopening one returns to Backlog without attention. */
export const API_DRAFT_LIFECYCLE = {
  endable: ['draft', 'started'],
  reopenWithoutSession: { status: 'draft', category: 'backlog', attention: null },
} as const;
/**
 * Security review B-O1: a passkey login does these only within five minutes of a user verification
 * (logging in, or POST /api/auth/passkey/verify), else 403 passkey_verification_required; a password login
 * is never asked. `routes` are refused before anything is
 * looked up; `creating` only when the request would add something new (API 7: a push subscription
 * for an endpoint the host does not have; new keys for one the same login's passkey made are free).
 */
export const API_PASSKEY_VERIFICATION = {
  status: 403,
  code: 'passkey_verification_required',
  windowMs: 300000,
  routes: [
    { method: 'POST', path: '/api/passkey-links' },
    { method: 'POST', path: '/api/cli/authorizations/:code/approve' },
    { method: 'DELETE', path: '/api/passkeys/:id' },
    { method: 'POST', path: '/api/devices/pairings' },
    { method: 'PUT', path: '/api/devices/:subId/access/:masterId' },
    { method: 'PUT', path: '/api/claude-api-credentials' },
    { method: 'DELETE', path: '/api/claude-api-credentials' },
  ],
  creating: [{ method: 'POST', path: '/api/push/subscriptions' }],
  changing: [
    { method: 'PATCH', path: '/api/cli/clients/:id', field: 'permission' },
    { method: 'POST', path: '/api/claude-api-credentials/test', field: 'apiKey' },
  ],
} as const;
/** API 86: every credential operation is scoped to the authenticated account. */
export const API_CLAUDE_API_CREDENTIALS = {
  read: 'GET /api/claude-api-credentials',
  save: 'PUT /api/claude-api-credentials',
  remove: 'DELETE /api/claude-api-credentials',
  test: 'POST /api/claude-api-credentials/test',
  testMissingSavedKey: { status: 409, code: 'claude_api_key_missing' },
  testErrors: ['invalid_key', 'balance_low', 'network', 'upstream'],
  cache: 'no-store',
  push: 'claude_api.updated',
} as const;
/** API 19: manual checking templates preserve the user's message, with no origin. API 34: the design template (API_DESIGN_TEMPLATE) is a built-in after planning. */
export const API_CHECKING_TEMPLATES = {
  builtins: ['planning', 'design', 'rework', 'verification', 'review'],
  kinds: ['verification', 'review'],
  rendered: ['name', 'text', 'kind', 'title', 'selection', 'purpose', 'planMode'],
  errors: { nothing_to_check: 409, kindWithPlanMode: { status: 422, code: 'invalid_request' } },
} as const;
/** API 24: initial configuration is independent from execution and later sessions. */
export const API_SESSION_KINDS = {
  reporterPlan: {
    manifest: 'plan?',
    requestVia: 'reporter',
    versionVia: 'reporter',
    eligible: 'planningWithoutPlanMode',
  },
  initialKinds: ['planning', 'design', 'default'],
  validation: {
    planningRequiresPlanMode: false,
    purposeWithKind: 400,
    purposeRequiresPlanMode: false,
    invalidReportPlan: 422,
  },
  editedFields: ['initialKind', 'designSkills'],
  builtInExecutionEffort: ['xhigh', 'highestAvailable', null],
  issueFields: ['initialKind', 'designSkills', 'executeAgent', 'executeModel', 'executeEffort'],
  defaults: {
    initialKind: 'planning',
    planMode: true,
    designSkills: true,
    executeAgent: null,
    executeModel: null,
    executeEffort: null,
  },
  initialConfiguration: {
    fields: ['initialKind', 'designSkills', 'agent', 'model', 'effort', 'planMode'],
    immutableAfterStart: true,
  },
  purpose: { values: ['planning', 'design', 'default'], historical: null, snapshot: true },
  createSession: { purpose: ['planning', 'design'], excludes: 'kind', requiresPlanMode: false },
  agentDefaults: ['execute', 'review', 'verification', 'merge'],
  executionFallback: ['issue', 'prompts', 'builtIn'],
  otherFollowUpFallback: ['issue', 'prompts', 'execute'],
  promptKeys: ['planning', 'design', 'execute'],
  requiredVariables: { planning: ['issueDescription'], design: ['issueDescription'], execute: ['plan'] },
  messageOrigins: ['planning', 'design', 'execute'],
  preview: {
    optional: ['initialKind', 'planMode', 'designSkills', 'agent', 'title', 'extraRequirements', 'issueId'],
    response: ['text', 'origin?'],
    origin: ['design', 'planning'],
  },
} as const;
/**
 * API 34: the built-in 「设计」 template of a new session. Rendering gives both drafts (with the design
 * skills and without) and the switch's default, so the form switches without asking again. A session
 * made from it is a design session; with Claude and the skills on, only its own snapshot carries them
 * (withDesignSkills), the issue's setting is not changed. The first message is the user's, no origin.
 */
export const API_DESIGN_TEMPLATE = {
  builtins: ['planning', 'design', 'rework', 'verification', 'review'],
  rendered: {
    purpose: 'design',
    planMode: false,
    fields: ['designSkills', 'designTexts'],
    designTexts: ['skills', 'plain'],
    text: 'pickedByInitialConfiguration',
  },
  createSession: {
    purpose: ['planning', 'design'],
    designSkills: 'onlyWithDesign',
    defaultDesignSkills: 'issue',
    snapshot: 'withDesignSkills',
  },
  errors: {
    designSkillsWithoutDesign: 400,
    designWithPlanMode: { status: 422, code: 'invalid_request' },
    purposeWithKind: 400,
  },
  origin: null,
} as const;
/** API 31: the account's colours and reason categories; the server stores differences and checks names only. */
export const API_APPEARANCE = {
  routes: ['GET /api/appearance', 'PUT /api/appearance'],
  response: ['settings', 'customized', 'updatedAt'],
  settings: ['preset', 'colors', 'reasons'],
  presets: ['signal', 'colorblind', 'contrast'],
  request: { settings: 'AppearanceSettings | null', strict: true, nullMeaning: 'drop the row, back to the default' },
  push: { type: 'appearance.updated', fields: ['appearance'], onEverySave: true },
  errors: { unknownName: 400, extraField: 400 },
} as const;
/**
 * API 32: the initial session and follow-up rows the account's last new issue was saved with, one
 * for the whole account; creating an issue records them, saving a draft records them when they changed.
 */
export const API_ISSUE_CHOICES = {
  routes: ['GET /api/issue-choices'],
  response: ['choices', 'updatedAt'],
  choices: [
    'initialKind',
    'planMode',
    'designSkills',
    'agent',
    'model',
    'effort',
    'executeAgent',
    'executeModel',
    'executeEffort',
    'autoReview',
    'reviewAgent',
    'reviewModel',
    'reviewEffort',
    'verificationMode',
    'verificationAgent',
    'verificationModel',
    'verificationEffort',
    'mergeAgent',
    'mergeModel',
    'mergeEffort',
  ],
  recordedBy: ['POST /api/projects/:projectId/issues', 'PATCH /api/issues/:issueId (draft, choices changed)'],
  none: { choices: null, updatedAt: null },
} as const;
/** API 33: the session view no longer carries claudeSessionId, the alias of agentSessionId kept for old clients. */
export const API_SESSION_FIELDS = { removed: ['claudeSessionId'], use: 'agentSessionId' } as const;
/**
 * API 35: the plan is the issue's (kb/plans/2026-11-11-plan-as-issue-data.md). Only a newer version
 * cancels one that waits; ending a session or the issue leaves it waiting. A version outlives the
 * session that submitted it: sessionId and requestId are null once that session is deleted, executing
 * then comes after the main session, sending back is 409 plan_source_removed. The whole plan is
 * deleted at once, pushed as issue.item.deleted and recorded as the plan_deleted activity.
 */
export const API_PLAN_AS_ISSUE_DATA = {
  deletePlan: { route: 'DELETE /api/issues/:issueId/items/:itemId', response: ['issue'] },
  push: { type: 'issue.item.deleted', fields: ['issueId', 'itemId'] },
  activities: { plan_deleted: ['itemId', 'versions'] },
  version: { sessionId: 'null once its session is deleted', cancelledBy: 'a newer version only' },
  errors: {
    plan_busy: 409,
    plan_source_removed: 409,
    issue_not_startable: 409,
    notPlan: { status: 422, code: 'invalid_request' },
  },
} as const;

/** API 87: Claude Provider is selected before launch and snapshotted separately from observed authentication. */
export const API_CLAUDE_PROVIDER_SELECTION = {
  providers: ['subscription', 'api'],
  issueFields: ['provider', 'executeProvider', 'reviewProvider', 'verificationProvider', 'mergeProvider'],
  selectionFields: {
    issue: 'five provider fields',
    defaults: 'selection.provider',
    presets: 'provider',
    side: 'provider',
    execute: 'provider',
    newSession: 'provider',
    merge: 'provider',
    rebase: 'provider',
    coordinator: 'provider',
  },
  selectionDefault: 'subscription for Claude, null for Codex',
  session: {
    snapshot: 'provider',
    historical: null,
    observations: ['authSource', 'authMismatch'],
    item: 'auth_mismatch',
  },
  directory: { identity: ['agent', 'provider'], api: 'account-specific, separately inspected' },
  errors: { invalid_request: 400, claude_api_key_missing: 409, claude_api_transport_unprotected: 409 },
} as const;
/**
 * API 36: the main branch is held by issues and queued for (kb/plans/2026-11-09-auto-queue.md). An issue
 * holds a place from its first session that writes code (Session.writesCode) until it ends, an Agent
 * verification passes or the user releases it; status waiting is a queue entry waiting for it, admitted
 * first come first served once nobody holds the place. main_branch_busy lists BranchHolder, holders
 * first, then the queue entries before the request. Issue.queue's deviceId is API 50 (API_QUEUE_DEVICE);
 * Issue.queue's cwd and Issue.mainHold's deviceId and cwd are API 64 (API_QUEUE_PLACE).
 */
export const API_QUEUE = {
  routes: {
    release: { route: 'POST /api/issues/:issueId/main-branch/release', response: ['issue'] },
    cancel: { route: 'DELETE /api/issues/:issueId/queue', response: ['issue'] },
    now: { route: 'POST /api/issues/:issueId/queue/now', response: ['issue', 'startError'] },
  },
  requests: {
    execute: ['queue'],
    sessions: ['writesCode', 'queue', 'acknowledgeMainBusy'],
    merge: ['queue', 'acknowledgeMainBusy'],
    issues: ['autoMerge'],
  },
  issue: ['queue', 'mainHold', 'mainReleasedAt', 'autoMerge'],
  session: ['writesCode'],
  queue: ['kind', 'deviceId', 'cwd', 'since', 'auto', 'version', 'sessionName', 'position', 'blockers', 'failure'],
  mainHold: ['since', 'queuedBehind', 'deviceId', 'cwd'],
  holder: ['id', 'number', 'title', 'status', 'queued'],
  status: { waiting: '排队中' },
  attention: ['queue_failed'],
  activities: {
    queued: ['kind', 'version', 'auto'],
    dequeued: ['kind', 'outcome', 'bypass', 'code', 'message'],
    main_released: ['by'],
    main_reclaimed: [],
  },
  errors: {
    main_branch_busy: { status: 409, fields: ['issues'] },
    issue_queued: 409,
    not_queued: 409,
    not_holding: 409,
    main_release_busy: 409,
    issue_busy: 409,
    invalid_request: 400,
  },
} as const;
/** Coordinator snapshots, lifecycle, Thread and session item reads. */
export const API_COORDINATORS = {
  auth: 'login cookie',
  snapshots:
    'one increasing process-wide rev per snapshot or command response; client comparisons are per connection generation',
  list: 'open then ended; descending last Thread entry time or creation time, then ascending ID',
  detail: 'summary, meta, Status, board, workers and observations, Router, reminders, Thread watermarks and readSeq',
  read: 'PUT { seq } returns { readSeq } without rev or event; per user max seq, 1..lastSeq including ended, 400 invalid_request, 404 not_found',
  summary:
    'nullable readSeq and nullable settledReply { seq, at, preview } for latest nonblank Router reply leaving no work, excluding idle housekeeping',
  groupNote: 'optional verbatim note on the same user.answer, omitted when blank',
  clocks: {
    stalled:
      'workerStates[].stalled indicates silence in a turn, or background tasks past the first wait check once the turn is over. longTurnSince is the start of an overlong active turn or null',
    reminders: 'pending only, { id: R<n>, dueAt, text, createdAt }[], ordered by dueAt then reminder number',
    threadEvents: [
      'reminder_due',
      'worker_stalled',
      'worker_wait_check',
      'worker_idle',
      'conversation_idle',
      'quiet',
      'task_check',
      'flag_check',
      'file_check',
      'quota_alert',
      'quota_recovered',
      'worktree_recycled',
      'worktree_idle',
    ],
  },
  routerSessions: {
    field: 'router.sessions',
    shape: '{ n, id }[]',
    scope: 'all Router registrations of this Coordinator, including current and replaced',
    order: 'ascending registration ordinal',
  },
  routerSessionFacts: {
    field: 'on router.session, null while no session is open',
    startedAt: 'API 122: when the session was registered; kept when its process goes and comes back',
    lastActivityAt: 'API 122: latest of its output, being handed work, a turn start and a turn end; null before any',
    observedEffort:
      'API 122: the effort the Agent reported at its last start, whatever choice.effort asked for; null when it did not say',
    contextUsage: 'API 122: { usedTokens, windowTokens, percent, at } as in Worker observations, or null',
    contextSwitch: 'API 156: { defaultTokens, overrideTokens, tokens, measured } on the current registration only',
  },
  claudeAuthObservation:
    'Router view and Worker observations return authSource (string or null) and authMismatch (boolean) for the current session; no observation is null and false',
  routerReasonErrorCode:
    'optional errorCode on Router reasons and corresponding Thread entries when the session supplied a code',
  workerClaudeApiRecovery:
    'missing API credentials and unprotected transport fail the input before sending; another message can resume the same Worker',
  thread: {
    cursor: 'seq',
    exclusive: true,
    defaultLimit: 50,
    maxLimit: 200,
    defaultDirection: 'older',
    afterZero: true,
    hasBefore: true,
    hasAfter: true,
    previewContentBytes: 65536,
    pageAttempts: 10,
    blockDetail: 'all attempts',
    entryDetail: 'full content and referenced block summaries',
  },
  search: {
    since: 'API 169: POST /api/coordinators/:id/search, a read: no rev, no write, no push; also when ended',
    match:
      'terms split at whitespace, 8 at most, every one a literal substring of the same entry; ASCII letters in any case',
    scopes: {
      mine: 'user.answer, and user.message but /recap, /overview and private words in a taken-over session',
      received: 'nonblank router.turn_end and worker.turn_end replies, worker.message to router',
      all: 'mine, received, the other user.message, worker.message between Workers, the words written in accepted calls, and session.text',
    },
    sessionText:
      "API 170: kind 'session.text' with session { worker, n, item, turn }: what a Worker wrote in a session on the way to its reply. Only in the scope all and only with a query; not when it is the reply itself. seq is the worker.turn_end of the same session and turn, null while the Thread has none; no links",
    never: 'cancelled words, rejected and built-in calls, calls without words of their own, system.event',
    blankQuery: 'lists the scope; write_status calls neither listed nor counted',
    text: 'from 20 code points before the first hit, 300 long, longer only to hold that hit; the first 300 without a query. The words of a Deck start count from deckStart.userTextStart',
    order:
      'newest first; before is a cursor from the last hit, exclusive; totals of all three scopes on every page. session.text comes right after its reply; API 171: without one by its own time, right after the first entry later than it. The pages after the first are of the Thread as the first found it',
  },
  title: 'trimmed, nonempty, single line, at most 80 Unicode code points',
  preference:
    'API 162: router.contextLimit is the file limit in tokens or null. Project replaces global, fallback builtin. Reload rejects missing (404), invalid (422) or ended (409), retains start choices and returns dropped paths. Worker behavior is snapshotted.',
  issueAuthor:
    'API 106: created.by and comment.author include coordinator snapshots (coordinatorId, title, worker, sessionId). AgentComment exposes only type, title and worker. Null worker means Router.',
  entryRefs:
    'API 105: Coordinator links and structured entry references use E:n for Thread entries and reserve #N for Issues. Original tool arguments and batch text are preserved.',
  routerSession: 'n, id, mode and choice (agent, model, effort) snapshotted when the current Router session opened',
  routerMode: 'optional on create, defaults from coordinator.yaml; PATCH accepts title only',
  recovery: {
    router:
      'needsUser, autoRetries (current block or zero), switchRequested, optional reason.final and turn_timeout reason',
    attention: 'only a final Router stop or a usage limit that requires the user, while the Coordinator is open',
    worker:
      'switchRequested, nullable sessions[].endedReason, and failStreak, failing, nullable nextInputSwitch on observations (Router or @name; tokens does not switch direct talk or its hand back)',
    thread:
      'API 126: session_switched may include usedTokens of the previous Router session and reason recap. ' +
      'optional router_stopped batch and attempt, session_switched records, and router.call entries with builtin: true',
    settlingRefused:
      'API 96: optional settlingRefused (E:seq refs of message_worker calls refused while the record was on its way) on worker.turn_end, Worker session system events and session_switched, once; such a session_switched expects act',
    workerBriefOrigin: 'coordinator_brief',
    routerSwitch: '{ rev, summary, router, switched }; switched is none, next or now',
    routerThreshold:
      '{ rev, summary, router } without delivery. contextSwitch.defaultTokens uses the Coordinator preference before host defaults. 409 router_threshold_changed on stale edits or pending switch',
    workerDisplay:
      'Worker registrations add pinnedAt, color, contextSwitch (advisor thresholds or null). PATCH accepts pinned and/or color (blue, teal, green, violet, magenta or null), including after end. Returns { worker }. Pinning archived workers fails with worker_archived.',
    modelsChanged:
      'API 165: system.event models_changed { moved, skipped, preference }, expects info, to each open Coordinator of the device whose aliases name other models after a catalog change; none when nothing changed',
    workerArchivedAt: 'API 163: Worker registrations include archivedAt, the last archive time, or null while active',
    workerEffort:
      'API 161: workerStates and archivedWorkerStates include observedEffort from the current session’s latest start or null, independent of registered effort',
    workerActivity:
      'API 155: workerStates and archivedWorkerStates include lastActivityAt for the current session or null',
    workerSwitch: '{ rev }; queues a switch on the next input to an idle active advisor; missing Worker is not_found',
  },
  proposals:
    'API 172: proposedEntry (worker.call seq or null), proposed status before release, worker.turn_end proposed IDs and proposal_reminder event. Only open Questions can be answered. Up to six per group.',
  question:
    'open cards appear in attention after a Router that needs the user and before Flags; answer once by number with option, verbatim non-blank text or both; ownership comes from login; ending preserves open cards',
  takeover: {
    message:
      'verbatim text; explicit to takes precedence over @name; via session requires to and matching takenOver, reactivate requires to',
    workerStates:
      'takeover {since, talked} or null, takeoverAsked and interruptible booleans; waiting_user.waitingFor is question, review or conversation',
    userMessage: 'via session is info unless taken over, legacy opens preserved',
    workerTurnEnd: 'optional userTalked true when a turn visible to the Router included words in the Worker session',
    cancelMessage:
      'API 121: { rev, entry }, again the same; only user.message not given yet: to the Router with inBatch null, to a Worker while held attachments or worker; held dropped with heldDetail { kind: cancelled, at }, hidden from the Router and Workers; entry_not_found, coordinator_message_already_sent, coordinator_message_not_sent (dropped for another reason), coordinator_ended',
    workerActions:
      '{ rev, entry } for interrupt, archive, take-over and hand-back (summary boolean); interrupt records the request, archive wakes the Router with worker_archived',
    threadEvents: [
      'questions_cancelled',
      'taken_over',
      'handed_back',
      'worker_reactivated',
      'worker_archived',
      'interrupt_requested',
    ],
    handBackOrigin: 'coordinator_handback',
    entryInputSession:
      'every entry has inputSession { n, id } of the Worker session its words went into (a switch they caused included), else null',
  },
  workerItems: { cursor: 'item ID', session: 'Worker registration ordinal', actualSessionId: true },
  sessionItems:
    'as_ GET list and detail accept registered Router and Worker sessions and include auth_mismatch items; historical reads allowed',
  itemTurn:
    'Worker pages, general pages, item detail and item pushes expose the stored as_ turn (number or null); Issue items omit turn',
  push: {
    coordinatorUpdated: 'all authenticated streams, even unchanged summaries, readSeq null',
    sessionItems: 'subscribed actual session ID only, without detail',
  },
  errors: {
    invalid_request: 400,
    not_found: 404,
    entry_not_found: 404,
    unauthorized: 401,
    session_not_allowed: 403,
    client_not_allowed: 403,
    dispatcher_offline: 503,
    agent_check_unanswered: 503,
    claude_halted: 409,
    agent_not_found: 422,
    agent_not_authenticated: 422,
    coordinator_device_not_local: 422,
    coordinator_device_home_unknown: 422,
    coordinator_model_unavailable: 422,
    coordinator_retry_refused: 409,
    coordinator_switch_refused: 409,
    coordinator_worker_archived: 409,
    coordinator_worker_last_implementer: 409,
    worker_archived: 409,
    coordinator_worker_settling: 409,
    coordinator_worktree_unavailable: 409,
    coordinator_worker_not_working: 409,
    coordinator_worker_taken_over: 409,
    coordinator_takeover_changed: 409,
    coordinator_nothing_to_hand_back: 409,
    coordinator_message_already_sent: 409,
    coordinator_message_not_sent: 409,
    question_not_open: 409,
    review_not_open: 409,
    coordinator_ended: 409,
    coordinator_not_ended: 409,
  },
  coordinatorWorker: 'permanent name, nullable role and snapshotted Agent configuration',
  processOwner: 'exactly one of session or coordinator',
} as const;

/**
 * API 92 (kb/plans/coordinator/artifacts.md「审阅之后的修订」, coordinator-interactions.md 9b): the user's
 * words to a Coordinator take attachments (upload ids of the same login; the text may then be blank);
 * Workers submit Artifacts (A<n>-<version>), listed in the detail and on the turn's worker.turn_end; questions
 * carry materials and tasks evidence (Artifact ids); a user.message's attachments, its held state, and a
 * worker.turn_end's reply files are read with the entry. A Coordinator's files are read by id, the files
 * a reply mentions by number only; login cookie only.
 */
export const API_COORDINATOR_FILES = {
  message: {
    attachments: 'upload ids (upl_), at most 20, same login, unexpired, distinct names',
    blankTextWithAttachments: true,
    refs: 'Router only, no @name, to or via. Up to 50 visible {to:E:n} or {to:A<n>-<version>,quote?:1..2000,text:1..8192,file?} or {to:A<n>-<version>,item:C<n>,text:1..8192} or {to:A<n>-<version>,spot,text} (API 195: API_FILE_MARKS). file (API 187), only with quote: the path among files of the Markdown file quoted, without it the main file. images (API 193): API_COMMENT_PICTURES. Annotations allow blank body. Invalid references return 400.',
  },
  entry: {
    placement: {
      held: ['attachments', 'worker', 'dropped', null],
      heldDetail: ['retrying', 'attachments_failed', 'worker_archived', 'cancelled', null],
    },
    refs: 'user.message preserves refs in order, links deduplicates targets',
    attachments: 'user.message with attachments: { fileId, name, mime, size, width, height, delivered }[]',
    replyFiles: 'worker.turn_end: { n, path, name, artifact, artifactVersion }[] and replyFilesChecked',
    turnEndArtifacts:
      'content.artifacts: { id, title, path, files?: number }[] last per path in submission order, IDs in artifacts, links, materials and evidence use A<n>-<version> including version 1, legacy A<n> pins version 1',
    systemEvent: 'attachment_delivery_failed { entry, code, file, message, worker?, via?: session }',
  },
  detail: {
    artifacts:
      'CoordinatorArtifact[] all versions oldest first, version: number, clearedAt: string | null, files: { path, fileId, name, mime, size }[]',
    questionMaterials:
      'sources: string[] (Worker then Router), materials: string[] (latest per source path at question time unless versions named in question, impact or options)',
    taskEvidence: 'evidence: string[]',
  },
  file: 'GET /api/coordinators/:id/files/:fileId',
  annotations:
    'exact version or 404, visible annotations: {entry,at,quote: string | null (whole file or item),item: string | null,file: string | null (main file),spot (API 195),text,images (API 193)}[] in Thread and message order',
  tree: 'GET /api/coordinators/:id/artifacts/:key/tree/:path{.+} exact version, main name or member relative path',
  replyFile: 'GET /api/coordinators/:id/reply-files/:n',
  replyFileState: {
    route: 'GET /api/coordinators/:id/reply-files/:n/state',
    states: ['live', 'gone', 'offline', 'unreadable'],
  },
  query: { view: ['page', 'embed', 'mark'] },
  replyFileChangedHeader: false,
  errors: {
    attachments_invalid: 409,
    not_found: 404,
    artifact_cleared: 410,
    file_gone: 410,
    file_unreadable: 502,
    device_offline: 503,
  },
} as const;

export const API_PAGE_PERF = {
  request:
    'POST /api/perf/page PagePerformance, signed in, 16 KiB max, 413 above it, drop unknown operations and routes',
  response: '204',
} as const;

export const API_ROUTES = [
  { method: 'POST', path: '/api/perf/page', requests: [], statuses: [] },
  { method: 'POST', path: '/api/usage/pages', requests: ['readBody(c, usagePageBody)'], statuses: ['204'] },
  {
    method: 'GET',
    path: '/api/deck/attention',
    requests: ['parse(deckScopeQuery, c.req.query())', 'c.req.query()'],
    statuses: ['200'],
  },
  {
    method: 'GET',
    path: '/api/deck/coordinators',
    requests: ['parse(deckScopeQuery, c.req.query())', 'c.req.query()'],
    statuses: ['200'],
  },
  {
    method: 'GET',
    path: '/api/deck/issue-events',
    requests: ['parse(deckScopeQuery, c.req.query())', 'c.req.query()'],
    statuses: ['200'],
  },
  {
    method: 'GET',
    path: '/api/deck/issues',
    requests: ['parse(deckIssuesQuery, c.req.query())', 'c.req.query()'],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/deck/issues',
    requests: ['readBody(c, deckCreateIssueBody)'],
    statuses: ['201'],
  },
  {
    method: 'GET',
    path: '/api/deck/issues/:id',
    requests: ["c.req.param('id')", 'parse(deckIssueQuery, c.req.query())', 'c.req.query()'],
    statuses: ['200'],
  },
  {
    method: 'PATCH',
    path: '/api/deck/issues/:id',
    requests: ["c.req.param('id')", 'readBody(c, deckUpdateIssueBody)'],
    statuses: ['200'],
  },
  {
    method: 'PUT',
    path: '/api/deck/issues/:id/planned',
    requests: ["c.req.param('id')", 'readBody(c, deckPlannedBody)'],
    statuses: ['200'],
  },
  {
    method: 'PUT',
    path: '/api/deck/issues/:id/state',
    requests: ["c.req.param('id')", 'readBody(c, deckStateBody)'],
    statuses: ['200'],
  },
  {
    method: 'GET',
    path: '/api/deck/preference',
    requests: ['parse(deckPreferenceQuery, c.req.query())', 'c.req.query()'],
    statuses: ['200'],
  },
  {
    method: 'GET',
    path: '/api/deck/projects',
    requests: ['parse(deckProjectsQuery, c.req.query())', 'c.req.query()'],
    statuses: ['200'],
  },
  { method: 'GET', path: '/api/deck/project-list', requests: [], statuses: ['200'] },
  { method: 'GET', path: '/api/deck/layout', requests: [], statuses: ['200'] },
  { method: 'PUT', path: '/api/deck/layout', requests: ['readBody(c, saveDeckLayoutBody)'], statuses: ['200'] },
  { method: 'GET', path: '/api/deck/start-settings', requests: [], statuses: ['200'] },
  { method: 'PUT', path: '/api/deck/start-settings', requests: ['readBody(c, startSettingsBody)'], statuses: ['200'] },
  {
    method: 'POST',
    path: '/api/deck/start',
    requests: ['readBody(c, deckStartBody)'],
    statuses: ['201'],
  },
  {
    method: 'GET',
    path: '/api/deck/stats',
    requests: ['parse(deckScopeQuery, c.req.query())', 'c.req.query()'],
    statuses: ['200'],
  },
  { method: 'GET', path: '/api/coordinators', requests: [], statuses: ['200'] },
  { method: 'POST', path: '/api/coordinators', requests: ['readBody(c, createCoordinatorBody)'], statuses: ['201'] },
  {
    method: 'GET',
    path: '/api/coordinators/:id',
    requests: ['parse(coordinatorOverviewQuery, c.req.query())', 'c.req.query()', "c.req.param('id')"],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/coordinators/:id/tool-confirmations/:key',
    requests: ['readBody(c, coordinatorToolDecisionBody)', "c.req.param('id')", "c.req.param('key')"],
    statuses: ['200'],
  },
  {
    method: 'GET',
    path: '/api/coordinators/:id/work-report',
    requests: ["c.req.param('id')"],
    statuses: ['200'],
  },
  {
    method: 'GET',
    path: '/api/coordinators/:id/work-report/export',
    requests: ["c.req.queries('internal')", "c.req.param('id')", "c.req.query('html')"],
    statuses: ['200'],
  },
  {
    method: 'GET',
    path: '/api/coordinators/:id/work-report/commits',
    requests: ["c.req.param('id')"],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/coordinators/:id/work-report/rewrite',
    requests: ["c.req.param('id')"],
    statuses: ['200'],
  },
  {
    method: 'PUT',
    path: '/api/coordinators/:id/work-report/confirmed',
    requests: ["c.req.param('id')", 'readBody(c, confirmReportLabelsBody)'],
    statuses: ['200'],
  },
  {
    method: 'DELETE',
    path: '/api/coordinators/:id/work-report/confirmed',
    requests: ["c.req.param('id')"],
    statuses: ['200'],
  },
  {
    method: 'PUT',
    path: '/api/coordinators/:id/work-report/labels',
    requests: ["c.req.param('id')", 'readBody(c, saveReportLabelsBody)'],
    statuses: ['200'],
  },
  {
    method: 'GET',
    path: '/api/coordinators/:id/tasks/:n',
    requests: ["parse(coordinatorOrdinalParam, c.req.param('n'))", "c.req.param('n')", "c.req.param('id')"],
    statuses: ['200'],
  },
  {
    method: 'GET',
    path: '/api/coordinators/:id/question-groups/:group',
    requests: [
      "parse(coordinatorQuestionGroupParam, c.req.param('group'))",
      "c.req.param('group')",
      "c.req.param('id')",
    ],
    statuses: ['200'],
  },
  {
    method: 'GET',
    path: '/api/coordinators/:id/cards',
    requests: ['parse(coordinatorCardsQuery, c.req.query())', 'c.req.query()', "c.req.param('id')"],
    statuses: ['200'],
  },
  {
    method: 'PATCH',
    path: '/api/coordinators/:id',
    requests: ['readBody(c, coordinatorSettingsBody)', "c.req.param('id')"],
    statuses: ['200'],
  },
  {
    method: 'PUT',
    path: '/api/coordinators/:id/guidelines',
    requests: ['readBody(c, coordinatorGuidelinesBody)', "c.req.param('id')"],
    statuses: ['200'],
  },
  {
    method: 'PUT',
    path: '/api/coordinators/:id/presence',
    requests: ['readBody(c, coordinatorPresenceBody)', "c.req.param('id')"],
    statuses: ['200'],
  },
  {
    method: 'PUT',
    path: '/api/coordinators/:id/read',
    requests: ['readBody(c, coordinatorReadBody)', "c.req.param('id')"],
    statuses: ['200'],
  },
  {
    method: 'PUT',
    path: '/api/coordinators/:id/deputy-seen',
    requests: ['readBody(c, coordinatorReadBody)', "c.req.param('id')"],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/coordinators/:id/preference/reload',
    requests: ['readBody(c, coordinatorLifecycleBody)', "c.req.param('id')"],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/coordinators/:id/end',
    requests: ['readBody(c, coordinatorLifecycleBody)', "c.req.param('id')"],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/coordinators/:id/reopen',
    requests: ['readBody(c, coordinatorLifecycleBody)', "c.req.param('id')"],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/coordinators/:id/question-groups/:group/cancel',
    requests: [
      "parse(coordinatorQuestionGroupParam, c.req.param('group'))",
      "c.req.param('group')",
      'readBody(c, coordinatorGroupCancelBody)',
      "c.req.param('id')",
    ],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/coordinators/:id/questions/:group/look',
    requests: [
      "parse(coordinatorQuestionGroupParam, c.req.param('group'))",
      "c.req.param('group')",
      "c.req.param('id')",
    ],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/coordinators/:id/questions/:n/shown',
    requests: ["parse(coordinatorQuestionGroupParam, c.req.param('n'))", "c.req.param('n')", "c.req.param('id')"],
    statuses: ['200'],
  },
  {
    method: 'PATCH',
    path: '/api/coordinators/:id/questions/:n/feedback',
    requests: [
      "parse(coordinatorQuestionGroupParam, c.req.param('n'))",
      "c.req.param('n')",
      'readBody(c, coordinatorQuestionFeedbackBody)',
      "c.req.param('id')",
    ],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/coordinators/:id/question-groups/:group/answer',
    requests: [
      "parse(coordinatorQuestionGroupParam, c.req.param('group'))",
      "c.req.param('group')",
      'readBody(c, coordinatorGroupAnswerBody)',
      "c.req.param('id')",
    ],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/coordinators/:id/messages',
    requests: ['readBody(c, coordinatorMessageBody)', "c.req.param('id')"],
    statuses: ['201'],
  },
  {
    method: 'POST',
    path: '/api/coordinators/:id/messages/:seq/cancel',
    requests: [
      "parse(coordinatorOrdinalParam, c.req.param('seq'))",
      "c.req.param('seq')",
      'readBody(c, coordinatorLifecycleBody)',
      "c.req.param('id')",
    ],
    statuses: ['200'],
  },
  {
    method: 'GET',
    path: '/api/coordinators/:id/context',
    requests: ["c.req.param('id')"],
    statuses: ['200'],
  },
  {
    method: 'GET',
    path: '/api/coordinators/:id/context/sessions/:sid',
    requests: ['parse(contextQuery, c.req.query())', 'c.req.query()', "c.req.param('id')", "c.req.param('sid')"],
    statuses: ['200'],
  },
  {
    method: 'GET',
    path: '/api/coordinators/:id/context/sessions/:sid/makeup',
    requests: ["c.req.param('id')", "c.req.param('sid')"],
    statuses: ['200'],
  },
  {
    method: 'GET',
    path: '/api/coordinators/:id/context/sessions/:sid/records/:key',
    requests: [
      'parse(recordQuery, c.req.query())',
      'c.req.query()',
      "c.req.param('id')",
      "c.req.param('sid')",
      "c.req.param('key')",
    ],
    statuses: ['200'],
  },
  {
    method: 'GET',
    path: '/api/coordinators/:id/context/calls/:seq',
    requests: ["parse(coordinatorOrdinalParam, c.req.param('seq'))", "c.req.param('seq')", "c.req.param('id')"],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/coordinators/:id/context/search',
    requests: ['readBody(c, contextSearch)', "c.req.param('id')"],
    statuses: ['200'],
  },
  {
    method: 'GET',
    path: '/api/coordinators/:id/thread',
    requests: ['parse(coordinatorThreadQuery, c.req.query())', 'c.req.query()', "c.req.param('id')"],
    statuses: ['200'],
  },
  {
    method: 'GET',
    path: '/api/coordinators/:id/thread/:seq',
    requests: ["parse(coordinatorOrdinalParam, c.req.param('seq'))", "c.req.param('seq')", "c.req.param('id')"],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/coordinators/:id/search',
    requests: ['readBody(c, coordinatorSearchBody)', "c.req.param('id')"],
    statuses: ['200'],
  },
  {
    method: 'GET',
    path: '/api/coordinators/:id/blocks/:n',
    requests: ["parse(coordinatorOrdinalParam, c.req.param('n'))", "c.req.param('n')", "c.req.param('id')"],
    statuses: ['200'],
  },
  {
    method: 'GET',
    path: '/api/coordinators/:id/workers/:name/items',
    requests: [
      'parse(coordinatorWorkerItemsQuery, c.req.query())',
      'c.req.query()',
      "c.req.param('id')",
      "c.req.param('name')",
    ],
    statuses: ['200'],
  },
  {
    method: 'GET',
    path: '/api/coordinators/:id/artifacts/:key/annotations',
    requests: ["c.req.param('id')", "c.req.param('key')"],
    statuses: ['200'],
  },
  {
    method: 'GET',
    path: '/api/coordinators/:id/artifacts/:key/page',
    requests: ["c.req.param('id')", "c.req.param('key')"],
    statuses: ['200'],
  },
  {
    method: 'PUT',
    path: '/api/coordinators/:id/artifacts/:n/versions/:version/opened',
    requests: [
      "parse(coordinatorOrdinalParam, c.req.param('n'))",
      "c.req.param('n')",
      "parse(coordinatorOrdinalParam, c.req.param('version'))",
      "c.req.param('version')",
      "c.req.param('id')",
    ],
    statuses: ['200'],
  },
  {
    method: 'GET',
    path: '/api/coordinators/:id/artifacts/:key/tree/:path{.+}',
    requests: [
      "c.req.param('id')",
      "c.req.param('key')",
      "c.req.param('path')",
      'parse(fileQuery, c.req.query())',
      'c.req.query()',
    ],
    statuses: [],
  },
  {
    method: 'GET',
    path: '/api/coordinators/:id/files/:fileId',
    requests: ["c.req.param('id')", "c.req.param('fileId')", 'parse(fileQuery, c.req.query())', 'c.req.query()'],
    statuses: [],
  },
  {
    method: 'GET',
    path: '/api/coordinators/:id/reply-files/:n',
    requests: [
      "c.req.param('id')",
      "parse(coordinatorOrdinalParam, c.req.param('n'))",
      "c.req.param('n')",
      'parse(fileQuery, c.req.query())',
      'c.req.query()',
    ],
    statuses: [],
  },
  {
    method: 'GET',
    path: '/api/coordinators/:id/reply-files/:n/state',
    requests: ["c.req.param('id')", "parse(coordinatorOrdinalParam, c.req.param('n'))", "c.req.param('n')"],
    statuses: ['200'],
  },
  { method: 'POST', path: '/api/coordinators/:id/router/retry', requests: ["c.req.param('id')"], statuses: ['200'] },
  {
    method: 'POST',
    path: '/api/coordinators/:id/router/interrupt',
    requests: ['readBody(c, coordinatorRouterInterruptBody)', "c.req.param('id')"],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/coordinators/:id/router/switch-model',
    requests: ['readBody(c, coordinatorRouterModelBody)', "c.req.param('id')"],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/coordinators/:id/router/switch-session',
    requests: ["c.req.param('id')"],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/coordinators/:id/router/switch-threshold',
    requests: ['readBody(c, coordinatorRouterThresholdBody)', "c.req.param('id')"],
    statuses: ['200'],
  },
  {
    method: 'PATCH',
    path: '/api/coordinators/:id/workers/:name',
    requests: ['readBody(c, coordinatorWorkerDisplayBody)', "c.req.param('id')", "c.req.param('name')"],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/coordinators/:id/workers/:name/interrupt',
    requests: ["c.req.param('id')", "c.req.param('name')"],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/coordinators/:id/workers/:name/archive',
    requests: ["c.req.param('id')", "c.req.param('name')"],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/coordinators/:id/workers/:name/take-over',
    requests: ["c.req.param('id')", "c.req.param('name')"],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/coordinators/:id/workers/:name/hand-back',
    requests: ['readBody(c, coordinatorHandBackBody)', "c.req.param('id')", "c.req.param('name')"],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/coordinators/:id/workers/:name/switch-session',
    requests: ["c.req.param('id')", "c.req.param('name')"],
    statuses: ['200'],
  },
  { method: 'POST', path: '/api/cli/authorizations', requests: ['readBody(c, cliRequestBody)'], statuses: ['201'] },
  { method: 'POST', path: '/api/cli/authorizations/token', requests: ['readBody(c, cliPollBody)'], statuses: ['200'] },
  { method: 'GET', path: '/api/cli/authorizations/:code', requests: ["c.req.param('code')"], statuses: ['200'] },
  {
    method: 'POST',
    path: '/api/cli/authorizations/:code/approve',
    requests: ['readBody(c, cliApproveBody)', "c.req.param('code')"],
    statuses: ['200'],
  },
  { method: 'POST', path: '/api/cli/authorizations/:code/deny', requests: ["c.req.param('code')"], statuses: ['200'] },
  { method: 'GET', path: '/api/cli/clients', requests: [], statuses: ['200'] },
  {
    method: 'PATCH',
    path: '/api/cli/clients/:id',
    requests: ['readBody(c, cliUpdateBody)', "c.req.param('id')"],
    statuses: ['200'],
  },
  { method: 'DELETE', path: '/api/cli/clients/:id', requests: ["c.req.param('id')"], statuses: ['204'] },
  { method: 'GET', path: '/api/cli/whoami', requests: [], statuses: ['200'] },
  { method: 'POST', path: '/api/cli/logout', requests: [], statuses: ['204'] },
  { method: 'GET', path: '/api/agent-presets', requests: [], statuses: ['200'] },
  {
    method: 'POST',
    path: '/api/agent-presets',
    requests: ['readBody(c, saveAgentPresetBody)'],
    statuses: ['200'],
  },
  { method: 'POST', path: '/api/agent-presets/:id/use', requests: ["c.req.param('id')"], statuses: ['200'] },
  { method: 'DELETE', path: '/api/agent-presets/:id', requests: ["c.req.param('id')"], statuses: ['200'] },
  { method: 'POST', path: '/api/agent-presets/:id/restore', requests: ["c.req.param('id')"], statuses: ['200'] },
  {
    method: 'POST',
    path: '/api/attachments',
    requests: ["c.req.query('name')", "c.req.query('width')", "c.req.query('height')"],
    statuses: ['201'],
  },
  { method: 'POST', path: '/api/auth/login', requests: ['readBody(c, loginBody)'], statuses: ['200'] },
  { method: 'POST', path: '/api/auth/logout', requests: [], statuses: ['204'] },
  { method: 'GET', path: '/api/auth/me', requests: [], statuses: ['200'] },
  { method: 'GET', path: '/api/auth/methods', requests: [], statuses: ['200'] },
  { method: 'POST', path: '/api/auth/passkey/link', requests: ['readBody(c, passkeyLinkBody)'], statuses: ['200'] },
  { method: 'POST', path: '/api/auth/passkey/login', requests: ['readBody(c, webAuthnBody)'], statuses: ['200'] },
  { method: 'POST', path: '/api/auth/passkey/login/options', requests: [], statuses: ['200'] },
  {
    method: 'POST',
    path: '/api/auth/passkey/register',
    requests: ['readBody(c, passkeyRegisterBody)'],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/auth/passkey/register/options',
    requests: ['readBody(c, passkeyLinkBody)'],
    statuses: ['200'],
  },
  { method: 'POST', path: '/api/auth/passkey/verify', requests: ['readBody(c, webAuthnBody)'], statuses: ['200'] },
  { method: 'POST', path: '/api/auth/passkey/verify/options', requests: [], statuses: ['200'] },
  { method: 'GET', path: '/api/autopilot', requests: [], statuses: ['200'] },
  { method: 'GET', path: '/api/autopilot/accuracy', requests: [], statuses: ['200'] },
  { method: 'PUT', path: '/api/autopilot/always', requests: ['readBody(c, deputyAlwaysBody)'], statuses: ['200'] },
  {
    method: 'POST',
    path: '/api/autopilot/preferences/passages',
    requests: ['readBody(c, deputyPassageBody)'],
    statuses: ['200'],
  },
  {
    method: 'DELETE',
    path: '/api/autopilot/preferences/passages/:version',
    requests: ["parse(coordinatorQuestionGroupParam, c.req.param('version'))", "c.req.param('version')"],
    statuses: ['204'],
  },
  { method: 'PUT', path: '/api/autopilot/day', requests: ['readBody(c, autopilotDayBody)'], statuses: ['200'] },
  {
    method: 'PUT',
    path: '/api/autopilot/preferences',
    requests: ['readBody(c, deputyPreferencesBody)'],
    statuses: ['200'],
  },
  { method: 'GET', path: '/api/autopilot/prompt', requests: [], statuses: ['200'] },
  { method: 'PUT', path: '/api/autopilot/prompt', requests: ['readBody(c, deputyPromptBody)'], statuses: ['200'] },
  { method: 'GET', path: '/api/claude-api-credentials', requests: [], statuses: ['200'] },
  {
    method: 'PUT',
    path: '/api/claude-api-credentials',
    requests: ['readBody(c, saveClaudeApiCredentialsBody)'],
    statuses: ['200'],
  },
  { method: 'DELETE', path: '/api/claude-api-credentials', requests: [], statuses: ['204'] },
  {
    method: 'POST',
    path: '/api/claude-api-credentials/test',
    requests: ['readBody(c, testClaudeApiCredentialsBody)'],
    statuses: ['200'],
  },
  { method: 'GET', path: '/api/claude-runtime-settings', requests: [], statuses: ['200'] },
  {
    method: 'PUT',
    path: '/api/claude-runtime-settings',
    requests: ['readBody(c, saveClaudeRuntimeSettingsBody)'],
    statuses: ['200'],
  },
  { method: 'GET', path: '/api/appearance', requests: [], statuses: ['200'] },
  { method: 'PUT', path: '/api/appearance', requests: ['readBody(c, saveAppearanceBody)'], statuses: ['200'] },
  { method: 'GET', path: '/api/herdr', requests: [], statuses: ['200'] },
  { method: 'DELETE', path: '/api/herdr/terminal/:viewerId', requests: ["c.req.param('viewerId')"], statuses: ['204'] },
  {
    method: 'POST',
    path: '/api/herdr/terminal/:viewerId/input',
    requests: ['readBody(c, herdrTerminalTextBody)', "c.req.param('viewerId')"],
    statuses: ['204'],
  },
  {
    method: 'POST',
    path: '/api/herdr/terminal/:viewerId/mouse',
    requests: ['readBody(c, herdrTerminalMouseBody)', "c.req.param('viewerId')"],
    statuses: ['204'],
  },
  {
    method: 'POST',
    path: '/api/herdr/terminal/:viewerId/scroll',
    requests: ['readBody(c, herdrTerminalScrollBody)', "c.req.param('viewerId')"],
    statuses: ['204'],
  },
  {
    method: 'POST',
    path: '/api/herdr/terminal/:viewerId/size',
    requests: ['readBody(c, herdrTerminalSizeBody)', "c.req.param('viewerId')"],
    statuses: ['204'],
  },
  {
    method: 'POST',
    path: '/api/herdr/terminal/:viewerId/takeover',
    requests: ['readBody(c, herdrTerminalTakeoverBody)', "c.req.param('viewerId')"],
    statuses: ['204'],
  },
  {
    method: 'GET',
    path: '/api/herdr/terminal/stream',
    requests: ['parse(herdrTerminalStreamQuery, c.req.query())', 'c.req.query()'],
    statuses: [],
  },
  { method: 'GET', path: '/api/storage', requests: [], statuses: ['200'] },
  { method: 'POST', path: '/api/storage/:deviceId/measure', requests: ["c.req.param('deviceId')"], statuses: ['202'] },
  { method: 'GET', path: '/api/update', requests: [], statuses: ['200'] },
  { method: 'POST', path: '/api/update/check', requests: [], statuses: ['200'] },
  { method: 'POST', path: '/api/update/download', requests: ['readBody(c, updateVersionBody)'], statuses: ['202'] },
  { method: 'POST', path: '/api/update/restart', requests: ['readBody(c, updateVersionBody)'], statuses: ['202'] },
  { method: 'POST', path: '/api/update/cancel', requests: [], statuses: ['200'] },
  { method: 'GET', path: '/api/devices', requests: [], statuses: ['200'] },
  { method: 'DELETE', path: '/api/devices/:id', requests: ["c.req.param('id')"], statuses: ['204'] },
  { method: 'GET', path: '/api/devices/:id', requests: ["c.req.param('id')"], statuses: ['200'] },
  {
    method: 'GET',
    path: '/api/devices/:id/folders/places',
    requests: ["c.req.param('id')"],
    statuses: ['200'],
  },
  {
    method: 'GET',
    path: '/api/devices/:id/folders',
    requests: ['parse(foldersQuery, c.req.query())', 'c.req.query()', "c.req.param('id')"],
    statuses: ['200'],
  },
  {
    method: 'GET',
    path: '/api/devices/:id/folders/check',
    requests: ['parse(foldersQuery, c.req.query())', 'c.req.query()', "c.req.param('id')"],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/devices/:id/folders',
    requests: ["c.req.param('id')", 'readBody(c, createFolderBody)'],
    statuses: ['201'],
  },
  {
    method: 'POST',
    path: '/api/devices/:id/folders/dialog',
    requests: ['readBody(c, openFolderDialogBody)', "c.req.param('id')"],
    statuses: ['202'],
  },
  {
    method: 'GET',
    path: '/api/devices/:id/folders/dialog/:dialogId',
    requests: ["c.req.param('id')", "c.req.param('dialogId')"],
    statuses: ['200'],
  },
  {
    method: 'DELETE',
    path: '/api/devices/:id/folders/dialog/:dialogId',
    requests: ["c.req.param('id')", "c.req.param('dialogId')"],
    statuses: ['204'],
  },
  {
    method: 'PATCH',
    path: '/api/devices/:id',
    requests: ['readBody(c, patchDeviceBody)', "c.req.param('id')"],
    statuses: ['200'],
  },
  {
    method: 'GET',
    path: '/api/devices/:id/coordinator-preference',
    requests: ["c.req.param('id')"],
    statuses: ['200'],
  },
  {
    method: 'GET',
    path: '/api/devices/:id/agents',
    requests: [
      "c.req.param('id')",
      "c.req.query('refresh')",
      "c.req.query('projectId')",
      "agentQuery.parse(c.req.query('agent'))",
      "c.req.query('agent')",
    ],
    statuses: ['200'],
  },
  {
    method: 'GET',
    path: '/api/devices/:id/agents/versions',
    requests: ["c.req.param('id')"],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/devices/:id/agents/:agent/update',
    requests: ["parse(agentParam, c.req.param('agent'))", "c.req.param('agent')", "c.req.param('id')"],
    statuses: ['202'],
  },
  {
    method: 'POST',
    path: '/api/devices/:id/check',
    requests: ["c.req.param('id')", "c.req.param('id')"],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/devices/:id/permissions/check',
    requests: ["c.req.param('id')", "c.req.param('id')"],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/devices/:id/permissions/:permission/request',
    requests: [
      "c.req.param('id')",
      "parse(devicePermissionParam, c.req.param('permission'))",
      "c.req.param('permission')",
      'readBody(c, requestDevicePermissionBody)',
    ],
    statuses: ['200'],
  },
  { method: 'GET', path: '/api/devices/:id/monitor', requests: ["c.req.param('id')"], statuses: ['200'] },
  {
    method: 'GET',
    path: '/api/devices/:id/monitor/history',
    requests: ['parse(monitorHistoryQuery, c.req.query())', 'c.req.query()', "c.req.param('id')"],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/devices/:id/processes/:pid/end',
    requests: [
      "parse(processEndParams, { pid: c.req.param('pid') })",
      "c.req.param('pid')",
      'readBody(c, processEndBody)',
      "c.req.param('id')",
    ],
    statuses: ['204'],
  },
  {
    method: 'DELETE',
    path: '/api/devices/:subId/access/:masterId',
    requests: ["c.req.param('subId')", "c.req.param('masterId')"],
    statuses: ['204'],
  },
  {
    method: 'PUT',
    path: '/api/devices/:subId/access/:masterId',
    requests: ["c.req.param('subId')", "c.req.param('masterId')"],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/devices/pairings',
    requests: ['readBody(c, z.object({ name: z.string().min(1).max(200).optional() }))'],
    statuses: ['201'],
  },
  { method: 'GET', path: '/api/devices/pairings/:id', requests: ["c.req.param('id')"], statuses: ['200'] },
  { method: 'GET', path: '/api/setup-guide', requests: [], statuses: ['200'] },
  { method: 'POST', path: '/api/setup-guide', requests: ['readBody(c, setupGuideBody)'], statuses: ['200'] },
  { method: 'GET', path: '/api/follow-up-agent-settings', requests: [], statuses: ['200'] },
  {
    method: 'PUT',
    path: '/api/follow-up-agent-settings',
    requests: ['readBody(c, saveFollowUpAgentSettingsBody)'],
    statuses: ['200'],
  },
  { method: 'GET', path: '/api/issues/:issueId', requests: ["c.req.param('issueId')"], statuses: ['200'] },
  {
    method: 'PATCH',
    path: '/api/issues/:issueId',
    requests: ["c.req.param('issueId')", 'readBody(c, updateIssueBody)'],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/issues/:issueId/accept',
    requests: ["c.req.param('issueId')", 'readBody(c, endIssueBody)'],
    statuses: ['200'],
  },
  { method: 'GET', path: '/api/issues/:issueId/activities', requests: ["c.req.param('issueId')"], statuses: ['200'] },
  {
    method: 'POST',
    path: '/api/issues/:issueId/comments',
    requests: ["c.req.param('issueId')", 'readBody(c, issueCommentBody)'],
    statuses: ['201'],
  },
  {
    method: 'POST',
    path: '/api/issues/:issueId/cancel',
    requests: ["c.req.param('issueId')", 'readBody(c, cancelIssueBody)'],
    statuses: ['200'],
  },
  {
    method: 'GET',
    path: '/api/issues/:issueId/files/:fileId',
    requests: ['parse(fileQuery, c.req.query())', 'c.req.query()'],
    statuses: [],
  },
  { method: 'GET', path: '/api/issues/:issueId/files/:fileId/state', requests: [], statuses: ['200'] },
  { method: 'GET', path: '/api/issues/:issueId/items', requests: ["c.req.param('issueId')"], statuses: ['200'] },
  {
    method: 'DELETE',
    path: '/api/issues/:issueId/items/:itemId',
    requests: ["c.req.param('issueId')", "c.req.param('itemId')"],
    statuses: ['200'],
  },
  { method: 'DELETE', path: '/api/issues/:issueId/items/:itemId/versions/:version', requests: [], statuses: ['200'] },
  { method: 'GET', path: '/api/issues/:issueId/items/:itemId/versions/:version', requests: [], statuses: ['200'] },
  {
    method: 'POST',
    path: '/api/issues/:issueId/items/:itemId/versions/:version/execute',
    requests: ['executeBody.safeParse(body ? JSON.parse(body) : {})', 'JSON.parse(body)'],
    statuses: ['200'],
  },

  {
    method: 'PUT',
    path: '/api/issues/:issueId/items/:itemId/versions/:version/review',
    requests: ['readBody(c, reviewBody)'],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/issues/:issueId/items/:itemId/versions/:version/revise',
    requests: ['readBody(c, reviewBody)'],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/issues/:issueId/merge',
    requests: ["c.req.param('issueId')", 'readBody(c, mergeBody)'],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/issues/:issueId/main-branch/release',
    requests: ["c.req.param('issueId')"],
    statuses: ['200'],
  },
  { method: 'DELETE', path: '/api/issues/:issueId/queue', requests: ["c.req.param('issueId')"], statuses: ['200'] },
  { method: 'POST', path: '/api/issues/:issueId/queue/now', requests: ["c.req.param('issueId')"], statuses: ['200'] },
  {
    method: 'GET',
    path: '/api/issues/:issueId/merge/preview',
    requests: ["c.req.param('issueId')"],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/issues/:issueId/rebase',
    requests: ["c.req.param('issueId')", 'readBody(c, rebaseBody)'],
    statuses: ['200'],
  },
  {
    method: 'GET',
    path: '/api/issues/:issueId/rebase/preview',
    requests: ["c.req.param('issueId')"],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/issues/:issueId/move',
    requests: ['readBody(c, moveIssueBody)', "c.req.param('issueId')"],
    statuses: ['200'],
  },
  {
    method: 'GET',
    path: '/api/issues/:issueId/preview',
    requests: ["c.req.param('issueId')", "c.req.param('issueId')"],
    statuses: ['200'],
  },
  { method: 'POST', path: '/api/issues/:issueId/reopen', requests: ["c.req.param('issueId')"], statuses: ['200'] },
  {
    method: 'POST',
    path: '/api/issues/:issueId/session-templates/:id/render',
    requests: ['readBody(c, renderTemplateBody)', "c.req.param('id')", "c.req.param('issueId')"],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/issues/:issueId/sessions',
    requests: ['readBody(c, createSessionBody)', "c.req.param('issueId')"],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/issues/:issueId/shelve',
    requests: ["c.req.param('issueId')", 'readBody(c, shelveIssueBody)'],
    statuses: ['200'],
  },
  { method: 'GET', path: '/api/issues/:issueId/submissions', requests: ["c.req.param('issueId')"], statuses: ['200'] },
  {
    method: 'DELETE',
    path: '/api/issues/:issueId/submissions/:submissionId',
    requests: ["c.req.param('issueId')", "c.req.param('submissionId')"],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/issues/:issueId/start',
    requests: ["c.req.param('issueId')", 'readBody(c, startIssueBody)'],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/issues/:issueId/worktree',
    requests: ["c.req.param('issueId')", 'readBody(c, switchToWorktreeBody)'],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/issues/:issueId/worktree/fast-forward',
    requests: ["c.req.param('issueId')"],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/issues/:issueId/worktree/rebuild',
    requests: ["c.req.param('issueId')"],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/issues/:issueId/worktree/recycle',
    requests: ['readBody(c, recycleWorktreeBody)', "c.req.param('issueId')"],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/issues/:issueId/worktree/refresh',
    requests: ["c.req.param('issueId')"],
    statuses: ['200'],
  },
  { method: 'GET', path: '/api/issue-choices', requests: [], statuses: ['200'] },
  { method: 'POST', path: '/api/issues/preview', requests: ['readBody(c, previewBody)'], statuses: ['200'] },
  { method: 'GET', path: '/api/notification-settings', requests: [], statuses: ['200'] },
  {
    method: 'PUT',
    path: '/api/notification-settings',
    requests: ['readBody(c, saveNotificationSettingsBody)'],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/notification-sounds',
    requests: ["parse(notificationSoundName, c.req.query('name'))", "c.req.query('name')"],
    statuses: ['201'],
  },
  { method: 'DELETE', path: '/api/notification-sounds/:id', requests: ["c.req.param('id')"], statuses: ['200'] },
  { method: 'GET', path: '/api/notification-sounds/:id', requests: ["c.req.param('id')"], statuses: ['200'] },
  {
    method: 'PATCH',
    path: '/api/notification-sounds/:id',
    requests: ['readBody(c, renameNotificationSoundBody)', "c.req.param('id')"],
    statuses: ['200'],
  },
  { method: 'POST', path: '/api/passkey-links', requests: [], statuses: ['200'] },
  { method: 'GET', path: '/api/passkeys', requests: [], statuses: ['200'] },
  { method: 'DELETE', path: '/api/passkeys/:id', requests: ["c.req.param('id')"], statuses: ['204'] },
  {
    method: 'PATCH',
    path: '/api/passkeys/:id',
    requests: ["c.req.param('id')", 'readBody(c, passkeyRenameBody)'],
    statuses: ['200'],
  },
  { method: 'GET', path: '/api/projects', requests: [], statuses: ['200'] },
  { method: 'POST', path: '/api/projects', requests: ['readBody(c, projectBody)'], statuses: ['200', '201'] },
  {
    method: 'PATCH',
    path: '/api/projects/:projectId',
    requests: ['readBody(c, updateProjectBody)', "c.req.param('projectId')"],
    statuses: ['200'],
  },
  {
    method: 'DELETE',
    path: '/api/projects/:projectId',
    requests: ['readBody(c, deleteProjectBody)', "c.req.param('projectId')"],
    statuses: ['200'],
  },
  {
    method: 'GET',
    path: '/api/projects/:projectId/details',
    requests: ["c.req.param('projectId')"],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/projects/:projectId/restore',
    requests: ["c.req.param('projectId')"],
    statuses: ['200'],
  },
  {
    method: 'GET',
    path: '/api/projects/:projectId',
    requests: ["c.req.param('projectId')", "c.req.query('refreshGit')"],
    statuses: ['200'],
  },
  {
    method: 'GET',
    path: '/api/projects/:projectId/categories',
    requests: ["c.req.param('projectId')"],
    statuses: ['200'],
  },
  { method: 'GET', path: '/api/projects/:projectId/issues', requests: ["c.req.param('projectId')"], statuses: ['200'] },
  {
    method: 'GET',
    path: '/api/projects/:projectId/issues/refs',
    requests: ["c.req.param('projectId')"],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/projects/:projectId/issues',
    requests: ['readBody(c, createIssueBody)', "c.req.param('projectId')"],
    statuses: ['201'],
  },
  { method: 'GET', path: '/api/prompts', requests: [], statuses: ['200'] },
  { method: 'DELETE', path: '/api/prompts/:key', requests: ["c.req.param('key')"], statuses: ['200'] },
  {
    method: 'PUT',
    path: '/api/prompts/:key',
    requests: ['readBody(c, savePromptBody)', "c.req.param('key')"],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/prompts/:key/preview',
    requests: ['readBody(c, promptPreviewBody)', "c.req.param('key')"],
    statuses: ['200'],
  },
  { method: 'GET', path: '/api/push', requests: [], statuses: ['200'] },
  { method: 'POST', path: '/api/push/notices', requests: ['readBody(c, pushNoticesBody)'], statuses: ['200'] },
  {
    method: 'POST',
    path: '/api/push/notices/opened',
    requests: ['readBody(c, pushNoticeOpenedBody)'],
    statuses: ['204'],
  },
  { method: 'POST', path: '/api/push/subscriptions', requests: ['readBody(c, pushSubscribeBody)'], statuses: ['200'] },
  { method: 'DELETE', path: '/api/push/subscriptions/:id', requests: ["c.req.param('id')"], statuses: ['204'] },
  {
    method: 'PATCH',
    path: '/api/push/subscriptions/:id',
    requests: ["c.req.param('id')", 'readBody(c, pushRenameBody)'],
    statuses: ['200'],
  },
  { method: 'POST', path: '/api/push/subscriptions/:id/test', requests: ["c.req.param('id')"], statuses: ['200'] },
  {
    method: 'POST',
    path: '/api/relay/join',
    requests: ['relayJoinBody.safeParse(JSON.parse(text))', 'JSON.parse(text)'],
    statuses: ['200'],
  },
  // HostRelayStatus.direct is advertised only while its independent listener is ready.
  { method: 'GET', path: '/api/relay/status', requests: [], statuses: ['200'] },
  { method: 'GET', path: '/api/session-templates', requests: [], statuses: ['200'] },
  {
    method: 'POST',
    path: '/api/session-templates',
    requests: ['readBody(c, saveSessionTemplateBody)'],
    statuses: ['201'],
  },
  { method: 'DELETE', path: '/api/session-templates/:id', requests: ["c.req.param('id')"], statuses: ['204'] },
  {
    method: 'PUT',
    path: '/api/session-templates/:id',
    requests: ['readBody(c, saveSessionTemplateBody)', "c.req.param('id')"],
    statuses: ['200'],
  },
  { method: 'GET', path: '/api/sessions/:sessionId', requests: ["c.req.param('sessionId')"], statuses: ['200'] },
  { method: 'DELETE', path: '/api/sessions/:sessionId', requests: ["c.req.param('sessionId')"], statuses: ['200'] },
  { method: 'DELETE', path: '/api/issues/:issueId/sessions', requests: ["c.req.param('issueId')"], statuses: ['200'] },
  {
    method: 'PATCH',
    path: '/api/sessions/:sessionId',
    requests: ['readBody(c, updateSessionBody)', "c.req.param('sessionId')"],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/sessions/:sessionId/auto-continue/cancel',
    requests: ['readBody(c, continueBody)', "c.req.param('sessionId')"],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/sessions/:sessionId/continue',
    requests: ['readBody(c, continueBody)', "c.req.param('sessionId')"],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/sessions/:sessionId/interrupt',
    requests: ["c.req.param('sessionId')"],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/sessions/:sessionId/compact',
    requests: ['readBody(c, compactBody)', "c.req.param('sessionId')"],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/sessions/:sessionId/release',
    requests: ["c.req.param('sessionId')"],
    statuses: ['204'],
  },
  {
    method: 'GET',
    path: '/api/sessions/:sessionId/items',
    requests: ['parse(itemsQuery, c.req.query())', 'c.req.query()', "c.req.param('sessionId')"],
    statuses: ['200'],
  },
  {
    method: 'GET',
    path: '/api/sessions/:sessionId/items/:itemId',
    requests: ["parse(itemIdParam, c.req.param('itemId'))", "c.req.param('itemId')", "c.req.param('sessionId')"],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/sessions/:sessionId/messages',
    requests: ['readBody(c, messageBody)', "c.req.param('sessionId')"],
    statuses: ['201'],
  },
  {
    method: 'GET',
    path: '/api/sessions/:sessionId/requests/:requestId',
    requests: ["c.req.param('sessionId')", "c.req.param('requestId')"],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/sessions/:sessionId/requests/:requestId/answer',
    requests: ['readBody(c, answerBody)', "c.req.param('sessionId')", "c.req.param('requestId')"],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/sessions/:sessionId/requests/:requestId/cancel',
    requests: ["c.req.param('sessionId')", "c.req.param('requestId')"],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/sessions/:sessionId/requests/:requestId/decide',
    requests: ['readBody(c, decideBody)', "c.req.param('sessionId')", "c.req.param('requestId')"],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/sessions/:sessionId/resume',
    requests: ['readBody(c, resumeBody)', "c.req.param('sessionId')"],
    statuses: ['200'],
  },
  {
    method: 'POST',
    path: '/api/sessions/:sessionId/report',
    requests: ["c.req.param('sessionId')"],
    statuses: ['200'],
  },
  {
    method: 'GET',
    path: '/api/sessions/:sessionId/reports',
    requests: ["c.req.param('sessionId')"],
    statuses: ['200'],
  },
  { method: 'GET', path: '/api/side-agent-settings', requests: [], statuses: ['200'] },
  {
    method: 'PUT',
    path: '/api/side-agent-settings',
    requests: ['readBody(c, saveSideAgentSettingsBody)'],
    statuses: ['200'],
  },
  {
    method: 'GET',
    path: '/api/stream',
    requests: ["parse(streamQuerySessionIds, c.req.queries('sessionId') ?? [])", "c.req.queries('sessionId')"],
    statuses: [],
  },
  {
    method: 'PUT',
    path: '/api/stream/:streamId/sessions',
    requests: ['readBody(c, streamSessionsBody)', "c.req.param('streamId')"],
    statuses: ['200'],
  },
  {
    method: 'PUT',
    path: '/api/stream/:streamId/alerts',
    requests: ['readBody(c, streamAlertsBody)', "c.req.param('streamId')"],
    statuses: ['204'],
  },
  {
    method: 'POST',
    path: '/api/stream/:streamId/alerts/claim',
    requests: ['readBody(c, streamAlertClaimBody)', "c.req.param('streamId')"],
    statuses: ['200'],
  },
  { method: 'GET', path: '/api/workbench', requests: [], statuses: ['200'] },
] as const;

/** API 20: To Merge contracts. State transitions and settings are implemented in subsequent tasks. */
export const API_TO_MERGE = {
  issue: ['toMergeAt', 'mergeAgent', 'mergeModel', 'mergeEffort'],
  status: 'pending_merge',
  category: 'to_merge',
  attention: ['merge_ready', 'merge_incomplete', 'merge_verification_failed', 'merge_needs_user'],
  agentDefaultKinds: ['review', 'verification', 'merge'],
  mergePreview: ['text', 'target', 'selection'],
  acceptedStage: ['to_merge', 'merged'],
} as const;

/** API 21: To Merge lifecycle and writable merge Agent defaults. */
export const API_TO_MERGE_LIFECYCLE = {
  firstAccept: ['done', 'pending_merge'],
  categoryMarker: 'toMergeAt',
  excludedPush: 'merge_ready',
  writable: ['mergeAgent', 'mergeModel', 'mergeEffort'],
  defaultKinds: ['review', 'verification', 'merge'],
  mergePreviewSelection: ['issue', 'account', 'execution'],
} as const;

/** API 22: merge settlement and confirmation counts in Web Push. */
export const API_MERGE_SETTLEMENT = {
  reportSettlement: ['merge_incomplete', 'merge_verification_failed', 'merge_needs_user', 'done'],
  mergeNeedsUserPushVerification: ['number', 'confirmCount'],
} as const;

/** API 70: turn report history and the turn of the current Reporter attempt. */
export const API_TURN_REPORTS = {
  list: 'latestAppliedPerTurnByAppliedAtThenId',
  order: 'turnItemIdAscending',
  turnItemId: 'nthTurnEndByItemId',
  sessionReportTurnItemId: 'latestAttemptTurnOrNullIfUnmapped',
} as const;

/** API 37: each session exposes its latest applied Reporter decision and persisted follow-up result. */
export const API_SESSION_REPORT = {
  fields: ['development', 'verification', 'verdict', 'confirmItems', 'outcome', 'followUpAt'],
  outcome: ['verdict', 'attention', 'followUp', 'merge'],
  defaults: { confirmItems: 'emptyArray', otherFields: 'null' },
  latest: 'appliedReportRetainedWhileReportingOrFailed',
} as const;

/**
 * API 38: an attention names the Reporter report that raised it (attention.reportId, null when none
 * did; also in the attention push), and the session's latest applied report gives its id and the
 * submissions it wrote, in the order it wrote them. A reply (agent_reply) no longer lists submissions.
 */
export const API_ATTENTION_REPORT = {
  attention: ['reportId'],
  sessionReport: {
    fields: ['id', 'submissions'],
    submission: ['id', 'kind', 'number'],
    defaults: { id: 'null', submissions: 'emptyArray' },
  },
  removed: { agent_reply: ['submissions'] },
} as const;

/**
 * API 39: Claude's background tasks still running after the main turn ended
 * (kb/plans/2026-11-12-background-task-timeout.md). A turn_end item says whether tasks were still
 * running (backgroundPending); a background_stopped item records the tasks the server stopped (an
 * orphan of an ended sub agent at once, the rest after the time limit, then with the minutes); the
 * message telling the agent is origin background_timeout. The stop after the time limit stands on
 * the session until the user's next input (API 66, API_BACKGROUND_STOP).
 */
export const API_BACKGROUND_TASKS = {
  items: { turn_end: ['backgroundPending?'], background_stopped: ['reason', 'minutes?', 'tasks'] },
  reasons: ['orphan', 'timeout'],
  task: ['taskId', 'description'],
  origin: 'background_timeout',
} as const;

/**
 * API 40: the server's own resume after a dispatcher restart, refused in its preflight (KI-85),
 * is no longer silent. The session stays interrupted and the issue raises resume_needed: its note
 * (and the session_interrupted activity's notResumed, so ResumeNeededNote is open) is the
 * startError's code, and the issue's errorText, while it is running, the startError's raw text;
 * the resume_needed push carries that errorText's first line, and from API 50 the session's device
 * name and agent (API_RESUME_PUSH_DEVICE).
 */
export const API_RESUME_REFUSED = {
  attention: { reason: 'resume_needed', note: 'startErrorCode', errorText: 'startErrorText' },
  activities: { session_interrupted: ['notResumed'] },
  push: { resume_needed: ['note', 'errorText'] },
} as const;

/**
 * API 41: a request item names the tool call the agent asked with (toolUseId, null when unknown), in
 * every read and push of it. A question or plan the user handled leaves that call without a result
 * when its process went (a plan executed, a detached request answered): the web shows the call by
 * the request and the plan's version (已回答, 已发送, 已执行) instead of 未完成 (KI-13.4, KI-14.5).
 */
export const API_REQUEST_TOOL_CALL = {
  items: { request: ['toolUseId'] },
  defaults: { toolUseId: 'null' },
} as const;

/**
 * API 42: a context_cleared item stands where Claude cleared its context (/clear, its
 * conversation_reset), from then on the session's agentSessionId is the new conversation's
 * (KI-93, kb/plans/2026-11-13-clear-follows-claude-session.md). No fields; not a turn's content.
 */
export const API_CONTEXT_CLEARED = {
  items: { context_cleared: [] },
} as const;

/**
 * API 43: the server allows every permission request on its own (KI-101,
 * kb/plans/2026-11-13-permission-auto-allow.md); its decision is { allow: true, auto: true }. The
 * decide body still refuses auto; the user decides only when the server's allow did not get there.
 */
export const API_PERMISSION_AUTO = {
  items: { request: ['decision.auto?'] },
} as const;

/**
 * API 44: while a worktree issue's directory is gone (worktree.state missing), a session that runs
 * in it takes no message, answer or plan annotations even with its process there: 409
 * worktree_missing, nothing written or sent (KI-118, kb/plans/2026-11-13-worktree-missing-fault.md).
 * The message says whether vibench will make it again (after a reopen) or the user has to.
 */
export const API_WORKTREE_FAULT = {
  errors: { worktree_missing: 409 },
  routes: [
    'POST /api/sessions/:sessionId/messages',
    'POST /api/sessions/:sessionId/requests/:requestId/answer',
    'POST /api/issues/:issueId/items/:itemId/versions/:version/revise',
  ],
} as const;

/**
 * API 45: device errors a user can act on (ri-tcc-back). A device whose Agent or repository waits behind
 * a macOS privacy prompt answers privacy_pending, one macOS refused privacy_denied (detail: one protected
 * location per line), as a startError, an agent directory entry's error or a command's error (409). A
 * start does not fall back on the agent's last answer for them. The entries of an offline device carry
 * error dispatcher_offline (stale as before). internal_error, from any dispatcher, has no detail: older
 * ones put their JS stack there; it stays in the server's log.
 */
export const API_DEVICE_ERRORS = {
  errors: { privacy_pending: 409, privacy_denied: 409 },
  directory: { offline: { stale: true, error: 'dispatcher_offline' } },
  withoutDetail: ['internal_error'],
  noLastAnswer: ['privacy_pending', 'privacy_denied'],
} as const;

/**
 * API 46: the server releases the process of a session idle past the time limit, or at the user's
 * request (kb/plans/2026-11-15-idle-reclaim-and-process-monitor/idle-reclaim.md). The session is paused
 * as after a dispatcher restart; its session_interrupted item and activity say who released it:
 * pausedBy idle with idleMinutes (the time limit then), or manual. Without pausedBy it was the dispatcher.
 */
export const API_IDLE_RELEASE = {
  item: { kind: 'session_interrupted', reason: 'paused', fields: ['pausedBy', 'idleMinutes'] },
  activity: { kind: 'session_interrupted', fields: ['paused', 'pausedBy', 'idleMinutes'] },
  pausedBy: ['idle', 'manual'],
} as const;

/**
 * API 47: the device page's processes, resources and charts, from the dispatcher's monitor.state
 * (protocol v18, kb/plans/2026-11-15-idle-reclaim-and-process-monitor/process-monitor.md). Polled, never
 * pushed. Device.processes is the summary of the latest sample, null before one. Releasing an idle session
 * by hand is the idle release's (409 session_not_idle); ending a process group is only for one that
 * belongs to no live session in the latest sample (409 process_not_unattributed), and found gone counts
 * as ended.
 * API 211 (kb/plans/2026-12-25-compute-usage/process-panel.md): a session's row names the process that used the
 * most CPU over the last sample interval and its start, with the values of secret parameters masked; null when all
 * were idle, on a first sample, and from a dispatcher older than protocol v54.
 */
export const API_DEVICE_MONITOR = {
  device: { processes: ['count', 'rssBytes', 'unattributed'] },
  monitor: 'GET /api/devices/:id/monitor',
  history: {
    route: 'GET /api/devices/:id/monitor/history',
    ranges: { '24h': 300_000, '7d': 1_800_000 },
    fields: ['range', 'bucketMs', 'points', 'gaps'],
  },
  release: 'POST /api/sessions/:sessionId/release',
  end: 'POST /api/devices/:id/processes/:pid/end',
  states: ['working', 'idle'],
  busiest: { fields: ['command', 'commandSince'], nullable: true, maxLength: 200 },
  waitingFor: ['question', 'plan', 'other', 'reply'],
  reasons: ['session_not_alive', 'leftover'],
  errors: { session_not_idle: 409, process_not_unattributed: 409, dispatcher_offline: 503 },
} as const;

/**
 * API 48: a plan's version names the version of each of the issue's artifacts that was the latest when
 * it came, the artifacts of the same report included (kb/plans/2026-11-14-plan-artifact-links/
 * artifact-links.md): artifactVersions, the artifact's item id to its version's id. The ids are kept as
 * they were, also once the version or the artifact is deleted. Absent on a version without the record:
 * a plan's from before, and every artifact's and attachment's.
 */
export const API_PLAN_ARTIFACT_VERSIONS = {
  version: { field: 'artifactVersions', key: 'ii_', value: 'iiv_', empty: {} },
  only: 'plan',
} as const;

/**
 * API 49: an HTML file as an embedded preview in a plan shows it (`?view=embed`,
 * kb/plans/2026-11-14-plan-artifact-links/inline-preview.md): read whole, at most 10 MiB (EMBED_LIMIT
 * of @vibench/connection/artifact-page; past it 413 file_too_large, nothing read), it is that module's
 * embedDocument: a page fragment after the skeleton, a complete document as it is, either without a
 * byte order mark and its own CSP and refresh metas, and the measuring script at the end, which posts
 * {vibenchPageSize: {w, h, vw, vh}} to the frame's parent. 200 with no ranges, never immutable, its
 * ETag the skeleton's, the script's and the file's SHA-256 hashed together; the other headers as
 * `?view=page`'s. Any other type is the file as without it.
 */
export const API_EMBED_VIEW = {
  file: 'GET /api/issues/:issueId/files/:fileId',
  query: { view: 'embed' },
  limit: 10485760,
  document: { status: 200, acceptRanges: 'none', cacheControl: 'private, no-cache', range: 'ignored' },
  tooLarge: { status: 413, code: 'file_too_large' },
  message: { key: 'vibenchPageSize', fields: ['w', 'h', 'vw', 'vh'] },
} as const;

/**
 * API 195: an HTML file as a Coordinator's viewer shows it (`?view=mark`,
 * kb/plans/2026-12-23-viewer-annotation/index.md): as API_EMBED_VIEW's, with the marking script (markDocument of
 * @vibench/connection/mark-document) in place of the measuring one; it and the viewer talk in the messages of
 * @vibench/connection/page-marks. One over 10 MiB (MARK_LIMIT) is as `?view=page`, without the script.
 */
export const API_MARK_VIEW = {
  file: 'GET /api/coordinators/:id/files/:fileId and wherever ?view=page is read',
  query: { view: 'mark' },
  limit: 10485760,
  document: { status: 200, acceptRanges: 'none', cacheControl: 'private, no-cache', range: 'ignored' },
  tooLarge: 'as view=page',
  script: 'before page scripts, after the doctype if present, also in script-enabled srcdoc frames',
  messages: { viewer: 'vibenchMarks', page: 'vibenchMark' },
} as const;

/**
 * API 50: Issue.queue names the device of the place it waits for (deviceId), where it runs once
 * admitted: a start or a new session where a start goes, a merge on the master, an execution on the
 * device chosen when it queued, which need not be the planning session's. A failed entry keeps it, so
 * 立即开始 and the failure name the device it was to run on.
 */
export const API_QUEUE_DEVICE = {
  issue: 'queue',
  field: 'deviceId',
  value: "the queue entry's place: issue_queue.deviceId",
  failed: 'kept',
} as const;

/**
 * API 50: the resume_needed push names the device the session runs on (deviceName, its name, since the
 * service worker has no device list) and the session's agent, so a resume refused there reads as on
 * the card; both are null for any other reason.
 */
export const API_RESUME_PUSH_DEVICE = {
  notice: 'attention',
  session: ['deviceName', 'agent'],
  only: 'resume_needed',
} as const;

/**
 * API 51: the check of the device's agent before a start got no answer and the server has none from
 * before to fall back on (KI-119), so the start is refused before anything went out
 * (kb/docs/server-api.md「Agent、Model 与 Effort」). Where that check ended in a code that reads as a
 * delivery whose outcome is unknown (command_timeout, dispatcher_disconnected), the refusal is
 * agent_check_unanswered (503), the check's raw text in detail: a start, a retry, a resume and the
 * server's own resume as a startError (resume_needed's note), an answer to a detached question, a plan's
 * annotations sent as a message, an execution, a merge and a new session as an error. The answer and the
 * annotations stay pending; a queue entry keeps waiting, as on command_timeout (KI-122).
 */
export const API_CHECK_UNANSWERED = {
  errors: { agent_check_unanswered: 503 },
  replaces: ['command_timeout', 'dispatcher_disconnected'],
  detail: 'the raw text of the check',
  queue: 'temporary',
} as const;

/** API 138: all Issue sessions run on the project device. */
export const API_ISSUE_DEVICE = { moveFields: ['categoryId'], legacyDeviceError: 'issue_device_locked' } as const;

/**
 * API 54: worktree Rebase and 快进 (Issue #77, kb/docs/server-api.md「Rebase 与快进」). A rebase
 * session (name, source and origin rebase) takes over in the worktree from the issue's current
 * session, its first message the rebase prompt (PromptKey rebase), previewed with the default agent of
 * a merge; it neither holds nor queues for the project directory. 快进 moves a task branch without
 * commits of its own to its target with no session, refused while an agent is at work
 * (worktree_busy), when the branch has commits of its own (worktree_not_fast_forward) or uncommitted
 * changes (worktree_dirty), and records worktree_fast_forwarded. Each observation carries mergeBase
 * (null for one stored before); baseCommit follows the branch once it was fast-forwarded or rebased.
 * A look that only changed checkedAt leaves the issue's revision as it was.
 */
export const API_WORKTREE_REBASE = {
  preview: 'GET /api/issues/:issueId/rebase/preview',
  rebase: {
    route: 'POST /api/issues/:issueId/rebase',
    fields: ['agent', 'model', 'effort', 'interrupt'],
    session: { name: 'rebase', source: 'rebase', origin: 'rebase' },
  },
  fastForward: {
    route: 'POST /api/issues/:issueId/worktree/fast-forward',
    errors: {
      worktree_busy: 409,
      worktree_not_fast_forward: 409,
      worktree_dirty: 409,
      worktree_missing: 409,
      issue_ended: 409,
      no_worktree: 409,
      dispatcher_offline: 503,
    },
  },
  promptKey: 'rebase',
  activity: { worktree_fast_forwarded: ['target', 'from', 'to', 'commits'] },
  observation: { field: 'mergeBase', nullable: true },
  checkedAtOnly: 'issue.revision unchanged',
} as const;

/**
 * API 56: 确认通过 and 完成 (kb/plans/2026-11-17-accept-vs-complete.md). The accepted activity carries
 * direct: true when the issue ended, or entered To Merge, without a verification verdict: ended from
 * any state but In Review (pending_acceptance outside To Merge), a draft too, To Merge too. The
 * server reads the state at the start of the end;
 * the request body is unchanged. The merge (stage merged) and activities recorded before carry none,
 * and stay 确认通过.
 */
export const API_ACCEPT_DIRECT = {
  activity: { accepted: ['stage', 'direct'] },
  direct: 'true when not pending_acceptance at the end; absent otherwise and on stage merged',
  routes: ['POST /api/issues/:issueId/accept'],
} as const;

/**
 * API 57: Issue 评论 (Issue #33, kb/docs/server-api.md「结束、重新打开与搁置」「Agent 命令行」). A cancel
 * and a shelve take a comment, not blank and at most 8192 characters (400 invalid_request before
 * anything is stopped), recorded exactly as written as a comment activity right after the operation's,
 * in its transaction; a failed operation records none. A coding session writes one on any issue of its
 * project with POST /agent/v1/comments (403 comment_not_allowed for other sessions); the activity's
 * sessionId is null, its author a snapshot. AgentIssue counts them; a new session's note says how many.
 */
export const API_ISSUE_COMMENTS = {
  activity: { comment: ['text', 'author', 'action'] },
  author: {
    user: ['type'],
    agent: ['type', 'issueId', 'issueNumber', 'sessionId', 'sessionName'],
    client: ['type', 'clientId', 'name'],
    coordinator: ['type', 'coordinatorId', 'title', 'worker', 'sessionId'],
  },
  action: { fields: ['activityId', 'kind'], kinds: ['cancelled', 'shelved'] },
  requests: { 'POST /api/issues/:issueId/cancel': ['comment'], 'POST /api/issues/:issueId/shelve': ['comment'] },
  maxCharacters: 8192,
  agentRoutes: [
    'GET /agent/v1/comments',
    'GET /agent/v1/issues/:number/comments',
    'POST /agent/v1/comments',
    'POST /agent/v1/issues/:number/comments',
  ],
  agentFields: ['AgentIssue.comments', 'AgentComment', 'AgentCommentInput'],
  agentErrors: { invalid_request: 400, comment_not_allowed: 403, issue_not_found: 404 },
} as const;

/** API 63: a question's subject includes the reply immediately preceding the request, when present. */
export const API_QUESTION_REPLY = { activities: ['question.subject.reply'] } as const;

/**
 * API 64: the place on the main branch an issue waits for or holds, so the Web groups a project's queue
 * by place from its issue list (kb/plans/2026-11-17-queue-and-worktree-badges/queue-display.md).
 * Issue.queue gains cwd (the queue entry's directory, on its deviceId, kept by a failed entry);
 * Issue.mainHold gains deviceId and cwd, the place of holdOf: the last one when it holds two.
 */
export const API_QUEUE_PLACE = {
  queue: { field: 'cwd', value: 'issue_queue.cwd' },
  mainHold: { fields: ['deviceId', 'cwd'], value: 'the place it holds (holdOf)' },
} as const;

/**
 * API 65: the session prompt editor (kb/plans/2026-11-19-prompt-template-editor/index.md). The merge
 * and rebase previews and a rendered session template carry segments (the text in pieces: template
 * text and each variable's value, joined exactly into text) and the prompt's variables; the design
 * template also designSegments. POST merge and rebase take prompt, the first message as the user
 * changed it, sent as written for this time only (blank is 400; a queued merge keeps it); its
 * user_message item carries edited: true, kept on a retry.
 */
export const API_PROMPT_EDITOR = {
  previews: {
    'GET /api/issues/:issueId/merge/preview': ['segments', 'variables'],
    'GET /api/issues/:issueId/rebase/preview': ['segments', 'variables'],
  },
  rendered: { 'POST /api/issues/:issueId/session-templates/:id/render': ['segments', 'variables', 'designSegments'] },
  segment: [['text'], ['variable', 'value']],
  requests: { 'POST /api/issues/:issueId/merge': ['prompt'], 'POST /api/issues/:issueId/rebase': ['prompt'] },
  item: { user_message: ['edited'] },
} as const;

/**
 * API 66: a stop of the background tasks after the time limit is no attention reason
 * (kb/plans/2026-11-19-background-stop-not-attention.md). background_stopped is gone from the
 * reasons, the push and the attention note; the turn settles as any other. Session.backgroundStop
 * says when the server stopped the session's tasks, after how many minutes (null for stops kept
 * before) and which, until the user's next input reaches the session; pushed with session.updated
 * when it is set and when it is cleared.
 */
export const API_BACKGROUND_STOP = {
  session: { backgroundStop: ['at', 'minutes', 'tasks'] },
  task: ['taskId', 'description'],
  removedReason: 'background_stopped',
} as const;

/**
 * API 67: the command line reads a session's whole conversation by turn (Issue #104, kb/docs/server-api.md
 * 「Agent 命令行」). Every message sent to the agent begins a turn; what comes before the first one counts
 * toward turn 1. GET …/sessions/:index/transcript answers { turns: AgentTurn[] }; AgentSessionDetail
 * adds turns and lastTurn, optional because the command line also talks to older servers.
 */
export const API_AGENT_TRANSCRIPT = {
  routes: ['GET /agent/v1/sessions/:index/transcript', 'GET /agent/v1/issues/:number/sessions/:index/transcript'],
  answer: { turns: ['index', 'messages'] },
  addedFields: ['AgentSessionDetail.turns?', 'AgentSessionDetail.lastTurn?'],
  lastTurn: ['index', 'message', 'reply'],
  addedTypes: ['AgentTurn', 'AgentUserMessage'],
  errors: { invalid_request: 400, not_found: 404, issue_not_found: 404 },
} as const;

/**
 * API 68: native compaction and prompt cache observations. API 94: nothing is held while it runs, a
 * message, an answer and a plan sent back get session_compacting.
 */
export const API_COMPACTION = {
  session: ['compaction.since', 'contextUsage.usedTokens', 'contextUsage.cacheTtlMinutes', 'promptCacheExpiresAt'],
  compact: { request: [], response: ['session', 'startError'] },
  item: { kind: 'compaction', states: ['running', 'done', 'failed'], detail: ['summary?'] },
  refused: ['POST …/messages', 'POST …/requests/:requestId/answer', 'POST …/versions/:version/revise'],
  errors: { session_compacting: 409, session_not_idle: 409 },
} as const;

/**
 * API 94: issue sessions on the session package. A session that can only be read says so, an input not
 * on the timeline yet is listed, and the raw events of a session are no longer answered.
 */
export const API_ISSUE_SESSIONS = {
  session: {
    readOnly: ['legacy', 'dead', null],
    pendingInputs: ['inputId', 'text', 'origin', 'createdAt', 'state', 'error'],
  },
  version: ['sessionReadOnly'],
  send: [
    { item: 'UserMessageItem', inputId: 'optional' },
    { item: null, pending: true, inputId: 'string', session: 'Session' },
  ],
  removedRoutes: ['GET /api/sessions/:sessionId/events', 'DELETE /api/sessions/:sessionId/compaction/reply'],
  errors: { session_read_only: 409, session_compacting: 409 },
} as const;

/**
 * API 69: the project list says when each project last had an issue created (Issue #91,
 * kb/plans/2026-11-19-quick-issue-project-picker/index.md). ProjectSummary.lastIssueCreatedAt is the
 * latest createdAt among the project's issues, whoever created them; null without issues. The
 * new-issue project picker orders projects by it.
 */
export const API_PROJECT_LAST_ISSUE = {
  route: 'GET /api/projects',
  addedFields: ['ProjectSummary.lastIssueCreatedAt'],
  lastIssueCreatedAt: 'max(issues.createdAt) of the project; null without issues',
} as const;

/**
 * API 72: the issue's materials as a tree for `vibench tree` (kb/plans/2026-11-21-session-goals-and-issue-materials.md
 * 「材料目录的取数与拼装」): GET …/tree answers { tree: AgentIssueTree } as the issue is now, the same
 * metadata a session note lists as it was when the session was created. full=1 lists each submission's
 * files in their order there, an artifact's with its version; type keeps one kind, the others null.
 * AgentSubmission.verificationPlan: an old verification's verification plan file, optional because the
 * command line also talks to older servers.
 */
export const API_AGENT_TREE = {
  routes: ['GET /agent/v1/tree', 'GET /agent/v1/issues/:number/tree'],
  query: { full: '1', type: ['attachment', 'plan', 'artifact', 'verification', 'review'] },
  answer: { tree: ['number', 'full', 'type', 'attachments', 'plan', 'artifacts', 'verifications', 'reviews'] },
  plan: ['version', 'state'],
  artifacts: { submissions: ['number', 'title', 'files'], unsubmitted: 'AgentTreeFiles<AgentTreeArtifactFile>' },
  check: ['number', 'verdict', 'invalidated', 'report', 'verificationPlan', 'evidence'],
  files: ['count', 'listed'],
  addedFields: ['AgentSubmission.verificationPlan?'],
  addedTypes: [
    'AgentTreeType',
    'AgentIssueTree',
    'AgentTreeArtifacts',
    'AgentTreeArtifactFile',
    'AgentTreeCheck',
    'AgentTreeFiles',
  ],
  errors: { invalid_request: 400, issue_not_found: 404 },
} as const;
/**
 * API 73: an artifact file of the tree keeps the name it was submitted under and says, apart, which
 * artifact version it is under the artifact's name now; the two differ where migration
 * 20261118101051_verification_history renamed a user's artifact. A verification's or Code Review's
 * files are named as submitted.
 */
export const API_AGENT_TREE_FILE_NAMES = {
  routes: ['GET /agent/v1/tree', 'GET /agent/v1/issues/:number/tree'],
  removedFields: ['AgentTreeArtifactFile.version'],
  addedFields: ['AgentTreeArtifactFile.artifact'],
  name: 'files.name as submitted',
  artifact: '{ name: issue_items.name, version } of the artifact version the file is; null for no version',
} as const;
/**
 * API 74: a session the user adds has a Goal, kept exactly and shown until its Reporter writes a title
 * from it, and the template it was started from. name may be left out: the server names it from the
 * template's type, numbered within the issue; the automatic verification and Code Review are named the
 * same way. title in the request is accepted and ignored. Session titles fall back Title → Goal (first
 * 100 characters on one line) → first non-blank line of the first message, for the web and the agent.
 */
export const API_SESSION_GOALS = {
  routes: ['POST /api/issues/:issueId/sessions'],
  request: { added: ['goal', 'templateId'], optional: ['name'], deprecated: ['title'] },
  goal: 'not blank, at most 2000 characters as seen, kept exactly',
  templateId: ['blank', 'planning', 'design', 'rework', 'verification', 'review', 'stp_…'],
  addedFields: ['Session.goal'],
  names: 'base of the template type, then base-1, base-2… per issue, skipping taken names, at most 24 characters',
  queue: 'IssueQueue.sessionName is the name the session would get now when it was left out',
  /** The errors this version added or changed; invalid_request is 400 for these fields, the earlier planMode conflicts stay 422 (API_SESSION_KINDS). */
  errors: { invalid_session_goal: 422, invalid_session_name: 422, invalid_request: 400 },
} as const;
/**
 * API 75 (R2 of API 74): a request's template and its kind or purpose say the same thing: the 验证 and
 * Code Review templates come with that kind, 规划 and 设计 with that purpose, 空白, 返工 and the user's own
 * with neither; otherwise 400 invalid_request before the main session is stopped. An own template's id
 * is stp_ and a ULID (26 of Crockford's base 32), as the server makes it; one of that shape whose
 * template is gone is still taken. Session titles fall back to the first non-blank line of the first
 * message cut at the same line breaks as the Goal: CRLF, LF, CR, U+2028, U+2029.
 */
export const API_SESSION_TEMPLATE_KINDS = {
  routes: ['POST /api/issues/:issueId/sessions'],
  templateMakes: {
    verification: { kind: 'verification' },
    review: { kind: 'review' },
    planning: { purpose: 'planning' },
    design: { purpose: 'design' },
    other: {},
  },
  ownTemplateId: '^stp_[0-9A-HJKMNP-TV-Z]{26}$',
  lineBreaks: ['\r\n', '\n', '\r', '\u2028', '\u2029'],
  errors: { invalid_request: 400 },
} as const;
/**
 * API 76 (kb/plans/2026-11-24-verification-habits-in-prompts.md): the session templates' variables have
 * one more, reworkNumber: which rework a session made now from the 返工 template would be, the issue's
 * sessions made from it (told apart as their names are numbered) plus one; 1 for an issue not saved
 * yet. The default execute, verification, rework and Code Review prompts say more, so their entries on
 * the prompts page, their previews and the drafts of those templates changed; saved prompts did not.
 */
export const API_REWORK_NUMBER = {
  routes: [
    'GET /api/prompts',
    'POST /api/prompts/:key/preview',
    'GET /api/session-templates',
    'POST /api/issues/:issueId/session-templates/:id/render',
  ],
  addedVariables: {
    planning: ['reworkNumber'],
    design: ['reworkNumber'],
    rework: ['reworkNumber'],
    own: ['reworkNumber'],
  },
  reworkNumber: "count of the issue's coding sessions whose template is rework, plus one",
  changedDefaults: ['execute', 'verification', 'rework', 'review'],
} as const;
/**
 * API 77 (kb/plans/2026-11-24-delete-plan-version-and-artifact-batch.md): one version of the plan can be
 * deleted alone (the only one left takes the whole plan, its item then in deleted.itemIds), and so can a
 * batch of artifacts the agent submitted (verifications and Code Reviews are 422). Both answer
 * { issue, deleted: { itemIds, versionIds } } and push issue.item.versions.deleted before the items'
 * updates; an artifact left without a version is issue.item.deleted. Version numbers only go up: the
 * item's lastVersion plus one, a deleted number is not used again, so there can be gaps; an item deleted
 * as a whole starts again from 1. The agent's 404 for a missing version names the versions there are.
 */
export const API_DELETE_VERSIONS = {
  routes: [
    'DELETE /api/issues/:issueId/items/:itemId/versions/:version',
    'DELETE /api/issues/:issueId/submissions/:submissionId',
  ],
  response: { issue: 'Issue', deleted: ['itemIds', 'versionIds'] },
  push: { type: 'issue.item.versions.deleted', fields: ['issueId', 'versionIds'] },
  activities: {
    plan_version_deleted: ['itemId', 'versionId', 'version'],
    artifacts_deleted: ['submissionId', 'title', 'count'],
  },
  versionNumbers: 'lastVersion + 1, never reused, gaps possible; a new item starts at 1',
  errors: {
    plan_busy: 409,
    issue_ended: 409,
    not_found: 404,
    notPlan: { status: 422, code: 'invalid_request' },
    notArtifacts: { status: 422, code: 'invalid_request' },
  },
} as const;

/**
 * API 91 (kb/plans/2026-12-07-runtime-layering/stream-subscriptions.md): the push channel's ready names
 * the connection (streamId), and PUT /api/stream/:streamId/sessions replaces the sessions it looks at
 * without reconnecting. The body is the whole set and the answer is the set now held, without
 * duplicates. A connection that is gone, or belongs to another login, is 404 stream_not_found. More
 * than 32 sessions, in the address or in the body, is 400 invalid_request.
 */
export const API_STREAM_SESSIONS = {
  route: 'PUT /api/stream/:streamId/sessions',
  ready: ['versions', 'streamId'],
  maxSessions: 32,
  errors: { stream_not_found: 404, invalid_request: 400 },
} as const;

/**
 * API 208 (kb/plans/2026-12-25-notification-sound/page-alerts.md): an open page shows a Coordinator's notices by
 * itself. The push channel sends each notice once, when it is due; a page registered on its connection claims it
 * before showing it, within 10 seconds, and its browser then gets no Web Push of it. Without a claim within 3
 * seconds that push is sent, and a later claim is refused. A subscription gone at the push service stays on the list
 * with goneAt for 30 days, sent nothing. Web Push goes out with TTL 0, tried again once after 30 seconds.
 */
export const API_PAGE_ALERTS = {
  event: { type: 'notice', fields: ['key', 'notice'] },
  register: { route: 'PUT /api/stream/:streamId/alerts', body: ['notifies', 'endpoint'] },
  claim: { route: 'POST /api/stream/:streamId/alerts/claim', body: ['key'], response: ['show'], withinMs: 10_000 },
  pushWaitsMs: 3_000,
  errors: { stream_not_found: 404, invalid_request: 400 },
  subscription: { goneAt: 'nullable', keptDays: 30 },
  webPush: { ttl: 0, retriesMs: [30_000] },
} as const;

/**
 * API 209 (kb/plans/2026-12-25-notification-sound/notice-types.md): which of a Coordinator's six types of notice the
 * account wants, and the sound of each, one set for all its devices, saved whole. A type turned off sends the
 * account no `notice` event and no Web Push; turned on again, what came meanwhile is not sent. The sound is the
 * page's to play: one it does not know is the type's default. Since API 210 a sound may be one the account recorded,
 * and the answer lists them (API_NOTIFICATION_SOUNDS).
 */
export const API_NOTIFICATION_SETTINGS = {
  routes: ['GET /api/notification-settings', 'PUT /api/notification-settings'],
  response: ['settings', 'sounds', 'updatedAt'],
  neverSaved: { updatedAt: null, settings: 'every type on with its default sound' },
  events: ['question', 'review', 'flag', 'router_stopped', 'reply', 'question_reminder'],
  sounds: {
    kinds: ['none', 'builtin', 'custom'],
    builtin: ['rise', 'page', 'warn', 'fall', 'tap', 'knock', 'drop', 'bell'],
    custom: 'an ID of the sounds in the answer',
  },
  defaults: {
    question: 'rise',
    review: 'page',
    flag: 'warn',
    router_stopped: 'fall',
    reply: 'tap',
    question_reminder: 'knock',
  },
  request: { settings: 'NotificationSettings', everyEvent: true, strict: true },
  push: { type: 'notification_settings.updated', fields: ['preferences'], onEverySave: true, to: 'own connections' },
  errors: { missingEvent: 400, unknownSound: 400, extraField: 400, sound_not_found: 404 },
} as const;

/**
 * API 210 (kb/plans/2026-12-25-notification-sound/custom-sounds.md): the sounds the account recorded, for all its
 * devices. The page makes the file; the Server looks at its header and its length only. The bytes behind an ID never
 * change. Every write answers with the preferences and sends them, as saving the settings does; removing a sound
 * puts the types that have it back to their defaults in the same transaction. Another account's is not found.
 */
export const API_NOTIFICATION_SOUNDS = {
  add: { route: 'POST /api/notification-sounds', query: ['name'], body: 'audio/wav', status: 201 },
  read: {
    route: 'GET /api/notification-sounds/:id',
    contentType: 'audio/wav',
    cacheControl: 'private, max-age=31536000, immutable',
  },
  rename: { route: 'PATCH /api/notification-sounds/:id', body: ['name'] },
  remove: { route: 'DELETE /api/notification-sounds/:id', puts: 'the types that have it back to their defaults' },
  sound: { fields: ['id', 'name', 'durationMs', 'createdAt'], order: 'as recorded' },
  file: 'RIFF/WAVE, PCM, mono, 16-bit, 24 kHz, a header of 44 bytes',
  limits: { count: 12, minMs: 200, maxMs: 5000, nameMax: 20, maxBytes: 260_000 },
  push: { type: 'notification_settings.updated', onEveryWrite: true },
  errors: {
    invalid_request: 400,
    sound_invalid: 400,
    sound_not_found: 404,
    sound_limit_reached: 409,
    request_too_large: 413,
  },
} as const;

/**
 * API 213 (kb/plans/2026-12-25-notification-sound/coordinator-mute.md): a Coordinator whose notices the user is told of
 * on no device: no `notice` event and no Web Push, of any of the six types. Over, or turned off, what came meanwhile is
 * not sent; what still waits is told by the next question_reminder. Its attention, states and Thread are as ever.
 */
export const API_NOTICE_MUTE = {
  patch:
    'PATCH /api/coordinators/:id { noticeMute? }: { until: ISO time to come | null } mutes, null until turned off; null turns it off. Together with the other fields all or nothing; writes nothing on the Thread',
  read: 'noticeMute { until: string|null, since } | null of a summary, of a Deck row (ended ones too) and of a row of /api/deck/attention: as it was set, also once it is over, so the reader compares until with now',
  push: ['coordinator.updated', 'deck.changed'],
  errors: { 'until not to come': '400 invalid_request', ended: '409 coordinator_ended' },
} as const;

/** API 214: report types and links between acceptance pages and plan pages. */
export const API_COORDINATOR_REPORTS = {
  artifact: { kind: ['plan', 'result', null], follows: '{ artifact, approved } | null', followedBy: 'string[]' },
  page: 'optional follows on acceptance pages',
  unopened: 'includes plans and results even without forUser',
  attention: 'artifacts[].kind',
  push: 'review.kind and question.filesKind are the common report kind, null if mixed, absent or unknown',
} as const;

/**
 * API 217 (kb/plans/2026-12-25-pi-support/index.md): Pi is a value of AgentId. In this version no response has it yet
 * and no request takes it: 400 as before.
 */
export const API_PI_VALUE = {
  type: "AgentId: 'claude' | 'codex' | 'agy' | 'pi'",
  requests: 'agent fields refuse pi: 400 invalid_request',
} as const;

/**
 * API 217 (kb/plans/2026-12-25-pi-support/notation.md): a model of coordinator.yaml is [agent/]model[:effort]. Read
 * again, every text a response gives names the same choice.
 */
export const API_MODEL_TEXT = {
  text: 'CoordinatorPreferredModel.text: [agent/]model[:effort], sonnet:high or codex/sol:medium; entries of the Thread from before keep sonnet/high',
  problem: { slash_effort: 'the effort stands after a slash, sonnet/high: passed over, choice null' },
} as const;

/**
 * API 217 (kb/plans/2026-12-25-pi-support/coordinator.md): Pi can be asked for its models and chosen for a
 * Coordinator and its Workers, as pi/[provider/]model[:effort]. An Issue cannot run on it: those requests are 400 as
 * before. Whether a device is ready does not depend on it.
 */
export const API_PI_AGENT = {
  carries: [
    'GET /api/devices, /api/devices/:id and device events: agents has pi, not installed until the device has answered',
    'GET /api/devices/:id/agents: an entry of pi; planMode, questions and side of its capabilities are false',
    'GET /api/devices/:id/agents/versions: a version of pi',
  ],
  takes: [
    'GET /api/devices/:id/agents?agent=pi',
    'POST /api/devices/:id/agents/pi/update',
    'POST /api/coordinators, /api/deck/start: routerModel.agent',
    'POST /api/coordinators/:id/router/switch-model: model.agent',
    'POST /api/agent-presets: agent',
  ],
  refuses: 'every request of an Issue, the follow-up settings and the prompts page: 400 invalid_request',
  without:
    'GET …/coordinator-preference: agents has the three; Pi is waited for only where the files name it, catalog_unknown when it does not answer',
  problem: {
    ambiguous_provider: 'several providers of Pi have the model and the entry names none: passed over, choice null',
  },
} as const;

/**
 * API 93 (kb/plans/2026-12-07-runtime-layering/sessions-on-device.md 问题 10): the Thread's
 * coordinator_ended record may name why the Server ended the Coordinator by itself; one the user
 * ended has no cause. The record is for the user: it never goes to the Router.
 */
export const API_COORDINATOR_END_CAUSE = {
  entry: { kind: 'system.event', event: 'coordinator_ended', cause: ['system_upgrade'], optional: true },
} as const;
