import { DEFAULT_SOUNDS } from '@vibench/connection/notification-sounds';
import type { ApiClient } from '@/lib/api/client.ts';
import type { CustomSoundView, NotificationPreferences, PushEvent } from '@/lib/api/types.ts';
import type { DevicePush } from '@/lib/device-push.ts';
import type { NoticeSound } from '@/lib/notification-settings.ts';
import { type AlertPrefStore, alertFor, canNotify, createSeenKeys } from '@/lib/page-alerts.ts';
import { type NoticeDisplay, pageNotice } from '@/lib/push-notice.ts';
import type { PushStream } from '@/lib/stream.ts';
import type { Samples } from '@/lib/sound-edit.ts';
import type { Playable, SoundPlayer } from './sound-player.ts';

// An open page shows a Coordinator's notice by itself, with its sound, instead of a Web Push
// (kb/plans/2026-12-25-notification-sound/page-alerts.md). One page of a browser does it: the one that holds the lock.
// It says so to the server on its push channel, and claims each notice before it shows it.

/** All pages of this origin in one browser ask for this one. */
const LOCK = 'vibench:alerter';
/** How long a notice waits for a recorded sound this page has not played yet. */
const FETCH_LIMIT_MS = 3000;

export interface PageAlertsOptions {
  /** Undefined in a browser without Web Locks: then every page alerts. */
  locks: Pick<LockManager, 'request'> | undefined;
  stream: Pick<PushStream, 'connectionId' | 'watch'>;
  api: Pick<ApiClient, 'declareAlerts' | 'claimAlert'>;
  device: Pick<DevicePush, 'state' | 'watch' | 'read'>;
  prefs: Pick<AlertPrefStore, 'prefs' | 'watch' | 'set'>;
  player: Pick<SoundPlayer, 'state' | 'play'>;
  /** Which sound each type has, for the whole account: read once, then kept in step (lib/notification-settings.ts). */
  settings: () => Promise<NotificationPreferences>;
  /** A recorded sound, from the server the first time. */
  recorded: (sound: CustomSoundView) => Promise<Samples>;
  show: (shown: NoticeDisplay) => Promise<void>;
  /** The service worker takes a click on what the page showed as on its own notifications (runtime.ts, noticeMarks). */
  mark: () => Promise<void>;
  /** The host a hosted page is paired with; null on the Mac's own page. */
  hostId: () => string | null;
  now: () => number;
}

type NoticeEvent = Extract<PushEvent, { type: 'notice' }>;

/** This page's turn to alert, from asking for the lock until its push channel is gone. */
interface Turn {
  mine: boolean;
  end: () => void;
}

export class PageAlerts {
  /** The page says where the first sound came from, until that is closed. */
  hint = false;

  private readonly options: PageAlertsOptions;
  private readonly watchers = new Set<() => void>();
  private readonly unseen = createSeenKeys();
  private turn: Turn | undefined;
  /** What the server was last told, and whether it took it. */
  private declared: { what: string; done: Promise<boolean> } | undefined;

  constructor(options: PageAlertsOptions) {
    this.options = options;
  }

  start(): void {
    const { stream, device, prefs } = this.options;
    stream.watch(() => this.channelChanged());
    device.watch(() => this.declare());
    prefs.watch(() => this.declare());
    void device.read();
    this.channelChanged();
  }

  /** For useSyncExternalStore: `hint` changed. */
  watch = (watcher: () => void): (() => void) => {
    this.watchers.add(watcher);
    return () => void this.watchers.delete(watcher);
  };

  closeHint = (): void => this.setHint(false);

  /** A notice came over the push channel. */
  async told({ key, notice }: NoticeEvent): Promise<void> {
    if (!this.turn?.mine || !this.unseen(key)) return;
    const { api, device, prefs, player, stream } = this.options;
    // The permission may have been taken back in the browser's settings: nothing says so.
    const [settings] = await Promise.all([this.settings(), device.read()]);
    this.declare();
    const declared = await this.declared?.done;
    const streamId = stream.connectionId;
    if (!declared || streamId === undefined) return;
    const means = { notifies: canNotify(device.state.env), sounds: player.state === 'ready' };
    const alert = alertFor(notice.event, settings, prefs.prefs, means);
    if (!alert || !(await api.claimAlert(streamId, key)).show) return;
    const heard = alert.sound ? this.play(alert.sound, notice.event) : Promise.resolve(false);
    const shown = alert.notify ? pageNotice(notice, this.options.hostId(), this.options.now()) : null;
    if (shown) await this.options.show(shown);
    if (!(await heard) || prefs.prefs.hintSeen) return;
    prefs.set({ hintSeen: true });
    this.setHint(true);
  }

  /** Only a page that is told of notices may hold the lock: one that waits for a reload would keep the others quiet. */
  private channelChanged(): void {
    if (this.options.stream.connectionId === undefined) {
      this.turn?.end();
      this.turn = undefined;
      this.declared = undefined;
      return;
    }
    if (!this.turn) this.takeTurn();
    this.declare();
  }

  private takeTurn(): void {
    const { locks } = this.options;
    let end = () => {};
    const ended = new Promise<void>((resolve) => {
      end = resolve;
    });
    const turn: Turn = { mine: false, end };
    this.turn = turn;
    const begin = () => {
      turn.mine = true;
      if (this.turn === turn) this.declare();
      // Here before the first notice.
      void this.settings();
      return ended;
    };
    if (!locks) void begin();
    else locks.request(LOCK, begin).catch((error: unknown) => console.warn('could not take the turn to alert', error));
  }

  /** Undefined when they cannot be read: every type then has its default sound. */
  private settings(): Promise<NotificationPreferences | undefined> {
    return this.options.settings().catch((error: unknown) => {
      console.warn('could not read the notification settings', error);
      return undefined;
    });
  }

  /** A built-in one at once. */
  private play(sound: NoticeSound, event: NoticeEvent['notice']['event']): Promise<boolean> {
    const { player, prefs } = this.options;
    const { volume } = prefs.prefs;
    if (typeof sound === 'string') return player.play(sound, volume);
    return this.fetched(sound, event).then((playable) => player.play(playable, volume));
  }

  /** A recorded sound that cannot be had, or not soon, is the type's default: a notice is never silent for that. */
  private async fetched(sound: CustomSoundView, event: NoticeEvent['notice']['event']): Promise<Playable> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`not there within ${FETCH_LIMIT_MS} ms`)), FETCH_LIMIT_MS);
    });
    return Promise.race([this.options.recorded(sound), late])
      .catch((error: unknown) => {
        console.warn('could not get a recorded sound', error);
        return DEFAULT_SOUNDS[event];
      })
      .finally(() => clearTimeout(timer));
  }

  /** Tells the server what this page does from now on, when that is not what it was last told. */
  private declare(): void {
    const { stream, device, prefs, api, mark } = this.options;
    const streamId = stream.connectionId;
    const { env, held } = device.state;
    if (!this.turn?.mine || streamId === undefined || held === undefined) return;
    const input = { notifies: prefs.prefs.notify && canNotify(env), endpoint: held?.json.endpoint ?? null };
    const what = JSON.stringify([streamId, input]);
    if (this.declared?.what === what) return;
    // One after another: the last word must be the one the server keeps.
    const before = this.declared?.done ?? Promise.resolve(true);
    const declared = {
      what,
      done: before
        .then(() => (input.notifies ? mark() : undefined))
        .then(() => api.declareAlerts(streamId, input))
        .then(
          () => true,
          (error: unknown) => {
            console.warn('could not register the page for notices', error);
            // Said again with the next notice, or the next change.
            if (this.declared === declared) this.declared = undefined;
            return false;
          },
        ),
    };
    this.declared = declared;
  }

  private setHint(hint: boolean): void {
    if (this.hint === hint) return;
    this.hint = hint;
    for (const watcher of this.watchers) watcher();
  }
}
