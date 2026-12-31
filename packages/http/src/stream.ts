import type { VersionInfo } from './version.ts';
// The push channel (GET /api/stream): one JSON object per message, told apart by `type`.

import type { Appearance } from './appearance.ts';
import type { ClaudeApiCredentialsView } from './claude-api.ts';
import type { Device } from './common.ts';
import type { CoordinatorSummary } from './coordinators.ts';
import type { DeckChangedEvent, DeckLayout, StartSettings } from './deck.ts';
import type { HerdrDeviceView } from './herdr.ts';
import type { IssueActivity } from './activities.ts';
import type { Issue } from './issues.ts';
import type { IssueItem } from './items.ts';
import type { NotificationPreferences } from './notifications.ts';
import type { CoordinatorPushNotice } from './push.ts';
import type { Item, Session } from './sessions.ts';

export type PushEvent =
  /** The connection is open. `streamId` names it in PUT /api/stream/:streamId/sessions. */
  | { type: 'ready'; versions: VersionInfo; streamId: string }
  /** Every 15 seconds, only to show that the connection is alive. */
  | { type: 'ping' }
  | { type: 'device.updated'; device: Device }
  | { type: 'herdr.updated'; device: HerdrDeviceView }
  /** The account's whole appearance settings, after every save (also back to the default). */
  | { type: 'appearance.updated'; appearance: Appearance }
  /** Which notices the account wants and with what sound, after every save; only to this account's connections. */
  | { type: 'notification_settings.updated'; preferences: NotificationPreferences }
  /** Pinned Coordinators and the order of Projects, after every save; only to this account's connections. */
  | { type: 'deck.layout.updated'; layout: DeckLayout }
  | { type: 'deck.start_settings.updated'; settings: StartSettings }
  | { type: 'claude_api.updated'; credentials: ClaudeApiCredentialsView }
  /** Something 设置向导 depends on changed: GET /api/setup-guide again. */
  | { type: 'setup_guide.updated' }
  /** GET /api/update again: another step or outcome, a new version; at most once a second while it downloads. */
  | { type: 'update.changed' }
  | { type: 'issue.updated'; issue: Issue }
  /** The whole item with all its versions, without their content. Sent on every connection. */
  | { type: 'issue.item.updated'; issueId: string; item: IssueItem }
  /**
   * The item is gone with all its versions: the plan deleted as a whole, or an artifact that had no
   * version left after a batch of artifacts was deleted. Its activities went with it: the issue's
   * activities are read again. Sent before the resulting session item and issue updates.
   */
  | { type: 'issue.item.deleted'; issueId: string; itemId: string }
  /**
   * These versions are gone, their items stay (a version of the plan deleted alone, the artifact
   * versions of a deleted batch). A later copy of an item that still has one of them is not to bring
   * it back. Sent first, before the items' updates.
   */
  | { type: 'issue.item.versions.deleted'; issueId: string; versionIds: string[] }
  /** Issue activity changes go to every connection, without a session subscription. */
  | { type: 'issue.activity.updated'; issueId: string; activity: IssueActivity }
  | { type: 'session.updated'; session: Session }
  | { type: 'autopilot.updated' }
  | CoordinatorUpdatedEvent
  /**
   * A Coordinator's notice is due now: what its Web Push says, word for word. Sent once, on every connection of the
   * accounts that have this type on. A page that alerts by itself claims it first (POST
   * /api/stream/:streamId/alerts/claim). `key` is notice.noticeId.
   */
  | { type: 'notice'; key: string; notice: CoordinatorPushNotice }
  | DeckChangedEvent
  /** Removed records; sent before the resulting issue and item updates. */
  | { type: 'session.deleted'; issueId: string; sessionIds: string[] }
  /** The timeline's two messages only go to connections that subscribed to the session. */
  | { type: 'session.item.created'; sessionId: string; item: Item }
  | { type: 'session.item.updated'; sessionId: string; item: Item };

/**
 * PUT /api/stream/:streamId/sessions: every session the connection looks at from now on, not a change
 * to the ones before. At most 32. 404 `stream_not_found` when this login has no such connection.
 */
export interface StreamSessionsInput {
  sessionIds: string[];
}

/** The sessions the Server now holds for the connection, without duplicates. */
export interface StreamSessionsResponse {
  sessionIds: string[];
}

/**
 * PUT /api/stream/:streamId/alerts: the page behind the connection alerts for its browser from now on, until the
 * connection ends. 404 `stream_not_found` when this login has no such connection.
 */
export interface StreamAlertsInput {
  /** It can show a system notification; false: it only plays a sound. */
  notifies: boolean;
  /** The push subscription this browser holds, which then gets no push of what the page shows; null: none. */
  endpoint: string | null;
}

/** POST /api/stream/:streamId/alerts/claim: before the page shows a `notice`, or plays its sound. */
export interface StreamAlertClaimInput {
  key: string;
}

/** show false: nothing is shown or played. Too old, not known, or this browser's push is on its way already. */
export interface StreamAlertClaim {
  show: boolean;
}

/** Coarse refresh for all authenticated streams, even if only details or Thread placement changed. */
export interface CoordinatorUpdatedEvent {
  type: 'coordinator.updated';
  rev: number;
  summary: CoordinatorSummary;
}
