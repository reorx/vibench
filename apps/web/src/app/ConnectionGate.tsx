import { FeedbackButton } from '@/app/FeedbackButton.tsx';
import { ArrowRightLeft, Link2Off, RefreshCw, RotateCw } from 'lucide-react';
import { type ReactNode, useEffect, useState, useSyncExternalStore } from 'react';
import { CautionBox, FaultBox } from '@/components/signals.tsx';
import { Button } from '@/components/ui/button';
import { Wordmark } from '@/components/wordmark.tsx';
import { DisconnectSheet } from '@/features/account/DisconnectSheet.tsx';
import { BuildLine } from '@/hosted/shell-parts.tsx';
import { versionNotice } from '@/lib/connection/version-notice.ts';
import type { ConnectionControl } from '@/lib/tunnel/connection.ts';
import { type ConnectionNotice, connectionView } from '@/lib/tunnel/connection-notice.ts';
import { version, versionControl } from './runtime.ts';
import { ShellUpdateBanner } from './ShellUpdateBanner.tsx';
import { VersionBanner } from './VersionBanner.tsx';
import { WindowStrip } from './WindowStrip.tsx';

/**
 * The hosted page around the app (PRD 功能 4): until its tunnel to the paired host has been ready
 * once, a state that keeps it from the host takes the whole page (正在连接 after three seconds, not
 * online, the relay or the direct address out of reach, the host's identity not verified, nothing
 * readable on this device);
 * after that the app stays and ConnectionSignals says it over the page. Not paired: `unpaired`. The
 * host's identity not verified is always the whole page: try the pinned key again, or (confirmed)
 * disconnect and pair again. A new version of the page, ready in the offline shell, is offered above
 * these pages as above the app's.
 */
export function ConnectionGate({
  connection,
  disconnect = connection.disconnect,
  unpaired,
  children,
}: {
  connection: ConnectionControl;
  /** 断开并重新配对: the app's whole disconnect (runtime's disconnectHere), the connection's alone in the stories. */
  disconnect?: () => Promise<unknown>;
  unpaired: ReactNode;
  children: ReactNode;
}) {
  const state = useSyncExternalStore(connection.watch, () => connection.state);
  const now = useTicking();
  const view = connectionView(state, now);
  switch (view.place) {
    case 'unpaired':
      return (
        <>
          <WindowStrip />
          <ShellUpdateBanner />
          {unpaired}
        </>
      );
    case 'loading':
      return (
        <>
          <WindowStrip />
          <ShellColumn>
            <p role="status" className="text-sm text-muted-foreground">
              正在加载…
            </p>
          </ShellColumn>
        </>
      );
    case 'version':
      return (
        <>
          <WindowStrip />
          <VersionPage />
        </>
      );
    case 'page':
      return (
        <>
          <WindowStrip />
          <ShellUpdateBanner />
          <ShellColumn>
            <NoticePage notice={view.notice} connection={connection} disconnect={disconnect} />
          </ShellColumn>
        </>
      );
    case 'app':
      return children;
  }
}

/** The versions differ: the page that goes with the Mac is on its way, or the notice says what to do. */
function VersionPage() {
  const view = useSyncExternalStore(versionControl.watch, () => versionControl.view);
  const changing = view.outcome === 'switching' || view.outcome === 'reloading';
  const notice = changing ? versionNotice(view, version.client) : undefined;
  if (notice)
    return (
      <ShellColumn>
        <section role="status">
          <h1 className="text-[1.0625rem] font-bold tracking-[0.01em]">{notice.title}</h1>
          <p className="mt-2 text-[0.9375rem] leading-relaxed text-muted-foreground">{notice.body}</p>
        </section>
      </ShellColumn>
    );
  return (
    <>
      <VersionBanner />
      <ShellColumn>
        <h1 className="text-[1.0625rem] font-bold tracking-[0.01em]">暂时不能使用</h1>
        <p className="mt-2 text-[0.9375rem] leading-relaxed text-muted-foreground">
          网页和主机的版本对不上，上面写着差在哪里、该做什么。在 Mac 上仍然可以照常直接打开 Vibench。
        </p>
      </ShellColumn>
    </>
  );
}

/** The column the hosted shell's pages use (连接你的 Mac): the wordmark, then the page, then which web this is. */
function ShellColumn({ children }: { children: ReactNode }) {
  return (
    <main className="mx-auto flex min-h-[calc(100dvh-var(--win-h))] w-full max-w-sm flex-col justify-center px-5 py-10">
      <div className="mb-10">
        <Wordmark />
      </div>
      {children}
      <BuildLine className="mt-12 font-mono text-xs text-muted-foreground" />
    </main>
  );
}

function NoticePage({
  notice,
  connection,
  disconnect,
}: {
  notice: ConnectionNotice;
  connection: ConnectionControl;
  disconnect: () => Promise<unknown>;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const act = async () => {
    const kind = notice.action?.kind;
    if (kind === 'retry') connection.retry();
    else if (kind === 'recheck') connection.retry({ identity: true });
    else if (kind === 'reload') window.location.reload();
    else if (kind === 'disconnect') {
      setBusy(true);
      setFailed(false);
      try {
        await disconnect();
      } catch {
        setFailed(true);
      } finally {
        setBusy(false);
      }
    }
  };
  const Icon =
    notice.action?.kind === 'disconnect' ? Link2Off : notice.action?.kind === 'reload' ? RefreshCw : RotateCw;
  return (
    <section aria-labelledby="connection-title" data-tone={notice.tone}>
      <h1 id="connection-title" className="text-[1.0625rem] font-bold tracking-[0.01em]">
        {notice.title}
      </h1>
      <p className="mt-2 text-[0.9375rem] leading-relaxed text-muted-foreground">{notice.body}</p>
      {notice.retry && (
        <p role="status" className="mt-3 font-mono text-[0.8125rem] text-muted-foreground">
          {notice.retry}
        </p>
      )}
      {notice.action && (
        <Button
          type="button"
          size="lg"
          variant={notice.tone === 'danger' ? 'default' : 'secondary'}
          className="mt-6 w-full"
          disabled={busy}
          onClick={() => void act()}
        >
          <Icon />
          {notice.action.label}
        </Button>
      )}
      {notice.relay && (
        // Direct cannot reach the Mac: the way the connection page's 中转 is (direct-connection.md「直连不通时」).
        <Button
          type="button"
          size="lg"
          variant="ghost"
          className="mt-2 w-full"
          onClick={() => connection.usePath('relay')}
        >
          <ArrowRightLeft />
          {notice.relay}
        </Button>
      )}
      {notice.disconnect && (
        // Away a long while, the host may never come back under this pairing (connection-notice.ts
        // LONG_OFFLINE_MS); its identity failed, pairing again is the way once trying again did not help.
        <Button type="button" size="lg" variant="ghost" className="mt-2 w-full" onClick={() => setConfirming(true)}>
          <Link2Off />
          {notice.disconnect}
        </Button>
      )}
      <FeedbackButton className="mt-2 w-full" />
      {/* Gone with the notice's offer: a disconnect IndexedDB refused shows 断开没有完成 in its place. */}
      {confirming && notice.disconnect && (
        <DisconnectSheet disconnect={disconnect} onClose={() => setConfirming(false)} />
      )}
      {failed && <FaultBox className="mt-4" title="断开失败：这台设备上的配对资料没能清掉，刷新页面后再试" />}
      {notice.action?.kind === 'disconnect' && (
        <CautionBox className="mt-4">断开只清掉这台设备上的配对资料和登录，Mac 上的数据不受影响。</CautionBox>
      )}
    </section>
  );
}

/** The time now, again every second: for 正在连接 after three seconds and the retry countdown. */
function useTicking(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}
