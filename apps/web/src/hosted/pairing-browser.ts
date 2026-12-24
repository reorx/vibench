import type { PairingOffer } from '@vibench/http';
import { browserWebAuthn } from '@/app/webauthn.ts';
import { PAGE_DISCOVERY } from '@/lib/connection/versions.ts';
import type { PageSource } from '@/lib/connection/page-change.ts';
import { type PairingControl, PairingFlow } from '@/lib/pairing/flow.ts';
import { offerFragment } from '@/lib/pairing/offer.ts';
import type { SocketLike } from '@/lib/tunnel/channel.ts';
import { PairingStore } from '@/lib/tunnel/store.ts';
import { createTabSync } from '@/lib/tunnel/tabs.ts';
import { WEB_BUILD } from '@/lib/web-build.ts';
import { tabMarks } from './tab-marks.ts';

// The pairing with the browser's own parts (lib/pairing/flow.ts): IndexedDB, WebSocket, the system's
// passkey sheet and the tabs' channel. The hosted shell loads this module only once a link is to be
// used, so an unpaired page asks nothing of anyone until then.
//
// A Mac with other versions: the page that goes with it opens on the same link and goes on. The link is
// handed over in the address, as it came: any page reads it there, one from before this was written too
// (its fragment goes to no server, and the page takes it out of the address first of all).

export function browserPairing(offer: PairingOffer, shell: PageSource): PairingControl {
  const flow = new PairingFlow({
    offer,
    store: new PairingStore(indexedDB),
    versions: PAGE_DISCOVERY,
    // The browser's WebSocket, as the narrower shape the tunnel uses.
    createSocket: (url, protocol) => new WebSocket(url, protocol) as unknown as SocketLike,
    webauthn: browserWebAuthn,
    tabs: createTabSync(),
    pages: {
      shell,
      reloader: {
        marks: tabMarks(),
        build: WEB_BUILD.build,
        // Nothing is written on this page but the device's name, which the next one guesses again.
        flushDrafts: () => true,
        reload: () => {
          window.history.replaceState(window.history.state, '', `/${offerFragment(offer)}`);
          window.location.reload();
        },
      },
    },
  });
  void flow.start();
  return flow;
}
