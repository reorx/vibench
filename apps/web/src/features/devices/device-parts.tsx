import { useQueryClient } from '@tanstack/react-query';
import { Copy, TriangleAlert } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { Lamp, Plate } from '@/components/panel.tsx';
import { Button } from '@/components/ui/button';
import type { Device } from '@/lib/api/types.ts';
import { COPY_FAILED, copyText } from '@/lib/copy-text.ts';
import { readinessText, upgradeMessage, upgradeRefreshAt } from '@/lib/devices.ts';
import { formatWhen } from '@/lib/format.ts';
import { queryKeys } from '@/lib/query-keys.ts';

// The pieces the devices list and a device's page share.

/** The name, and the short tag that tells it from another device of the same name (A3). */
export function DeviceName({ device, tag, className }: { device: Device; tag?: string; className?: string }) {
  return (
    <span className={className}>
      <span className="font-bold">{device.name}</span>
      {tag && (
        <>
          {' '}
          <span className="font-mono text-xs font-normal text-muted-foreground">#{tag}</span>
        </>
      )}
    </span>
  );
}

/** 就绪 on the ink plate, 待初始化 on the faint one, the number of what blocks it on amber: the user has something to do. */
export function ReadinessPlate({ device }: { device: Device }) {
  const { state } = device.readiness;
  return (
    <Plate tone={state === 'ready' ? 'ink' : state === 'blocked' ? 'amber' : 'faint'}>
      {readinessText(device.readiness)}
    </Plate>
  );
}

/** The device's lamp and whether it is online, with when it last came or went. */
export function Presence({ device }: { device: Device }) {
  const since = device.online ? device.lastConnectedAt : device.lastDisconnectedAt;
  return (
    <span className="inline-flex items-center gap-2">
      <Lamp tone={device.online ? 'done' : 'off'} label={device.online ? '在线' : '离线'} />
      <span>
        {device.online ? '在线' : '离线'}
        {since && (
          <span className="text-muted-foreground">
            {' · '}
            <time className="font-mono text-xs tabular" dateTime={since}>
              {formatWhen(since)}
            </time>
            {device.online ? '连上' : '断开'}
          </span>
        )}
      </span>
    </span>
  );
}

/** 升级中 and 升级未完成, in a line; nothing while the device's version fits the server. */
export function UpgradeLine({ device }: { device: Device }) {
  const { upgrade } = device;
  const message = upgradeMessage(device);
  if (!upgrade || !message) return null;
  if (upgrade.state === 'upgrading') {
    return (
      <span className="text-muted-foreground">
        {message.line} · 从 <span className="font-mono text-xs">{upgrade.from}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 font-semibold text-caution-ink">
      <TriangleAlert className="size-3.5 shrink-0" />
      {message.line}
    </span>
  );
}

/**
 * Reads the devices again when an upgrade may turn incomplete: the server works that out when read
 * and pushes nothing at the boundary.
 */
export function useUpgradeRefresh(devices: Device[] | undefined) {
  const queryClient = useQueryClient();
  // The permission can be newer than "since". Its timestamp stays on the server, so keep
  // checking after the first deadline until the device returns or the server says incomplete.
  const borrowing = devices?.some((d) => d.upgrade?.state === 'upgrading' && d.upgrade.downloadFailed === 'direct');
  const next = Math.min(...(devices ?? []).map((device) => upgradeRefreshAt(device.upgrade) ?? Infinity));
  useEffect(() => {
    if (!Number.isFinite(next)) return;
    const refresh = () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.devices });
      void queryClient.invalidateQueries({ queryKey: ['device'] });
    };
    let interval: ReturnType<typeof setInterval> | undefined;
    const timer = setTimeout(
      () => {
        refresh();
        if (borrowing) interval = setInterval(refresh, 30_000);
      },
      Math.max(0, next - Date.now()) + 1000,
    );
    return () => {
      clearTimeout(timer);
      clearInterval(interval);
    };
  }, [next, borrowing, queryClient]);
}

/** A ruled row of facts: a 12px label in its own column, the value beside it. */
export function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="border-b border-rule py-2.5 text-xs font-bold text-muted-foreground last-of-type:border-b-0">
        {label}
      </dt>
      <dd className="min-w-0 border-b border-rule py-2 last-of-type:border-b-0">{children}</dd>
    </>
  );
}

export function Facts({ children }: { children: ReactNode }) {
  return (
    <dl className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-4 rounded-lg border border-panel-edge bg-card px-4 py-1 text-[0.9375rem]">
      {children}
    </dl>
  );
}

/** A section of a page: its heading, and what can be done from it at the right. */
export function Section({
  title,
  action,
  children,
  label,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
  label?: string;
}) {
  const id = `section-${label ?? title}`;
  return (
    <section aria-labelledby={id} className="space-y-3">
      <div className="flex min-h-8 items-center justify-between gap-3">
        <h2 id={id} className="text-sm font-bold text-muted-foreground">
          {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

/**
 * A command to paste in a terminal, exactly as given, with a button that copies it. When the browser
 * will not copy, the command stays there to select by hand.
 */
export function CommandBlock({ command, label }: { command: string; label: string }) {
  const [status, setStatus] = useState('');
  async function copy() {
    try {
      await copyText(command);
      setStatus('已复制');
    } catch {
      setStatus(COPY_FAILED);
    }
  }
  return (
    <div>
      <div className="flex items-start gap-2 rounded-sm border border-input bg-secondary py-2 pr-1 pl-3">
        <pre
          aria-label={label}
          className="min-w-0 flex-1 py-1 font-mono text-xs leading-relaxed whitespace-pre-wrap select-all wrap-anywhere"
        >
          {command}
        </pre>
        <Button type="button" variant="ghost" size="icon-sm" onClick={copy} aria-label={`复制${label}`}>
          <Copy />
        </Button>
      </div>
      {status && (
        <p role="status" className="mt-1 text-[0.8125rem] text-muted-foreground">
          {status}
        </p>
      )}
    </div>
  );
}

/** A tick that moves on every `ms`, for a countdown. */
export function useTick(ms: number): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(timer);
  }, [ms]);
  return now;
}
