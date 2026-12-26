import { useMutation, useQueryClient } from '@tanstack/react-query';
import { TriangleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { paths, v1 } from '@/app/paths.ts';
import { useDeviceMonitor, useDeviceMonitorHistory } from '@/app/queries.ts';
import { api } from '@/app/runtime.ts';
import { ApiFault, CautionBox, Lamp, RowsSkeleton } from '@/components/panel.tsx';
import { Button } from '@/components/ui/button';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { SESSION_BESIDE, useMediaQuery } from '@/components/use-media-query.ts';
import type { DeviceDetail, DeviceMonitor, DeviceProcess, MonitorRange, UnattributedProcess } from '@/lib/api/types.ts';
import { isMac, memoryNote } from '@/lib/devices.ts';
import { formatSpan, formatWhen } from '@/lib/format.ts';
import {
  byCpu,
  cpuText,
  formatBytes,
  gapText,
  pressureText,
  processStateParts,
  unattributedReasonText,
  updatedText,
} from '@/lib/monitor.ts';
import { queryKeys } from '@/lib/query-keys.ts';
import { slotClass } from '@/lib/signal-scheme.ts';
import { Fact, Facts, Section } from './device-parts.tsx';
import { MonitorChart } from './MonitorChart.tsx';

// 进程 on a device's page (kb/docs/web/devices-and-worktrees.md「进程」): the summary, a row for each
// live session's process, the processes of no session, and the charts. From the dispatcher's latest
// sample, read every 30 seconds; nothing here is pushed.

const GB = 1024 ** 3;

/** Moves on every 5 seconds, for 更新于 N 秒前. */
function useTick(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

export function ProcessPanel({ device }: { device: DeviceDetail }) {
  const monitor = useDeviceMonitor(device.id);
  const now = useTick();
  const data = monitor.data;
  return (
    <>
      <Section
        title="进程"
        action={data && <span className="text-xs text-muted-foreground tabular">{updatedText(data.at, now)}</span>}
      >
        {monitor.isPending ? (
          <RowsSkeleton rows={2} />
        ) : monitor.error ? (
          <ApiFault error={monitor.error} title="读不到进程" />
        ) : data === null || data === undefined ? (
          <Empty>{device.online ? '等待第一次采样' : '设备离线，还没有收到过采样'}</Empty>
        ) : (
          <Processes device={device} monitor={data} now={now} />
        )}
      </Section>
      {data && data.unattributed.length > 0 && <Unattributed device={device} monitor={data} now={now} />}
      <Charts device={device} now={now} />
    </>
  );
}

function Empty({ children }: { children: string }) {
  return (
    <p className="rounded-lg border border-dashed border-input px-4 py-3 text-[0.8125rem] text-muted-foreground">
      {children}
    </p>
  );
}

/** The summary and the sessions' rows. Offline: the last sample, greyed, with its time; nothing can be done. */
function Processes({ device, monitor, now }: { device: DeviceDetail; monitor: DeviceMonitor; now: number }) {
  const queryClient = useQueryClient();
  const release = useMutation({
    mutationFn: (sessionId: string) => api.releaseSession(sessionId),
    retry: false,
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.deviceMonitor(device.id) }),
  });
  const { machine } = monitor;
  const processes = [...monitor.processes].sort(byCpu);
  const total = processes.reduce((sum, row) => sum + row.rssBytes, 0);
  return (
    <div className="space-y-3">
      {monitor.stale && (
        <CautionBox>
          设备离线，下面是{' '}
          <time className="tabular" dateTime={monitor.at}>
            {formatWhen(monitor.at, new Date(now))}
          </time>{' '}
          的最后一次采样，释放和结束要等它上线。
        </CautionBox>
      )}
      <div className={monitor.stale ? 'space-y-3 opacity-60' : 'space-y-3'}>
        <Facts>
          <Fact label="Agent 进程">
            <span className="tabular">
              {processes.length} 个 · {formatBytes(total)}
            </span>
          </Fact>
          <Fact label="Dispatcher">
            <span className="tabular">
              {formatBytes(monitor.dispatcher.rssBytes)} · 已运行{' '}
              {formatSpan(now - Date.parse(monitor.dispatcher.startedAt))}
            </span>
          </Fact>
          <Fact label="内存">
            <span className="tabular">
              {machine.memUsedBytes === null ? '已用未知' : `已用 ${formatBytes(machine.memUsedBytes)}`} /{' '}
              {formatBytes(machine.memTotalBytes)}
            </span>
            <span className="ml-2 text-[0.8125rem]">
              压力
              {/* Only a Mac measures it: nothing is wrong when another system has none. */}
              {isMac(device) ? (
                <span className={machine.memPressure === 'normal' ? 'ml-1' : 'ml-1 font-semibold text-caution-ink'}>
                  {pressureText(machine.memPressure)}
                </span>
              ) : (
                <span className="ml-1 text-muted-foreground">没有数据</span>
              )}
            </span>
            <span className="mt-0.5 block text-xs text-muted-foreground">
              {memoryNote(device)}
            </span>
          </Fact>
          <Fact label="负载">
            <span className="tabular">
              {machine.load1.toFixed(2)} · {machine.cpuCount} 核
            </span>
          </Fact>
          <Fact label="磁盘">
            <span className="tabular">
              剩余 {formatBytes(machine.diskFreeBytes)} / {formatBytes(machine.diskTotalBytes)}
            </span>
          </Fact>
        </Facts>
        {processes.length === 0 ? (
          <Empty>没有 Agent 进程在运行</Empty>
        ) : (
          <div className="overflow-hidden rounded-lg border border-panel-edge bg-card">
            <ul aria-label="Agent 进程">
              {processes.map((row) => (
                <ProcessRow
                  key={`${row.pid}@${row.startedAt}`}
                  row={row}
                  now={now}
                  disabled={monitor.stale || !device.online || release.isPending}
                  releasing={release.isPending && release.variables === row.session?.id}
                  onRelease={release.mutate}
                />
              ))}
            </ul>
          </div>
        )}
      </div>
      {release.error && <ApiFault error={release.error} title="没有释放" />}
    </div>
  );
}

function ProcessRow({
  row,
  now,
  disabled,
  releasing,
  onRelease,
}: {
  row: DeviceProcess;
  now: number;
  disabled: boolean;
  releasing: boolean;
  onRelease: (sessionId: string) => void;
}) {
  const { session } = row;
  const working = row.state === 'working';
  return (
    <li className="border-b border-rule px-3 py-2.5 last:border-b-0">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <ProcessOwner row={row} />
          {row.command !== null && (
            <p className="mt-0.5 flex text-xs">
              <span className="truncate font-mono" title={row.command}>
                {row.command}
              </span>
              {row.commandSince !== null && (
                <span className="shrink-0 whitespace-pre text-muted-foreground tabular">
                  {' · '}
                  {formatSpan(now - Date.parse(row.commandSince))}
                </span>
              )}
            </p>
          )}
        </div>
        <span className="inline-flex shrink-0 items-start gap-1.5 text-[0.8125rem]">
          <Lamp tone={working ? 'work' : 'idle'} breathe={working} className="mt-1" />
          <span className="text-right">
            {processStateParts(row, now).map((part, index) => (
              <span key={part} className={index ? 'block whitespace-nowrap text-muted-foreground' : 'block whitespace-nowrap'}>
                {part}
              </span>
            ))}
          </span>
        </span>
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.8125rem] whitespace-nowrap text-muted-foreground tabular">
        <span>已运行 {formatSpan(now - Date.parse(row.startedAt))}</span>
        <span>{formatBytes(row.rssBytes)}</span>
        <span>CPU {cpuText(row.cpuPercent)}</span>
        <span>{`${row.members} 个进程`}</span>
        <span className="ml-auto">
          {/* Only an Issue's session can be released by hand. */}
          {!working && session && (
            <Button variant="secondary" size="sm" disabled={disabled} onClick={() => onRelease(session.id)}>
              {releasing ? '释放中…' : '释放'}
            </Button>
          )}
        </span>
      </div>
    </li>
  );
}

/** Whose process it is: an Issue's session, or a Coordinator's own or one of its Workers. */
function ProcessOwner({ row }: { row: DeviceProcess }) {
  const beside = useMediaQuery(SESSION_BESIDE);
  const link = 'block truncate text-[0.9375rem] font-semibold underline decoration-input underline-offset-4';
  const { session, coordinator } = row;
  if (coordinator) {
    const own = coordinator.who === 'router';
    return (
      <>
        <Link
          to={paths.coordinator(coordinator.id) + (own ? '' : `?${new URLSearchParams({ worker: coordinator.who })}`)}
          className={link}
        >
          {coordinator.title ?? '新的 Coordinator'}
        </Link>
        <p className="truncate text-xs text-muted-foreground">
          {own ? 'Coordinator' : <>Worker <span className="font-mono">{coordinator.who}</span></>} · {row.agent}
        </p>
      </>
    );
  }
  return (
    <>
      <Link
        to={beside ? v1.issue(session.issueId, session.id) : v1.issueSession(session.issueId, session.id)}
        className={link}
      >
        {session.projectName} · #{session.issueNumber} {session.issueTitle}
      </Link>
      <p className="truncate text-xs text-muted-foreground">
        <span className="font-mono">{session.name}</span> · {row.agent}
      </p>
    </>
  );
}

/** What no live session holds, with 结束 and 全部结束, each asked once in place. */
function Unattributed({ device, monitor, now }: { device: DeviceDetail; monitor: DeviceMonitor; now: number }) {
  const queryClient = useQueryClient();
  const [asking, setAsking] = useState<UnattributedProcess[] | null>(null);
  const end = useMutation({
    mutationFn: async (rows: UnattributedProcess[]) => {
      for (const row of rows) await api.endProcess(device.id, row.pid, row.startedAt);
    },
    retry: false,
    onSettled: () => {
      setAsking(null);
      return queryClient.invalidateQueries({ queryKey: queryKeys.deviceMonitor(device.id) });
    },
  });
  const disabled = monitor.stale || !device.online || end.isPending;
  const rows = monitor.unattributed;
  return (
    <section aria-labelledby="section-unattributed" className="space-y-3">
      <div className="flex min-h-8 items-center justify-between gap-3">
        <h2 id="section-unattributed" className="inline-flex items-center gap-1.5 text-sm font-bold text-caution-ink">
          <TriangleAlert className="size-4 shrink-0" />
          不属于任何会话的进程 {rows.length}
        </h2>
        {rows.length > 1 && (
          <Button variant="secondary" size="sm" disabled={disabled} onClick={() => setAsking(rows)}>
            全部结束
          </Button>
        )}
      </div>
      <p className="text-[0.8125rem] text-muted-foreground">
        Agent 进程还在设备上、它的会话已经不在运行，或者退出的 Agent 留在进程组里的进程。结束会结束这一组里的所有进程。Agent 放到后台运行的命令会离开进程组，这里看不到，也结束不了。
      </p>
      {asking && (
        <CautionBox>
          <p>
            {asking.length === 1
              ? `结束进程 ${asking[0]!.pid} 这一组的 ${asking[0]!.members} 个进程？`
              : `结束这 ${asking.length} 组、共 ${asking.reduce((sum, row) => sum + row.members, 0)} 个进程？`}
            它们不属于任何会话，结束后没有办法恢复。
          </p>
          <div className="mt-2 flex gap-2">
            <Button size="sm" disabled={end.isPending} onClick={() => end.mutate(asking)}>
              {end.isPending ? '结束中…' : asking.length === 1 ? '结束进程' : '全部结束'}
            </Button>
            <Button variant="ghost" size="sm" disabled={end.isPending} onClick={() => setAsking(null)}>
              先不
            </Button>
          </div>
        </CautionBox>
      )}
      <ul
        aria-label="不属于任何会话的进程"
        className={
          monitor.stale
            ? 'rounded-lg border border-panel-edge bg-card opacity-60'
            : 'rounded-lg border border-panel-edge bg-card'
        }
      >
        {rows.map((row) => (
          <li
            key={`${row.pid}@${row.startedAt}`}
            className="flex items-start gap-3 border-b border-rule px-3 py-2.5 last:border-b-0"
          >
            <div className="min-w-0 flex-1 space-y-0.5">
              <p className="flex items-baseline gap-2">
                <span className="font-mono text-xs">{row.pid}</span>
                <span className="truncate font-mono text-xs text-muted-foreground" title={row.command}>
                  {row.command}
                </span>
              </p>
              <p className="text-[0.8125rem] text-muted-foreground tabular">
                {unattributedReasonText(row.reason)} · {row.agent} · 已运行{' '}
                {formatSpan(now - Date.parse(row.startedAt))} · {formatBytes(row.rssBytes)} · {row.members} 个进程
              </p>
            </div>
            <Button variant="secondary" size="sm" disabled={disabled} onClick={() => setAsking([row])}>
              结束
            </Button>
          </li>
        ))}
      </ul>
      {end.error && <ApiFault error={end.error} title="没有全部结束" />}
    </section>
  );
}

/** 会话进程数, 机器负载 and Agent 内存 over 24 hours or 7 days, read every minute. */
function Charts({ device, now }: { device: DeviceDetail; now: number }) {
  const [range, setRange] = useState<MonitorRange>('24h');
  const history = useDeviceMonitorHistory(device.id, range);
  const data = history.data;
  return (
    <Section
      title="变化曲线"
      action={
        <ToggleGroup
          type="single"
          value={range}
          onValueChange={(next) => {
            if (next === '24h' || next === '7d') setRange(next);
          }}
          aria-label="时间范围"
          variant="outline"
          spacing={0}
        >
          <ToggleGroupItem value="24h">24 小时</ToggleGroupItem>
          <ToggleGroupItem value="7d">7 天</ToggleGroupItem>
        </ToggleGroup>
      }
    >
      {history.isPending ? (
        <RowsSkeleton rows={3} />
      ) : history.error ? (
        <ApiFault error={history.error} title="读不到曲线" />
      ) : !data || data.points.length === 0 ? (
        <Empty>数据收集中</Empty>
      ) : (
        <div className="space-y-4 rounded-lg border border-panel-edge bg-card px-4 py-3">
          <MonitorChart
            title="会话进程数"
            history={data}
            now={now}
            stacked
            layers={[
              {
                label: '工作中',
                value: (p) => p.working,
                className: `${slotClass('work')} fill-s-lamp stroke-s-edge`,
                swatch: `${slotClass('work')} bg-s-lamp border-s-edge`,
              },
              {
                label: '空闲',
                value: (p) => p.idle,
                className: 'fill-lamp-white stroke-track',
                swatch: 'bg-lamp-white border-track',
              },
            ]}
            format={(value) => `${Math.round(value)}`}
            describe={(p) => `工作中 ${p.working}、空闲 ${p.idle}${p.unattributed ? `、未归属 ${p.unattributed}` : ''}`}
          />
          <MonitorChart
            title="机器负载"
            history={data}
            now={now}
            layers={[
              {
                label: '1 分钟平均负载',
                value: (p) => p.load1,
                className: 'stroke-foreground',
                swatch: 'bg-foreground border-foreground',
              },
            ]}
            reference={{ value: data.points.at(-1)!.cpuCount, label: `${data.points.at(-1)!.cpuCount} 核（虚线）` }}
            format={(value) => (value >= 10 ? value.toFixed(0) : value.toFixed(1))}
            describe={(p) => `负载 ${p.load1.toFixed(2)} · ${p.cpuCount} 核`}
          />
          <MonitorChart
            title="Agent 内存"
            history={data}
            now={now}
            unit={GB}
            layers={[
              {
                label: '会话进程合计',
                value: (p) => p.agentRssBytes,
                className: 'stroke-foreground',
                swatch: 'bg-foreground border-foreground',
              },
            ]}
            format={formatBytes}
            describe={(p) => formatBytes(p.agentRssBytes)}
          />
          {data.gaps.length > 0 && (
            <p className="text-xs text-muted-foreground">
              断开的地方没有采样（设备离线或 Dispatcher 没在运行），最近一段是{' '}
              <span className="tabular">{gapText(data.gaps.at(-1)!, now)}</span>。
            </p>
          )}
        </div>
      )}
    </Section>
  );
}
