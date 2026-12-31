// First of all: zod must be jitless before any schema parses (lib/zod-jitless.ts).
import '@/lib/zod-jitless.ts';
import type { PairingOffer } from '@vibench/http';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { appInstall } from '@/app/install-prompt.ts';
import { ThemeProvider } from '@/app/theme.tsx';
import { isProbePath } from '@/lib/hosted-shell.ts';
import { NOTICE_PATH } from '@/lib/notice-intent.ts';
import { reloadedForHost } from '@/lib/connection/reload.ts';
import { offerInAddress } from '@/lib/pairing/offer.ts';
import { ShellUpdates } from '@/lib/shell-update.ts';
import { applyKeptSignalCss } from '@/lib/signal-cache.ts';
import { finishPendingDisconnect } from '@/lib/tunnel/disconnect.ts';
import { type Pairing, PairingStore } from '@/lib/tunnel/store.ts';
import { createTabSync } from '@/lib/tunnel/tabs.ts';
import { WEB_BUILD } from '@/lib/web-build.ts';
import { readShellDevice } from './device.ts';
import { PairedAlready } from './OpenedLink.tsx';
import { becomeProbeApp, browserProbe } from './probe-browser.ts';
import { ProbePage } from './ProbePage.tsx';
import { browserShellWorker } from './shell-worker.ts';
import { ShellUpdateNotice } from './ShellUpdateNotice.tsx';
import { StorageFault } from './StorageFault.tsx';
import { WindowStrip } from '@/app/WindowStrip.tsx';
import { releaseStylesheets } from './stylesheet.ts';
import { tabMarks } from './tab-marks.ts';
import { Unpaired } from './Unpaired.tsx';
import '@/index.css';

// The hosted page's start (app.vibench.dev, `pnpm build:hosted`; kb/plans/2026-10-29-hosted-pwa-relay/relay-service.md
// 「托管 Web 构建与发布交接」). First of all a pairing link in the address leaves it, before anything
// else runs (kb/plans/2026-10-29-hosted-pwa-relay/pairing-login.md「配对信封与本地解析」): only this page's memory
// keeps it. /probe is the probe page. Elsewhere the page reads its pairing from this device's
// IndexedDB (no request), after finishing a disconnect a page before could not: without one it is
// 连接你的 Mac and the pairing (hosted/Unpaired.tsx), asking nothing of anyone until a link is used;
// with one it loads the app (src/app/hosted-app.tsx, its own chunk) and connects to the paired host
// through the relay (kb/plans/2026-10-29-hosted-pwa-relay/tunnel.md).
//
// The page is the offline shell's (kb/plans/2026-11-05-hosted-offline-shell.md): the service worker is
// registered on every path once the page has loaded, paired or not (it fetches only this site's
// files), the page hears which build it serves from the start and offers 新版本已就绪, and coming back
// to the foreground looks for a new one. Until React draws, #root holds the build's loading notice;
// the stylesheet that does not hold it back (hosted/stylesheet.ts) is applied before React draws.
// So are the signal colours this browser kept: the first-frame script may not have run yet
// (lib/signal-cache.ts applyKeptSignalCss).

const opened = offerInAddress(window.location.href);
if (opened) window.history.replaceState(window.history.state, '', opened.cleaned);

applyKeptSignalCss();
// Before the app's own chunk: the browser may offer to install the page while the pairing is read.
appInstall.listen();

const updates = new ShellUpdates(browserShellWorker(), WEB_BUILD.build);
updates.listen();
whenLoaded(() => updates.register().catch((error: unknown) => console.warn('could not register the service worker', error)));
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') updates.check();
});

const styled = releaseStylesheets();
const root = createRoot(document.getElementById('root')!);
const shell = (page: React.ReactNode) =>
  void styled.then(() =>
    root.render(
      <StrictMode>
        <ThemeProvider>
          <WindowStrip />
          <ShellUpdateNotice updates={updates} />
          {page}
        </ThemeProvider>
      </StrictMode>,
    ),
  );

if (isProbePath(window.location.pathname)) {
  becomeProbeApp();
  shell(<ProbePage probe={browserProbe()} />);
} else {
  void start();
}

async function start(): Promise<void> {
  const store = new PairingStore(indexedDB);
  if ((await finishPendingDisconnect(store, localMarks())) === 'failed') return shell(<StorageFault unfinished />);
  let slot;
  try {
    slot = await store.read();
  } catch {
    return shell(<StorageFault />);
  }
  if (slot.status === 'paired') {
    const { pairing } = slot;
    if (opened)
      return shell(<PairedAlready hostName={pairing.hostName} onContinue={() => void mountApp(store, pairing)} />);
    return mountApp(store, pairing);
  }
  // A notification's entry with no pairing to check it against: the host it names is not this
  // device's any more (lib/notice-intent.ts). The address goes back to the start, and the page says so.
  const fromNotice = window.location.pathname === NOTICE_PATH;
  if (fromNotice) window.history.replaceState(null, '', '/');
  // Paired in another tab meanwhile: this one opens it too.
  createTabSync().listen(() => {
    void store.read().then(
      (now) => now.status === 'paired' && window.location.reload(),
      () => undefined,
    );
  });
  shell(
    <Unpaired
      device={readShellDevice()}
      opened={opened?.link}
      goesOn={({ hostId }) => reloadedForHost(hostId, tabMarks())}
      fromNotice={fromNotice}
      startPairing={startPairing}
      onPaired={() => window.location.replace('/')}
    />,
  );
}

async function mountApp(store: PairingStore, pairing: Pairing): Promise<void> {
  const [{ mountHostedApp }] = await Promise.all([import('@/app/hosted-app.tsx'), styled]);
  mountHostedApp(root, store, pairing, updates);
}

/** Once the page and what it links have loaded: registering the worker does not compete with them. */
function whenLoaded(run: () => void): void {
  if (document.readyState === 'complete') run();
  else window.addEventListener('load', run, { once: true });
}

/** The pairing's own chunk, loaded once a link is used. */
async function startPairing(offer: PairingOffer) {
  const { browserPairing } = await import('./pairing-browser.ts');
  return browserPairing(offer, updates);
}

/** Where a disconnect under way is marked (lib/tunnel/disconnect.ts); reaching for it can itself be refused. */
function localMarks(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}
