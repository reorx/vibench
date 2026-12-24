import { cn } from 'cn';
import { FeedbackButton } from '@/app/FeedbackButton.tsx';
import { ArrowRightLeft, Link2Off, X } from 'lucide-react';
import { type ReactNode, useCallback, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { DisconnectSheet } from '@/features/account/DisconnectSheet.tsx';
import {
  type ConnectionSignal,
  connectionSignal,
  dismissSignal,
  initialSignalMemory,
} from '@/lib/connection-signal.ts';
import type { ConnectionNotice } from '@/lib/tunnel/connection-notice.ts';
import { ConnectionLevelContext, ConnectionMenuContext } from './connection-signal-context.ts';
import { hosted, presence, stream, updateWatch, version } from './runtime.ts';

/**
 * The one place the page says how its connection is (lib/connection-signal.ts): a notice floating
 * under the top bar, and apart from it the writes whose outcome is unknown; a line at the top of the
 * window on a page with no top bar; and, through the context, the top bar's edge and the menu's dot
 * and first line. Nothing here takes room in the page. It stays mounted around whatever the page
 * shows, so what it remembers (said, put away) lives through the page's own stand-ins.
 */
export function ConnectionSignals({ children }: { children: ReactNode }) {
  const { signal, dismiss } = useSignal();
  const [confirming, setConfirming] = useState(false);
  const connection = hosted.connection;
  const level = signal?.level ?? 'none';
  const toast = signal?.toast;
  const unknown = signal?.unknown;

  const act = (kind: NonNullable<ConnectionNotice['action']>['kind']) => {
    if (kind === 'retry') connection?.retry();
    else if (kind === 'reload') window.location.reload();
    else if (kind === 'acknowledge') connection?.acknowledge();
  };

  return (
    <ConnectionLevelContext value={level}>
      <ConnectionMenuContext value={signal?.menu}>
        {children}
        {level !== 'none' && (
          <div
            aria-hidden
            data-slot="connection-line"
            className={cn('connection-line', level === 'danger' ? 'bg-danger' : 'bg-hand')}
          />
        )}
        {(toast || unknown) && (
          <div className="connection-toasts">
            {toast && (
              <Toast
                slot="connection-toast"
                label="连接提示"
                notice={toast}
                restored={toast.restored}
                urgent={toast.heavy}
                onAction={act}
                onDisconnect={() => setConfirming(true)}
                onRelay={() => connection?.usePath('relay')}
                onDismiss={toast.heavy ? dismiss : undefined}
              />
            )}
            {unknown && <Toast slot="connection-unknown" label="结果未确认" notice={unknown} urgent onAction={act} />}
          </div>
        )}
        {confirming && <DisconnectSheet onClose={() => setConfirming(false)} />}
      </ConnectionMenuContext>
    </ConnectionLevelContext>
  );
}

/** Looks at the sources when one changes, and when the last look asked to be woken. */
function useSignal(): { signal: ConnectionSignal | undefined; dismiss: () => void } {
  const [signal, setSignal] = useState<ConnectionSignal>();
  const memory = useRef(initialSignalMemory);
  const look = useRef<() => void>(() => {});
  const connection = hosted.connection;

  useLayoutEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const evaluate = () => {
      clearTimeout(timer);
      const now = Date.now();
      const result = connectionSignal(
        {
          tunnel: connection?.state,
          push: { downSince: stream.downSince },
          versions: version.state.status,
          updating: updateWatch.quiet,
          ...presence.state,
          now,
        },
        memory.current,
      );
      memory.current = result.memory;
      setSignal(result.signal);
      if (result.wakeAt !== undefined) timer = setTimeout(evaluate, Math.max(0, result.wakeAt - now));
    };
    look.current = evaluate;
    const watched = [
      connection?.watch(evaluate),
      stream.watch(evaluate),
      version.watch(evaluate),
      presence.watch(evaluate),
      updateWatch.watch(evaluate),
    ];
    evaluate();
    return () => {
      clearTimeout(timer);
      for (const stop of watched) stop?.();
    };
  }, [connection]);

  const dismiss = useCallback(() => {
    memory.current = dismissSignal(memory.current);
    look.current();
  }, []);
  return { signal, dismiss };
}

function Toast({
  slot,
  label,
  notice,
  restored = false,
  urgent,
  onAction,
  onDisconnect,
  onRelay,
  onDismiss,
}: {
  slot: string;
  label: string;
  notice: ConnectionNotice;
  restored?: boolean | undefined;
  /** Interrupts a screen reader: what the user has something to do about. */
  urgent: boolean;
  onAction: (kind: NonNullable<ConnectionNotice['action']>['kind']) => void;
  /** The notice's second way out (`notice.disconnect`): 断开这台主机, confirmed in the sheet. */
  onDisconnect?: () => void;
  /** The notice's `relay`: 改用中转, at once. */
  onRelay?: () => void;
  onDismiss?: (() => void) | undefined;
}) {
  const action = notice.action;
  return (
    <section
      role={urgent ? 'alert' : 'status'}
      aria-label={label}
      data-slot={slot}
      data-tone={notice.tone}
      className={cn(
        'pointer-events-auto w-full max-w-md rounded-md border px-3.5 py-2.5 text-sm shadow-lg',
        restored
          ? 'connection-restored border-panel-edge bg-card text-card-foreground'
          : notice.tone === 'danger'
            ? 'animate-in border-danger bg-danger-ground text-danger-ink fade-in'
            : 'animate-in border-hand bg-caution-ground text-caution-ink fade-in',
      )}
    >
      <div className="flex items-start gap-2">
        <p className="min-w-0 flex-1 font-semibold">{notice.title}</p>
        {onDismiss && (
          <Button type="button" variant="ghost" size="icon-xs" aria-label="收起" className="-mr-1" onClick={onDismiss}>
            <X />
          </Button>
        )}
      </div>
      {notice.body && <p className="mt-1 leading-relaxed">{notice.body}</p>}
      {/* Counts down every second: not read out each time. */}
      {notice.retry && (
        <p aria-live="off" className="mt-1 font-mono text-[0.8125rem] opacity-80">
          {notice.retry}
        </p>
      )}
      {(!restored || action || notice.disconnect || notice.relay) && (
        <div className="mt-2 flex flex-wrap justify-end gap-1.5">
          {!restored && <FeedbackButton className="mr-auto" />}
          {notice.disconnect && onDisconnect && (
            <Button type="button" variant="ghost" size="sm" onClick={onDisconnect}>
              <Link2Off />
              {notice.disconnect}
            </Button>
          )}
          {notice.relay && onRelay && (
            <Button type="button" variant="ghost" size="sm" onClick={onRelay}>
              <ArrowRightLeft />
              {notice.relay}
            </Button>
          )}
          {action && (
            <Button type="button" variant="secondary" size="sm" onClick={() => onAction(action.kind)}>
              {action.label}
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
