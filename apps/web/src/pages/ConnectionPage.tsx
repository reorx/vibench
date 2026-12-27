import '@/features/coordinator/coordinator.css';
import '@/features/setup-guide/setup-guide.css';
import { FeedbackButton } from '@/app/FeedbackButton.tsx';
import { API_VERSION } from '@vibench/connection/version';
import { type ReactNode, useEffect, useSyncExternalStore } from 'react';
import { Link } from 'react-router';
import { useInterfacePaths } from '@/app/interface.ts';
import { useSetupGuide, useStreamState } from '@/app/queries.ts';
import { askHost, hosted, presence, version } from '@/app/runtime.ts';
import { Page, TopBar } from '@/components/panel.tsx';
import { Button } from '@/components/ui/button';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { usePhone } from '@/features/coordinator/CoordinatorFrame.tsx';
import { InstallApp } from '@/features/setup-guide/InstallApp.tsx';
import { OtherDevices } from '@/features/setup-guide/OtherDevices.tsx';
import { Group } from '@/features/setup-guide/parts.tsx';
import { useTellInstalled } from '@/features/setup-guide/use-app-install.ts';
import { useNow } from '@/features/workbench/use-now.ts';
import type { ConnectionControl } from '@/lib/tunnel/connection.ts';
import type { PathChoice } from '@/lib/tunnel/path.ts';
import { dropHistory, isUp, latency, pushLabel, statusSince, switchingLine } from '@/lib/tunnel/connection-notice.ts';
import { shortBuild, WEB_BUILD } from '@/lib/web-build.ts';

/** How the page reaches its host and how that is going: reached from the menu's first line. */
export function ConnectionPage() {
  const connection = hosted.connection;
  return (
    <>
      <TopBar crumbs={[{ label: '连接' }]} phoneTitle />
      <Page>
        {connection ? <Hosted connection={connection} /> : <Local />}
        <Elsewhere hostName={connection?.state.hostName} />
        <FeedbackButton className="mt-4" />
      </Page>
    </>
  );
}

function Hosted({ connection }: { connection: ConnectionControl }) {
  const state = useSyncExternalStore(connection.watch, () => connection.state);
  const offline = useSyncExternalStore(presence.watch, () => presence.state.offlineSince !== undefined);
  const stream = useStreamState();
  const now = useNow();
  const up = isUp(state.status) && !offline;
  // Each time the page opens: a Mac that turned direct on just now can be chosen without a reload.
  useEffect(() => void askHost(), []);
  return (
    <>
      <Facts>
        <Fact name="连接方式">
          <PathSwitch connection={connection} path={state.switching ?? state.path} switching={switchingLine(state)} />
        </Fact>
        <Fact name="主机">{state.hostName ?? '你的 Mac'}</Fact>
        <Fact name="状态">{statusSince(state, offline, now)}</Fact>
        <Fact name="延迟">{up ? (latency(state) ?? '测量中') : '—'}</Fact>
        <Fact name="这次打开以来">
          {dropHistory(state, now).map((line) => (
            <span key={line} className="block">
              {line}
            </span>
          ))}
        </Fact>
        <Fact name="推送通道">{pushLabel(stream)}</Fact>
        <Versions />
      </Facts>
      {!up && (
        <Button type="button" variant="secondary" size="lg" className="mt-4 w-full" onClick={() => connection.retry()}>
          现在重试
        </Button>
      )}
    </>
  );
}

/**
 * 中转 | 直连, the way in use lit, and under it where each goes. 直连 is grey until the host gives an
 * address this build takes (the connection's directUrl); switching is the connection's usePath. While a
 * switch shakes hands, the way chosen is lit and a line says it is on its way (`switching`).
 */
function PathSwitch({
  connection,
  path,
  switching,
}: {
  connection: ConnectionControl;
  path: PathChoice;
  switching: string | undefined;
}) {
  const direct = useSyncExternalStore(connection.watch, () => connection.directUrl);
  const relay = connection.relayUrl ? new URL(connection.relayUrl).host : undefined;
  const unavailable = direct === null && path !== 'direct';
  return (
    <>
      <ToggleGroup
        type="single"
        variant="outline"
        spacing={0}
        value={path}
        onValueChange={(value) => {
          if ((value === 'relay' || value === 'direct') && value !== path) connection.usePath(value);
        }}
        aria-label="连接方式"
        className="w-full max-w-xs bg-secondary"
      >
        <ToggleGroupItem value="relay" className="h-9 flex-1 text-sm">
          中转
        </ToggleGroupItem>
        <ToggleGroupItem value="direct" disabled={unavailable} className="h-9 flex-1 text-sm">
          直连
        </ToggleGroupItem>
      </ToggleGroup>
      <span className="mt-2 block space-y-0.5 text-[0.8125rem] leading-snug text-muted-foreground">
        {switching && <span className="block text-foreground">{switching}</span>}
        {relay && <Address way="中转" host={relay} />}
        {direct !== null ? (
          <Address way="直连" host={new URL(direct).host} />
        ) : (
          unavailable && (
            <span className="block">
              这台 Mac 还没开启直连。
              <span className="block">
                在 Mac 上运行 <code className="font-mono [overflow-wrap:anywhere]">~/.vibench/bin/vibench direct on</code> 开启
              </span>
            </span>
          )
        )}
      </span>
    </>
  );
}

function Address({ way, host }: { way: string; host: string }) {
  return (
    <span className="block">
      {way} <span className="font-mono">{host}</span>
    </span>
  );
}

function Local() {
  const stream = useStreamState();
  return (
    <>
      <p className="mb-3 text-[0.9375rem] leading-relaxed">本机入口，直接连到 Server，不经中转</p>
      <Facts>
        <Fact name="推送通道">{pushLabel(stream)}</Fact>
        <Versions />
      </Facts>
    </>
  );
}

/** The last step of 设置向导 again, for whoever skipped it or was set up before there was one. */
function Elsewhere({ hostName }: { hostName: string | null | undefined }) {
  const phone = usePhone();
  const paths = useInterfacePaths();
  const guide = useSetupGuide().data;
  const device = hostName ?? guide?.device?.name ?? '这台 Mac';
  // Installed from here, the guide's last step is done too.
  useTellInstalled();
  return (
    <div className="mt-8">
      <div className={`crd sg-embed${phone ? ' mobile' : ''}`}>
        <Group name="安装 App" about="自己的窗口和图标，内容和网页一样">
          <InstallApp device={device} path={paths.connection()} />
        </Group>
        <OtherDevices
          device={device}
          join={
            <Link className="sg-link" to={paths.account()}>
              去账号页加入
            </Link>
          }
        />
      </div>
    </div>
  );
}

/** The page's build and API version, and what the host said it is. */
function Versions() {
  const versions = useSyncExternalStore(version.watch, () => version.state);
  const host = 'host' in versions ? versions.host : undefined;
  return (
    <Fact name="版本">
      <span className="block">
        网页 {shortBuild(WEB_BUILD.build)} · 接口版本 {API_VERSION}
      </span>
      <span className="block">
        {host
          ? `主机 ${host.build ? shortBuild(host.build) : '构建号未知'} · 接口版本 ${host.apiVersion}`
          : '主机版本读取中'}
      </span>
    </Fact>
  );
}

function Facts({ children }: { children: ReactNode }) {
  return <dl className="divide-y divide-rule rounded-lg border border-panel-edge bg-card">{children}</dl>;
}

function Fact({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="flex gap-3 px-3 py-2.5 text-[0.9375rem]">
      <dt className="w-24 shrink-0 text-muted-foreground">{name}</dt>
      <dd className="min-w-0 flex-1 break-words">{children}</dd>
    </div>
  );
}
