import { ChevronRight, Plus } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { useInterfacePaths } from '@/app/interface.ts';
import { useDevices, useProjects } from '@/app/queries.ts';
import { ApiFault, Lamp, Page, RowsSkeleton, TopBar } from '@/components/panel.tsx';
import { Button } from '@/components/ui/button';
import { AddDeviceSheet } from '@/features/devices/AddDeviceSheet.tsx';
import { DeviceName, ReadinessPlate, UpgradeLine, useUpgradeRefresh } from '@/features/devices/device-parts.tsx';
import { QuotaBars } from '@/features/devices/QuotaBars.tsx';
import { useNow } from '@/features/workbench/use-now.ts';
import type { Device, Project } from '@/lib/api/types.ts';
import { quotaAgents, deviceTags, processesLine, unattributedLine } from '@/lib/devices.ts';
import { formatWhen } from '@/lib/format.ts';

/**
 * 设备 (PRD 设备管理页): every device with whether it is online and since when, the projects it is
 * the master of, its Dispatcher's version and upgrade, its readiness, its running sessions and its
 * quota (the home page's, QuotaBars); and 添加设备.
 */
export function DevicesPage() {
  // Device.processes is never pushed: the list is read again every 30 seconds while it is in front.
  const devices = useDevices({ poll: true });
  const projects = useProjects();
  const [adding, setAdding] = useState(false);
  useUpgradeRefresh(devices.data);
  const now = useNow();
  const tags = deviceTags(devices.data ?? []);

  return (
    <>
      <TopBar crumbs={[{ label: '设备' }]} wide />
      <Page wide className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-bold text-muted-foreground">
            {devices.data ? `${devices.data.length} 台设备` : '设备'}
          </h2>
          <Button variant="secondary" size="sm" onClick={() => setAdding(true)}>
            <Plus />
            添加设备
          </Button>
        </div>

        {devices.isPending ? (
          <RowsSkeleton />
        ) : devices.error ? (
          <ApiFault error={devices.error} title="读不到设备">
            <Button variant="secondary" onClick={() => void devices.refetch()}>
              再试一次
            </Button>
          </ApiFault>
        ) : devices.data.length === 0 ? (
          <div className="flex gap-3 rounded-lg border border-dashed border-input p-3 text-sm leading-relaxed text-muted-foreground">
            <Lamp tone="off" className="mt-1" />
            <p>
              运行 Vibench 的 Mac 还没有设置完：在它的终端里运行 <code>~/.vibench/bin/vibench setup</code>。要接入别的 Mac 或 Linux
              机器，点「添加设备」。
            </p>
          </div>
        ) : (
          <ul className="overflow-hidden rounded-lg border border-panel-edge bg-card">
            {devices.data.map((device) => (
              <DeviceRow key={device.id} device={device} tag={tags.get(device.id)} projects={projects.data} now={now} />
            ))}
          </ul>
        )}
      </Page>
      {adding && <AddDeviceSheet onClose={() => setAdding(false)} />}
    </>
  );
}

function DeviceRow({
  device,
  tag,
  projects,
  now,
}: {
  device: Device;
  tag?: string;
  projects: Project[] | undefined;
  now: number;
}) {
  const here = useInterfacePaths();
  const since = device.online ? device.lastConnectedAt : device.lastDisconnectedAt;
  // Until the projects are read, how many; then their names.
  const masterOf = projects
    ? device.masterOf.map((id) => projects.find((project) => project.id === id)?.name ?? id).join('、')
    : `${device.masterOf.length} 个项目`;
  return (
    <li className="border-b border-rule last:border-b-0">
      <Link
        to={here.device(device.id)}
        className="flex items-start gap-3 px-3 py-3.5 transition-colors hover:bg-secondary active:bg-accent"
      >
        <Lamp tone={device.online ? 'done' : 'off'} label={device.online ? '在线' : '离线'} className="mt-1" />
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex items-center gap-2">
            <DeviceName device={device} tag={tag} className="min-w-0 flex-1 truncate text-base" />
            <ReadinessPlate device={device} />
          </div>
          <p className="truncate text-[0.8125rem] text-muted-foreground">
            {device.online ? '在线' : '离线'}
            {since && (
              <>
                {' · '}
                <time className="font-mono text-xs tabular" dateTime={since}>
                  {formatWhen(since)}
                </time>
                {device.online ? '连上' : '断开'}
              </>
            )}
            {processesLine(device) && ` · ${processesLine(device)}`}
            {unattributedLine(device) && (
              <span className="font-semibold text-caution-ink"> · {unattributedLine(device)}</span>
            )}
          </p>
          {device.masterOf.length > 0 && (
            <p className="truncate text-[0.8125rem] text-muted-foreground">主设备：{masterOf}</p>
          )}
          <p className="flex flex-wrap items-center gap-x-2 text-xs">
            <span className="font-mono text-muted-foreground">Dispatcher {device.version}</span>
            <UpgradeLine device={device} />
          </p>
          {/* 几点断开 is said above already: nothing is added to the quota's end. */}
          {quotaAgents(device).length > 0 && <QuotaBars device={device} now={now} className="max-w-[28rem] pt-2" />}
        </div>
        <ChevronRight className="mt-1 size-4 shrink-0 text-muted-foreground" />
      </Link>
    </li>
  );
}
