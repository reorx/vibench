import { QueryClientProvider } from '@tanstack/react-query';
import type { PairingOffer } from '@vibench/http';
import { StrictMode } from 'react';
import type { Root } from 'react-dom/client';
import { RouterProvider } from 'react-router/dom';
import { readShellDevice } from '@/hosted/device.ts';
import { browserPairing } from '@/hosted/pairing-browser.ts';
import { Unpaired } from '@/hosted/Unpaired.tsx';
import { PAGE_DISCOVERY } from '@/lib/connection/versions.ts';
import type { PairingControl } from '@/lib/pairing/flow.ts';
import type { ShellUpdates } from '@/lib/shell-update.ts';
import type { SocketLike } from '@/lib/tunnel/channel.ts';
import { TunnelConnection } from '@/lib/tunnel/connection.ts';
import type { Pairing, PairingStore } from '@/lib/tunnel/store.ts';
import { createTabSync } from '@/lib/tunnel/tabs.ts';
import { WEB_BUILD } from '@/lib/web-build.ts';
import { watchLocalNetwork } from './direct-path.ts';
import { ConnectionGate } from './ConnectionGate.tsx';
import { router } from './router.tsx';
import {
  disconnectHere,
  forgetHost,
  loginAgain,
  queryClient,
  startRuntime,
  tunnelReplaced,
  version,
} from './runtime.ts';
import { ThemeProvider } from './theme.tsx';

// The hosted page once it has a pairing (src/hosted/main.tsx loads this chunk only then, so an
// unpaired page asks nothing of anyone): the app, over the tunnel to the paired host
// (kb/plans/2026-10-29-hosted-pwa-relay/tunnel.md「Web 连接、凭据和错误语义」).

export function mountHostedApp(root: Root, store: PairingStore, pairing: Pairing, shell: ShellUpdates): void {
  const permission = watchLocalNetwork();
  const connection = new TunnelConnection({
    store,
    versions: PAGE_DISCOVERY,
    // The browser's WebSocket, as the narrower shape the tunnel uses.
    createSocket: (url, protocol) => new WebSocket(url, protocol) as unknown as SocketLike,
    tabs: createTabSync(),
    onPairingChanged: forgetHost,
    onLoggedOut: loginAgain,
    // Every handshake is a new discovery: a host upgraded while the tunnel was down is noticed at once.
    onDiscovered: () => void version.check(),
    // Through the relay or straight to the host's direct address (kb/plans/2026-12-04-hosted-direct-connect/direct-connection.md).
    paths: {
      read: (generation) => store.readPath(generation),
      write: (record) => store.writePath(record),
      writeAddress: (generation, url) => store.writePathAddress(generation, url),
      allowed: WEB_BUILD.directOrigins,
      permission: permission.state,
      ready: permission.ready,
      watchPermission: permission.watch,
    },
    onTunnelReplaced: tunnelReplaced,
  });
  // Started first, before startRuntime: discovery() waits for start() only once it has been called,
  // and the runtime's first version query would otherwise find no pairing and fail as 连不上主机
  // (W1, private archive: 2026-10-30-hosted-relay-tunnel-web-fix.md).
  version.remember = store.versionWriter(pairing);
  void connection.start();
  startRuntime({ kind: 'hosted', connection, store, relayOrigin: pairing.relayOrigin, hostId: pairing.hostId, shell });
  // The effect that starts a pairing keys on this function: one for the whole page.
  const startPairing = async (offer: PairingOffer): Promise<PairingControl> => browserPairing(offer, shell);
  root.render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <ConnectionGate
            connection={connection}
            disconnect={disconnectHere}
            unpaired={
              // Disconnected while open: pairing again loads the page afresh from the new pairing.
              <Unpaired
                device={readShellDevice()}
                startPairing={startPairing}
                onPaired={reopen}
              />
            }
          >
            <RouterProvider router={router} />
          </ConnectionGate>
        </ThemeProvider>
      </QueryClientProvider>
    </StrictMode>,
  );
}

/** Paired again: the page loads afresh from the new pairing. */
function reopen(): void {
  window.location.replace('/');
}
