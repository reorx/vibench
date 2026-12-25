import { useMutation } from '@tanstack/react-query';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { usePushSettings } from '@/app/queries.ts';
import { alertPrefs, api, devicePush, noticeMarks, push, sync } from '@/app/runtime.ts';
import { usePasskeyVerification } from '@/features/account/PasskeyVerifySheet.tsx';
import { ApiError } from '@/lib/api/client.ts';
import type { PushSubscriptionView } from '@/lib/api/types.ts';
import { type AlertMark, alertMark, type DeviceState, deviceState, ownSubscription } from '@/lib/page-alerts.ts';
import { withPasskeyVerification } from '@/lib/passkey-verification.ts';
import { pushDeviceName, reconcile, subscriptionInput, turnOn } from '@/lib/push-support.ts';

// What this device does about notices, read and changed from the pages (kb/plans/2026-12-25-notification-sound/
// page-alerts.md, 「通知」页): the rules are lib/page-alerts.ts's and lib/push-support.ts's.

const warn = (what: string) => (error: unknown) => console.warn(what, error);

export function useAlertPrefs() {
  return useSyncExternalStore(alertPrefs.watch, () => alertPrefs.prefs);
}

function useDevicePush() {
  const state = useSyncExternalStore(devicePush.watch, () => devicePush.state);
  useEffect(() => {
    if (devicePush.state.held === undefined) void devicePush.read();
  }, []);
  return state;
}

/** How this device stands, once it is known. */
function useDeviceState() {
  const { env, held } = useDevicePush();
  const settings = usePushSettings();
  const prefs = useAlertPrefs();
  const own = ownSubscription(held, settings.data);
  // The list cannot be read: what the browser holds is all there is to go by.
  const known = settings.data ? own : settings.error && held ? { requiresReenable: false } : undefined;
  const read = held !== undefined && !settings.isPending;
  const state = deviceState(env, prefs, known);
  // What the browser refuses is known at once.
  const settled = read || !['on', 'no_push', 'gone', 'off'].includes(state);
  return { env, held, settings, prefs, own, state: settled ? state : undefined };
}

/** What a page has to say of this device's notifications, or another's; null: nothing, or not known yet. */
export function useAlertMark(): AlertMark | null {
  const { settings, prefs, own, state } = useDeviceState();
  if (state === undefined || !settings.data) return null;
  return alertMark(
    state,
    settings.data.subscriptions.filter((one) => one !== own),
    prefs,
  );
}

/** Whether this device could be notified and is not, with its page open and closed: something its user can put right. */
export function useNotNotified(): boolean {
  const { state } = useDeviceState();
  return state !== undefined && ['off', 'denied', 'no_push', 'gone'].includes(state);
}

/** What opening the page, or the last press, left to say. */
type Found = 'cleanup_failed' | undefined;

/**
 * This device on the notifications page: how it stands, and turning it on, trying it, turning it off. The server's
 * list is what counts: opened, the page drops the browser's subscription when the server no longer has it (useReconcile).
 */
export function useDeviceNotices() {
  const device = useDeviceState();
  const { env, settings, own } = device;
  const [found, setFound] = useState<Found>();
  // 在这台设备上关闭: the server's answer is the mutation's, the browser's is this.
  const [browserKept, setBrowserKept] = useState(false);
  useReconcile(device, setFound);

  // A new subscription is a new receiver of the notices: a passkey login proves its user first (decision 46). The
  // browser's subscription is made once, in the press; after the verification the same one is handed in again.
  const verification = usePasskeyVerification('开启通知');
  const enable = useMutation({
    mutationFn: ({ publicKey }: { publicKey: string; from: DeviceState }) => {
      const name = own?.name ?? pushDeviceName(env.userAgent, env.standalone, env.maxTouchPoints);
      return turnOn({
        ask: push.requestPermission,
        allowed: () => {
          alertPrefs.set({ notify: true });
          void devicePush.read();
        },
        subscribe: async () => {
          // The browser would only hand out the dead one again.
          if (own?.requiresReenable) await push.unsubscribe();
          return push.subscribe(publicKey);
        },
        handIn: (json) =>
          withPasskeyVerification(() => api.subscribePush(subscriptionInput(json, name)), verification.confirm),
        replace: () => push.unsubscribe(),
        belongsElsewhere: (error) => error instanceof ApiError && error.code === 'push_subscription_scope_mismatch',
      });
    },
    retry: false,
    onSuccess: async (done, { publicKey }) => {
      if (done.kind !== 'on') return void (await devicePush.read());
      devicePush.hold({ json: done.json, key: publicKey });
      sync.storePushSubscription(done.subscription);
      setFound(undefined);
      setBrowserKept(false);
      // Subscribing dropped whatever the browser held for the host before.
      noticeMarks.cleaned();
      await noticeMarks.enabled(true).catch(warn('could not mark notifications on'));
      if (own?.requiresReenable && own.id !== done.subscription.id)
        await api
          .removePushSubscription(own.id)
          .then(() => sync.dropPushSubscription(own.id), warn('could not remove the stopped subscription'));
      // The push service may say at once that the new one is gone already.
      void sync.refreshPushSettings();
    },
  });
  const test = useMutation({
    mutationFn: (subscriptionId: string) => api.testPushSubscription(subscriptionId),
    retry: false,
    onSuccess: (subscription) => sync.storePushSubscription(subscription),
    // The server marked it failed, or gone.
    onError: () => void sync.refreshPushSettings(),
  });
  // Off here first, so it stops at once even if the server does not answer. Whether the browser dropped its
  // subscription is its own answer, never folded into the server's.
  const close = useMutation({
    mutationFn: async (subscriptionId: string | undefined) => {
      alertPrefs.set({ notify: false });
      await noticeMarks.enabled(false).catch(warn('could not mark notifications off'));
      const kept = await push.unsubscribe().then(
        () => false,
        (error: unknown) => {
          console.warn('could not drop the push subscription', error);
          return true;
        },
      );
      setBrowserKept(kept);
      if (!kept) devicePush.hold(null);
      if (subscriptionId !== undefined) await api.removePushSubscription(subscriptionId);
    },
    retry: false,
    onSuccess: (_, subscriptionId) => subscriptionId !== undefined && sync.dropPushSubscription(subscriptionId),
  });
  const cleanup = useMutation({
    mutationFn: () => push.unsubscribe(),
    retry: false,
    onSuccess: () => {
      devicePush.hold(null);
      setFound(undefined);
      noticeMarks.cleaned();
    },
  });

  return {
    ...device,
    // The permission is given half way through: the card stays as it was pressed until all of it is done.
    state: enable.isPending ? enable.variables.from : device.state,
    enable,
    /** Presses on; nothing without the server's key. */
    turnOn: () =>
      settings.data && device.state && enable.mutate({ publicKey: settings.data.publicKey, from: device.state }),
    test,
    close,
    cleanup,
    found,
    browserKept,
    verification,
  };
}

export type DeviceNotices = ReturnType<typeof useDeviceNotices>;

/**
 * Once per opening, against a list read since the page opened (a cached one may still hold a device removed
 * meanwhile), as push-support.ts's reconcile says: a subscription the server no longer has, or one made for another
 * key, is dropped here, so a removal elsewhere holds; one turned off here is taken back again; a live one gets the
 * browser's keys again (which may have changed) and the service worker is told it is on. A subscription a disconnect
 * left is cleaned up on the way.
 */
function useReconcile(
  { held, settings, prefs }: Pick<ReturnType<typeof useDeviceState>, 'held' | 'settings' | 'prefs'>,
  setFound: (found: Found) => void,
): void {
  const done = useRef(false);
  // The mark beside the menu may have read the list a moment ago: that does not count as read since.
  useEffect(() => {
    if (settings.data) void sync.refreshPushSettings();
  }, []);
  const fresh = settings.isFetchedAfterMount && !settings.isFetching ? settings.data : undefined;
  useEffect(() => {
    if (done.current || held === undefined || !fresh) return;
    done.current = true;
    const step = reconcile(held, fresh, prefs.notify);
    switch (step.kind) {
      case 'none':
        noticeMarks.cleaned();
        return;
      case 'stopped':
        return;
      case 'drop':
        push.unsubscribe().then(
          () => {
            devicePush.hold(null);
            noticeMarks.cleaned();
          },
          (error: unknown) => {
            console.warn('could not drop the push subscription', error);
            if (noticeMarks.cleanupPending()) setFound('cleanup_failed');
          },
        );
        return;
      case 'close':
        push.unsubscribe().then(() => devicePush.hold(null), warn('could not drop the push subscription'));
        api
          .removePushSubscription(step.device.id)
          .then(() => sync.dropPushSubscription(step.device.id), warn('could not remove the subscription turned off'));
        return;
      case 'keep':
        noticeMarks.cleaned();
        void noticeMarks.enabled(true).catch(warn('could not mark notifications on'));
        handInAgain(held!.json, step.device);
    }
  }, [held, fresh, prefs.notify, setFound]);
}

/**
 * Handed in under another login (409 push_subscription_scope_mismatch): it still gets them as it is. Never a
 * verification here (no press to open the passkey sheet in): the host does not ask one for a subscription it has, so a
 * 403 passkey_verification_required only means it dropped this one meanwhile.
 */
function handInAgain(json: PushSubscriptionJSON, device: PushSubscriptionView): void {
  Promise.resolve()
    .then(() => api.subscribePush(subscriptionInput(json, device.name)))
    .then(
      (subscription) => sync.storePushSubscription(subscription),
      warn('could not hand the server the push keys again'),
    );
}
