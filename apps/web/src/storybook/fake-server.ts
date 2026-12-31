import type { ApiClient } from '@/lib/api/client.ts';
import type { VerificationSubmission, ArtifactSubmission, ReviewSubmission } from '@/lib/api/types.ts';
import type { WebAuthn } from '@/lib/passkey.ts';
import type { NoticeMarks, PushClient } from '@/lib/push-client.ts';
import type { VerificationSubmit, ReviewSubmit, SubmittedFile, World } from './fake-server/world.ts';
import { accountCalls, fakeWebAuthn } from './fake-server/account.ts';
import { cliClientCalls } from './fake-server/cli-clients.ts';
import { fileCalls } from './fake-server/files.ts';
import {
  type HandoffResult,
  handoff,
  submissionCalls,
  submit,
  submitReview,
  uploadArtifacts,
} from './fake-server/submissions.ts';
import { HerdrTerminals } from './fake-server/herdr-terminal.ts';
import { herdrCalls } from './fake-server/herdr.ts';
import { deviceCalls } from './fake-server/devices.ts';
import { usageCalls } from './fake-server/usage.ts';
import { storageCalls } from './fake-server/storage.ts';
import { workReportCalls } from './fake-server/work-reports.ts';
import { appearanceCalls } from './fake-server/appearance.ts';
import { autopilotCalls } from './fake-server/autopilot.ts';
import { questionFeedbackCalls } from './fake-server/question-feedback.ts';
import { notificationSettingsCalls } from './fake-server/notification-settings.ts';
import { fakeMicrophone, notificationSoundCalls } from './fake-server/notification-sounds.ts';
import { type FakeInstall, fakeInstall } from './fake-server/install.ts';
import { setupGuideCalls } from './fake-server/setup-guide.ts';
import { claudeRuntimeCalls } from './fake-server/claude-runtime.ts';
import { claudeApiCalls } from './fake-server/claude-api.ts';
import { coordinatorCalls } from './fake-server/coordinators.ts';
import { followUpAgentCalls } from './fake-server/follow-up-agents.ts';
import { newSessionCalls } from './fake-server/new-session.ts';
import { planCalls } from './fake-server/plans.ts';
import { queueCalls } from './fake-server/queue.ts';
import { deckCalls } from './fake-server/deck.ts';
import { folderCalls } from './fake-server/folders.ts';
import { projectManagementCalls } from './fake-server/project-management.ts';
import { projectCalls } from './fake-server/projects.ts';
import { agentVersionCalls } from './fake-server/agent-versions.ts';
import { attachmentCalls } from './fake-server/attachments.ts';
import { promptCalls } from './fake-server/prompts.ts';
import { fakeNoticeMarks, fakePushClient, pushCalls } from './fake-server/push.ts';
import { fakeSoundPlayer } from './fake-server/sound.ts';
import { questionCalls } from './fake-server/questions.ts';
import { sessionTemplateCalls } from './fake-server/session-templates.ts';
import { sideAgentCalls } from './fake-server/side-agent.ts';
import { sessionCalls } from './fake-server/sessions.ts';
import { sessionRemovalCalls } from './fake-server/session-removal.ts';
import { streamCalls } from './fake-server/stream.ts';
import { updateCalls } from './fake-server/update.ts';
import { Stage } from './fake-server/stage.ts';
import { summaryCalls } from './fake-server/summaries.ts';
import { usageLimitCalls } from './fake-server/usage-limit.ts';
import { tabStorage, versionFetch } from './fake-server/version.ts';
import { workbenchCalls } from './fake-server/workbench.ts';
import { worktreeCalls } from './fake-server/worktrees.ts';

// A pretend server for the stories: it answers the web's API and push channel from a World
// held in memory, following kb/docs/server-api.md. There is no claude behind it: a message
// gets a short reply ("收到。") and the turn ends, and so does an answer to a question. What the
// server composes for claude from an answer or a review is the server's business, not repeated here.
//
//   fake-server/world.ts      what a story's world holds, and how a call can answer instead of working
//   fake-server/stage.ts      the one holder of the world, what came in, the push connections, the
//                             timers and the held responses, all started over by `reset`; the writes
//                             that keep the world together and push each change as the server does
//   fake-server/account.ts    logging in at either entrance, the registration link, logging in with a
//                             passkey, the account's passkeys; and the system's passkey sheet (`webauthn`)
//   fake-server/cli-clients.ts the command-line clients: a terminal's request read by its code, approved
//                             with a permission or denied; the approved ones renamed, given another
//                             permission, revoked
//   fake-server/push.ts       Web Push: the devices that get notifications, a test; and this browser's
//                             side (`push`): what it allows, its subscription, the permission prompt
//   fake-server/work-reports.ts a Coordinator's work report: the report, its commits on their own, the
//                             public titles' rewrite and edits
//   fake-server/coordinators.ts the Coordinators: listed, made, their Thread page by page, spoken to,
//                             renamed, ended, reopened, retried; a Worker's session by its own id
//   fake-server/agent-versions.ts the versions of a device's agents, and updating one: it ends as the world
//                             says, and the models are checked again as after a refresh
//   fake-server/projects.ts   who is logged in, logging out, devices, projects, categories and issues
//   fake-server/devices.ts    a device's details, checking it again, its SSH address, removing it,
//                             access between devices, and the pairing code for adding one
//   fake-server/sessions.ts   starting, resuming, sending, interrupting;
//                             claude's side of a turn
//   fake-server/questions.ts  answering claude's questions
//   fake-server/plans.ts      the plan review: versions, drafts, sending back, executing
//   fake-server/usage-limit.ts waiting for Claude's usage limit: claude's turn that hits it, 继续, 取消自动继续
//   fake-server/worktrees.ts  a worktree issue's worktree: made at the first start, looked at, merged, recycled once
//                             the issue ends, rebuilt when it is reopened
//   fake-server/prompts.ts    the prompts the user can change (the merge prompt, the session note, the
//                             rework prompt, the summary locator, the Code Review and the verification
//                             prompts): listed, saved, reset, previewed; the values a session note, a
//                             session template and a follow-up session's first message are rendered with
//   fake-server/side-agent.ts what the side agent that finds summaries runs on, set under its prompt
//   fake-server/follow-up-agents.ts what the follow-up sessions run on by default, set under their prompts
//   fake-server/claude-runtime.ts how Claude sessions run (Agents 页), an issue's override of it, and
//                             the snapshot a new Claude session keeps
//   fake-server/session-templates.ts the session templates: the built-in 返工 and the user's own, rendered for an issue
//   fake-server/new-session.ts adding a session to an issue (the session list's 新建会话)
//   fake-server/summaries.ts  the summary a session wrote: read again, or looked for by the side agent
//   fake-server/update.ts     the update of Vibench itself: read, checked, downloaded, restarted into, cancelled; its
//                             steps after the first answer are the story's
//   fake-server/version.ts    the server's versions: GET /api/version, the headers of every answer, the
//                             push channel's ready; the calls through the page's version gate; this tab's
//                             storage and the reload the page asks for
//   fake-server/submissions.ts the submissions and the follow-ups: the request a session makes for
//                             the next one, cancelling it, the Code Review or verification session it
//                             starts, what that submits (a report, a verdict) and what comes of it;
//                             the batches of artifacts a session submits on its own
//   fake-server/files.ts      the stored files: the artifacts' versions, the submissions' evidence
//                             and reports, the attachments, their bytes and how they stand on their
//                             devices
//
// The pretend server restarts no dispatcher; the scenes start from what a restart leaves behind.

export class FakeServer extends Stage {
  readonly terminals = new HerdrTerminals(this);

  readonly api: ApiClient = {
    ...this.terminals.calls,
    ...accountCalls(this),
    ...cliClientCalls(this),
    ...pushCalls(this),
    ...projectCalls(this),
    ...projectManagementCalls(this),
    ...folderCalls(this),
    ...agentVersionCalls(this),
    ...deckCalls(this),
    ...deviceCalls(this),
    ...usageCalls(this),
    ...storageCalls(this),
    ...workReportCalls(this),
    ...herdrCalls(this),
    ...sessionCalls(this),
    ...sessionRemovalCalls(this),
    ...questionCalls(this),
    ...planCalls(this),
    ...queueCalls(this),
    ...workbenchCalls(this),
    ...usageLimitCalls(this),
    ...worktreeCalls(this),
    ...promptCalls(this),
    ...sessionTemplateCalls(this),
    ...newSessionCalls(this),
    ...summaryCalls(this),
    ...sideAgentCalls(this),
    ...followUpAgentCalls(this),
    ...claudeRuntimeCalls(this),
    ...claudeApiCalls(this),
    ...appearanceCalls(this),
    ...autopilotCalls(this),
    ...questionFeedbackCalls(this),
    ...notificationSettingsCalls(this),
    ...notificationSoundCalls(this),
    ...setupGuideCalls(this),
    ...coordinatorCalls(this),
    ...submissionCalls(this),
    ...fileCalls(this),
    ...attachmentCalls(this),
    ...streamCalls(this),
    ...updateCalls(this),
  };

  /** The system's passkey sheet the pages use in the stories (storybook/runtime.ts). */
  readonly webauthn: WebAuthn = fakeWebAuthn(this);

  /** This browser's installing of the page as an App (storybook/runtime.ts). */
  readonly install: FakeInstall = fakeInstall(this);

  /** This browser's Web Push the pages use in the stories (storybook/runtime.ts). */
  readonly pushClient: PushClient = fakePushClient(this);
  /** What the page tells the service worker of this device's notifications (storybook/runtime.ts's `noticeMarks`). */
  readonly noticeMarkers: NoticeMarks = fakeNoticeMarks(this);
  /** The page's sounds (storybook/runtime.ts). */
  readonly soundPlayer = fakeSoundPlayer(this);
  readonly microphone = fakeMicrophone(this);

  /** GET /api/version, which the version gate asks with the transport's own fetch (storybook/runtime.ts). */
  readonly versionFetch = versionFetch(this);

  /** This tab's storage as the world has it: drafts and reload marks are written here. */
  readonly tabStorage = tabStorage(this);

  /** How many times the page reloaded itself: a reload in a story only counts. */
  reloads = 0;

  readonly reload = (): void => {
    this.reloads += 1;
  };

  override reset(world: World): void {
    this.terminals.reset();
    super.reset(world);
    this.reloads = 0;
  }

  // What a session hands in, made in a story's own steps. The commands these stood for (handoff,
  // verification submit, review submit, artifact upload) are retired: Reporter submits on the real
  // server. Kept to make the data in the stories (kb/plans/2026-11-10-submission-model/unified-submissions.md
  // 「风险与待定」), their answers no part of the contract.

  /** The session hands off: the request is registered on its issue, and the next follow-up ticked starts once its turn ends normally. */
  handoff(sessionId: string): HandoffResult {
    return handoff(this, sessionId);
  }

  /** A Code Review session submits its report and evidence, once: with verification ticked, the verification is asked for. */
  submitReview(sessionId: string, submitted: ReviewSubmit): ReviewSubmission {
    return submitReview(this, sessionId, submitted);
  }

  /**
   * A session submits its verdict, report and evidence: a verification session once, a main session
   * that checks its own work as often as it likes.
   */
  submitVerification(sessionId: string, submitted: VerificationSubmit): VerificationSubmission {
    return submit(this, sessionId, submitted);
  }

  /** A session submits a batch of artifacts on its own. */
  uploadArtifacts(sessionId: string, title: string, files: SubmittedFile[]): ArtifactSubmission {
    return uploadArtifacts(this, sessionId, title, files);
  }
}

export { fixtureWaiting } from './fake-server/stage.ts';

export type { DeviceParts, HeldIssueItem, HeldVersion, World } from './fake-server/world.ts';
