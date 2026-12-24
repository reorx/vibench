import type { PairingOffer } from '@vibench/http';
import { useEffect, useState } from 'react';
import { asksForHomeScreen, type ShellDevice } from '@/lib/hosted-shell.ts';
import type { PairingControl } from '@/lib/pairing/flow.ts';
import { type OfferBuild, type OfferProblem, parseOffer } from '@/lib/pairing/offer.ts';
import { WEB_BUILD } from '@/lib/web-build.ts';
import { ConnectPage } from './ConnectPage.tsx';
import { SafariFirst } from './OpenedLink.tsx';
import { PairPage } from './PairPage.tsx';

/**
 * The hosted page while this device has no pairing: 连接你的 Mac, and from a link (pasted, or the one
 * the page was opened with, `opened`, already gone from the address) the pairing itself. An iPhone's
 * Safari opened with a link first suggests the home screen app, but not again after the page changed for
 * the link's host (`goesOn`): the pairing goes on where it was. `startPairing` connects to the
 * link's host (hosted/pairing-browser.ts; the stories' stand-in); once paired, `onPaired` opens the
 * app (the page loads again from the pairing it now reads).
 */
export function Unpaired({
  device,
  opened,
  goesOn = () => false,
  fromNotice,
  startPairing,
  onPaired,
  build = WEB_BUILD,
}: {
  device: ShellDevice;
  opened?: string;
  /** This page was opened by the one before it changing for the offer's host. */
  goesOn?: (offer: PairingOffer) => boolean;
  /** Opened by a click on a notification of a host this device is no longer paired with (ConnectPage says so). */
  fromNotice?: boolean;
  startPairing: (offer: PairingOffer) => Promise<PairingControl>;
  onPaired: () => void;
  build?: OfferBuild;
}) {
  const [view, setView] = useState<View>(() => first(opened, device, build, goesOn));
  const [flow, setFlow] = useState<PairingControl>();

  const pair = (offer: PairingOffer) => {
    setView({ kind: 'pair', offer });
    setFlow(undefined);
  };

  useEffect(() => {
    if (view.kind !== 'pair') return;
    let current: PairingControl | undefined;
    let gone = false;
    void startPairing(view.offer).then((started) => {
      if (gone) return started.close();
      current = started;
      setFlow(started);
    });
    return () => {
      gone = true;
      current?.close();
    };
  }, [view, startPairing]);

  useEffect(() => {
    if (!flow) return;
    const check = () => flow.state.step === 'paired' && onPaired();
    check();
    return flow.watch(check);
  }, [flow, onPaired]);

  switch (view.kind) {
    case 'connect':
      return (
        <ConnectPage device={device} build={build} problem={view.problem} fromNotice={fromNotice} onOffer={pair} />
      );
    case 'safari':
      return <SafariFirst link={view.link} onPairHere={() => pair(view.offer)} />;
    case 'pair':
      return flow ? (
        <PairPage flow={flow} device={device} onBack={() => setView({ kind: 'connect' })} />
      ) : (
        <PairPage flow={STARTING} device={device} onBack={() => setView({ kind: 'connect' })} />
      );
  }
}

type View =
  | { kind: 'connect'; problem?: OfferProblem }
  | { kind: 'safari'; link: string; offer: PairingOffer }
  | { kind: 'pair'; offer: PairingOffer };

/** Where the page starts: the link it was opened with, read as a pasted one would be. */
function first(
  opened: string | undefined,
  device: ShellDevice,
  build: OfferBuild,
  goesOn: (offer: PairingOffer) => boolean,
): View {
  if (opened === undefined) return { kind: 'connect' };
  const result = parseOffer(opened, build);
  if (!result.ok) return { kind: 'connect', problem: result.problem };
  if (asksForHomeScreen(device) && !goesOn(result.offer)) return { kind: 'safari', link: opened, offer: result.offer };
  return { kind: 'pair', offer: result.offer };
}

/** While the pairing's module loads: connecting, nothing to press but 返回. */
const STARTING: PairingControl = {
  state: { step: 'connecting' },
  watch: () => () => undefined,
  register: async () => undefined,
  login: async () => undefined,
  retry: async () => undefined,
  close: () => undefined,
};
