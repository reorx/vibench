import { PROBE_PATH } from '@/lib/hosted-shell.ts';
import {
  authenticatorFlags,
  base64url,
  checkClientData,
  type CreatedPasskey,
  creationOptions,
  type ProbeEnvironment,
  type ProbePermission,
  type PushOutcome,
  pushServiceHost,
  readClientData,
  requestOptions,
  type UsedPasskey,
  verifyAssertion,
} from '@/lib/probe.ts';
import { inAppWindow } from '@/lib/app-window.ts';

// The probe page's browser (lib/probe.ts says what it means): WebAuthn on this domain, this page's
// own service worker and push subscription, the clipboard. Nothing goes to a server: the challenge
// is made here, and the only connection outside the page is the push service's, made by the browser
// itself when it subscribes.

export interface ProbeBrowser {
  environment(): ProbeEnvironment;
  /** Face ID, Touch ID or the like; null when the browser cannot tell. */
  platformAuthenticator(): Promise<boolean | null>;
  createPasskey(): Promise<CreatedPasskey>;
  /** Logs in with `created`, or with whichever of the domain's passkeys the system offers. */
  usePasskey(created: CreatedPasskey | undefined): Promise<UsedPasskey>;
  /**
   * Registers the service worker and makes the subscription's key ahead of the press, so that the
   * press goes straight to subscribing (Safari asks for the permission only within it). Says the
   * push service of a subscription this browser has already, which the probe leaves alone.
   */
  preparePush(): Promise<{ existing: string | null }>;
  /** Asks for the permission and subscribes once with the page's own key, then unsubscribes. */
  subscribePush(): Promise<PushOutcome>;
  permission(): ProbePermission;
  copy(text: string): Promise<void>;
}

const randomBytes = (length: number) => crypto.getRandomValues(new Uint8Array(length));

/** How long the service worker and the existing subscription may take before the page says so. */
const PREPARE_MS = 10_000;

/**
 * A browser that never answers (Playwright's WebKit never settles getSubscription) gets a TimeoutError,
 * so that the page says why it cannot subscribe instead of leaving the button grey.
 */
function withinTime<T>(ms: number, work: () => Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new DOMException(`${ms / 1000} 秒内没有回答`, 'TimeoutError')), ms);
    work().then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/** A VAPID key made in the page: its private half is never used, so nothing can be pushed to it. */
async function newVapidKey(): Promise<Uint8Array<ArrayBuffer>> {
  const keys = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
  ])) as CryptoKeyPair;
  return new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey));
}

export function browserProbe(): ProbeBrowser {
  let vapidKey: Promise<Uint8Array<ArrayBuffer>> | undefined;
  const pushKey = () => (vapidKey ??= newVapidKey());
  return {
    environment: () => ({
      origin: window.location.origin,
      rpId: window.location.hostname,
      userAgent: navigator.userAgent,
      maxTouchPoints: navigator.maxTouchPoints,
      standalone: inAppWindow(),
      webauthn: typeof PublicKeyCredential !== 'undefined' && 'credentials' in navigator,
      push: 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window,
    }),
    platformAuthenticator: async () =>
      typeof PublicKeyCredential === 'undefined'
        ? null
        : PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable(),
    createPasskey: async () => {
      const credential = await navigator.credentials.create({ publicKey: creationOptions(randomBytes(32)) });
      if (!(credential instanceof PublicKeyCredential)) throw new Error('The browser gave no passkey back');
      const response = credential.response as AuthenticatorAttestationResponse;
      const data = typeof response.getAuthenticatorData === 'function' ? response.getAuthenticatorData() : undefined;
      return {
        id: base64url(credential.rawId),
        rawId: credential.rawId,
        attachment: credential.authenticatorAttachment,
        transports: typeof response.getTransports === 'function' ? response.getTransports() : [],
        flags: data ? authenticatorFlags(data) : undefined,
        publicKey: (typeof response.getPublicKey === 'function' ? response.getPublicKey() : null) ?? undefined,
        algorithm: typeof response.getPublicKeyAlgorithm === 'function' ? response.getPublicKeyAlgorithm() : undefined,
      };
    },
    usePasskey: async (created) => {
      const challenge = randomBytes(32);
      const credential = await navigator.credentials.get({ publicKey: requestOptions(challenge, created?.rawId) });
      if (!(credential instanceof PublicKeyCredential)) throw new Error('The browser gave no passkey back');
      const response = credential.response as AuthenticatorAssertionResponse;
      const id = base64url(credential.rawId);
      const clientData = checkClientData(readClientData(response.clientDataJSON), {
        challenge,
        origin: window.location.origin,
        type: 'webauthn.get',
      });
      const signature =
        created?.publicKey && created.algorithm !== undefined && created.id === id
          ? await verifyAssertion({
              publicKey: created.publicKey,
              algorithm: created.algorithm,
              authenticatorData: response.authenticatorData,
              clientDataJSON: response.clientDataJSON,
              signature: response.signature,
            })
          : 'unchecked';
      return {
        id,
        sameAsCreated: created ? created.id === id : null,
        flags: authenticatorFlags(response.authenticatorData),
        clientData,
        signature,
      };
    },
    preparePush: () =>
      withinTime(PREPARE_MS, async () => {
        await navigator.serviceWorker.register('/sw.js', { scope: '/' });
        const ready = await navigator.serviceWorker.ready;
        const existing = await ready.pushManager.getSubscription();
        await pushKey();
        return { existing: existing ? pushServiceHost(existing.endpoint) : null };
      }),
    subscribePush: async () => {
      const ready = await navigator.serviceWorker.ready;
      const subscription = await ready.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: await pushKey(),
      });
      const host = pushServiceHost(subscription.endpoint);
      const unsubscribed = await subscription.unsubscribe().catch(() => false);
      return { kind: 'subscribed', host, unsubscribed };
    },
    permission: () => ('Notification' in window ? Notification.permission : 'unsupported'),
    copy: (text) => navigator.clipboard.writeText(text),
  };
}

/**
 * Added to the home screen from /probe, the probe opens /probe as an app of its own, named for what
 * it is (probe.webmanifest; iOS takes the name from apple-mobile-web-app-title).
 */
export function becomeProbeApp(): void {
  document.title = 'Vibench 探测';
  document.querySelector('link[rel="manifest"]')?.setAttribute('href', `${PROBE_PATH}.webmanifest`);
  document.querySelector('meta[name="apple-mobile-web-app-title"]')?.setAttribute('content', 'Vibench 探测');
}
