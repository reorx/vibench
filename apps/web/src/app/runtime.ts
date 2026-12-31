import { attachmentName, uniqueAttachmentName } from '@vibench/connection/attachments';
import { uploads } from '@/features/attachments/uploads.ts';
import { photoToSend, measure } from '@/lib/photo.ts';
import { createFormDock } from '@/features/form-dock/dock-store.ts';
import { createKeptDraftStore } from '@/lib/coordinator-draft.ts';
import { onlineManager, QueryCache, QueryClient } from '@tanstack/react-query';
import { ApiError, createApiClient, retryQuery } from '@/lib/api/client.ts';
import { loginPathFor, LOGIN_PATH } from '@/lib/auth-redirect.ts';
import { onlineWhileVersionsAllow } from '@/lib/connection/online.ts';
import { keepDataOnVersionError } from '@/lib/connection/queries.ts';
import { createReloadDrafts } from '@/lib/connection/reload-drafts.ts';
import { VersionControl } from '@/lib/connection/version-control.ts';
import { VersionGate } from '@/lib/connection/version-gate.ts';
import type { WebAuthn } from '@/lib/passkey.ts';
import { followNotice, type NoticeMessage } from '@/lib/notice-intent.ts';
import { createDevicePush, onReturn } from '@/lib/device-push.ts';
import { notificationSettingsQuery } from '@/lib/notification-settings.ts';
import { createAlertPrefs } from '@/lib/page-alerts.ts';
import { LOCAL_OWNER } from '@/lib/push-notice.ts';
import { isIos } from '@/lib/push-support.ts';
import { watchNoticeReturn } from './notice-return.ts';
import { createPushClient, type NoticeMarks } from '@/lib/push-client.ts';
import { createPictureStore } from '@/lib/comment-pictures.ts';
import { createCommentSender } from '@/lib/comment-sending.ts';
import { createFlagReports } from '@/lib/coordinator-flag-reports.ts';
import { createAnnotationDrafts } from '@/lib/coordinator-annotations.ts';
import { createAnswerStore } from '@/lib/coordinator-answer-draft.ts';
import { localId } from '@/lib/local-id.ts';
import { createPermissionAsksStore } from '@/lib/permissions.ts';
import { clearQuestionDrafts } from '@/lib/question-draft.ts';
import type { ShellUpdates } from '@/lib/shell-update.ts';
import { type DisconnectResult, disconnectHost, pushCleaned, pushCleanupPending } from '@/lib/tunnel/disconnect.ts';
import { offerFromHost } from './direct-path.ts';
import { appInstall } from './install-prompt.ts';
import { createPageOutbox, pageConnection } from './outbox.ts';
import { PageAlerts } from './page-alerts.ts';
import { customSoundQuery } from './custom-sounds.ts';
import { browserMicrophone } from './recorder.ts';
import { createSoundPlayer } from './sound-player.ts';
import { browserWebAuthn } from './webauthn.ts';
import { queryKeys } from '@/lib/query-keys.ts';
import { createPagePresence, followPage } from '@/lib/page-presence.ts';
import type { PresenceClock } from '@/lib/user-presence.ts';
import { type EventSourceLike, PushStream } from '@/lib/stream.ts';
import { ServerSync } from '@/lib/sync.ts';
import { createUnsavedEdits } from '@/lib/unsaved-edits.ts';
import { createUpdateMarks } from '@/lib/update-marks.ts';
import { UpdateWatch } from '@/lib/update-watch.ts';
import { recordSwitch, TrafficRecorder } from '@/lib/traffic-recorder.ts';
import { observeInteractions, operations } from '@/lib/page-operations.ts';
import { browserSigns } from '@/lib/page-timing.ts';
import type { ConnectionControl } from '@/lib/tunnel/connection.ts';
import { type DownloadStarter, Downloads } from '@/lib/tunnel/download.ts';
import { type PageSandbox, pageSandbox } from '@/lib/page-sandbox.ts';
import { PreviewLoader } from '@/lib/tunnel/preview.ts';
import { svgThumbnail } from '@/lib/tunnel/svg-thumbnail.ts';
import type { PairingStore } from '@/lib/tunnel/store.ts';
import { WEB_BUILD } from '@/lib/web-build.ts';
import { incidents } from '@/lib/diagnostics.ts';
import { followLogin, followOtherTabs } from './feedback-session.ts';
import { firstPage, startFirstReads } from './first-reads.ts';

// The long-lived objects of the app. Created once, outside React, without touching the network:
// `startRuntime` starts them, once the page knows how it reaches the server (the Mac's own origin,
// or the hosted page's tunnel to its paired host; kb/plans/2026-10-29-hosted-pwa-relay/tunnel.md「Web 连接、凭据
// 和错误语义」). The hosted page imports this module only after it found a pairing.

interface Navigator {
  navigate(to: string, options?: { replace?: boolean }): unknown;
  state: { location: { pathname: string; search: string } };
}

/** Set by the router module once the router exists. */
export const routerRef: { current: Navigator | undefined } = { current: undefined };

export const queryClient = new QueryClient({
  // A read refused on the versions keeps what it held (connection/queries.ts).
  queryCache: new QueryCache({ onError: keepDataOnVersionError }),
  defaultOptions: {
    // A 4xx or a version error will not get better by asking again.
    queries: { staleTime: 10_000, retry: retryQuery },
    // A write goes out now or fails: never held back to go out later by itself (offline, or while the versions differ).
    mutations: { networkMode: 'always' },
  },
});

/** Reaching for this tab's storage can itself be refused. */
function tabStorage(): Storage | undefined {
  try {
    return window.sessionStorage;
  } catch {
    return undefined;
  }
}

/** How requests and the push channel reach the server: the browser's own, until startRuntime says otherwise. */
interface Transport {
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
  createEventSource: (url: string) => EventSourceLike;
}

export const createEventSource = (url: string): EventSourceLike => transport.createEventSource(url);

let transport: Transport = {
  fetch: (input, init) => globalThis.fetch(input, init),
  createEventSource: (url) => new EventSource(url),
};

/**
 * The hosted page's connection to its host, for what the page shows about it, and its offline shell's
 * new versions (lib/shell-update.ts); undefined on the Mac's own page.
 */
export const hosted: { connection: ConnectionControl | undefined; shell: ShellUpdates | undefined } = {
  connection: undefined,
  shell: undefined,
};

/**
 * How the page gets at an artifact's bytes. url: the Mac's own page points <img>, <iframe> and
 * <a download> at the server. tunnel: the hosted page reads them through the tunnel, previews
 * within limits and downloads through the service worker (kb/plans/2026-10-29-hosted-pwa-relay/tunnel.md「产物
 * 读取与下载」); its HTML runs on the build's sandbox site, or without one in a frame that runs nothing.
 */
export type ArtifactAccess =
  | { kind: 'url' }
  | { kind: 'tunnel'; previews: PreviewLoader; downloads: DownloadStarter; sandbox: PageSandbox | undefined };

export const artifacts: { access: ArtifactAccess } = { access: { kind: 'url' } };

/**
 * What the page sends and receives, for measuring it (lib/traffic-recorder.ts): off unless the
 * address said `?vibench-record=on` once in this browser; turned on in `startRuntime`. Around the
 * transport, so the hosted page's requests through the tunnel count the same way.
 */
export const recorder = new TrafficRecorder();

/**
 * The API and tunnel versions this page and the server must share (connection/version-gate.ts):
 * every request and the push channel go through it, and it asks the server once the page starts.
 * Wrapped around the transport, so the hosted page's tunnel is checked the same way.
 */
export const version = new VersionGate({
  fetch: (input, init) =>
    input === '/api/perf/page' ? transport.fetch(input, init) : recorder.fetch(transport.fetch, input, init),
});

/** What the user wrote and has not sent, written down just before a reload or full-page navigation. */
export const drafts = createReloadDrafts(typeof window === 'undefined' ? undefined : tabStorage(), () =>
  ['mismatch', 'unreadable'].includes(version.state.status),
);

/** What the user is writing to each Coordinator's Router: it outlives the pages. */
export const coordinatorDrafts = createKeptDraftStore(drafts);

/** The answer panel's drafts, in this tab's storage, and the submissions on their way. */
export const answerDrafts = createAnswerStore(tabStorage);

/** The bytes of the pictures of those, in this browser's IndexedDB. */
export const draftPictures = createPictureStore({ idb: () => globalThis.indexedDB });

/** Annotations on Artifacts not sent yet, in this browser's storage by host. */
export const annotationDrafts = createAnnotationDrafts(localStorageOf, draftPictures);

/** Sends what was done with files, their pictures first, in one message of the user's to the Router. */
export const sendReview = createCommentSender({
  read: (id, { id: picture, from }) => (from ? api.readCoordinatorFile(id, from.file) : draftPictures.read(picture)),
  upload: (picture, meta, taken) => {
    const source = new File([picture], meta.name, { type: picture.type });
    const ready = hosted.connection ? photoToSend(source) : Promise.resolve({ file: source });
    return uploads.run(localId(), async (signal) => {
      const { file } = await ready;
      const name = uniqueAttachmentName(attachmentName(file.name), [...taken]);
      const size = file === source ? meta : await measure(file);
      return api.uploadAttachment(file, { ...size, name }, { signal });
    });
  },
  say: (id, attachments, target) => sync.coordinators.send(id, '', attachments, target),
  newId: localId,
});

/** The notes on Flags reported as handled, until they are sent: with the page. */
export const flagReports = createFlagReports({
  say: (id, n, note, sendId, action) => sync.coordinators.reportFlag(id, n, note, sendId, action),
  newId: localId,
});

/** Per-device macOS permission waiting state; outlives remounts across breakpoints/steps (R9). */
export const permissionAsks = createPermissionAsksStore();

/** How long the answer panel says its group was cancelled before it closes. */
const CANCELLED_SHOWN_MS = 4000;

/** Runs `run` once that has passed; returns what calls it off. The stories hold it instead. */
export function afterCancelled(run: () => void): () => void {
  const timer = setTimeout(run, CANCELLED_SHOWN_MS);
  return () => clearTimeout(timer);
}

/** What a reload of the page would lose: whatever holds one says so (app/use-unsaved-edit.ts). */
export const unsavedEdits = createUnsavedEdits();

/** What this browser answered and saw of updates. */
export const updateMarks = createUpdateMarks(localStorageOf);

/** What the page does about the versions: this page is the Mac's own, so it asks the user to reload. */
export const versionControl = new VersionControl(version, {
  mode: { kind: 'local' },
  reloader: {
    marks: typeof window === 'undefined' ? undefined : tabStorage(),
    build: WEB_BUILD.build,
    flushDrafts: drafts.flush,
    unsaved: unsavedEdits,
    reload: () => window.location.reload(),
  },
});

export const api = createApiClient({
  measure: operations.request,
  fetch: version.fetch,
  observeFailure: incidents.observeFailure,
  onUnauthorized: () => loginAgain(),
  sessionGeneration: (): number => sync.deck.epoch,
});

// The versions are equal again (the server was put back): what failed meanwhile is read again.
version.onRecover(() => void queryClient.invalidateQueries());

export const sync = new ServerSync(queryClient, api);
/** The system's passkey sheet (Face ID on an iPhone). The pages use nothing else of WebAuthn. */
export const webauthn: WebAuthn = browserWebAuthn;

/** This browser's Web Push: the service worker, its subscription and the permission. */
export const push = createPushClient();

/** What the browser allows and holds of it now, one answer for the whole page. */
export const devicePush = createDevicePush(push, onReturn);

/** How this browser alerts: its sound and volume, whether the notifications were turned off here. */
export const alertPrefs = createAlertPrefs(localStorageOf);

export const soundPlayer = createSoundPlayer();
export const microphone = browserMicrophone();

/** A sound the user recorded, fetched the first time it is needed. */
export const recordedSound = ({ id }: { id: string }) =>
  queryClient.fetchQuery(customSoundQuery(id, api.readNotificationSound));

/** Installing this page as an App; the entries started listening before this module loaded (install-prompt.ts). */
export { appInstall };

/** The hosted page's pairing slot, where its notifications' public record is (lib/tunnel/store.ts). */
let pairingStore: PairingStore | undefined;

/**
 * What the page tells the service worker about this device's notifications, and the mark a
 * disconnect left: the hosted page's, for its pairing of now; nothing on the Mac's own page.
 */
export const noticeMarks: NoticeMarks = {
  enabled: async (on) => {
    const generation = hosted.connection?.generation;
    if (!pairingStore || generation === undefined) return;
    await pairingStore.setNotifications(generation, on);
  },
  cleanupPending: () => pairingStore !== undefined && pushCleanupPending(localStorageOf()),
  cleaned: () => pushCleaned(localStorageOf()),
};

export const stream = new PushStream({
  createEventSource: (url) => {
    recorder.connection();
    return transport.createEventSource(url);
  },
  gate: version,
  onEvent: (event) => (event.type === 'notice' ? tellPage(event) : sync.applyPush(event)),
  onInterruption: () => {
    incidents.push(false);
    operations.begin('reconnect');
  },
  onMessage: (data) => recorder.message(data),
  changeSessions: (streamId, sessionIds) => api.changeStreamSessions(streamId, sessionIds),
  onReady: (sessionIds) => {
    incidents.push(true);
    operations.connected();
    sync.afterReady(sessionIds).then(
      () => operations.drawn('reconnect'),
      (error: unknown) => console.warn('could not catch up after reconnecting', error),
    );
  },
  onSubscribed: (sessionIds) => {
    sync
      .afterSubscribed(sessionIds)
      .catch((error: unknown) => console.warn('could not catch up after subscribing', error));
  },
  // The stream cannot tell a lost login from a server that is down; asking /me can.
  onGaveUp: () => void api.me().catch(() => undefined),
});

/** This page showing a Coordinator's notices by itself, with their sound (app/page-alerts.ts). */
export const pageAlerts = new PageAlerts({
  locks: typeof navigator === 'undefined' ? undefined : navigator.locks,
  stream,
  api,
  device: devicePush,
  prefs: alertPrefs,
  player: soundPlayer,
  settings: () =>
    queryClient.fetchQuery(notificationSettingsQuery(api.getNotificationSettings, sync.notificationSettings)),
  recorded: recordedSound,
  show: (shown) => push.show(shown),
  mark: () =>
    noticeMarks.enabled(true).catch((error: unknown) => console.warn('could not mark notifications on', error)),
  hostId: () => hosted.connection?.hostId ?? null,
  now: () => Date.now(),
});

function tellPage(event: Parameters<PageAlerts['told']>[0]): void {
  pageAlerts.told(event).catch((error: unknown) => console.warn('could not show a notice', error));
}

/** The messages on their way to a Coordinator or a Worker: they outlive the pages, and a reload. */
export const coordinatorOutbox = createPageOutbox({
  stream,
  storage: tabStorage,
  deliver: (id, row, signal) => sync.coordinators.deliver(id, row, signal),
  // The browser says no more than that a request failed; the tunnel knows what it never handed over.
  surelyUnsent: (error) =>
    hosted.connection !== undefined && error instanceof ApiError && error.code === 'network_error',
});

/**
 * The hosted page asks its host for its direct address and hands it to the connection
 * (app/direct-path.ts): once logged in (AppLayout; the route needs the login) and each time the
 * connection page opens. Nothing on the Mac's own page.
 */
export function askHost(): Promise<void> {
  return offerFromHost(hosted.connection, () => api.relayStatus());
}

/**
 * The hosted page's tunnel was replaced while connected (a probe that worked, a switch): the push
 * channel opens again on the new one at once, within its two seconds, so nothing is said; the old
 * tunnel closes as soon as its stream is cancelled.
 */
export function tunnelReplaced(): void {
  stream.reconnect();
}

/** What the browser says of the page, for the connection notices; followed from `startRuntime`. */
export const presence = createPagePresence();

/** The page through a restart of Vibench for an update; started with the host, in `startRuntime`. */
export const updateWatch = new UpdateWatch({
  local: () => hosted.connection === undefined,
  build: WEB_BUILD.build,
  gate: version,
  stream,
  presence,
  change: versionControl,
  unsaved: unsavedEdits,
  read: () => queryClient.fetchQuery({ queryKey: queryKeys.update, queryFn: api.getUpdate, staleTime: 0, retry: false }),
  lostLogin: (error) => error instanceof ApiError && error.status === 401,
  flushDrafts: drafts.flush,
  reload: () => window.location.reload(),
  marks: tabStorage,
  kept: localStorageOf,
  clock: {
    now: () => Date.now(),
    every: (run, ms) => {
      const timer = setInterval(run, ms);
      return () => clearInterval(timer);
    },
  },
});

/** The clock and the window's focus that say whether the user is at a desktop page (lib/user-presence.ts). */
export const userClock: PresenceClock = { now: () => Date.now(), focused: () => document.hasFocus() };
let started = false;

/** How the page reaches the server: the Mac's own origin, or the hosted page's tunnel to its host. */
export type RuntimeMode =
  | { kind: 'local' }
  | {
      kind: 'hosted';
      connection: ConnectionControl & Transport;
      store: PairingStore;
      relayOrigin: string;
      hostId: string;
      /** The offline shell's new versions, followed since the page opened (src/hosted/main.tsx). */
      shell?: ShellUpdates;
    };

/**
 * Starts the app's objects: the service worker, the version check, the page's listeners, and what the
 * page at this address asks first (first-reads.ts), without waiting for one another. The hosted page
 * passes its tunnel: requests and the push channel go through it, a version difference
 * it confirms may reload the page once (into the offline shell's new build, once it has one), and
 * coming back to the foreground shakes hands again. A reload into the shell's new build hands the
 * drafts over as one the versions ask for does.
 */
export function startRuntime(mode: RuntimeMode = { kind: 'local' }): void {
  if (started || typeof window === 'undefined') return;
  started = true;
  followLogin(queryClient);
  followOtherTabs();
  if (recordSwitch(window.location.search, localStorageOf())) {
    recorder.turn(true);
    sync.coordinators.observe(recorder);
  }
  sync.deck.setHost(mode.kind === 'hosted' ? 'host:' + mode.hostId : 'local');
  dock.start(mode.kind === 'hosted' ? `host:${mode.hostId}` : 'local');
  annotationDrafts.start(mode.kind === 'hosted' ? `host:${mode.hostId}` : 'local');
  uploads.connect(pageConnection(stream));
  coordinatorOutbox.start(mode.kind === 'hosted' ? `host:${mode.hostId}` : 'local');
  window.addEventListener('storage', updateMarks.follow);
  window.addEventListener('storage', alertPrefs.follow);
  const connection = mode.kind === 'hosted' ? mode.connection : undefined;
  operations.start({
    key: 'vibench.perf.v1.' + (mode.kind === 'hosted' ? mode.hostId : 'local'),
    storage: localStorageOf(),
    busy: () => uploads.busy || !!connection?.busy || version.state.status !== 'equal',
    painted: browserSigns.painted,
    excluded: () => window.location.pathname === LOGIN_PATH || connection?.state.status === 'unpaired',
    send: api.reportPerformance,
  });
  incidents.onReset(() => operations.login(incidents.active));
  operations.opening();
  operations.visibility(browserSigns.hidden());
  browserSigns.visibility(() => operations.visibility(browserSigns.hidden()));
  window.addEventListener('pagehide', () => operations.visibility(true));
  window.addEventListener('pageshow', () => operations.visibility(browserSigns.hidden()));
  window.addEventListener('error', (event) => operations.error(event.error));
  window.addEventListener('unhandledrejection', (event) => operations.error(event.reason));
  observeInteractions(operations);
  if (mode.kind === 'hosted') {
    transport = mode.connection;
    // Its versions come with the tunnel, which every request waits for anyway.
    version.readsAhead = false;
    hosted.connection = mode.connection;
    mode.connection.watch(() => incidents.connection(mode.connection.state.status));
    hosted.shell = mode.shell;
    mode.shell?.useReloader({ flushDrafts: drafts.flush, reload: () => window.location.reload() });
    pairingStore = mode.store;
    versionControl.reset(
      { kind: 'hosted', relayOrigin: mode.relayOrigin, hostId: mode.hostId, trusted: true },
      mode.shell,
    );
    const downloads = new Downloads({
      worker: () => navigator.serviceWorker?.controller,
      navigate: openPlainly,
      open: (url, signal) => version.fetch(url, { signal }),
      generation: () => mode.connection.generation,
    });
    artifacts.access = {
      kind: 'tunnel',
      previews: new PreviewLoader({
        fetch: version.fetch,
        createObjectURL: (blob) => URL.createObjectURL(blob),
        revokeObjectURL: (url) => URL.revokeObjectURL(url),
        rasterize: svgThumbnail,
      }),
      downloads,
      sandbox: pageSandbox(WEB_BUILD.sandboxOrigin),
    };
    // A download needs this page to feed it: it ends with the page (WebKit would leave it hanging).
    window.addEventListener('pagehide', () => downloads.abortAll());
  }

  // The service worker shows the notifications. A click on one while a page is open tells the page its
  // entry, which the page checks against its pairing again; without a page the worker opens the entry itself.
  if ('serviceWorker' in navigator) {
    push.register().catch((error: unknown) => console.warn('could not register the service worker', error));
    push.onNotice((message) => void openNotice(message));
    const env = push.environment();
    if (env.standalone && isIos(env.userAgent, env.maxTouchPoints) && env.hasNotification) {
      watchNoticeReturn({
        stream,
        api,
        owner: async () => {
          if (Notification.permission !== 'granted') return null;
          if (mode.kind === 'local') return LOCAL_OWNER;
          const owner = await mode.store.noticeOwner();
          return owner?.activeHostId === mode.hostId && owner.generation === mode.connection.generation ? owner : null;
        },
        endpoint: async () => (await push.current())?.json.endpoint,
        notifications: async () => (await navigator.serviceWorker.ready).getNotifications(),
        open: (entry) => routerRef.current?.navigate(entry),
      });
    }
  }

  updateWatch.start(mode.kind === 'hosted' ? `host:${mode.hostId}` : 'local');
  // While the versions differ, reads pause with what they hold (connection/online.ts).
  onlineManager.setEventListener((setOnline) => onlineWhileVersionsAllow(version, setOnline));
  void version.check();
  // As usePhone has it: a page wrongly guessed only reads what it does not show.
  const phone = !window.matchMedia('(min-width: 768px)').matches;
  startFirstReads(firstPage(window.location, phone), phone, { queryClient, api, sync, stream });
  followPage({
    window,
    document,
    presence,
    stream,
    connection,
    checkVersion: () => version.check(),
    // Back after the tunnel was down: what changed meanwhile, and what a write with an unknown outcome did, is read again.
    onBack: () => void queryClient.invalidateQueries(),
  });
  soundPlayer.start(window);
  pageAlerts.start();
  // Even with matching versions Safari can replace the whole page when a notification opens.
  window.addEventListener('pagehide', drafts.flush);

  // For looking at the push channel and the versions from the browser console while developing.
  if (import.meta.env.DEV) {
    (window as unknown as { vibench: unknown }).vibench = { stream, queryClient, version, connection };
  }
}

/**
 * A notification clicked while this page was open (lib/notice-intent.ts): its entry only while
 * IndexedDB and this tab still have the pairing the service worker read; the home page otherwise.
 * The entry's page checks the host, the version and the login again.
 */
async function openNotice(message: NoticeMessage | 'old'): Promise<void> {
  const stored = pairingStore ? await pairingStore.generation().catch(() => undefined) : 0;
  const page = hosted.connection ? hosted.connection.generation : 0;
  void routerRef.current?.navigate(followNotice(message, { stored, page }));
}

/**
 * The hosted page's pairing changed under it (this tab or another disconnected): nothing of the old
 * host stays — queries, unsent answers, the drafts a reload would hand over, the push channel,
 * downloads, and the address (an Issue of the old host is not where the next pairing starts).
 */
export function forgetHost(): void {
  incidents.reset(false);
  if (artifacts.access.kind === 'tunnel') artifacts.access.downloads.abortAll();
  stream.stop();
  // Before the cache goes: what a Coordinator's page left waiting to be sent was meant for the old host.
  sync.coordinators.forget();
  sync.deck.forget();
  void queryClient.cancelQueries();
  queryClient.clear();
  queryClient.getMutationCache().clear();
  drafts.clear();
  coordinatorDrafts.clear();
  uploads.clear();
  coordinatorOutbox.clear();
  annotationDrafts.clear();
  flagReports.clear();
  dock.clear();
  clearQuestionDrafts(tabStorage());
  answerDrafts.clearAll();
  permissionAsks.clear();
  updateWatch.forget();
  window.history.replaceState(null, '', '/');
}

/**
 * 断开这台主机 on the hosted page (lib/tunnel/disconnect.ts): new business stops, this device's
 * notifications go on the host as far as three seconds allow and in the browser, the pairing and
 * login are forgotten here and in the other tabs, and so is everything the page held of the host.
 */
export function disconnectHere(): Promise<DisconnectResult> {
  const connection = hosted.connection!;
  return disconnectHost({
    freeze: () => {
      incidents.reset(false);
      stream.stop();
      void queryClient.cancelQueries();
      if (artifacts.access.kind === 'tunnel') artifacts.access.downloads.abortAll();
    },
    subscriptionId: async () => {
      const endpoint = (await push.current())?.json.endpoint;
      if (!endpoint) return null;
      const { subscriptions } = await api.pushSettings();
      return subscriptions.find((subscription) => subscription.endpoint === endpoint)?.id ?? null;
    },
    removeSubscription: (id) => api.removePushSubscription(id),
    unsubscribe: () => push.unsubscribe(),
    endLogin: async () => (await connection.logout()).host,
    forget: () => connection.disconnect(),
    halt: () => connection.close('disconnect_failed'),
    clear: forgetHost,
    marks: localStorageOf(),
  });
}

/** This origin's localStorage, when reaching for it is allowed. */
function localStorageOf(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

/** The login is gone: stop pushing and go to the login page, remembering where the user was. */
export function loginAgain(): void {
  incidents.reset(false);
  stream.stop();
  sync.coordinators.forget();
  queryClient.removeQueries({ queryKey: queryKeys.me });
  const router = routerRef.current;
  if (!router) return;
  const { location } = router.state;
  if (location.pathname === LOGIN_PATH) return;
  void router.navigate(loginPathFor(location), { replace: true });
}

/** Opens an address as a plain navigation: the download's, which an <a download> would take past the service worker. */
function openPlainly(url: string): void {
  const link = document.createElement('a');
  link.href = url;
  link.rel = 'noopener';
  document.body.append(link);
  link.click();
  link.remove();
}

export const dock = createFormDock(() => (typeof window === 'undefined' ? undefined : window.localStorage));
