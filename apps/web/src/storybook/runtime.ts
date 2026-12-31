import { createFormDock } from '@/features/form-dock/dock-store.ts';
import { createPictureStore } from '@/lib/comment-pictures.ts';
import { createCommentSender } from '@/lib/comment-sending.ts';
import { createFlagReports } from '@/lib/coordinator-flag-reports.ts';
import { createAnnotationDrafts } from '@/lib/coordinator-annotations.ts';
import { createAnswerStore } from '@/lib/coordinator-answer-draft.ts';
import { createKeptDraftStore } from '@/lib/coordinator-draft.ts';
import { localId } from '@/lib/local-id.ts';
import { createPermissionAsksStore } from '@/lib/permissions.ts';
import { onlineManager, QueryCache, QueryClient } from '@tanstack/react-query';
import { onlineWhileVersionsAllow } from '@/lib/connection/online.ts';
import { keepDataOnVersionError } from '@/lib/connection/queries.ts';
import { createReloadDrafts } from '@/lib/connection/reload-drafts.ts';
import { VersionControl } from '@/lib/connection/version-control.ts';
import { WEB_BUILD } from '@/lib/web-build.ts';
import { VersionGate } from '@/lib/connection/version-gate.ts';
import { createPagePresence } from '@/lib/page-presence.ts';
import { PushStream } from '@/lib/stream.ts';
import { TrafficRecorder } from '@/lib/traffic-recorder.ts';
import { ServerSync } from '@/lib/sync.ts';
import { createUnsavedEdits } from '@/lib/unsaved-edits.ts';
import { createUpdateMarks } from '@/lib/update-marks.ts';
import { UpdateWatch } from '@/lib/update-watch.ts';
import { queryKeys } from '@/lib/query-keys.ts';
import type { ShellUpdates } from '@/lib/shell-update.ts';
import type { ConnectionControl } from '@/lib/tunnel/connection.ts';
import { offerFromHost } from '@/app/direct-path.ts';
import { createPageOutbox } from '@/app/outbox.ts';
import { PageAlerts } from '@/app/page-alerts.ts';
import { createDevicePush, onReturn } from '@/lib/device-push.ts';
import { customSoundQuery } from '@/app/custom-sounds.ts';
import { notificationSettingsQuery } from '@/lib/notification-settings.ts';
import { createAlertPrefs } from '@/lib/page-alerts.ts';
import { FakeServer } from './fake-server.ts';
import { followLogin } from '@/app/feedback-session.ts';
import type { DisconnectResult } from '@/lib/tunnel/disconnect.ts';
import type { DownloadStarter } from '@/lib/tunnel/download.ts';
import type { PageSandbox } from '@/lib/page-sandbox.ts';
import type { PreviewLoader } from '@/lib/tunnel/preview.ts';
import { gatedApi, seedTab, STORY_VERSIONS } from './fake-server/version.ts';
import { world } from './fixtures.ts';

// Stands in for src/app/runtime.ts in Storybook and the story tests (.storybook/fake-runtime.ts
// swaps it in): the same objects, with the pretend server behind them instead of /api. The stories
// are the Mac's own page: no hosted connection, offline shell or tunnel reads.

interface Navigator {
  navigate(to: string, options?: { replace?: boolean }): unknown;
  state: { location: { pathname: string; search: string } };
}

export const server = new FakeServer(world());

export const createEventSource = (url: string) =>
  url.startsWith('/api/herdr/terminal/stream')
    ? server.terminals.createEventSource(url)
    : server.createEventSource(url);

/** Nothing sends the stories to the login page. */
export const routerRef: { current: Navigator | undefined } = { current: undefined };

export const queryClient = new QueryClient({
  queryCache: new QueryCache({ onError: keepDataOnVersionError }),
  defaultOptions: { queries: { staleTime: 10_000, retry: false }, mutations: { networkMode: 'always' } },
});

/** The same version gate as the app's, asking the pretend server (fake-server/version.ts). */
export const version = new VersionGate({ fetch: server.versionFetch });

/** What the user wrote, handed over across a reload, in this tab's storage as the world has it. */
export const drafts = createReloadDrafts(server.tabStorage, () =>
  ['mismatch', 'unreadable'].includes(version.state.status),
);

/** What the user is writing to each Coordinator's Router, as the app's runtime holds it. */
export const coordinatorDrafts = createKeptDraftStore(drafts);

/** The answer panel's drafts, as the app's runtime holds them. */
export const answerDrafts = createAnswerStore(() => window.sessionStorage);

export const draftPictures = createPictureStore({ idb: () => window.indexedDB });

export const annotationDrafts = createAnnotationDrafts(() => window.localStorage, draftPictures);

/** As the app's runtime sends them. */
export const sendReview = createCommentSender({
  read: (id, { id: picture, from }) => (from ? api.readCoordinatorFile(id, from.file) : draftPictures.read(picture)),
  upload: (picture, meta) => api.uploadAttachment(picture, meta),
  say: (id, attachments, target) => sync.coordinators.send(id, '', attachments, target),
  newId: localId,
});

/** The notes on Flags reported as handled, until they are sent: with the page. */
export const flagReports = createFlagReports({
  say: (id, n, note, sendId, action) => sync.coordinators.reportFlag(id, n, note, sendId, action),
  newId: localId,
});

/** Per-device macOS permission waiting state, cleared between stories (.storybook/preview.tsx). */
export const permissionAsks = createPermissionAsksStore();

const waiting = new Set<() => void>();

/** The app's wait before a cancelled group's panel closes, held until a story fires it. */
export function afterCancelled(run: () => void): () => void {
  waiting.add(run);
  return () => void waiting.delete(run);
}

export const panelClock = {
  fire() {
    for (const run of [...waiting]) {
      waiting.delete(run);
      run();
    }
  },
  clear: () => waiting.clear(),
};

/** As the app's runtime has them; reset for each story (.storybook/preview.tsx). */
export const unsavedEdits = createUnsavedEdits();
export const updateMarks = createUpdateMarks(() => window.localStorage);

/** What the page does about the versions; the reload only counts (`server.reloads`). */
export const versionControl = new VersionControl(version, {
  mode: { kind: 'local' },
  reloader: {
    marks: server.tabStorage,
    build: WEB_BUILD.build,
    flushDrafts: drafts.flush,
    unsaved: unsavedEdits,
    reload: server.reload,
  },
});

/** The pretend server's calls, through the version gate as the app's requests go. */
export const api = gatedApi(server.api, version, server);

version.onRecover(() => void queryClient.invalidateQueries());

// While the versions differ, reads pause with what they hold, as in the app.
onlineManager.setEventListener((setOnline) => onlineWhileVersionsAllow(version, setOnline));

export const sync = new ServerSync(queryClient, api);
followLogin(queryClient);
sync.coordinators.pushNow = () => performance.now() + server.coordinatorElapsed;
/** The system's passkey sheet, doing what the story's world says (`world.webauthn`). */
export const webauthn = server.webauthn;

/** Installing the page as an App, as the story's world has it (`world.install`). */
export const appInstall = server.install;

/** This browser's Web Push, doing what the story's world says (`world.push`). */
export const push = server.pushClient;

export const devicePush = createDevicePush(push, onReturn);

export const alertPrefs = createAlertPrefs(() => window.localStorage);

/** Plays nothing: what it would is kept (`server.sounds`), and `world.sound` says whether the browser lets it. */
export const soundPlayer = server.soundPlayer;
/** Nobody's voice, made up (`world.microphone`). */
export const microphone = server.microphone;

export const recordedSound = ({ id }: { id: string }) =>
  queryClient.fetchQuery(customSoundQuery(id, api.readNotificationSound));

/** What the page tells the service worker of this device's notifications, recorded (`server.noticeMarks`). */
export const noticeMarks = server.noticeMarkers;

/** The traffic recorder: off in the stories, as on a page whose address never turned it on. */
export const recorder = new TrafficRecorder();

export const stream = new PushStream({
  createEventSource: server.createEventSource,
  gate: version,
  onEvent: (event) => (event.type === 'notice' ? void pageAlerts.told(event) : sync.applyPush(event)),
  changeSessions: (streamId, sessionIds) => api.changeStreamSessions(streamId, sessionIds),
  onReady: (sessionIds) => {
    sync.afterReady(sessionIds).catch((error: unknown) => console.warn('could not catch up after reconnecting', error));
  },
  onSubscribed: (sessionIds) => {
    sync
      .afterSubscribed(sessionIds)
      .catch((error: unknown) => console.warn('could not catch up after subscribing', error));
  },
});

/** As the app's runtime has it; it alerts only in a story that starts it. */
export const pageAlerts = new PageAlerts({
  locks: undefined,
  stream,
  api,
  device: devicePush,
  prefs: alertPrefs,
  player: soundPlayer,
  settings: () =>
    queryClient.fetchQuery(notificationSettingsQuery(api.getNotificationSettings, sync.notificationSettings)),
  recorded: recordedSound,
  show: (shown) => push.show(shown),
  mark: () => noticeMarks.enabled(true),
  hostId: () => null,
  now: () => Date.now(),
});

/** The messages on their way, as the app's runtime holds them: this host's own page, so a failed request may have arrived. */
export const coordinatorOutbox = createPageOutbox({
  stream,
  storage: () => window.sessionStorage,
  deliver: (id, row, signal) => sync.coordinators.deliver(id, row, signal),
  surelyUnsent: () => false,
});

/**
 * A story opens as a new page would, after its world is in place and the tab emptied: the reloads
 * and drafts its world says a reload left in this tab, and the versions not known yet.
 */
export function openVersions(): void {
  coordinatorOutbox.clear();
  coordinatorOutbox.start('local');
  seedTab(server);
  version.reset(server.world.pageVersions);
  versionControl.reset(server.world.connection ?? { kind: 'local' }, undefined);
  updateWatch.stop();
  updateWatch.start();
  alertPrefs.reset();
  devicePush.reset();
  pageAlerts.closeHint();
}

/** The hosted page's connection and offline shell: neither on the Mac's own page. */
export const hosted: { connection: ConnectionControl | undefined; shell: ShellUpdates | undefined } = {
  connection: undefined,
  shell: undefined,
};

/** As the app's runtime has it: the Mac's own page points at the server, the hosted page reads through the tunnel. */
export type ArtifactAccess =
  | { kind: 'url' }
  | { kind: 'tunnel'; previews: PreviewLoader; downloads: DownloadStarter; sandbox: PageSandbox | undefined };

export const artifacts: { access: ArtifactAccess } = { access: { kind: 'url' } };

/** What the browser says of the page: nothing in the stories, a test says what it likes. */
export const presence = createPagePresence();

/** As the app's runtime has it; the seconds of the restart are the story's (`updateClock`). */
export const updateWatch = new UpdateWatch({
  local: () => server.world.connection?.kind !== 'hosted',
  build: STORY_VERSIONS.build,
  gate: version,
  stream,
  presence,
  change: versionControl,
  unsaved: unsavedEdits,
  read: () => queryClient.fetchQuery({ queryKey: queryKeys.update, queryFn: api.getUpdate, staleTime: 0, retry: false }),
  lostLogin: () => false,
  flushDrafts: drafts.flush,
  reload: server.reload,
  marks: () => window.sessionStorage,
  kept: () => window.localStorage,
  clock: {
    now: () => Date.now() + updateClock.ahead,
    every: (run) => {
      updateClock.ticks.add(run);
      return () => void updateClock.ticks.delete(run);
    },
  },
});

/** A restart's clock stands still until a story moves it on, a second at a time as the page's own would. */
export const updateClock = {
  ahead: 0,
  ticks: new Set<() => void>(),
  async pass(seconds: number) {
    for (let second = 0; second < seconds; second += 1) {
      updateClock.ahead += 1000;
      for (const run of [...updateClock.ticks]) run();
      await Promise.resolve();
    }
  },
  reset() {
    updateClock.ahead = 0;
  },
};

/**
 * Whether the user is at a desktop page (lib/user-presence.ts): the window has focus and the clock runs
 * with the page's, until a test says otherwise (`ahead` moves the clock on without waiting, `focus` takes
 * the window's focus away). The page under test may not hold the real focus. Reset for each story.
 */
export const userClock = {
  ahead: 0,
  focus: true,
  now: () => Date.now() + userClock.ahead,
  focused: () => userClock.focus,
  reset() {
    userClock.ahead = 0;
    userClock.focus = true;
  },
};

/** The app's runtime starts itself in the stories: the decorators reset it for each one. */
export function startRuntime(): void {}

export function forgetHost(): void {}

/** 断开这台主机 is the hosted page's; the stories are the Mac's own page, which never offers it. */
export function disconnectHere(): Promise<DisconnectResult> {
  return Promise.reject(new Error('the stories have no hosted page to disconnect'));
}

export function loginAgain(): void {}

/** As the app's: the hosted page asks the (pretend) host for its direct address; nothing without a connection. */
export function askHost(): Promise<void> {
  return offerFromHost(hosted.connection, () => api.relayStatus());
}

/** As the app's: the push channel opens again on a replaced tunnel. */
export function tunnelReplaced(): void {
  stream.reconnect();
}

export const dock = createFormDock(() => (typeof window === 'undefined' ? undefined : window.localStorage));
