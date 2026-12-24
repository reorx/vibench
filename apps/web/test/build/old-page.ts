import { CLIENT_VERSIONS } from '../../src/lib/connection/versions.ts';
import { PairingStore } from '../../src/lib/tunnel/store.ts';
import { WEB_BUILD } from '../../src/lib/web-build.ts';

// A hosted page from before SHELL_USE, as far as its service worker can tell (version-control.ts and shell-update.ts
// before kb/plans/2026-12-24-continuous-release/phone-page.md): it writes down what its Mac said, and while the Mac
// is newer it looks for a new sw.js and reloads once a worker says it serves another build. It cannot ask for one,
// and knows nothing to do for an older Mac. The messages are written out: pages like it are on phones for 90 days.
async function start() {
  const store = new PairingStore(indexedDB);
  const pairing =
    (await store.paired()) ??
    (await store.pair({
      hostId: 'rh_' + 'a'.repeat(43),
      relayUrl: WEB_BUILD.relayUrl!,
      hostName: null,
      pinnedKey: 'A'.repeat(43),
    }));
  const mac = Number(localStorage.mac);
  const reloaded = 'reloaded for ' + mac;
  let served: string | undefined;
  const reloadIfServed = () => {
    if (mac <= CLIENT_VERSIONS.apiVersion || !served || served === WEB_BUILD.build || sessionStorage[reloaded]) return;
    sessionStorage[reloaded] = 'yes';
    location.reload();
  };
  navigator.serviceWorker.addEventListener('message', ({ data }) => {
    if (data?.type !== 'vibench:shell-ready') return;
    served = data.build;
    reloadIfServed();
  });
  navigator.serviceWorker.controller?.postMessage({ type: 'vibench:shell-ask' });
  const registration = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
  await store.versionWriter(pairing)(CLIENT_VERSIONS, { ...CLIENT_VERSIONS, apiVersion: mac });
  if (mac > CLIENT_VERSIONS.apiVersion) await registration.update();
  document.body.dataset.build = WEB_BUILD.build;
}
void start().catch((error) => {
  document.body.dataset.build = String(error);
});
