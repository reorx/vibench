import { browserShellWorker } from '../../src/hosted/shell-worker.ts';
import { tabMarks } from '../../src/hosted/tab-marks.ts';
import { createReloadDrafts } from '../../src/lib/connection/reload-drafts.ts';
import { VersionControl } from '../../src/lib/connection/version-control.ts';
import { VersionGate } from '../../src/lib/connection/version-gate.ts';
import { versionNotice } from '../../src/lib/connection/version-notice.ts';
import { CLIENT_VERSIONS } from '../../src/lib/connection/versions.ts';
import { ShellUpdates } from '../../src/lib/shell-update.ts';
import { PairingStore } from '../../src/lib/tunnel/store.ts';
import { WEB_BUILD } from '../../src/lib/web-build.ts';

// The page of page-change.test.ts. Only the tunnel and the editor are stand-ins (the Mac's API version is in
// localStorage): the gate, IndexedDB, the reload and the worker are the hosted page's own, put together as
// src/app/runtime.ts does.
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
  const shell = new ShellUpdates(browserShellWorker(), WEB_BUILD.build);
  shell.listen();
  const gate = new VersionGate({
    fetch: async () =>
      Response.json({
        ...CLIENT_VERSIONS,
        apiVersion: Number(localStorage.mac),
        dispatcherProtocolVersion: 1,
        build: 'mac',
      }),
  });
  gate.remember = store.versionWriter(pairing);
  const drafts = createReloadDrafts(sessionStorage);
  const input = document.querySelector('input')!;
  input.value = drafts.peek('text', (value) => (typeof value === 'string' ? value : undefined)) ?? '';
  drafts.keep('text', () => input.value);
  const control = new VersionControl(gate, {
    mode: { kind: 'hosted', trusted: true, hostId: pairing.hostId, relayOrigin: pairing.relayOrigin },
    shell,
    reloader: {
      marks: tabMarks(),
      build: WEB_BUILD.build,
      flushDrafts: drafts.flush,
      reload: () => location.reload(),
    },
  });
  const say = () => {
    document.body.dataset.said = versionNotice(control.view, CLIENT_VERSIONS)?.title ?? '';
  };
  control.watch(say);
  await shell.register();
  await gate.check();
  say();
  document.querySelector('button')!.onclick = control.recheck;
  document.body.dataset.build = WEB_BUILD.build;
}
void start().catch((error) => {
  document.body.dataset.build = String(error);
});
