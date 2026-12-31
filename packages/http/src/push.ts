import type { CoordinatorReportKind } from './coordinators.ts';
import type { IssueCore, IssueRun } from './issues.ts';
import type { Session, UsageLimitView } from './sessions.ts';
import type { SessionVerification } from './verification.ts';
import type { IssueGlance } from './workbench.ts';

/**
 * Where a subscription was made, which decides what its notifications carry: `local` on the host's
 * own entrance (password login), `hosted` through a device channel with a passkey login.
 */
export type PushDeliveryScope = 'local' | 'hosted';

export interface PushSubscriptionView {
  id: string;
  name: string;
  endpoint: string;
  createdAt: string;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  lastFailure: string | null;
  deliveryScope: PushDeliveryScope;
  /** The relay host ID a hosted subscription was made for; never changes. null for local. */
  hostId: string | null;
  /**
   * Nothing is sent to it now: a hosted subscription whose host identity or passkey is no longer the
   * current one, or one gone at the push service. Turning notifications on again on that device makes a new one.
   */
  requiresReenable: boolean;
  /** When the push service said it does not exist (404, 410); requiresReenable then. Deleted 30 days later. */
  goneAt: string | null;
}
export interface PushSettings {
  publicKey: string;
  subscriptions: PushSubscriptionView[];
}
/** Sent to one browser, oldest first. No notification text. */
export interface PushNoticeEntry {
  key: string;
  event: CoordinatorPushNotice['event'];
  entry: string;
}
export interface PushNotices {
  notices: PushNoticeEntry[];
}
export interface PushSubscribeInput {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  name: string;
}
/** End-to-end encrypted data; the service worker supplies the display text and same-origin path. */
export type PushNoticeContent =
  | { kind: 'enabled' }
  | { kind: 'test' }
  | {
      kind: 'herdr';
      device: { id: string; name: string };
      showDevice: boolean;
      agent: { paneId: string; kind: string; name: string | null; workspace: string; tab: string };
    }
  | {
      kind: 'attention';
      projectName: string;
      issue: Pick<IssueCore, 'id' | 'number' | 'title'> & {
        errorText: IssueRun['errorText'];
        attention: NonNullable<IssueRun['attention']>;
        session: {
          errorMessage: string | null;
          errorDetail: string | null;
          usageLimit: UsageLimitView | null;
          verification: (Pick<SessionVerification, 'number'> & { confirmCount: number }) | null;
          /**
           * resume_needed: the name of the device the session runs on, and its agent, which a resume
           * refused there names (as the card does); null for any other reason.
           */
          deviceName: string | null;
          agent: Session['agent'] | null;
        } | null;
      };
      glance: Pick<IssueGlance, 'question' | 'plan' | 'lastText'>;
    }
  | CoordinatorPushNotice;
/**
 * A Coordinator's notice (kb/plans/coordinator/http-and-push.md「通知」, 11b): a new Question group, files to
 * review (API 178), a reminder for all that wait of both, a reply to the user, a Flag starting to block, a Router
 * that needs a person.
 * Recorded once, delivered at least once to each subscription: a repeat carries the same noticeId. No path:
 * the service worker makes the work page's address from the IDs.
 */
export interface CoordinatorPushNotice {
  kind: 'coordinator';
  /** Stable for the same notice: the Coordinator's ID and the notice's number, `<id>:<n>`. */
  noticeId: string;
  coordinator: { id: string; title: string | null; project?: string };
  event: 'question' | 'review' | 'question_reminder' | 'reply' | 'flag' | 'router_stopped';
  /**
   * What it is about: `Q<n>` (the group's first Question), `F<n>` (the Flag), `E:<seq>` (the reply, the
   * system record of the Router's stop, or the request to review). question_reminder: whichever waited longest,
   * `Q<n>` or `E:<seq>`.
   */
  ref: string;
  /** A new group starts at 1. Reminders are numbered across the host, independent of ref. */
  occurrence: number;
  /** The start of what it is about, cut to fit: the question, the first file's title, the reply, the Flag's title, the Router's error; may be empty. */
  text: string;
  /**
   * question: the new group's first Question, size and entry, waitedMinutes null (older repeats may carry minutes).
   * question_reminder: text and forWorker of the first open Question of the oldest pending group, ref and
   * askedEntry of that group, whole minutes since it was asked, count of all Questions waiting for the user across the host,
   * files of all files waiting for review (API 178, 0 for question). When a file waited longest, text is its title,
   * forWorker the Worker that submitted it, askedEntry its request, and count can be 0.
   */
  question?: {
    forWorker: string | null;
    count: number;
    files: number;
    filesKind: CoordinatorReportKind | null;
    askedEntry: number;
    waitedMinutes: number | null;
    /** Multiple Coordinators waiting: their number and the two with the most things. */
    across: { coordinators: number; top: { title: string | null; project?: string; things: number }[] } | null;
  };
  /** event review (API 178): how many files; of the first, the version and what to check, at most 200 characters. */
  review?: { kind: CoordinatorReportKind | null; count: number; artifact: string; forUser: string | null };
  /** event reply: the user talked to the Router, everything stopped after it (D245), a Worker answered in its session (D249). */
  reply?: { why: 'answer' | 'settled' | 'worker'; worker: string | null };
  /** event router_stopped: the reason's code; waiting: on a usage limit only a person continues. */
  router?: { code: string; waiting: boolean };
}

/**
 * What every push carries. The three fields never change, so any service worker can read them; the
 * notice follows apiVersion and is read only when that equals the page's own. hostId is the
 * subscription's (null for a local one), not whatever host the receiving page is paired with now.
 */
export interface PushNotice {
  apiVersion: number;
  hostId: string | null;
  notice: PushNoticeContent;
}
